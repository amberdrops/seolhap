//! `.lnk`(바로가기) 해석 (docs/03-architecture.md 6절).
//!
//! COM `IShellLinkW` + `IPersistFile`로 읽는다. 사라진 대상을 찾아 주는 `Resolve`는 부르지 않는다
//! (창이 뜨고 오래 걸린다). 읽은 값만 돌려주고, 대상이 실제로 있는지는 `resolve.rs`가 본다.
//!
//! 셸을 부르는 다른 파일(`icon.rs`, `launch.rs`)이 함께 쓰는 도우미도 여기에 있다:
//! COM 스레드(`with_com`)와 넓은 문자열 변환.

use std::path::Path;

/// `.lnk`에서 읽은 내용. 환경 변수(%ProgramFiles% 등)는 펴서 돌려준다.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Shortcut {
  /// 대상 경로. 없으면 빈 문자열 (스토어 앱처럼 경로가 없는 바로가기)
  pub target: String,
  pub args: String,
  /// 없으면 빈 문자열
  pub working_dir: String,
  /// 아이콘 위치. 없으면 빈 문자열
  pub icon_path: String,
  pub icon_index: i32,
}

/// 바로가기를 읽는다. 어느 스레드에서 불러도 된다. `Err`는 로그용 설명이다.
pub fn read(path: &Path) -> Result<Shortcut, String> {
  imp::read(path)
}

// ── 셸 호출이 함께 쓰는 도우미 ─────────────────────────────

/// COM이 필요한 일을 새 스레드에서 하고 끝날 때까지 기다린다.
///
/// 부르는 쪽 스레드(Tauri의 비동기 명령 스레드)가 COM을 어떻게 열어 두었는지 알 수 없어서,
/// 일마다 스레드를 따로 만들어 단일 스레드 아파트로 열고 닫는다. 스레드를 만들지 못했거나
/// COM을 열지 못했거나 일하다 죽으면 `None`.
///
/// `work`가 돌려주는 값에 COM 객체를 넣지 않는다 (COM을 닫은 뒤에 놓이게 된다).
#[cfg(windows)]
pub(crate) fn with_com<T: Send>(work: impl FnOnce() -> T + Send) -> Option<T> {
  use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};

  /// 일이 중간에 죽어도 COM을 닫는다.
  struct Apartment;
  impl Drop for Apartment {
    fn drop(&mut self) {
      unsafe { CoUninitialize() };
    }
  }

  std::thread::scope(|scope| {
    let thread = std::thread::Builder::new().name("seolhap-shell".into()).spawn_scoped(scope, || {
      // S_FALSE(이미 열려 있음)도 성공이다. 새 스레드라 다른 방식으로 열려 있을 일은 없다.
      if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_err() {
        return None;
      }
      let _apartment = Apartment;
      Some(work())
    });
    thread.ok()?.join().ok().flatten()
  })
}

/// Win32에 넘길 문자열 (UTF-16, 0으로 끝남).
#[cfg(windows)]
pub(crate) fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Win32가 채운 버퍼에서 첫 0 앞까지를 읽는다.
#[cfg(windows)]
pub(super) fn from_wide(buffer: &[u16]) -> String {
  let end = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
  String::from_utf16_lossy(&buffer[..end])
}

// ── Windows ────────────────────────────────────────────────

#[cfg(windows)]
mod imp {
  use std::os::windows::ffi::OsStrExt;
  use std::path::Path;

