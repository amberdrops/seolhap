//! `library.json`을 바꾸는 연산 (docs/04-data-model.md 2절 "규칙", docs/03-architecture.md 4절).
//!
//! 파일도 창도 모르는 순수한 계산이다. `library.rs`가 복사본에 연산을 적용하고,
//! 성공했을 때만 원본을 바꾸므로 여기서는 중간에 실패해도 된다.

use serde::{Deserialize, Serialize};
use serde_json::Map;

use super::model::*;
use crate::links::url;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
  NotFound,
  Duplicate,
  Invalid,
  /// 마지막 칸이나 카테고리는 지울 수 없다
  LastOne,
  /// 더 새 버전의 데이터라 바꿀 수 없다
  ReadOnly,
  /// 데이터 파일이 깨져 있고, 어떻게 할지 아직 정하지 않았다
  Broken,
  Io,
  /// 앱의 대상 파일이 없다. 창이 다시 연결할지 묻는다
  TargetMissing,
}

/// 명령이 실패했을 때 창이 받는 내용. `message`는 그대로 화면에 보여도 되는 말이다.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpError {
  pub code: ErrorCode,
  pub message: String,
  /// 중복일 때 이미 있는 항목의 id
  #[serde(skip_serializing_if = "Option::is_none")]
  pub existing_id: Option<String>,
}

impl OpError {
  pub fn new(code: ErrorCode, message: impl Into<String>) -> OpError {
    OpError { code, message: message.into(), existing_id: None }
  }

  fn invalid(message: impl Into<String>) -> OpError {
    OpError::new(ErrorCode::Invalid, message)
  }

  fn not_found(what: &str) -> OpError {
    OpError::new(ErrorCode::NotFound, format!("{what} 찾지 못했어요"))
  }

  fn duplicate(message: &str, existing_id: &str) -> OpError {
    OpError { code: ErrorCode::Duplicate, message: message.into(), existing_id: Some(existing_id.into()) }
  }
}

pub type OpResult<T> = Result<T, OpError>;

// ── 공통 ───────────────────────────────────────────────────

/// 앞뒤 공백을 떼고 글자 수를 확인한다.
fn text(value: &str, min: usize, max: usize, what: &str) -> OpResult<String> {
  let value = value.trim();
  let n = chars(value);
  if n < min || n > max {
    let range = if min == 0 { format!("{max}자까지") } else { format!("{min}~{max}자로") };
    return Err(OpError::invalid(format!("{what} {range} 적어 주세요")));
  }
  Ok(value.to_string())
}

fn clip(value: &str, max: usize) -> String {
  value.trim().chars().take(max).collect::<String>().trim_end().to_string()
}

fn insert_at<T>(list: &mut Vec<T>, index: Option<usize>, value: T) {
  let at = index.map_or(list.len(), |i| i.min(list.len()));
  list.insert(at, value);
}

/// 드라이브 문자나 네트워크 경로로 시작하는 Windows 절대 경로인가.
pub fn is_absolute_path(path: &str) -> bool {
  let b = path.as_bytes();
  let drive = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/');
  let network = path.starts_with(r"\\") && chars(path) > 2;
  drive || network
}

// ── 앱 ─────────────────────────────────────────────────────

/// 새로 넣을 앱. 놓인 파일을 해석한 결과다 (`apps/resolve.rs`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppDraft {
  pub name: String,
  pub target: String,
  pub args: String,
  pub working_dir: String,
  pub icon: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppPatch {
  pub name: Option<String>,
  pub args: Option<String>,
  pub working_dir: Option<String>,
}

fn locate_app(library: &Library, id: &str) -> OpResult<(usize, usize)> {
  library
    .apps
    .compartments
    .iter()
    .enumerate()
    .find_map(|(c, compartment)| compartment.items.iter().position(|item| item.id == id).map(|i| (c, i)))
    .ok_or_else(|| OpError::not_found("앱을"))
}

fn compartment_index(library: &Library, id: &str) -> OpResult<usize> {
  library.apps.compartments.iter().position(|c| c.id == id).ok_or_else(|| OpError::not_found("칸을"))
}

/// 같은 앱인가: `target`과 `args`가 모두 같다. 경로는 대소문자를 무시한다.
pub fn same_app(a_target: &str, a_args: &str, b_target: &str, b_args: &str) -> bool {
  a_target.to_lowercase() == b_target.to_lowercase() && a_args == b_args
}

/// 이미 들어 있는 같은 앱. `except`는 자기 자신을 뺄 때 쓴다.
pub fn find_app<'a>(library: &'a Library, target: &str, args: &str, except: Option<&str>) -> Option<&'a AppItem> {
  library
    .apps
    .compartments
    .iter()
    .flat_map(|c| &c.items)
    .find(|item| Some(item.id.as_str()) != except && same_app(&item.target, &item.args, target, args))
}

fn check_working_dir(dir: &str) -> OpResult<String> {
  let dir = dir.trim();
  if !dir.is_empty() && !is_absolute_path(dir) {
    return Err(OpError::invalid("작업 폴더는 전체 경로로 적어 주세요"));
  }
  Ok(dir.to_string())
}

/// 앱을 칸에 넣는다. 같은 앱이 이미 있으면 `duplicate`로 거절한다. 이름이 길면 잘라서 넣는다.
pub fn add_app(library: &mut Library, draft: AppDraft, compartment_id: &str, index: Option<usize>, now: &str) -> OpResult<AppItem> {
  let c = compartment_index(library, compartment_id)?;
  let target = draft.target.trim().to_string();
  if !is_absolute_path(&target) {
    return Err(OpError::invalid("실행파일은 전체 경로여야 해요"));
  }
  if let Some(existing) = find_app(library, &target, &draft.args, None) {
    return Err(OpError::duplicate("이미 서랍에 있는 앱이에요", &existing.id));
  }
  let name = clip(&draft.name, APP_NAME_MAX);
  if name.is_empty() {
    return Err(OpError::invalid("이름을 적어 주세요"));
  }

  let item = AppItem {
    id: new_id("app", &mut library.ids()),
    name,
    target,
    args: draft.args,
    working_dir: check_working_dir(&draft.working_dir)?,
    icon: draft.icon,
    custom_icon: false,
    added_at: now.to_string(),
    last_launched_at: None,
    launch_count: 0,
    extra: Map::new(),
  };
  insert_at(&mut library.apps.compartments[c].items, index, item.clone());
  Ok(item)
}

