//! 실행과 파일 위치 열기 (docs/03-architecture.md 6절).
//!
//! 실행은 `ShellExecuteExW`로 한다. 셸이 띄우는 오류 창은 막고(`SEE_MASK_FLAG_NO_UI`),
//! 오류 번호를 `LaunchError`로 갈라 돌려준다. 무엇을 보여 줄지는 부른 쪽이 정한다.
//! 관리자 권한이 필요한 프로그램은 Windows가 권한 요청 창(UAC)을 띄운다. 우리는 권한을 올리지 않는다.

use std::path::{Path, PathBuf};

use crate::library::ops::is_absolute_path;

#[derive(Debug, PartialEq, Eq)]
pub enum LaunchError {
  /// 대상 파일이 없다 (ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, 또는 미리 확인해서 없음)
  Missing,
  /// 접근 거부
  Denied,
  /// 사용자가 관리자 권한 요청(UAC)을 취소
  Cancelled,
  /// 그 밖. 로그용 설명 (오류 번호 포함)
  Other(String),
}

/// 실행한다. `working_dir`이 비어 있으면 대상 파일의 폴더에서 실행한다.
/// 어느 스레드에서 불러도 된다. 프로그램이 끝나기를 기다리지 않는다.
pub fn launch(target: &str, args: &str, working_dir: &str) -> Result<(), LaunchError> {
  if !is_absolute_path(target) {
    return Err(LaunchError::Other(format!("전체 경로가 아니라서 실행하지 않았어요: {target}")));
  }
  match std::fs::metadata(target) {
    Ok(meta) if meta.is_dir() => return Err(LaunchError::Other(format!("폴더라서 실행하지 않았어요: {target}"))),
    Ok(_) => {}
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(LaunchError::Missing),
    // 읽을 권한이 없는 것 등은 셸에 맡겨 오류 번호를 받는다.
    Err(_) => {}
  }
  imp::execute(target, args, &start_dir(target, working_dir))
}

/// 탐색기에서 파일이 있는 폴더를 열고 그 파일을 고른다. 파일이 없으면 가장 가까운 있는 상위 폴더를 연다.
/// 그것도 없으면 Err. 어느 스레드에서 불러도 된다.
pub fn reveal(path: &str) -> Result<(), String> {
  if !is_absolute_path(path) {
    return Err(format!("전체 경로가 아니라서 열지 않았어요: {path}"));
  }
  let file = Path::new(path);
  if file.exists() && imp::select_in_folder(path) {
    return Ok(());
  }
  // 파일이 없거나 고르지 못했다. 폴더만 연다.
  let folder = nearest_folder(file).ok_or_else(|| format!("열 수 있는 폴더가 없어요: {path}"))?;
  imp::open_folder(&folder)
}

/// "파일 위치 열기"가 보여 줄 곳.
#[derive(Debug, PartialEq, Eq)]
pub enum Place {
  /// 이 파일이 있는 폴더를 열고 파일을 고른다
  File(String),
  /// 이 폴더를 연다
  Folder(String),
}

/// 스크립트를 대신 돌려 주는 프로그램들. 대상이 이런 것이면 사용자가 아는 "그 프로그램"은
/// 인자에 적힌 스크립트다 (예: `powershell.exe -File "…\Narumi.ps1"`로 된 바로가기).
const SCRIPT_HOSTS: [&str; 14] = [
  "powershell.exe",
  "pwsh.exe",
  "cmd.exe",
  "wscript.exe",
  "cscript.exe",
  "mshta.exe",
  "conhost.exe",
  "wt.exe",
  "python.exe",
  "pythonw.exe",
  "py.exe",
  "pyw.exe",
  "java.exe",
  "javaw.exe",
];

