//! 창 만들기와 놓기. 계산은 `placement.rs`가 하고, 여기서는 Tauri 창에 적용만 한다.
//!
//! 이 모듈의 함수는 `runner.rs`의 스레드에서만 부른다. 창을 만드는 호출은
//! 메인 스레드에서 돌면 멈춘다 (0단계에서 확인).

pub mod placement;

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::hover::Kind;
use crate::monitors::Display;
use placement::{Rect, Screen};

pub const TAB_LABEL: &str = "tab";
pub const SETTINGS_LABEL: &str = "settings";

/// 지금 연결된 모니터들. 읽지 못하면 빈 목록이다 (화면이 잠기거나 꺼지는 순간에 그럴 수 있다).
pub fn displays(app: &AppHandle) -> Vec<Display> {
  let primary = app.primary_monitor().ok().flatten();
  let monitors = app.available_monitors().unwrap_or_default();
  monitors
    .iter()
    .map(|m| {
      let work = m.work_area();
      let bounds = Rect {
        x: m.position().x,
        y: m.position().y,
        w: m.size().width as i32,
        h: m.size().height as i32,
      };
      Display {
        // 이름을 알 수 없는 모니터는 놓인 자리로 부른다.
        name: m.name().cloned().unwrap_or_else(|| format!("{}x{}@{},{}", bounds.w, bounds.h, bounds.x, bounds.y)),
        screen: Screen {
          bounds,
          work: Rect {
            x: work.position.x,
            y: work.position.y,
            w: work.size.width as i32,
            h: work.size.height as i32,
          },
          scale: m.scale_factor(),
          primary: primary.as_ref().is_some_and(|p| p.position() == m.position()),
        },
      }
    })
    .collect()
}

/// 창을 사각형에 맞춘다.
///
/// 위치와 크기는 한 번에 바꾼다. 둘을 따로 바꾸면 그 사이 한순간 창이 엉뚱한 자리에 있어
/// 마우스 아래에서 벗어난다 (1단계에서 확인).
/// Windows에서는 `SetWindowPos` 한 번으로 바꾼다. 아래의 두 번에 나눈 방법은 다른 OS용이다.
pub fn fit(window: &WebviewWindow, rect: Rect) -> tauri::Result<()> {
  if crate::platform::set_window_rect(window, rect.x, rect.y, rect.w.max(1), rect.h.max(1)) {
    return Ok(());
  }
  let size = PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32);
  let position = PhysicalPosition::new(rect.x, rect.y);
  let growing = window.outer_size().map(|now| size.width >= now.width).unwrap_or(true);
  if growing {
    window.set_size(size)?;
    window.set_position(position)?;
  } else {
    window.set_position(position)?;
    window.set_size(size)?;
  }
  Ok(())
}

/// 창에서 보이고 마우스를 받는 부분을 사각형 하나로 줄인다 (창의 왼쪽 위에서 잰 물리 픽셀).
/// `None`이면 창 전체로 되돌린다.
///
/// 탭 창은 크기를 바꾸지 않고 이것으로 쉬는 두께와 나온 두께를 오간다. 크기를 바꾸면
/// WebView가 새 크기로 다시 그리기 전의 그림이 한 프레임 동안 창 왼쪽에 붙어 보여서,
/// 두 탭이 함께 튀어나왔다 들어가는 것처럼 보인다 (1단계에서 화면 캡처로 확인).
///
/// 영역은 창을 만든 메인 스레드에서 바꾼다. 실행 스레드에서 바로 `SetWindowRgn`을 부르면
/// 성공했다고 답하고도 영역이 그대로일 때가 있다 (빠르게 드나들 때 60번 가운데 10번. 탭은 나왔는데
/// 쉬는 띠만 보인다). 메인 스레드로 넘기면 60번 가운데 0번이다 (2단계에서 확인).
/// 넘긴 일은 뒤이어 부르는 `show()`보다 먼저 돈다 (둘 다 메인 스레드의 같은 줄에 선다).
pub fn clip(window: &WebviewWindow, rect: Option<Rect>) {
  let target = window.clone();
  let clip = rect.map(|r| (r.x, r.y, r.w, r.h));
  let sent = window.run_on_main_thread(move || {
    if !crate::platform::set_window_clip(&target, clip) {
      log::warn!("창의 보이는 부분을 바꾸지 못했어요");
    }
  });
  if let Err(error) = sent {
    log::warn!("창의 보이는 부분을 바꾸지 못했어요: {error}");
  }
}