pub fn update_app(library: &mut Library, id: &str, patch: AppPatch) -> OpResult<()> {
  let (c, i) = locate_app(library, id)?;
  let current = &library.apps.compartments[c].items[i];

  let name = patch.name.map(|name| text(&name, 1, APP_NAME_MAX, "이름을")).transpose()?;
  let working_dir = patch.working_dir.map(|dir| check_working_dir(&dir)).transpose()?;
  if let Some(args) = &patch.args {
    if let Some(existing) = find_app(library, &current.target, args, Some(id)) {
      return Err(OpError::duplicate("같은 앱이 이미 서랍에 있어요", &existing.id));
    }
  }

  let item = &mut library.apps.compartments[c].items[i];
  if let Some(name) = name {
    item.name = name;
  }
  if let Some(args) = patch.args {
    item.args = args;
  }
  if let Some(working_dir) = working_dir {
    item.working_dir = working_dir;
  }
  Ok(())
}

/// 대상을 다시 연결한다 (대상 파일이 없어졌을 때).
pub fn relink_app(library: &mut Library, id: &str, target: &str, args: &str, working_dir: &str) -> OpResult<()> {
  let (c, i) = locate_app(library, id)?;
  let target = target.trim();
  if !is_absolute_path(target) {
    return Err(OpError::invalid("실행파일은 전체 경로여야 해요"));
  }
  if let Some(existing) = find_app(library, target, args, Some(id)) {
    return Err(OpError::duplicate("같은 앱이 이미 서랍에 있어요", &existing.id));
  }
  let working_dir = check_working_dir(working_dir)?;
  let item = &mut library.apps.compartments[c].items[i];
  item.target = target.to_string();
  item.args = args.to_string();
  item.working_dir = working_dir;
  Ok(())
}

/// 아이콘 파일을 바꾼다. 전에 쓰던 파일 이름을 돌려준다 (부른 쪽이 지운다).
/// `custom`은 사용자가 지정한 그림인가다. 아이콘이 없으면 늘 false로 둔다.
pub fn set_app_icon(library: &mut Library, id: &str, icon: Option<String>, custom: bool) -> OpResult<Option<String>> {
  let (c, i) = locate_app(library, id)?;
  let item = &mut library.apps.compartments[c].items[i];
  item.custom_icon = custom && icon.is_some();
  Ok(std::mem::replace(&mut item.icon, icon))
}

/// 실행했다고 적는다: 횟수를 올리고 시각을 남긴다. 검색 순위에 쓴다.
pub fn record_launch(library: &mut Library, id: &str, now: &str) -> OpResult<()> {
  let (c, i) = locate_app(library, id)?;
  let item = &mut library.apps.compartments[c].items[i];
  item.launch_count = item.launch_count.saturating_add(1);
  item.last_launched_at = Some(now.to_string());
  Ok(())
}

pub fn remove_app(library: &mut Library, id: &str) -> OpResult<AppItem> {
  let (c, i) = locate_app(library, id)?;
  Ok(library.apps.compartments[c].items.remove(i))
}

/// 앱을 칸의 `index` 자리로 옮긴다. `index`는 옮긴 뒤의 자리다.
pub fn move_app(library: &mut Library, id: &str, compartment_id: &str, index: usize) -> OpResult<()> {
  let (c, i) = locate_app(library, id)?;
  let to = compartment_index(library, compartment_id)?;
  let item = library.apps.compartments[c].items.remove(i);
  insert_at(&mut library.apps.compartments[to].items, Some(index), item);
  Ok(())
}

// ── 칸 ─────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompartmentPatch {
  pub name: Option<String>,
}

pub fn add_compartment(library: &mut Library, name: &str, index: Option<usize>) -> OpResult<Compartment> {
  let compartment = Compartment {
    id: new_id("cmp", &mut library.ids()),
    name: text(name, 1, COMPARTMENT_NAME_MAX, "칸 이름을")?,
    items: Vec::new(),
    extra: Map::new(),
  };
  insert_at(&mut library.apps.compartments, index, compartment.clone());
  Ok(compartment)
}

pub fn update_compartment(library: &mut Library, id: &str, patch: CompartmentPatch) -> OpResult<()> {
  let c = compartment_index(library, id)?;
  if let Some(name) = patch.name {
    library.apps.compartments[c].name = text(&name, 1, COMPARTMENT_NAME_MAX, "칸 이름을")?;
  }
  Ok(())
}

/// 칸을 지운다. 안의 앱은 `move_items_to` 칸의 끝으로 옮기고, 없으면 함께 지운다.
pub fn remove_compartment(library: &mut Library, id: &str, move_items_to: Option<&str>) -> OpResult<()> {
  let c = compartment_index(library, id)?;
  if library.apps.compartments.len() == 1 {
    return Err(OpError::new(ErrorCode::LastOne, "마지막 칸은 지울 수 없어요"));
  }
  if move_items_to == Some(id) {
    return Err(OpError::invalid("지우는 칸으로는 옮길 수 없어요"));
  }
  if let Some(to) = move_items_to {
    compartment_index(library, to)?;
  }
  let removed = library.apps.compartments.remove(c);
  if let Some(to) = move_items_to {
    let to = compartment_index(library, to)?;
    library.apps.compartments[to].items.extend(removed.items);
  }
  Ok(())
}

pub fn move_compartment(library: &mut Library, id: &str, index: usize) -> OpResult<()> {
  let c = compartment_index(library, id)?;
  let compartment = library.apps.compartments.remove(c);
  insert_at(&mut library.apps.compartments, Some(index), compartment);
  Ok(())
}

// ── 링크 ───────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkPatch {
  pub title: Option<String>,
  pub url: Option<String>,
  pub memo: Option<String>,
  pub badge: Option<String>,
  pub browser: Option<Browser>,
  pub pinned: Option<bool>,
}

fn locate_card(library: &Library, id: &str) -> OpResult<(usize, usize)> {
  library
    .links
    .categories
    .iter()
    .enumerate()
    .find_map(|(c, category)| category.cards.iter().position(|card| card.id == id).map(|i| (c, i)))
    .ok_or_else(|| OpError::not_found("카드를"))
}

fn category_index(library: &Library, id: &str) -> OpResult<usize> {
  library.links.categories.iter().position(|c| c.id == id).ok_or_else(|| OpError::not_found("카테고리를"))
}

/// 이미 들어 있는 같은 주소의 카드. 정규화한 주소가 같으면 같은 카드다.
pub fn find_link<'a>(library: &'a Library, address: &str, except: Option<&str>) -> Option<&'a LinkCard> {
  let wanted = url::normalize(address)?;
  library
    .links
    .categories
    .iter()
    .flat_map(|c| &c.cards)
    .find(|card| Some(card.id.as_str()) != except && url::normalize(&card.url).as_deref() == Some(wanted.as_str()))
}

