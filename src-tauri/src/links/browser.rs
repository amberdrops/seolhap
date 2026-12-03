//! 주소 열기 (docs/03-architecture.md 6절).
//!
//! `http`, `https` 주소만 연다. 기본 브라우저는 `ShellExecuteExW`에 주소를 넘겨 열고,
//! 지정한 브라우저(엣지·크롬·웨일)는 실행파일을 찾아 주소를 인자로 넘겨 실행한다.
//! 지정한 브라우저를 찾지 못했거나 실행하지 못하면 기본 브라우저로 열고 그렇게 했다고 알려 준다.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use super::url;
use crate::library::model::Browser;
use crate::library::ops::is_absolute_path;

#[derive(Debug, PartialEq, Eq)]
pub enum OpenError {
  /// `http`, `https` 주소가 아니다. 아무것도 실행하지 않았다.
  NotWebUrl,
  /// 열지 못했다. 로그용 설명
  Failed(String),
}

#[derive(Debug, PartialEq, Eq)]
pub struct Opened {
  /// 지정한 브라우저를 찾지 못해(또는 실행하지 못해) 기본 브라우저로 열었으면 true
  pub fallback: bool,
}

/// 주소를 연다. 어느 스레드에서 불러도 된다. 브라우저가 뜨기를 기다리지 않는다.
pub fn open(url: &str, browser: Browser) -> Result<Opened, OpenError> {
  let address = address(url).ok_or(OpenError::NotWebUrl)?;
  let by_default = |fallback: bool| imp::open_default(&address).map(|()| Opened { fallback }).map_err(OpenError::Failed);

  if browser == Browser::Default {
    return by_default(false);
  }
  match find_browser(browser) {
    Some(exe) => match run(&exe, &address) {
      Ok(()) => return Ok(Opened { fallback: false }),
      Err(e) => log::warn!("브라우저를 실행하지 못해 기본 브라우저로 열어요: {} ({e})", exe.display()),
    },
    None => log::info!("지정한 브라우저({browser:?})를 찾지 못해 기본 브라우저로 열어요"),
  }
  by_default(true)
}

/// 지정한 브라우저의 실행파일. 설치돼 있지 않으면 `None`. `Default`는 늘 `None`이다.
///
/// 레지스트리의 App Paths(사용자 다음 PC 전체)를 먼저 보고, 없으면 잘 알려진 설치 경로를 본다.
/// 파일이 실제로 있는 것만 돌려준다.
pub fn find_browser(browser: Browser) -> Option<PathBuf> {
  let install = install(browser)?;
  let registered = imp::app_paths(install.exe).into_iter().filter(|path| registered_path_fits(path, install.exe));
  registered.chain(candidates(browser, &install_bases())).find(|path| path.is_file())
}

/// 브라우저에 넘길 주소. `http`, `https`가 아니면 `None`.
///
/// 큰따옴표는 `%22`로 바꾼다. 명령줄에서 인자를 끊고 다른 인자를 끼워 넣지 못하게 한다
/// (공백과 제어 문자가 든 주소는 `url::stored`가 받지 않는다).
fn address(url: &str) -> Option<String> {
  url::stored(url).map(|stored| stored.replace('"', "%22"))
}

struct Install {
  /// App Paths에 등록되는 실행파일 이름
  exe: &'static str,
  /// 설치 기준 폴더(Program Files 등) 아래의 경로
  path: &'static [&'static str],
}

fn install(browser: Browser) -> Option<Install> {
  match browser {
    Browser::Default => None,
    Browser::Chrome => Some(Install { exe: "chrome.exe", path: &["Google", "Chrome", "Application", "chrome.exe"] }),
    Browser::Edge => Some(Install { exe: "msedge.exe", path: &["Microsoft", "Edge", "Application", "msedge.exe"] }),
    Browser::Whale => Some(Install { exe: "whale.exe", path: &["Naver", "Naver Whale", "Application", "whale.exe"] }),
  }
}

/// 잘 알려진 설치 경로. `bases`(Program Files 등)마다 하나씩, 준 순서대로. 있는지는 보지 않는다.
fn candidates(browser: Browser, bases: &[PathBuf]) -> Vec<PathBuf> {
  let Some(install) = install(browser) else {
    return Vec::new();
  };
  bases.iter().map(|base| install.path.iter().fold(base.clone(), |path, part| path.join(part))).collect()
}

/// 브라우저가 설치되는 기준 폴더: PC 전체 설치 두 곳과 사용자별 설치 한 곳.
fn install_bases() -> Vec<PathBuf> {
  ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
    .into_iter()
    .filter_map(std::env::var_os)
    .map(PathBuf::from)
    .filter(|base| is_absolute_path(&base.to_string_lossy()))
    .collect()
}

/// App Paths에 적힌 값을 믿어도 되는가: 전체 경로이고 파일 이름이 그 브라우저의 실행파일이어야 한다.
fn registered_path_fits(path: &Path, exe: &str) -> bool {
  is_absolute_path(&path.to_string_lossy()) && path.file_name().is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case(exe))
}

