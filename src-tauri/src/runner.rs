//! 상태 기계를 돌리는 스레드.
//!
//! 명령과 단축키가 보낸 입력을 하나씩 받아 `hover.rs`에 넘기고, 나온 효과를 창에 실행한다.
//! 창을 만지는 일은 모두 이 스레드 하나에서 차례대로 한다. 그래서
//! - 명령은 입력을 보내기만 하고 바로 끝난다 (메인 스레드를 붙잡지 않는다),
//! - 여는 일과 닫는 일이 겹쳐 들어와도 순서가 뒤섞이지 않는다.
//!
//! 닫힘 지연과 움직임 시간은 따로 타이머를 두지 않고, 다음 입력을 기다리는 시간으로 센다.

use std::collections::HashSet;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::fullscreen::Detector;
use crate::hover::{CloseReason, Effect, Hover, Input, Kind, OpenReason, Phase, Timing};
use crate::monitors::{self, Display, Edge, Spot, SpotOption};
use crate::platform;
use crate::settings::{SettingsStore, TabShow, View};
use crate::tray;
use crate::windows::{self, placement};

/// 모니터 구성과 전체화면 상태를 살피는 간격 (docs/03-architecture.md 9절). 늘 도는 주기 작업은 이것 하나다.
const CHECK_EVERY_MS: u64 = 1500;
/// 트레이의 "잠시 숨기기"가 탭을 숨겨 두는 시간
pub const SNOOZE_MS: u64 = 60 * 60 * 1000;

/// 바깥 클릭을 지켜보는 동안 마우스 단추를 읽는 간격.
/// 마우스가 서랍 밖에 있고 닫혀도 되는 동안(보통 닫힘 지연 0.4초)에만 돈다.
const OUTSIDE_POLL: Duration = Duration::from_millis(25);
/// 서랍을 보인 뒤 탭 창을 숨기기까지 기다리는 시간. 서랍이 미끄러져 나와 탭 자리를 덮을 때까지다.
///
/// 서랍을 보이면서 탭 창을 곧바로 숨기면, 숨겼다 보인 서랍 창의 첫 그림이 화면에 오르기까지 두 프레임쯤
/// 화면 끝이 비고, 그 뒤에 서랍의 탭 두 개가 화면 끝에서 함께 다시 나온다 (나와 있던 탭이 사라졌다가
/// 탭 둘이 한꺼번에 나오는 것으로 보인다. 2026-12-03 사용자가 발견, `tools/real-open.mjs`로 찍어 확인).
/// 서랍 창을 탭 창 위에 올려 두고(`windows::raise`) 이만큼 뒤에 숨기면, 탭은 서랍에 덮인 채로 사라진다.
/// 열림(220ms)이 끝나기 조금 전이다. 서랍은 제 폭의 7%만 나와도 탭 자리를 다 덮는다.
const TAB_HANDOVER_MS: u64 = 200;

const ESC: &str = "Escape";
const PASTE: &str = "Ctrl+V";
/// 붙여넣기로 창에 넘길 클립보드 글의 길이 한도 (UTF-16 단위). 주소 하나면 충분하다.
const PASTE_MAX: usize = 4096;

/// 포커스를 가져온 서랍이 아직 맨 앞 창인지 살피는 간격. 포커스를 쥐고 있는 동안에만 돈다.
const FOCUS_POLL: Duration = Duration::from_millis(150);
/// 맨 앞 창이 아닌 채로 이만큼 지나면 다른 창으로 넘어간 것으로 본다 (창이 바뀌는 순간에 흔들리지 않게)
const FOCUS_AWAY_MS: u64 = 120;
/// 포커스를 청하고 이만큼 지나도 맨 앞 창이 되지 못했으면 가져오지 못한 것으로 친다
const FOCUS_GRACE_MS: u64 = 1500;
/// 청한 포커스가 오지 않으면 이 간격으로 다시 청한다
const FOCUS_RETRY_MS: u64 = 200;
/// 포커스를 청해 놓고 오기를 기다리는 동안 살피는 간격
const FOCUS_WAIT_POLL: Duration = Duration::from_millis(50);

pub enum Msg {
  /// 시작할 때 탭 창을 제자리에 놓고 보인다
  Start,
  /// 서랍을 연다. `search`는 다른 서랍에서 들고 넘어온 검색어다 (있으면 검색하려고 여는 것이다)
  Open { kind: Kind, reason: OpenReason, search: Option<String> },
  /// 전역 단축키가 눌렸다: 그 서랍이 열려 있으면 닫고, 아니면 검색하려고 연다
  Hotkey(Kind),
  /// 상태 기계에 넘길 입력. `from`은 보낸 서랍 창이다 (탭 창이나 Rust가 보냈으면 없음).
  Hover { input: Input, from: Option<Kind> },
  /// 서랍 창의 페이지가 떠서 그릴 준비가 됐다
  Ready(Kind),
  /// 탭 창의 보이는 부분을 나온 두께로 넓히거나 쉬는 두께로 줄인다 (창 크기는 그대로다)
  TabPointer { out: bool },
  /// 탭의 세로 위치 (논리 픽셀, 작업 영역 위에서)
  TabOffset(f64),
  /// 설정이 바뀌었다
  Configure(Config),
  /// 서랍 창이 내용에 맞는 높이(논리 픽셀)를 알렸다 (앱 서랍)
  DrawerSize { kind: Kind, width: Option<f64>, height: f64 },
  /// 글자를 입력하려고 서랍 창에 포커스를 가져오거나, 쓰던 창에 돌려준다
  Focus { kind: Kind, on: bool },
  /// 전역 Esc가 눌렸다
  Esc,
  /// 링크 서랍 위에서 Ctrl+V가 눌렸다
  Paste,
  /// 탭을 붙일 자리를 바꾼다 (설정 창)
  Anchor(Spot),
  /// 설정 창을 연다 (트레이, 서랍의 톱니바퀴)
  Settings,
  /// 탭을 잠시 숨기거나(1시간) 다시 보인다 (트레이)
  Snooze(bool),
  /// 우리 창의 배율이 바뀌었다 (배율이 다른 모니터로 옮겨 갔다). 창을 제자리에 다시 놓는다
  Rescaled,
}

/// 설정에서 오는 값 (docs/04-data-model.md 3절).
#[derive(Clone, Debug, PartialEq)]
pub struct Config {
  /// `open.closeDelayMs`
  pub close_delay_ms: u64,
  /// `tab.restThickness` (논리 픽셀)
  pub rest_thickness: f64,
  /// `hotkeys.apps`, `hotkeys.links`. "Ctrl+Alt+Space" 같은 글이다
  pub hotkeys: [String; 2],
  /// `behavior.hideOnFullscreen`
  pub hide_on_fullscreen: bool,
  /// `behavior.reduceMotion`. 여닫는 움직임이 끝나는 때를 페이드 시간(80ms)으로 센다
  pub reduce_motion: bool,
  /// 처음 사용 안내 말풍선이 남았는가 (`hints.dwellHintShown`이 세 번 미만). 남은 동안 탭 창을 넓혀 둔다
  pub hint: bool,
  /// `tab.show`. 켜 둔 탭. 꺼 둔 서랍은 탭도 단축키도 쓰지 않는다
  pub tabs: TabShow,
}