fn check_url(address: &str) -> OpResult<String> {
  url::stored(address).ok_or_else(|| OpError::invalid("http나 https로 시작하는 주소만 넣을 수 있어요"))
}

/// 카드를 추가한다. 이름을 모르면 호스트 이름을 쓴다. 너무 긴 이름은 잘라서 넣는다
/// (브라우저에서 끌어 온 제목은 길 수 있다).
pub fn add_link(
  library: &mut Library,
  address: &str,
  title: Option<&str>,
  category_id: &str,
  index: Option<usize>,
  now: &str,
) -> OpResult<LinkCard> {
  let c = category_index(library, category_id)?;
  let stored = check_url(address)?;
  if let Some(existing) = find_link(library, &stored, None) {
    return Err(OpError::duplicate("이미 있는 주소예요", &existing.id));
  }
  let title = match title.map(|t| clip(t, CARD_TITLE_MAX)).filter(|t| !t.is_empty()) {
    Some(title) => title,
    None => clip(&url::host(&stored).unwrap_or_default(), CARD_TITLE_MAX),
  };

  let card = LinkCard {
    id: new_id("lnk", &mut library.ids()),
    badge: default_badge(&title),
    title,
    url: stored,
    memo: String::new(),
    icon: None,
    browser: Browser::Default,
    pinned: false,
    added_at: now.to_string(),
    last_opened_at: None,
    open_count: 0,
    extra: Map::new(),
  };
  insert_at(&mut library.links.categories[c].cards, index, card.clone());
  Ok(card)
}

pub fn update_link(library: &mut Library, id: &str, patch: LinkPatch) -> OpResult<()> {
  let (c, i) = locate_card(library, id)?;

  let title = patch.title.map(|t| text(&t, 1, CARD_TITLE_MAX, "이름을")).transpose()?;
  let memo = patch.memo.map(|m| text(&m, 0, CARD_MEMO_MAX, "메모는")).transpose()?;
  let badge = patch.badge.map(|b| text(&b, 1, CARD_BADGE_MAX, "배지 글자는")).transpose()?;
  let address = patch.url.map(|u| check_url(&u)).transpose()?;
  if let Some(address) = &address {
    if let Some(existing) = find_link(library, address, Some(id)) {
      return Err(OpError::duplicate("이미 있는 주소예요", &existing.id));
    }
  }

  let card = &mut library.links.categories[c].cards[i];
  if let Some(title) = title {
    card.title = title;
  }
  if let Some(address) = address {
    card.url = address;
  }
  if let Some(memo) = memo {
    card.memo = memo;
  }
  if let Some(badge) = badge {
    card.badge = badge;
  }
  if let Some(browser) = patch.browser {
    card.browser = browser;
  }
  if let Some(pinned) = patch.pinned {
    card.pinned = pinned;
  }
  Ok(())
}

/// 열었다고 적는다: 횟수를 올리고 시각을 남긴다. 정렬("최근에 연 순서")과 검색 순위에 쓴다.
pub fn record_open(library: &mut Library, id: &str, now: &str) -> OpResult<()> {
  let (c, i) = locate_card(library, id)?;
  let card = &mut library.links.categories[c].cards[i];
  card.open_count = card.open_count.saturating_add(1);
  card.last_opened_at = Some(now.to_string());
  Ok(())
}

/// 사이트 아이콘 파일을 바꾼다. 전에 쓰던 파일 이름을 돌려준다 (부른 쪽이 지운다).
pub fn set_link_icon(library: &mut Library, id: &str, icon: Option<String>) -> OpResult<Option<String>> {
  let (c, i) = locate_card(library, id)?;
  Ok(std::mem::replace(&mut library.links.categories[c].cards[i].icon, icon))
}

/// 가져올 즐겨찾기 묶음 하나. 카테고리 하나가 된다.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bundle {
  pub name: String,
  /// (주소, 이름). 이름이 비어 있으면 호스트 이름을 쓴다
  pub links: Vec<(String, String)>,
}

/// `import_bookmarks`의 결과.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Imported {
  /// 새로 만든 카드의 (id, 주소). 부른 쪽이 사이트 아이콘을 찾아 붙인다
  pub added: Vec<(String, String)>,
  /// 이미 있는 주소라 건너뛴 수
  pub skipped: usize,
  /// 새로 만든 카테고리의 수
  pub categories: usize,
}

/// 묶음 이름이 비어 있을 때의 카테고리 이름
const IMPORT_CATEGORY: &str = "즐겨찾기";

/// 즐겨찾기 묶음을 카테고리로 가져온다 (docs/04-data-model.md 8절).
///
/// - 묶음 하나가 카테고리 하나다. 이름이 길면 잘라서 쓴다. 같은 이름의 카테고리가 있으면 거기에 넣는다.
/// - 새 카테고리의 색은 기본 색 목록에서 차례로 준다.
/// - 정규화한 주소가 이미 있으면 건너뛴다 (같은 가져오기 안에서 겹친 것도). `http`, `https`가 아닌 주소는 세지 않고 버린다.
/// - 넣을 것이 없는 묶음은 카테고리를 만들지 않는다.
pub fn import_bookmarks(library: &mut Library, bundles: &[Bundle], palette: &[String], now: &str) -> OpResult<Imported> {
  let mut result = Imported::default();
  for bundle in bundles {
    let name = Some(clip(&bundle.name, CATEGORY_NAME_MAX)).filter(|name| !name.is_empty()).unwrap_or_else(|| IMPORT_CATEGORY.to_string());
    let mut category = library.links.categories.iter().find(|c| c.name == name).map(|c| c.id.clone());
    for (address, title) in &bundle.links {
      let Some(stored) = url::stored(address) else { continue };
      if find_link(library, &stored, None).is_some() {
        result.skipped += 1;
        continue;
      }
      let category_id = match category.clone() {
        Some(id) => id,
        None => {
          let made = add_category(library, &name, None, None, None, palette)?;
          result.categories += 1;
          category = Some(made.id.clone());
          made.id
        }
      };
      let card = add_link(library, &stored, Some(title), &category_id, None, now)?;
      result.added.push((card.id, card.url));
    }
  }
  Ok(result)
}

pub fn remove_link(library: &mut Library, id: &str) -> OpResult<LinkCard> {
  let (c, i) = locate_card(library, id)?;
  Ok(library.links.categories[c].cards.remove(i))
}

