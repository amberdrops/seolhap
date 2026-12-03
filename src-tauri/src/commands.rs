//! 창과 상태 명령, 설정 명령 (docs/03-architecture.md 4절). 데이터 명령은 `library/commands.rs`에 있다.
//!
//! 명령은 입력을 `runner.rs`에 보내기만 하고 바로 끝난다. 창을 만지는 일은 그쪽 스레드가 한다.

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, State, WebviewWindow};

use crate::hover::{CloseReason, Input, Kind, OpenReason};
use crate::monitors::{Edge, Spot, SpotOption};
use crate::runner::{AnchorState, Config, DrawerState, HotkeyStatus, Msg, Runner};
use crate::settings::SettingsStore;
use crate::storage::DataDir;

/// 다른 서랍으로 들고 넘어가는 검색어의 길이 한도 (글자 수)
const SEARCH_MAX: usize = 200;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PointerPhase {
  Enter,
  Leave,
}

/// 명령을 보낸 창이 서랍 창이면 그 종류.
fn sender(window: &WebviewWindow) -> Option<Kind> {
  Kind::from_label(window.label())
}

fn hover(runner: &Runner, window: &WebviewWindow, input: Input) {
  runner.send(Msg::Hover { input, from: sender(window) });
}

/// 탭에 마우스가 들어오면 탭 창의 보이는 부분을 나온 두께로 넓히고, 나가면 쉬는 두께로 줄인다.
#[tauri::command]
pub fn tab_pointer(runner: State<'_, Runner>, tab: Kind, phase: PointerPhase) {
  let _ = tab; // 어느 탭이든 보이는 폭은 같다. 인자는 기록과 뒤 단계를 위해 받는다.
  runner.send(Msg::TabPointer { out: matches!(phase, PointerPhase::Enter) });
}

#[tauri::command]
pub fn tab_get_offset(runner: State<'_, Runner>) -> f64 {
  runner.tab_offset()
}

/// 탭의 세로 위치를 바꾼다. 작업 영역 안으로 당겨서 적용하고, 설정의 `anchors`에 기억한다.
#[tauri::command]
pub fn tab_set_offset(runner: State<'_, Runner>, offset_y: f64) {
  runner.send(Msg::TabOffset(offset_y));
}

/// 서랍을 연다. 다른 서랍이 열려 있으면 그 자리에서 바꾼다 (어느 창이 청해도 받는다).
/// `search`를 주면 그 검색어를 들고 넘어가고, 서랍 창이 포커스를 가져와 검색창에 커서를 둔다.
#[tauri::command]
pub fn drawer_open(runner: State<'_, Runner>, kind: Kind, reason: OpenReason, search: Option<String>) {
  // 검색어는 창이 받아 검색창에 넣을 것이다. 터무니없이 긴 것은 받지 않는다.
  let search = search.filter(|text| !text.trim().is_empty()).map(|text| text.chars().take(SEARCH_MAX).collect());
  runner.send(Msg::Open { kind, reason, search });
}

/// 전역 단축키가 잡혀 있는가. 다른 프로그램이 쓰고 있어 잡지 못한 것은 false다.
#[tauri::command]
pub fn hotkey_status(runner: State<'_, Runner>) -> HotkeyStatus {
  runner.hotkey_status()
}

#[tauri::command]
pub fn drawer_close(runner: State<'_, Runner>, window: WebviewWindow, reason: CloseReason) {
  hover(&runner, &window, Input::Close { reason });
}

#[tauri::command]
pub fn drawer_pointer(runner: State<'_, Runner>, window: WebviewWindow, inside: bool) {
  hover(&runner, &window, Input::Pointer { inside });
}

#[tauri::command]
pub fn drawer_hold(runner: State<'_, Runner>, window: WebviewWindow, hold: bool, why: String) {
  hover(&runner, &window, Input::Hold { hold, why });
}

#[tauri::command]
pub fn drawer_pin(runner: State<'_, Runner>, window: WebviewWindow, pinned: bool) {
  hover(&runner, &window, Input::Pin { pinned });
}

// ── 설정 ──

#[tauri::command]
pub fn settings_get(settings: State<'_, SettingsStore>) -> Value {
  settings.get()
}

/// 설정을 일부만 바꾼다. 바뀐 뒤의 설정 전체를 돌려준다.
/// 범위를 벗어난 값은 범위 안으로 당겨서 받는다 (docs/04-data-model.md 3절).
#[tauri::command]
pub fn settings_set(app: AppHandle, settings: State<'_, SettingsStore>, runner: State<'_, Runner>, patch: Value) -> Value {
  let before = settings.view();
  let after = settings.set(patch);
  let view = settings.view();
  // 닫힘 지연, 쉬는 탭 두께, 단축키, 전체화면 중 숨기기는 Rust도 쓴다.
  runner.send(Msg::Configure(Config::from_settings(&view)));
  if before.behavior.autostart != view.behavior.autostart {
    sync_autostart(&app, view.behavior.autostart);
  }
  if view.links.fetch_favicon_online && !before.links.fetch_favicon_online {
    // 방금 켰다. 아이콘이 없는 카드들의 것을 받아 온다.
    crate::links::online::fetch_missing_later(&app);
  }
  after
}

