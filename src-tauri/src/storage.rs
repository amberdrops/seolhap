//! 저장의 바탕: 데이터 폴더, 원자적 쓰기, 디바운스 저장, 시각 (docs/04-data-model.md 1·4절).
//!
//! `library.rs`와 `settings.rs`가 함께 쓴다. Tauri를 모르는 코드라 임시 폴더로 테스트한다.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

use time::OffsetDateTime;

/// 마지막 변경 뒤 이만큼 지나면 저장한다.
pub const SAVE_DELAY: Duration = Duration::from_millis(500);

// ── 데이터 폴더 ────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DataDir {
  pub root: PathBuf,
  /// 실행파일 옆의 `data/` 폴더를 쓰고 있는가
  pub portable: bool,
}

impl DataDir {
  /// 실행파일과 같은 폴더에 `data/` 폴더가 있으면 그곳을 쓴다 (휴대 모드).
  /// 없으면 앱 데이터 폴더다. 시작할 때 한 번만 부른다.
  pub fn resolve(exe_dir: Option<&Path>, app_data: PathBuf) -> DataDir {
    match exe_dir.map(|dir| dir.join("data")).filter(|data| data.is_dir()) {
      Some(root) => DataDir { root, portable: true },
      None => DataDir { root: app_data, portable: false },
    }
  }

  pub fn library(&self) -> PathBuf {
    self.root.join("library.json")
  }

  pub fn settings(&self) -> PathBuf {
    self.root.join("settings.json")
  }

  pub fn backups(&self) -> PathBuf {
    self.root.join("backups")
  }

  /// 뽑은 아이콘을 두는 폴더. 처음 저장할 때 만든다.
  pub fn icons(&self) -> PathBuf {
    self.root.join("icons")
  }

  /// 로그 파일을 두는 폴더.
  pub fn logs(&self) -> PathBuf {
    self.root.join("logs")
  }
}

// ── 원자적 쓰기 ────────────────────────────────────────────

/// 같은 폴더에 임시 파일로 쓰고, 디스크에 내려쓴 뒤, 이름을 바꿔 덮는다.
/// 쓰는 도중에 꺼져도 원래 파일이 남는다.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
  if let Some(dir) = path.parent() {
    fs::create_dir_all(dir)?;
  }
  let mut tmp_name = path.file_name().unwrap_or_default().to_os_string();
  tmp_name.push(".tmp");
  let tmp = path.with_file_name(tmp_name);

  let written = (|| {
    let mut file = File::create(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    // Windows에서도 이미 있는 파일을 덮는다 (MoveFileExW + REPLACE_EXISTING).
    fs::rename(&tmp, path)
  })();
  if written.is_err() {
    let _ = fs::remove_file(&tmp);
  }
  written
}

/// 보기 좋게 줄을 나눈 JSON. 사용자가 메모장으로 열어 볼 수 있는 파일이다.
pub fn to_json<T: serde::Serialize>(value: &T) -> io::Result<Vec<u8>> {
  let mut bytes = serde_json::to_vec_pretty(value)?;
  bytes.push(b'\n');
  Ok(bytes)
}

// ── 시각 ───────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stamp {
  /// `2026-11-15T02:40:00Z`. 데이터 안의 시각은 모두 UTC다.
  pub utc: String,
  /// `2026-11-15T09-00-00`. 파일 이름에 쓰는 이 PC의 시각이다.
  pub file: String,
  /// `2026-11-15`. "하루에 한 번"을 가르는 이 PC의 날짜다.
  pub day: String,
}

pub fn now() -> Stamp {
  let utc = OffsetDateTime::now_utc();
  // 시간대를 읽지 못하면 UTC로 적는다. 이름이 달라질 뿐 동작은 같다.
  let local = time::UtcOffset::current_local_offset().map_or(utc, |offset| utc.to_offset(offset));
  stamp(utc, local)
}