/// 카드를 카테고리의 `index` 자리로 옮긴다. `index`는 옮긴 뒤의 자리다.
pub fn move_link(library: &mut Library, id: &str, category_id: &str, index: usize) -> OpResult<()> {
  let (c, i) = locate_card(library, id)?;
  let to = category_index(library, category_id)?;
  let card = library.links.categories[c].cards.remove(i);
  insert_at(&mut library.links.categories[to].cards, Some(index), card);
  Ok(())
}

// ── 카테고리 ───────────────────────────────────────────────

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CategoryPatch {
  pub name: Option<String>,
  pub short: Option<String>,
  pub color: Option<String>,
  pub collapsed: Option<bool>,
  pub sort: Option<Sort>,
}

fn check_color(color: &str) -> OpResult<String> {
  let color = color.trim().to_ascii_lowercase();
  if !is_color(&color) {
    return Err(OpError::invalid("색은 #rrggbb 꼴로 적어 주세요"));
  }
  Ok(color)
}

/// 카테고리를 추가한다. 약칭을 주지 않으면 이름의 앞 두 글자, 색을 주지 않으면
/// 기본 색 목록(`palette`)에서 차례로 준다.
pub fn add_category(
  library: &mut Library,
  name: &str,
  short: Option<&str>,
  color: Option<&str>,
  index: Option<usize>,
  palette: &[String],
) -> OpResult<Category> {
  let name = text(name, 1, CATEGORY_NAME_MAX, "카테고리 이름을")?;
  let short = match short {
    Some(short) => text(short, 1, CATEGORY_SHORT_MAX, "약칭을")?,
    None => default_short(&name),
  };
  let color = match color {
    Some(color) => check_color(color)?,
    None => {
      let colors: Vec<&String> = palette.iter().filter(|c| is_color(c)).collect();
      let n = library.links.categories.len();
      colors.get(n % colors.len().max(1)).map_or_else(|| FIRST_COLOR.to_string(), |c| c.to_ascii_lowercase())
    }
  };

  let category = Category {
    id: new_id("cat", &mut library.ids()),
    name,
    short,
    color,
    collapsed: true,
    sort: Sort::Manual,
    cards: Vec::new(),
    extra: Map::new(),
  };
  insert_at(&mut library.links.categories, index, category.clone());
  Ok(category)
}

pub fn update_category(library: &mut Library, id: &str, patch: CategoryPatch) -> OpResult<()> {
  let c = category_index(library, id)?;
  let name = patch.name.map(|n| text(&n, 1, CATEGORY_NAME_MAX, "카테고리 이름을")).transpose()?;
  let short = patch.short.map(|s| text(&s, 1, CATEGORY_SHORT_MAX, "약칭을")).transpose()?;
  let color = patch.color.map(|c| check_color(&c)).transpose()?;

  let category = &mut library.links.categories[c];
  if let Some(name) = name {
    category.name = name;
  }
  if let Some(short) = short {
    category.short = short;
  }
  if let Some(color) = color {
    category.color = color;
  }
  if let Some(collapsed) = patch.collapsed {
    category.collapsed = collapsed;
  }
  if let Some(sort) = patch.sort {
    category.sort = sort;
  }
  Ok(())
}

/// 카테고리를 지운다. 안의 카드는 `move_cards_to` 카테고리의 끝으로 옮기고, 없으면 함께 지운다.
pub fn remove_category(library: &mut Library, id: &str, move_cards_to: Option<&str>) -> OpResult<()> {
  let c = category_index(library, id)?;
  if library.links.categories.len() == 1 {
    return Err(OpError::new(ErrorCode::LastOne, "마지막 카테고리는 지울 수 없어요"));
  }
  if move_cards_to == Some(id) {
    return Err(OpError::invalid("지우는 카테고리로는 옮길 수 없어요"));
  }
  if let Some(to) = move_cards_to {
    category_index(library, to)?;
  }
  let removed = library.links.categories.remove(c);
  if let Some(to) = move_cards_to {
    let to = category_index(library, to)?;
    library.links.categories[to].cards.extend(removed.cards);
  }
  Ok(())
}

pub fn move_category(library: &mut Library, id: &str, index: usize) -> OpResult<()> {
  let c = category_index(library, id)?;
  let category = library.links.categories.remove(c);
  insert_at(&mut library.links.categories, Some(index), category);
  Ok(())
}

#[cfg(test)]
mod tests {
  use serde_json::Value;

  use super::super::model::testing::{sample, schema_errors};
  use super::*;

  const NOW: &str = "2026-11-30T01:00:00Z";

  fn draft(name: &str, target: &str, args: &str) -> AppDraft {
    AppDraft { name: name.into(), target: target.into(), args: args.into(), working_dir: String::new(), icon: None }
  }

  fn first_compartment(library: &Library) -> String {
    library.apps.compartments[0].id.clone()
  }

  fn first_category(library: &Library) -> String {
    library.links.categories[0].id.clone()
  }

  fn app_names(library: &Library, c: usize) -> Vec<&str> {
    library.apps.compartments[c].items.iter().map(|i| i.name.as_str()).collect()
  }

  fn card_titles(library: &Library, c: usize) -> Vec<&str> {
    library.links.categories[c].cards.iter().map(|k| k.title.as_str()).collect()
  }

  /// 연산 뒤에도 규칙과 스키마에 맞는지 본다.
  fn check(library: &Library) {
    assert_eq!(validate(library), Ok(()));
    assert_eq!(schema_errors(&serde_json::to_value(library).unwrap()), Vec::<String>::new());
  }

  // ── 앱 중복 판정 ──

  #[test]
  fn 대상과_인자가_같으면_같은_앱이다_경로는_대소문자를_무시한다() {
    let mut library = sample();
    let cmp = first_compartment(&library);
    let existing = library.apps.compartments[3].items[0].id.clone(); // C:\Windows\System32\calc.exe

    let error = add_app(&mut library, draft("계산기 또", r"c:\windows\SYSTEM32\CALC.EXE", ""), &cmp, None, NOW).unwrap_err();
    assert_eq!(error.code, ErrorCode::Duplicate);
    assert_eq!(error.existing_id.as_deref(), Some(existing.as_str()));
    assert_eq!(library.app_count(), 12);
  }

