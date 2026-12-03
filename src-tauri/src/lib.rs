//! 설합 백엔드. 1단계: 탭 창과 서랍 여닫기. 2단계: 데이터 층. 3단계: 앱 서랍. 4단계: 링크 서랍.
//! 5단계: 전역 단축키와 검색할 때의 포커스 (걸러 내는 일은 창이 한다).
//! 6단계: 모니터 구성별 자리, 전체화면·발표 중 숨기기, 트레이, 설정 창, 자동 실행, 중복 실행 막기.
//!
//! - `apps/` 놓인 파일 해석, 아이콘 추출, 실행, 앱 서랍 명령
//! - `hover.rs` 열림·닫힘 상태 기계 (순수한 계산)
//! - `runner.rs` 상태 기계를 돌리고 창에 실행하는 스레드
//! - `windows/` 창 만들기와 위치 계산
//! - `monitors.rs` 모니터 구성 키, 바깥 가장자리 판정, 탭을 붙일 자리 고르기 (순수한 계산)
//! - `fullscreen.rs` 전체화면·발표 감지 (순수한 계산. 화면은 `platform/`이 읽는다)
//! - `tray.rs` 트레이 아이콘과 메뉴
//! - `commands.rs` 창과 상태 명령, 설정 명령
//! - `storage.rs` 데이터 폴더(휴대 모드), 원자적 쓰기, 디바운스 저장
//! - `library.rs` `library.json`의 주인: 읽기, 변경, 저장, 백업, 데이터 명령
//! - `settings.rs` `settings.json`의 주인
//! - `links/` 주소 검증과 정규화, 브라우저로 열기, 즐겨찾기 가져오기, 사이트 아이콘, 링크 서랍 명령
//! - `platform/` Windows 전용 호출과 다른 OS용 빈 구현
//!
//! 명령을 더하거나 빼면 세 곳을 함께 고친다: 아래 `generate_handler!`, `build.rs`의 명령 목록,
//! `capabilities/`의 창별 권한.

mod apps;
mod commands;
mod fullscreen;
mod hover;
mod library;
mod links;
mod monitors;
mod platform;
mod runner;
mod settings;
mod storage;
mod tray;
mod windows;

use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

use apps::icons::IconDir;
use hover::{Kind, OpenReason};
use library::{LibraryStore, Notice};
use runner::{Config, Msg, Runner};

/// 남겨 둘 지난 로그 파일의 수. 지금 쓰는 파일까지 다섯 개다.
const LOG_FILES_KEPT: usize = 4;
use settings::SettingsStore;
use storage::DataDir;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// 확인 도구가 쓰던 설합 옆에 확인용 설합을 하나 더 띄울 때 주는 환경 변수 (tools/real-*.mjs).
/// 이것이 있으면 중복 실행을 막지 않는다.
const ALLOW_SECOND: &str = "SEOLHAP_ALLOW_SECOND";

