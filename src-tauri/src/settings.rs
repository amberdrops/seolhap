//! `settings.json`의 주인 (docs/04-data-model.md 3절, schema/settings.schema.json).
//!
//! 설정은 JSON 값 그대로 들고 있다. 파일에 없는 항목은 기본값으로 채우고, 범위를 벗어난 값은
//! 범위 안으로 당기고, 모르는 항목은 지우지 않고 그대로 둔다. Rust가 쓰는 값만 [`View`]로 꺼낸다.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::library::migrate;
use crate::library::model::is_color;
use crate::monitors::Edge;
use crate::storage::{self, DataDir, Debouncer};

pub const SCHEMA_VERSION: u64 = 1;

/// 처음 보는 모니터 구성에서 쓸 탭 세로 위치를 담은 키. 구성마다의 자리는 모니터 구성 키
/// (`monitors::config_key`)로 기억한다. 5단계까지는 이 키 하나에 세로 위치를 기억했다.
pub const DEFAULT_ANCHOR: &str = "default";

pub fn defaults() -> Value {
  json!({
    "schemaVersion": SCHEMA_VERSION,
    "anchors": {},
    "open": { "mode": "hover", "dwellMs": 500, "closeDelayMs": 400, "closeAfterLaunch": true, "launchClick": "single" },
    "tab": { "restThickness": 12, "show": "both" },
    "hotkeys": { "apps": "Ctrl+Alt+Space", "links": "Ctrl+Alt+L" },
    "links": { "visiblePerCategory": 5, "colorMark": "stripe", "faceClip": "flower", "cardIcon": "site", "fetchFaviconOnline": false },
    "behavior": { "hideOnFullscreen": true, "autostart": false, "reduceMotion": false, "sound": false },
    "appearance": {
      "theme": "walnut",
      "palette": ["#3e7a6f", "#3d6b8c", "#44617a", "#6b5a8c", "#8c4a6b", "#a3563a", "#5a7a3a", "#6b5440"]
    },
    "hints": { "dwellHintShown": 0 }
  })
}

/// Rust가 쓰는 설정 값.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
  pub anchors: BTreeMap<String, Anchor>,
  pub open: OpenView,
  pub tab: TabView,
  pub hotkeys: HotkeysView,
  pub links: LinksView,
  pub behavior: BehaviorView,
  pub appearance: AppearanceView,
  pub hints: HintsView,
}

