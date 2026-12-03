//! 창 위치와 크기 계산. 창을 만지지 않는 순수한 계산이다.
//!
//! 입력과 결과의 사각형은 모두 물리 픽셀이고, 치수 상수와 세로 위치는 논리 픽셀이다
//! (docs/03-architecture.md 9절). 치수는 docs/02-ux-spec.md 1·2절에서 왔다.

use crate::hover::Kind;
use crate::monitors::Edge;

/// 쉬는 탭 두께의 기본값. 실제 값은 설정의 `tab.restThickness`에서 온다 (`settings.rs`).
#[cfg(test)]
pub const TAB_REST_THICKNESS: f64 = 12.0;
pub const TAB_OUT_THICKNESS: f64 = 46.0;
pub const TAB_HEIGHT: f64 = 112.0;
pub const TAB_GAP: f64 = 8.0;
pub const TAB_DEFAULT_OFFSET_Y: f64 = 96.0; // 작업 영역 위에서
/// 처음 사용 안내 말풍선이 들어갈 폭: 탭과의 틈 16 + 말풍선 270 + 그림자 14 (src/tab/tab.css의 `.tab-hint`).
/// 안내가 남은 동안에만 탭 창을 이만큼 넓혀 둔다. 쉬는 동안에는 넓어진 부분도 잘려 있어 보이지도 눌리지도 않는다.
pub const TAB_HINT_SPACE: f64 = 300.0;

pub const DRAWER_WIDTH: f64 = 760.0; // 탭 열 56 + 몸체 704
pub const DRAWER_TOP_LEAD: f64 = 56.0; // 서랍 위쪽 = 탭 창 위쪽 − 56
pub const DRAWER_MARGIN: f64 = 80.0; // 최대 높이 = 작업 영역 높이 − 80
pub const DRAWER_LINKS_HEIGHT: f64 = 820.0;
/// 앱 서랍 높이는 내용에 맞춘다. 창이 내용을 재서 알려 주고(`drawer_set_height`),
/// 알려 주기 전에는 시안의 높이로 만든다.
pub const DRAWER_APPS_HEIGHT: f64 = 520.0;
pub const DRAWER_APPS_MIN_HEIGHT: f64 = 360.0;
/// 링크 서랍 높이도 내용에 맞춘다 (2026-12-03). 꺼낸 카드(270)와 쪽지 창이 들어갈 만큼은 남기고(520),
/// 시안의 높이(820)보다 커지지는 않는다 (그 뒤로는 목록 안에서 넘긴다).
pub const DRAWER_LINKS_MIN_HEIGHT: f64 = 520.0;
/// 앱 서랍은 칸이 하나뿐이면 폭도 줄인다 (창이 알려 준다). 이보다 좁아지지는 않는다.
pub const DRAWER_MIN_WIDTH: f64 = 400.0;

/// 설정 창의 안쪽 크기 (논리 픽셀).
pub const SETTINGS_WIDTH: f64 = 760.0;
pub const SETTINGS_HEIGHT: f64 = 720.0;
/// 설정 창의 제목 줄 높이 어림값 (논리 픽셀). 가운데를 잡을 때만 쓴다.
const SETTINGS_TITLE_BAR: f64 = 32.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
  pub x: i32,
  pub y: i32,
  pub w: i32,
  pub h: i32,
}

impl Rect {
  pub fn right(&self) -> i32 {
    self.x + self.w
  }

  pub fn bottom(&self) -> i32 {
    self.y + self.h
  }