/// 앱의 "파일 위치"가 어디인지 정한다.
///
/// 보통은 대상 실행파일이다. 대상이 스크립트를 돌려 주는 프로그램(파워셸, cmd, 파이썬 등)이면
/// 인자에 전체 경로로 적힌 파일 가운데 실제로 있는 첫 번째 것이고, 그런 것이 없으면 작업 폴더다.
/// 둘 다 없으면 대상 실행파일로 돌아간다.
pub fn place_of(target: &str, args: &str, working_dir: &str) -> Place {
  let name = target.rsplit(['\\', '/']).next().unwrap_or(target).to_lowercase();
  if !SCRIPT_HOSTS.contains(&name.as_str()) {
    return Place::File(target.to_string());
  }
  if let Some(script) = paths_in(args).into_iter().find(|path| Path::new(path).is_file()) {
    return Place::File(script);
  }
  let dir = working_dir.trim();
  if is_absolute_path(dir) && Path::new(dir).is_dir() {
    return Place::Folder(dir.to_string());
  }
  Place::File(target.to_string())
}

/// 인자에서 전체 경로로 보이는 것들, 적힌 순서대로. 실제로 있는 파일인지는 부른 쪽이 본다
/// (경로가 아닌 긴 토막이 섞여 나올 수 있다). 따옴표로 싼 것은 그 안을 통째로, 나머지는 빈칸으로 끊어 본다.
/// `--script=C:\x\run.py`처럼 `=` 뒤에 붙여 적은 것도 본다. 따옴표 없이 빈칸이 든 경로는 알아보지 못한다.
fn paths_in(args: &str) -> Vec<String> {
  let mut words: Vec<&str> = Vec::new();
  for (i, piece) in args.split('"').enumerate() {
    // 따옴표 사이의 토막은 통째로 본다. 따옴표를 겹쳐 쓰면(cmd /c ""경로" 인자") 안팎이 뒤바뀌므로
    // 밖으로 보이는 토막도 통째로 한 번 보고, 빈칸으로 끊어서도 본다.
    words.push(piece.trim());
    if i % 2 == 0 && piece.trim().contains(char::is_whitespace) {
      words.extend(piece.split_whitespace());
    }
  }
  words
    .into_iter()
    .filter_map(|word| {
      if is_absolute_path(word) {
        Some(word)
      } else {
        word.split_once('=').map(|(_, value)| value).filter(|value| is_absolute_path(value))
      }
    })
    .map(str::to_string)
    .collect()
}

/// 앱의 파일 위치를 탐색기로 연다 (`place_of`가 정한 곳). 어느 스레드에서 불러도 된다.
pub fn reveal_app(target: &str, args: &str, working_dir: &str) -> Result<(), String> {
  match place_of(target, args, working_dir) {
    Place::File(path) => reveal(&path),
    Place::Folder(dir) => imp::open_folder(Path::new(&dir)),
  }
}

/// 폴더를 탐색기로 연다 (설정 창의 "데이터 폴더 열기").
pub fn open_folder(folder: &Path) -> Result<(), String> {
  imp::open_folder(folder)
}

/// 실행할 때 쓸 작업 폴더. 적어 둔 폴더가 없거나 사라졌으면 대상 파일의 폴더다.
fn start_dir(target: &str, working_dir: &str) -> String {
  let wanted = working_dir.trim();
  if is_absolute_path(wanted) && Path::new(wanted).is_dir() {
    return wanted.to_string();
  }
  Path::new(target).parent().map(|dir| dir.to_string_lossy().into_owned()).unwrap_or_default()
}

/// 이 경로의 상위 폴더 가운데 실제로 있는 가장 가까운 것.
fn nearest_folder(path: &Path) -> Option<PathBuf> {
  path.ancestors().skip(1).find(|dir| !dir.as_os_str().is_empty() && dir.is_dir()).map(Path::to_path_buf)
}

/// Win32 오류 번호를 가른다.
fn classify(code: u32) -> LaunchError {
  match code {
    // ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND
    2 | 3 => LaunchError::Missing,
    // ERROR_ACCESS_DENIED
    5 => LaunchError::Denied,
    // ERROR_CANCELLED
    1223 => LaunchError::Cancelled,
    other => LaunchError::Other(format!("실행하지 못했어요 (오류 {other})")),
  }
}

// ── Windows ────────────────────────────────────────────────

#[cfg(windows)]
mod imp {
  use std::path::Path;
  use std::process::Command;

