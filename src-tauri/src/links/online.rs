//! 인터넷에서 사이트 아이콘 받기 (docs/02-ux-spec.md 4절 "아이콘"의 세 번째 순서).
//!
//! **설합이 하는 하나뿐인 네트워크 호출이다.** 설정의 `links.fetchFaviconOnline`을 켰을 때만 하고
//! (기본 꺼짐), 받기 직전마다 설정을 다시 확인한다. 보내는 것은 그 사이트의 `/favicon.ico` 요청 하나뿐이다.
//!
//! - 아이콘이 없는 카드만 받는다. 브라우저에서 읽은 아이콘이 있으면 건드리지 않는다.
//! - 사이트 하나에 3초까지만 기다리고, 512KB를 넘는 것과 그림(ICO, PNG)이 아닌 것은 버린다.
//! - 받은 그림은 다른 아이콘처럼 셸로 읽어 PNG로 바꿔 `icons/link_<6자>.png`로 둔다.
//! - 못 받으면 조용히 그만둔다. 화면은 첫 글자 배지로 그린다.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::apps::icon;
use crate::apps::icons::IconDir;
use crate::library::LibraryStore;
use crate::library::ops;
use crate::settings::SettingsStore;

/// 사이트 하나에서 아이콘을 기다리는 시간
const LIMIT: Duration = Duration::from_secs(3);
/// 받을 아이콘의 크기 한도 (바이트)
const MAX_BYTES: usize = 512 * 1024;

/// 받는 스레드가 돌고 있는가. 한 번에 하나만 돌린다.
static BUSY: AtomicBool = AtomicBool::new(false);
/// 한 번 돌고 난 뒤에 새로 청한 것이 있는가
static AGAIN: AtomicBool = AtomicBool::new(false);
static TEMP_SEQ: AtomicU32 = AtomicU32::new(0);

/// 아이콘이 없는 카드들의 사이트 아이콘을 따로 도는 스레드에서 받는다.
/// 설정이 꺼져 있으면 아무것도 하지 않는다. 카드를 새로 넣었을 때와 설정을 켰을 때 부른다.
pub fn fetch_missing_later(app: &AppHandle) {
  if !enabled(app) {
    return;
  }
  if BUSY.swap(true, Ordering::SeqCst) {
    // 돌고 있는 스레드가 끝나고 한 번 더 훑게 한다.
    AGAIN.store(true, Ordering::SeqCst);
    return;
  }
  let app = app.clone();
  let spawned = std::thread::Builder::new().name("seolhap-favicons".into()).spawn(move || {
    loop {
      AGAIN.store(false, Ordering::SeqCst);
      fetch_missing(&app);
      if !AGAIN.load(Ordering::SeqCst) {
        break;
      }
    }
    BUSY.store(false, Ordering::SeqCst);
  });
  if spawned.is_err() {
    BUSY.store(false, Ordering::SeqCst);
  }
}

fn enabled(app: &AppHandle) -> bool {
  app.try_state::<SettingsStore>().is_some_and(|settings| settings.view().links.fetch_favicon_online)
}

fn fetch_missing(app: &AppHandle) {
  let (Some(store), Some(icons)) = (app.try_state::<LibraryStore>(), app.try_state::<IconDir>()) else { return };
  if store.check_writable().is_err() {
    return;
  }
  // 사이트마다 한 번만 받는다.
  let mut by_site: HashMap<Site, Vec<String>> = HashMap::new();
  for category in &store.get().links.categories {
    for card in category.cards.iter().filter(|card| card.icon.is_none()) {
      if let Some(site) = Site::of(&card.url) {
        by_site.entry(site).or_default().push(card.id.clone());
      }
    }
  }

  for (site, ids) in by_site {
    // 받는 사이에 설정을 껐으면 그만둔다.
    if !enabled(app) {
      return;
    }
    let Some(png) = imp::get(&site, "/favicon.ico", Instant::now() + LIMIT).and_then(|bytes| to_png(&bytes)) else { continue };
    for id in ids {
      let Ok(file) = icons.save("link", &png) else { continue };
      // 그 사이 카드가 지워졌거나 다른 아이콘이 붙었으면 받은 것을 버린다.
      let attached = store.mutate(false, |library, _| {
        let has_icon = library.links.categories.iter().flat_map(|c| &c.cards).any(|card| card.id == id && card.icon.is_some());
        if has_icon {
          return Err(ops::OpError::new(ops::ErrorCode::Duplicate, "이미 아이콘이 있어요"));
        }
        ops::set_link_icon(library, &id, Some(file.clone())).map(drop)
      });
      if attached.is_err() {
        icons.remove(&file);
      }
    }
  }
}

