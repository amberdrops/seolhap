//! 서랍에 놓인 파일 해석 (docs/01-requirements.md "앱 서랍", docs/03-architecture.md 6절).
//!
//! 놓인 파일이 서랍에 넣을 수 있는 실행파일인지 가리고, 넣을 내용(이름, 대상, 인자, 작업 폴더,
//! 아이콘을 뽑을 곳)을 만든다. 바로가기를 읽는 일은 `lnk.rs`가 하고, 여기서는 파일이 있는지만 본다.

use std::path::Path;

use super::lnk::{self, Shortcut};
use crate::library::ops::is_absolute_path;

/// 아이콘을 어디서 뽑을지. `icon::extract`에 넘긴다.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IconSource {
  /// 이 파일의 셸 아이콘 (exe 자신 등)
  File(String),
  /// 아이콘이 든 파일과 그 안의 번호 (바로가기가 아이콘을 따로 지정했을 때)
  Indexed { path: String, index: i32 },
}

/// 서랍에 넣을 수 있게 해석한 파일
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Resolved {
  /// 표시 이름: 놓인 파일의 이름에서 확장자를 뗀 것 ("한글 2022.lnk" → "한글 2022")
  pub name: String,
  /// 실행파일의 절대 경로
  pub target: String,
  pub args: String,
  /// 절대 경로 또는 빈 문자열
  pub working_dir: String,
  pub icon: IconSource,
}

/// 서랍에 넣을 수 없는 까닭
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Rejection {
  /// 파일이 없다
  Missing,
  /// 실행파일이 아니다 (폴더, 문서, 폴더나 문서를 가리키는 바로가기)
  NotExecutable,
  /// 웹 링크다 (`.url` 파일). 링크 서랍에 넣을 것
  Link { url: String, title: String },
  /// 대상 경로가 없는 바로가기 (스토어 앱 등)
  StoreApp,
  /// 바로가기를 읽지 못했다
  Unreadable,
}

/// 놓인 파일을 해석한다. 어느 스레드에서 불러도 된다.
pub fn resolve(path: &Path) -> Result<Resolved, Rejection> {
  let Ok(meta) = std::fs::metadata(path) else { return Err(Rejection::Missing) };
  if meta.is_dir() {
    return Err(Rejection::NotExecutable);
  }
  // 유니코드로 적을 수 없는 경로는 저장할 수 없다.
  let Some(text) = path.to_str() else { return Err(Rejection::NotExecutable) };
  let name = stem(path);

  match extension(text).as_str() {
    "lnk" => {
      let shortcut = lnk::read(path).map_err(|reason| {
        log::warn!("바로가기를 읽지 못했어요: {text}: {reason}");
        Rejection::Unreadable
      })?;
      from_shortcut(name, shortcut)
    }
    "url" => {
      let bytes = std::fs::read(path).map_err(|_| Rejection::NotExecutable)?;
      match url_in_shortcut(&decode(&bytes)) {
        Some(url) => Err(Rejection::Link { url, title: name }),
        None => Err(Rejection::NotExecutable),
      }
    }
    _ if is_executable_name(text) && is_absolute_path(text) => {
      Ok(Resolved { name, target: text.to_string(), args: String::new(), working_dir: String::new(), icon: IconSource::File(text.to_string()) })
    }
    _ => Err(Rejection::NotExecutable),
  }
}

/// 확장자가 exe, com, bat, cmd인가 (대소문자 무시).
pub fn is_executable_name(path: &str) -> bool {
  matches!(extension(path).as_str(), "exe" | "com" | "bat" | "cmd")
}

/// 바로가기의 아이콘을 뽑을 곳. 따로 지정한 아이콘 파일이 있으면 그것, 없거나 사라졌으면 대상 파일.
pub(super) fn shortcut_icon(shortcut: &Shortcut) -> IconSource {
  if !shortcut.icon_path.is_empty() && Path::new(&shortcut.icon_path).is_file() {
    IconSource::Indexed { path: shortcut.icon_path.clone(), index: shortcut.icon_index }
  } else {
    IconSource::File(shortcut.target.clone())
  }
}