impl Config {
  pub fn from_settings(view: &View) -> Config {
    Config {
      close_delay_ms: view.open.close_delay_ms,
      rest_thickness: view.tab.rest_thickness,
      hotkeys: [view.hotkeys.apps.trim().to_string(), view.hotkeys.links.trim().to_string()],
      hide_on_fullscreen: view.behavior.hide_on_fullscreen,
      reduce_motion: view.behavior.reduce_motion,
      hint: view.hint_left(),
      tabs: view.tab.show,
    }
  }
}

/// 다른 쪽 서랍
fn other(kind: Kind) -> Kind {
  match kind {
    Kind::Apps => Kind::Links,
    Kind::Links => Kind::Apps,
  }
}

/// 단축키 목록에서 그 서랍의 자리
fn slot(kind: Kind) -> usize {
  match kind {
    Kind::Apps => 0,
    Kind::Links => 1,
  }
}

/// 전역 단축키가 잡혀 있는가 (`hotkey_status` 명령, `hotkeys://status` 이벤트).
/// 다른 프로그램이 그 조합을 쓰고 있으면 잡지 못한다.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct HotkeyStatus {
  pub apps: bool,
  pub links: bool,
}

/// `drawer://state` 이벤트와 `drawer_state` 명령의 내용.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawerState {
  /// 열려 있는 서랍. 닫혀 있으면 없다.
  pub kind: Option<Kind>,
  pub state: Phase,
  pub pinned: bool,
  /// 미끄러지며 여닫는가. 서랍 안에서 탭을 바꿀 때는 false다.
  pub slide: bool,
  /// 서랍 창 안에서 탭 열이 놓일 세로 위치 (논리 픽셀)
  pub tab_top: f64,
  /// 검색하려고 연 서랍인가 (단축키로 열었거나 검색어를 들고 넘어왔다). 창은 검색창에 커서를 둔다
  pub focus_search: bool,
  /// 다른 서랍에서 넘겨받은 검색어
  pub search: Option<String>,
  /// 탭이 붙은 가장자리. 왼쪽이면 서랍 창이 좌우를 뒤집어 그린다
  pub edge: Edge,
}

/// `anchor://changed` 이벤트와 `anchor_get` 명령의 내용: 탭이 붙어 있는 자리.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AnchorState {
  pub monitor: String,
  pub edge: Edge,
}

/// 탭이 붙어 있는 자리와 그 모니터.
#[derive(Clone, Debug, PartialEq)]
struct Place {
  screen: placement::Screen,
  spot: Spot,
  /// 이 자리를 고른 모니터 구성의 키
  key: String,
}

/// 글자를 받으려고 포커스를 가져온 서랍.
struct Focus {
  kind: Kind,
  /// 가져오기 전에 맨 앞에 있던 창. 끝나면 여기에 돌려준다
  previous: Option<isize>,
  /// 처음 청한 시각
  since: u64,
  /// 마지막으로 청한 시각. 맨 앞 창이 되지 못했으면 다시 청한다
  asked: u64,
  /// 서랍 창이 맨 앞 창이 된 것을 한 번이라도 봤는가
  confirmed: bool,
  /// 맨 앞 창이 아닌 것을 처음 본 시각
  away_since: Option<u64>,
}

/// `links://paste` 이벤트의 내용.
#[derive(Clone, Serialize)]
struct Pasted {
  text: String,
}

#[derive(Clone, Serialize)]
struct TabVisibility {
  visible: bool,
  why: &'static str,
}

struct Shared {
  drawer: DrawerState,
  tab_offset: f64,
  hotkeys: HotkeyStatus,
  /// 지금 연결된 모니터들과 탭이 붙어 있는 자리 (설정 창이 묻는다)
  displays: Vec<Display>,
  spot: Option<Spot>,
}

/// 명령이 들고 있는 손잡이. Tauri의 관리 상태로 둔다.
pub struct Runner {
  tx: Sender<Msg>,
  shared: Arc<Mutex<Shared>>,
}

impl Runner {
  /// 탭의 자리와 세로 위치는 `Msg::Start`에서 모니터 구성을 읽어 정한다.
  pub fn start(app: AppHandle, config: Config) -> Runner {
    let offset_y = placement::TAB_DEFAULT_OFFSET_Y;
    let (tx, rx) = mpsc::channel();
    let shared = Arc::new(Mutex::new(Shared {
      drawer: DrawerState {
        kind: None,
        state: Phase::Closed,
        pinned: false,
        slide: true,
        tab_top: placement::DRAWER_TOP_LEAD,
        focus_search: false,
        search: None,
        edge: Edge::Right,
      },
      tab_offset: offset_y,
      hotkeys: HotkeyStatus::default(),
      displays: Vec::new(),
      spot: None,
    }));

    let stage = Stage {
      app,
      tx: tx.clone(),
      shared: shared.clone(),
      tab_out: false,
      tab_shown: false,
      place: None,
      displays: Vec::new(),
      snooze_until: None,
      fullscreen: Detector::default(),
      hide_on_fullscreen: config.hide_on_fullscreen,
      paused: false,
      // 시작할 때는 `Msg::Start`가 자리를 잡는다. 첫 점검은 그 뒤다.
      next_check: CHECK_EVERY_MS,
      failed: Default::default(),
      offset_y,
      rest: config.rest_thickness,
      hint: config.hint,
      tabs: config.tabs,
      loaded: HashSet::new(),
      pending: None,
      tab_hide_due: false,
      tab_hide_at: None,
      drawer_size: [
        (placement::DRAWER_WIDTH, placement::drawer_height(Kind::Apps)),
        (placement::DRAWER_WIDTH, placement::drawer_height(Kind::Links)),
      ],
      focused: None,
      wants_focus: None,
      handoff: None,
      hotkeys: config.hotkeys,
      bound: [None, None],
      drawer_rect: None,
      tab_top: placement::DRAWER_TOP_LEAD,
      esc_on: false,
      paste_on: false,
      watching: false,
      button_was_down: false,
    };
    std::thread::Builder::new()
      .name("seolhap-runner".into())
      .spawn(move || run(stage, rx, config.close_delay_ms, config.reduce_motion))
      .expect("실행 스레드를 만들지 못했어요");

    Runner { tx, shared }
  }

  pub fn send(&self, msg: Msg) {
    // 받는 쪽은 프로그램이 끝날 때까지 살아 있다. 실패는 끝나는 중이라는 뜻이다.
    let _ = self.tx.send(msg);
  }

  pub fn drawer_state(&self) -> DrawerState {
    self.shared.lock().unwrap().drawer.clone()
  }

  pub fn tab_offset(&self) -> f64 {
    self.shared.lock().unwrap().tab_offset
  }

  pub fn hotkey_status(&self) -> HotkeyStatus {
    self.shared.lock().unwrap().hotkeys
  }

  /// 지금 탭을 둘 수 있는 자리들 (다른 모니터와 맞닿지 않은 가장자리).
  pub fn anchor_options(&self) -> Vec<SpotOption> {
    let shared = self.shared.lock().unwrap();
    monitors::options(&shared.displays, shared.spot.as_ref())
  }

  /// 탭이 붙어 있는 자리. 모니터를 아직 읽지 못했으면 없다.
  pub fn anchor(&self) -> Option<AnchorState> {
    let spot = self.shared.lock().unwrap().spot.clone()?;
    Some(AnchorState { monitor: spot.monitor, edge: spot.edge })
  }
}