/// 받은 바이트가 ICO나 PNG면 아이콘용 PNG로 바꾼다. 그 밖의 것(오류 페이지, SVG 등)은 버린다.
fn to_png(bytes: &[u8]) -> Option<Vec<u8>> {
  let extension = image_kind(bytes)?;
  // 셸이 파일로만 읽으므로 임시 파일을 거친다.
  let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
  let path = std::env::temp_dir().join(format!("seolhap-favicon-{}-{seq}.{extension}", std::process::id()));
  std::fs::write(&path, bytes).ok()?;
  let png = icon::from_image(&path);
  let _ = std::fs::remove_file(&path);
  png
}

/// 바이트의 첫머리로 그림 종류를 본다. 서버가 말하는 종류는 믿지 않는다.
fn image_kind(bytes: &[u8]) -> Option<&'static str> {
  if bytes.len() > MAX_BYTES {
    return None;
  }
  if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
    return Some("png");
  }
  // ICO: 예약 0, 종류 1(아이콘), 그림 수 1 이상
  if bytes.len() > 22 && bytes[..4] == [0, 0, 1, 0] && (bytes[4] != 0 || bytes[5] != 0) {
    return Some("ico");
  }
  None
}

/// 아이콘을 받을 곳: 스킴, 호스트, 포트.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Site {
  secure: bool,
  host: String,
  port: u16,
}

impl Site {
  /// 카드의 주소에서 사이트를 꺼낸다. `http(s)://호스트[:포트]/…` 꼴만 받는다.
  /// 이름과 암호가 든 주소, 호스트에 엉뚱한 글자가 든 주소는 받지 않는다.
  fn of(url: &str) -> Option<Site> {
    let (secure, rest) = match url.split_once("://")? {
      (scheme, rest) if scheme.eq_ignore_ascii_case("https") => (true, rest),
      (scheme, rest) if scheme.eq_ignore_ascii_case("http") => (false, rest),
      _ => return None,
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.contains('@') {
      return None;
    }
    let (host, port) = match authority.rsplit_once(':') {
      Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => (host, port.parse().ok()?),
      _ => (authority, if secure { 443 } else { 80 }),
    };
    let ok = !host.is_empty() && host.chars().all(|c| c.is_alphanumeric() || matches!(c, '.' | '-'));
    ok.then(|| Site { secure, host: host.to_lowercase(), port })
  }
}

#[cfg(windows)]
mod imp {
  use std::ffi::c_void;
  use std::time::Instant;

  use windows::Win32::Networking::WinHttp::{
    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE, WINHTTP_OPEN_REQUEST_FLAGS, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse,
    WinHttpSendRequest, WinHttpSetTimeouts,
  };
  use windows::core::{HSTRING, PCWSTR, w};

  use super::{MAX_BYTES, Site};

  /// 열어 둔 WinHTTP 손잡이. 버려질 때 닫는다.
  struct Handle(*mut c_void);

  impl Handle {
    fn new(raw: *mut c_void) -> Option<Handle> {
      (!raw.is_null()).then_some(Handle(raw))
    }
  }

  impl Drop for Handle {
    fn drop(&mut self) {
      let _ = unsafe { WinHttpCloseHandle(self.0) };
    }
  }