  use windows::Win32::System::ApplicationInstallationAndServicing::{INSTALLSTATE_LOCAL, MsiGetComponentPathW, MsiGetShortcutTargetW};
  use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile, STGM_READ};
  use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
  use windows::Win32::UI::Shell::{IShellLinkW, SLGP_RAWPATH, ShellLink};
  use windows::core::{Interface, PCWSTR, PWSTR};

  use super::{Shortcut, from_wide, wide, with_com};

  /// 경로와 인자를 받는 버퍼의 글자 수. 바로가기의 인자는 260자를 넘을 수 있다
  /// (Windows 명령줄의 한계가 32K쯤이다).
  const BUFFER: usize = 32 * 1024;

  /// MSI의 제품·기능·구성요소 코드는 38자다. 여유를 둔다.
  const MSI_CODE: usize = 40;

  pub fn read(path: &Path) -> Result<Shortcut, String> {
    let file: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    with_com(|| unsafe { load(&file) }).unwrap_or_else(|| Err("COM 스레드를 시작하지 못했어요".into()))
  }

  /// COM 스레드에서 부른다. `file`은 0으로 끝나는 `.lnk` 경로.
  unsafe fn load(file: &[u16]) -> Result<Shortcut, String> {
    let link: IShellLinkW =
      unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }.map_err(|e| format!("바로가기 해석기를 만들지 못했어요: {e}"))?;
    let persist: IPersistFile = link.cast().map_err(|e| format!("바로가기 해석기가 파일을 읽지 못해요: {e}"))?;
    unsafe { persist.Load(PCWSTR(file.as_ptr()), STGM_READ) }.map_err(|e| format!("바로가기 파일을 읽지 못했어요: {e}"))?;

    let mut buffer = vec![0u16; BUFFER];
    // 실패하면 버퍼에 무엇이 남았는지 믿을 수 없으니 빈 문자열로 본다.
    let mut field = |fill: &mut dyn FnMut(&mut [u16]) -> windows::core::Result<()>| {
      buffer[0] = 0;
      if fill(&mut buffer).is_ok() { from_wide(&buffer) } else { String::new() }
    };

    // 플래그 없이 부르면 환경 변수를 편 경로가 온다. 비어 있을 때만 날것(%windir%\… 꼴)을 받아 직접 편다.
    let mut target = field(&mut |b| unsafe { link.GetPath(b, std::ptr::null_mut(), 0) });
    if target.is_empty() {
      target = field(&mut |b| unsafe { link.GetPath(b, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32) });
    }
    let args = field(&mut |b| unsafe { link.GetArguments(b) });
    let working_dir = field(&mut |b| unsafe { link.GetWorkingDirectory(b) });
    let mut icon_index = 0i32;
    let icon_path = field(&mut |b| unsafe { link.GetIconLocation(b, &mut icon_index) });

    // MSI "광고" 바로가기(예전 Office 등)는 대상 자리에 아이콘만 든 파일이 들어 있다.
    // 설치 정보에서 진짜 실행파일을 찾는다.
    if let Some(advertised) = unsafe { msi_target(file, &mut buffer) } {
      target = advertised?;
    }

    Ok(Shortcut {
      target: expand(&target),
      args,
      working_dir: expand(&working_dir),
      icon_path: expand(&icon_path),
      icon_index: if icon_path.is_empty() { 0 } else { icon_index },
    })
  }

  /// MSI 광고 바로가기면 설치된 실행파일의 경로. 광고 바로가기가 아니면 `None`,
  /// 광고 바로가기인데 설치된 파일을 찾지 못하면 `Some(Err)`.
  ///
  /// 읽기만 한다. 설치나 복구를 시작하지 않는다 (그것은 `MsiProvideComponent`가 하는 일이다).
  unsafe fn msi_target(file: &[u16], buffer: &mut [u16]) -> Option<Result<String, String>> {
    let mut product = [0u16; MSI_CODE];
    let mut feature = [0u16; MSI_CODE];
    let mut component = [0u16; MSI_CODE];
    let found = unsafe {
      MsiGetShortcutTargetW(
        PCWSTR(file.as_ptr()),
        Some(PWSTR(product.as_mut_ptr())),
        Some(PWSTR(feature.as_mut_ptr())),
        Some(PWSTR(component.as_mut_ptr())),
      )
    };
    // 0(ERROR_SUCCESS)이 아니면 보통의 바로가기다.
    if found != 0 {
      return None;
    }

    buffer[0] = 0;
    let mut length = buffer.len() as u32;
    let state =
      unsafe { MsiGetComponentPathW(PCWSTR(product.as_ptr()), PCWSTR(component.as_ptr()), Some(PWSTR(buffer.as_mut_ptr())), Some(&mut length)) };
    let path = from_wide(buffer);
    // 구성요소의 열쇠가 파일이 아니라 레지스트리 값일 때는 "02:\SOFTWARE\…" 꼴이 온다.
    let is_file = crate::library::ops::is_absolute_path(&path) && Path::new(&path).is_file();
    Some(if state == INSTALLSTATE_LOCAL && is_file {
      Ok(path)
    } else {
      Err(format!("MSI 바로가기의 대상을 찾지 못했어요 (설치 상태 {})", state.0))
    })
  }

  /// 환경 변수(%이름%)를 편다. 이미 있는 경로이거나 펼 것이 없으면 그대로 둔다
  /// (이름에 %가 든 폴더를 건드리지 않으려고 먼저 있는지 본다).
  fn expand(text: &str) -> String {
    if !text.contains('%') || Path::new(text).exists() {
      return text.to_string();
    }
    let source = wide(text);
    let mut out = vec![0u16; BUFFER];
    // 돌려주는 값은 0을 포함한 글자 수. 0이면 실패, 버퍼보다 크면 모자란 것이다.
    let written = unsafe { ExpandEnvironmentStringsW(PCWSTR(source.as_ptr()), Some(&mut out)) } as usize;
    if written == 0 || written > out.len() { text.to_string() } else { from_wide(&out) }
  }
}

