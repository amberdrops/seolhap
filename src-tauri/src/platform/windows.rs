//! Win32 직접 호출.

use windows::Win32::Graphics::Dwm::{
  DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
};
use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn, HGDIOBJ};
use windows::Win32::Foundation::HGLOBAL;
use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SHQueryUserNotificationState, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
  GetClassNameW, GetForegroundWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, SetForegroundWindow, SetWindowLongW,
  SetWindowPos, GWL_EXSTYLE, GWL_STYLE, HWND_TOPMOST, STYLESTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WM_NCACTIVATE, WM_NCDESTROY,
  WM_STYLECHANGING, WS_CAPTION, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
};

/// 마우스 단추가 지금 눌려 있는가. 서랍 바깥 클릭을 알아내는 데 쓴다.
/// 서랍 창은 포커스를 받지 않아서 "포커스를 잃음"으로는 바깥 클릭을 알 수 없다.
pub fn mouse_button_down() -> bool {
  [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON]
    .into_iter()
    // 가장 높은 비트가 서면(음수) 지금 눌려 있다.
    .any(|key| unsafe { GetAsyncKeyState(i32::from(key.0)) } < 0)
}

/// 창의 위치와 크기를 한 번에 바꾼다 (물리 픽셀). 포커스와 쌓인 순서는 건드리지 않는다.
///
/// Tauri에는 위치와 크기를 따로 바꾸는 함수뿐이다. 따로 바꾸면 그 사이 한순간
/// 탭이 마우스 아래에서 벗어나 머무르기가 끊긴다. 실패하면 false.
pub fn set_window_rect(window: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32) -> bool {
  let Ok(hwnd) = window.hwnd() else { return false };
  unsafe { SetWindowPos(hwnd, None, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE) }.is_ok()
}

/// 창을 늘 위에 있는 창들 가운데 맨 위로 올린다. 위치, 크기, 포커스는 그대로다. 실패하면 false.
pub fn raise_window(window: &tauri::WebviewWindow) -> bool {
  let Ok(hwnd) = window.hwnd() else { return false };
  unsafe { SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) }.is_ok()
}

/// Windows가 창 둘레에 그려 주는 것을 끈다: 둥근 모서리, 얇은 테두리, 보이고 숨길 때의 움직임.
///
/// 탭 창과 서랍 창은 테두리 없는 투명한 창이지만, 창 스타일에는 제목 줄 표시(`WS_CAPTION`)가 남아 있어
/// (tao가 그렇게 만든다) Windows 11이 여느 창처럼 모서리를 둥글리고 테두리를 두른다. 탭 창은 쉬는 동안
/// 잘라 두어서 보이지 않다가, 마우스가 올라와 창 전체를 펼치는 순간 두 탭을 묶는 네모가 찰나에 보였다
/// (8단계에서 사용자가 발견. 화면을 찍어서는 잡히지 않았고, 떠 있는 프로그램의 창에 이 설정을 걸어
/// 확인했다). Windows 10에는 없는 설정이라 실패해도 그냥 둔다.
///
/// 그리고 **창 스타일에서 창틀 표시를 떼어 낸다** (제목 줄, 굵은 테두리, 시스템 메뉴, 최소화·최대화 단추).
/// 이것이 진짜 원인이었다: 영역으로 잘라 둔 창의 틀은 Windows가 옛날 방식으로 그리는데, 탭 창을 펼칠 때
/// 새로 드러난 자리에 그 틀(파란 테두리, 제목 줄, 빨간 닫기 단추)이 한 프레임 보였다 (탭에 60번 올려
/// 12번 찍혔고, 표시를 뗀 뒤에는 0번. `tools/real-frame-flash.ps1`). tao는 창을 보이거나 숨길 때마다
/// 스타일을 새로 쓰면서 그 표시를 되살리므로, 창에 끼어들어 스타일이 바뀌려 할 때마다 떼어 낸다.
///
/// **창을 만든 스레드(메인)에서 불러야 한다** (창에 끼어드는 것은 그 창의 스레드에서만 된다.
/// `windows::plain`이 메인 스레드로 넘긴다).
pub fn plain_frame(window: &tauri::WebviewWindow) {
  let Ok(hwnd) = window.hwnd() else { return };
  let no_round: i32 = DWMWCP_DONOTROUND.0;
  // DWMWA_COLOR_NONE: 테두리를 그리지 않는다.
  let no_border: u32 = 0xFFFF_FFFE;
  let on: i32 = 1;
  unsafe {
    let _ = DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, (&raw const no_round).cast(), 4);
    let _ = DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, (&raw const no_border).cast(), 4);
    let _ = DwmSetWindowAttribute(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, (&raw const on).cast(), 4);

    if !SetWindowSubclass(hwnd, Some(strip_frame_styles), FRAME_SUBCLASS_ID, 0).as_bool() {
      log::warn!("창틀 표시를 떼어 내는 장치를 걸지 못했어요");
      return;
    }
    // 지금 스타일을 그대로 다시 넣으면 `WM_STYLECHANGING`이 와서 창틀 표시가 떨어진다.
    SetWindowLongW(hwnd, GWL_STYLE, GetWindowLongW(hwnd, GWL_STYLE));
    let _ = SetWindowPos(hwnd, None, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
  }
}