  use windows::Win32::Foundation::WIN32_ERROR;
  use windows::Win32::UI::Shell::{ILCreateFromPathW, ILFree, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, SHOpenFolderAndSelectItems, ShellExecuteExW};
  use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
  use windows::core::PCWSTR;

  use super::super::lnk::{wide, with_com};
  use super::{LaunchError, classify};

  pub fn execute(target: &str, args: &str, dir: &str) -> Result<(), LaunchError> {
    let (file, parameters, directory) = (wide(target), wide(args), wide(dir));
    let optional = |text: &[u16]| if text.len() > 1 { PCWSTR(text.as_ptr()) } else { PCWSTR::null() };

    // 셸 확장이 COM을 쓰므로 COM 스레드에서 부른다.
    with_com(|| {
      let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        // NO_UI: 실패해도 셸이 오류 창을 띄우지 않는다.
        // NOASYNC: 부른 스레드가 곧 끝나므로 실행이 시작될 때까지 여기서 기다린다.
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: optional(&parameters),
        lpDirectory: optional(&directory),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
      };
      unsafe { ShellExecuteExW(&mut info) }.map_err(|error| match WIN32_ERROR::from_error(&error) {
        Some(code) => classify(code.0),
        None => LaunchError::Other(format!("실행하지 못했어요 ({error})")),
      })
    })
    .unwrap_or_else(|| Err(LaunchError::Other("COM 스레드를 시작하지 못했어요".into())))
  }

  /// 탐색기에서 폴더를 열고 이 파일을 고른다. 이미 열린 폴더 창이 있으면 그 창을 쓴다.
  pub fn select_in_folder(path: &str) -> bool {
    let path = wide(path);
    with_com(|| unsafe {
      let item = ILCreateFromPathW(PCWSTR(path.as_ptr()));
      if item.is_null() {
        return false;
      }
      // 고를 항목 목록을 비우면 `item` 자신을 그 상위 폴더에서 고른다.
      let opened = SHOpenFolderAndSelectItems(item, None, 0).is_ok();
      ILFree(Some(item));
      opened
    })
    .unwrap_or(false)
  }

  /// 탐색기로 폴더를 연다.
  pub fn open_folder(folder: &Path) -> Result<(), String> {
    // PATH에서 찾지 않고 Windows 폴더의 탐색기를 쓴다.
    let explorer = std::env::var_os("SystemRoot").map(|root| Path::new(&root).join("explorer.exe")).unwrap_or_else(|| "explorer.exe".into());
    Command::new(explorer).arg(folder).spawn().map(|_| ()).map_err(|e| format!("탐색기를 열지 못했어요: {e}"))
  }
}

// ── 다른 OS ────────────────────────────────────────────────

#[cfg(not(windows))]
mod imp {
  use std::path::Path;

  use super::LaunchError;

  /// 지원 대상이 아니다. 빌드만 되게 한다.
  pub fn execute(_target: &str, _args: &str, _dir: &str) -> Result<(), LaunchError> {
    Err(LaunchError::Other("Windows에서만 실행할 수 있어요".into()))
  }

  pub fn select_in_folder(_path: &str) -> bool {
    false
  }

  pub fn open_folder(_folder: &Path) -> Result<(), String> {
    Err("Windows에서만 열 수 있어요".into())
  }
}

// ── 테스트 ─────────────────────────────────────────────────

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn 오류_번호를_가른다() {
    assert_eq!(classify(2), LaunchError::Missing);
    assert_eq!(classify(3), LaunchError::Missing);
    assert_eq!(classify(5), LaunchError::Denied);
    assert_eq!(classify(1223), LaunchError::Cancelled);
    assert_eq!(classify(1155), LaunchError::Other("실행하지 못했어요 (오류 1155)".into()));
  }

  #[test]
  fn 전체_경로가_아니면_실행하지_않는다() {
    for target in ["", "notepad.exe", r"System32\notepad.exe", "https://example.com"] {
      assert!(matches!(launch(target, "", ""), Err(LaunchError::Other(_))), "{target}");
    }
  }
}

#[cfg(all(test, windows))]
mod shell_tests {
  use std::time::{Duration, Instant};

  use super::*;
  use crate::storage::testing::TempDir;