// ── 다른 OS ────────────────────────────────────────────────

#[cfg(not(windows))]
mod imp {
  use std::path::Path;

  use super::Shortcut;

  /// 바로가기는 Windows에만 있다. 빌드만 되게 한다.
  pub fn read(_path: &Path) -> Result<Shortcut, String> {
    Err("바로가기는 Windows에서만 읽을 수 있어요".into())
  }
}

// ── 테스트 ─────────────────────────────────────────────────

/// 진짜 셸로 바로가기를 만드는 테스트 도우미. `resolve.rs`와 `icon.rs`의 테스트도 쓴다.
#[cfg(all(test, windows))]
pub mod testing {
  use std::path::Path;
  use std::process::Command;

  /// PowerShell 문자열 안에 넣을 수 있게 작은따옴표를 겹친다.
  fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
  }

  /// `WScript.Shell`의 `CreateShortcut`으로 `.lnk`를 만든다. `icon`은 "경로,번호" 꼴이고 비우면 지정하지 않는다.
  pub fn create_shortcut(lnk: &Path, target: &str, args: &str, working_dir: &str, icon: &str) {
    let mut script = format!("$s = (New-Object -ComObject WScript.Shell).CreateShortcut({}); $s.TargetPath = {};", quoted(&lnk.to_string_lossy()), quoted(target));
    if !args.is_empty() {
      script.push_str(&format!(" $s.Arguments = {};", quoted(args)));
    }
    if !working_dir.is_empty() {
      script.push_str(&format!(" $s.WorkingDirectory = {};", quoted(working_dir)));
    }
    if !icon.is_empty() {
      script.push_str(&format!(" $s.IconLocation = {};", quoted(icon)));
    }
    script.push_str(" $s.Save()");

    // 스크립트에 한글 경로가 들어가므로 콘솔 코드 페이지를 타지 않게 UTF-16 base64로 넘긴다.
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let output = Command::new("powershell.exe")
      .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &base64(&utf16)])
      .output()
      .expect("PowerShell을 실행하지 못했어요");
    assert!(output.status.success(), "바로가기를 만들지 못했어요: {}", String::from_utf8_lossy(&output.stderr));
    assert!(lnk.is_file(), "바로가기 파일이 생기지 않았어요: {}", lnk.display());
  }

  fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
      let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
      for i in 0..4 {
        if i <= chunk.len() {
          out.push(TABLE[((n >> (18 - 6 * i)) & 63) as usize] as char);
        } else {
          out.push('=');
        }
      }
    }
    out
  }

  #[test]
  fn base64는_표준대로_만든다() {
    assert_eq!(base64(b""), "");
    assert_eq!(base64(b"f"), "Zg==");
    assert_eq!(base64(b"fo"), "Zm8=");
    assert_eq!(base64(b"foo"), "Zm9v");
    assert_eq!(base64(b"foobar"), "Zm9vYmFy");
  }
}

