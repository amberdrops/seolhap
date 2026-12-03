//! `backups/` 폴더 (docs/04-data-model.md 5절).
//!
//! 파일 이름은 `library-2026-11-15T09-00-00.json`이고 시각은 이 PC의 시각이다.
//! 이름이 곧 순서라서 이름으로 정렬한다.

use std::fs;
use std::io;
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use crate::storage::{self, Stamp};

/// 최근 것만 이만큼 남긴다.
pub const KEEP: usize = 14;

const PREFIX: &str = "library-";
const SUFFIX: &str = ".json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
  pub name: String,
  /// 만든 시각 (이 PC의 시각, `2026-11-15T09:00:00`). 이름에서 읽는다.
  pub created_at: String,
  /// 읽을 수 없는 파일이면 없다
  pub apps: Option<u64>,
  pub links: Option<u64>,
}

fn is_backup_name(name: &str) -> bool {
  name.strip_prefix(PREFIX).and_then(|rest| rest.strip_suffix(SUFFIX)).is_some_and(|stamp| {
    !stamp.is_empty() && stamp.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
  })
}

/// 백업 파일 이름들, 최근 것부터.
fn names(dir: &Path) -> Vec<String> {
  let mut names: Vec<String> = fs::read_dir(dir)
    .into_iter()
    .flatten()
    .flatten()
    .filter_map(|entry| entry.file_name().into_string().ok())
    .filter(|name| is_backup_name(name))
    .collect();
  names.sort_unstable_by(|a, b| b.cmp(a));
  names
}

fn created_at(name: &str) -> String {
  // library-2026-11-15T09-00-00.json → 2026-11-15T09:00:00 (같은 초에 둘이면 뒤에 -2가 붙는다)
  let stamp = &name[PREFIX.len()..name.len() - SUFFIX.len()];
  match stamp.split_once('T') {
    Some((date, time)) => {
      let clock: Vec<&str> = time.split('-').take(3).collect();
      format!("{date}T{}", clock.join(":"))
    }
    None => stamp.to_string(),
  }
}

fn count(value: &Value, group: &str, list: &str, inner: &str) -> Option<u64> {
  let total = value.get(group)?.get(list)?.as_array()?.iter().map(|entry| entry.get(inner).and_then(Value::as_array).map_or(0, Vec::len)).sum::<usize>();
  Some(total as u64)
}

