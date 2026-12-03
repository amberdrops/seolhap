//! 트레이 아이콘과 메뉴 (docs/02-ux-spec.md 9절).
//!
//! 앱 서랍 열기 · 링크 서랍 열기 · 설정 · 잠시 숨기기(1시간) / 다시 보이기 · 종료.
//! 메뉴는 고른 것을 `runner.rs`에 보내기만 한다. 설합에는 눈에 보이는 창이 탭뿐이라
//! 끝내는 길은 여기 하나다.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

use crate::hover::{Kind, OpenReason};
use crate::runner::{Msg, Runner};
use crate::settings::TabShow;

const OPEN_APPS: &str = "open-apps";
const OPEN_LINKS: &str = "open-links";
const SETTINGS: &str = "settings";
const SNOOZE: &str = "snooze";
const QUIT: &str = "quit";

/// `assets/processed/common/tray-icon.png`을 옮겨 둔 것. 그림을 바꾸면 다시 옮긴다 (docs/05-assets.md 4절).
const TRAY_ICON: &[u8] = include_bytes!("../icons/tray.png");

const SNOOZE_TEXT: &str = "잠시 숨기기 (1시간)";
const RESUME_TEXT: &str = "다시 보이기";

/// 트레이가 들고 있는 것. Tauri의 관리 상태로 둔다.
pub struct Tray {
  snooze: MenuItem<Wry>,
  snoozed: AtomicBool,
  open_apps: MenuItem<Wry>,
  open_links: MenuItem<Wry>,
}

/// 트레이 아이콘을 만든다. 만들지 못해도 프로그램은 뜬다 (탭과 단축키로 쓸 수 있다).
pub fn build(app: &AppHandle) -> tauri::Result<()> {
  let open_apps = MenuItem::with_id(app, OPEN_APPS, "앱 서랍 열기", true, None::<&str>)?;
  let open_links = MenuItem::with_id(app, OPEN_LINKS, "링크 서랍 열기", true, None::<&str>)?;
  let settings = MenuItem::with_id(app, SETTINGS, "설정", true, None::<&str>)?;
  let snooze = MenuItem::with_id(app, SNOOZE, SNOOZE_TEXT, true, None::<&str>)?;
  let quit = MenuItem::with_id(app, QUIT, "종료", true, None::<&str>)?;
  let line = PredefinedMenuItem::separator(app)?;
  let line2 = PredefinedMenuItem::separator(app)?;
  let menu = Menu::with_items(app, &[&open_apps, &open_links, &line, &settings, &snooze, &line2, &quit])?;

  let mut builder = TrayIconBuilder::with_id("seolhap").tooltip("설합").menu(&menu).on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
  // 트레이에는 16px에서도 알아볼 수 있게 따로 그린 그림을 쓴다 (`assets`의 `tray-icon`을 옮겨 둔 것).
  // 읽지 못하면 프로그램 아이콘을 줄여 쓴다.
  match Image::from_bytes(TRAY_ICON) {
    Ok(icon) => builder = builder.icon(icon),
    Err(error) => {
      log::warn!("트레이 아이콘 그림을 읽지 못했어요: {error}");
      if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
      }
    }
  }
  builder.build(app)?;
  app.manage(Tray { snooze, snoozed: AtomicBool::new(false), open_apps, open_links });
  Ok(())
}

/// 켜 둔 탭에 맞춰 "앱 서랍 열기"와 "링크 서랍 열기"를 누를 수 있게 하거나 막는다 (설정의 `tab.show`).
pub fn set_tabs(app: &AppHandle, tabs: TabShow) {
  let Some(tray) = app.try_state::<Tray>() else { return };
  for (item, on) in [(&tray.open_apps, tabs != TabShow::Links), (&tray.open_links, tabs != TabShow::Apps)] {
    if let Err(error) = item.set_enabled(on) {
      log::warn!("트레이 메뉴를 바꾸지 못했어요: {error}");
    }
  }
}

fn on_menu(app: &AppHandle, id: &str) {
  let Some(runner) = app.try_state::<Runner>() else { return };
  match id {
    OPEN_APPS => runner.send(Msg::Open { kind: Kind::Apps, reason: OpenReason::Tray, search: None }),
    OPEN_LINKS => runner.send(Msg::Open { kind: Kind::Links, reason: OpenReason::Tray, search: None }),
    SETTINGS => runner.send(Msg::Settings),
    SNOOZE => {
      let snoozed = app.try_state::<Tray>().is_some_and(|tray| tray.snoozed.load(Ordering::Relaxed));
      runner.send(Msg::Snooze(!snoozed));
    }
    // 저장은 끝날 때 `lib.rs`의 `RunEvent::Exit`가 기다리지 않고 한다.
    QUIT => app.exit(0),
    _ => {}
  }
}

/// 잠시 숨기기가 켜졌거나 꺼졌다 (메뉴에서 골랐거나 한 시간이 지났다). 메뉴의 글을 맞춘다.
pub fn set_snoozed(app: &AppHandle, snoozed: bool) {
  let Some(tray) = app.try_state::<Tray>() else { return };
  tray.snoozed.store(snoozed, Ordering::Relaxed);
  if let Err(error) = tray.snooze.set_text(if snoozed { RESUME_TEXT } else { SNOOZE_TEXT }) {
    log::warn!("트레이 메뉴의 글을 바꾸지 못했어요: {error}");
  }
}
