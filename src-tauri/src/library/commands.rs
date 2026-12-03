//! 데이터 명령 (docs/03-architecture.md 4절 "데이터").
//!
//! 명령은 인자를 받아 `ops.rs`의 연산을 저장소에 적용하기만 한다. 바뀐 데이터는
//! 저장소가 `library://changed`로 모든 창에 알린다. 실패하면 `{ code, message }`를 돌려준다.
//!
//! 파일을 해석하고 실행하는 앱 명령(`app_add_paths`, `launch_app` 등)은 `apps/commands.rs`에 있다.
//! 브라우저를 열고 즐겨찾기를 읽는 링크 명령(`open_link`, `bookmarks_*`)은 `links/commands.rs`에 있다.
//! 아직 없는 명령: `data_dir_open`(6단계).

use tauri::{AppHandle, State};

use super::backup::BackupInfo;
use super::model::{Category, Compartment, Library, LinkCard};
use super::ops::{self, AppPatch, CategoryPatch, CompartmentPatch, LinkPatch, OpResult};
use super::{LibraryStore, Status};
use crate::apps::commands::tidy_icons_later;
use crate::apps::icons::IconDir;
use crate::settings::SettingsStore;

type Store<'a> = State<'a, LibraryStore>;

#[tauri::command]
pub fn library_get(store: Store<'_>) -> Library {
  store.get()
}

/// 데이터를 쓸 수 있는 상태인가. 깨진 파일이면 권할 백업이 함께 온다.
#[tauri::command]
pub fn library_status(store: Store<'_>) -> Status {
  store.status()
}

/// 데이터 파일이 깨져 있을 때 빈 서랍으로 시작한다.
#[tauri::command(async)]
pub fn library_start_empty(store: Store<'_>) -> OpResult<()> {
  store.start_empty()
}

// ── 앱 ──

#[tauri::command]
pub fn app_update(store: Store<'_>, id: String, patch: AppPatch) -> OpResult<()> {
  store.mutate(false, |library, _| ops::update_app(library, &id, patch))
}

/// 앱을 지운다. 아이콘 파일도 함께 지운다 (docs/04-data-model.md 7절).
#[tauri::command]
pub fn app_remove(store: Store<'_>, icons: State<'_, IconDir>, id: String) -> OpResult<()> {
  let removed = store.mutate(false, |library, _| ops::remove_app(library, &id))?;
  if let Some(icon) = removed.icon {
    icons.remove(&icon);
  }
  Ok(())
}

#[tauri::command]
pub fn app_move(store: Store<'_>, id: String, compartment_id: String, index: usize) -> OpResult<()> {
  store.mutate(false, |library, _| ops::move_app(library, &id, &compartment_id, index))
}

// ── 칸 ──

#[tauri::command]
pub fn compartment_add(store: Store<'_>, name: String, index: Option<usize>) -> OpResult<Compartment> {
  store.mutate(false, |library, _| ops::add_compartment(library, &name, index))
}

#[tauri::command]
pub fn compartment_update(store: Store<'_>, id: String, patch: CompartmentPatch) -> OpResult<()> {
  store.mutate(false, |library, _| ops::update_compartment(library, &id, patch))
}

/// 칸을 지운다. 큰 변경이라 지우기 직전 상태를 백업한다.
#[tauri::command(async)]
pub fn compartment_remove(app: AppHandle, store: Store<'_>, id: String, move_items_to: Option<String>) -> OpResult<()> {
  store.mutate(true, |library, _| ops::remove_compartment(library, &id, move_items_to.as_deref()))?;
  if move_items_to.is_none() {
    // 안의 앱도 함께 지웠다. 주인을 잃은 아이콘 파일을 정리한다.
    tidy_icons_later(&app);
  }
  Ok(())
}

#[tauri::command]
pub fn compartment_move(store: Store<'_>, id: String, index: usize) -> OpResult<()> {
  store.mutate(false, |library, _| ops::move_compartment(library, &id, index))
}