  #[test]
  fn 인자가_다르면_다른_앱이다_인자는_대소문자를_구분한다() {
    let mut library = sample();
    let cmp = first_compartment(&library);
    let calc = r"C:\Windows\System32\calc.exe";

    add_app(&mut library, draft("계산기 공학용", calc, "/Scientific"), &cmp, None, NOW).unwrap();
    add_app(&mut library, draft("계산기 소문자", calc, "/scientific"), &cmp, None, NOW).unwrap();
    assert_eq!(library.app_count(), 14);

    let error = add_app(&mut library, draft("또", calc, "/Scientific"), &cmp, None, NOW).unwrap_err();
    assert_eq!(error.code, ErrorCode::Duplicate);
    check(&library);
  }

  #[test]
  fn 앱을_추가하면_기본값이_채워지고_자리에_들어간다() {
    let mut library = sample();
    let cmp = first_compartment(&library);
    let item = add_app(&mut library, draft("  그림판  ", r"C:\Windows\System32\mspaint.exe", ""), &cmp, Some(1), NOW).unwrap();

    assert_eq!(item.name, "그림판");
    assert_eq!(item.added_at, NOW);
    assert_eq!(item.launch_count, 0);
    assert_eq!(item.last_launched_at, None);
    assert!(!item.custom_icon);
    assert_eq!(app_names(&library, 0), ["한글", "그림판", "엑셀", "문서합치기"]);
    check(&library);
  }

  #[test]
  fn 전체_경로가_아닌_대상은_받지_않는다() {
    let mut library = sample();
    let cmp = first_compartment(&library);
    for target in ["notepad.exe", r"..\tools\a.exe", "", r"C:relative.exe", "https://example.com/a.exe"] {
      let error = add_app(&mut library, draft("앱", target, ""), &cmp, None, NOW).unwrap_err();
      assert_eq!(error.code, ErrorCode::Invalid, "{target}");
    }
    assert!(is_absolute_path(r"D:\Tools\a.exe"));
    assert!(is_absolute_path(r"\\server\share\a.exe"));
    assert!(is_absolute_path("C:/Tools/a.exe"));
  }

  #[test]
  fn 긴_앱_이름은_40자로_자른다() {
    let mut library = sample();
    let cmp = first_compartment(&library);
    let item = add_app(&mut library, draft(&"가".repeat(60), r"C:\a\long.exe", ""), &cmp, None, NOW).unwrap();
    assert_eq!(chars(&item.name), 40);
    check(&library);
  }

  #[test]
  fn 앱_이름을_바꾸고_인자를_바꿔_중복이_되면_거절한다() {
    let mut library = sample();
    let calc = library.apps.compartments[3].items[0].id.clone();
    let cmp = first_compartment(&library);
    add_app(&mut library, draft("계산기 공학용", r"C:\Windows\System32\calc.exe", "/s"), &cmp, None, NOW).unwrap();

    update_app(&mut library, &calc, AppPatch { name: Some(" 셈틀 ".into()), ..Default::default() }).unwrap();
    assert_eq!(library.apps.compartments[3].items[0].name, "셈틀");

    let error = update_app(&mut library, &calc, AppPatch { args: Some("/s".into()), ..Default::default() }).unwrap_err();
    assert_eq!(error.code, ErrorCode::Duplicate);

    let error = update_app(&mut library, &calc, AppPatch { name: Some("  ".into()), ..Default::default() }).unwrap_err();
    assert_eq!(error.code, ErrorCode::Invalid);

    let error = update_app(&mut library, "app_nosuch", AppPatch::default()).unwrap_err();
    assert_eq!(error.code, ErrorCode::NotFound);
    check(&library);
  }

  #[test]
  fn 앱을_다시_연결하면_대상만_바뀌고_기록은_남는다() {
    let mut library = sample();
    let hwp = library.apps.compartments[0].items[0].clone();
    relink_app(&mut library, &hwp.id, r"D:\Hnc\Hwp.exe", "", "").unwrap();
    let after = &library.apps.compartments[0].items[0];
    assert_eq!(after.target, r"D:\Hnc\Hwp.exe");
    assert_eq!(after.launch_count, hwp.launch_count);
    assert_eq!(after.name, hwp.name);

    // 다른 항목과 같은 대상으로는 연결할 수 없다. 자기 자신과 같은 것은 된다.
    let error = relink_app(&mut library, &hwp.id, r"c:\windows\system32\NOTEPAD.exe", "", "").unwrap_err();
    assert_eq!(error.code, ErrorCode::Duplicate);
    relink_app(&mut library, &hwp.id, r"d:\hnc\hwp.exe", "", "").unwrap();
    check(&library);
  }

  #[test]
  fn 아이콘을_바꾸면_전에_쓰던_파일_이름을_돌려준다() {
    let mut library = sample();
    let id = library.apps.compartments[0].items[0].id.clone();

    assert_eq!(set_app_icon(&mut library, &id, Some("custom_abc123.png".into()), true), Ok(None));
    let item = &library.apps.compartments[0].items[0];
    assert_eq!((item.icon.as_deref(), item.custom_icon), (Some("custom_abc123.png"), true));

    assert_eq!(set_app_icon(&mut library, &id, Some("app_def456.png".into()), false), Ok(Some("custom_abc123.png".into())));
    let item = &library.apps.compartments[0].items[0];
    assert_eq!((item.icon.as_deref(), item.custom_icon), (Some("app_def456.png"), false));

    // 아이콘이 없으면 지정한 그림이라는 표시도 남기지 않는다.
    assert_eq!(set_app_icon(&mut library, &id, None, true), Ok(Some("app_def456.png".into())));
    let item = &library.apps.compartments[0].items[0];
    assert_eq!((item.icon.as_deref(), item.custom_icon), (None, false));
    check(&library);

    assert_eq!(set_app_icon(&mut library, "app_nowhere", None, false).unwrap_err().code, ErrorCode::NotFound);
  }

  #[test]
  fn 실행하면_횟수가_오르고_시각이_남는다() {
    let mut library = sample();
    let id = library.apps.compartments[3].items[0].id.clone();
    let before = library.apps.compartments[3].items[0].launch_count;

    record_launch(&mut library, &id, NOW).unwrap();
    record_launch(&mut library, &id, "2026-11-30T02:00:00Z").unwrap();
    let item = &library.apps.compartments[3].items[0];
    assert_eq!(item.launch_count, before + 2);
    assert_eq!(item.last_launched_at.as_deref(), Some("2026-11-30T02:00:00Z"));
    check(&library);

    assert_eq!(record_launch(&mut library, "app_nowhere", NOW).unwrap_err().code, ErrorCode::NotFound);
  }