fn run(mut stage: Stage, rx: Receiver<Msg>, close_delay_ms: u64, reduce_motion: bool) {
  let clock = Instant::now();
  let now = || clock.elapsed().as_millis() as u64;
  let mut machine = Hover::new(Timing { close_delay_ms, ..Timing::default() });
  machine.set_reduced_motion(reduce_motion);

  loop {
    // 포커스를 쥐고 있는 동안에는 가끔, 청해 놓고 기다리는 동안에는 자주 살핀다.
    let focus_poll = stage.focused.as_ref().map(|focus| if focus.confirmed { FOCUS_POLL } else { FOCUS_WAIT_POLL });
    let wait = wait_time(&machine, focus_poll, stage.next_check.min(stage.tab_hide_at.unwrap_or(u64::MAX)), now());
    let msg = match rx.recv_timeout(wait) {
      Ok(msg) => Some(msg),
      Err(RecvTimeoutError::Timeout) => None,
      Err(RecvTimeoutError::Disconnected) => break,
    };

    let mut effects = Vec::new();
    if let Some(msg) = msg {
      effects.extend(stage.on_msg(msg, &mut machine, now()));
    }
    if now() >= stage.next_check {
      stage.next_check = now() + CHECK_EVERY_MS;
      effects.extend(stage.check(&mut machine, now()));
    }
    effects.extend(machine.tick(now()));
    if stage.clicked_outside(&machine) {
      effects.extend(machine.handle(Input::Close { reason: CloseReason::Outside }, now()));
    }
    if let Some(kind) = stage.focus_lost(now()) {
      // 글자를 받던 서랍에서 다른 창으로 넘어갔다 (Alt+Tab 등). 다시 포커스를 받지 않는 창으로 돌리고,
      // 마우스가 밖에 있으면 닫힘 지연을 센다.
      stage.unfocus();
      if machine.kind() == Some(kind) {
        effects.extend(machine.handle(Input::Typing { on: false }, now()));
      }
    }
    // 미뤄 둔 탭 숨기기 (`TAB_HANDOVER_MS`): 서랍이 탭 자리를 덮었을 때다. 그 전에 서랍이 닫히기 시작했으면
    // 곧바로 숨긴다 (서랍이 도로 들어가면서 나와 있던 모습의 탭이 드러나지 않게. 다 닫히면 쉬는 모습으로 다시 보인다).
    let showing = matches!(machine.phase(), Phase::Opening | Phase::Open);
    if stage.tab_hide_at.is_some_and(|at| at <= now() || !showing) {
      stage.hide_tab("drawer");
    }
    for effect in effects {
      stage.apply(effect, &mut machine, now());
    }
    // 링크 서랍 위에 마우스가 있는 동안만 Ctrl+V를 대신 듣는다. 글자를 넣느라 서랍이 포커스를
    // 가져간 동안에는 듣지 않는다 (그때는 입력창이 붙여넣기를 받는다).
    stage.watch_paste(machine.wants_paste() && stage.focused.is_none());
  }
}

/// 다음 입력을 얼마나 기다릴 것인가. 할 일이 없으면 다음 점검(`next_check`, 1.5초 주기)까지 잔다.
fn wait_time(machine: &Hover, focus_poll: Option<Duration>, next_check: u64, now: u64) -> Duration {
  let mut wait = Duration::from_millis(next_check.saturating_sub(now));
  if let Some(due) = machine.next_due() {
    wait = wait.min(Duration::from_millis(due.saturating_sub(now)));
  }
  if machine.watches_outside() {
    wait = wait.min(OUTSIDE_POLL);
  }
  if let Some(poll) = focus_poll {
    wait = wait.min(poll);
  }
  wait
}

struct Stage {
  app: AppHandle,
  tx: Sender<Msg>,
  shared: Arc<Mutex<Shared>>,
  /// 탭 창이 나온 두께만큼 보이는가
  tab_out: bool,
  /// 탭 창이 화면에 보이는가
  tab_shown: bool,
  /// 탭이 붙어 있는 자리. 모니터를 읽지 못했으면 없다
  place: Option<Place>,
  /// 마지막으로 읽은 모니터들. 달라지면 자리를 다시 잡는다
  displays: Vec<Display>,
  /// 트레이에서 "잠시 숨기기"를 골랐으면 다시 보일 시각
  snooze_until: Option<u64>,
  /// 전체화면·발표 감지
  fullscreen: Detector,
  /// 설정의 `behavior.hideOnFullscreen`
  hide_on_fullscreen: bool,
  /// 전체화면·발표 중이라 서랍 단축키를 놓아 두었는가
  paused: bool,
  /// 다음에 모니터와 전체화면을 살필 시각
  next_check: u64,
  /// 잡지 못한 단축키. 같은 조합을 다시 해 볼 때마다 로그에 적지 않으려고 기억한다
  failed: [String; 2],
  offset_y: f64,
  /// 쉬는 탭의 두께 (논리 픽셀)
  rest: f64,
  /// 처음 사용 안내 말풍선이 남았는가. 남은 동안 탭 창이 말풍선 자리만큼 넓다
  hint: bool,
  /// 켜 둔 탭 (`tab.show`). 탭 창의 높이와, 어느 서랍을 열 수 있는지를 정한다
  tabs: TabShow,
  /// 페이지가 한 번이라도 뜬 서랍
  loaded: HashSet<Kind>,
  /// 열라고 했지만 페이지가 뜨기를 기다리는 서랍
  pending: Option<Kind>,
  /// 그 서랍이 보일 때 탭 창을 숨겨야 하는가
  tab_hide_due: bool,
  /// 서랍이 탭 자리를 덮은 뒤 탭 창을 숨길 시각 (`TAB_HANDOVER_MS`)
  tab_hide_at: Option<u64>,
  /// 두 서랍의 폭과 높이 (논리 픽셀, `slot` 순서). 창이 내용을 재서 알려 준다 (`drawer_set_height`)
  drawer_size: [(f64, f64); 2],
  /// 포커스를 가져온 서랍
  focused: Option<Focus>,
  /// 페이지가 뜨면 포커스를 가져올 서랍 (검색하려고 열었는데 창이 아직 뜨는 중이다)
  wants_focus: Option<Kind>,
  /// 다른 서랍에서 넘겨받은 검색어와 받을 서랍
  handoff: Option<(Kind, String)>,
  /// 설정의 단축키 (앱 서랍, 링크 서랍)
  hotkeys: [String; 2],
  /// 지금 잡고 있는 단축키. 잡지 못했으면 없다
  bound: [Option<String>; 2],
  /// 지금 보이는 서랍 창의 사각형 (물리 픽셀)
  drawer_rect: Option<placement::Rect>,
  tab_top: f64,
  esc_on: bool,
  /// 전역 Ctrl+V를 잡고 있는가
  paste_on: bool,
  watching: bool,
  button_was_down: bool,
}

