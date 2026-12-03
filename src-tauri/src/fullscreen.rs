//! 전체화면·발표 감지 (docs/02-ux-spec.md 7절, docs/03-architecture.md 6절).
//!
//! 화면을 읽는 일은 `platform::fullscreen_probe`가 하고, 여기서는 그 결과를 모아
//! "탭을 숨길 것인가"만 정한다. 창을 만지지 않는 순수한 계산이다.
//!
//! - 꽉 찬 화면이 **두 번 연속** 보여야 숨긴다. Alt+Tab 화면처럼 잠깐 꽉 차는 창에 깜빡이지 않게.
//! - 끝난 것은 한 번만 봐도 바로 되돌린다 ("끝나면 2초 안에 다시 보인다". 점검 주기가 1.5초다).
//! - 알 수 없는 순간(작업 전환 화면이 맨 앞)에는 지금 상태를 그대로 둔다.

/// 숨기려면 연속으로 이만큼 꽉 찬 화면이 보여야 한다
const NEEDED: u8 = 2;

#[derive(Debug, Default)]
pub struct Detector {
  hidden: bool,
  streak: u8,
}

impl Detector {
  /// 전체화면이나 발표 때문에 숨어 있어야 하는가.
  pub fn hidden(&self) -> bool {
    self.hidden
  }

  /// 이번에 읽은 결과를 넣는다. `None`은 알 수 없음이다. 숨김 여부가 바뀌었으면 true.
  pub fn feed(&mut self, busy: Option<bool>) -> bool {
    let before = self.hidden;
    match busy {
      Some(true) => {
        self.streak = self.streak.saturating_add(1);
        if self.streak >= NEEDED {
          self.hidden = true;
        }
      }
      Some(false) => {
        self.streak = 0;
        self.hidden = false;
      }
      None => {}
    }
    before != self.hidden
  }

  /// 설정에서 껐다. 숨기고 있었으면 true.
  pub fn reset(&mut self) -> bool {
    let was = self.hidden;
    *self = Detector::default();
    was
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn 두_번_연속_꽉_차야_숨긴다() {
    let mut d = Detector::default();
    assert!(!d.feed(Some(true)));
    assert!(!d.hidden());
    assert!(d.feed(Some(true)));
    assert!(d.hidden());
    // 이미 숨긴 뒤에는 바뀐 것이 없다.
    assert!(!d.feed(Some(true)));
  }

  #[test]
  fn 잠깐_꽉_찬_화면에는_숨기지_않는다() {
    let mut d = Detector::default();
    assert!(!d.feed(Some(true)));
    assert!(!d.feed(Some(false)));
    assert!(!d.feed(Some(true)));
    assert!(!d.hidden());
  }

  #[test]
  fn 끝나면_바로_되돌린다() {
    let mut d = Detector::default();
    d.feed(Some(true));
    d.feed(Some(true));
    assert!(d.feed(Some(false)));
    assert!(!d.hidden());
  }

  #[test]
  fn 알_수_없는_순간에는_그대로_둔다() {
    let mut d = Detector::default();
    d.feed(Some(true));
    // 작업 전환 화면이 끼어도 세던 것을 잃지 않는다.
    assert!(!d.feed(None));
    assert!(d.feed(Some(true)));
    assert!(!d.feed(None));
    assert!(d.hidden());
  }

  #[test]
  fn 설정에서_끄면_처음으로_돌아간다() {
    let mut d = Detector::default();
    d.feed(Some(true));
    d.feed(Some(true));
    assert!(d.reset());
    assert!(!d.hidden());
    assert!(!d.reset());
  }
}