  #[test]
  fn 앱을_같은_칸_안에서와_다른_칸으로_옮긴다() {
    let mut library = sample();
    let hwp = library.apps.compartments[0].items[0].id.clone();
    let first = first_compartment(&library);
    let second = library.apps.compartments[1].id.clone();

    move_app(&mut library, &hwp, &first, 2).unwrap();
    assert_eq!(app_names(&library, 0), ["엑셀", "문서합치기", "한글"]);

    move_app(&mut library, &hwp, &second, 1).unwrap();
    assert_eq!(app_names(&library, 0), ["엑셀", "문서합치기"]);
    assert_eq!(app_names(&library, 1), ["연수일정", "한글", "결과분석", "강사풀"]);

    // 범위를 넘는 자리는 끝으로 간다.
    move_app(&mut library, &hwp, &first, 99).unwrap();
    assert_eq!(app_names(&library, 0), ["엑셀", "문서합치기", "한글"]);
    assert_eq!(library.app_count(), 12);
    check(&library);
  }

  #[test]
  fn 앱을_지운다() {
    let mut library = sample();
    let hwp = library.apps.compartments[0].items[0].id.clone();
    let removed = remove_app(&mut library, &hwp).unwrap();
    assert_eq!(removed.name, "한글");
    assert_eq!(library.app_count(), 11);
    assert_eq!(remove_app(&mut library, &hwp).unwrap_err().code, ErrorCode::NotFound);
    check(&library);
  }

  // ── 칸 ──

  #[test]
  fn 칸을_추가하고_이름을_바꾸고_옮긴다() {
    let mut library = sample();
    let added = add_compartment(&mut library, " 새 칸 ", Some(0)).unwrap();
    assert_eq!(added.name, "새 칸");
    assert_eq!(library.apps.compartments[0].id, added.id);

    update_compartment(&mut library, &added.id, CompartmentPatch { name: Some("도구".into()) }).unwrap();
    move_compartment(&mut library, &added.id, 99).unwrap();
    assert_eq!(library.apps.compartments.last().unwrap().name, "도구");

    assert_eq!(add_compartment(&mut library, "", None).unwrap_err().code, ErrorCode::Invalid);
    assert_eq!(add_compartment(&mut library, &"가".repeat(21), None).unwrap_err().code, ErrorCode::Invalid);
    check(&library);
  }

  #[test]
  fn 칸을_지우면_앱을_옮기거나_함께_지운다() {
    let mut library = sample();
    let first = first_compartment(&library);
    let second = library.apps.compartments[1].id.clone();
    let third = library.apps.compartments[2].id.clone();

    remove_compartment(&mut library, &first, Some(&second)).unwrap();
    assert_eq!(library.apps.compartments.len(), 3);
    assert_eq!(app_names(&library, 0), ["연수일정", "결과분석", "강사풀", "한글", "엑셀", "문서합치기"]);
    assert_eq!(library.app_count(), 12);

    remove_compartment(&mut library, &third, None).unwrap();
    assert_eq!(library.app_count(), 9);

    assert_eq!(remove_compartment(&mut library, &second, Some(&second)).unwrap_err().code, ErrorCode::Invalid);
    assert_eq!(remove_compartment(&mut library, &second, Some("cmp_nosuch")).unwrap_err().code, ErrorCode::NotFound);
    check(&library);
  }

  #[test]
  fn 마지막_칸과_마지막_카테고리는_지울_수_없다() {
    let mut library = Library::empty(NOW);
    let cmp = first_compartment(&library);
    let cat = first_category(&library);
    assert_eq!(remove_compartment(&mut library, &cmp, None).unwrap_err().code, ErrorCode::LastOne);
    assert_eq!(remove_category(&mut library, &cat, None).unwrap_err().code, ErrorCode::LastOne);
    check(&library);
  }

  // ── 링크 중복 판정 ──

  #[test]
  fn 정규화한_주소가_같으면_같은_카드다() {
    let mut library = sample();
    let cat = library.links.categories[1].id.clone();
    let portal = library.links.categories[0].cards[0].id.clone(); // https://portal.example.go.kr/

    for same in [
      "https://portal.example.go.kr",
      "https://PORTAL.example.go.kr/",
      "HTTPS://portal.example.go.kr/#main",
      "  https://portal.example.go.kr/  ",
    ] {
      let error = add_link(&mut library, same, Some("또"), &cat, None, NOW).unwrap_err();
      assert_eq!(error.code, ErrorCode::Duplicate, "{same}");
      assert_eq!(error.existing_id.as_deref(), Some(portal.as_str()));
    }
    assert_eq!(library.link_count(), 30);

    // 경로나 쿼리가 다르면 다른 카드다.
    add_link(&mut library, "https://portal.example.go.kr/notice", None, &cat, None, NOW).unwrap();
    add_link(&mut library, "https://portal.example.go.kr/?tab=2", None, &cat, None, NOW).unwrap();
    assert_eq!(library.link_count(), 32);
    check(&library);
  }

  #[test]
  fn 카드를_추가하면_주소는_입력한_그대로_저장하고_기본값을_채운다() {
    let mut library = sample();
    let cat = first_category(&library);

    let card = add_link(&mut library, " https://Docs.Example.com/Guide/#intro ", Some("  안내서  "), &cat, Some(0), NOW).unwrap();
    assert_eq!(card.url, "https://Docs.Example.com/Guide/#intro");
    assert_eq!(card.title, "안내서");
    assert_eq!(card.badge, "안");
    assert_eq!(card.browser, Browser::Default);
    assert_eq!(card.added_at, NOW);
    assert_eq!(card_titles(&library, 0)[0], "안내서");

    // 이름을 모르면 호스트 이름을 쓴다.
    let unnamed = add_link(&mut library, "https://News.Example.kr/today", None, &cat, None, NOW).unwrap();
    assert_eq!(unnamed.title, "news.example.kr");
    assert_eq!(unnamed.badge, "n");
    let blank = add_link(&mut library, "https://blank.example.kr/", Some("   "), &cat, None, NOW).unwrap();
    assert_eq!(blank.title, "blank.example.kr");

    // 긴 제목은 60자로 자른다.
    let long = add_link(&mut library, "https://long.example.kr/", Some(&"가".repeat(80)), &cat, None, NOW).unwrap();
    assert_eq!(chars(&long.title), 60);
    check(&library);
  }

