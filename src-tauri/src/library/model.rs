//! `library.json`의 모양과 검증 (docs/04-data-model.md 2절, schema/library.schema.json).
//!
//! 모르는 필드는 `extra`에 담아 두었다가 그대로 다시 쓴다. 앞으로 추가될 필드를 지우지 않기 위해서다.

use std::collections::HashSet;
use std::hash::{BuildHasher, Hasher};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const SCHEMA_VERSION: u64 = 1;

/// 처음 쓰는 사람의 서랍에 놓이는 칸과 가이드 카드 (docs/02-ux-spec.md 3·4절 "빈 상태").
pub const FIRST_COMPARTMENT: &str = "자주 씀";
pub const FIRST_CATEGORY: &str = "기본";
/// 기본 색 목록의 첫 색 (docs/04-data-model.md 3절 `appearance.palette`)
pub const FIRST_COLOR: &str = "#3e7a6f";

pub const COMPARTMENT_NAME_MAX: usize = 20;
pub const APP_NAME_MAX: usize = 40;
pub const CATEGORY_NAME_MAX: usize = 20;
pub const CATEGORY_SHORT_MAX: usize = 4;
pub const CARD_TITLE_MAX: usize = 60;
pub const CARD_MEMO_MAX: usize = 200;
pub const CARD_BADGE_MAX: usize = 2;