impl Stage {
  fn on_msg(&mut self, msg: Msg, machine: &mut Hover, now: u64) -> Vec<Effect> {
    match msg {
      Msg::Start => {
        // 탭 창은 설정 파일로 만들어진다. 보이기 전에 창틀을 없애 둔다
        // (마우스가 올라와 창 전체를 펼칠 때 옛날 창틀이 한 프레임 번쩍였다. `platform::plain_frame`).
        if let Some(tab) = windows::tab(&self.app) {
          windows::plain(&tab);
        }
        self.locate(windows::displays(&self.app));
        self.show_tab("start");
        self.bind_hotkeys();
        Vec::new()
      }

      Msg::Anchor(spot) => {
        // 지금 쓸 수 있는 자리만 받는다 (설정 창을 띄워 둔 사이에 모니터가 바뀌었을 수 있다).
        let usable = monitors::spots(&self.displays).contains(&spot);
        let Some(display) = monitors::find(&self.displays, &spot.monitor).filter(|_| usable) else {
          return Vec::new();
        };
        let key = monitors::config_key(&self.displays);
        self.offset_y = placement::clamp_offset(&display.screen, self.offset_y, self.tabs.count());
        self.place = Some(Place { screen: display.screen, spot, key });
        self.remember_place();
        self.moved(machine)
      }

      Msg::Settings => {
        // 탭이 있는 모니터에 띄운다 (서랍이 열려 있던 그 모니터다).
        let screen = self.place.as_ref().map(|place| &place.screen);
        warn(windows::open_settings(&self.app, screen), "설정 창을 열지 못했어요");
        // 서랍의 톱니바퀴로 열었으면 서랍은 닫는다 (고정해 둔 서랍도).
        machine.handle(Input::Close { reason: CloseReason::Tray }, now)
      }

      Msg::Rescaled => {
        // 배율이 다른 모니터로 옮기면 Windows가 창 크기를 새 배율에 맞춰 한 번 더 바꾼다.
        // 우리는 이미 새 모니터의 물리 픽셀로 놓았으므로, 그 뒤에 한 번 더 제자리에 놓는다 (03 문서 9절).
        if self.tab_shown {
          self.place_tab();
        }
        let showing = matches!(machine.phase(), Phase::Opening | Phase::Open);
        if let Some(kind) = machine.kind().filter(|kind| showing && self.pending != Some(*kind)) {
          if let Some(window) = windows::drawer(&self.app, kind) {
            self.place_drawer(&window, kind);
          }
        }
        Vec::new()
      }

      Msg::Snooze(on) => {
        self.snooze_until = on.then_some(now + SNOOZE_MS);
        tray::set_snoozed(&self.app, on);
        self.sync_tab(machine, now, "snooze")
      }

      Msg::Open { kind, reason, search } => {
        // 꺼 둔 서랍은 열지 않는다. 트레이나 두 번째 실행으로 청한 것이면 켜 둔 쪽을 연다.
        let kind = match (self.allows(kind), reason) {
          (true, _) => kind,
          (false, OpenReason::Tray) => other(kind),
          (false, _) => return Vec::new(),
        };
        // 탭에 머무르거나 탭을 눌러 연 것을 센다. 세 번 열고 나면 안내 말풍선을 거두고
        // 탭 창을 원래 폭으로 되돌린다 (창은 서랍이 닫혀 탭이 다시 보일 때 제자리에 놓인다).
        let from_tab = matches!(reason, OpenReason::Hover | OpenReason::Click) && machine.phase() == Phase::Closed;
        if from_tab && self.hint {
          if let Some(view) = self.app.try_state::<SettingsStore>().and_then(|settings| settings.count_hint_open()) {
            self.hint = view.hint_left();
          }
        }
        // 넘겨받은 검색어는 이번에 여는 서랍의 것이다. 앞서 넘겨받은 것은 버린다.
        self.handoff = search.map(|text| (kind, text));
        machine.handle(Input::Open { kind, reason, search: self.handoff.is_some() }, now)
      }

      Msg::Hotkey(kind) => {
        // 전체화면·발표 중에는 단축키를 놓아 둔다. 놓는 사이에 눌린 것은 버린다.
        if self.paused || !self.allows(kind) {
          return Vec::new();
        }
        self.handoff = None;
        machine.handle(Input::Toggle { kind }, now)
      }

      Msg::Hover { input, from } => {
        // 숨겨진 쪽 서랍 창이 뒤늦게 보낸 알림(마우스 나감 등)은 버린다.
        // 다른 서랍을 여는 요청만은 어느 창에서 와도 받는다.
        let stale = from.is_some_and(|kind| machine.kind() != Some(kind));
        if stale && !matches!(input, Input::Open { .. }) {
          return Vec::new();
        }
        machine.handle(input, now)
      }

      Msg::Ready(kind) => {
        let first = self.loaded.insert(kind);
        let wanted = machine.kind() == Some(kind) && matches!(machine.phase(), Phase::Opening | Phase::Open);
        let mut effects = Vec::new();
        if self.pending == Some(kind) {
          self.pending = None;
          if wanted {
            self.present(kind, machine, now);
            // 탭 열의 위치가 이제 정해졌으니 한 번 더 알린다.
            effects.push(Effect::Announce);
          }
        }
        if first && !wanted {
          // 뜨는 사이에 닫혔다. 보이는 채로 있던 창을 숨긴다.
          if let Some(window) = windows::drawer(&self.app, kind) {
            Self::park_drawer(&window);
          }
        }
        effects
      }

      Msg::TabPointer { out } => {
        // 서랍이 열려 탭 창이 숨어 있는 동안에는 듣지 않는다. 다시 보일 때 쉬는 두께로 돌아간다.
        if machine.phase() == Phase::Closed && self.tab_out != out {
          self.tab_out = out;
          self.clip_tab();
        }
        Vec::new()
      }

      Msg::TabOffset(offset_y) => {
        self.offset_y = match &self.place {
          Some(place) => placement::clamp_offset(&place.screen, offset_y, self.tabs.count()),
          None => offset_y,
        };
        self.shared.lock().unwrap().tab_offset = self.offset_y;
        self.place_tab();
        // 다음에 켰을 때도 이 자리에 둔다. 저장은 설정 쪽이 모았다가 한다.
        self.remember_place();
        Vec::new()
      }

      Msg::DrawerSize { kind, width, height } => {
        let size = (placement::fit_width(width), placement::fit_height(kind, height));
        if self.drawer_size[slot(kind)] == size {
          return Vec::new();
        }
        self.drawer_size[slot(kind)] = size;
        // 지금 보이고 있으면 바로 맞춘다. 아니면 다음에 열 때 이 높이로 놓는다.
        let showing = machine.kind() == Some(kind) && matches!(machine.phase(), Phase::Opening | Phase::Open);
        match windows::drawer(&self.app, kind) {
          Some(window) if showing && self.pending != Some(kind) => {
            self.place_drawer(&window, kind);
            // 서랍이 작업 영역 안으로 당겨지면 탭 열의 위치가 달라진다.
            vec![Effect::Announce]
          }
          _ => Vec::new(),
        }
      }

      Msg::Focus { kind, on } => {
        let current = machine.kind() == Some(kind);
        let showing = current && matches!(machine.phase(), Phase::Opening | Phase::Open);
        if on && showing {
          self.focus(kind, now);
          // 글자를 받는 동안에는 마우스가 나가도 닫지 않는다.
          return machine.handle(Input::Typing { on: true }, now);
        }
        if !on {
          if self.focused.as_ref().is_some_and(|focus| focus.kind == kind) {
            self.unfocus();
          }
          if current {
            return machine.handle(Input::Typing { on: false }, now);
          }
        }
        Vec::new()
      }

      Msg::Esc => {
        // 메뉴나 물음 창이 열려 있거나(닫힘을 막아 둔 동안) 글자를 받는 중이면 서랍을 닫지 않고
        // 창에 묻는다. 창은 맨 나중에 열린 것부터 닫고(검색어도 그 하나다), 닫을 것이 없으면 서랍을 닫는다.
        // 페이지가 아직 뜨는 중이면 물어볼 창이 없으니 바로 닫는다.
        if (machine.held() || machine.typing()) && self.pending.is_none() {
          self.emit("drawer://esc", ());
          return Vec::new();
        }
        machine.handle(Input::Close { reason: CloseReason::Esc }, now)
      }

      Msg::Paste => {
        // 단축키를 놓는 사이에 눌린 것은 버린다.
        if machine.wants_paste() {
          match platform::clipboard_text(PASTE_MAX) {
            Some(text) => self.emit("links://paste", Pasted { text }),
            // 그림처럼 글이 아닌 것이 들어 있다. 창이 "주소가 없어요"라고 알린다.
            None => self.emit("links://paste", Pasted { text: String::new() }),
          }
        }
        Vec::new()
      }

      Msg::Configure(config) => {
        // 켜 둔 탭이 바뀌어 열려 있던 서랍을 닫게 되면 그 효과를 담아 둔다.
        let mut closing = Vec::new();
        machine.set_close_delay(config.close_delay_ms);
        machine.set_reduced_motion(config.reduce_motion);
        if self.hint != config.hint {
          // 안내를 다시 보기로 했거나(설정 창) 설정 파일에서 다 본 것으로 바뀌었다. 탭 창의 폭이 달라진다.
          self.hint = config.hint;
          if self.tab_shown {
            self.place_tab();
          }
        }
        if self.tabs != config.tabs {
          // 켜 둔 탭이 바뀌었다. 탭 창의 높이가 달라지고, 꺼진 서랍은 닫는다 (단축키는 아래에서 다시 잡는다).
          self.tabs = config.tabs;
          tray::set_tabs(&self.app, self.tabs);
          if let Some(place) = &self.place {
            self.offset_y = placement::clamp_offset(&place.screen, self.offset_y, self.tabs.count());
          }
          if self.tab_shown {
            self.place_tab();
          }
          if machine.kind().is_some_and(|kind| !self.allows(kind)) {
            closing = machine.handle(Input::Close { reason: CloseReason::Tray }, now);
          }
        }
        if self.rest != config.rest_thickness {
          self.rest = config.rest_thickness;
          // 나와 있는 탭은 창 전체가 보이므로 건드리지 않는다. 들어갈 때 새 두께로 잘린다.
          if machine.phase() == Phase::Closed && !self.tab_out {
            self.clip_tab();
          }
        }
        // 조합이 바뀌었으면 바꿔 잡고, 지난번에 잡지 못한 것은 다시 해 본다.
        self.hotkeys = config.hotkeys;
        self.bind_hotkeys();
        self.hide_on_fullscreen = config.hide_on_fullscreen;
        if !self.hide_on_fullscreen && self.fullscreen.reset() {
          // 전체화면 때문에 숨어 있었는데 설정에서 껐다. 바로 되돌린다.
          closing.extend(self.sync_tab(machine, now, "fullscreen"));
        }
        closing
      }
    }
  }