fn stamp(utc: OffsetDateTime, local: OffsetDateTime) -> Stamp {
  let date = |t: OffsetDateTime| format!("{:04}-{:02}-{:02}", t.year(), u8::from(t.month()), t.day());
  Stamp {
    utc: format!("{}T{:02}:{:02}:{:02}Z", date(utc), utc.hour(), utc.minute(), utc.second()),
    file: format!("{}T{:02}-{:02}-{:02}", date(local), local.hour(), local.minute(), local.second()),
    day: date(local),
  }
}

// ── 디바운스 저장 ──────────────────────────────────────────

enum Signal {
  Dirty,
  Flush(Sender<()>),
}

/// 마지막 변경 뒤 일정 시간이 지나면 저장 함수를 한 번 부른다.
/// 저장은 이 스레드 하나에서만 하므로 두 저장이 겹치지 않는다.
pub struct Debouncer {
  tx: Sender<Signal>,
}

impl Debouncer {
  pub fn start(name: &str, delay: Duration, save: impl Fn() + Send + 'static) -> Debouncer {
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
      .name(name.into())
      .spawn(move || debounce(rx, delay, save))
      .expect("저장 스레드를 만들지 못했어요");
    Debouncer { tx }
  }

  /// 바뀐 것이 있다고 알린다. 기다리는 시간이 처음부터 다시 시작된다.
  pub fn touch(&self) {
    let _ = self.tx.send(Signal::Dirty);
  }

  /// 기다리지 않고 지금 저장한다. 저장이 끝난 뒤에 돌아온다. 바뀐 것이 없으면 아무 일도 하지 않는다.
  pub fn flush(&self) {
    let (ack, done) = mpsc::channel();
    if self.tx.send(Signal::Flush(ack)).is_ok() {
      let _ = done.recv();
    }
  }
}

fn debounce(rx: Receiver<Signal>, delay: Duration, save: impl Fn()) {
  let mut dirty = false;
  loop {
    let signal = if dirty {
      match rx.recv_timeout(delay) {
        Ok(signal) => Some(signal),
        Err(RecvTimeoutError::Timeout) => None,
        Err(RecvTimeoutError::Disconnected) => {
          save();
          return;
        }
      }
    } else {
      match rx.recv() {
        Ok(signal) => Some(signal),
        Err(_) => return,
      }
    };

    match signal {
      Some(Signal::Dirty) => dirty = true,
      Some(Signal::Flush(ack)) => {
        if dirty {
          save();
          dirty = false;
        }
        let _ = ack.send(());
      }
      None => {
        save();
        dirty = false;
      }
    }
  }
}

// ── 테스트용 임시 폴더 ─────────────────────────────────────

#[cfg(test)]
pub mod testing {
  use std::path::{Path, PathBuf};
  use std::sync::atomic::{AtomicU32, Ordering};

  /// 테스트마다 따로 쓰는 임시 폴더. 끝나면 지운다.
  pub struct TempDir(PathBuf);

  impl TempDir {
    pub fn new(tag: &str) -> TempDir {
      static NEXT: AtomicU32 = AtomicU32::new(0);
      let n = NEXT.fetch_add(1, Ordering::Relaxed);
      let path = std::env::temp_dir().join(format!("seolhap-test-{}-{tag}-{n}", std::process::id()));
      let _ = std::fs::remove_dir_all(&path);
      std::fs::create_dir_all(&path).unwrap();
      TempDir(path)
    }

    pub fn path(&self) -> &Path {
      &self.0
    }
  }

  impl Drop for TempDir {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }
}

#[cfg(test)]
mod tests {
  use std::sync::Arc;
  use std::sync::atomic::{AtomicU32, Ordering};
  use std::time::Instant;

  use super::testing::TempDir;
  use super::*;

