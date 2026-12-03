//! 앱 서랍 명령 (docs/03-architecture.md 4절의 3단계 명령).
//!
//! 파일을 읽고 셸을 부르는 일이라 모두 메인 스레드 밖에서 돈다 (`#[tauri::command(async)]`).
//! 실행 대상은 창이 보낸 경로가 아니라 저장된 항목에서 읽는다 (`launch_app`은 id만 받는다. 8절).

use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use super::icons::{used_icons, IconDir};
use super::launch::{self, LaunchError};
use super::resolve::{self, IconSource, Rejection};
use super::icon;
use crate::hover::{CloseReason, Input};
use crate::library::model::{AppItem, Library};
use crate::library::ops::{self, AppDraft, ErrorCode, OpError, OpResult};
use crate::library::LibraryStore;
use crate::runner::{Msg, Runner};
use crate::settings::SettingsStore;

type Store<'a> = State<'a, LibraryStore>;
type Icons<'a> = State<'a, IconDir>;

// ── 넣기 ──

/// `app_add_paths`의 결과. 놓인 파일마다 셋 중 하나에 들어간다.
#[derive(Debug, Default, Serialize)]
pub struct AddResult {
  pub added: Vec<AppItem>,
  pub duplicates: Vec<Duplicate>,
  pub rejected: Vec<Rejected>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Duplicate {
  pub path: String,
  pub existing_id: String,
}

#[derive(Debug, Serialize)]
pub struct Rejected {
  pub path: String,
  /// 파일 이름에서 확장자를 뗀 것
  pub name: String,
  pub reason: &'static str,
  /// 그대로 화면에 보여도 되는 말
  pub message: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub url: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub title: Option<String>,
}

/// 받지 않은 까닭의 이름과 화면에 보일 말.
fn describe(rejection: &Rejection) -> (&'static str, &'static str) {
  match rejection {
    Rejection::Missing => ("missing", "파일을 찾을 수 없어요"),
    Rejection::NotExecutable => ("not_executable", "앱 서랍에는 실행파일만 넣을 수 있어요"),
    Rejection::Link { .. } => ("link", "웹 링크는 링크 서랍에 넣어요"),
    Rejection::StoreApp => ("store_app", "스토어 앱 바로가기는 넣을 수 없어요"),
    Rejection::Unreadable => ("unreadable", "바로가기를 읽지 못했어요"),
  }
}

fn file_stem(path: &str) -> String {
  Path::new(path).file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default()
}

fn rejected(path: String, rejection: Rejection) -> Rejected {
  let (reason, message) = describe(&rejection);
  let (url, title) = match rejection {
    Rejection::Link { url, title } => (Some(url), Some(title)),
    _ => (None, None),
  };
  Rejected { name: file_stem(&path), path, reason, message: message.into(), url, title }
}

/// 아이콘을 뽑아 `icons/`에 저장한다. 뽑지 못하면 None (화면은 기본 그림을 그린다).
fn save_icon(icons: &IconDir, source: &IconSource) -> Option<String> {
  let png = icon::extract(source)?;
  match icons.save("app", &png) {
    Ok(name) => Some(name),
    Err(error) => {
      log::warn!("아이콘을 저장하지 못했어요: {error}");
      None
    }
  }
}

fn find_app(library: &Library, id: &str) -> OpResult<AppItem> {
  library
    .apps
    .compartments
    .iter()
    .flat_map(|c| &c.items)
    .find(|item| item.id == id)
    .cloned()
    .ok_or_else(|| OpError::new(ErrorCode::NotFound, "앱을 찾지 못했어요"))
}

/// 놓인 파일들을 해석해 칸에 넣는다. 바로가기는 대상을 풀고, 아이콘을 뽑아 저장한다.
/// `index`를 주면 그 자리부터 놓은 순서대로 들어간다.
#[tauri::command(async)]
pub fn app_add_paths(store: Store<'_>, icons: Icons<'_>, paths: Vec<String>, compartment_id: String, index: Option<usize>) -> OpResult<AddResult> {
  store.check_writable()?;
  if !store.get().apps.compartments.iter().any(|c| c.id == compartment_id) {
    return Err(OpError::new(ErrorCode::NotFound, "칸을 찾지 못했어요"));
  }

  let mut result = AddResult::default();
  let mut at = index;
  for path in paths {
    let resolved = match resolve::resolve(Path::new(&path)) {
      Ok(resolved) => resolved,
      Err(rejection) => {
        result.rejected.push(rejected(path, rejection));
        continue;
      }
    };
    // 이미 있는 앱이면 아이콘을 뽑지 않는다.
    if let Some(existing) = ops::find_app(&store.get(), &resolved.target, &resolved.args, None) {
      result.duplicates.push(Duplicate { path, existing_id: existing.id.clone() });
      continue;
    }

    let icon = save_icon(&icons, &resolved.icon);
    let draft = AppDraft {
      name: resolved.name,
      target: resolved.target,
      args: resolved.args,
      working_dir: resolved.working_dir,
      icon: icon.clone(),
    };
    match store.mutate(false, |library, now| ops::add_app(library, draft, &compartment_id, at, &now.utc)) {
      Ok(item) => {
        result.added.push(item);
        at = at.map(|i| i + 1);
      }
      Err(error) => {
        if let Some(icon) = &icon {
          icons.remove(icon);
        }
        match (error.code, error.existing_id.clone()) {
          (ErrorCode::Duplicate, Some(existing_id)) => result.duplicates.push(Duplicate { path, existing_id }),
          // 이 파일만의 문제(이름이 비었다 등)면 건너뛰고, 서랍 전체의 문제면 멈춘다.
          (ErrorCode::Invalid, _) => result.rejected.push(Rejected {
            name: file_stem(&path),
            path,
            reason: "unreadable",
            message: error.message,
            url: None,
            title: None,
          }),
          _ => return Err(error),
        }
      }
    }
  }
  Ok(result)
}

// ── 고치기 ──

/// 대상을 다시 연결한다. `path`는 실행파일이나 바로가기다.
/// 아이콘도 새 대상에서 다시 뽑는다. 사용자가 바꿔 둔 아이콘은 그대로 둔다.
#[tauri::command(async)]
pub fn app_relink(store: Store<'_>, icons: Icons<'_>, id: String, path: String) -> OpResult<()> {
  let resolved = resolve::resolve(Path::new(&path)).map_err(|rejection| OpError::new(ErrorCode::Invalid, describe(&rejection).1))?;
  let before = find_app(&store.get(), &id)?;
  store.mutate(false, |library, _| ops::relink_app(library, &id, &resolved.target, &resolved.args, &resolved.working_dir))?;

  if !before.custom_icon {
    if let Some(icon) = save_icon(&icons, &resolved.icon) {
      replace_icon(&store, &icons, &id, Some(icon), false);
    }
  }
  Ok(())
}

/// 항목의 아이콘을 바꿔 넣고 전에 쓰던 파일을 지운다. 넣지 못하면 새 파일을 지운다.
fn replace_icon(store: &LibraryStore, icons: &IconDir, id: &str, icon: Option<String>, custom: bool) {
  match store.mutate(false, |library, _| ops::set_app_icon(library, id, icon.clone(), custom)) {
    Ok(old) => {
      if let Some(old) = old.filter(|old| Some(old) != icon.as_ref()) {
        icons.remove(&old);
      }
    }
    Err(error) => {
      log::warn!("아이콘을 바꾸지 못했어요: {}", error.message);
      if let Some(icon) = &icon {
        icons.remove(icon);
      }
    }
  }
}

/// 아이콘을 그림 파일로 바꾼다. `image_path`가 없으면 실행파일의 원래 아이콘으로 되돌린다.
#[tauri::command(async)]
pub fn app_set_icon(store: Store<'_>, icons: Icons<'_>, id: String, image_path: Option<String>) -> OpResult<()> {
  store.check_writable()?;
  let item = find_app(&store.get(), &id)?;
  let (icon, custom) = match image_path {
    Some(path) => {
      let png = icon::from_image(Path::new(&path)).ok_or_else(|| OpError::new(ErrorCode::Invalid, "이 파일은 아이콘으로 쓸 수 없어요"))?;
      let name = icons.save("custom", &png).map_err(|error| {
        log::error!("아이콘을 저장하지 못했어요: {error}");
        OpError::new(ErrorCode::Io, "아이콘을 저장하지 못했어요")
      })?;
      (Some(name), true)
    }
    None => (save_icon(&icons, &IconSource::File(item.target.clone())), false),
  };
  replace_icon(&store, &icons, &id, icon, custom);
  Ok(())
}

// ── 쓰기 ──

/// 실행하고 사용 기록을 올린다. "실행 후 닫기"가 켜져 있으면 서랍을 닫는다 (고정해 둔 서랍은 그대로 둔다).
#[tauri::command(async)]
pub fn launch_app(store: Store<'_>, settings: State<'_, SettingsStore>, runner: State<'_, Runner>, id: String) -> OpResult<()> {
  let item = find_app(&store.get(), &id)?;
  match launch::launch(&item.target, &item.args, &item.working_dir) {
    Ok(()) => {
      // 더 새 버전의 데이터라 적지 못해도 실행은 된 것이다.
      if let Err(error) = store.mutate(false, |library, now| ops::record_launch(library, &id, &now.utc)) {
        log::warn!("사용 기록을 남기지 못했어요: {}", error.message);
      }
      if settings.view().open.close_after_launch && !runner.drawer_state().pinned {
        runner.send(Msg::Hover { input: Input::Close { reason: CloseReason::Launch }, from: None });
      }
      Ok(())
    }
    Err(LaunchError::Missing) => Err(OpError::new(ErrorCode::TargetMissing, "파일을 찾을 수 없어요. 다시 연결할까요?")),
    Err(LaunchError::Denied) => Err(OpError::new(ErrorCode::Io, format!("‘{}’을 실행할 권한이 없어요", item.name))),
    Err(LaunchError::Cancelled) => Err(OpError::new(ErrorCode::Io, "실행을 취소했어요")),
    Err(LaunchError::Other(why)) => {
      log::warn!("실행하지 못했어요 ({}): {why}", item.target);
      Err(OpError::new(ErrorCode::Io, format!("‘{}’을 실행하지 못했어요", item.name)))
    }
  }
}

/// 탐색기에서 앱의 파일이 있는 폴더를 연다. 보통은 실행파일이고, 파워셸이나 cmd로 스크립트를 돌리는
/// 앱이면 그 스크립트(없으면 작업 폴더)다.
#[tauri::command(async)]
pub fn reveal_in_explorer(store: Store<'_>, id: String) -> OpResult<()> {
  let item = find_app(&store.get(), &id)?;
  launch::reveal_app(&item.target, &item.args, &item.working_dir).map_err(|why| {
    log::warn!("파일 위치를 열지 못했어요 ({}): {why}", item.target);
    OpError::new(ErrorCode::Io, "파일 위치를 열지 못했어요")
  })
}

/// 대상 파일이 없는 앱의 id들. 서랍이 열릴 때와 데이터가 바뀔 때 창이 묻는다.
#[tauri::command(async)]
pub fn apps_missing(store: Store<'_>) -> Vec<String> {
  let library = store.get();
  library
    .apps
    .compartments
    .iter()
    .flat_map(|c| &c.items)
    .filter(|item| !Path::new(&item.target).is_file())
    .map(|item| item.id.clone())
    .collect()
}

/// 아이콘 파일이 있는 폴더. 창은 이 폴더의 파일을 asset 프로토콜로 읽는다.
#[tauri::command]
pub fn icons_dir(icons: Icons<'_>) -> String {
  icons.path().to_string_lossy().into_owned()
}

// ── 파일 선택 창 ──

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PickWhat {
  /// 서랍에 넣을 실행파일이나 바로가기 (여럿)
  Apps,
  /// 다시 연결할 실행파일이나 바로가기 (하나)
  App,
  /// 아이콘으로 쓸 그림 (하나)
  Icon,
}

/// 파일 선택 창을 띄우고 고른 경로를 돌려준다. 고르지 않고 닫으면 빈 목록이다.
/// 서랍 창이 주인이라 선택 창이 서랍 위에 뜬다 (서랍은 늘 위에 있는 창이다).
#[tauri::command(async)]
pub fn pick_files(app: AppHandle, window: WebviewWindow, what: PickWhat) -> Vec<String> {
  let dialog = app.dialog().file().set_parent(&window);
  let picked = match what {
    PickWhat::Apps => dialog
      .set_title("서랍에 넣을 실행파일이나 바로가기를 골라 주세요")
      .add_filter("실행파일과 바로가기", &["exe", "lnk", "bat", "cmd", "com"])
      .blocking_pick_files()
      .unwrap_or_default(),
    PickWhat::App => dialog
      .set_title("다시 연결할 실행파일이나 바로가기를 골라 주세요")
      .add_filter("실행파일과 바로가기", &["exe", "lnk", "bat", "cmd", "com"])
      .blocking_pick_file()
      .into_iter()
      .collect(),
    PickWhat::Icon => dialog
      .set_title("아이콘으로 쓸 그림을 골라 주세요")
      .add_filter("그림과 아이콘", &["png", "jpg", "jpeg", "bmp", "ico", "exe", "lnk"])
      .blocking_pick_file()
      .into_iter()
      .collect(),
  };
  picked
    .into_iter()
    .filter_map(|file| file.into_path().ok())
    .map(|path| path.to_string_lossy().into_owned())
    .collect()
}

// ── 아이콘 폴더 돌보기 ──

/// 주인 없는 아이콘 파일을 지우고, 아이콘 파일이 없어진 앱은 다시 뽑는다 (docs/04-data-model.md 7절).
/// 시작할 때와 백업에서 되돌린 뒤에 따로 스레드에서 돈다. 데이터를 읽지 못한 상태에서는 아무것도 하지 않는다
/// (그때의 빈 데이터를 기준으로 지우면 아이콘이 모두 사라진다).
pub fn tidy_icons(app: &AppHandle) {
  let (Some(store), Some(icons)) = (app.try_state::<LibraryStore>(), app.try_state::<IconDir>()) else { return };
  if store.check_writable().is_err() {
    return;
  }
  let library = store.get();
  let removed = icons.sweep(&used_icons(&library));
  if removed > 0 {
    log::info!("주인 없는 아이콘 파일 {removed}개를 지웠어요");
  }

  for item in library.apps.compartments.iter().flat_map(|c| &c.items) {
    let lost = item.icon.as_deref().is_some_and(|name| !icons.exists(name));
    if !lost {
      continue;
    }
    // 바꿔 둔 그림이 없어졌으면 원래 아이콘으로 돌아간다.
    let icon = save_icon(&icons, &IconSource::File(item.target.clone()));
    replace_icon(&store, &icons, &item.id, icon, false);
  }

  // 사이트 아이콘은 다시 얻을 곳이 없다. 파일이 없어졌으면 비워서 배지로 그리게 한다.
  let lost: Vec<&str> = library
    .links
    .categories
    .iter()
    .flat_map(|c| &c.cards)
    .filter(|card| card.icon.as_deref().is_some_and(|name| !icons.exists(name)))
    .map(|card| card.id.as_str())
    .collect();
  if !lost.is_empty() {
    let cleared = store.mutate(false, |library, _| lost.iter().try_for_each(|id| ops::set_link_icon(library, id, None).map(drop)));
    if let Err(error) = cleared {
      log::warn!("없어진 사이트 아이콘을 비우지 못했어요: {}", error.message);
    }
  }
}

/// `tidy_icons`를 따로 스레드에서 돌린다.
pub fn tidy_icons_later(app: &AppHandle) {
  let app = app.clone();
  let spawned = std::thread::Builder::new().name("seolhap-icons".into()).spawn(move || tidy_icons(&app));
  if let Err(error) = spawned {
    log::warn!("아이콘 정리를 시작하지 못했어요: {error}");
  }
}