/// 읽은 바로가기가 서랍에 넣을 수 있는 것인지 가린다.
fn from_shortcut(name: String, shortcut: Shortcut) -> Result<Resolved, Rejection> {
  let target = shortcut.target.trim().to_string();
  if target.is_empty() {
    return Err(Rejection::StoreApp);
  }
  if !is_executable_name(&target) || !is_absolute_path(&target) {
    return Err(Rejection::NotExecutable);
  }
  match std::fs::metadata(&target) {
    Err(_) => return Err(Rejection::Missing),
    Ok(meta) if meta.is_dir() => return Err(Rejection::NotExecutable),
    Ok(_) => {}
  }

  // 작업 폴더를 따옴표로 싸서 적어 둔 바로가기가 있다.
  let working_dir = shortcut.working_dir.trim().trim_matches('"').trim();
  let working_dir = if is_absolute_path(working_dir) { working_dir.to_string() } else { String::new() };
  let shortcut = Shortcut { target, ..shortcut };
  let icon = shortcut_icon(&shortcut);
  Ok(Resolved { name, target: shortcut.target, args: shortcut.args, working_dir, icon })
}

/// 파일 이름에서 확장자를 뗀 것.
fn stem(path: &Path) -> String {
  path.file_stem().map(|s| s.to_string_lossy().trim().to_string()).unwrap_or_default()
}

/// 소문자로 바꾼 확장자. 없으면 빈 문자열. `/`와 `\`를 모두 경로 구분자로 본다.
fn extension(path: &str) -> String {
  let file = path.rsplit(['\\', '/']).next().unwrap_or(path);
  match file.rsplit_once('.') {
    Some((before, ext)) if !before.is_empty() => ext.to_lowercase(),
    _ => String::new(),
  }
}

// ── .url 파일 ──────────────────────────────────────────────