const FRAME_SUBCLASS_ID: usize = 0x5e01;
/// 창틀을 만드는 스타일들
const FRAME_STYLES: u32 = WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0;

/// 창 스타일이 바뀌려 할 때 창틀 표시를 빼고 받아들인다 (`plain_frame`이 건다).
///
/// 포커스를 얻거나 잃을 때(`WM_NCACTIVATE`)는 창틀을 다시 그리지 않게 한다 (`lparam`이 -1이면 그리지 않는다).
/// 그냥 두면 Windows가 창틀 표시를 뗀 창에도 왼쪽 위에 "설합" 제목 줄을 그린다. 단축키로 연 서랍에서 보였다.
unsafe extern "system" fn strip_frame_styles(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, id: usize, _data: usize) -> LRESULT {
  if message == WM_STYLECHANGING && wparam.0 as i32 == GWL_STYLE.0 {
    let change = lparam.0 as *mut STYLESTRUCT;
    if !change.is_null() {
      unsafe { (*change).styleNew = ((*change).styleNew & !FRAME_STYLES) | WS_POPUP.0 };
    }
  } else if message == WM_NCACTIVATE {
    return unsafe { DefSubclassProc(hwnd, message, wparam, LPARAM(-1)) };
  } else if message == WM_NCDESTROY {
    let _ = unsafe { RemoveWindowSubclass(hwnd, Some(strip_frame_styles), id) };
  }
  unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

/// 창에서 보이고 마우스를 받는 부분을 사각형 하나로 줄인다 (창의 왼쪽 위에서 잰 물리 픽셀,
/// x·y·폭·높이). `None`이면 창 전체로 되돌린다. 실패하면 false.
///
/// 창 크기는 그대로라서 WebView가 다시 그릴 일이 없다. 잘려 나간 곳의 클릭은 뒤의 창으로 간다.
///
/// **창을 만든 스레드(메인)에서 불러야 한다.** 다른 스레드에서 부르면 성공했다고 답하고도
/// 영역이 바뀌지 않을 때가 있다 (2단계에서 확인: 여섯 번에 한 번꼴. `windows::clip`이 메인 스레드로 넘긴다).
pub fn set_window_clip(window: &tauri::WebviewWindow, clip: Option<(i32, i32, i32, i32)>) -> bool {
  let Ok(hwnd) = window.hwnd() else { return false };
  let region = clip.map(|(x, y, w, h)| unsafe { CreateRectRgn(x, y, x + w, y + h) });
  let ok = unsafe { SetWindowRgn(hwnd, region, true) } != 0;
  // 성공하면 영역은 시스템의 것이 된다. 실패했을 때만 우리가 지운다.
  if let (false, Some(region)) = (ok, region) {
    let _ = unsafe { DeleteObject(HGDIOBJ(region.0)) };
  }
  ok
}

/// 창에 도구 창 표시(`WS_EX_TOOLWINDOW`)를 붙이고 앱 창 표시(`WS_EX_APPWINDOW`)를 뗀다.
/// 도구 창은 Alt+Tab 목록과 작업 표시줄에 나오지 않는다. 다만 앱 창 표시가 함께 있으면 나온다
/// (tao는 창마다 앱 창 표시를 붙여 둔다. 5단계에서 창 스타일을 읽어 확인).
/// 창을 만든 메인 스레드에서 부른다 (`windows::hide_from_switcher`). 실패하면 false.
pub fn hide_from_switcher(window: &tauri::WebviewWindow) -> bool {
  let Ok(hwnd) = window.hwnd() else { return false };
  let tool = WS_EX_TOOLWINDOW.0 as i32;
  let app = WS_EX_APPWINDOW.0 as i32;
  unsafe {
    let style = GetWindowLongW(hwnd, GWL_EXSTYLE);
    let wanted = (style | tool) & !app;
    if style != wanted {
      SetWindowLongW(hwnd, GWL_EXSTYLE, wanted);
    }
    GetWindowLongW(hwnd, GWL_EXSTYLE) & (tool | app) == tool
  }
}

/// 창의 손잡이를 숫자로. 스레드 사이에 들고 다니고 견주는 데만 쓴다.
pub fn window_handle(window: &tauri::WebviewWindow) -> Option<isize> {
  window.hwnd().ok().map(|hwnd| hwnd.0 as isize)
}

/// 지금 맨 앞에 있는(입력을 받는) 창.
pub fn foreground_window() -> Option<isize> {
  let hwnd = unsafe { GetForegroundWindow() };
  (!hwnd.is_invalid()).then_some(hwnd.0 as isize)
}

/// 그 창을 맨 앞으로 되돌린다. 서랍이 글자를 받느라 가져온 포커스를 쓰던 창에 돌려줄 때 쓴다.
/// 그 사이 창이 닫혔으면 실패한다 (false).
pub fn set_foreground_window(handle: isize) -> bool {
  unsafe { SetForegroundWindow(HWND(handle as *mut core::ffi::c_void)) }.as_bool()
}

/// 전체화면 프로그램이나 발표가 화면을 차지하고 있는가 (`fullscreen.rs`가 모아서 판단한다).
/// `monitor`는 탭이 있는 모니터의 사각형(x, y, 폭, 높이, 물리 픽셀)이다.
///
/// - `Some(true)`: 셸이 "방해하지 말라"고 답했거나(전체화면 프로그램, Direct3D 전체화면, 발표 모드),
///   맨 앞 창이 그 모니터를 꽉 채우고 있다. 파워포인트 슬라이드 쇼와 브라우저 전체화면은 둘 다에 잡힌다 (S7).
/// - `None`: 작업 전환(Alt+Tab) 화면이 맨 앞이다. 꽉 찬 창으로 보이지만 전체화면 프로그램이 아니다.
///   바탕 화면(`Progman`, `WorkerW`)과 우리 창은 꽉 차 있어도 세지 않는다.
pub fn fullscreen_probe(monitor: (i32, i32, i32, i32)) -> Option<bool> {
  let front = unsafe { GetForegroundWindow() };
  let class = if front.is_invalid() { String::new() } else { window_class(front) };
  if class == "XamlExplorerHostIslandWindow" {
    return None;
  }
  // QUNS_BUSY(2), QUNS_RUNNING_D3D_FULL_SCREEN(3), QUNS_PRESENTATION_MODE(4)
  if let Ok(state) = unsafe { SHQueryUserNotificationState() } {
    if matches!(state.0, 2..=4) {
      return Some(true);
    }
  }
  if front.is_invalid() || matches!(class.as_str(), "Progman" | "WorkerW") {
    return Some(false);
  }
  let mut owner = 0u32;
  unsafe { GetWindowThreadProcessId(front, Some(&mut owner)) };
  if owner == std::process::id() {
    return Some(false);
  }
  let mut rect = RECT::default();
  if unsafe { GetWindowRect(front, &mut rect) }.is_err() {
    return Some(false);
  }
  let (x, y, w, h) = monitor;
  Some(rect.left == x && rect.top == y && rect.right == x + w && rect.bottom == y + h)
}

fn window_class(hwnd: HWND) -> String {
  let mut name = [0u16; 128];
  let len = unsafe { GetClassNameW(hwnd, &mut name) }.max(0) as usize;
  String::from_utf16_lossy(&name[..len.min(name.len())])
}

/// 클립보드 형식: 유니코드 글 (`CF_UNICODETEXT`)
const CF_UNICODETEXT: u32 = 13;

/// 클립보드에 든 글. 글이 없거나 읽지 못하면 `None`. 앞에서 `max_chars`(UTF-16 단위)까지만 읽는다.
///
/// 링크 서랍은 포커스가 없어서 웹의 붙여넣기 이벤트를 받지 못한다. 사용자가 서랍 위에서 Ctrl+V를
/// 눌렀을 때만 이것으로 대신 읽는다 (`runner.rs`의 `Msg::Paste`).
pub fn clipboard_text(max_chars: usize) -> Option<String> {
  unsafe {
    IsClipboardFormatAvailable(CF_UNICODETEXT).ok()?;
    // 다른 프로그램이 클립보드를 잠깐 쥐고 있을 수 있다. 몇 번 다시 해 본다.
    let opened = (0..5).any(|attempt| {
      if attempt > 0 {
        std::thread::sleep(std::time::Duration::from_millis(10));
      }
      OpenClipboard(None).is_ok()
    });
    if !opened {
      return None;
    }
    let text = GetClipboardData(CF_UNICODETEXT).ok().and_then(|handle| {
      let memory = HGLOBAL(handle.0);
      let units = GlobalSize(memory) / size_of::<u16>();
      let start = GlobalLock(memory).cast::<u16>();
      if start.is_null() {
        return None;
      }
      let all = std::slice::from_raw_parts(start, units.min(max_chars));
      // 글은 0으로 끝난다. 첫 0 앞까지가 내용이다.
      let end = all.iter().position(|&unit| unit == 0).unwrap_or(all.len());
      let text = String::from_utf16_lossy(&all[..end]);
      let _ = GlobalUnlock(memory);
      Some(text)
    });
    let _ = CloseClipboard();
    text
  }
}
