//! 모니터 구성: 구성 키, 바깥 가장자리 판정, 탭을 붙일 자리 고르기
//! (docs/02-ux-spec.md 6절, docs/03-architecture.md 9절).
//!
//! 창을 만지지 않는 순수한 계산이다. 모니터 목록은 `windows::displays`가 읽어 준다.

use serde::{Deserialize, Serialize};

use crate::windows::placement::Screen;

/// 탭이 붙는 가장자리.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
  Left,
  Right,
}

/// 연결된 모니터 하나.
#[derive(Clone, Debug, PartialEq)]
pub struct Display {
  /// Windows가 붙인 이름 (`\\.\DISPLAY1`). 설정의 `anchors`에 이 이름으로 기억한다
  pub name: String,
  pub screen: Screen,
}

/// 탭을 붙일 자리: 어느 모니터의 어느 가장자리.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spot {
  pub monitor: String,
  pub edge: Edge,
}

/// 설정 화면이 보여 줄 자리 하나 (`anchor_options` 명령).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SpotOption {
  pub monitor: String,
  pub edge: Edge,
  /// 화면에 그대로 보일 이름. 예: "오른쪽 모니터의 오른쪽"
  pub label: String,
  /// 지금 탭이 붙어 있는 자리인가
  pub current: bool,
}

/// 모니터 구성 키. 모든 모니터의 (이름, 폭, 높이, x, y)를 이름순으로 이어 붙인 글의 해시다.
/// 같은 구성이면 다시 켜도 같은 값이어야 하므로 표준 라이브러리의 해시(판마다 달라질 수 있다)를
/// 쓰지 않고 FNV-1a를 직접 센다.
pub fn config_key(displays: &[Display]) -> String {
  let mut parts: Vec<String> = displays
    .iter()
    .map(|d| format!("{}|{}|{}|{}|{}", d.name, d.screen.bounds.w, d.screen.bounds.h, d.screen.bounds.x, d.screen.bounds.y))
    .collect();
  parts.sort();
  let mut hash: u32 = 0x811c_9dc5;
  for byte in parts.join(";").bytes() {
    hash ^= u32::from(byte);
    hash = hash.wrapping_mul(0x0100_0193);
  }
  format!("{hash:08x}")
}

/// 그 모니터의 그 가장자리가 다른 모니터와 맞닿아 있지 않은가.
/// 맞닿은 가장자리에서는 마우스가 옆 화면으로 넘어가 버려 머무르기가 되지 않는다.
pub fn is_outer(display: &Display, edge: Edge, all: &[Display]) -> bool {
  let me = display.screen.bounds;
  !all.iter().any(|other| {
    let it = other.screen.bounds;
    let touching = match edge {
      Edge::Right => it.x == me.right(),
      Edge::Left => it.right() == me.x,
    };
    it != me && touching && it.y < me.bottom() && it.bottom() > me.y
  })
}

/// 왼쪽에서 오른쪽, 위에서 아래 순서.
fn ordered(displays: &[Display]) -> Vec<&Display> {
  let mut sorted: Vec<&Display> = displays.iter().collect();
  sorted.sort_by_key(|d| (d.screen.bounds.x, d.screen.bounds.y));
  sorted
}

/// 지금 탭을 둘 수 있는 자리들. 화면에 놓인 순서(왼쪽부터)로 준다.
pub fn spots(displays: &[Display]) -> Vec<Spot> {
  let mut out = Vec::new();
  for display in ordered(displays) {
    for edge in [Edge::Left, Edge::Right] {
      if is_outer(display, edge, displays) {
        out.push(Spot { monitor: display.name.clone(), edge });
      }
    }
  }
  out
}

