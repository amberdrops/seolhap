//! 링크 서랍 명령 (docs/03-architecture.md 4절의 4단계 명령).
//!
//! 브라우저를 띄우고 브라우저의 파일을 읽는 일이라 모두 메인 스레드 밖에서 돈다 (`#[tauri::command(async)]`).
//! 여는 주소는 창이 보낸 것이 아니라 저장된 카드에서 읽는다 (`open_link`은 id만 받는다. 8절).
//! 카드를 더하고 고치는 순수한 데이터 명령(`link_*`, `category_*`)은 `library/commands.rs`에 있다.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use super::bookmarks::{self, BrowserProfile};
use super::browser::{self, OpenError};
use super::favicons::FaviconDb;
use crate::apps::icons::IconDir;
use crate::hover::{CloseReason, Input};
use crate::library::ops::{self, Bundle, ErrorCode, OpError, OpResult};
use crate::library::LibraryStore;
use crate::runner::{Msg, Runner};
use crate::settings::SettingsStore;

type Store<'a> = State<'a, LibraryStore>;

/// 사이트 아이콘을 찾아 줄 카드들 (방금 넣은 것). `attach_icon_later`가 모으고 그 스레드가 비운다.
static WAITING: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// 사이트 아이콘을 찾는 스레드가 돌고 있는가
static BUSY: AtomicBool = AtomicBool::new(false);

// ── 열기 ──

#[derive(Debug, Serialize)]
pub struct Opened {
  /// 카드에 지정한 브라우저를 찾지 못해 기본 브라우저로 열었다
  pub fallback: bool,
}

/// 카드의 주소를 연다: 기본 브라우저, 또는 카드에 지정한 브라우저(엣지·크롬·웨일).
/// 사용 기록을 올리고, "실행 후 닫기"가 켜져 있으면 서랍을 닫는다 (고정해 둔 서랍은 그대로 둔다).
#[tauri::command(async)]
pub fn open_link(store: Store<'_>, settings: State<'_, SettingsStore>, runner: State<'_, Runner>, id: String) -> OpResult<Opened> {
  let library = store.get();
  let card = library
    .links
    .categories
    .iter()
    .flat_map(|c| &c.cards)
    .find(|card| card.id == id)
    .ok_or_else(|| OpError::new(ErrorCode::NotFound, "카드를 찾지 못했어요"))?;

  match browser::open(&card.url, card.browser) {
    Ok(opened) => {
      // 더 새 버전의 데이터라 적지 못해도 열기는 된 것이다.
      if let Err(error) = store.mutate(false, |library, now| ops::record_open(library, &id, &now.utc)) {
        log::warn!("사용 기록을 남기지 못했어요: {}", error.message);
      }
      if settings.view().open.close_after_launch && !runner.drawer_state().pinned {
        runner.send(Msg::Hover { input: Input::Close { reason: CloseReason::Launch }, from: None });
      }
      Ok(Opened { fallback: opened.fallback })
    }
    Err(OpenError::NotWebUrl) => Err(OpError::new(ErrorCode::Invalid, "http나 https로 시작하는 주소만 열 수 있어요")),
    Err(OpenError::Failed(why)) => {
      log::warn!("링크를 열지 못했어요 ({}): {why}", card.url);
      Err(OpError::new(ErrorCode::Io, format!("‘{}’을 열지 못했어요", card.title)))
    }
  }
}

// ── 아이콘 ──

/// 카드의 아이콘을 사용자가 고른 그림으로 바꾼다 (docs/02-ux-spec.md 4절 "아이콘"의 1번).
/// `image_path`가 없으면 아이콘을 떼고 첫 글자 배지로 돌아간다. 전에 쓰던 아이콘 파일은 지운다.
#[tauri::command(async)]
pub fn link_set_icon(store: Store<'_>, icons: State<'_, IconDir>, id: String, image_path: Option<String>) -> OpResult<()> {
  store.check_writable()?;
  let icon = match image_path {
    Some(path) => {
      let png = crate::apps::icon::from_image(Path::new(&path)).ok_or_else(|| OpError::new(ErrorCode::Invalid, "이 파일은 아이콘으로 쓸 수 없어요"))?;
      let name = icons.save("link", &png).map_err(|error| {
        log::error!("아이콘을 저장하지 못했어요: {error}");
        OpError::new(ErrorCode::Io, "아이콘을 저장하지 못했어요")
      })?;
      Some(name)
    }
    None => None,
  };
  match store.mutate(false, |library, _| ops::set_link_icon(library, &id, icon.clone())) {
    Ok(old) => {
      if let Some(old) = old.filter(|old| Some(old) != icon.as_ref()) {
        icons.remove(&old);
      }
      Ok(())
    }
    Err(error) => {
      // 카드에 붙이지 못했으면 방금 만든 파일을 남기지 않는다.
      if let Some(icon) = &icon {
        icons.remove(icon);
      }
      Err(error)
    }
  }
}