/// 포커스를 받는 동안에도 창이 Alt+Tab 목록과 작업 표시줄에 나오지 않게 한다.
///
/// 서랍 창은 평소에 `focusable(false)`라 나오지 않는다. 글자를 받으려고 `set_focusable(true)`를 부르면
/// tao가 창 스타일을 새로 쓰면서 그 막이 사라진다. 그 바로 뒤에 도구 창 표시를 붙인다
/// (`set_focusable`과 같은 메인 스레드의 줄에 서므로 그 뒤에 돈다). 다시 `set_focusable(false)`를 부르면
/// tao가 스타일을 또 새로 쓰므로 표시는 저절로 떨어진다.
pub fn hide_from_switcher(window: &WebviewWindow) {
  let target = window.clone();
  let sent = window.run_on_main_thread(move || {
    if !crate::platform::hide_from_switcher(&target) {
      log::warn!("창을 Alt+Tab 목록에서 빼지 못했어요");
    }
  });
  if let Err(error) = sent {
    log::warn!("창을 Alt+Tab 목록에서 빼지 못했어요: {error}");
  }
}

/// 서랍 창을 만든다 (docs/03-architecture.md 1절 "서랍 창을 만드는 순서").
///
/// **보이는 채로** 만든다. 숨긴 채 만들면 앱 서랍이 파일 놓기를 받지 못한다.
/// `focused(false)`와 `focusable(false)`라서 쓰던 창의 포커스는 그대로다.
///
/// 만들 때 준 위치는 믿을 수 없다 (화면 밖 좌표를 주면 무시되고 아무 데나 뜬다. 1단계에서 확인).
/// 부른 쪽이 만든 직후에 `fit`으로 제자리에 놓는다. 페이지가 뜨기 전이라 창은 비어 있고 투명하다.
pub fn build_drawer(app: &AppHandle, kind: Kind) -> tauri::Result<WebviewWindow> {
  let page = match kind {
    Kind::Apps => "drawer-apps.html",
    Kind::Links => "drawer-links.html",
  };
  let mut builder = WebviewWindowBuilder::new(app, kind.label(), WebviewUrl::App(page.into()))
    .title("설합")
    .inner_size(placement::DRAWER_WIDTH, placement::drawer_height(kind))
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .focused(false)
    .focusable(false)
    .visible(true);
  if kind == Kind::Links {
    // 링크 서랍은 브라우저가 넘기는 주소 문자열을 HTML5 드래그로 받는다.
    builder = builder.disable_drag_drop_handler();
  }
  let window = with_tab_args(app, builder).build()?;
  plain(&window);
  Ok(window)
}

/// 창에서 창틀을 없앤다: 창 스타일의 제목 줄 표시를 떼고, Windows가 둘레에 그리는 둥근 모서리와 테두리를 끈다.
/// 탭 창과 서랍 창에 한 번씩 건다. 창을 만든 메인 스레드에서 해야 해서 그쪽으로 넘긴다 (`platform::plain_frame`).
pub fn plain(window: &WebviewWindow) {
  let target = window.clone();
  if let Err(error) = window.run_on_main_thread(move || crate::platform::plain_frame(&target)) {
    log::warn!("창틀을 없애지 못했어요: {error}");
  }
}

/// 한 프로그램의 WebView2 창들은 브라우저 인자가 같아야 한다. 보통은 비어 있고,
/// 확인 도구(tools/real-windows.mjs)가 탭 창 설정에 디버깅 포트를 넣었을 때만 값이 있다.
fn with_tab_args<'a>(app: &'a AppHandle, builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
  let tab_args = app.config().app.windows.iter().find(|w| w.label == TAB_LABEL);
  match tab_args.and_then(|w| w.additional_browser_args.as_deref()) {
    Some(args) => builder.additional_browser_args(args),
    None => builder,
  }
}