  const CMD: &str = r"C:\Windows\System32\cmd.exe";

  /// 실행한 프로그램이 파일을 만들 때까지 기다렸다가 읽는다.
  fn wait_for(file: &Path) -> String {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(60) {
      // 다 적기 전에 읽지 않도록 내용이 있을 때만 받는다.
      if let Ok(bytes) = std::fs::read(file) {
        let text = String::from_utf8_lossy(&bytes).trim().to_string();
        if !text.is_empty() {
          return text;
        }
      }
      std::thread::sleep(Duration::from_millis(50));
    }
    panic!("프로그램이 파일을 만들지 않았어요: {}", file.display());
  }

  /// 실행한 프로그램이 끝나 폴더를 놓을 때까지 기다렸다가 지운다
  /// (프로그램이 살아 있는 동안에는 작업 폴더를 지울 수 없다).
  fn clean(tmp: TempDir) {
    let start = Instant::now();
    while std::fs::remove_dir_all(tmp.path()).is_err() && start.elapsed() < Duration::from_secs(10) {
      std::thread::sleep(Duration::from_millis(50));
    }
  }

  #[test]
  fn 없는_파일은_없다고_한다() {
    let tmp = TempDir::new("launch-missing");
    let missing = tmp.path().join("없음.exe");
    assert_eq!(launch(&missing.to_string_lossy(), "", ""), Err(LaunchError::Missing));
    assert_eq!(launch(r"C:\seolhap-없는-폴더\없음.exe", "--x", r"C:\Windows"), Err(LaunchError::Missing));
  }

  #[test]
  fn 폴더는_실행하지_않는다() {
    let tmp = TempDir::new("launch-folder");
    assert!(matches!(launch(&tmp.path().to_string_lossy(), "", ""), Err(LaunchError::Other(_))));
  }

  #[test]
  fn 인자와_작업_폴더를_넘겨_실행한다() {
    let tmp = TempDir::new("launch-run");
    let dir = tmp.path().join("작업 폴더");
    std::fs::create_dir_all(&dir).unwrap();

    // 인자가 넘어가면 파일이 생기고, 작업 폴더에서 실행되면 상대 경로로 적은 그 파일이 작업 폴더 안에 생긴다.
    assert_eq!(launch(CMD, "/c echo with-args> where.txt", &dir.to_string_lossy()), Ok(()));
    assert_eq!(wait_for(&dir.join("where.txt")), "with-args");
    clean(tmp);
  }

  #[test]
  fn 작업_폴더를_비우면_대상의_폴더에서_실행한다() {
    let tmp = TempDir::new("launch-default-dir");
    let script = tmp.path().join("실행.cmd");
    std::fs::write(&script, "@echo off\r\necho ran> ran.txt\r\n").unwrap();

    assert_eq!(launch(&script.to_string_lossy(), "", ""), Ok(()));
    assert_eq!(wait_for(&tmp.path().join("ran.txt")), "ran");
    clean(tmp);
  }

  #[test]
  fn 작업_폴더가_사라졌으면_대상의_폴더로_대신한다() {
    let tmp = TempDir::new("launch-dir-gone");
    let here = tmp.path().to_string_lossy().to_string();
    let target = tmp.path().join("앱.exe").to_string_lossy().to_string();

    assert_eq!(start_dir(&target, ""), here);
    assert_eq!(start_dir(&target, &tmp.path().join("없는 폴더").to_string_lossy()), here);
    assert_eq!(start_dir(&target, "상대 경로"), here);
    assert_eq!(start_dir(&target, r"C:\Windows"), r"C:\Windows");
  }

  #[test]
  fn 파일_위치는_보통_대상_실행파일이다() {
    let tmp = TempDir::new("place-plain");
    let doc = tmp.path().join("문서.txt");
    std::fs::write(&doc, "x").unwrap();
    let app = r"C:\Program Files\App\app.exe";
    // 인자에 있는 파일이 있어도, 대상이 보통 프로그램이면 그 프로그램의 위치다.
    assert_eq!(place_of(app, &format!("\"{}\"", doc.display()), &tmp.path().to_string_lossy()), Place::File(app.into()));
    assert_eq!(place_of(app, "", ""), Place::File(app.into()));
  }