  pub fn contains(&self, x: f64, y: f64) -> bool {
    x >= self.x as f64 && x < self.right() as f64 && y >= self.y as f64 && y < self.bottom() as f64
  }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Screen {
  /// 모니터 전체
  pub bounds: Rect,
  /// 작업 표시줄을 뺀 작업 영역
  pub work: Rect,
  pub scale: f64,
  pub primary: bool,
}

fn px(logical: f64, scale: f64) -> i32 {
  (logical * scale).round() as i32
}

/// 탭 창의 높이 (논리 픽셀). 켜 둔 탭의 수(	abs, 1이나 2)에 따른다: 탭 112, 간격 8. 둘이면 232, 하나면 112.
pub fn tab_window_height(tabs: usize) -> f64 {
  let tabs = tabs.clamp(1, 2) as f64;
  TAB_HEIGHT * tabs + TAB_GAP * (tabs - 1.0)
}

/// 탭의 세로 위치(논리 픽셀)를 작업 영역 안으로 당긴다.
pub fn clamp_offset(screen: &Screen, offset_y: f64, tabs: usize) -> f64 {
  let max = (screen.work.h as f64 / screen.scale - tab_window_height(tabs)).max(0.0);
  if offset_y.is_finite() { offset_y.clamp(0.0, max) } else { TAB_DEFAULT_OFFSET_Y.min(max) }
}

/// 폭이 `w`인 창을 작업 영역의 그 가장자리에 붙였을 때의 왼쪽 좌표.
fn edge_x(screen: &Screen, edge: Edge, w: i32) -> i32 {
  match edge {
    Edge::Right => screen.work.right() - w,
    Edge::Left => screen.work.x,
  }
}

/// 탭 창의 폭 (물리 픽셀). 늘 나온 두께만큼이고, 처음 사용 안내가 남은 동안(`hint`)에는 말풍선 자리만큼 더 넓다.
fn tab_width(screen: &Screen, hint: bool) -> i32 {
  px(TAB_OUT_THICKNESS + if hint { TAB_HINT_SPACE } else { 0.0 }, screen.scale)
}

/// 탭 창의 사각형. 가장자리에 붙고, 늘 나온 두께만큼의 폭이다 (`hint`면 말풍선 자리만큼 더 넓다).
/// 쉬는 동안에는 `tab_rest_clip`의 띠만 보이게 잘라 둔다.
pub fn tab_rect(screen: &Screen, edge: Edge, offset_y: f64, hint: bool, tabs: usize) -> Rect {
  let w = tab_width(screen, hint);
  Rect {
    x: edge_x(screen, edge, w),
    y: screen.work.y + px(clamp_offset(screen, offset_y, tabs), screen.scale),
    w,
    h: px(tab_window_height(tabs), screen.scale),
  }
}

/// 쉬는 동안 탭 창에서 보이는 띠. 창의 왼쪽 위에서 잰 물리 픽셀이고, 가장자리 쪽의 쉬는 두께만큼이다.
/// 쉬는 두께(`rest`, 논리 픽셀)는 설정의 `tab.restThickness`다.
pub fn tab_rest_clip(screen: &Screen, edge: Edge, rest: f64, hint: bool, tabs: usize) -> Rect {
  let rest = px(rest.clamp(1.0, TAB_OUT_THICKNESS), screen.scale);
  Rect {
    x: match edge {
      Edge::Right => tab_width(screen, hint) - rest,
      Edge::Left => 0,
    },
    y: 0,
    w: rest,
    h: px(tab_window_height(tabs), screen.scale),
  }
}

/// 서랍 창을 처음 만들 때의 높이 (논리 픽셀).
pub fn drawer_height(kind: Kind) -> f64 {
  match kind {
    Kind::Apps => DRAWER_APPS_HEIGHT,
    Kind::Links => DRAWER_LINKS_HEIGHT,
  }
}

/// 창이 알려 준 서랍 높이를 받을 수 있는 값으로 고른다. 앱 서랍은 최소 360, 링크 서랍은 520~820이고,
/// 최대(작업 영역 높이 − 80)는 모니터를 아는 `drawer_rect`가 당긴다.
pub fn fit_height(kind: Kind, wanted: f64) -> f64 {
  if !wanted.is_finite() {
    return drawer_height(kind);
  }
  match kind {
    Kind::Apps => wanted.round().max(DRAWER_APPS_MIN_HEIGHT),
    Kind::Links => wanted.round().clamp(DRAWER_LINKS_MIN_HEIGHT, DRAWER_LINKS_HEIGHT),
  }
}

/// 설정 창의 왼쪽 위 (물리 픽셀): 그 모니터의 작업 영역 가운데. 창이 작업 영역보다 크면 왼쪽 위에 맞춘다
/// (제목 줄이 화면 밖으로 나가면 옮길 수 없다).
pub fn settings_origin(screen: &Screen) -> (i32, i32) {
  let work = screen.work;
  let w = px(SETTINGS_WIDTH, screen.scale);
  let h = px(SETTINGS_HEIGHT + SETTINGS_TITLE_BAR, screen.scale);
  (work.x + ((work.w - w) / 2).max(0), work.y + ((work.h - h) / 2).max(0))
}

/// 창이 알려 준 서랍 폭을 받을 수 있는 값으로 고른다 (400~760). 알려 주지 않았으면 시안의 폭이다.
pub fn fit_width(wanted: Option<f64>) -> f64 {
  match wanted {
    Some(w) if w.is_finite() => w.round().clamp(DRAWER_MIN_WIDTH, DRAWER_WIDTH),
    _ => DRAWER_WIDTH,
  }
}

/// 서랍 창의 사각형과, 그 안에서 탭 열이 놓일 세로 위치(논리 픽셀). `width`와 `height`는 서랍의 크기(논리 픽셀)다.
///
/// 서랍 위쪽은 탭 창 위쪽 − 56이고, 작업 영역 밖으로 나가면 안으로 당긴다.
/// 당겨졌을 때도 서랍 안의 탭 열이 가장자리 탭과 같은 높이에 오도록 두 번째 값을 돌려준다.
pub fn drawer_rect(screen: &Screen, edge: Edge, width: f64, height: f64, offset_y: f64, tabs: usize) -> (Rect, f64) {
  let scale = screen.scale;
  let work = screen.work;
  let tab_top = work.y + px(clamp_offset(screen, offset_y, tabs), scale);

  let max_h = (work.h - px(DRAWER_MARGIN, scale)).max(1);
  let h = px(height, scale).min(max_h);
  let w = px(width, scale).min(work.w);

  let lowest = (work.bottom() - h).max(work.y);
  let y = (tab_top - px(DRAWER_TOP_LEAD, scale)).clamp(work.y, lowest);

  let rect = Rect { x: edge_x(screen, edge, w), y, w, h };
  (rect, (tab_top - y) as f64 / scale)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn 탭을_하나만_켜면_탭_창이_탭_하나_높이다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true);
    assert_eq!(tab_window_height(2), 232.0);
    assert_eq!(tab_window_height(1), 112.0);
    assert_eq!(tab_rect(&s, Edge::Right, 96.0, false, 1), Rect { x: 1874, y: 96, w: 46, h: 112 });
    assert_eq!(tab_rest_clip(&s, Edge::Right, TAB_REST_THICKNESS, false, 1), Rect { x: 34, y: 0, w: 12, h: 112 });
    // 아래로 더 내려갈 수 있다 (작업 영역 1032 − 112).
    assert_eq!(clamp_offset(&s, 5000.0, 1), 920.0);
    assert_eq!(clamp_offset(&s, 5000.0, 2), 800.0);
    // 서랍은 탭 위쪽에서 56 올라간 곳에 놓인다 (탭 수와 상관없다).
    let (rect, tab_top) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, DRAWER_APPS_HEIGHT, 96.0, 1);
    assert_eq!((rect.y, tab_top), (40, 56.0));
  }

  fn screen(x: i32, y: i32, w: i32, h: i32, scale: f64, primary: bool) -> Screen {
    let taskbar = px(48.0, scale);
    Screen {
      bounds: Rect { x, y, w, h },
      work: Rect { x, y, w, h: h - taskbar },
      scale,
      primary,
    }
  }

  #[test]
  fn 설정_창은_그_모니터의_작업_영역_가운데에_놓는다() {
    // 주 모니터 오른쪽에 붙은 두 번째 모니터: 그 모니터 안에 놓인다.
    let second = screen(1920, 0, 1920, 1080, 1.0, false);
    assert_eq!(settings_origin(&second), (1920 + (1920 - 760) / 2, (1032 - 752) / 2));
    // 배율 150%의 노트북 화면(작업 영역 높이 1008)은 창(1128)보다 낮다. 제목 줄이 화면 위로 나가지 않는다.
    let laptop = screen(0, 0, 1920, 1080, 1.5, true);
    assert_eq!(settings_origin(&laptop), ((1920 - 1140) / 2, 0));
  }

  #[test]
  fn 탭_창은_작업_영역_오른쪽_끝에_붙는다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true);
    assert_eq!(tab_rect(&s, Edge::Right, 96.0, false, 2), Rect { x: 1874, y: 96, w: 46, h: 232 });
  }

  #[test]
  fn 쉬는_동안에는_가장자리_쪽_띠만_남긴다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true);
    let clip = tab_rest_clip(&s, Edge::Right, TAB_REST_THICKNESS, false, 2);
    assert_eq!(clip, Rect { x: 34, y: 0, w: 12, h: 232 });
    // 띠의 오른쪽 끝이 창의 오른쪽 끝이다
    assert_eq!(clip.right(), tab_rect(&s, Edge::Right, 96.0, false, 2).w);
  }

  #[test]
  fn 쉬는_두께는_설정을_따른다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true);
    assert_eq!(tab_rest_clip(&s, Edge::Right, 24.0, false, 2), Rect { x: 22, y: 0, w: 24, h: 232 });
    assert_eq!(tab_rest_clip(&s, Edge::Right, 6.0, false, 2), Rect { x: 40, y: 0, w: 6, h: 232 });
    // 창보다 두꺼울 수는 없다.
    assert_eq!(tab_rest_clip(&s, Edge::Right, 500.0, false, 2), Rect { x: 0, y: 0, w: 46, h: 232 });
  }

  #[test]
  fn 안내가_남은_동안에는_말풍선_자리만큼_넓고_쉬는_띠는_그대로_가장자리에_있다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true);
    let rect = tab_rect(&s, Edge::Right, 96.0, true, 2);
    assert_eq!(rect, Rect { x: 1920 - 346, y: 96, w: 346, h: 232 });
    // 쉬는 동안 보이는 띠는 넓히지 않았을 때와 화면의 같은 자리다.
    let clip = tab_rest_clip(&s, Edge::Right, TAB_REST_THICKNESS, true, 2);
    assert_eq!(clip, Rect { x: 334, y: 0, w: 12, h: 232 });
    assert_eq!(rect.x + clip.x, tab_rect(&s, Edge::Right, 96.0, false, 2).x + tab_rest_clip(&s, Edge::Right, TAB_REST_THICKNESS, false, 2).x);

    // 왼쪽 가장자리: 창은 화면 끝에서 시작해 안쪽으로 넓어지고, 띠는 창의 왼쪽 끝에 있다.
    assert_eq!(tab_rect(&s, Edge::Left, 96.0, true, 2), Rect { x: 0, y: 96, w: 346, h: 232 });
    assert_eq!(tab_rest_clip(&s, Edge::Left, TAB_REST_THICKNESS, true, 2), Rect { x: 0, y: 0, w: 12, h: 232 });
  }

  #[test]
  fn 배율이_있으면_물리_픽셀로_커진다() {
    let s = screen(1920, 0, 2880, 1800, 1.5, false);
    assert_eq!(tab_rect(&s, Edge::Right, 96.0, false, 2), Rect { x: 1920 + 2880 - 69, y: 144, w: 69, h: 348 });
    assert_eq!(tab_rest_clip(&s, Edge::Right, TAB_REST_THICKNESS, false, 2), Rect { x: 69 - 18, y: 0, w: 18, h: 348 });
  }

  #[test]
  fn 탭_세로_위치는_작업_영역_안에_머문다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true); // 작업 영역 높이 1032
    assert_eq!(clamp_offset(&s, -50.0, 2), 0.0);
    assert_eq!(clamp_offset(&s, 400.0, 2), 400.0);
    assert_eq!(clamp_offset(&s, 5000.0, 2), 800.0);
    assert_eq!(clamp_offset(&s, f64::NAN, 2), 96.0);
    assert_eq!(tab_rect(&s, Edge::Right, 5000.0, false, 2).bottom(), 1032);
  }

  #[test]
  fn 서랍은_탭_위쪽에서_56_올라간_곳에_놓인다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true);
    let (rect, tab_top) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, DRAWER_LINKS_HEIGHT, 96.0, 2);
    assert_eq!(rect, Rect { x: 1160, y: 40, w: 760, h: 820 });
    assert_eq!(tab_top, 56.0);

    let (rect, _) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, DRAWER_APPS_HEIGHT, 96.0, 2);
    assert_eq!(rect, Rect { x: 1160, y: 40, w: 760, h: 520 });
  }

  #[test]
  fn 앱_서랍_높이는_최소_360이고_작업_영역보다_커지지_않는다() {
    assert_eq!(fit_height(Kind::Apps, 434.2), 434.0);
    assert_eq!(fit_height(Kind::Apps, 120.0), 360.0);
    assert_eq!(fit_height(Kind::Apps, f64::NAN), 520.0);
    // 링크 서랍은 꺼낸 카드가 들어갈 만큼(520)은 남기고, 시안의 높이(820)보다 커지지 않는다.
    assert_eq!(fit_height(Kind::Links, 300.0), 520.0);
    assert_eq!(fit_height(Kind::Links, 613.4), 613.0);
    assert_eq!(fit_height(Kind::Links, 2000.0), 820.0);
    assert_eq!(fit_height(Kind::Links, f64::NAN), 820.0);
    // 폭은 400~760이고, 알려 주지 않으면 시안의 폭이다. 좁은 서랍도 가장자리에 붙는다.
    assert_eq!(fit_width(None), 760.0);
    assert_eq!(fit_width(Some(449.0)), 449.0);
    assert_eq!(fit_width(Some(100.0)), 400.0);
    assert_eq!(fit_width(Some(5000.0)), 760.0);
    let wide = screen(0, 0, 1920, 1080, 1.0, true);
    let (rect, _) = drawer_rect(&wide, Edge::Right, 449.0, 520.0, 96.0, 2);
    assert_eq!((rect.x, rect.w), (1920 - 449, 449));
    let (rect, _) = drawer_rect(&wide, Edge::Left, 449.0, 520.0, 96.0, 2);
    assert_eq!((rect.x, rect.w), (0, 449));

    let s = screen(0, 0, 1920, 1080, 1.0, true); // 작업 영역 높이 1032
    let (rect, _) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, fit_height(Kind::Apps, 434.0), 96.0, 2);
    assert_eq!(rect, Rect { x: 1160, y: 40, w: 760, h: 434 });
    // 내용이 아주 많으면 작업 영역 높이 − 80까지만 커진다 (그 뒤로는 서랍 안에서 스크롤한다).
    let (rect, _) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, fit_height(Kind::Apps, 3000.0), 96.0, 2);
    assert_eq!(rect.h, 952);
    assert!(rect.bottom() <= 1032);
  }

  #[test]
  fn 서랍이_작업_영역_밖으로_나가면_안으로_당기고_탭_열은_제자리에_둔다() {
    let s = screen(0, 0, 1920, 1080, 1.0, true);

    // 탭이 맨 위: 서랍은 위로 나갈 수 없으므로 탭 열이 서랍 맨 위에 붙는다
    let (rect, tab_top) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, DRAWER_LINKS_HEIGHT, 0.0, 2);
    assert_eq!(rect.y, 0);
    assert_eq!(tab_top, 0.0);

    // 탭이 맨 아래: 서랍은 작업 영역 아래에 맞춰지고 탭 열은 그만큼 내려간다
    let (rect, tab_top) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, DRAWER_LINKS_HEIGHT, 800.0, 2);
    assert_eq!(rect.bottom(), 1032);
    assert_eq!(tab_top, 800.0 - rect.y as f64);
    assert_eq!(tab_top + tab_window_height(2), rect.h as f64);
  }

  #[test]
  fn 화면이_낮으면_서랍_높이를_줄인다() {
    let s = screen(0, 0, 1366, 768, 1.0, true); // 작업 영역 높이 720
    let (rect, _) = drawer_rect(&s, Edge::Right, DRAWER_WIDTH, DRAWER_LINKS_HEIGHT, 96.0, 2);
    assert_eq!(rect.h, 640);
    assert!(rect.y >= 0 && rect.bottom() <= 720);
  }

  #[test]
  fn 왼쪽_가장자리에_붙이면_좌우가_뒤집힌다() {
    // 보조 모니터가 주 모니터 왼쪽에 있고 배율이 다르다.
    let s = screen(-2880, 0, 2880, 1800, 1.5, false);
    assert_eq!(tab_rect(&s, Edge::Left, 96.0, false, 2), Rect { x: -2880, y: 144, w: 69, h: 348 });
    // 쉬는 띠는 창의 왼쪽 끝(화면 끝 쪽)에 남는다.
    assert_eq!(tab_rest_clip(&s, Edge::Left, TAB_REST_THICKNESS, false, 2), Rect { x: 0, y: 0, w: 18, h: 348 });
    let (rect, tab_top) = drawer_rect(&s, Edge::Left, DRAWER_WIDTH, DRAWER_LINKS_HEIGHT, 96.0, 2);
    assert_eq!(rect, Rect { x: -2880, y: 60, w: 1140, h: 1230 });
    assert_eq!(tab_top, 56.0);
  }

  #[test]
  fn 사각형_안팎을_가린다() {
    let r = Rect { x: 100, y: 100, w: 50, h: 50 };
    assert!(r.contains(100.0, 100.0));
    assert!(r.contains(149.9, 149.9));
    assert!(!r.contains(150.0, 120.0));
    assert!(!r.contains(99.0, 120.0));
  }
}