/// 설정 창을 연다. 이미 열려 있으면 앞으로 가져온다 (docs/02-ux-spec.md 8절).
///
/// 일반 창이다 (작업 표시줄에 보인다). 열 때 만들고 닫으면 없앤다.
/// 다른 창처럼 `runner.rs`의 스레드에서 만든다 (메인 스레드에서 만들면 멈춘다).
///
/// `screen`은 탭이 있는 모니터다. 처음 만들 때 그 모니터의 가운데에 놓는다. 그냥 `center()`만 하면
/// 주 모니터에 떠서, 서랍이 다른 모니터에 있으면 톱니바퀴를 눌러도 아무 일도 없는 것처럼 보인다 (8단계).
/// 이미 떠 있는 창은 옮기지 않고 앞으로만 가져온다 (쓰는 사람이 옮겨 두었을 수 있다).
///
/// 만든 뒤에 포커스를 한 번 청한다. `focused(true)`만으로는 맨 앞 창이 되지 않는다: 톱니바퀴를 누를 때
/// 맨 앞에 있는 것은 다른 프로그램이고(서랍 창은 포커스를 받지 않는다), Windows는 뒤에 있는 프로그램이
/// 새로 띄운 창을 앞으로 내보내지 않는다. `set_focus`는 그럴 때도 가져온다 (tao의 `force_window_active`).
pub fn open_settings(app: &AppHandle, screen: Option<&placement::Screen>) -> tauri::Result<()> {
  if let Some(window) = app.get_webview_window(SETTINGS_LABEL) {
    window.unminimize()?;
    window.show()?;
    return window.set_focus();
  }
  let builder = WebviewWindowBuilder::new(app, SETTINGS_LABEL, WebviewUrl::App("settings.html".into()))
    .title("설합 설정")
    .inner_size(placement::SETTINGS_WIDTH, placement::SETTINGS_HEIGHT)
    .min_inner_size(560.0, 420.0)
    .resizable(true)
    .center()
    .focused(true)
    // 제자리에 놓은 뒤에 보인다.
    .visible(false);
  let window = with_tab_args(app, builder).build()?;
  if let Some(screen) = screen {
    let (x, y) = placement::settings_origin(screen);
    window.set_position(PhysicalPosition::new(x, y))?;
  }
  window.show()?;
  window.set_focus()
}

/// 탭 창이나 서랍 창을 보이되, 입력을 받던 창(맨 앞 창)은 그대로 둔다.
///
/// 이 창들은 포커스를 받지 않는 창이지만(`focusable(false)`), tao는 한 번 만든 창을 다시 보일 때
/// `SW_SHOW`를 쓴다. 맨 앞 창이 우리 프로그램의 것이면(설정 창, 글자를 받는 서랍) Windows가 그때
/// 새로 보인 창을 맨 앞 창으로 바꿔 버린다. 설정 창을 열자마자 서랍이 닫히고 탭 창이 다시 보이면서
/// 설정 창이 포커스를 잃던 까닭이다 (8단계에서 맨 앞 창을 40ms마다 읽어 확인).
/// 보인 직후에 맨 앞 창이 방금 보인 창으로 바뀌어 있으면 원래 창에 돌려준다. 둘 다 메인 스레드의
/// 같은 줄에 서므로 보이기 다음에 돈다.
///
/// 원래 맨 앞 창이 탭 창이나 서랍 창이었으면 돌려주지 않는다 (글자를 받던 서랍에서 다른 서랍으로
/// 바꿀 때다. 그 포커스는 `runner.rs`의 `focus`와 `unfocus`가 맡는다).
pub fn show_quietly(window: &WebviewWindow) -> tauri::Result<()> {
  let front = crate::platform::foreground_window();
  window.show()?;
  let shown = window.clone();
  window.run_on_main_thread(move || {
    let handle = |window: Option<WebviewWindow>| window.and_then(|w| crate::platform::window_handle(&w));
    let app = shown.app_handle();
    let quiet = [handle(tab(app)), handle(drawer(app, Kind::Apps)), handle(drawer(app, Kind::Links))];
    let ours = crate::platform::window_handle(&shown);
    let (Some(front), Some(ours)) = (front, ours) else { return };
    if crate::platform::foreground_window() == Some(ours) && !quiet.contains(&Some(front)) && !crate::platform::set_foreground_window(front) {
      log::info!("맨 앞 창을 되돌리지 못했어요");
    }
  })
}

/// 창을 늘 위에 있는 창들 가운데 맨 위로 올린다. 포커스는 건드리지 않는다.
///
/// 서랍 창을 보일 때 건다. 탭 창도 늘 위에 있는 창이라, 다시 보인 서랍 창이 그 아래에 있으면
/// 서랍이 미끄러져 나오는 동안 탭이 서랍 위에 떠 보인다. 보이기(`show_quietly`)와 같은 메인 스레드의
/// 줄에 서므로 보인 다음에 돈다.
pub fn raise(window: &WebviewWindow) {
  let target = window.clone();
  let sent = window.run_on_main_thread(move || {
    if !crate::platform::raise_window(&target) {
      log::warn!("창을 맨 위로 올리지 못했어요");
    }
  });
  if let Err(error) = sent {
    log::warn!("창을 맨 위로 올리지 못했어요: {error}");
  }
}

pub fn drawer(app: &AppHandle, kind: Kind) -> Option<WebviewWindow> {
  app.get_webview_window(kind.label())
}

pub fn tab(app: &AppHandle) -> Option<WebviewWindow> {
  app.get_webview_window(TAB_LABEL)
}