  #[test]
  fn 실행파일_옆에_data_폴더가_있으면_휴대_모드다() {
    let tmp = TempDir::new("portable");
    let exe_dir = tmp.path().join("app");
    let app_data = tmp.path().join("appdata");
    fs::create_dir_all(&exe_dir).unwrap();

    let normal = DataDir::resolve(Some(&exe_dir), app_data.clone());
    assert_eq!(normal, DataDir { root: app_data.clone(), portable: false });

    fs::create_dir_all(exe_dir.join("data")).unwrap();
    let portable = DataDir::resolve(Some(&exe_dir), app_data.clone());
    assert_eq!(portable, DataDir { root: exe_dir.join("data"), portable: true });
    assert_eq!(portable.library(), exe_dir.join("data").join("library.json"));
  }

  #[test]
  fn data가_폴더가_아니라_파일이면_휴대_모드가_아니다() {
    let tmp = TempDir::new("portable-file");
    fs::write(tmp.path().join("data"), b"x").unwrap();
    let dir = DataDir::resolve(Some(tmp.path()), tmp.path().join("appdata"));
    assert!(!dir.portable);
    assert!(!DataDir::resolve(None, tmp.path().join("appdata")).portable);
  }

  #[test]
  fn 원자적_쓰기는_폴더를_만들고_덮어쓰고_임시_파일을_남기지_않는다() {
    let tmp = TempDir::new("atomic");
    let path = tmp.path().join("deep").join("library.json");
    write_atomic(&path, b"one").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"one");
    write_atomic(&path, b"two").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"two");

    let names: Vec<_> = fs::read_dir(path.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, ["library.json"]);
  }

  #[test]
  fn 쓰지_못하면_원래_파일이_그대로_남는다() {
    let tmp = TempDir::new("atomic-fail");
    // 대상이 폴더라서 이름 바꾸기가 실패한다.
    let path = tmp.path().join("library.json");
    fs::create_dir_all(path.join("inner")).unwrap();
    assert!(write_atomic(&path, b"new").is_err());
    assert!(path.join("inner").is_dir());
    assert!(!tmp.path().join("library.json.tmp").exists());
  }

  #[test]
  fn 시각은_utc와_이_pc의_시각을_따로_적는다() {
    let utc = OffsetDateTime::from_unix_timestamp(1_794_710_400).unwrap(); // 2026-11-15T02:40:00Z
    let local = utc.to_offset(time::UtcOffset::from_hms(9, 0, 0).unwrap());
    let s = stamp(utc, local);
    assert_eq!(s.utc, "2026-11-15T02:40:00Z");
    assert_eq!(s.file, "2026-11-15T11-40-00");
    assert_eq!(s.day, "2026-11-15");
  }

  #[test]
  fn 변경이_이어지면_마지막_변경_뒤에_한_번만_저장한다() {
    let count = Arc::new(AtomicU32::new(0));
    let seen = count.clone();
    let saver = Debouncer::start("test-saver", Duration::from_millis(80), move || {
      seen.fetch_add(1, Ordering::SeqCst);
    });

    for _ in 0..5 {
      saver.touch();
      std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(count.load(Ordering::SeqCst), 0, "변경이 이어지는 동안에는 저장하지 않는다");

    let start = Instant::now();
    while count.load(Ordering::SeqCst) == 0 && start.elapsed() < Duration::from_secs(2) {
      std::thread::sleep(Duration::from_millis(10));
    }
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(count.load(Ordering::SeqCst), 1);
  }

  #[test]
  fn flush는_기다리지_않고_저장하고_바뀐_것이_없으면_저장하지_않는다() {
    let count = Arc::new(AtomicU32::new(0));
    let seen = count.clone();
    let saver = Debouncer::start("test-flush", Duration::from_secs(60), move || {
      seen.fetch_add(1, Ordering::SeqCst);
    });

    saver.flush();
    assert_eq!(count.load(Ordering::SeqCst), 0);

    saver.touch();
    saver.flush();
    assert_eq!(count.load(Ordering::SeqCst), 1);

    saver.flush();
    assert_eq!(count.load(Ordering::SeqCst), 1);
  }
}
