//! 데이터 폴더의 `icons/` (docs/04-data-model.md 7절).
//!
//! 아이콘 파일의 이름은 `<앞말>_<무작위 6자>.png`다. 항목의 id와 따로 짓는다. 아이콘을 바꾸거나
//! 다시 뽑을 때마다 새 이름이 되므로 창이 옛 그림을 기억해 두고 보여 주는 일이 없고,
//! 파일을 먼저 쓰고 나서 데이터에 넣을 수 있다.
//!
//! 폴더는 처음 아이콘을 저장할 때 만든다.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::library::model::{new_id, Library};
use crate::storage;

/// 갓 만든 파일은 정리하지 않는다. 아이콘 파일은 데이터에 넣기 직전에 먼저 쓰기 때문에,
/// 그 사이에 정리가 돌면 곧 쓰일 파일을 지우게 된다.
const FRESH: Duration = Duration::from_secs(60);

/// Tauri의 관리 상태로 둔다.
pub struct IconDir {
  root: PathBuf,
}

impl IconDir {
  pub fn new(root: PathBuf) -> IconDir {
    IconDir { root }
  }

  pub fn path(&self) -> &Path {
    &self.root
  }

  /// PNG를 새 이름으로 저장하고 파일 이름을 돌려준다. `prefix`는 `app`(뽑은 아이콘)이나
  /// `custom`(사용자가 지정한 아이콘)이다.
  pub fn save(&self, prefix: &str, png: &[u8]) -> io::Result<String> {
    let mut taken = HashSet::new();
    loop {
      let name = format!("{}.png", new_id(prefix, &mut taken));
      let path = self.root.join(&name);
      if !path.exists() {
        storage::write_atomic(&path, png)?;
        return Ok(name);
      }
    }
  }

  pub fn exists(&self, name: &str) -> bool {
    is_icon_name(name) && self.root.join(name).is_file()
  }

  /// 아이콘 파일 하나를 지운다. 이름이 아이콘 파일 꼴이 아니면 건드리지 않는다.
  pub fn remove(&self, name: &str) {
    if !is_icon_name(name) {
      return;
    }
    if let Err(error) = fs::remove_file(self.root.join(name)) {
      if error.kind() != io::ErrorKind::NotFound {
        log::warn!("아이콘 파일을 지우지 못했어요 ({name}): {error}");
      }
    }
  }

  /// 주인 없는 아이콘 파일을 지운다 (`used`에 없는 것). 지운 개수를 돌려준다.
  /// 아이콘 파일 꼴이 아닌 것과 갓 만든 것은 그대로 둔다.
  pub fn sweep(&self, used: &HashSet<String>) -> usize {
    self.sweep_at(used, SystemTime::now())
  }

  fn sweep_at(&self, used: &HashSet<String>, now: SystemTime) -> usize {
    let Ok(entries) = fs::read_dir(&self.root) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
      let Ok(name) = entry.file_name().into_string() else { continue };
      if !is_icon_name(name.trim_end_matches(".tmp")) || used.contains(&name) {
        continue;
      }
      let fresh = entry
        .metadata()
        .and_then(|meta| meta.modified())
        .is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age < FRESH));
      if !fresh && fs::remove_file(entry.path()).is_ok() {
        removed += 1;
      }
    }
    removed
  }
}

/// `app_`·`custom_`·`link_`로 시작하고 영문 소문자·숫자·밑줄로 된 `.png` 이름인가.
/// 창에서 온 이름을 그대로 경로에 붙이지 않기 위한 확인이기도 하다.
fn is_icon_name(name: &str) -> bool {
  let Some(stem) = name.strip_suffix(".png") else { return false };
  ["app_", "custom_", "link_"].iter().any(|prefix| stem.starts_with(prefix))
    && stem.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// 데이터가 쓰고 있는 아이콘 파일 이름 (앱과 링크 모두).
pub fn used_icons(library: &Library) -> HashSet<String> {
  let apps = library.apps.compartments.iter().flat_map(|c| &c.items).filter_map(|item| item.icon.clone());
  let links = library.links.categories.iter().flat_map(|c| &c.cards).filter_map(|card| card.icon.clone());
  apps.chain(links).collect()
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::storage::testing::TempDir;

  #[test]
  fn 저장하면_새_이름을_돌려주고_폴더를_만든다() {
    let tmp = TempDir::new("icons-save");
    let dir = IconDir::new(tmp.path().join("icons"));
    assert!(!dir.path().exists());

    let first = dir.save("app", b"png-1").unwrap();
    let second = dir.save("app", b"png-2").unwrap();
    let custom = dir.save("custom", b"png-3").unwrap();

    assert_ne!(first, second);
    assert!(first.starts_with("app_") && first.ends_with(".png") && first.len() == "app_abc123.png".len());
    assert!(custom.starts_with("custom_"));
    assert!(dir.exists(&first) && dir.exists(&custom));
    assert_eq!(fs::read(dir.path().join(&second)).unwrap(), b"png-2");
  }

  #[test]
  fn 아이콘_파일_꼴이_아닌_이름은_건드리지_않는다() {
    let tmp = TempDir::new("icons-remove");
    let dir = IconDir::new(tmp.path().join("icons"));
    let icon = dir.save("app", b"png").unwrap();
    let outside = tmp.path().join("library.json");
    fs::write(&outside, b"{}").unwrap();

    dir.remove("..\\library.json");
    dir.remove("../library.json");
    dir.remove("readme.png");
    assert!(outside.exists());
    assert!(!dir.exists("..\\library.json"));

    dir.remove(&icon);
    assert!(!dir.exists(&icon));
    dir.remove(&icon); // 없는 것을 지워도 괜찮다
  }

  #[test]
  fn 정리는_주인_없는_오래된_아이콘만_지운다() {
    let tmp = TempDir::new("icons-sweep");
    let dir = IconDir::new(tmp.path().join("icons"));
    let used = dir.save("app", b"used").unwrap();
    let orphan = dir.save("app", b"orphan").unwrap();
    let custom = dir.save("custom", b"orphan").unwrap();
    fs::write(dir.path().join("app_abc123.png.tmp"), b"half").unwrap();
    fs::write(dir.path().join("메모.txt"), b"keep").unwrap();
    let keep: HashSet<String> = [used.clone()].into();

    // 갓 만든 파일은 주인이 없어도 둔다.
    assert_eq!(dir.sweep(&keep), 0);
    assert!(dir.exists(&orphan));

    // 시간이 지난 뒤에는 주인 없는 것과 쓰다 만 것을 지운다. 아이콘이 아닌 파일은 둔다.
    let later = SystemTime::now() + Duration::from_secs(120);
    assert_eq!(dir.sweep_at(&keep, later), 3);
    assert!(dir.exists(&used));
    assert!(!dir.exists(&orphan) && !dir.exists(&custom));
    assert!(!dir.path().join("app_abc123.png.tmp").exists());
    assert!(dir.path().join("메모.txt").exists());
  }

  #[test]
  fn 없는_폴더를_정리해도_괜찮다() {
    let tmp = TempDir::new("icons-none");
    assert_eq!(IconDir::new(tmp.path().join("icons")).sweep(&HashSet::new()), 0);
  }
}