/// 레지스트리에 적힌 실행파일 경로를 다듬는다. 따옴표로 감싸 적어 둔 것이 있다.
fn registered_path(value: &str) -> Option<PathBuf> {
  let path = value.trim().trim_matches('"').trim();
  (!path.is_empty()).then(|| PathBuf::from(path))
}

/// 브라우저를 실행하고 주소를 넘긴다. 끝나기를 기다리지 않는다.
fn run(exe: &Path, address: &str) -> std::io::Result<()> {
  Command::new(exe).arg(address).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ())
}

// ── Windows ────────────────────────────────────────────────

#[cfg(windows)]
mod imp {
  use std::path::PathBuf;

  use windows::Win32::Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS};
  use windows::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
  use windows::Win32::UI::Shell::{SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW};
  use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
  use windows::core::PCWSTR;

  use super::registered_path;
  use crate::apps::lnk::{wide, with_com};

  const APP_PATHS: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths";

  /// 기본 브라우저로 연다. `address`는 이미 확인한 `http`, `https` 주소다.
  pub fn open_default(address: &str) -> Result<(), String> {
    let file = wide(address);

    // 셸 확장이 COM을 쓰므로 COM 스레드에서 부른다.
    with_com(|| {
      let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        // NO_UI: 실패해도 셸이 오류 창을 띄우지 않는다.
        // NOASYNC: 부른 스레드가 곧 끝나므로 실행이 시작될 때까지 여기서 기다린다.
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
      };
      unsafe { ShellExecuteExW(&mut info) }.map_err(|error| format!("기본 브라우저로 열지 못했어요 ({error})"))
    })
    .unwrap_or_else(|| Err("COM 스레드를 시작하지 못했어요".into()))
  }

  /// App Paths에 등록된 실행파일 경로. 사용자 것이 먼저, 다음이 PC 전체 것. 있는지는 보지 않는다.
  pub fn app_paths(exe: &str) -> Vec<PathBuf> {
    let key = format!(r"{APP_PATHS}\{exe}");
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().filter_map(|root| registry_string(root, &key, None)).filter_map(|value| registered_path(&value)).collect()
  }

  /// 레지스트리의 문자열 값. `value`가 `None`이면 키의 기본값이다. 없거나 문자열이 아니면 `None`.
  /// 환경 변수가 든 값(REG_EXPAND_SZ)은 Windows가 펴서 준다.
  pub fn registry_string(root: HKEY, key: &str, value: Option<&str>) -> Option<String> {
    let key = wide(key);
    let value = value.map(wide);
    let value_name = value.as_ref().map_or(PCWSTR::null(), |name| PCWSTR(name.as_ptr()));

    let mut buffer = vec![0u16; 1024];
    // 버퍼가 모자라면 필요한 크기를 알려 주므로 한 번만 늘려 다시 읽는다.
    for _ in 0..2 {
      let mut bytes = (buffer.len() * size_of::<u16>()) as u32;
      let status = unsafe { RegGetValueW(root, PCWSTR(key.as_ptr()), value_name, RRF_RT_REG_SZ, None, Some(buffer.as_mut_ptr().cast()), Some(&mut bytes)) };
      if status == ERROR_SUCCESS {
        // 읽은 값은 0으로 끝난다. 첫 0 앞까지가 문자열이다.
        let end = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
        return Some(String::from_utf16_lossy(&buffer[..end]));
      }
      if status != ERROR_MORE_DATA {
        return None;
      }
      buffer = vec![0u16; bytes as usize / size_of::<u16>() + 1];
    }
    None
  }
}

// ── 다른 OS ────────────────────────────────────────────────

#[cfg(not(windows))]
mod imp {
  use std::path::PathBuf;

  /// 지원 대상이 아니다. 빌드만 되게 한다.
  pub fn open_default(_address: &str) -> Result<(), String> {
    Err("Windows에서만 열 수 있어요".into())
  }

  pub fn app_paths(_exe: &str) -> Vec<PathBuf> {
    Vec::new()
  }
}

// ── 테스트 ─────────────────────────────────────────────────
// 테스트에서는 브라우저를 열지 않는다. 주소를 거르는 것과 경로를 만드는 것만 본다.

#[cfg(test)]
mod tests {
  use super::*;

  const ALL: [Browser; 4] = [Browser::Default, Browser::Edge, Browser::Chrome, Browser::Whale];

  #[test]
  fn 웹_주소가_아니면_열지_않는다() {
    for url in ["javascript:alert(1)", "file:///c:/x", "example.com", "", "   ", "chrome://settings", "ftp://example.com/a", r"C:\Windows\System32\cmd.exe", "https://exa mple.com", "https://example.com/\" --flag"] {
      for browser in ALL {
        assert_eq!(open(url, browser), Err(OpenError::NotWebUrl), "{url:?} {browser:?}");
      }
    }
  }