  fn apply(&mut self, effect: Effect, machine: &mut Hover, now: u64) {
    match effect {
      Effect::ShowDrawer(kind) => {
        if windows::drawer(&self.app, kind).is_none() {
          match windows::build_drawer(&self.app, kind) {
            // 만든 자리는 믿을 수 없으니 곧바로 제자리에 놓는다. 아직 빈 창이라 보이는 것은 없다.
            Ok(window) => self.place_drawer(&window, kind),
            Err(error) => {
              log::error!("서랍 창을 만들지 못했어요: {error}");
              return;
            }
          }
        }
        if self.loaded.contains(&kind) {
          self.present(kind, machine, now);
        } else {
          // 페이지가 뜨면 `Msg::Ready`가 온다. 그때 마우스 위치를 읽고 상태를 알린다.
          self.pending = Some(kind);
        }
      }

      Effect::HideDrawer(kind) => {
        if self.pending == Some(kind) {
          self.pending = None;
        }
        if self.wants_focus == Some(kind) {
          self.wants_focus = None;
        }
        // 글자를 받느라 가져온 포커스는 숨기기 전에 쓰던 창에 돌려준다.
        if self.focused.as_ref().is_some_and(|focus| focus.kind == kind) {
          self.unfocus();
        }
        if let Some(window) = windows::drawer(&self.app, kind) {
          Self::park_drawer(&window);
        }
        if machine.kind().is_none() {
          self.drawer_rect = None;
        }
      }

      Effect::ShowTab => {
        // 서랍이 뜨기도 전에, 또는 탭 자리를 덮기도 전에 닫혔으면 숨기려던 것을 그만둔다.
        self.tab_hide_due = false;
        self.tab_hide_at = None;
        // 전체화면·발표 중이거나 잠시 숨겨 둔 동안에는 서랍이 닫혀도 탭을 보이지 않는다.
        if !self.suppressed() {
          self.show_tab("drawer");
        }
      }

      Effect::HideTab => {
        if self.pending.is_some() {
          // 서랍 창을 처음 만드는 중이다 (페이지가 뜨기까지 길면 1~2초). 지금 탭을 숨기면 그동안 화면에
          // 아무것도 없다. 서랍이 보일 때 함께 숨긴다 (`present`).
          self.tab_hide_due = true;
        } else {
          self.hand_over_tab(now);
        }
      }

      Effect::WatchEsc(on) => self.watch_esc(on),

      Effect::FocusDrawer(kind) => {
        if self.pending == Some(kind) {
          // 페이지가 뜨면 `present`가 가져온다.
          self.wants_focus = Some(kind);
        } else {
          self.focus(kind, now);
        }
      }

      Effect::Announce => {
        let kind = machine.kind();
        let search = match &self.handoff {
          Some((to, text)) if machine.search() && Some(*to) == kind => Some(text.clone()),
          _ => None,
        };
        let state = DrawerState {
          kind,
          state: machine.phase(),
          pinned: machine.pinned(),
          slide: machine.slide(),
          tab_top: self.tab_top,
          focus_search: machine.search(),
          search,
          edge: self.edge(),
        };
        self.shared.lock().unwrap().drawer = state.clone();
        self.emit("drawer://state", state);
      }
    }
  }

  /// 서랍 창을 제자리에 놓고 보인다. 포커스는 건드리지 않는다
  /// (`focusable(false)`인 창은 `show()`만으로 맨 앞 창이 바뀌지 않는다).
  fn present(&mut self, kind: Kind, machine: &mut Hover, now: u64) {
    let Some(window) = windows::drawer(&self.app, kind) else {
      log::warn!("서랍 창을 찾지 못해 서랍을 열지 못했어요");
      return;
    };
    self.place_drawer(&window, kind);
    warn(windows::show_quietly(&window), "서랍 창을 보이지 못했어요");
    // 탭 창보다 위에 둔다. 서랍이 미끄러져 나오며 탭을 덮고, 덮인 뒤에 탭 창을 숨긴다 (`hand_over_tab`).
    windows::raise(&window);
    // 서랍 창이 뜨기를 기다리느라 미뤄 둔 탭 숨기기.
    if self.tab_hide_due {
      self.tab_hide_due = false;
      self.hand_over_tab(now);
    }
    // 검색하려고 열었는데 창이 뜨기를 기다리고 있었다.
    if self.wants_focus == Some(kind) {
      self.wants_focus = None;
      self.focus(kind, now);
    }

    // 마우스가 정말 서랍 위에 있는지 한 번 읽어 바로잡는다. 그 뒤로는 서랍 창이 알려 준다.
    let inside = self.cursor_in_drawer().unwrap_or(true);
    machine.handle(Input::Pointer { inside }, now);
  }