  #[test]
  fn http와_https가_아닌_주소는_받지_않는다() {
    let mut library = sample();
    let cat = first_category(&library);
    for bad in ["javascript:alert(1)", "file:///C:/a.html", "chrome://settings", "example.com", "ftp://example.com", ""] {
      let error = add_link(&mut library, bad, None, &cat, None, NOW).unwrap_err();
      assert_eq!(error.code, ErrorCode::Invalid, "{bad}");
    }
    assert_eq!(add_link(&mut library, "https://ok.example.com", None, "cat_nosuch", None, NOW).unwrap_err().code, ErrorCode::NotFound);
    assert_eq!(library.link_count(), 30);
  }

  #[test]
  fn 카드를_고친다_주소를_다른_카드와_같게_바꿀_수는_없다() {
    let mut library = sample();
    let portal = library.links.categories[0].cards[0].id.clone();
    let edufine_url = library.links.categories[0].cards[1].url.clone();

    update_link(
      &mut library,
      &portal,
      LinkPatch {
        title: Some("포털".into()),
        memo: Some("  메모  ".into()),
        badge: Some("포".into()),
        browser: Some(Browser::Whale),
        pinned: Some(false),
        url: Some("https://portal.example.go.kr/main".into()),
      },
    )
    .unwrap();
    let card = &library.links.categories[0].cards[0];
    assert_eq!((card.title.as_str(), card.memo.as_str(), card.badge.as_str()), ("포털", "메모", "포"));
    assert_eq!(card.browser, Browser::Whale);
    assert_eq!(card.url, "https://portal.example.go.kr/main");
    assert_eq!(card.open_count, 120);

    let patch = |url: &str| LinkPatch { url: Some(url.into()), ..Default::default() };
    // 호스트의 대소문자만 다른 주소는 같은 주소다.
    let shouted = edufine_url.to_uppercase().replace("HTTPS", "https");
    assert_eq!(update_link(&mut library, &portal, patch(&shouted)).unwrap_err().code, ErrorCode::Duplicate);
    assert_eq!(update_link(&mut library, &portal, patch("mailto:a@example.com")).unwrap_err().code, ErrorCode::Invalid);
    // 자기 주소와 같은 주소로 바꾸는 것은 된다.
    update_link(&mut library, &portal, patch("https://portal.example.go.kr/main/")).unwrap();

    let long_memo = LinkPatch { memo: Some("가".repeat(201)), ..Default::default() };
    assert_eq!(update_link(&mut library, &portal, long_memo).unwrap_err().code, ErrorCode::Invalid);
    let empty_memo = LinkPatch { memo: Some(String::new()), ..Default::default() };
    update_link(&mut library, &portal, empty_memo).unwrap();
    check(&library);
  }

  #[test]
  fn 열면_횟수가_오르고_시각이_남는다() {
    let mut library = sample();
    let id = library.links.categories[0].cards[1].id.clone();
    assert_eq!(library.links.categories[0].cards[1].last_opened_at, None);
    let before = library.links.categories[0].cards[1].open_count;

    record_open(&mut library, &id, NOW).unwrap();
    record_open(&mut library, &id, "2026-11-30T02:00:00Z").unwrap();
    let card = &library.links.categories[0].cards[1];
    assert_eq!(card.open_count, before + 2);
    assert_eq!(card.last_opened_at.as_deref(), Some("2026-11-30T02:00:00Z"));
    assert_eq!(record_open(&mut library, "lnk_없음00", NOW).unwrap_err().code, ErrorCode::NotFound);
    check(&library);
  }

  #[test]
  fn 사이트_아이콘을_바꾸면_전에_쓰던_파일_이름을_돌려준다() {
    let mut library = sample();
    let id = library.links.categories[0].cards[0].id.clone();
    assert_eq!(set_link_icon(&mut library, &id, Some("link_abc123.png".into())), Ok(None));
    assert_eq!(set_link_icon(&mut library, &id, Some("link_def456.png".into())), Ok(Some("link_abc123.png".into())));
    assert_eq!(library.links.categories[0].cards[0].icon.as_deref(), Some("link_def456.png"));
    check(&library);
    assert_eq!(set_link_icon(&mut library, &id, None), Ok(Some("link_def456.png".into())));
  }

  // ── 즐겨찾기 가져오기 ──

  fn bundle(name: &str, links: &[(&str, &str)]) -> Bundle {
    Bundle { name: name.into(), links: links.iter().map(|(url, title)| (url.to_string(), title.to_string())).collect() }
  }

  fn palette() -> Vec<String> {
    ["#3e7a6f", "#3d6b8c", "#44617a", "#6b5a8c", "#8c4a6b", "#a3563a", "#5a7a3a", "#6b5440"].map(String::from).to_vec()
  }

  #[test]
  fn 가져오면_묶음이_카테고리가_되고_이미_있는_주소는_건너뛴다() {
    let mut library = sample();
    let before = library.link_count();
    let bundles = [
      bundle("북마크바", &[
        ("https://claude.ai", "Claude"),                 // 이미 있다 (끝의 / 만 다르다)
        ("https://law.example.go.kr/", "국가법령정보센터"),
        ("HTTPS://LAW.example.go.kr", "법령 (같은 주소)"),  // 같은 가져오기 안에서 겹친다
        ("javascript:alert(1)", "북마클릿"),               // 웹 주소가 아니다. 세지 않고 버린다
        ("https://example.org/no-title", ""),
      ]),
      bundle("업무 / 결재", &[("https://approval.example.go.kr/", "전자결재")]),
    ];

    let result = import_bookmarks(&mut library, &bundles, &palette(), NOW).unwrap();
    assert_eq!(result.added.len(), 3);
    assert_eq!(result.skipped, 2);
    assert_eq!(result.categories, 2);
    assert_eq!(library.link_count(), before + 3);

    let names: Vec<&str> = library.links.categories.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["업무 시스템", "연수 운영", "AI · 커뮤니티", "북마크바", "업무 / 결재"]);
    assert_eq!(card_titles(&library, 3), ["국가법령정보센터", "example.org"]);
    // 새 카테고리의 색은 기본 색 목록에서 차례로 (네 번째, 다섯 번째). 약칭은 이름의 앞 두 글자
    assert_eq!(library.links.categories[3].color, "#6b5a8c");
    assert_eq!(library.links.categories[4].color, "#8c4a6b");
    assert_eq!(library.links.categories[3].short, "북마");
    // 돌려준 id와 주소는 만든 카드의 것이다
    let (id, address) = &result.added[0];
    assert_eq!(library.links.categories[3].cards[0].id, *id);
    assert_eq!(address, "https://law.example.go.kr/");
    check(&library);