  #[test]
  fn 큰따옴표는_퍼센트_22로_바꾼다() {
    assert_eq!(address("https://example.com/a\"b\"c").as_deref(), Some("https://example.com/a%22b%22c"));
    assert_eq!(address("https://example.com/?q=\"--no-sandbox").as_deref(), Some("https://example.com/?q=%22--no-sandbox"));
    // 다른 글자는 그대로 둔다. 앞뒤 공백을 떼고 스킴만 소문자로 바꾼다 (`url::stored`).
    assert_eq!(address("  HTTPS://Example.com/한글?a=1&b=%20#x  ").as_deref(), Some("https://Example.com/한글?a=1&b=%20#x"));
    assert_eq!(address("javascript:alert(\"x\")"), None);
  }

  #[test]
  fn 잘_알려진_설치_경로를_만든다() {
    let bases = [PathBuf::from("pf"), PathBuf::from("pf86"), PathBuf::from("local")];
    let under = |base: &str, parts: [&str; 4]| parts.iter().fold(PathBuf::from(base), |path, part| path.join(part));

    assert_eq!(candidates(Browser::Chrome, &bases), ["pf", "pf86", "local"].map(|base| under(base, ["Google", "Chrome", "Application", "chrome.exe"])));
    assert_eq!(candidates(Browser::Edge, &bases), ["pf", "pf86", "local"].map(|base| under(base, ["Microsoft", "Edge", "Application", "msedge.exe"])));
    assert_eq!(candidates(Browser::Whale, &bases), ["pf", "pf86", "local"].map(|base| under(base, ["Naver", "Naver Whale", "Application", "whale.exe"])));
    assert_eq!(candidates(Browser::Default, &bases), Vec::<PathBuf>::new());
    assert_eq!(candidates(Browser::Chrome, &[]), Vec::<PathBuf>::new());
  }

  #[test]
  fn 레지스트리에_적힌_경로를_다듬고_가린다() {
    assert_eq!(registered_path(r#""C:\Program Files\Google\Chrome\Application\chrome.exe""#), Some(PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe")));
    assert_eq!(registered_path(r"  C:\a\msedge.exe "), Some(PathBuf::from(r"C:\a\msedge.exe")));
    assert_eq!(registered_path(""), None);
    assert_eq!(registered_path("\"\""), None);

    assert!(registered_path_fits(Path::new(r"C:\a\Chrome.EXE"), "chrome.exe"));
    // 다른 실행파일이나 전체 경로가 아닌 것은 믿지 않는다.
    assert!(!registered_path_fits(Path::new(r"C:\a\cmd.exe"), "chrome.exe"));
    assert!(!registered_path_fits(Path::new("chrome.exe"), "chrome.exe"));
    assert!(!registered_path_fits(Path::new(r"..\chrome.exe"), "chrome.exe"));
  }

  #[test]
  fn 기본_브라우저는_실행파일을_찾지_않는다() {
    assert_eq!(find_browser(Browser::Default), None);
  }

  #[test]
  fn 찾은_브라우저는_실제로_있는_그_실행파일이다() {
    // 이 PC에 깔려 있는 것만 본다. 없으면 `None`이면 된다.
    for browser in [Browser::Edge, Browser::Chrome, Browser::Whale] {
      if let Some(exe) = find_browser(browser) {
        assert!(exe.is_file(), "{}", exe.display());
        assert!(registered_path_fits(&exe, install(browser).unwrap().exe), "{}", exe.display());
      }
    }
  }
}

#[cfg(all(test, windows))]
mod registry_tests {
  use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

  use super::imp::{app_paths, registry_string};

  const WINDOWS_NT: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";

  #[test]
  fn 레지스트리의_문자열을_읽는다() {
    // 어느 Windows에나 있는 값: Windows 폴더.
    let root = registry_string(HKEY_LOCAL_MACHINE, WINDOWS_NT, Some("SystemRoot")).unwrap();
    assert!(std::path::Path::new(&root).is_dir(), "{root}");
  }

  #[test]
  fn 환경_변수가_든_값은_펴서_읽는다() {
    // 사용자 폴더가 모이는 곳. `%SystemDrive%\Users` 꼴로 적혀 있다 (REG_EXPAND_SZ).
    let profiles = registry_string(HKEY_LOCAL_MACHINE, &format!(r"{WINDOWS_NT}\ProfileList"), Some("ProfilesDirectory")).unwrap();
    assert!(!profiles.contains('%'), "{profiles}");
    assert!(std::path::Path::new(&profiles).is_dir(), "{profiles}");
  }

  #[test]
  fn 없는_키와_문자열이_아닌_값은_없다고_한다() {
    assert_eq!(registry_string(HKEY_CURRENT_USER, r"SOFTWARE\seolhap-없는-키", None), None);
    assert_eq!(registry_string(HKEY_LOCAL_MACHINE, WINDOWS_NT, Some("seolhap-없는-값")), None);
    // 숫자(REG_DWORD) 값은 문자열이 아니다.
    assert_eq!(registry_string(HKEY_LOCAL_MACHINE, WINDOWS_NT, Some("InstallDate")), None);
    assert!(app_paths("seolhap-없는-브라우저.exe").is_empty());
  }
}