fn info(dir: &Path, name: String) -> BackupInfo {
  let value: Option<Value> = fs::read(dir.join(&name)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
  BackupInfo {
    created_at: created_at(&name),
    apps: value.as_ref().and_then(|v| count(v, "apps", "compartments", "items")),
    links: value.as_ref().and_then(|v| count(v, "links", "categories", "cards")),
    name,
  }
}

/// 백업 목록, 최근 것부터.
pub fn list(dir: &Path) -> Vec<BackupInfo> {
  names(dir).into_iter().map(|name| info(dir, name)).collect()
}

/// 그날 만든 백업이 이미 있는가 (`day`는 `2026-11-15`).
pub fn has_day(dir: &Path, day: &str) -> bool {
  let prefix = format!("{PREFIX}{day}T");
  names(dir).iter().any(|name| name.starts_with(&prefix))
}

/// 백업 파일을 읽는다. 이름은 목록에 나온 것만 받는다 (다른 폴더를 가리키는 이름을 막는다).
pub fn read(dir: &Path, name: &str) -> io::Result<Vec<u8>> {
  if !is_backup_name(name) {
    return Err(io::Error::new(io::ErrorKind::NotFound, "백업 이름이 아니에요"));
  }
  fs::read(dir.join(name))
}

fn free_name(dir: &Path, now: &Stamp) -> String {
  let base = format!("{PREFIX}{}", now.file);
  let mut name = format!("{base}{SUFFIX}");
  let mut n = 2;
  while dir.join(&name).exists() {
    name = format!("{base}-{n}{SUFFIX}");
    n += 1;
  }
  name
}

/// 내용을 새 백업으로 쓰고, 오래된 것을 정리한다. 만든 파일 이름을 돌려준다.
pub fn write(dir: &Path, now: &Stamp, bytes: &[u8]) -> io::Result<String> {
  fs::create_dir_all(dir)?;
  let name = free_name(dir, now);
  storage::write_atomic(&dir.join(&name), bytes)?;
  prune(dir, KEEP);
  Ok(name)
}

/// 지금 있는 파일을 그대로 백업으로 복사한다.
pub fn copy_file(dir: &Path, now: &Stamp, source: &Path) -> io::Result<String> {
  write(dir, now, &fs::read(source)?)
}

/// 최근 `keep`개만 남기고 오래된 것부터 지운다.
pub fn prune(dir: &Path, keep: usize) {
  for name in names(dir).into_iter().skip(keep) {
    if let Err(error) = fs::remove_file(dir.join(&name)) {
      log::warn!("오래된 백업을 지우지 못했어요 ({name}): {error}");
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::storage::testing::TempDir;

  fn at(day: u32, hour: u32) -> Stamp {
    Stamp {
      utc: format!("2026-11-{day:02}T{hour:02}:00:00Z"),
      file: format!("2026-11-{day:02}T{hour:02}-00-00"),
      day: format!("2026-11-{day:02}"),
    }
  }

  #[test]
  fn 목록은_최근_것부터이고_앱과_링크_수를_센다() {
    let tmp = TempDir::new("backup-list");
    let sample = include_bytes!("../../../data-sample/library.sample.json");
    write(tmp.path(), &at(14, 9), sample).unwrap();
    write(tmp.path(), &at(15, 9), b"{ not json").unwrap();
    fs::write(tmp.path().join("notes.txt"), b"x").unwrap();
    fs::write(tmp.path().join("library-..json"), b"x").unwrap();

    let list = list(tmp.path());
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].name, "library-2026-11-15T09-00-00.json");
    assert_eq!((list[0].apps, list[0].links), (None, None));
    assert_eq!(list[1].name, "library-2026-11-14T09-00-00.json");
    assert_eq!(list[1].created_at, "2026-11-14T09:00:00");
    assert_eq!((list[1].apps, list[1].links), (Some(12), Some(30)));
  }

  #[test]
  fn 최근_14개만_남긴다() {
    let tmp = TempDir::new("backup-prune");
    for day in 1..=20 {
      write(tmp.path(), &at(day, 9), b"{}").unwrap();
    }
    let names = names(tmp.path());
    assert_eq!(names.len(), KEEP);
    assert_eq!(names[0], "library-2026-11-20T09-00-00.json");
    assert_eq!(names[KEEP - 1], "library-2026-11-07T09-00-00.json");
  }

  #[test]
  fn 같은_초에_두_번_백업해도_덮지_않는다() {
    let tmp = TempDir::new("backup-same");
    let first = write(tmp.path(), &at(15, 9), b"one").unwrap();
    let second = write(tmp.path(), &at(15, 9), b"two").unwrap();
    assert_eq!(first, "library-2026-11-15T09-00-00.json");
    assert_eq!(second, "library-2026-11-15T09-00-00-2.json");
    assert_eq!(read(tmp.path(), &first).unwrap(), b"one");
    assert_eq!(read(tmp.path(), &second).unwrap(), b"two");
    assert_eq!(created_at(&second), "2026-11-15T09:00:00");
  }

  #[test]
  fn 그날_백업이_있는지_안다() {
    let tmp = TempDir::new("backup-day");
    assert!(!has_day(tmp.path(), "2026-11-15"));
    assert!(!has_day(&tmp.path().join("없는 폴더"), "2026-11-15"));
    write(tmp.path(), &at(15, 9), b"{}").unwrap();
    assert!(has_day(tmp.path(), "2026-11-15"));
    assert!(!has_day(tmp.path(), "2026-11-16"));
  }

  #[test]
  fn 목록에_없는_꼴의_이름은_읽지_않는다() {
    let tmp = TempDir::new("backup-name");
    fs::write(tmp.path().join("secret.json"), b"x").unwrap();
    for name in ["secret.json", "..\\secret.json", "../library-x.json", "library-..\\..\\x.json", "library-.json", ""] {
      assert!(read(tmp.path(), name).is_err(), "{name}");
    }
  }
}