// ── 즐겨찾기 가져오기 ──

/// 크롬·엣지·웨일에서 찾은 프로필과 즐겨찾기 묶음 목록. 브라우저의 파일은 읽기만 한다.
#[tauri::command(async)]
pub fn bookmarks_scan() -> Vec<BrowserProfile> {
  bookmarks::scan()
}

/// 창이 고른 것: 어느 브라우저의 어느 프로필에서 어느 묶음들을 가져올지.
#[derive(Debug, Deserialize)]
pub struct Selection {
  pub browser: String,
  pub profile: String,
  pub keys: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ImportResult {
  pub added: usize,
  /// 이미 있는 주소라 건너뛴 수
  pub skipped: usize,
  /// 새로 만든 카테고리의 수
  pub categories: usize,
}

/// 고른 묶음을 카테고리로 가져온다 (docs/04-data-model.md 8절). 큰 변경이라 가져오기 직전 상태를 백업한다.
/// 가져온 카드에는 브라우저가 저장해 둔 사이트 아이콘을 붙인다. 아이콘을 읽지 못해도 가져오기는 된다.
#[tauri::command(async)]
pub fn bookmarks_import(store: Store<'_>, settings: State<'_, SettingsStore>, icons: State<'_, IconDir>, selections: Vec<Selection>) -> OpResult<ImportResult> {
  store.check_writable()?;
  let roots = bookmarks::user_data_dirs();
  let mut bundles = Vec::new();
  let mut profiles: Vec<PathBuf> = Vec::new();
  for selection in &selections {
    // 프로필 이름은 창에서 온 글이다. 폴더 이름 하나인지는 `profile_dir`가 확인한다.
    let Some(dir) = bookmarks::profile_dir(&roots, &selection.browser, &selection.profile) else { continue };
    for collected in bookmarks::collect(&dir, &selection.keys) {
      bundles.push(Bundle { name: collected.name, links: collected.links.into_iter().map(|link| (link.url, link.title)).collect() });
    }
    if !profiles.contains(&dir) {
      profiles.push(dir);
    }
  }
  if bundles.is_empty() {
    return Err(OpError::new(ErrorCode::NotFound, "가져올 즐겨찾기를 찾지 못했어요"));
  }

  let palette = settings.view().appearance.palette;
  let imported = store.mutate(true, |library, now| ops::import_bookmarks(library, &bundles, &palette, &now.utc))?;
  attach_icons(&store, &icons, &profiles, &imported.added);
  Ok(ImportResult { added: imported.added.len(), skipped: imported.skipped, categories: imported.categories })
}

/// 아이콘이 없는 카드에 브라우저가 저장해 둔 사이트 아이콘을 찾아 붙이고, 붙인 수를 돌려준다
/// (docs/02-ux-spec.md 4절 "아이콘"의 2번). `ids`가 있으면 그 카드들만 본다.
/// 이 PC의 크롬·엣지·웨일 프로필을 모두 찾아본다. 브라우저의 파일은 읽기만 하고 인터넷은 쓰지 않는다.
pub fn attach_cached(store: &LibraryStore, icons: &IconDir, ids: Option<&[String]>) -> usize {
  let wanted: Vec<(String, String)> = store
    .get()
    .links
    .categories
    .iter()
    .flat_map(|category| &category.cards)
    .filter(|card| card.icon.is_none() && ids.is_none_or(|ids| ids.contains(&card.id)))
    .map(|card| (card.id.clone(), card.url.clone()))
    .collect();
  if wanted.is_empty() {
    return 0;
  }
  attach_icons(store, icons, &bookmarks::favicon_profile_dirs(), &wanted)
}

/// 방금 넣은 카드에 사이트 아이콘을 붙인다. 브라우저의 아이콘 파일을 복사해 읽느라 시간이 걸릴 수 있어
/// 따로 도는 스레드에서 한다. 브라우저에서 찾지 못한 것은, 설정에서 켜 두었을 때만 인터넷에서 받는다.
///
/// 스레드는 한 번에 하나만 돈다. 카드를 연달아 넣으면 기다리는 줄에 모았다가 한꺼번에 찾는다
/// (찾을 때마다 브라우저의 아이콘 파일을 복사하므로, 카드마다 따로 돌리면 그만큼 복사한다).
pub fn attach_icon_later(app: &AppHandle, id: String) {
  WAITING.lock().unwrap().push(id);
  if BUSY.swap(true, Ordering::SeqCst) {
    return;
  }
  let handle = app.clone();
  let spawned = std::thread::Builder::new().name("seolhap-site-icon".into()).spawn(move || {
    loop {
      loop {
        let ids = std::mem::take(&mut *WAITING.lock().unwrap());
        if ids.is_empty() {
          break;
        }
        if let (Some(store), Some(icons)) = (handle.try_state::<LibraryStore>(), handle.try_state::<IconDir>()) {
          attach_cached(&store, &icons, Some(&ids));
        }
      }
      BUSY.store(false, Ordering::SeqCst);
      // 줄이 빈 것을 보고 나서 끝내기 직전에 들어온 것이 있으면 마저 한다 (다른 스레드가 맡았으면 그만둔다).
      if WAITING.lock().unwrap().is_empty() || BUSY.swap(true, Ordering::SeqCst) {
        break;
      }
    }
    super::online::fetch_missing_later(&handle);
  });
  if let Err(error) = spawned {
    log::warn!("사이트 아이콘을 찾는 스레드를 띄우지 못했어요: {error}");
    BUSY.store(false, Ordering::SeqCst);
    WAITING.lock().unwrap().clear();
    super::online::fetch_missing_later(app);
  }
}

/// 아이콘이 없는 카드들의 사이트 아이콘을 브라우저에서 찾아 붙인다 (`ids`가 없으면 모든 카드).
/// 카드 메뉴의 "사이트 아이콘 찾기"와 서랍 메뉴의 "사이트 아이콘 모두 찾기"가 부른다. 붙인 수를 돌려준다.
#[tauri::command(async)]
pub fn link_find_icons(app: AppHandle, store: Store<'_>, icons: State<'_, IconDir>, ids: Option<Vec<String>>) -> OpResult<usize> {
  store.check_writable()?;
  let attached = attach_cached(&store, &icons, ids.as_deref());
  // 브라우저에 없던 것은 설정에서 켜 두었을 때만 인터넷에서 받는다 (나중에 붙는다. 여기서 세지 않는다).
  super::online::fetch_missing_later(&app);
  Ok(attached)
}

/// 카드에 브라우저가 저장해 둔 사이트 아이콘을 붙이고 붙인 수를 돌려준다. `added`는 (카드 id, 주소)다.
/// 아이콘이 없거나 16px짜리뿐인 카드는 그대로 두고 화면이 배지로 그린다.
fn attach_icons(store: &LibraryStore, icons: &IconDir, profiles: &[PathBuf], added: &[(String, String)]) -> usize {
  if added.is_empty() {
    return 0;
  }
  let caches: Vec<FaviconDb> = profiles.iter().filter_map(|dir| FaviconDb::open(dir)).collect();
  if caches.is_empty() {
    return 0;
  }

  // 파일을 먼저 쓰고 데이터에는 한 번에 넣는다 (창에 알림이 한 번만 간다).
  let mut found: Vec<(&str, String)> = Vec::new();
  for (id, address) in added {
    let Some(png) = caches.iter().find_map(|cache| cache.icon_for(address)) else { continue };
    match icons.save("link", &png) {
      Ok(file) => found.push((id, file)),
      Err(error) => log::warn!("사이트 아이콘을 저장하지 못했어요: {error}"),
    }
  }
  if found.is_empty() {
    return 0;
  }
  // 찾는 사이에 카드가 지워졌거나 다른 아이콘이 붙었으면 그 카드는 건드리지 않는다. 쓰지 않은 파일을 돌려받아 지운다.
  let attached = store.mutate(false, |library, _| {
    let mut spare = Vec::new();
    for (id, file) in &found {
      let empty = library.links.categories.iter().flat_map(|category| &category.cards).any(|card| card.id == **id && card.icon.is_none());
      if empty {
        ops::set_link_icon(library, id, Some(file.clone()))?;
      } else {
        spare.push(file.clone());
      }
    }
    Ok(spare)
  });
  match attached {
    Ok(spare) => {
      for file in &spare {
        icons.remove(file);
      }
      found.len() - spare.len()
    }
    Err(error) => {
      log::warn!("사이트 아이콘을 카드에 붙이지 못했어요: {}", error.message);
      for (_, file) in &found {
        icons.remove(file);
      }
      0
    }
  }
}