  /// 닫힌 서랍 창을 치워 둔다: 숨긴다.
  ///
  /// 8단계에 "숨기지 않고 제자리에 둔 채 마우스만 통과시키기"(`set_ignore_cursor_events`)를 해 봤다.
  /// 숨겼다 보인 창은 화면에 그림이 한두 프레임 늦게 올라오는데, 보이는 채로 두면 그것이 줄어서였다.
  /// 그런데 그렇게 깔아 쓴 사용자가 "탭에 마우스를 올리면 윈도우 창 같은 네모가 찰나에 뜬다"고 했다
  /// (투명한 창이 탭 자리까지 늘 덮고 있었다. 화면을 찍어서는 잡지 못했다). 그래서 되돌렸다.
  /// 빈 영역으로 잘라 두는 방법(`windows::clip`)도 되살리는 순간 한 프레임이 번쩍였다.
  /// 늦게 올라오는 한두 프레임은 열림 곡선을 천천히 출발하게 바꿔 눈에 띄지 않게 했다 (`tokens.css`).
  fn park_drawer(window: &tauri::WebviewWindow) {
    warn(window.hide(), "서랍 창을 숨기지 못했어요");
  }

  /// 서랍 창을 탭이 있는 모니터의 제자리에 놓고, 그 사각형과 탭 열의 위치를 기억한다.
  fn place_drawer(&mut self, window: &tauri::WebviewWindow, kind: Kind) {
    let Some(place) = &self.place else {
      log::warn!("모니터를 찾지 못해 서랍 위치를 잡지 않았어요");
      return;
    };
    let (width, height) = self.drawer_size[slot(kind)];
    let (rect, tab_top) = placement::drawer_rect(&place.screen, place.spot.edge, width, height, self.offset_y, self.tabs.count());
    warn(windows::fit(window, rect), "서랍 창을 제자리에 놓지 못했어요");
    self.drawer_rect = Some(rect);
    self.tab_top = tab_top;
  }

  /// 서랍 창에 포커스를 가져온다 (이름 고치기처럼 글자를 입력할 때).
  /// 서랍 창은 평소에 포커스를 받지 않는다 (docs/03-architecture.md 6절).
  fn focus(&mut self, kind: Kind, now: u64) {
    let previous = match self.focused.take() {
      Some(focus) if focus.kind == kind => {
        self.focused = Some(focus);
        return;
      }
      // 다른 서랍이 쥐고 있던 포커스를 넘겨받는다 (서랍을 바꿨다). 끝나면 돌려줄 창은 그대로다.
      Some(other) => {
        if let Some(window) = windows::drawer(&self.app, other.kind) {
          warn(window.set_focusable(false), "서랍 창이 포커스를 받지 않게 하지 못했어요");
        }
        other.previous
      }
      None => platform::foreground_window(),
    };
    let Some(window) = windows::drawer(&self.app, kind) else { return };
    warn(window.set_focusable(true), "서랍 창이 포커스를 받게 하지 못했어요");
    // 포커스를 받는 창은 Alt+Tab 목록에 나온다. 받는 동안에도 나오지 않게 한다.
    windows::hide_from_switcher(&window);
    warn(window.set_focus(), "서랍 창에 포커스를 주지 못했어요");
    self.focused = Some(Focus { kind, previous, since: now, asked: now, confirmed: false, away_since: None });
  }

  /// 가져온 포커스를 쓰던 창에 돌려준다. 그 사이 사용자가 다른 창으로 옮겨 갔으면 건드리지 않는다.
  fn unfocus(&mut self) {
    let Some(focus) = self.focused.take() else { return };
    let Some(window) = windows::drawer(&self.app, focus.kind) else { return };
    let ours = platform::window_handle(&window);
    let still_front = ours.is_some() && platform::foreground_window() == ours;
    warn(window.set_focusable(false), "서랍 창이 포커스를 받지 않게 하지 못했어요");
    if let (true, Some(previous)) = (still_front, focus.previous) {
      if !platform::set_foreground_window(previous) {
        log::info!("쓰던 창이 없어져 포커스를 돌려주지 못했어요");
      }
    }
  }

  /// 포커스를 가져온 서랍이 더는 맨 앞 창이 아닌가 (사용자가 다른 창으로 넘어갔다). 그렇다면 그 서랍.
  ///
  /// 창이 포커스를 잃었다는 알림에 기대지 않고 맨 앞 창을 직접 본다. 포커스를 쥐고 있는 동안에만 살핀다.
  fn focus_lost(&mut self, now: u64) -> Option<Kind> {
    let focus = self.focused.as_mut()?;
    // 창의 손잡이를 알 수 없으면(다른 OS) 판단하지 않는다.
    let ours = windows::drawer(&self.app, focus.kind).and_then(|window| platform::window_handle(&window))?;
    if platform::foreground_window() == Some(ours) {
      focus.confirmed = true;
      focus.away_since = None;
      return None;
    }
    if !focus.confirmed {
      // 청한 포커스가 아직 오지 않았다. Windows는 다른 프로그램이 맨 앞에 있을 때의 요청을 거절할 수 있다.
      // 올 때까지 몇 번 다시 청하고, 끝내 오지 않으면 가져오지 못한 것으로 친다 (그러면 보통 서랍처럼 닫힘 지연을 센다).
      // 그 사이 사용자가 다른 창을 누르면 서랍이 닫히면서(바깥 클릭) 이 일도 끝난다.
      if now.saturating_sub(focus.since) > FOCUS_GRACE_MS {
        return Some(focus.kind);
      }
      if now.saturating_sub(focus.asked) >= FOCUS_RETRY_MS {
        focus.asked = now;
        if let Some(window) = windows::drawer(&self.app, focus.kind) {
          warn(window.set_focus(), "서랍 창에 포커스를 주지 못했어요");
        }
      }
      return None;
    }
    let away = *focus.away_since.get_or_insert(now);
    (now.saturating_sub(away) >= FOCUS_AWAY_MS).then_some(focus.kind)
  }