/// 기본 자리: 주 모니터의 오른쪽. 그 자리가 다른 모니터와 맞닿아 있으면 가장 오른쪽 모니터의 오른쪽.
pub fn default_spot(displays: &[Display]) -> Option<Spot> {
  let primary = displays.iter().find(|d| d.screen.primary).or_else(|| displays.first())?;
  let chosen = if is_outer(primary, Edge::Right, displays) {
    primary
  } else {
    displays.iter().max_by_key(|d| d.screen.bounds.right())?
  };
  Some(Spot { monitor: chosen.name.clone(), edge: Edge::Right })
}

/// 기억해 둔 자리를 지금 쓸 수 있으면 그것을, 아니면 기본 자리를 고른다.
/// (모니터가 빠졌거나, 옆에 다른 모니터가 붙어 그 가장자리가 더는 바깥이 아닐 수 있다.)
pub fn resolve(displays: &[Display], wanted: Option<&Spot>) -> Option<Spot> {
  let usable = wanted.filter(|spot| find(displays, &spot.monitor).is_some_and(|d| is_outer(d, spot.edge, displays)));
  usable.cloned().or_else(|| default_spot(displays))
}

pub fn find<'a>(displays: &'a [Display], monitor: &str) -> Option<&'a Display> {
  displays.iter().find(|d| d.name == monitor)
}

/// 자리의 이름. 모니터가 하나면 "화면 오른쪽", 둘이면 "오른쪽 모니터의 오른쪽",
/// 셋 이상이면 "왼쪽에서 2번째 모니터의 왼쪽".
pub fn describe(displays: &[Display], spot: &Spot) -> String {
  let side = match spot.edge {
    Edge::Left => "왼쪽",
    Edge::Right => "오른쪽",
  };
  let sorted = ordered(displays);
  let Some(at) = sorted.iter().position(|d| d.name == spot.monitor) else {
    return format!("화면 {side}");
  };
  match sorted.len() {
    1 => format!("화면 {side}"),
    2 => {
      let side_by_side = sorted[0].screen.bounds.x != sorted[1].screen.bounds.x;
      let which = match (side_by_side, at) {
        (true, 0) => "왼쪽",
        (true, _) => "오른쪽",
        (false, 0) => "위쪽",
        (false, _) => "아래쪽",
      };
      format!("{which} 모니터의 {side}")
    }
    _ => format!("왼쪽에서 {}번째 모니터의 {side}", at + 1),
  }
}

