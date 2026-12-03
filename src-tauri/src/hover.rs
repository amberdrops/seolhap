//! 서랍 여닫기 상태 기계 (docs/02-ux-spec.md 2절, docs/03-architecture.md 3절).
//!
//! 창을 만지지 않는 순수한 계산이다. 입력과 지금 시각(ms)을 받아 상태를 바꾸고,
//! 창에 해야 할 일을 [`Effect`] 목록으로 돌려준다. 실제로 창을 움직이는 것은 `runner.rs`다.
//! 시각을 밖에서 받기 때문에 타이머 없이 테스트할 수 있다.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
  Apps,
  Links,
}

impl Kind {
  /// 창 라벨 (docs/03-architecture.md 1절)
  pub fn label(self) -> &'static str {
    match self {
      Kind::Apps => "drawer-apps",
      Kind::Links => "drawer-links",
    }
  }

  pub fn from_label(label: &str) -> Option<Kind> {
    match label {
      "drawer-apps" => Some(Kind::Apps),
      "drawer-links" => Some(Kind::Links),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
  Closed,
  Opening,
  Open,
  Closing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpenReason {
  Hover,
  Click,
  Hotkey,
  Tray,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloseReason {
  /// 마우스가 나간 뒤 닫힘 지연이 지남 (기계가 스스로 만든다)
  Leave,
  /// 서랍 바깥을 클릭함
  Outside,
  Esc,
  /// 서랍 안의 열린 쪽 탭을 다시 누름
  Tab,
  /// 항목을 실행함
  Launch,
  Hotkey,
  Tray,
}

impl CloseReason {
  /// 고정했거나 닫힘을 막아 둔 동안에는 듣지 않는 이유인가.
  fn is_automatic(self) -> bool {
    matches!(self, CloseReason::Leave | CloseReason::Outside)
  }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Input {
  /// `search`면 검색하려고 여는 것이다 (다른 서랍에서 검색어를 들고 넘어올 때).
  /// 단축키로 열 때(`OpenReason::Hotkey`)도 그렇다. 서랍 창이 포커스를 가져가 검색창에 글자를 받는다.
  Open { kind: Kind, reason: OpenReason, search: bool },
  /// 전역 단축키: 그 서랍이 열려 있으면 닫고, 아니면 검색하려고 연다 (다른 서랍이 열려 있으면 바꾼다)
  Toggle { kind: Kind },
  Close { reason: CloseReason },
  /// 마우스가 서랍 창 안에 있는가
  Pointer { inside: bool },
  /// 끌기·메뉴·편집 중에는 닫히지 않게 막는다. `why`마다 따로 센다.
  Hold { hold: bool, why: String },
  Pin { pinned: bool },
  /// 서랍 창이 글자를 받느라 포커스를 가져갔는가 (검색창, 이름 고치기). 놓았거나 잃었으면 false
  Typing { on: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
  /// 서랍 창을 제자리에 놓고 보인다 (없으면 만든다)
  ShowDrawer(Kind),
  HideDrawer(Kind),
  ShowTab,
  HideTab,
  /// 전역 Esc를 잡거나 놓는다. 서랍은 포커스가 없어서 키 입력을 직접 받지 못한다.
  WatchEsc(bool),
  /// 서랍 창에 포커스를 가져온다 (검색하려고 열었다). 창이 아직 뜨는 중이면 뜬 뒤에 가져온다
  FocusDrawer(Kind),
  /// 바뀐 상태를 창들에 알린다 (`drawer://state`)
  Announce,
}

/// 시간 값 (ms). 닫힘 지연은 설정에서 온다 (`runner.rs`가 `set_close_delay`로 넣는다).
#[derive(Clone, Copy, Debug)]
pub struct Timing {
  pub open_ms: u64,
  pub close_ms: u64,
  pub close_delay_ms: u64,
}

impl Default for Timing {
  fn default() -> Self {
    Timing { open_ms: OPEN_MS, close_ms: CLOSE_MS, close_delay_ms: 400 }
  }
}

/// 미끄러져 나오고 들어가는 시간 (docs/02-ux-spec.md 2절). 창의 `--open-ms`, `--close-ms`와 같다.
const OPEN_MS: u64 = 220;
const CLOSE_MS: u64 = 160;
/// "움직임 줄이기"를 켰을 때의 페이드 시간. 창의 `--fade-ms`와 같다.
const FADE_MS: u64 = 80;

#[derive(Debug)]
pub struct Hover {
  timing: Timing,
  phase: Phase,
  /// 닫혀 있지 않을 때의 서랍
  kind: Option<Kind>,
  pinned: bool,
  holds: BTreeSet<String>,
  pointer_inside: bool,
  /// 서랍 창이 포커스를 가져가 글자를 받는 중이다. 그동안에는 마우스가 나가도 닫지 않는다
  /// (바깥을 누르면 닫는다). docs/02-ux-spec.md 2절 "닫히지 않는 경우"
  typing: bool,
  /// 마우스 없이 열었다 (단축키, 트레이). 마우스가 서랍 밖에 있어도 한 번 들어오기 전에는
  /// 닫힘 지연을 걸지 않는다
  await_entry: bool,
  /// 검색하려고 열었다. 창이 검색창에 커서를 둔다 (`drawer://state`의 `focusSearch`)
  search: bool,
  /// 미끄러지며 열리는가. 서랍 안에서 다른 탭으로 바꿀 때는 그 자리에서 바로 바뀐다.
  slide: bool,
  /// 열림·닫힘 움직임이 끝나는 시각
  anim_due: Option<u64>,
  /// 닫힘 지연이 끝나는 시각
  close_due: Option<u64>,
}

impl Hover {
  pub fn new(timing: Timing) -> Self {
    Hover {
      timing,
      phase: Phase::Closed,
      kind: None,
      pinned: false,
      holds: BTreeSet::new(),
      pointer_inside: false,
      typing: false,
      await_entry: false,
      search: false,
      slide: true,
      anim_due: None,
      close_due: None,
    }
  }

  /// 서랍 창이 글자를 받는 중인가. 그동안의 Esc는 창에 먼저 묻는다 (검색어부터 지운다. `runner.rs`).
  pub fn typing(&self) -> bool {
    self.typing
  }

  /// 검색하려고 연 서랍인가.
  pub fn search(&self) -> bool {
    self.search
  }

  pub fn phase(&self) -> Phase {
    self.phase
  }

  pub fn kind(&self) -> Option<Kind> {
    self.kind
  }

  pub fn pinned(&self) -> bool {
    self.pinned
  }

  pub fn slide(&self) -> bool {
    self.slide
  }

  /// 닫힘을 막아 둔 것이 있는가 (메뉴, 물음 창, 이름 고치기, 끌기).
  /// 그동안의 Esc는 서랍이 아니라 열려 있는 그것을 닫는다 (`runner.rs`).
  pub fn held(&self) -> bool {
    !self.holds.is_empty()
  }

  /// 닫힘 지연을 바꾼다 (설정의 `open.closeDelayMs`). 이미 세고 있는 지연은 그대로 두고
  /// 다음부터 새 값으로 센다.
  pub fn set_close_delay(&mut self, ms: u64) {
    self.timing.close_delay_ms = ms;
  }

  /// 설정의 "움직임 줄이기"를 따른다. 켜면 창이 미끄러지지 않고 80ms 페이드로 그리므로,
  /// 움직임이 끝나는 때(서랍 창을 숨기고 탭을 다시 보이는 때)도 그만큼 당긴다.
  /// 이미 시작한 움직임은 그대로 두고 다음부터 새 값으로 센다.
  pub fn set_reduced_motion(&mut self, reduced: bool) {
    (self.timing.open_ms, self.timing.close_ms) = if reduced { (FADE_MS, FADE_MS) } else { (OPEN_MS, CLOSE_MS) };
  }

  fn is_showing(&self) -> bool {
    matches!(self.phase, Phase::Opening | Phase::Open)
  }

  /// 다음에 `tick`을 불러야 하는 시각
  pub fn next_due(&self) -> Option<u64> {
    match (self.anim_due, self.close_due) {
      (Some(a), Some(c)) => Some(a.min(c)),
      (a, c) => a.or(c),
    }
  }

  /// 바깥 클릭을 지켜봐야 하는가. 마우스가 서랍 밖에 있고 닫혀도 되는 동안만이다.
  /// 링크 서랍 위에서의 Ctrl+V를 대신 들을 때인가. 서랍 창은 포커스가 없어 키 입력을 받지 못한다.
  /// 링크 서랍이 보이고, 마우스가 그 위에 있고, 메뉴나 편집 창이 열려 있지 않을 때만 듣는다
  /// (그 밖에는 Ctrl+V가 쓰던 프로그램으로 가야 한다).
  pub fn wants_paste(&self) -> bool {
    self.is_showing() && self.kind == Some(Kind::Links) && self.pointer_inside && self.holds.is_empty()
  }

  pub fn watches_outside(&self) -> bool {
    self.is_showing() && !self.pointer_inside && !self.pinned && self.holds.is_empty()
  }

  pub fn handle(&mut self, input: Input, now: u64) -> Vec<Effect> {
    match input {
      Input::Open { kind, reason, search } => self.open(kind, reason, search, now),
      Input::Toggle { kind } => {
        if self.is_showing() && self.kind == Some(kind) {
          self.close(CloseReason::Hotkey, now)
        } else {
          self.open(kind, OpenReason::Hotkey, true, now)
        }
      }
      Input::Close { reason } => self.close(reason, now),
      Input::Pointer { inside } => {
        self.pointer_inside = inside;
        if inside {
          self.await_entry = false;
        }
        self.arm_close(now);
        Vec::new()
      }
      Input::Typing { on } => {
        self.typing = on && self.is_showing();
        if !on {
          // 글자를 다 쳤거나 다른 창으로 넘어갔다. 마우스가 밖에 있으면 이제 닫힘 지연을 센다.
          self.await_entry = false;
        }
        self.arm_close(now);
        Vec::new()
      }
      Input::Hold { hold, why } => {
        if hold && self.is_showing() {
          self.holds.insert(why);
        } else {
          self.holds.remove(&why);
        }
        self.arm_close(now);
        Vec::new()
      }
      Input::Pin { pinned } => {
        if !self.is_showing() || self.pinned == pinned {
          return Vec::new();
        }
        self.pinned = pinned;
        self.arm_close(now);
        // 고정해 둔 동안에는 Esc를 다른 프로그램에 돌려준다.
        vec![Effect::WatchEsc(!pinned), Effect::Announce]
      }
    }
  }

  /// 시각이 된 일을 처리한다.
  pub fn tick(&mut self, now: u64) -> Vec<Effect> {
    let mut effects = Vec::new();
    if self.anim_due.is_some_and(|due| due <= now) {
      self.anim_due = None;
      match self.phase {
        Phase::Opening => {
          self.phase = Phase::Open;
          effects.push(Effect::Announce);
        }
        Phase::Closing => {
          self.phase = Phase::Closed;
          if let Some(kind) = self.kind.take() {
            effects.push(Effect::HideDrawer(kind));
          }
          effects.extend([Effect::ShowTab, Effect::Announce]);
        }
        Phase::Closed | Phase::Open => {}
      }
    }
    if self.close_due.is_some_and(|due| due <= now) {
      self.close_due = None;
      effects.extend(self.close(CloseReason::Leave, now));
    }
    effects
  }

  fn open(&mut self, kind: Kind, reason: OpenReason, search: bool, now: u64) -> Vec<Effect> {
    // 단축키로 열 때는 늘 검색하려는 것이다.
    let search = search || reason == OpenReason::Hotkey;
    // 단축키와 트레이로 열 때는 마우스가 서랍 위에 없다.
    let unattended = matches!(reason, OpenReason::Hotkey | OpenReason::Tray);
    // 포커스는 새 서랍을 보인 바로 뒤, 옛 서랍을 숨기기 전에 가져온다 (옛 서랍이 쥐고 있던 포커스를 넘겨받는다).
    let focus = search.then_some(Effect::FocusDrawer(kind));

    let mut effects = match (self.phase, self.kind) {
      // 이미 그 서랍이 열려 있다
      (Phase::Opening | Phase::Open, Some(current)) if current == kind => return Vec::new(),

      // 서랍 안에서 다른 탭을 눌렀다: 미끄러짐 없이 그 자리에서 바꾼다. 고정은 이어 간다.
      (Phase::Opening | Phase::Open, Some(current)) => {
        self.phase = Phase::Open;
        self.kind = Some(kind);
        self.slide = false;
        self.holds.clear();
        self.pointer_inside = true;
        self.anim_due = None;
        self.close_due = None;
        vec![Some(Effect::ShowDrawer(kind)), focus, Some(Effect::HideDrawer(current))]
      }

      // 닫히는 중에 다시 열었다
      (Phase::Closing, Some(current)) => {
        self.begin_opening(kind, now);
        if current == kind {
          vec![Some(Effect::WatchEsc(true)), focus]
        } else {
          vec![Some(Effect::HideDrawer(current)), Some(Effect::ShowDrawer(kind)), Some(Effect::WatchEsc(true)), focus]
        }
      }

      _ => {
        self.begin_opening(kind, now);
        vec![Some(Effect::ShowDrawer(kind)), Some(Effect::HideTab), Some(Effect::WatchEsc(true)), focus]
      }
    };
    self.search = search;
    self.typing = search;
    self.await_entry = unattended;
    if unattended {
      // 실제 위치는 창을 보인 뒤 runner가 한 번 읽어 바로잡는다.
      self.pointer_inside = false;
    }
    effects.push(Some(Effect::Announce));
    effects.into_iter().flatten().collect()
  }

  fn begin_opening(&mut self, kind: Kind, now: u64) {
    self.phase = Phase::Opening;
    self.kind = Some(kind);
    self.slide = true;
    self.pinned = false;
    self.holds.clear();
    // 머무르기와 클릭으로 열 때 마우스는 서랍이 나올 자리 위에 있다.
    // 실제 위치는 창을 보인 뒤 runner가 한 번 읽어 바로잡는다.
    self.pointer_inside = true;
    self.anim_due = Some(now + self.timing.open_ms);
    self.close_due = None;
  }

  fn close(&mut self, reason: CloseReason, now: u64) -> Vec<Effect> {
    if !self.is_showing() {
      return Vec::new();
    }
    if reason.is_automatic() && (self.pinned || !self.holds.is_empty()) {
      return Vec::new();
    }
    self.phase = Phase::Closing;
    self.slide = true;
    self.pinned = false;
    self.holds.clear();
    self.typing = false;
    self.await_entry = false;
    self.search = false;
    self.anim_due = Some(now + self.timing.close_ms);
    self.close_due = None;
    vec![Effect::WatchEsc(false), Effect::Announce]
  }

  /// 닫힘 지연을 걸거나 푼다. 이미 걸려 있으면 다시 세지 않는다.
  ///
  /// 마우스가 나갔어도 글자를 받는 중이거나, 마우스 없이 열어 아직 한 번도 들어오지 않았으면 걸지 않는다.
  /// 그동안에도 바깥을 누르면 닫힌다 (`watches_outside`).
  fn arm_close(&mut self, now: u64) {
    if self.watches_outside() && !self.typing && !self.await_entry {
      self.close_due.get_or_insert(now + self.timing.close_delay_ms);
    } else {
      self.close_due = None;
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn machine() -> Hover {
    Hover::new(Timing::default())
  }

  fn open(kind: Kind) -> Input {
    Input::Open { kind, reason: OpenReason::Hover, search: false }
  }

  fn toggle(kind: Kind) -> Input {
    Input::Toggle { kind }
  }

  fn hold(hold: bool, why: &str) -> Input {
    Input::Hold { hold, why: why.to_string() }
  }

  /// 앱 서랍을 열고 열림 움직임이 끝난 상태 (시각 220)
  fn opened() -> Hover {
    let mut m = machine();
    m.handle(open(Kind::Apps), 0);
    m.tick(220);
    assert_eq!(m.phase(), Phase::Open);
    m
  }

  #[test]
  fn 열면_서랍을_보이고_탭을_숨긴다() {
    let mut m = machine();
    let effects = m.handle(open(Kind::Apps), 0);
    assert_eq!(
      effects,
      vec![Effect::ShowDrawer(Kind::Apps), Effect::HideTab, Effect::WatchEsc(true), Effect::Announce]
    );
    assert_eq!(m.phase(), Phase::Opening);
    assert_eq!(m.next_due(), Some(220));
    assert!(m.tick(219).is_empty());
    assert_eq!(m.tick(220), vec![Effect::Announce]);
    assert_eq!(m.phase(), Phase::Open);
    assert_eq!(m.next_due(), None);
  }

  #[test]
  fn 움직임을_줄이면_여닫는_움직임을_80ms로_센다() {
    let mut m = machine();
    m.set_reduced_motion(true);
    m.handle(open(Kind::Apps), 0);
    assert_eq!(m.next_due(), Some(80));
    assert_eq!(m.tick(80), vec![Effect::Announce]);
    assert_eq!(m.phase(), Phase::Open);
    m.handle(Input::Close { reason: CloseReason::Esc }, 1000);
    assert_eq!(m.next_due(), Some(1080));
    assert_eq!(m.tick(1080), vec![Effect::HideDrawer(Kind::Apps), Effect::ShowTab, Effect::Announce]);

    // 다시 끄면 원래 시간으로 돌아간다.
    m.set_reduced_motion(false);
    m.handle(open(Kind::Apps), 2000);
    assert_eq!(m.next_due(), Some(2220));
  }

  #[test]
  fn 마우스가_나가면_닫힘_지연_뒤에_닫힌다() {
    let mut m = opened();
    m.handle(Input::Pointer { inside: false }, 1000);
    assert_eq!(m.next_due(), Some(1400));
    assert!(m.tick(1399).is_empty());
    assert_eq!(m.tick(1400), vec![Effect::WatchEsc(false), Effect::Announce]);
    assert_eq!(m.phase(), Phase::Closing);
    assert_eq!(m.tick(1560), vec![Effect::HideDrawer(Kind::Apps), Effect::ShowTab, Effect::Announce]);
    assert_eq!(m.phase(), Phase::Closed);
    assert_eq!(m.kind(), None);
  }

  #[test]
  fn 지연_안에_돌아오면_닫히지_않는다() {
    let mut m = opened();
    m.handle(Input::Pointer { inside: false }, 1000);
    m.handle(Input::Pointer { inside: true }, 1300);
    assert_eq!(m.next_due(), None);
    assert!(m.tick(5000).is_empty());
    assert_eq!(m.phase(), Phase::Open);
  }

  #[test]
  fn 나갔다는_알림이_거듭_와도_지연을_다시_세지_않는다() {
    let mut m = opened();
    m.handle(Input::Pointer { inside: false }, 1000);
    m.handle(Input::Pointer { inside: false }, 1300);
    assert_eq!(m.next_due(), Some(1400));
  }

  #[test]
  fn 열리는_중에_나가도_닫힘_지연이_걸린다() {
    let mut m = machine();
    m.handle(open(Kind::Links), 0);
    m.handle(Input::Pointer { inside: false }, 50);
    assert_eq!(m.next_due(), Some(220));
    m.tick(220);
    assert_eq!(m.next_due(), Some(450));
    m.tick(450);
    assert_eq!(m.phase(), Phase::Closing);
  }

  #[test]
  fn 고정하면_마우스가_나가도_바깥을_눌러도_닫히지_않는다() {
    let mut m = opened();
    assert_eq!(m.handle(Input::Pin { pinned: true }, 300), vec![Effect::WatchEsc(false), Effect::Announce]);
    m.handle(Input::Pointer { inside: false }, 1000);
    assert_eq!(m.next_due(), None);
    assert!(!m.watches_outside());
    assert!(m.handle(Input::Close { reason: CloseReason::Outside }, 1100).is_empty());
    assert_eq!(m.phase(), Phase::Open);

    // 고정을 풀면 그때부터 지연을 센다
    assert_eq!(m.handle(Input::Pin { pinned: false }, 2000), vec![Effect::WatchEsc(true), Effect::Announce]);
    assert_eq!(m.next_due(), Some(2400));
  }

  #[test]
  fn 고정해도_탭을_다시_누르면_닫힌다() {
    let mut m = opened();
    m.handle(Input::Pin { pinned: true }, 300);
    let effects = m.handle(Input::Close { reason: CloseReason::Tab }, 400);
    assert_eq!(effects, vec![Effect::WatchEsc(false), Effect::Announce]);
    assert_eq!(m.phase(), Phase::Closing);
    assert!(!m.pinned());
  }

  #[test]
  fn 닫힘을_막아_둔_동안에는_닫히지_않는다() {
    let mut m = opened();
    m.handle(hold(true, "drag"), 500);
    m.handle(hold(true, "menu"), 600);
    m.handle(Input::Pointer { inside: false }, 1000);
    assert_eq!(m.next_due(), None);

    m.handle(hold(false, "drag"), 1500);
    assert_eq!(m.next_due(), None, "막는 이유가 하나라도 남아 있으면 닫히지 않는다");

    m.handle(hold(false, "menu"), 2000);
    assert_eq!(m.next_due(), Some(2400));
  }

  #[test]
  fn 닫힌_서랍에_건_막기는_남지_않는다() {
    let mut m = machine();
    m.handle(hold(true, "drag"), 0);
    m.handle(open(Kind::Apps), 10);
    m.tick(230);
    m.handle(Input::Pointer { inside: false }, 1000);
    assert_eq!(m.next_due(), Some(1400));
  }

  #[test]
  fn esc와_바깥_클릭은_바로_닫는다() {
    for reason in [CloseReason::Esc, CloseReason::Outside] {
      let mut m = opened();
      m.handle(Input::Pointer { inside: false }, 1000);
      let effects = m.handle(Input::Close { reason }, 1100);
      assert_eq!(effects, vec![Effect::WatchEsc(false), Effect::Announce]);
      assert_eq!(m.phase(), Phase::Closing);
      assert_eq!(m.next_due(), Some(1260));
    }
  }

  #[test]
  fn 바깥_클릭은_마우스가_밖에_있을_때만_지켜본다() {
    let mut m = opened();
    assert!(!m.watches_outside());
    m.handle(Input::Pointer { inside: false }, 1000);
    assert!(m.watches_outside());
    m.handle(hold(true, "menu"), 1100);
    assert!(!m.watches_outside());
  }

  #[test]
  fn 다른_탭을_누르면_그_자리에서_서랍이_바뀐다() {
    let mut m = opened();
    m.handle(Input::Pin { pinned: true }, 300);
    let effects = m.handle(open(Kind::Links), 400);
    assert_eq!(
      effects,
      vec![Effect::ShowDrawer(Kind::Links), Effect::HideDrawer(Kind::Apps), Effect::Announce]
    );
    assert_eq!(m.phase(), Phase::Open);
    assert_eq!(m.kind(), Some(Kind::Links));
    assert!(!m.slide());
    assert!(m.pinned(), "고정은 이어 간다");
  }

  #[test]
  fn 같은_서랍을_다시_열라고_하면_아무_일도_없다() {
    let mut m = opened();
    assert!(m.handle(open(Kind::Apps), 300).is_empty());
  }

  #[test]
  fn 닫히는_중에_다시_열_수_있다() {
    let mut m = opened();
    m.handle(Input::Close { reason: CloseReason::Esc }, 1000);
    let effects = m.handle(open(Kind::Apps), 1050);
    assert_eq!(effects, vec![Effect::WatchEsc(true), Effect::Announce]);
    assert_eq!(m.phase(), Phase::Opening);
    assert!(m.tick(1160).is_empty(), "닫힘 타이머는 사라졌다");
    m.tick(1270);
    assert_eq!(m.phase(), Phase::Open);

    let mut m = opened();
    m.handle(Input::Close { reason: CloseReason::Esc }, 1000);
    let effects = m.handle(open(Kind::Links), 1050);
    assert_eq!(
      effects,
      vec![
        Effect::HideDrawer(Kind::Apps),
        Effect::ShowDrawer(Kind::Links),
        Effect::WatchEsc(true),
        Effect::Announce
      ]
    );
  }

  #[test]
  fn 닫힘_지연을_바꾸면_다음부터_새_값으로_센다() {
    let mut m = opened();
    m.set_close_delay(1000);
    m.handle(Input::Pointer { inside: false }, 300);
    assert_eq!(m.next_due(), Some(1300));
    assert!(m.tick(1299).is_empty());
    assert_eq!(m.tick(1300), vec![Effect::WatchEsc(false), Effect::Announce]);

    // 지연이 0이면 나가자마자 닫힌다.
    let mut m = opened();
    m.set_close_delay(0);
    m.handle(Input::Pointer { inside: false }, 300);
    assert_eq!(m.tick(300), vec![Effect::WatchEsc(false), Effect::Announce]);
  }

  #[test]
  fn 붙여넣기는_링크_서랍_위에_마우스가_있고_아무것도_열려_있지_않을_때만_듣는다() {
    // 앱 서랍에서는 듣지 않는다.
    let mut m = opened();
    m.handle(Input::Pointer { inside: true }, 300);
    assert!(!m.wants_paste());

    let mut m = machine();
    assert!(!m.wants_paste());
    // 열 때는 마우스가 서랍 위에 있다고 보고 시작한다 (창을 보인 뒤 실제 위치로 바로잡는다).
    m.handle(open(Kind::Links), 0);
    assert!(m.wants_paste());
    m.handle(Input::Pointer { inside: false }, 5);
    assert!(!m.wants_paste(), "마우스가 서랍 밖에 있다");
    m.handle(Input::Pointer { inside: true }, 10);
    assert!(m.wants_paste());

    // 메뉴나 편집 창이 열려 있는 동안에는 듣지 않는다 (입력창에 붙여넣을 수 있어야 한다).
    m.handle(hold(true, "face"), 20);
    assert!(!m.wants_paste());
    m.handle(hold(false, "face"), 30);
    assert!(m.wants_paste());

    // 고정해 둔 서랍도 마우스가 위에 있을 때만 듣는다.
    m.handle(Input::Pin { pinned: true }, 40);
    assert!(m.wants_paste());
    m.handle(Input::Pointer { inside: false }, 50);
    assert!(!m.wants_paste());

    // 닫히는 중에는 듣지 않는다.
    m.handle(Input::Pointer { inside: true }, 60);
    m.handle(Input::Close { reason: CloseReason::Tab }, 70);
    assert!(!m.wants_paste());
  }

  // ── 5단계: 단축키와 검색 ──

  #[test]
  fn 단축키로_열면_포커스를_가져오고_검색하려고_연_것으로_친다() {
    let mut m = machine();
    let effects = m.handle(toggle(Kind::Apps), 0);
    assert_eq!(
      effects,
      vec![
        Effect::ShowDrawer(Kind::Apps),
        Effect::HideTab,
        Effect::WatchEsc(true),
        Effect::FocusDrawer(Kind::Apps),
        Effect::Announce
      ]
    );
    assert_eq!(m.phase(), Phase::Opening);
    assert!(m.search());
    assert!(m.typing());

    // 머무르기나 클릭으로 열 때는 포커스를 가져오지 않는다.
    let mut m = machine();
    let effects = m.handle(open(Kind::Apps), 0);
    assert!(!effects.contains(&Effect::FocusDrawer(Kind::Apps)));
    assert!(!m.search());
    assert!(!m.typing());
  }

  #[test]
  fn 같은_단축키를_다시_누르면_닫힌다() {
    let mut m = machine();
    m.handle(toggle(Kind::Links), 0);
    m.tick(220);
    assert_eq!(m.handle(toggle(Kind::Links), 1000), vec![Effect::WatchEsc(false), Effect::Announce]);
    assert_eq!(m.phase(), Phase::Closing);
    assert!(!m.search());
    assert!(!m.typing());

    // 머무르기로 연 서랍도, 고정해 둔 서랍도 그 서랍의 단축키로 닫힌다.
    let mut m = opened();
    m.handle(Input::Pin { pinned: true }, 300);
    m.handle(toggle(Kind::Apps), 400);
    assert_eq!(m.phase(), Phase::Closing);

    // 닫히는 중에 또 누르면 다시 열린다 (창은 아직 떠 있으니 포커스만 가져온다).
    let effects = m.handle(toggle(Kind::Apps), 450);
    assert_eq!(effects, vec![Effect::WatchEsc(true), Effect::FocusDrawer(Kind::Apps), Effect::Announce]);
    assert_eq!(m.phase(), Phase::Opening);
  }

  #[test]
  fn 다른_서랍의_단축키를_누르면_그_자리에서_바뀌고_포커스를_넘겨받는다() {
    let mut m = opened();
    let effects = m.handle(toggle(Kind::Links), 400);
    // 새 서랍이 포커스를 가져온 뒤에 옛 서랍을 숨긴다. 그 사이 쓰던 창으로 포커스가 돌아가지 않는다.
    assert_eq!(
      effects,
      vec![
        Effect::ShowDrawer(Kind::Links),
        Effect::FocusDrawer(Kind::Links),
        Effect::HideDrawer(Kind::Apps),
        Effect::Announce
      ]
    );
    assert_eq!(m.kind(), Some(Kind::Links));
    assert!(!m.slide());
    assert!(m.search());
  }

  #[test]
  fn 검색어를_들고_다른_서랍으로_넘어가면_검색하려고_연_것이다() {
    let mut m = opened();
    let effects = m.handle(Input::Open { kind: Kind::Links, reason: OpenReason::Click, search: true }, 400);
    assert_eq!(
      effects,
      vec![
        Effect::ShowDrawer(Kind::Links),
        Effect::FocusDrawer(Kind::Links),
        Effect::HideDrawer(Kind::Apps),
        Effect::Announce
      ]
    );
    assert!(m.search());
    assert!(m.typing());

    // 그 뒤에 탭을 눌러 그냥 바꾸면 검색하려는 것이 아니다.
    m.handle(open(Kind::Apps), 500);
    assert!(!m.search());
    assert!(!m.typing());
  }

  #[test]
  fn 글자를_받는_동안에는_마우스가_나가도_닫히지_않는다() {
    // 머무르기로 열고 검색창을 눌렀다.
    let mut m = opened();
    m.handle(Input::Typing { on: true }, 300);
    assert!(m.typing());
    m.handle(Input::Pointer { inside: false }, 1000);
    assert_eq!(m.next_due(), None);
    assert!(m.tick(60_000).is_empty());
    assert_eq!(m.phase(), Phase::Open);

    // 그동안에도 바깥을 누르면 닫힌다.
    assert!(m.watches_outside());
    assert_eq!(m.handle(Input::Close { reason: CloseReason::Outside }, 61_000), vec![Effect::WatchEsc(false), Effect::Announce]);
  }

  #[test]
  fn 글자를_다_쳤거나_다른_창으로_넘어가면_그때부터_닫힘_지연을_센다() {
    let mut m = opened();
    m.handle(Input::Typing { on: true }, 300);
    m.handle(Input::Pointer { inside: false }, 1000);
    m.handle(Input::Typing { on: false }, 5000);
    assert!(!m.typing());
    assert_eq!(m.next_due(), Some(5400));
    m.tick(5400);
    assert_eq!(m.phase(), Phase::Closing);

    // 마우스가 서랍 위에 있으면 그대로 열려 있다.
    let mut m = opened();
    m.handle(Input::Typing { on: true }, 300);
    m.handle(Input::Typing { on: false }, 5000);
    assert_eq!(m.next_due(), None);
    assert_eq!(m.phase(), Phase::Open);
  }

  #[test]
  fn 단축키로_연_서랍은_마우스가_밖에_있어도_닫히지_않는다() {
    let mut m = machine();
    m.handle(toggle(Kind::Apps), 0);
    // 창을 보인 뒤 읽은 마우스 위치: 서랍 밖이다.
    m.handle(Input::Pointer { inside: false }, 10);
    m.tick(220);
    assert_eq!(m.phase(), Phase::Open);
    assert_eq!(m.next_due(), None);
    // 바깥을 누르는 것은 지켜본다.
    assert!(m.watches_outside());
    assert!(m.tick(60_000).is_empty());

    // 포커스를 잃으면(다른 창으로 넘어가면) 닫힘 지연을 센다.
    m.handle(Input::Typing { on: false }, 70_000);
    assert_eq!(m.next_due(), Some(70_400));
  }

  #[test]
  fn 마우스_없이_연_서랍은_마우스가_한_번_들어왔다_나가야_닫힘_지연을_센다() {
    // 트레이로 열면 포커스는 가져오지 않지만 마우스는 서랍 밖에 있다.
    let mut m = machine();
    let effects = m.handle(Input::Open { kind: Kind::Apps, reason: OpenReason::Tray, search: false }, 0);
    assert!(!effects.contains(&Effect::FocusDrawer(Kind::Apps)));
    assert!(!m.typing());
    m.handle(Input::Pointer { inside: false }, 10);
    m.tick(220);
    assert_eq!(m.next_due(), None, "아직 한 번도 들어오지 않았다");

    m.handle(Input::Pointer { inside: true }, 3000);
    m.handle(Input::Pointer { inside: false }, 4000);
    assert_eq!(m.next_due(), Some(4400));

    // 열 때 마우스가 마침 서랍 자리에 있었으면 보통 서랍과 같다.
    let mut m = machine();
    m.handle(Input::Open { kind: Kind::Apps, reason: OpenReason::Tray, search: false }, 0);
    m.handle(Input::Pointer { inside: true }, 10);
    m.handle(Input::Pointer { inside: false }, 1000);
    assert_eq!(m.next_due(), Some(220), "열림 움직임이 먼저 끝난다");
    m.tick(220);
    assert_eq!(m.next_due(), Some(1400));
  }

  #[test]
  fn 닫힌_서랍에는_글자를_받는다는_알림이_남지_않는다() {
    let mut m = machine();
    m.handle(Input::Typing { on: true }, 0);
    assert!(!m.typing());

    // 닫히면 지워진다. 다음에 머무르기로 열면 보통 서랍이다.
    let mut m = machine();
    m.handle(toggle(Kind::Apps), 0);
    m.tick(220);
    m.handle(Input::Close { reason: CloseReason::Esc }, 300);
    m.tick(460);
    m.handle(open(Kind::Apps), 1000);
    m.tick(1220);
    assert!(!m.typing());
    assert!(!m.search());
    m.handle(Input::Pointer { inside: false }, 2000);
    assert_eq!(m.next_due(), Some(2400));
  }

  #[test]
  fn 글자를_받는_동안에는_붙여넣기를_대신_듣지_않아도_된다() {
    // 링크 서랍을 단축키로 열었다: 마우스는 밖이라 듣지 않는다 (창이 직접 받는다).
    let mut m = machine();
    m.handle(toggle(Kind::Links), 0);
    assert!(!m.wants_paste());
  }

  #[test]
  fn 닫힌_뒤에_다시_열면_고정이_풀려_있다() {
    let mut m = opened();
    m.handle(Input::Pin { pinned: true }, 300);
    m.handle(Input::Close { reason: CloseReason::Esc }, 400);
    m.tick(560);
    m.handle(open(Kind::Apps), 1000);
    assert!(!m.pinned());
  }

  #[test]
  fn 닫혀_있을_때는_닫기와_고정을_듣지_않는다() {
    let mut m = machine();
    assert!(m.handle(Input::Close { reason: CloseReason::Esc }, 0).is_empty());
    assert!(m.handle(Input::Pin { pinned: true }, 0).is_empty());
    m.handle(Input::Pointer { inside: false }, 0);
    assert_eq!(m.next_due(), None);
    assert_eq!(m.phase(), Phase::Closed);
  }
}