type Extra = Map<String, Value>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
  pub schema_version: u64,
  pub updated_at: String,
  pub apps: Apps,
  pub links: Links,
  #[serde(flatten)]
  pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Apps {
  pub compartments: Vec<Compartment>,
  #[serde(flatten)]
  pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Compartment {
  pub id: String,
  pub name: String,
  pub items: Vec<AppItem>,
  #[serde(flatten)]
  pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppItem {
  pub id: String,
  pub name: String,
  pub target: String,
  pub args: String,
  pub working_dir: String,
  pub icon: Option<String>,
  pub custom_icon: bool,
  pub added_at: String,
  pub last_launched_at: Option<String>,
  pub launch_count: u64,
  #[serde(flatten)]
  pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Links {
  pub categories: Vec<Category>,
  #[serde(flatten)]
  pub extra: Extra,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sort {
  Manual,
  Recent,
  Name,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Browser {
  Default,
  Edge,
  Chrome,
  Whale,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Category {
  pub id: String,
  pub name: String,
  pub short: String,
  pub color: String,
  pub collapsed: bool,
  pub sort: Sort,
  pub cards: Vec<LinkCard>,
  #[serde(flatten)]
  pub extra: Extra,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCard {
  pub id: String,
  pub title: String,
  pub url: String,
  pub memo: String,
  pub badge: String,
  pub icon: Option<String>,
  pub browser: Browser,
  pub pinned: bool,
  pub added_at: String,
  pub last_opened_at: Option<String>,
  pub open_count: u64,
  #[serde(flatten)]
  pub extra: Extra,
}

impl Library {
  /// 처음 쓰는 사람의 빈 서랍: 칸 하나, 가이드 카드 하나.
  pub fn empty(now_utc: &str) -> Library {
    let mut taken = HashSet::new();
    Library {
      schema_version: SCHEMA_VERSION,
      updated_at: now_utc.to_string(),
      apps: Apps {
        compartments: vec![Compartment {
          id: new_id("cmp", &mut taken),
          name: FIRST_COMPARTMENT.into(),
          items: Vec::new(),
          extra: Extra::new(),
        }],
        extra: Extra::new(),
      },
      links: Links {
        categories: vec![Category {
          id: new_id("cat", &mut taken),
          name: FIRST_CATEGORY.into(),
          short: default_short(FIRST_CATEGORY),
          color: FIRST_COLOR.into(),
          collapsed: true,
          sort: Sort::Manual,
          cards: Vec::new(),
          extra: Extra::new(),
        }],
        extra: Extra::new(),
      },
      extra: Extra::new(),
    }
  }

  /// 쓰이고 있는 모든 id.
  pub fn ids(&self) -> HashSet<String> {
    let mut ids = HashSet::new();
    for c in &self.apps.compartments {
      ids.insert(c.id.clone());
      ids.extend(c.items.iter().map(|i| i.id.clone()));
    }
    for c in &self.links.categories {
      ids.insert(c.id.clone());
      ids.extend(c.cards.iter().map(|k| k.id.clone()));
    }
    ids
  }

  #[cfg(test)]
  pub fn app_count(&self) -> usize {
    self.apps.compartments.iter().map(|c| c.items.len()).sum()
  }

  #[cfg(test)]
  pub fn link_count(&self) -> usize {
    self.links.categories.iter().map(|c| c.cards.len()).sum()
  }
}

// ── id ─────────────────────────────────────────────────────

const ID_CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";

/// `<앞말>_` + 영문 소문자와 숫자 6자. 이미 쓰이는 id와 겹치지 않게 만들고 `taken`에 넣는다.
pub fn new_id(prefix: &str, taken: &mut HashSet<String>) -> String {
  loop {
    // 표준 라이브러리의 해시 씨앗은 만들 때마다 무작위다. id에는 이 정도로 충분하다.
    let mut n = std::collections::hash_map::RandomState::new().build_hasher().finish();
    let mut id = String::with_capacity(prefix.len() + 7);
    id.push_str(prefix);
    id.push('_');
    for _ in 0..6 {
      id.push(ID_CHARS[(n % 36) as usize] as char);
      n /= 36;
    }
    if taken.insert(id.clone()) {
      return id;
    }
  }
}

fn is_id(id: &str, prefix: &str) -> bool {
  id.strip_prefix(prefix)
    .and_then(|rest| rest.strip_prefix('_'))
    .is_some_and(|tail| tail.len() == 6 && tail.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
}

// ── 기본값 ─────────────────────────────────────────────────

/// 약칭의 기본값: 이름의 앞 두 글자.
pub fn default_short(name: &str) -> String {
  name.trim().chars().filter(|c| !c.is_whitespace()).take(2).collect()
}

/// 배지의 기본값: 이름의 첫 글자.
pub fn default_badge(title: &str) -> String {
  title.trim().chars().take(1).collect()
}

// ── 검증 ───────────────────────────────────────────────────

pub fn chars(text: &str) -> usize {
  text.chars().count()
}

fn within(text: &str, min: usize, max: usize) -> bool {
  (min..=max).contains(&chars(text))
}

pub fn is_color(color: &str) -> bool {
  color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_icon_file(name: &str) -> bool {
  name.strip_suffix(".png").is_some_and(|stem| {
    !stem.is_empty() && stem.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
  })
}

/// `2026-11-15T02:40:00Z` 꼴(RFC 3339)인가. 소수 초와 `+09:00` 같은 시간대도 받는다.
pub fn is_timestamp(text: &str) -> bool {
  let b = text.as_bytes();
  let digits = |range: std::ops::Range<usize>| b.get(range).is_some_and(|s| s.iter().all(u8::is_ascii_digit));
  let shape = b.len() >= 20
    && digits(0..4)
    && b[4] == b'-'
    && digits(5..7)
    && b[7] == b'-'
    && digits(8..10)
    && (b[10] == b'T' || b[10] == b't')
    && digits(11..13)
    && b[13] == b':'
    && digits(14..16)
    && b[16] == b':'
    && digits(17..19);
  if !shape {
    return false;
  }
  let mut rest = &text[19..];
  if let Some(fraction) = rest.strip_prefix('.') {
    let end = fraction.bytes().position(|c| !c.is_ascii_digit()).unwrap_or(fraction.len());
    if end == 0 {
      return false;
    }
    rest = &fraction[end..];
  }
  let zone = rest.as_bytes();
  match zone {
    [b'Z' | b'z'] => true,
    [b'+' | b'-', h1, h2, b':', m1, m2] => [h1, h2, m1, m2].iter().all(|c| c.is_ascii_digit()),
    _ => false,
  }
}

/// 스키마와 04 문서의 규칙에 맞는지 본다. 어긋나면 어디가 어긋났는지 돌려준다.
pub fn validate(library: &Library) -> Result<(), String> {
  if library.schema_version != SCHEMA_VERSION {
    return Err(format!("schemaVersion이 {}이에요", library.schema_version));
  }
  if !is_timestamp(&library.updated_at) {
    return Err("updatedAt이 시각이 아니에요".into());
  }
  if library.apps.compartments.is_empty() {
    return Err("칸이 하나도 없어요".into());
  }
  if library.links.categories.is_empty() {
    return Err("카테고리가 하나도 없어요".into());
  }

  let mut seen = HashSet::new();
  let mut unique = |id: &str, prefix: &str| -> Result<(), String> {
    if !is_id(id, prefix) {
      return Err(format!("id가 형식에 맞지 않아요: {id}"));
    }
    if !seen.insert(id.to_string()) {
      return Err(format!("id가 겹쳐요: {id}"));
    }
    Ok(())
  };
  let optional_time = |value: &Option<String>| value.as_deref().is_none_or(is_timestamp);
  let optional_icon = |value: &Option<String>| value.as_deref().is_none_or(is_icon_file);

  for compartment in &library.apps.compartments {
    unique(&compartment.id, "cmp")?;
    let at = &compartment.id;
    if !within(&compartment.name, 1, COMPARTMENT_NAME_MAX) {
      return Err(format!("{at}: 칸 이름 길이가 맞지 않아요"));
    }
    for item in &compartment.items {
      unique(&item.id, "app")?;
      let at = &item.id;
      if !within(&item.name, 1, APP_NAME_MAX) {
        return Err(format!("{at}: 이름 길이가 맞지 않아요"));
      }
      if chars(&item.target) < 3 {
        return Err(format!("{at}: 대상 경로가 없어요"));
      }
      if !optional_icon(&item.icon) {
        return Err(format!("{at}: 아이콘 파일 이름이 맞지 않아요"));
      }
      if !is_timestamp(&item.added_at) || !optional_time(&item.last_launched_at) {
        return Err(format!("{at}: 시각이 맞지 않아요"));
      }
    }
  }

  for category in &library.links.categories {
    unique(&category.id, "cat")?;
    let at = &category.id;
    if !within(&category.name, 1, CATEGORY_NAME_MAX) {
      return Err(format!("{at}: 카테고리 이름 길이가 맞지 않아요"));
    }
    if !within(&category.short, 1, CATEGORY_SHORT_MAX) {
      return Err(format!("{at}: 약칭 길이가 맞지 않아요"));
    }
    if !is_color(&category.color) {
      return Err(format!("{at}: 색이 #rrggbb 꼴이 아니에요"));
    }
    for card in &category.cards {
      unique(&card.id, "lnk")?;
      let at = &card.id;
      if !within(&card.title, 1, CARD_TITLE_MAX) {
        return Err(format!("{at}: 이름 길이가 맞지 않아요"));
      }
      if !(card.url.starts_with("http://") || card.url.starts_with("https://")) {
        return Err(format!("{at}: 주소가 http(s)가 아니에요"));
      }
      if chars(&card.memo) > CARD_MEMO_MAX {
        return Err(format!("{at}: 메모가 너무 길어요"));
      }
      if !within(&card.badge, 1, CARD_BADGE_MAX) {
        return Err(format!("{at}: 배지 글자 수가 맞지 않아요"));
      }
      if !optional_icon(&card.icon) {
        return Err(format!("{at}: 아이콘 파일 이름이 맞지 않아요"));
      }
      if !is_timestamp(&card.added_at) || !optional_time(&card.last_opened_at) {
        return Err(format!("{at}: 시각이 맞지 않아요"));
      }
    }
  }
  Ok(())
}

#[cfg(test)]
pub mod testing {
  use super::*;

  pub const SAMPLE: &str = include_str!("../../../data-sample/library.sample.json");

  pub fn sample() -> Library {
    serde_json::from_str(SAMPLE).unwrap()
  }

  /// `schema/library.schema.json`으로 확인한다. 어긋난 곳을 모두 돌려준다.
  pub fn schema_errors(instance: &Value) -> Vec<String> {
    let schema: Value = serde_json::from_str(include_str!("../../../schema/library.schema.json")).unwrap();
    let validator = jsonschema::options().should_validate_formats(true).build(&schema).unwrap();
    validator.iter_errors(instance).map(|e| format!("{}: {e}", e.instance_path())).collect()
  }
}

#[cfg(test)]
mod tests {
  use super::testing::*;
  use super::*;

  #[test]
  fn 예시_데이터가_스키마와_검증을_통과한다() {
    let raw: Value = serde_json::from_str(SAMPLE).unwrap();
    assert_eq!(schema_errors(&raw), Vec::<String>::new());
    let library = sample();
    assert_eq!(validate(&library), Ok(()));
    assert_eq!(library.app_count(), 12);
    assert_eq!(library.link_count(), 30);
  }

  #[test]
  fn 읽어서_다시_쓰면_내용이_그대로다() {
    let raw: Value = serde_json::from_str(SAMPLE).unwrap();
    let again = serde_json::to_value(sample()).unwrap();
    assert_eq!(raw, again);
  }

  #[test]
  fn 모르는_필드를_버리지_않는다() {
    let mut raw: Value = serde_json::from_str(SAMPLE).unwrap();
    raw["futureTop"] = serde_json::json!({ "a": 1 });
    raw["apps"]["futureApps"] = serde_json::json!(true);
    raw["apps"]["compartments"][0]["futureCompartment"] = serde_json::json!("x");
    raw["apps"]["compartments"][0]["items"][0]["futureItem"] = serde_json::json!([1, 2]);
    raw["links"]["categories"][0]["futureCategory"] = serde_json::json!(null);
    raw["links"]["categories"][0]["cards"][0]["futureCard"] = serde_json::json!(3.5);

    let library: Library = serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(validate(&library), Ok(()));
    assert_eq!(serde_json::to_value(&library).unwrap(), raw);
  }

  #[test]
  fn 빈_서랍은_칸_하나와_가이드_카드_하나이고_스키마에_맞는다() {
    let library = Library::empty("2026-11-30T00:00:00Z");
    assert_eq!(validate(&library), Ok(()));
    assert_eq!(schema_errors(&serde_json::to_value(&library).unwrap()), Vec::<String>::new());
    assert_eq!(library.apps.compartments.len(), 1);
    assert_eq!(library.apps.compartments[0].name, "자주 씀");
    assert_eq!(library.links.categories.len(), 1);
    assert_eq!(library.links.categories[0].name, "기본");
    assert_eq!(library.links.categories[0].short, "기본");
  }

  #[test]
  fn id는_형식에_맞고_겹치지_않는다() {
    let mut taken = HashSet::new();
    for _ in 0..500 {
      let id = new_id("lnk", &mut taken);
      assert!(is_id(&id, "lnk"), "{id}");
    }
    assert_eq!(taken.len(), 500);
    assert!(!is_id("lnk_ABC123", "lnk"));
    assert!(!is_id("lnk_abc12", "lnk"));
    assert!(!is_id("app_abc123", "lnk"));
  }

  #[test]
  fn 규칙에_어긋난_데이터를_알아본다() {
    let broken = |change: fn(&mut Library)| {
      let mut library = sample();
      change(&mut library);
      validate(&library)
    };

    assert!(broken(|l| l.apps.compartments.clear()).is_err());
    assert!(broken(|l| l.links.categories.clear()).is_err());
    assert!(broken(|l| l.schema_version = 2).is_err());
    assert!(broken(|l| l.updated_at = "어제".into()).is_err());
    assert!(broken(|l| l.apps.compartments[0].name.clear()).is_err());
    assert!(broken(|l| l.apps.compartments[0].name = "가".repeat(21)).is_err());
    assert!(broken(|l| l.apps.compartments[0].items[0].id = "app_BAD".into()).is_err());
    assert!(broken(|l| l.apps.compartments[0].items[0].icon = Some("../x.png".into())).is_err());
    assert!(broken(|l| l.links.categories[0].color = "blue".into()).is_err());
    assert!(broken(|l| l.links.categories[0].short = "다섯글자예".into()).is_err());
    assert!(broken(|l| l.links.categories[0].cards[0].url = "javascript:alert(1)".into()).is_err());
    assert!(broken(|l| l.links.categories[0].cards[0].badge = "세글자".into()).is_err());
    assert!(broken(|l| l.links.categories[0].cards[0].memo = "가".repeat(201)).is_err());
    // id는 서랍을 가로질러서도 겹치면 안 된다.
    assert!(
      broken(|l| {
        let id = l.links.categories[0].cards[0].id.clone();
        l.links.categories[1].cards[0].id = id;
      })
      .is_err()
    );
    // 한글 20자는 20자로 센다 (바이트가 아니라 글자 수).
    assert_eq!(broken(|l| l.apps.compartments[0].name = "가".repeat(20)), Ok(()));
  }

  #[test]
  fn 시각_형식을_알아본다() {
    for ok in ["2026-11-15T02:40:00Z", "2026-11-15T02:40:00.123Z", "2026-11-15T11:40:00+09:00"] {
      assert!(is_timestamp(ok), "{ok}");
    }
    for bad in ["", "2026-11-15", "2026-11-15 02:40:00Z", "2026-11-15T02:40:00", "2026-11-15T02:40:00.Z", "2026-11-15T02:40Z"] {
      assert!(!is_timestamp(bad), "{bad}");
    }
  }

  #[test]
  fn 약칭과_배지의_기본값() {
    assert_eq!(default_short("업무 시스템"), "업무");
    assert_eq!(default_short("AI · 커뮤니티"), "AI");
    assert_eq!(default_short("가"), "가");
    assert_eq!(default_badge("업무포털"), "업");
    assert_eq!(default_badge(" gaihub.net"), "g");
  }
}