/// 설정 화면에 보여 줄 자리 목록.
pub fn options(displays: &[Display], current: Option<&Spot>) -> Vec<SpotOption> {
  spots(displays)
    .into_iter()
    .map(|spot| SpotOption {
      label: describe(displays, &spot),
      current: current == Some(&spot),
      monitor: spot.monitor,
      edge: spot.edge,
    })
    .collect()
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::windows::placement::Rect;

  fn display(name: &str, x: i32, y: i32, w: i32, h: i32, primary: bool) -> Display {
    let bounds = Rect { x, y, w, h };
    Display { name: name.into(), screen: Screen { bounds, work: Rect { h: h - 48, ..bounds }, scale: 1.0, primary } }
  }

  fn spot(monitor: &str, edge: Edge) -> Spot {
    Spot { monitor: monitor.into(), edge }
  }

  fn dual() -> Vec<Display> {
    vec![display("A", 0, 0, 1920, 1080, true), display("B", 1920, 0, 2560, 1440, false)]
  }

  #[test]
  fn 모니터가_하나면_양쪽_가장자리를_다_쓸_수_있다() {
    let one = vec![display("A", 0, 0, 1920, 1080, true)];
    assert_eq!(spots(&one), [spot("A", Edge::Left), spot("A", Edge::Right)]);
    assert_eq!(default_spot(&one), Some(spot("A", Edge::Right)));
    assert_eq!(default_spot(&[]), None);
    assert_eq!(describe(&one, &spot("A", Edge::Left)), "화면 왼쪽");
  }

  #[test]
  fn 듀얼_모니터는_바깥_가장자리_두_곳만_쓸_수_있다() {
    let two = dual();
    assert_eq!(spots(&two), [spot("A", Edge::Left), spot("B", Edge::Right)]);
    let labels: Vec<String> = options(&two, Some(&spot("B", Edge::Right))).into_iter().map(|o| o.label).collect();
    assert_eq!(labels, ["왼쪽 모니터의 왼쪽", "오른쪽 모니터의 오른쪽"]);
    assert_eq!(options(&two, Some(&spot("B", Edge::Right))).iter().map(|o| o.current).collect::<Vec<_>>(), [false, true]);
  }

  #[test]
  fn 주_모니터_오른쪽이_맞닿아_있으면_가장_오른쪽_모니터가_기본_자리다() {
    assert_eq!(default_spot(&dual()), Some(spot("B", Edge::Right)));
    // 보조 모니터가 왼쪽에 있으면 주 모니터의 오른쪽이 바깥이다.
    let left = vec![display("A", 0, 0, 1920, 1080, true), display("B", -1920, 0, 1920, 1080, false)];
    assert_eq!(default_spot(&left), Some(spot("A", Edge::Right)));
  }

  #[test]
  fn 세로로_겹치지_않으면_맞닿은_것이_아니다() {
    let diagonal = vec![display("A", 0, 0, 1920, 1080, true), display("B", 1920, 1080, 1920, 1080, false)];
    assert_eq!(spots(&diagonal).len(), 4);
    // 위아래로 쌓은 모니터도 좌우 가장자리는 모두 바깥이다.
    let stacked = vec![display("A", 0, 0, 1920, 1080, true), display("B", 0, 1080, 1920, 1080, false)];
    assert_eq!(spots(&stacked).len(), 4);
    assert_eq!(describe(&stacked, &spot("B", Edge::Right)), "아래쪽 모니터의 오른쪽");
  }

  #[test]
  fn 기억해_둔_자리를_쓸_수_없으면_기본_자리로_간다() {
    let two = dual();
    let wanted = spot("A", Edge::Left);
    assert_eq!(resolve(&two, Some(&wanted)), Some(wanted.clone()));
    // 안쪽 가장자리는 쓸 수 없다.
    assert_eq!(resolve(&two, Some(&spot("A", Edge::Right))), Some(spot("B", Edge::Right)));
    // 빠진 모니터의 자리
    let one = vec![display("A", 0, 0, 1920, 1080, true)];
    assert_eq!(resolve(&one, Some(&spot("B", Edge::Right))), Some(spot("A", Edge::Right)));
    assert_eq!(resolve(&one, None), Some(spot("A", Edge::Right)));
  }

  #[test]
  fn 구성_키는_순서와_상관없고_구성이_바뀌면_달라진다() {
    let two = dual();
    let swapped = vec![two[1].clone(), two[0].clone()];
    let key = config_key(&two);
    assert_eq!(key.len(), 8);
    assert_eq!(key, config_key(&swapped));
    assert_ne!(key, config_key(&two[..1]));
    // 해상도나 배치가 달라져도 다른 구성이다.
    let moved = vec![two[0].clone(), display("B", 1920, 200, 2560, 1440, false)];
    assert_ne!(key, config_key(&moved));
    // 다시 켜도 같은 값이어야 한다 (설정 파일에 남는 값이다).
    assert_eq!(config_key(&[display("\\\\.\\DISPLAY1", 0, 0, 1920, 1080, true)]), "40508413");
  }

  #[test]
  fn 모니터가_셋이면_왼쪽에서_몇_번째인지로_부른다() {
    let three = vec![display("B", 1920, 0, 1920, 1080, true), display("A", 0, 0, 1920, 1080, false), display("C", 3840, 0, 1920, 1080, false)];
    assert_eq!(spots(&three), [spot("A", Edge::Left), spot("C", Edge::Right)]);
    assert_eq!(describe(&three, &spot("C", Edge::Right)), "왼쪽에서 3번째 모니터의 오른쪽");
  }
}