// ── 링크 ──

#[tauri::command]
pub fn link_add(app: AppHandle, store: Store<'_>, url: String, title: Option<String>, category_id: String, index: Option<usize>) -> OpResult<LinkCard> {
  let card = store.mutate(false, |library, now| ops::add_link(library, &url, title.as_deref(), &category_id, index, &now.utc))?;
  // 브라우저가 저장해 둔 사이트 아이콘을 찾아 붙인다 (따로 도는 스레드에서. 조금 뒤에 붙는다).
  // 브라우저에 없으면, 설정에서 켜 두었을 때만 인터넷에서 받는다.
  crate::links::commands::attach_icon_later(&app, card.id.clone());
  Ok(card)
}

#[tauri::command]
pub fn link_update(store: Store<'_>, id: String, patch: LinkPatch) -> OpResult<()> {
  store.mutate(false, |library, _| ops::update_link(library, &id, patch))
}

/// 카드를 지운다. 사이트 아이콘 파일도 함께 지운다 (docs/04-data-model.md 7절).
#[tauri::command]
pub fn link_remove(store: Store<'_>, icons: State<'_, IconDir>, id: String) -> OpResult<()> {
  let removed = store.mutate(false, |library, _| ops::remove_link(library, &id))?;
  if let Some(icon) = removed.icon {
    icons.remove(&icon);
  }
  Ok(())
}

#[tauri::command]
pub fn link_move(store: Store<'_>, id: String, category_id: String, index: usize) -> OpResult<()> {
  store.mutate(false, |library, _| ops::move_link(library, &id, &category_id, index))
}

// ── 카테고리 ──

#[tauri::command]
pub fn category_add(
  store: Store<'_>,
  settings: State<'_, SettingsStore>,
  name: String,
  short: Option<String>,
  color: Option<String>,
  index: Option<usize>,
) -> OpResult<Category> {
  let palette = settings.view().appearance.palette;
  store.mutate(false, |library, _| ops::add_category(library, &name, short.as_deref(), color.as_deref(), index, &palette))
}

#[tauri::command]
pub fn category_update(store: Store<'_>, id: String, patch: CategoryPatch) -> OpResult<()> {
  store.mutate(false, |library, _| ops::update_category(library, &id, patch))
}

/// 카테고리를 지운다. 큰 변경이라 지우기 직전 상태를 백업한다.
#[tauri::command(async)]
pub fn category_remove(app: AppHandle, store: Store<'_>, id: String, move_cards_to: Option<String>) -> OpResult<()> {
  store.mutate(true, |library, _| ops::remove_category(library, &id, move_cards_to.as_deref()))?;
  if move_cards_to.is_none() {
    // 안의 카드도 함께 지웠다. 주인을 잃은 사이트 아이콘 파일을 정리한다.
    tidy_icons_later(&app);
  }
  Ok(())
}

#[tauri::command]
pub fn category_move(store: Store<'_>, id: String, index: usize) -> OpResult<()> {
  store.mutate(false, |library, _| ops::move_category(library, &id, index))
}

// ── 백업 ──
// 파일을 읽고 쓰는 명령은 메인 스레드를 붙잡지 않게 따로 돌린다.

#[tauri::command(async)]
pub fn backup_now(store: Store<'_>) -> OpResult<BackupInfo> {
  store.backup_now()
}

#[tauri::command(async)]
pub fn backup_list(store: Store<'_>) -> Vec<BackupInfo> {
  store.backup_list()
}

#[tauri::command(async)]
pub fn backup_restore(app: AppHandle, store: Store<'_>, name: String) -> OpResult<()> {
  store.restore(&name)?;
  // 되돌린 데이터와 아이콘 폴더를 맞춘다: 남는 파일은 지우고, 없어진 아이콘은 다시 뽑는다.
  tidy_icons_later(&app);
  Ok(())
}