/// `.url` 파일의 내용을 글로 바꾼다. UTF-16(BOM 있음)과 UTF-8을 알아보고,
/// 그 밖의 인코딩(ANSI)은 깨진 글자를 감수한다. 주소는 대개 ASCII라 지장이 없다.
fn decode(bytes: &[u8]) -> String {
  let utf16 = |pairs: &[u8], read: fn([u8; 2]) -> u16| {
    let units: Vec<u16> = pairs.chunks_exact(2).map(|pair| read([pair[0], pair[1]])).collect();
    String::from_utf16_lossy(&units)
  };
  match bytes {
    [0xFF, 0xFE, rest @ ..] => utf16(rest, u16::from_le_bytes),
    [0xFE, 0xFF, rest @ ..] => utf16(rest, u16::from_be_bytes),
    [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
    _ => String::from_utf8_lossy(bytes).into_owned(),
  }
}

/// `.url` 파일(INI 형식)의 `[InternetShortcut]` 아래 `URL=` 값. 웹 주소(http, https)일 때만 돌려준다.
fn url_in_shortcut(text: &str) -> Option<String> {
  let mut in_section = false;
  for line in text.lines() {
    let line = line.trim();
    if line.starts_with('[') {
      in_section = line.eq_ignore_ascii_case("[InternetShortcut]");
      continue;
    }
    if !in_section {
      continue;
    }
    let Some((key, value)) = line.split_once('=') else { continue };
    if key.trim().eq_ignore_ascii_case("URL") {
      let url = value.trim();
      let lower = url.to_ascii_lowercase();
      let is_web = lower.starts_with("http://") || lower.starts_with("https://");
      return is_web.then(|| url.to_string());
    }
  }
  None
}

// ── 테스트 ─────────────────────────────────────────────────

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn 실행파일_확장자를_가린다() {
    for yes in [r"C:\a\b.exe", r"C:\a\B.EXE", "x.com", "x.Bat", r"\\server\share\run.cmd", "C:/a/b.exe", r"C:\a.b\c.d.exe"] {
      assert!(is_executable_name(yes), "{yes}");
    }
    for no in ["", "exe", ".exe", r"C:\a\b.lnk", r"C:\a\b.txt", r"C:\a\b.exe.txt", r"C:\a.exe\b", r"C:\a\b.exe\", "b.msi", "b.ps1", "b.exe "] {
      assert!(!is_executable_name(no), "{no}");
    }
  }

  #[test]
  fn 이름은_파일_이름에서_확장자를_뗀_것이다() {
    assert_eq!(stem(Path::new("한글 2022.lnk")), "한글 2022");
    assert_eq!(stem(Path::new("a/b/Visual Studio Code.lnk")), "Visual Studio Code");
    assert_eq!(stem(Path::new("v1.2.exe")), "v1.2");
    assert_eq!(stem(Path::new("이름만")), "이름만");
  }

  #[test]
  fn url_파일에서_주소를_읽는다() {
    let text = "[{000214A0-0000-0000-C000-000000000046}]\r\nProp3=19,11\r\n[InternetShortcut]\r\nIDList=\r\nURL=https://example.com/a?b=c&d=e\r\nIconIndex=0\r\n";
    assert_eq!(url_in_shortcut(text).as_deref(), Some("https://example.com/a?b=c&d=e"));
    // 대소문자와 공백
    assert_eq!(url_in_shortcut("[internetshortcut]\n url = HTTP://Example.com/ \n").as_deref(), Some("HTTP://Example.com/"));
  }

  #[test]
  fn 웹_주소가_아니면_받지_않는다() {
    assert_eq!(url_in_shortcut("[InternetShortcut]\nURL=file:///C:/a.txt\n"), None);
    assert_eq!(url_in_shortcut("[InternetShortcut]\nURL=steam://rungameid/1\n"), None);
    assert_eq!(url_in_shortcut("[InternetShortcut]\nURL=\n"), None);
    // 다른 구역의 URL은 보지 않는다
    assert_eq!(url_in_shortcut("[Other]\nURL=https://example.com\n"), None);
    assert_eq!(url_in_shortcut("URL=https://example.com\n"), None);
    assert_eq!(url_in_shortcut("[InternetShortcut]\n[Other]\nURL=https://example.com\n"), None);
    assert_eq!(url_in_shortcut(""), None);
  }

  #[test]
  fn 인코딩을_알아본다() {
    let text = "[InternetShortcut]\r\nURL=https://example.com/한글\r\n";
    let utf8_bom: Vec<u8> = [0xEF, 0xBB, 0xBF].into_iter().chain(text.bytes()).collect();
    let utf16_le: Vec<u8> = [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect();
    let utf16_be: Vec<u8> = [0xFE, 0xFF].into_iter().chain(text.encode_utf16().flat_map(u16::to_be_bytes)).collect();
    for bytes in [text.as_bytes().to_vec(), utf8_bom, utf16_le, utf16_be] {
      assert_eq!(decode(&bytes), text);
    }
    // 깨진 글자가 있어도 주소는 읽힌다 (CP949로 적힌 다른 줄)
    let ansi = [b"[InternetShortcut]\r\nTitle=".as_slice(), &[0xC7, 0xD1, 0xB1, 0xDB], b"\r\nURL=http://example.com\r\n"].concat();
    assert_eq!(url_in_shortcut(&decode(&ansi)).as_deref(), Some("http://example.com"));
  }

  #[test]
  fn 바로가기를_가린다() {
    let shortcut = |target: &str| Shortcut { target: target.into(), ..Shortcut::default() };
    assert_eq!(from_shortcut("앱".into(), shortcut("")), Err(Rejection::StoreApp));
    assert_eq!(from_shortcut("앱".into(), shortcut("   ")), Err(Rejection::StoreApp));
    assert_eq!(from_shortcut("앱".into(), shortcut(r"C:\문서\보고서.hwp")), Err(Rejection::NotExecutable));
    assert_eq!(from_shortcut("앱".into(), shortcut(r"app.exe")), Err(Rejection::NotExecutable));
    assert_eq!(from_shortcut("앱".into(), shortcut(r"Z:\seolhap-없는-폴더\app.exe")), Err(Rejection::Missing));
  }
}

#[cfg(all(test, windows))]
mod shell_tests {
  use super::*;
  use crate::apps::lnk::testing::create_shortcut;
  use crate::storage::testing::TempDir;

  const NOTEPAD: &str = r"C:\Windows\System32\notepad.exe";

  #[test]
  fn 실행파일은_그대로_넣는다() {
    let got = resolve(Path::new(NOTEPAD)).unwrap();
    assert_eq!(
      got,
      Resolved { name: "notepad".into(), target: NOTEPAD.into(), args: String::new(), working_dir: String::new(), icon: IconSource::File(NOTEPAD.into()) }
    );
  }

  #[test]
  fn 바로가기는_대상과_인자와_작업_폴더를_넣는다() {
    let tmp = TempDir::new("resolve-lnk");
    let lnk = tmp.path().join("한글 2022.lnk");
    let dir = tmp.path().to_string_lossy().to_string();
    create_shortcut(&lnk, NOTEPAD, "/A 메모.txt", &dir, "");

    let got = resolve(&lnk).unwrap();
    assert_eq!(got.name, "한글 2022");
    assert!(got.target.eq_ignore_ascii_case(NOTEPAD), "{}", got.target);
    assert_eq!(got.args, "/A 메모.txt");
    assert_eq!(got.working_dir, dir);
    assert_eq!(got.icon, IconSource::File(got.target.clone()));
  }

  #[test]
  fn 아이콘을_따로_지정한_바로가기는_그_아이콘을_쓴다() {
    let tmp = TempDir::new("resolve-icon");
    let lnk = tmp.path().join("icon.lnk");
    create_shortcut(&lnk, NOTEPAD, "", "", r"C:\Windows\System32\shell32.dll,3");

    let got = resolve(&lnk).unwrap();
    assert_eq!(got.working_dir, "");
    match got.icon {
      IconSource::Indexed { path, index } => {
        assert!(path.eq_ignore_ascii_case(r"C:\Windows\System32\shell32.dll"), "{path}");
        assert_eq!(index, 3);
      }
      other => panic!("아이콘 위치가 아니에요: {other:?}"),
    }
  }

  #[test]
  fn 사라진_아이콘_파일_대신_대상의_아이콘을_쓴다() {
    let tmp = TempDir::new("resolve-icon-gone");
    let lnk = tmp.path().join("gone.lnk");
    let icon = tmp.path().join("없는 아이콘.ico");
    create_shortcut(&lnk, NOTEPAD, "", "", &format!("{},0", icon.display()));

    let got = resolve(&lnk).unwrap();
    assert_eq!(got.icon, IconSource::File(got.target.clone()));
  }

  #[test]
  fn 폴더와_문서는_넣지_않는다() {
    let tmp = TempDir::new("resolve-not-exe");
    assert_eq!(resolve(tmp.path()), Err(Rejection::NotExecutable));

    let text = tmp.path().join("메모.txt");
    std::fs::write(&text, "메모").unwrap();
    assert_eq!(resolve(&text), Err(Rejection::NotExecutable));

    let to_folder = tmp.path().join("폴더로.lnk");
    create_shortcut(&to_folder, &tmp.path().to_string_lossy(), "", "", "");
    assert_eq!(resolve(&to_folder), Err(Rejection::NotExecutable));

    let to_text = tmp.path().join("문서로.lnk");
    create_shortcut(&to_text, &text.to_string_lossy(), "", "", "");
    assert_eq!(resolve(&to_text), Err(Rejection::NotExecutable));
  }

  #[test]
  fn 없는_것은_없다고_한다() {
    let tmp = TempDir::new("resolve-missing");
    assert_eq!(resolve(&tmp.path().join("없음.exe")), Err(Rejection::Missing));
    assert_eq!(resolve(&tmp.path().join("없음.lnk")), Err(Rejection::Missing));

    // 대상이 사라진 바로가기
    let exe = tmp.path().join("곧 사라짐.exe");
    std::fs::copy(r"C:\Windows\System32\whoami.exe", &exe).unwrap();
    let lnk = tmp.path().join("사라진 대상.lnk");
    create_shortcut(&lnk, &exe.to_string_lossy(), "", "", "");
    assert!(resolve(&lnk).is_ok());
    std::fs::remove_file(&exe).unwrap();
    assert_eq!(resolve(&lnk), Err(Rejection::Missing));
  }

  #[test]
  fn 읽지_못한_바로가기는_따로_알린다() {
    let tmp = TempDir::new("resolve-unreadable");
    let fake = tmp.path().join("가짜.lnk");
    std::fs::write(&fake, "바로가기가 아니에요").unwrap();
    assert_eq!(resolve(&fake), Err(Rejection::Unreadable));
  }

  #[test]
  fn url_파일은_링크로_알린다() {
    let tmp = TempDir::new("resolve-url");
    let web = tmp.path().join("국가법령정보센터.url");
    std::fs::write(&web, "[InternetShortcut]\r\nURL=https://www.law.go.kr/\r\n").unwrap();
    assert_eq!(resolve(&web), Err(Rejection::Link { url: "https://www.law.go.kr/".into(), title: "국가법령정보센터".into() }));

    let other = tmp.path().join("게임.url");
    std::fs::write(&other, "[InternetShortcut]\r\nURL=steam://rungameid/1\r\n").unwrap();
    assert_eq!(resolve(&other), Err(Rejection::NotExecutable));
  }
}