  /// 그 사이트에서 `path`를 받는다. 200으로 답한 내용만 돌려준다. `deadline`을 넘기거나
  /// 한도보다 크면 그만둔다. 시스템의 프록시 설정을 따른다.
  pub fn get(site: &Site, path: &str, deadline: Instant) -> Option<Vec<u8>> {
    let ms = deadline.saturating_duration_since(Instant::now()).as_millis().clamp(1, 60_000) as i32;
    unsafe {
      let session = Handle::new(WinHttpOpen(w!("seolhap"), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, PCWSTR::null(), PCWSTR::null(), 0))?;
      WinHttpSetTimeouts(session.0, ms, ms, ms, ms).ok()?;
      let connection = Handle::new(WinHttpConnect(session.0, &HSTRING::from(site.host.as_str()), site.port, 0))?;
      let flags = if site.secure { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
      let request = Handle::new(WinHttpOpenRequest(connection.0, w!("GET"), &HSTRING::from(path), PCWSTR::null(), PCWSTR::null(), std::ptr::null(), flags))?;
      WinHttpSendRequest(request.0, None, None, 0, 0, 0).ok()?;
      WinHttpReceiveResponse(request.0, std::ptr::null_mut()).ok()?;

      let mut status = 0u32;
      let mut size = size_of::<u32>() as u32;
      let level = WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER;
      WinHttpQueryHeaders(request.0, level, PCWSTR::null(), Some((&raw mut status).cast()), &mut size, std::ptr::null_mut()).ok()?;
      if status != 200 {
        return None;
      }

      let mut body = Vec::new();
      let mut chunk = [0u8; 16 * 1024];
      loop {
        let mut read = 0u32;
        WinHttpReadData(request.0, chunk.as_mut_ptr().cast(), chunk.len() as u32, &mut read).ok()?;
        if read == 0 {
          return Some(body);
        }
        body.extend_from_slice(&chunk[..read as usize]);
        if body.len() > MAX_BYTES || Instant::now() > deadline {
          return None;
        }
      }
    }
  }
}

#[cfg(not(windows))]
mod imp {
  use std::time::Instant;

  use super::Site;

  pub fn get(_site: &Site, _path: &str, _deadline: Instant) -> Option<Vec<u8>> {
    None
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn 주소에서_사이트를_꺼낸다() {
    assert_eq!(Site::of("https://Example.com/a/b?c=1"), Some(Site { secure: true, host: "example.com".into(), port: 443 }));
    assert_eq!(Site::of("http://intra.local:8080"), Some(Site { secure: false, host: "intra.local".into(), port: 8080 }));
    assert_eq!(Site::of("https://한글.kr/길"), Some(Site { secure: true, host: "한글.kr".into(), port: 443 }));
    assert_eq!(Site::of("https://example.com#top").map(|s| s.host), Some("example.com".into()));
  }

  #[test]
  fn 받을_수_없는_주소는_건너뛴다() {
    assert_eq!(Site::of("ftp://example.com/"), None);
    assert_eq!(Site::of("file:///C:/a.html"), None);
    assert_eq!(Site::of("https://user:pw@example.com/"), None);
    assert_eq!(Site::of("https:///nohost"), None);
    assert_eq!(Site::of("https://exa mple.com/"), None);
    assert_eq!(Site::of("https://example.com:99999/"), None);
    assert_eq!(Site::of("example.com"), None);
  }

  #[test]
  fn 그림이_아닌_것과_너무_큰_것은_버린다() {
    let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
    assert_eq!(image_kind(&png), Some("png"));
    let mut ico = vec![0, 0, 1, 0, 1, 0];
    ico.resize(64, 0);
    assert_eq!(image_kind(&ico), Some("ico"));
    assert_eq!(image_kind(b"<!doctype html><html>404</html>"), None);
    assert_eq!(image_kind(b"<svg xmlns='http://www.w3.org/2000/svg'/>"), None);
    assert_eq!(image_kind(&[]), None);
    let mut huge = png.to_vec();
    huge.resize(MAX_BYTES + 1, 0);
    assert_eq!(image_kind(&huge), None);
  }
}