  #[test]
  fn 스크립트를_돌려_주는_프로그램이면_파일_위치는_스크립트다() {
    let tmp = TempDir::new("place-script");
    let dir = tmp.path().join("나르미 프로그램");
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join("Narumi.ps1");
    std::fs::write(&script, "x").unwrap();
    let script = script.to_string_lossy().to_string();
    let work = dir.to_string_lossy().to_string();
    let powershell = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";

    // 파워셸로 스크립트를 돌리는 바로가기 (사용자가 겪은 꼴)
    let args = format!("-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"{script}\"");
    assert_eq!(place_of(powershell, &args, &work), Place::File(script.clone()));
    // 대소문자와 다른 프로그램들
    assert_eq!(place_of(r"C:\Windows\System32\CMD.EXE", &format!("/c \"\"{script}\" --quiet\""), ""), Place::File(script.clone()));
    assert_eq!(place_of(r"C:\Python\pythonw.exe", &format!("--script={script}"), ""), Place::File(script.clone()));
    // 앞에 적힌 경로가 없는 파일이면 건너뛰고, 실제로 있는 첫 번째 것을 쓴다.
    assert_eq!(place_of(powershell, &format!("-File C:\\없는곳\\a.ps1 \"{script}\""), ""), Place::File(script.clone()));

    // 스크립트를 찾지 못하면 작업 폴더, 그것도 없으면 대상 실행파일
    assert_eq!(place_of(powershell, "-Command Get-Date", &work), Place::Folder(work.clone()));
    assert_eq!(place_of(powershell, "-File C:\\없는곳\\a.ps1", &work), Place::Folder(work.clone()));
    assert_eq!(place_of(powershell, "-Command Get-Date", ""), Place::File(powershell.into()));
    assert_eq!(place_of(powershell, "", r"C:\seolhap-없는-폴더"), Place::File(powershell.into()));
    // 폴더를 가리키는 인자는 스크립트가 아니다.
    assert_eq!(place_of(powershell, &format!("-NoExit -Command cd \"{work}\""), ""), Place::File(powershell.into()));
  }

  #[test]
  fn 인자에서_전체_경로를_찾는다() {
    let found = paths_in(r#"-File "C:\a b\x.ps1" C:\y\z.txt --out=D:\o.log -v relative\p.txt"#);
    // 따옴표로 싼 것은 통째로, 밖의 것은 낱말로. (따옴표 밖의 토막 전체도 한 번 들어간다.)
    assert_eq!(found.first().map(String::as_str), Some(r"C:\a b\x.ps1"));
    assert!(found.iter().any(|path| path == r"C:\y\z.txt") && found.iter().any(|path| path == r"D:\o.log"), "{found:?}");
    assert!(!found.iter().any(|path| path.starts_with("relative") || path.starts_with('-')), "{found:?}");
    // 따옴표를 겹쳐 쓴 cmd의 꼴
    assert!(paths_in(r#"/c ""C:\a b\run.bat" --quiet""#).iter().any(|path| path == r"C:\a b\run.bat"));
    assert!(paths_in("").is_empty());
    assert!(paths_in("-NoProfile /c echo hi").is_empty());
  }

  #[test]
  fn 가장_가까운_있는_상위_폴더를_찾는다() {
    let tmp = TempDir::new("launch-nearest");
    let deep = tmp.path().join("없는 폴더").join("더 없는 폴더").join("앱.exe");
    assert_eq!(nearest_folder(&deep).as_deref(), Some(tmp.path()));
    assert_eq!(nearest_folder(&tmp.path().join("앱.exe")).as_deref(), Some(tmp.path()));
    // 드라이브가 없으면 열 폴더가 없다. (없는 드라이브 문자를 찾는다.)
    if let Some(letter) = ('D'..='Z').rev().find(|letter| !Path::new(&format!(r"{letter}:\")).exists()) {
      assert_eq!(nearest_folder(Path::new(&format!(r"{letter}:\없는 폴더\앱.exe"))), None);
    }
  }
}