/// 탭으로 서랍을 이만큼 열고 나면 처음 사용 안내 말풍선을 더 보이지 않는다 (docs/02-ux-spec.md 1절).
/// 탭 창의 `HINT_OPENS`(src/tab/main.ts)와 같은 값이다.
pub const HINT_OPENS: u64 = 3;

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HintsView {
  /// 탭으로 서랍을 연 횟수. `HINT_OPENS`에서 멈춘다
  pub dwell_hint_shown: u64,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinksView {
  /// 카드에 사이트 아이콘이 없으면 인터넷에서 받는가. 설합이 하는 하나뿐인 네트워크 호출이다
  pub fetch_favicon_online: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BehaviorView {
  /// 전체화면 프로그램이나 발표 중에 탭을 숨기고 머무르기와 단축키를 끄는가
  pub hide_on_fullscreen: bool,
  /// Windows를 시작할 때 함께 켜는가
  pub autostart: bool,
  /// 서랍이 미끄러지지 않고 짧게 나타났다 사라지는가. 창이 그리고, Rust는 움직임이 끝나는 때를 그에 맞춰 센다
  pub reduce_motion: bool,
}

/// 서랍을 여닫는 전역 단축키. "Ctrl+Alt+Space" 같은 글이다 (읽는 것은 global-shortcut 플러그인).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct HotkeysView {
  pub apps: String,
  pub links: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
  /// 모니터 이름 (`\\.\DISPLAY1`). `default` 키에서는 비어 있다
  pub monitor: String,
  pub edge: Edge,
  pub offset_y: f64,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenView {
  pub close_delay_ms: u64,
  /// 항목을 실행한 뒤 서랍을 닫는가
  pub close_after_launch: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabView {
  pub rest_thickness: f64,
  /// 켜 둔 탭 (`tab.show`). 하나만 켜면 다른 서랍은 탭도 단축키도 트레이 메뉴도 쓰지 않는다
  pub show: TabShow,
}

/// 어느 탭을 켜 두는가: 둘 다, 앱만, 링크만 (docs/02-ux-spec.md 8절).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TabShow {
  #[default]
  Both,
  Apps,
  Links,
}

impl TabShow {
  /// 켜 둔 탭의 수 (탭 창의 높이를 정한다)
  pub fn count(self) -> usize {
    if self == TabShow::Both { 2 } else { 1 }
  }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct AppearanceView {
  pub palette: Vec<String>,
}

impl View {
  /// 그 모니터 구성에서 기억해 둔 자리. 처음 보는 구성이면 없다.
  pub fn anchor(&self, config_key: &str) -> Option<&Anchor> {
    self.anchors.get(config_key)
  }

  /// 그 구성에서 쓸 탭 세로 위치 (작업 영역 위에서, 논리 픽셀).
  /// 처음 보는 구성이면 `default`에 기억해 둔 값을 쓴다.
  pub fn tab_offset(&self, config_key: &str) -> Option<f64> {
    self.anchor(config_key).or_else(|| self.anchors.get(DEFAULT_ANCHOR)).map(|anchor| anchor.offset_y)
  }

  /// 처음 사용 안내 말풍선을 아직 보여야 하는가.
  pub fn hint_left(&self) -> bool {
    self.hints.dwell_hint_shown < HINT_OPENS
  }
}

// ── 채우기와 당기기 ────────────────────────────────────────

/// 객체는 깊이 합치고, 나머지는 통째로 바꾼다. `null`은 그 항목을 지운다
/// (지운 항목은 [`normalize`]가 기본값으로 다시 채우므로 "기본값으로 되돌리기"가 된다).
pub fn merge_patch(base: &mut Value, patch: Value) {
  match (base, patch) {
    (Value::Object(base), Value::Object(patch)) => {
      for (key, value) in patch {
        if value.is_null() {
          base.remove(&key);
        } else {
          merge_patch(base.entry(key).or_insert(Value::Null), value);
        }
      }
    }
    (base, patch) => *base = patch,
  }
}

fn same_kind(a: &Value, b: &Value) -> bool {
  std::mem::discriminant(a) == std::mem::discriminant(b)
}

/// 기본값에 있는 항목이 없거나 종류가 다르면(숫자 자리에 글자 등) 기본값을 넣는다.
/// 기본값에 없는 항목은 건드리지 않는다.
fn fill(target: &mut Map<String, Value>, defaults: &Map<String, Value>) {
  for (key, default) in defaults {
    match target.get_mut(key) {
      Some(value) if same_kind(value, default) => {
        if let (Value::Object(value), Value::Object(default)) = (value, default) {
          fill(value, default);
        }
      }
      _ => {
        target.insert(key.clone(), default.clone());
      }
    }
  }
}

fn clamp_int(section: &mut Value, key: &str, min: i64, max: i64) {
  if let Some(value) = section.get_mut(key) {
    let n = value.as_f64().map_or(min, |n| n.round() as i64);
    *value = n.clamp(min, max).into();
  }
}

fn one_of(section: &mut Value, key: &str, allowed: &[&str], default: &Value) {
  if let Some(value) = section.get_mut(key) {
    if !value.as_str().is_some_and(|s| allowed.contains(&s)) {
      *value = default[key].clone();
    }
  }
}

fn valid_anchor(anchor: &Value) -> bool {
  anchor["monitor"].is_string()
    && matches!(anchor["edge"].as_str(), Some("left" | "right"))
    && anchor["offsetY"].as_i64().is_some_and(|y| y >= 0)
}

/// 읽은 값을 쓸 수 있는 설정으로 만든다 (04 문서 3절의 세 규칙).
pub fn normalize(file: Value) -> Value {
  let defaults = defaults();
  let mut value = if file.is_object() { file } else { json!({}) };
  fill(value.as_object_mut().unwrap(), defaults.as_object().unwrap());
  value["schemaVersion"] = value["schemaVersion"].as_u64().filter(|v| *v >= 1).unwrap_or(SCHEMA_VERSION).into();

  clamp_int(&mut value["open"], "dwellMs", 200, 1500);
  clamp_int(&mut value["open"], "closeDelayMs", 0, 2000);
  one_of(&mut value["open"], "mode", &["hover", "click"], &defaults["open"]);
  one_of(&mut value["open"], "launchClick", &["single", "double"], &defaults["open"]);
  clamp_int(&mut value["tab"], "restThickness", 6, 24);
  one_of(&mut value["tab"], "show", &["both", "apps", "links"], &defaults["tab"]);
  clamp_int(&mut value["links"], "visiblePerCategory", 3, 12);
  one_of(&mut value["links"], "colorMark", &["stripe", "tab", "dot"], &defaults["links"]);
  one_of(&mut value["links"], "faceClip", &["flower", "plain"], &defaults["links"]);
  one_of(&mut value["links"], "cardIcon", &["site", "letter"], &defaults["links"]);
  clamp_int(&mut value["hints"], "dwellHintShown", 0, i64::MAX);

  // 색 목록: #rrggbb만 남기고 16개까지. 하나도 없으면 기본 목록.
  let palette: Vec<Value> = value["appearance"]["palette"]
    .as_array()
    .into_iter()
    .flatten()
    .filter(|color| color.as_str().is_some_and(is_color))
    .take(16)
    .cloned()
    .collect();
  value["appearance"]["palette"] = if palette.is_empty() { defaults["appearance"]["palette"].clone() } else { palette.into() };

  // 자리: 모양이 맞지 않는 것은 버린다 (세로 위치는 0 이상의 정수로 맞춘다).
  if let Some(anchors) = value["anchors"].as_object_mut() {
    for anchor in anchors.values_mut() {
      if anchor.is_object() {
        clamp_int(anchor, "offsetY", 0, i64::MAX);
      }
    }
    anchors.retain(|_, anchor| valid_anchor(anchor));
  }
  value
}

// ── 저장소 ─────────────────────────────────────────────────

type Notify = Box<dyn Fn(&Value) + Send + Sync>;

struct Core {
  dir: DataDir,
  value: Mutex<Value>,
  /// 더 새 버전에서 만든 설정이면 읽기만 하고 저장하지 않는다
  read_only: bool,
  notify: Notify,
}

/// Tauri의 관리 상태로 둔다.
pub struct SettingsStore {
  core: Arc<Core>,
  saver: Debouncer,
}

impl SettingsStore {
  /// `notify`는 설정이 바뀔 때마다 바뀐 뒤의 설정을 받는다 (`settings://changed`).
  pub fn open(dir: DataDir, notify: impl Fn(&Value) + Send + Sync + 'static) -> SettingsStore {
    SettingsStore::open_with(dir, storage::SAVE_DELAY, notify)
  }

  pub fn open_with(dir: DataDir, delay: Duration, notify: impl Fn(&Value) + Send + Sync + 'static) -> SettingsStore {
    let (value, read_only) = load(&dir);
    let core = Arc::new(Core { dir, value: Mutex::new(value), read_only, notify: Box::new(notify) });
    let saving = core.clone();
    let saver = Debouncer::start("seolhap-settings", delay, move || saving.save());
    SettingsStore { core, saver }
  }

  pub fn get(&self) -> Value {
    self.core.value.lock().unwrap().clone()
  }

  pub fn view(&self) -> View {
    view_of(&self.get())
  }

  /// 일부만 바꾼다. 바뀐 뒤의 설정 전체를 돌려주고 창들에 알린다.
  pub fn set(&self, patch: Value) -> Value {
    let mut value = self.core.value.lock().unwrap();
    let mut next = value.clone();
    merge_patch(&mut next, patch);
    *value = normalize(next);
    (self.core.notify)(&value);
    let out = value.clone();
    drop(value);
    self.saver.touch();
    out
  }

  /// 그 모니터 구성에서의 자리(모니터, 가장자리, 탭 세로 위치)를 기억한다.
  /// 탭을 끄는 동안 여러 번 불리므로 창들에 알리지 않고 저장만 한다
  /// (자리가 바뀐 것은 `runner.rs`가 `anchor://changed`로 따로 알린다).
  pub fn remember_anchor(&self, config_key: &str, monitor: &str, edge: Edge, offset_y: f64) {
    let edge = match edge {
      Edge::Left => "left",
      Edge::Right => "right",
    };
    let anchor = json!({ "monitor": monitor, "edge": edge, "offsetY": offset_y.max(0.0).round() as i64 });
    let mut value = self.core.value.lock().unwrap();
    if value["anchors"][config_key] == anchor {
      return;
    }
    value["anchors"][config_key] = anchor;
    drop(value);
    self.saver.touch();
  }

  /// 탭으로 서랍을 연 것을 센다 (`hints.dwellHintShown`). `HINT_OPENS`에서 멈춘다.
  /// 셌으면 창들에 알리고(탭 창이 말풍선을 거둔다) 바뀐 뒤의 값을 돌려준다. 이미 다 셌으면 없다.
  pub fn count_hint_open(&self) -> Option<View> {
    let mut value = self.core.value.lock().unwrap();
    let shown = value["hints"]["dwellHintShown"].as_u64().unwrap_or(0);
    if shown >= HINT_OPENS {
      return None;
    }
    value["hints"]["dwellHintShown"] = (shown + 1).into();
    (self.core.notify)(&value);
    let view = view_of(&value);
    drop(value);
    self.saver.touch();
    Some(view)
  }

  /// 기다리지 않고 지금 저장한다 (종료할 때).
  pub fn flush(&self) {
    self.saver.flush();
  }
}

fn view_of(value: &Value) -> View {
  // normalize를 거친 값은 늘 이 모양으로 읽힌다. 그래도 읽히지 않으면 기본값을 쓴다.
  View::deserialize(value).unwrap_or_else(|error| {
    log::error!("설정을 읽지 못해 기본값을 써요: {error}");
    View::deserialize(&defaults()).expect("기본 설정은 늘 읽힌다")
  })
}

impl Core {
  fn save(&self) {
    if self.read_only {
      return;
    }
    let value = self.value.lock().unwrap().clone();
    let written = storage::to_json(&value).and_then(|bytes| storage::write_atomic(&self.dir.settings(), &bytes));
    if let Err(error) = written {
      log::error!("settings.json을 저장하지 못했어요: {error}");
    }
  }
}

/// 설정 파일을 읽는다. 두 번째 값은 "읽기만 한다"(더 새 버전).
///
/// 깨진 설정은 `settings.broken-<시각>.json`으로 옮겨 두고 기본값으로 시작한다.
/// 설정은 다시 맞추면 되므로 library와 달리 묻지 않는다.
fn load(dir: &DataDir) -> (Value, bool) {
  let path = dir.settings();
  let bytes = match fs::read(&path) {
    Ok(bytes) => bytes,
    Err(error) => {
      if error.kind() != io::ErrorKind::NotFound {
        log::error!("settings.json을 읽지 못해 기본값을 써요: {error}");
      }
      return (normalize(json!({})), false);
    }
  };

  let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
  let parsed = serde_json::from_slice::<Value>(bytes)
    .map_err(|e| e.to_string())
    .and_then(|value| if value.is_object() { Ok(value) } else { Err("객체가 아니에요".to_string()) })
    .and_then(|mut value| {
      // 버전이 없는 설정 파일은 버전 1로 본다 (손으로 만든 파일일 수 있다).
      if value.get("schemaVersion").is_none() {
        value["schemaVersion"] = SCHEMA_VERSION.into();
      }
      migrate::run(value, migrate::SETTINGS_STEPS)
    });

  match parsed {
    Ok(migrate::Outcome::Current(value) | migrate::Outcome::Migrated { value, .. }) => (normalize(value), false),
    Ok(migrate::Outcome::Newer { value, .. }) => {
      log::warn!("더 새 버전에서 만든 settings.json이에요. 읽기만 해요");
      (normalize(value), true)
    }
    Err(why) => {
      let name = format!("settings.broken-{}.json", storage::now().file);
      log::error!("settings.json이 깨져 있어 {name}으로 옮기고 기본값을 써요: {why}");
      if let Err(error) = fs::rename(&path, path.with_file_name(&name)) {
        log::error!("깨진 설정 파일을 옮겨 두지 못했어요: {error}");
      }
      (normalize(json!({})), false)
    }
  }
}

#[cfg(test)]
mod tests {
  use std::sync::mpsc;

  use super::*;
  use crate::storage::testing::TempDir;

  const NEVER: Duration = Duration::from_secs(3600);

  fn schema_errors(instance: &Value) -> Vec<String> {
    let schema: Value = serde_json::from_str(include_str!("../../schema/settings.schema.json")).unwrap();
    let validator = jsonschema::options().should_validate_formats(true).build(&schema).unwrap();
    validator.iter_errors(instance).map(|e| format!("{}: {e}", e.instance_path())).collect()
  }

  fn dir(tmp: &TempDir) -> DataDir {
    DataDir { root: tmp.path().to_path_buf(), portable: false }
  }

  fn open(tmp: &TempDir) -> SettingsStore {
    SettingsStore::open_with(dir(tmp), NEVER, |_| {})
  }

  #[test]
  fn 예시_설정과_기본_설정이_스키마를_통과한다() {
    let sample: Value = serde_json::from_str(include_str!("../../data-sample/settings.sample.json")).unwrap();
    assert_eq!(schema_errors(&sample), Vec::<String>::new());
    assert_eq!(schema_errors(&defaults()), Vec::<String>::new());
    // 예시는 기본값에 자리 하나를 더한 것이다. 정규화해도 바뀌지 않는다.
    assert_eq!(normalize(sample.clone()), sample);
    let mut without_anchors = sample;
    without_anchors["anchors"] = json!({});
    assert_eq!(without_anchors, defaults());
  }

  #[test]
  fn 파일에_없는_항목은_기본값으로_채운다() {
    let value = normalize(json!({ "open": { "dwellMs": 800 }, "behavior": {} }));
    assert_eq!(value["open"]["dwellMs"], 800);
    assert_eq!(value["open"]["closeDelayMs"], 400);
    assert_eq!(value["open"]["mode"], "hover");
    assert_eq!(value["behavior"]["hideOnFullscreen"], true);
    assert_eq!(value["hotkeys"]["apps"], "Ctrl+Alt+Space");
    assert_eq!(value["schemaVersion"], 1);
    assert_eq!(schema_errors(&value), Vec::<String>::new());
    assert_eq!(normalize(json!("엉뚱한 값")), defaults());
  }

  #[test]
  fn 모르는_항목은_지우지_않는다() {
    let value = normalize(json!({
      "future": { "x": 1 },
      "open": { "dwellMs": 600, "futureOption": "keep" },
      "appearance": { "theme": "oak", "futureList": [1, 2] }
    }));
    assert_eq!(value["future"], json!({ "x": 1 }));
    assert_eq!(value["open"]["futureOption"], "keep");
    assert_eq!(value["appearance"]["futureList"], json!([1, 2]));
    assert_eq!(value["appearance"]["theme"], "oak");
  }

  #[test]
  fn 범위를_벗어난_값은_범위_안으로_당긴다() {
    let value = normalize(json!({
      "open": { "dwellMs": 50, "closeDelayMs": 99999 },
      "tab": { "restThickness": 100 },
      "links": { "visiblePerCategory": 1 },
      "hints": { "dwellHintShown": -3 }
    }));
    assert_eq!(value["open"]["dwellMs"], 200);
    assert_eq!(value["open"]["closeDelayMs"], 2000);
    assert_eq!(value["tab"]["restThickness"], 24);
    assert_eq!(value["links"]["visiblePerCategory"], 3);
    assert_eq!(value["hints"]["dwellHintShown"], 0);

    let value = normalize(json!({ "open": { "dwellMs": 1500.4, "closeDelayMs": -1 }, "tab": { "restThickness": 5.6 }, "links": { "visiblePerCategory": 12 } }));
    assert_eq!(value["open"]["dwellMs"], 1500);
    assert_eq!(value["open"]["closeDelayMs"], 0);
    assert_eq!(value["tab"]["restThickness"], 6);
    assert_eq!(value["links"]["visiblePerCategory"], 12);
    assert_eq!(schema_errors(&value), Vec::<String>::new());
  }

  #[test]
  fn 종류가_다르거나_고를_수_없는_값은_기본값으로_바꾼다() {
    let value = normalize(json!({
      "open": { "mode": "telepathy", "dwellMs": "빨리", "launchClick": 2, "closeAfterLaunch": "yes" },
      "tab": 12,
      "links": { "colorMark": "full", "faceClip": "gold", "cardIcon": "emoji" },
      "hotkeys": { "apps": null },
      "appearance": { "palette": ["#ABCDEF", "red", 7, "#12345"] }
    }));
    assert_eq!(value["open"]["mode"], "hover");
    assert_eq!(value["open"]["dwellMs"], 500);
    assert_eq!(value["open"]["launchClick"], "single");
    assert_eq!(value["open"]["closeAfterLaunch"], true);
    assert_eq!(value["tab"], json!({ "restThickness": 12, "show": "both" }));
    assert_eq!(value["links"]["colorMark"], "stripe");
    assert_eq!(value["links"]["faceClip"], "flower");
    assert_eq!(value["links"]["cardIcon"], "site");
    assert_eq!(value["hotkeys"]["apps"], "Ctrl+Alt+Space");

    // 켜 둘 탭: 모르는 값은 "둘 다"로, 아는 값은 그대로.
    assert_eq!(normalize(json!({ "tab": { "show": "none" } }))["tab"]["show"], "both");
    assert_eq!(normalize(json!({ "tab": { "show": "links" } }))["tab"]["show"], "links");
    assert_eq!(view_of(&normalize(json!({ "tab": { "show": "apps" } }))).tab.show, TabShow::Apps);
    assert_eq!(TabShow::Both.count(), 2);
    assert_eq!(TabShow::Links.count(), 1);
    assert_eq!(value["appearance"]["palette"], json!(["#ABCDEF"]));
    assert_eq!(schema_errors(&value), Vec::<String>::new());

    let emptied = normalize(json!({ "appearance": { "palette": [] } }));
    assert_eq!(emptied["appearance"]["palette"], defaults()["appearance"]["palette"]);
    let many: Vec<String> = (0..20).map(|n| format!("#0000{n:02}")).collect();
    assert_eq!(normalize(json!({ "appearance": { "palette": many } }))["appearance"]["palette"].as_array().unwrap().len(), 16);
  }

  #[test]
  fn 모양이_맞지_않는_자리는_버린다() {
    let value = normalize(json!({
      "anchors": {
        "a1b2c3d4": { "monitor": "\\\\.\\DISPLAY1", "edge": "right", "offsetY": 96.4 },
        "bad-edge": { "monitor": "x", "edge": "top", "offsetY": 10 },
        "no-monitor": { "edge": "left", "offsetY": 10 },
        "negative": { "monitor": "x", "edge": "left", "offsetY": -20 },
        "not-object": 5
      }
    }));
    let anchors = value["anchors"].as_object().unwrap();
    assert_eq!(anchors.keys().collect::<Vec<_>>(), ["a1b2c3d4", "negative"]);
    assert_eq!(anchors["a1b2c3d4"]["offsetY"], 96);
    assert_eq!(anchors["negative"]["offsetY"], 0);
    assert_eq!(schema_errors(&value), Vec::<String>::new());
  }

  #[test]
  fn 일부만_바꾸면_나머지는_그대로이고_알림이_간다() {
    let tmp = TempDir::new("settings-set");
    let (tx, rx) = mpsc::channel();
    let store = SettingsStore::open_with(dir(&tmp), NEVER, move |value| {
      let _ = tx.send(value.clone());
    });
    assert_eq!(store.get(), defaults());

    let after = store.set(json!({ "open": { "dwellMs": 800 }, "appearance": { "palette": ["#112233"] } }));
    assert_eq!(after["open"]["dwellMs"], 800);
    assert_eq!(after["open"]["closeDelayMs"], 400);
    assert_eq!(after["appearance"]["palette"], json!(["#112233"]), "배열은 통째로 바꾼다");
    assert_eq!(rx.try_recv().unwrap(), after);

    // 범위를 벗어난 값은 당겨서 받는다. null은 기본값으로 되돌린다.
    let after = store.set(json!({ "open": { "dwellMs": 5, "closeDelayMs": null }, "tab": { "restThickness": 18 } }));
    assert_eq!(after["open"]["dwellMs"], 200);
    assert_eq!(after["open"]["closeDelayMs"], 400);
    assert_eq!(store.view().tab.rest_thickness, 18.0);
    assert_eq!(store.view().open.close_delay_ms, 400);
    assert_eq!(schema_errors(&store.get()), Vec::<String>::new());
  }

  #[test]
  fn 바꾼_설정은_저장되고_다시_열어도_남아_있다() {
    let tmp = TempDir::new("settings-persist");
    let store = open(&tmp);
    assert!(!dir(&tmp).settings().exists(), "바꾸기 전에는 파일을 만들지 않는다");
    store.set(json!({ "open": { "closeDelayMs": 700 }, "future": "keep" }));
    assert!(!dir(&tmp).settings().exists(), "바로 쓰지 않고 모았다가 쓴다");
    store.flush();
    drop(store);

    let saved: Value = serde_json::from_slice(&fs::read(dir(&tmp).settings()).unwrap()).unwrap();
    assert_eq!(saved["future"], "keep");
    let reopened = open(&tmp);
    assert_eq!(reopened.view().open.close_delay_ms, 700);
    assert_eq!(reopened.get()["future"], "keep");
  }

  #[test]
  fn 탭으로_연_횟수는_세_번까지만_세고_그때마다_알린다() {
    let tmp = TempDir::new("settings-hint");
    let (tx, rx) = mpsc::channel();
    let store = SettingsStore::open_with(dir(&tmp), NEVER, move |value| {
      let _ = tx.send(value["hints"]["dwellHintShown"].clone());
    });
    assert!(store.view().hint_left());

    assert!(store.count_hint_open().is_some_and(|view| view.hint_left()));
    assert!(store.count_hint_open().is_some_and(|view| view.hint_left()));
    assert!(store.count_hint_open().is_some_and(|view| !view.hint_left()), "세 번째에 안내가 끝난다");
    assert_eq!(rx.try_iter().collect::<Vec<_>>(), [json!(1), json!(2), json!(3)]);

    // 다 센 뒤에는 더 세지 않고 알리지도 않는다 (설정 파일을 열 때마다 쓰지 않는다).
    assert_eq!(store.count_hint_open(), None);
    assert!(rx.try_recv().is_err());
    assert_eq!(store.get()["hints"]["dwellHintShown"], HINT_OPENS);
    assert_eq!(schema_errors(&store.get()), Vec::<String>::new());

    // 설정 창의 "다시 보기"는 0으로 되돌린다.
    store.set(json!({ "hints": { "dwellHintShown": 0 } }));
    assert!(store.view().hint_left());
  }

  #[test]
  fn 탭_세로_위치를_기억한다() {
    let tmp = TempDir::new("settings-offset");
    let (tx, rx) = mpsc::channel();
    let store = SettingsStore::open_with(dir(&tmp), NEVER, move |value| {
      let _ = tx.send(value.clone());
    });
    assert_eq!(store.view().tab_offset("a1b2c3d4"), None);

    store.remember_anchor("a1b2c3d4", "\\\\.\\DISPLAY1", Edge::Right, 240.6);
    store.remember_anchor("a1b2c3d4", "\\\\.\\DISPLAY1", Edge::Right, -5.0);
    store.remember_anchor("a1b2c3d4", "\\\\.\\DISPLAY2", Edge::Left, 312.2);
    assert!(rx.try_recv().is_err(), "끄는 동안에는 창들에 알리지 않는다");
    let anchor = store.view().anchor("a1b2c3d4").cloned().unwrap();
    assert_eq!(anchor, Anchor { monitor: "\\\\.\\DISPLAY2".into(), edge: Edge::Left, offset_y: 312.0 });
    assert_eq!(schema_errors(&store.get()), Vec::<String>::new());
    store.flush();
    drop(store);

    assert_eq!(open(&tmp).view().tab_offset("a1b2c3d4"), Some(312.0));
  }

  #[test]
  fn 구성마다_자리를_따로_기억하고_처음_보는_구성은_default를_쓴다() {
    let tmp = TempDir::new("settings-anchors");
    // 5단계까지 쓰던 파일: `default` 키 하나에 세로 위치만 있다.
    fs::write(dir(&tmp).settings(), br#"{ "anchors": { "default": { "monitor": "", "edge": "right", "offsetY": 180 } } }"#).unwrap();
    let store = open(&tmp);
    assert_eq!(store.view().anchor("docked"), None);
    assert_eq!(store.view().tab_offset("docked"), Some(180.0));

    store.remember_anchor("docked", "B", Edge::Right, 300.0);
    store.remember_anchor("alone", "A", Edge::Left, 40.0);
    let view = store.view();
    assert_eq!(view.tab_offset("docked"), Some(300.0));
    assert_eq!(view.anchor("alone").map(|a| a.edge), Some(Edge::Left));
    assert_eq!(view.tab_offset("never-seen"), Some(180.0), "처음 보는 구성은 default의 값");
    assert_eq!(schema_errors(&store.get()), Vec::<String>::new());
  }

  #[test]
  fn 깨진_설정_파일은_옮겨_두고_기본값으로_시작한다() {
    let tmp = TempDir::new("settings-broken");
    fs::write(dir(&tmp).settings(), b"{ \"open\": ").unwrap();
    let store = open(&tmp);
    assert_eq!(store.get(), defaults());

    let names: Vec<String> = fs::read_dir(tmp.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    assert_eq!(names.len(), 1);
    assert!(names[0].starts_with("settings.broken-"), "{names:?}");
    assert_eq!(fs::read(tmp.path().join(&names[0])).unwrap(), b"{ \"open\": ");
  }

  #[test]
  fn 더_새_버전의_설정은_읽기만_하고_저장하지_않는다() {
    let tmp = TempDir::new("settings-newer");
    let bytes = serde_json::to_vec(&json!({ "schemaVersion": 2, "open": { "dwellMs": 900 }, "newThing": true })).unwrap();
    fs::write(dir(&tmp).settings(), &bytes).unwrap();

    let store = open(&tmp);
    assert_eq!(store.get()["open"]["dwellMs"], 900);
    assert_eq!(store.get()["schemaVersion"], 2);
    // 켜져 있는 동안에는 바뀌지만 파일에는 쓰지 않는다.
    assert_eq!(store.set(json!({ "open": { "dwellMs": 300 } }))["open"]["dwellMs"], 300);
    store.flush();
    assert_eq!(fs::read(dir(&tmp).settings()).unwrap(), bytes);
  }

  #[test]
  fn 버전이_없는_설정_파일도_읽는다() {
    let tmp = TempDir::new("settings-noversion");
    fs::write(dir(&tmp).settings(), br#"{ "open": { "dwellMs": 650 } }"#).unwrap();
    let store = open(&tmp);
    assert_eq!(store.get()["open"]["dwellMs"], 650);
    assert_eq!(store.get()["schemaVersion"], 1);
  }

  #[test]
  fn merge_patch는_객체를_깊이_합친다() {
    let mut base = json!({ "a": { "b": 1, "c": 2 }, "list": [1, 2, 3], "gone": true });
    merge_patch(&mut base, json!({ "a": { "b": 9, "d": { "e": 1 } }, "list": [4], "gone": null }));
    assert_eq!(base, json!({ "a": { "b": 9, "c": 2, "d": { "e": 1 } }, "list": [4] }));
  }
}