    // 한 번 더 가져오면 모두 건너뛰고 카테고리도 더 생기지 않는다.
    let again = import_bookmarks(&mut library, &bundles, &palette(), NOW).unwrap();
    assert_eq!((again.added.len(), again.skipped, again.categories), (0, 5, 0));
    assert_eq!(library.links.categories.len(), 5);
  }

  #[test]
  fn 가져올_때_같은_이름의_카테고리가_있으면_거기에_넣고_넣을_것이_없으면_만들지_않는다() {
    let mut library = sample();
    let bundles = [
      bundle("연수 운영", &[("https://example.org/new", "새 링크")]),
      bundle("모두 있는 것", &[("https://claude.ai/", "Claude")]),
      bundle("웹 주소 없음", &[("chrome://settings", "설정")]),
      // 긴 이름은 20자로 자르고, 빈 이름은 "즐겨찾기"로 한다.
      bundle("아주 긴 폴더 이름 / 그 아래의 더 긴 하위 폴더 이름", &[("https://example.org/long", "긴 이름")]),
      bundle("  ", &[("https://example.org/nameless", "이름 없음")]),
    ];

    let result = import_bookmarks(&mut library, &bundles, &palette(), NOW).unwrap();
    assert_eq!((result.added.len(), result.skipped, result.categories), (3, 1, 2));
    assert_eq!(card_titles(&library, 1).last(), Some(&"새 링크"));
    let names: Vec<&str> = library.links.categories.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names.len(), 5);
    assert_eq!(chars(names[3]), 20);
    assert!(names[3].starts_with("아주 긴 폴더 이름 / 그 아래의"));
    assert_eq!(names[4], "즐겨찾기");
    check(&library);
  }

  #[test]
  fn 카드를_옮기고_지운다() {
    let mut library = sample();
    let portal = library.links.categories[0].cards[0].id.clone();
    let second = library.links.categories[1].id.clone();

    move_link(&mut library, &portal, &second, 1).unwrap();
    assert_eq!(card_titles(&library, 0), ["K-에듀파인", "나이스"]);
    assert_eq!(card_titles(&library, 1), ["연수원 누리집", "업무포털", "구글 설문", "강사 섭외 시트"]);

    remove_link(&mut library, &portal).unwrap();
    assert_eq!(library.link_count(), 29);
    assert_eq!(move_link(&mut library, &portal, &second, 0).unwrap_err().code, ErrorCode::NotFound);
    check(&library);
  }

  // ── 카테고리 ──

  #[test]
  fn 카테고리를_추가하면_약칭과_색의_기본값을_준다() {
    let mut library = sample();
    let palette: Vec<String> = ["#3E7A6F", "#3d6b8c", "#44617a", "#6b5a8c"].map(String::from).to_vec();

    // 이미 세 개가 있으니 네 번째 색을 받는다.
    let added = add_category(&mut library, "참고 자료", None, None, None, &palette).unwrap();
    assert_eq!(added.short, "참고");
    assert_eq!(added.color, "#6b5a8c");
    assert!(added.collapsed);
    assert_eq!(added.sort, Sort::Manual);

    // 목록 끝을 넘으면 처음으로 돌아간다.
    let next = add_category(&mut library, "뉴스", None, None, None, &palette).unwrap();
    assert_eq!(next.color, "#3e7a6f");

    let custom = add_category(&mut library, "개인", Some("나"), Some("#AABBCC"), Some(0), &palette).unwrap();
    assert_eq!((custom.short.as_str(), custom.color.as_str()), ("나", "#aabbcc"));
    assert_eq!(library.links.categories[0].id, custom.id);

    // 색 목록이 비어 있어도 색을 준다.
    let fallback = add_category(&mut library, "빈 목록", None, None, None, &[]).unwrap();
    assert_eq!(fallback.color, FIRST_COLOR);

    assert_eq!(add_category(&mut library, "색", None, Some("red"), None, &palette).unwrap_err().code, ErrorCode::Invalid);
    assert_eq!(add_category(&mut library, "약칭", Some("다섯글자예"), None, None, &palette).unwrap_err().code, ErrorCode::Invalid);
    check(&library);
  }

  #[test]
  fn 카테고리를_고치고_옮기고_지운다() {
    let mut library = sample();
    let first = first_category(&library);
    let second = library.links.categories[1].id.clone();

    update_category(
      &mut library,
      &first,
      CategoryPatch {
        name: Some("업무".into()),
        short: Some("일".into()),
        color: Some("#112233".into()),
        collapsed: Some(false),
        sort: Some(Sort::Name),
      },
    )
    .unwrap();
    let category = &library.links.categories[0];
    assert_eq!((category.name.as_str(), category.short.as_str(), category.color.as_str()), ("업무", "일", "#112233"));
    assert!(!category.collapsed);
    assert_eq!(category.sort, Sort::Name);

    move_category(&mut library, &first, 2).unwrap();
    assert_eq!(library.links.categories[2].id, first);

    remove_category(&mut library, &first, Some(&second)).unwrap();
    assert_eq!(library.links.categories.len(), 2);
    assert_eq!(card_titles(&library, 0), ["연수원 누리집", "구글 설문", "강사 섭외 시트", "업무포털", "K-에듀파인", "나이스"]);
    assert_eq!(library.link_count(), 30);
    check(&library);
  }

  #[test]
  fn 명령의_patch는_모르는_필드를_거절한다() {
    let ok: Result<LinkPatch, _> = serde_json::from_value(serde_json::json!({ "title": "가", "browser": "edge" }));
    assert!(ok.is_ok());
    let unknown: Result<LinkPatch, _> = serde_json::from_value(serde_json::json!({ "openCount": 5 }));
    assert!(unknown.is_err());
    let wrong: Result<CategoryPatch, _> = serde_json::from_value(serde_json::json!({ "sort": "random" }));
    assert!(wrong.is_err());
  }

  #[test]
  fn 실패는_코드와_화면에_보일_말로_전해진다() {
    let error = OpError::duplicate("이미 있는 주소예요", "lnk_abc123");
    let json: Value = serde_json::to_value(&error).unwrap();
    assert_eq!(json, serde_json::json!({ "code": "duplicate", "message": "이미 있는 주소예요", "existingId": "lnk_abc123" }));
    let json: Value = serde_json::to_value(OpError::new(ErrorCode::LastOne, "마지막 칸은 지울 수 없어요")).unwrap();
    assert_eq!(json, serde_json::json!({ "code": "last_one", "message": "마지막 칸은 지울 수 없어요" }));
  }
}