/// "Windows 시작 시 실행"을 설정에 맞춘다. 시작할 때와 설정이 바뀔 때 부른다. 이미 맞으면 건드리지 않는다.
///
/// 늘 **사용자 계정의 Run 키**(`HKCU\…\Run`)에 적는다. 관리자 권한이 필요 없고, 관리자 권한으로
/// 돌고 있어도 다른 사용자에게는 걸지 않는다. autostart 플러그인은 권한이 되면 시스템 전체의 키에
/// 적어서(6단계에서 확인) 그 밑의 `auto-launch` 크레이트를 직접 쓴다.
/// 실행파일 경로는 따옴표로 싼다 (경로에 빈칸이 있어도 되게).
pub fn sync_autostart(app: &AppHandle, wanted: bool) {
  use auto_launch::{AutoLaunchBuilder, WindowsEnableMode};
  let Ok(exe) = std::env::current_exe() else { return };
  let built = AutoLaunchBuilder::new()
    .set_app_name(&app.package_info().name)
    .set_app_path(&format!("\"{}\"", exe.display()))
    .set_windows_enable_mode(WindowsEnableMode::CurrentUser)
    .build();
  let launcher = match built {
    Ok(launcher) => launcher,
    Err(error) => {
      log::warn!("Windows 시작 시 실행을 맞추지 못했어요: {error}");
      return;
    }
  };
  if launcher.is_enabled().unwrap_or(false) == wanted {
    return;
  }
  let result = if wanted { launcher.enable() } else { launcher.disable() };
  if let Err(error) = result {
    log::warn!("Windows 시작 시 실행을 {} 못했어요: {error}", if wanted { "켜지" } else { "끄지" });
  }
}

// ── 자리, 설정 창, 데이터 폴더 (6단계) ──

/// 지금 탭을 둘 수 있는 자리들. 다른 모니터와 맞닿지 않은 가장자리만 나온다.
#[tauri::command]
pub fn anchor_options(runner: State<'_, Runner>) -> Vec<SpotOption> {
  runner.anchor_options()
}

/// 탭이 붙어 있는 자리. 탭 창은 이것으로 좌우를 뒤집을지 정한다.
#[tauri::command]
pub fn anchor_get(runner: State<'_, Runner>) -> Option<AnchorState> {
  runner.anchor()
}

/// 탭을 붙일 자리를 바꾼다. 지금 모니터 구성의 자리로 기억한다.
#[tauri::command]
pub fn anchor_set(runner: State<'_, Runner>, monitor: String, edge: Edge) {
  runner.send(Msg::Anchor(Spot { monitor, edge }));
}

/// 설정 창을 연다. 이미 열려 있으면 앞으로 가져온다.
#[tauri::command]
pub fn settings_open(runner: State<'_, Runner>) {
  runner.send(Msg::Settings);
}

/// 데이터 폴더를 탐색기로 연다. 아직 아무것도 저장하지 않아 폴더가 없으면 만든다.
#[tauri::command]
pub fn data_dir_open(dir: State<'_, DataDir>) -> Result<(), String> {
  std::fs::create_dir_all(&dir.root).map_err(|error| format!("데이터 폴더를 만들지 못했어요: {error}"))?;
  crate::apps::launch::open_folder(&dir.root)
}

/// 서랍 창이 뜨자마자 부른다. 지금 상태를 돌려주고, 그릴 준비가 됐음을 알린다.
#[tauri::command]
pub fn drawer_state(runner: State<'_, Runner>, window: WebviewWindow) -> DrawerState {
  if let Some(kind) = sender(&window) {
    runner.send(Msg::Ready(kind));
  }
  runner.drawer_state()
}

/// 서랍이 내용에 맞는 높이(논리 픽셀)를 알린다. 최소·최대 안으로 당겨 창 높이를 맞춘다.
/// 앱 서랍은 칸이 하나뿐일 때 폭(`width`)도 알린다. 알리지 않으면 시안의 폭이다.
#[tauri::command]
pub fn drawer_set_height(runner: State<'_, Runner>, window: WebviewWindow, height: f64, width: Option<f64>) {
  if let Some(kind) = sender(&window) {
    runner.send(Msg::DrawerSize { kind, width, height });
  }
}

/// 글자를 입력하려고 서랍 창에 포커스를 가져오거나(`focus`가 true), 쓰던 창에 돌려준다.
#[tauri::command]
pub fn drawer_focus(runner: State<'_, Runner>, window: WebviewWindow, focus: bool) {
  if let Some(kind) = sender(&window) {
    runner.send(Msg::Focus { kind, on: focus });
  }
}
