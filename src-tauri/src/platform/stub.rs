//! Windows가 아닌 OS용 빈 구현. 빌드만 되게 한다 (지원 대상이 아니다).

pub fn mouse_button_down() -> bool {
  false
}

/// 한 번에 바꾸는 방법이 없다. false를 돌려주면 부른 쪽이 Tauri 함수로 따로 바꾼다.
pub fn set_window_rect(_window: &tauri::WebviewWindow, _x: i32, _y: i32, _w: i32, _h: i32) -> bool {
  false
}

/// 쌓인 순서를 바꾸는 방법이 없다. 그대로 둔다.
pub fn raise_window(_window: &tauri::WebviewWindow) -> bool {
  true
}

/// Windows가 창 둘레에 그리는 테두리를 끄는 일이다. 다른 OS에서는 할 일이 없다.
pub fn plain_frame(_window: &tauri::WebviewWindow) {}

/// 자르는 방법이 없다. 창 전체가 보이는 채로 둔다.
pub fn set_window_clip(_window: &tauri::WebviewWindow, _clip: Option<(i32, i32, i32, i32)>) -> bool {
  true
}

/// 작업 전환 목록에서 빼는 방법이 없다.
pub fn hide_from_switcher(_window: &tauri::WebviewWindow) -> bool {
  true
}

pub fn window_handle(_window: &tauri::WebviewWindow) -> Option<isize> {
  None
}

pub fn foreground_window() -> Option<isize> {
  None
}

pub fn set_foreground_window(_handle: isize) -> bool {
  false
}

/// 전체화면을 알아내는 방법이 없다. 숨기지 않는다.
pub fn fullscreen_probe(_monitor: (i32, i32, i32, i32)) -> Option<bool> {
  Some(false)
}

/// 클립보드를 읽는 방법이 없다.
pub fn clipboard_text(_max_chars: usize) -> Option<String> {
  None
}