#[cfg(all(test, windows))]
mod tests {
  use super::testing::create_shortcut;
  use super::*;
  use crate::storage::testing::TempDir;

  const NOTEPAD: &str = r"C:\Windows\System32\notepad.exe";

  #[test]
  fn 대상과_인자와_작업_폴더를_읽는다() {
    let tmp = TempDir::new("lnk-read");
    let lnk = tmp.path().join("한글 메모장.lnk");
    let dir = tmp.path().to_string_lossy().to_string();
    create_shortcut(&lnk, NOTEPAD, "/A \"한글 문서.txt\"", &dir, "");

    let shortcut = read(&lnk).unwrap();
    assert!(shortcut.target.eq_ignore_ascii_case(NOTEPAD), "{}", shortcut.target);
    assert_eq!(shortcut.args, "/A \"한글 문서.txt\"");
    assert_eq!(shortcut.working_dir, dir);
    assert_eq!(shortcut.icon_path, "");
    assert_eq!(shortcut.icon_index, 0);
  }

  #[test]
  fn 환경_변수를_편_경로를_돌려준다() {
    let tmp = TempDir::new("lnk-env");
    let lnk = tmp.path().join("env.lnk");
    create_shortcut(&lnk, r"%windir%\System32\notepad.exe", "", "%TEMP%", r"%SystemRoot%\System32\shell32.dll,3");

    let shortcut = read(&lnk).unwrap();
    assert!(!shortcut.target.contains('%'), "{}", shortcut.target);
    assert!(shortcut.target.eq_ignore_ascii_case(NOTEPAD), "{}", shortcut.target);
    assert!(!shortcut.working_dir.contains('%'), "{}", shortcut.working_dir);
    assert!(Path::new(&shortcut.working_dir).is_dir(), "{}", shortcut.working_dir);
    assert!(!shortcut.icon_path.contains('%'), "{}", shortcut.icon_path);
    assert!(shortcut.icon_path.to_lowercase().ends_with(r"\system32\shell32.dll"), "{}", shortcut.icon_path);
    assert_eq!(shortcut.icon_index, 3);
  }

  #[test]
  fn 긴_인자도_잘리지_않는다() {
    let tmp = TempDir::new("lnk-long");
    let lnk = tmp.path().join("long.lnk");
    let args = format!("--first {} --last", "가나다라마바사아자차".repeat(60));
    assert!(args.chars().count() > 600);
    create_shortcut(&lnk, NOTEPAD, &args, "", "");

    assert_eq!(read(&lnk).unwrap().args, args);
  }

  #[test]
  fn 바로가기가_아닌_파일은_읽지_못한다() {
    let tmp = TempDir::new("lnk-bad");
    let fake = tmp.path().join("fake.lnk");
    std::fs::write(&fake, "바로가기가 아니에요").unwrap();
    assert!(read(&fake).is_err());
    assert!(read(&tmp.path().join("없음.lnk")).is_err());
  }

  #[test]
  fn 여러_스레드에서_함께_불러도_된다() {
    let tmp = TempDir::new("lnk-threads");
    let lnk = tmp.path().join("t.lnk");
    create_shortcut(&lnk, NOTEPAD, "x", "", "");

    std::thread::scope(|scope| {
      for _ in 0..4 {
        scope.spawn(|| {
          for _ in 0..5 {
            assert_eq!(read(&lnk).unwrap().args, "x");
          }
        });
      }
    });
  }
}