  /// 설정의 단축키를 전역으로 잡는다. 조합이 바뀐 것은 놓고 새로 잡는다.
  /// 다른 프로그램이 쓰고 있어 잡지 못하면 그 서랍은 단축키 없이 쓴다 (`hotkey_status`로 창에 알린다).
  fn bind_hotkeys(&mut self) {
    let shortcuts = self.app.global_shortcut();
    // 전체화면·발표 중에는 모두 놓아 둔다 (그 프로그램이 같은 조합을 쓸 수 있게). 끝나면 다시 잡는다.
    let mut wanted: [String; 2] = if self.paused { Default::default() } else { self.hotkeys.clone() };
    // 꺼 둔 서랍의 단축키는 잡지 않는다 (다른 프로그램이 그 조합을 쓸 수 있게).
    for kind in [Kind::Apps, Kind::Links] {
      if !self.allows(kind) {
        wanted[slot(kind)].clear();
      }
    }
    // 먼저 바뀐 것을 모두 놓는다 (두 조합을 맞바꿀 때 서로 걸리지 않게).
    for kind in [Kind::Apps, Kind::Links] {
      let at = slot(kind);
      if let Some(old) = self.bound[at].take_if(|old| *old != wanted[at]) {
        if let Err(error) = shortcuts.unregister(old.as_str()) {
          log::warn!("‘{old}’ 단축키를 놓지 못했어요: {error}");
        }
      }
    }
    if self.paused {
      // 잡지 못한 것이 아니라 잠깐 놓은 것이다. 창에 알리는 상태는 그대로 둔다.
      return;
    }
    for kind in [Kind::Apps, Kind::Links] {
      let at = slot(kind);
      let keys = wanted[at].clone();
      // 비워 둔 단축키는 잡지 않는다.
      if self.bound[at].is_some() || keys.is_empty() {
        continue;
      }
      let tx = self.tx.clone();
      let bound = shortcuts.on_shortcut(keys.as_str(), move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
          let _ = tx.send(Msg::Hotkey(kind));
        }
      });
      match bound {
        Ok(()) => {
          self.failed[at].clear();
          self.bound[at] = Some(keys);
        }
        // 다른 프로그램이 쓰고 있거나 읽을 수 없는 조합이다. 설정이 바뀔 때마다 다시 해 보므로
        // 같은 조합의 실패는 한 번만 적는다.
        Err(error) => {
          if self.failed[at] != keys {
            log::warn!("‘{keys}’ 단축키를 잡지 못했어요: {error}");
            self.failed[at] = keys;
          }
        }
      }
    }

    let status = HotkeyStatus { apps: self.bound[0].is_some(), links: self.bound[1].is_some() };
    let changed = {
      let mut shared = self.shared.lock().unwrap();
      let changed = shared.hotkeys != status;
      shared.hotkeys = status;
      changed
    };
    if changed {
      self.emit("hotkeys://status", status);
    }
  }

  /// 탭 창을 숨긴다. `why`는 까닭이다: 서랍이 열렸다(`drawer`. 서랍 창이 제 탭 열을 갖고 있다),
  /// 전체화면·발표 중이다(`fullscreen`), 트레이에서 잠시 숨겼다(`snooze`).
  fn hide_tab(&mut self, why: &'static str) {
    self.tab_hide_at = None;
    if let Some(tab) = windows::tab(&self.app) {
      warn(tab.hide(), "탭 창을 숨기지 못했어요");
    }
    self.tab_shown = false;
    self.emit("tab://visibility", TabVisibility { visible: false, why });
  }

  /// 서랍이 열렸다. 탭 창은 서랍이 그 자리를 덮은 뒤에 숨긴다 (`TAB_HANDOVER_MS`).
  /// 그동안 탭은 나와 있던 모습 그대로 있다 (탭 창이 제 모습을 지킨다: src/tab/main.ts의 `HANDOVER_MS`).
  /// 탭이 이미 숨어 있으면(잠시 숨기기 중에 단축키로 열었을 때) 기다릴 것이 없다.
  fn hand_over_tab(&mut self, now: u64) {
    if self.tab_shown {
      self.tab_hide_at = Some(now + TAB_HANDOVER_MS);
    } else {
      self.hide_tab("drawer");
    }
  }

  /// 탭 창을 쉬는 두께로 제자리에 놓고 보인다.
  fn show_tab(&mut self, why: &'static str) {
    self.tab_hide_at = None;
    self.tab_out = false;
    self.place_tab();
    if let Some(tab) = windows::tab(&self.app) {
      warn(windows::show_quietly(&tab), "탭 창을 보이지 못했어요");
    }
    self.tab_shown = true;
    self.emit("tab://visibility", TabVisibility { visible: true, why });
  }

  /// 탭을 숨겨 두어야 하는가 (서랍이 닫혀 있어도).
  fn suppressed(&self) -> bool {
    self.snooze_until.is_some() || self.fullscreen.hidden()
  }

  /// 숨겨 둘 까닭이 생겼거나 없어졌을 때 탭 창과 단축키를 그에 맞춘다.
  /// 숨길 때 서랍이 열려 있으면 서랍도 닫는다 (고정해 둔 것도).
  fn sync_tab(&mut self, machine: &mut Hover, now: u64, why: &'static str) -> Vec<Effect> {
    // 전체화면·발표 중에는 단축키도 끈다 (잠시 숨기기는 탭만 숨긴다).
    let paused = self.fullscreen.hidden();
    if self.paused != paused {
      self.paused = paused;
      self.bind_hotkeys();
    }
    if self.suppressed() {
      if self.tab_shown {
        self.hide_tab(why);
      }
      return machine.handle(Input::Close { reason: CloseReason::Tray }, now);
    }
    if machine.phase() == Phase::Closed && !self.tab_shown {
      self.show_tab(why);
    }
    Vec::new()
  }

  /// 1.5초마다 모니터 구성, 잠시 숨기기의 끝, 전체화면·발표를 살핀다 (docs/03-architecture.md 9절).
  fn check(&mut self, machine: &mut Hover, now: u64) -> Vec<Effect> {
    let mut effects = Vec::new();

    // 모니터가 붙거나 빠졌거나, 해상도·배율·작업 영역이 달라졌으면 자리를 다시 잡는다.
    let displays = windows::displays(&self.app);
    if !displays.is_empty() && displays != self.displays {
      log::info!("모니터 구성이 바뀌어 탭 자리를 다시 잡아요 ({}대)", displays.len());
      self.locate(displays);
      effects.extend(self.moved(machine));
    }

    if self.snooze_until.is_some_and(|until| now >= until) {
      self.snooze_until = None;
      tray::set_snoozed(&self.app, false);
      effects.extend(self.sync_tab(machine, now, "snooze"));
    }

    if self.hide_on_fullscreen {
      let busy = self.place.as_ref().and_then(|place| {
        let b = place.screen.bounds;
        platform::fullscreen_probe((b.x, b.y, b.w, b.h))
      });
      if self.fullscreen.feed(busy) {
        log::info!("전체화면·발표 {}", if self.fullscreen.hidden() { "시작: 탭을 숨겨요" } else { "끝: 탭을 다시 보여요" });
        effects.extend(self.sync_tab(machine, now, "fullscreen"));
      }
    }
    effects
  }

  /// 모니터 구성에 맞는 자리를 고른다. 그 구성에서 기억해 둔 자리가 있으면 그것을,
  /// 처음 보는 구성이거나 그 자리를 쓸 수 없으면 기본 자리를 쓴다 (docs/02-ux-spec.md 6절).
  fn locate(&mut self, displays: Vec<Display>) {
    let key = monitors::config_key(&displays);
    let view = self.app.try_state::<SettingsStore>().map(|settings| settings.view());
    let saved = view.as_ref().and_then(|view| view.anchor(&key));
    let wanted = saved.map(|anchor| Spot { monitor: anchor.monitor.clone(), edge: anchor.edge });
    let offset_y = view.as_ref().and_then(|view| view.tab_offset(&key)).unwrap_or(placement::TAB_DEFAULT_OFFSET_Y);

    self.place = monitors::resolve(&displays, wanted.as_ref()).and_then(|spot| {
      let screen = monitors::find(&displays, &spot.monitor)?.screen;
      Some(Place { screen, spot, key })
    });
    self.offset_y = match &self.place {
      Some(place) => placement::clamp_offset(&place.screen, offset_y, self.tabs.count()),
      None => offset_y,
    };
    self.displays = displays;
    self.publish_place();
  }

  /// 명령이 읽는 자리 정보를 맞춘다.
  fn publish_place(&self) {
    let mut shared = self.shared.lock().unwrap();
    shared.tab_offset = self.offset_y;
    shared.displays = self.displays.clone();
    shared.spot = self.place.as_ref().map(|place| place.spot.clone());
  }

  /// 지금 자리를 이 모니터 구성의 자리로 기억한다.
  fn remember_place(&self) {
    if let (Some(place), Some(settings)) = (&self.place, self.app.try_state::<SettingsStore>()) {
      settings.remember_anchor(&place.key, &place.spot.monitor, place.spot.edge, self.offset_y);
    }
  }

  /// 자리가 바뀐 뒤: 보이는 창들을 새 자리로 옮기고 창들에 알린다.
  fn moved(&mut self, machine: &Hover) -> Vec<Effect> {
    self.publish_place();
    if self.tab_shown {
      self.place_tab();
    }
    if let Some(place) = &self.place {
      self.emit("anchor://changed", AnchorState { monitor: place.spot.monitor.clone(), edge: place.spot.edge });
    }
    // 열려 있는 서랍도 따라간다. 가장자리가 바뀌었으면 서랍 창이 좌우를 뒤집어 그린다.
    let showing = matches!(machine.phase(), Phase::Opening | Phase::Open);
    match machine.kind().filter(|kind| showing && self.pending != Some(*kind)) {
      Some(kind) => {
        if let Some(window) = windows::drawer(&self.app, kind) {
          self.place_drawer(&window, kind);
        }
        vec![Effect::Announce]
      }
      None => Vec::new(),
    }
  }

  /// 이 서랍을 켜 두었는가 (설정의 `tab.show`).
  fn allows(&self, kind: Kind) -> bool {
    match self.tabs {
      TabShow::Both => true,
      TabShow::Apps => kind == Kind::Apps,
      TabShow::Links => kind == Kind::Links,
    }
  }

  fn edge(&self) -> Edge {
    self.place.as_ref().map_or(Edge::Right, |place| place.spot.edge)
  }

  fn place_tab(&self) {
    let (Some(tab), Some(place)) = (windows::tab(&self.app), &self.place) else {
      log::warn!("탭 창이나 모니터를 찾지 못해 탭 위치를 잡지 않았어요");
      return;
    };
    // 보이는 부분을 먼저 정하고 옮긴다. 숨겨 둔 창을 다시 보일 때 넓은 채로 한순간 보이지 않게 한다.
    windows::clip(&tab, self.tab_clip(place));
    let rect = placement::tab_rect(&place.screen, place.spot.edge, self.offset_y, self.hint, self.tabs.count());
    warn(windows::fit(&tab, rect), "탭 창을 제자리에 놓지 못했어요");
  }

  /// 탭 창의 크기는 그대로 두고 보이는 부분만 쉬는 두께와 나온 두께 사이에서 바꾼다.
  fn clip_tab(&self) {
    let (Some(tab), Some(place)) = (windows::tab(&self.app), &self.place) else {
      log::warn!("탭 창이나 모니터를 찾지 못해 탭의 보이는 부분을 바꾸지 않았어요");
      return;
    };
    windows::clip(&tab, self.tab_clip(place));
  }

  /// 탭이 나와 있으면 창 전체, 쉬는 중이면 가장자리 쪽 띠.
  fn tab_clip(&self, place: &Place) -> Option<placement::Rect> {
    if self.tab_out { None } else { Some(placement::tab_rest_clip(&place.screen, place.spot.edge, self.rest, self.hint, self.tabs.count())) }
  }

  fn cursor_in_drawer(&self) -> Option<bool> {
    let rect = self.drawer_rect?;
    let cursor = self.app.cursor_position().ok()?;
    Some(rect.contains(cursor.x, cursor.y))
  }

  /// 서랍 밖에서 마우스 단추가 새로 눌렸는가.
  fn clicked_outside(&mut self, machine: &Hover) -> bool {
    if !machine.watches_outside() {
      self.watching = false;
      return false;
    }
    let down = platform::mouse_button_down();
    // 지켜보기 시작할 때 이미 눌려 있던 단추는 클릭으로 치지 않는다.
    let pressed = self.watching && down && !self.button_was_down;
    self.watching = true;
    self.button_was_down = down;
    pressed && self.cursor_in_drawer() == Some(false)
  }

  /// 서랍이 열려 있는 동안 전역 Esc를 잡는다. 서랍 창은 포커스가 없어 키 입력을 받지 못한다.
  fn watch_esc(&mut self, on: bool) {
    if self.esc_on == on {
      return;
    }
    let shortcuts = self.app.global_shortcut();
    let result = if on {
      let tx = self.tx.clone();
      shortcuts.on_shortcut(ESC, move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
          let _ = tx.send(Msg::Esc);
        }
      })
    } else {
      shortcuts.unregister(ESC)
    };
    match result {
      Ok(()) => self.esc_on = on,
      // 다른 프로그램이 Esc를 잡고 있으면 실패한다. 마우스로는 계속 닫을 수 있다.
      Err(error) => log::warn!("Esc 단축키를 {}지 못했어요: {error}", if on { "잡" } else { "놓" }),
    }
  }

  /// 링크 서랍 위에서의 Ctrl+V를 전역 단축키로 잡거나 놓는다 (docs/03-architecture.md 6절).
  /// 서랍 창은 포커스가 없어 붙여넣기를 직접 받지 못한다. 잡고 있는 동안에는 쓰던 프로그램에
  /// Ctrl+V가 가지 않으므로, 마우스가 링크 서랍 위에 있을 때만 잡는다.
  fn watch_paste(&mut self, on: bool) {
    if self.paste_on == on {
      return;
    }
    let shortcuts = self.app.global_shortcut();
    let result = if on {
      let tx = self.tx.clone();
      shortcuts.on_shortcut(PASTE, move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
          let _ = tx.send(Msg::Paste);
        }
      })
    } else {
      shortcuts.unregister(PASTE)
    };
    match result {
      Ok(()) => self.paste_on = on,
      Err(error) => {
        // 다른 프로그램이 Ctrl+V를 전역으로 잡고 있으면 실패한다. "+" 단추와 끌어다 놓기로는 넣을 수 있다.
        // 잡지 못한 것을 드나들 때마다 다시 해 보지 않도록, 놓을 때의 실패는 놓은 것으로 친다.
        log::warn!("Ctrl+V 단축키를 {}지 못했어요: {error}", if on { "잡" } else { "놓" });
        if !on {
          self.paste_on = false;
        }
      }
    }
  }

  fn emit<S: Serialize + Clone>(&self, event: &str, payload: S) {
    warn(self.app.emit(event, payload), "이벤트를 보내지 못했어요");
  }
}

fn warn<T>(result: tauri::Result<T>, what: &str) {
  if let Err(error) = result {
    log::warn!("{what}: {error}");
  }
}