pub fn run() {
  let mut builder = tauri::Builder::default();
  if std::env::var_os(ALLOW_SECOND).is_none() {
    // 중복 실행 막기. 다른 플러그인보다 먼저 건다. 두 번째로 켠 것은 바로 끝나고, 켜져 있던 쪽이 앱 서랍을 연다.
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      if let Some(runner) = app.try_state::<Runner>() {
        runner.send(Msg::Open { kind: Kind::Apps, reason: OpenReason::Tray, search: None });
      }
    }));
  }
  builder
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    // 파일 선택 창. Rust에서만 부른다 (`pick_files` 명령). 창에는 플러그인 권한을 주지 않는다.
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![
      commands::tab_pointer,
      commands::tab_get_offset,
      commands::tab_set_offset,
      commands::drawer_open,
      commands::drawer_close,
      commands::drawer_pointer,
      commands::drawer_hold,
      commands::drawer_pin,
      commands::drawer_state,
      commands::drawer_set_height,
      commands::drawer_focus,
      commands::hotkey_status,
      commands::settings_get,
      commands::settings_set,
      commands::settings_open,
      commands::anchor_options,
      commands::anchor_get,
      commands::anchor_set,
      commands::data_dir_open,
      library::commands::library_get,
      library::commands::library_status,
      library::commands::library_start_empty,
      library::commands::app_update,
      library::commands::app_remove,
      library::commands::app_move,
      library::commands::compartment_add,
      library::commands::compartment_update,
      library::commands::compartment_remove,
      library::commands::compartment_move,
      library::commands::link_add,
      library::commands::link_update,
      library::commands::link_remove,
      library::commands::link_move,
      library::commands::category_add,
      library::commands::category_update,
      library::commands::category_remove,
      library::commands::category_move,
      library::commands::backup_now,
      library::commands::backup_list,
      library::commands::backup_restore,
      apps::commands::app_add_paths,
      apps::commands::app_relink,
      apps::commands::app_set_icon,
      apps::commands::launch_app,
      apps::commands::reveal_in_explorer,
      apps::commands::apps_missing,
      apps::commands::icons_dir,
      apps::commands::pick_files,
      links::commands::open_link,
      links::commands::link_set_icon,
      links::commands::link_find_icons,
      links::commands::bookmarks_scan,
      links::commands::bookmarks_import,
    ])
    .on_window_event(|window, event| {
      // 탭 창이나 서랍 창이 배율이 다른 모니터로 옮겨 갔다. 제자리에 다시 놓는다.
      if let WindowEvent::ScaleFactorChanged { .. } = event {
        if window.label() != windows::SETTINGS_LABEL {
          if let Some(runner) = window.app_handle().try_state::<Runner>() {
            runner.send(Msg::Rescaled);
          }
        }
      }
    })
    .setup(|app| {
      // 데이터 폴더는 시작할 때 한 번만 정한다. 실행파일 옆에 `data/`가 있으면 휴대 모드다.
      let exe_dir = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()));
      let dir = DataDir::resolve(exe_dir.as_deref(), app.path().app_data_dir()?);

      // 로그는 데이터 폴더의 logs/에 남긴다. 파일당 1MB, 다섯 개까지 (docs/03-architecture.md 8절).
      // 개발 모드에서는 콘솔에도 찍는다.
      let mut targets = vec![Target::new(TargetKind::Folder { path: dir.logs(), file_name: Some("seolhap".into()) })];
      if cfg!(debug_assertions) {
        targets.push(Target::new(TargetKind::Stdout));
      }
      app.handle().plugin(
        tauri_plugin_log::Builder::default()
          .level(log::LevelFilter::Info)
          .clear_targets()
          .targets(targets)
          .max_file_size(1_000_000)
          .rotation_strategy(RotationStrategy::KeepSome(LOG_FILES_KEPT))
          .timezone_strategy(TimezoneStrategy::UseLocal)
          .build(),
      )?;
      log::info!("설합 {} 시작. 데이터 폴더: {}{}", app.package_info().version, dir.root.display(), if dir.portable { " (휴대 모드)" } else { "" });
      app.manage(dir.clone());

      // 창은 아이콘을 asset 프로토콜로 읽는다. 데이터 폴더의 icons/ 하나만 허용한다
      // (휴대 모드에서는 폴더 위치가 달라서 설정 파일에 적어 둘 수 없다).
      let icons = IconDir::new(dir.icons());
      if let Err(error) = app.asset_protocol_scope().allow_directory(icons.path(), false) {
        log::warn!("아이콘 폴더를 읽을 수 있게 하지 못했어요: {error}");
      }
      app.manage(icons);

      // 창이 뜨기 전에 읽어 둔다. 창은 뜨자마자 `settings_get`과 `library_get`을 부른다.
      let handle = app.handle().clone();
      let settings = SettingsStore::open(dir.clone(), move |value| {
        warn(handle.emit("settings://changed", value), "settings://changed");
      });
      let handle = app.handle().clone();
      let library = LibraryStore::open(dir, move |notice| match notice {
        Notice::Changed(library) => warn(handle.emit("library://changed", library), "library://changed"),
        Notice::Status(status) => warn(handle.emit("library://status", status), "library://status"),
      });

      let view = settings.view();
      let runner = Runner::start(app.handle().clone(), Config::from_settings(&view));
      app.manage(settings);
      app.manage(library);
      // 트레이는 실행 스레드가 돌기 전에 만든다 (잠시 숨기기의 글을 그쪽이 바꾼다).
      if let Err(error) = tray::build(app.handle()) {
        log::error!("트레이 아이콘을 만들지 못했어요: {error}");
      }
      // 탭을 하나만 켜 두었으면 꺼 둔 서랍의 메뉴를 막는다.
      tray::set_tabs(app.handle(), view.tab.show);
      runner.send(Msg::Start);
      app.manage(runner);
      // "Windows 시작 시 실행"을 설정에 맞춘다 (설정 파일을 손으로 고쳤거나 다른 PC에서 옮겨 왔을 수 있다).
      commands::sync_autostart(app.handle(), view.behavior.autostart);
      // 주인 없는 아이콘 파일을 정리한다. 급하지 않은 일이라 따로 돌린다.
      apps::commands::tidy_icons_later(app.handle());
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("설합을 시작하지 못했어요")
    .run(|app, event| {
      // 끝날 때는 디바운스를 기다리지 않고 바로 저장한다.
      if let RunEvent::Exit = event {
        if let Some(library) = app.try_state::<LibraryStore>() {
          library.flush();
        }
        if let Some(settings) = app.try_state::<SettingsStore>() {
          settings.flush();
        }
      }
    });
}

fn warn(result: tauri::Result<()>, event: &str) {
  if let Err(error) = result {
    log::warn!("{event} 이벤트를 보내지 못했어요: {error}");
  }
}
