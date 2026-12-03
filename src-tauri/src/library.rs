//! `library.json`의 주인 (docs/04-data-model.md 4~6절, docs/03-architecture.md 2절).
//!
//! 창은 데이터를 들고 있지 않다. 모든 변경은 명령으로 여기에 오고, 여기서 바꾼 뒤
//! `library://changed`로 모든 창에 알린다. 저장은 마지막 변경 뒤 500ms에 한다.
//!
//! - `model.rs` 모양과 검증
//! - `ops.rs` 바꾸는 연산 (순수한 계산)
//! - `migrate.rs` 버전 올리기 틀
//! - `backup.rs` 백업 폴더
//! - `commands.rs` 창이 부르는 명령

pub mod backup;
pub mod commands;
pub mod migrate;
pub mod model;
pub mod ops;

use std::fs;
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::storage::{self, DataDir, Debouncer, Stamp};
use backup::BackupInfo;
use model::Library;
use ops::{ErrorCode, OpError, OpResult};

/// 읽지 못한 파일을 옮겨 둘 때의 이름: `library.broken-<시각>.json`
const BROKEN_PREFIX: &str = "library.broken-";

/// 데이터를 쓸 수 있는 상태인가. `library_status` 명령과 `library://status` 이벤트의 내용이다.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Status {
  Ok,
  /// `library.json`을 읽지 못했다. 사용자가 백업에서 읽을지 빈 서랍으로 시작할지 정할 때까지
  /// 아무것도 저장하지 않는다.
  Broken {
    /// 깨진 파일을 옮겨 둔 이름. 옮기지 못했으면 없다.
    broken_file: Option<String>,
    /// 읽을 수 있는 가장 최근 백업
    backup: Option<BackupInfo>,
  },
  /// 더 새 버전에서 만든 데이터다. 읽기만 하고 저장하지 않는다.
  Newer,
}

impl Status {
  fn writable(&self) -> OpResult<()> {
    match self {
      Status::Ok => Ok(()),
      Status::Broken { .. } => Err(OpError::new(ErrorCode::Broken, "데이터 파일을 읽지 못했어요. 백업에서 읽을지 먼저 정해 주세요")),
      Status::Newer => Err(OpError::new(ErrorCode::ReadOnly, "더 새 버전에서 만든 데이터예요. 볼 수만 있어요")),
    }
  }
}

/// 저장소가 밖에 알리는 일. `lib.rs`가 창 이벤트로 바꿔 보낸다.
#[derive(Clone, Debug, PartialEq)]
pub enum Notice {
  Changed(Library),
  Status(Status),
}

type Notify = Box<dyn Fn(Notice) + Send + Sync>;

struct Inner {
  library: Library,
  status: Status,
  /// 그날의 백업을 이미 챙긴 날짜
  backup_day: Option<String>,
}

struct Core {
  dir: DataDir,
  inner: Mutex<Inner>,
  /// 디스크에 쓰는 일은 한 번에 하나만 한다 (저장 스레드와 되돌리기 명령이 겹치지 않게).
  writing: Mutex<()>,
  notify: Notify,
}

/// Tauri의 관리 상태로 둔다.
pub struct LibraryStore {
  core: Arc<Core>,
  saver: Debouncer,
}

impl LibraryStore {
  pub fn open(dir: DataDir, notify: impl Fn(Notice) + Send + Sync + 'static) -> LibraryStore {
    LibraryStore::open_with(dir, storage::SAVE_DELAY, notify)
  }

  pub fn open_with(dir: DataDir, delay: Duration, notify: impl Fn(Notice) + Send + Sync + 'static) -> LibraryStore {
    let (library, status) = load(&dir, &storage::now());
    let core = Arc::new(Core {
      dir,
      inner: Mutex::new(Inner { library, status, backup_day: None }),
      writing: Mutex::new(()),
      notify: Box::new(notify),
    });
    let saving = core.clone();
    let saver = Debouncer::start("seolhap-library", delay, move || saving.save());
    LibraryStore { core, saver }
  }

  pub fn get(&self) -> Library {
    self.core.inner.lock().unwrap().library.clone()
  }

  pub fn status(&self) -> Status {
    self.core.inner.lock().unwrap().status.clone()
  }

  /// 지금 데이터를 바꿀 수 있는가. 아이콘을 뽑는 것처럼 오래 걸리는 일을 하기 전에 미리 본다.
  pub fn check_writable(&self) -> OpResult<()> {
    self.core.inner.lock().unwrap().status.writable()
  }

  /// 데이터를 바꾼다. 연산은 복사본에 적용하고, 성공했고 결과가 규칙에 맞을 때만 받아들인다.
  /// `big`이면 바꾸기 직전 상태를 백업한다 (칸이나 카테고리 지우기, 가져오기).
  pub fn mutate<T>(&self, big: bool, change: impl FnOnce(&mut Library, &Stamp) -> OpResult<T>) -> OpResult<T> {
    let now = storage::now();
    let mut inner = self.core.inner.lock().unwrap();
    inner.status.writable()?;

    let mut next = inner.library.clone();
    let value = change(&mut next, &now)?;
    next.updated_at = now.utc.clone();
    if let Err(why) = model::validate(&next) {
      log::error!("연산 결과가 규칙에 맞지 않아 버렸어요: {why}");
      return Err(OpError::new(ErrorCode::Invalid, "바꾼 내용이 규칙에 맞지 않아 넣지 못했어요"));
    }

    if big {
      self.core.backup_memory(&inner.library, &now);
    }
    inner.library = next;
    // 잠근 채로 알린다. 두 변경이 겹쳐도 창이 받는 순서가 바뀐 순서와 같다.
    (self.core.notify)(Notice::Changed(inner.library.clone()));
    drop(inner);
    self.saver.touch();
    Ok(value)
  }

  /// 기다리지 않고 지금 저장한다 (종료할 때).
  pub fn flush(&self) {
    self.saver.flush();
  }

  // ── 백업 ──

  pub fn backup_list(&self) -> Vec<BackupInfo> {
    backup::list(&self.core.dir.backups())
  }

  /// 지금 상태를 백업한다.
  pub fn backup_now(&self) -> OpResult<BackupInfo> {
    let now = storage::now();
    let inner = self.core.inner.lock().unwrap();
    inner.status.writable()?;
    let name = self.core.try_backup_memory(&inner.library, &now).map_err(|error| io_error("백업하지 못했어요", &error))?;
    drop(inner);
    self.backup_list().into_iter().find(|info| info.name == name).ok_or_else(|| OpError::new(ErrorCode::Io, "백업하지 못했어요"))
  }

  /// 백업에서 되돌린다. 바꾸기 직전 상태도 백업한다.
  /// 데이터 파일이 깨져 있을 때 "백업에서 읽기"도 이것이다.
  pub fn restore(&self, name: &str) -> OpResult<()> {
    let bytes = backup::read(&self.core.dir.backups(), name).map_err(|_| OpError::new(ErrorCode::NotFound, "그 백업을 찾지 못했어요"))?;
    let mut restored = match parse(&bytes) {
      Ok(Parsed::Current(library) | Parsed::Migrated(library)) => library,
      Ok(Parsed::Newer(_)) => return Err(OpError::new(ErrorCode::ReadOnly, "더 새 버전에서 만든 백업이에요")),
      Err(why) => {
        log::warn!("백업을 읽지 못했어요 ({name}): {why}");
        return Err(OpError::new(ErrorCode::Invalid, "이 백업은 읽을 수 없어요"));
      }
    };

    let now = storage::now();
    let mut inner = self.core.inner.lock().unwrap();
    match inner.status {
      Status::Newer => return inner.status.writable(),
      Status::Ok => self.core.backup_memory(&inner.library, &now),
      Status::Broken { .. } => {}
    }
    restored.updated_at = now.utc.clone();
    // 먼저 파일에 쓰고, 써졌을 때만 받아들인다.
    self.core.write(&restored).map_err(|error| io_error("되돌린 데이터를 저장하지 못했어요", &error))?;
    self.core.accept(&mut inner, restored);
    Ok(())
  }

  /// 데이터 파일이 깨져 있을 때 빈 서랍으로 시작한다. 깨진 파일과 백업은 그대로 둔다.
  pub fn start_empty(&self) -> OpResult<()> {
    let now = storage::now();
    let mut inner = self.core.inner.lock().unwrap();
    if !matches!(inner.status, Status::Broken { .. }) {
      return Err(OpError::new(ErrorCode::Invalid, "지금은 데이터 파일에 문제가 없어요"));
    }
    let empty = Library::empty(&now.utc);
    self.core.write(&empty).map_err(|error| io_error("빈 서랍을 저장하지 못했어요", &error))?;
    self.core.accept(&mut inner, empty);
    Ok(())
  }
}

fn io_error(what: &str, error: &io::Error) -> OpError {
  log::error!("{what}: {error}");
  OpError::new(ErrorCode::Io, what)
}

impl Core {
  /// 디바운스가 끝났을 때 저장 스레드가 부른다.
  fn save(&self) {
    let now = storage::now();
    let (library, daily) = {
      let mut inner = self.inner.lock().unwrap();
      if inner.status != Status::Ok {
        // 깨졌거나 더 새 버전인 데이터 위에는 쓰지 않는다.
        return;
      }
      let daily = inner.backup_day.as_deref() != Some(now.day.as_str());
      inner.backup_day = Some(now.day.clone());
      (inner.library.clone(), daily)
    };

    if daily {
      self.backup_file_once_a_day(&now);
    }
    if let Err(error) = self.write(&library) {
      log::error!("library.json을 저장하지 못했어요: {error}");
    }
  }

  fn write(&self, library: &Library) -> io::Result<()> {
    let bytes = storage::to_json(library)?;
    let _one_at_a_time = self.writing.lock().unwrap();
    storage::write_atomic(&self.dir.library(), &bytes)
  }

  /// 하루에 한 번, 그날 처음 저장하기 직전에 지금 있는 파일을 백업한다.
  fn backup_file_once_a_day(&self, now: &Stamp) {
    let (file, backups) = (self.dir.library(), self.dir.backups());
    if !file.exists() || backup::has_day(&backups, &now.day) {
      return;
    }
    if let Err(error) = backup::copy_file(&backups, now, &file) {
      log::warn!("오늘의 백업을 만들지 못했어요: {error}");
    }
  }

  fn try_backup_memory(&self, library: &Library, now: &Stamp) -> io::Result<String> {
    backup::write(&self.dir.backups(), now, &storage::to_json(library)?)
  }

  /// 큰 변경 직전의 상태를 백업한다. 실패해도 변경은 막지 않는다.
  fn backup_memory(&self, library: &Library, now: &Stamp) {
    if let Err(error) = self.try_backup_memory(library, now) {
      log::warn!("바꾸기 전 상태를 백업하지 못했어요: {error}");
    }
  }

  /// 통째로 갈아 끼우고 알린다 (되돌리기, 빈 서랍으로 시작).
  fn accept(&self, inner: &mut Inner, library: Library) {
    inner.library = library;
    inner.status = Status::Ok;
    (self.notify)(Notice::Status(Status::Ok));
    (self.notify)(Notice::Changed(inner.library.clone()));
  }
}

// ── 읽기 ───────────────────────────────────────────────────

enum Parsed {
  Current(Library),
  /// 옛 버전을 변환했다. 변환하기 전의 파일을 백업해야 한다.
  Migrated(Library),
  /// 더 새 버전이다. 지금의 모양으로 읽히면 보여 주기만 한다.
  Newer(Option<Library>),
}

fn parse(bytes: &[u8]) -> Result<Parsed, String> {
  // 메모장이 붙이는 BOM은 떼고 읽는다.
  let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
  let value: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
  let typed = |value: Value| -> Result<Library, String> {
    let library: Library = serde_json::from_value(value).map_err(|e| e.to_string())?;
    model::validate(&library)?;
    Ok(library)
  };
  match migrate::run(value, migrate::LIBRARY_STEPS)? {
    migrate::Outcome::Current(value) => typed(value).map(Parsed::Current),
    migrate::Outcome::Migrated { value, .. } => typed(value).map(Parsed::Migrated),
    migrate::Outcome::Newer { value, .. } => Ok(Parsed::Newer(serde_json::from_value(value).ok())),
  }
}

/// 시작할 때 한 번 읽는다. 읽지 못해도 빈 데이터로 덮지 않는다.
fn load(dir: &DataDir, now: &Stamp) -> (Library, Status) {
  let path = dir.library();
  let empty = || Library::empty(&now.utc);

  let bytes = match fs::read(&path) {
    Ok(bytes) => bytes,
    Err(error) if error.kind() == io::ErrorKind::NotFound => {
      // 처음 쓰는 것이면 빈 서랍으로 시작한다. 그런데 깨진 파일을 옮겨 둔 것이 있으면
      // 지난번에 물음에 답하지 않고 끈 것이다 (답하면 library.json이 생긴다). 다시 묻는다.
      return match latest_broken_file(&dir.root) {
        Some(broken_file) => (empty(), broken(dir, Some(broken_file))),
        None => (empty(), Status::Ok),
      };
    }
    Err(error) => {
      log::error!("library.json을 읽지 못했어요: {error}");
      return (empty(), broken(dir, set_aside(&path, now)));
    }
  };

  match parse(&bytes) {
    Ok(Parsed::Current(library)) => (library, Status::Ok),
    Ok(Parsed::Migrated(library)) => {
      // 변환하기 전의 파일을 백업해 둔다. 변환한 내용은 다음 저장 때 파일에 쓰인다.
      if let Err(error) = backup::copy_file(&dir.backups(), now, &path) {
        log::warn!("변환 전 파일을 백업하지 못했어요: {error}");
      }
      (library, Status::Ok)
    }
    Ok(Parsed::Newer(library)) => {
      log::warn!("더 새 버전에서 만든 library.json이에요. 읽기만 해요");
      (library.unwrap_or_else(empty), Status::Newer)
    }
    Err(why) => {
      log::error!("library.json이 깨져 있어요: {why}");
      (empty(), broken(dir, set_aside(&path, now)))
    }
  }
}

fn broken(dir: &DataDir, broken_file: Option<String>) -> Status {
  Status::Broken { broken_file, backup: latest_readable_backup(&dir.backups()) }
}

/// 깨진 파일을 `library.broken-<시각>.json`으로 옮겨 둔다. 옮긴 이름을 돌려준다.
fn set_aside(path: &Path, now: &Stamp) -> Option<String> {
  let name = format!("{BROKEN_PREFIX}{}.json", now.file);
  match fs::rename(path, path.with_file_name(&name)) {
    Ok(()) => Some(name),
    Err(error) => {
      log::error!("깨진 파일을 옮겨 두지 못했어요: {error}");
      None
    }
  }
}

fn latest_broken_file(root: &Path) -> Option<String> {
  fs::read_dir(root)
    .ok()?
    .flatten()
    .filter_map(|entry| entry.file_name().into_string().ok())
    .filter(|name| name.starts_with(BROKEN_PREFIX) && name.ends_with(".json"))
    .max()
}

/// 읽을 수 있는 가장 최근 백업. 읽지 못하는 백업을 권하지 않는다.
fn latest_readable_backup(backups: &Path) -> Option<BackupInfo> {
  backup::list(backups).into_iter().find(|info| {
    backup::read(backups, &info.name).is_ok_and(|bytes| matches!(parse(&bytes), Ok(Parsed::Current(_) | Parsed::Migrated(_))))
  })
}

#[cfg(test)]
mod tests {
  use std::sync::mpsc::{self, Receiver};

  use super::model::testing::{SAMPLE, schema_errors};
  use super::*;
  use crate::storage::testing::TempDir;

  const GARBAGE: &[u8] = b"{ \"schemaVersion\": 1, \"apps\": { \"compartments\": [ {{{ oops";
  /// 테스트에서는 디바운스가 스스로 끝나지 않게 길게 잡고 `flush`로 저장한다.
  const NEVER: Duration = Duration::from_secs(3600);

  struct Fixture {
    tmp: TempDir,
    notices: Receiver<Notice>,
  }

  impl Fixture {
    fn new(tag: &str) -> Fixture {
      Fixture { tmp: TempDir::new(tag), notices: mpsc::channel().1 }
    }

    fn dir(&self) -> DataDir {
      DataDir { root: self.tmp.path().to_path_buf(), portable: false }
    }

    fn open(&mut self) -> LibraryStore {
      let (tx, rx) = mpsc::channel();
      self.notices = rx;
      LibraryStore::open_with(self.dir(), NEVER, move |notice| {
        let _ = tx.send(notice);
      })
    }

    fn file(&self) -> std::path::PathBuf {
      self.dir().library()
    }

    fn names(&self) -> Vec<String> {
      let mut names: Vec<String> = fs::read_dir(self.tmp.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
      names.sort();
      names
    }

    fn put_backup(&self, day: u32, bytes: &[u8]) -> String {
      let stamp = Stamp { utc: String::new(), file: format!("2026-11-{day:02}T09-00-00"), day: format!("2026-11-{day:02}") };
      backup::write(&self.dir().backups(), &stamp, bytes).unwrap()
    }
  }

  fn add_card(store: &LibraryStore, address: &str) -> OpResult<model::LinkCard> {
    store.mutate(false, |library, now| {
      let category = library.links.categories[0].id.clone();
      ops::add_link(library, address, None, &category, None, &now.utc)
    })
  }

  fn read_json(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
  }

  // ── 완료 기준 1: 추가하면 파일에 저장되고 다시 띄워도 남아 있다 ──

  #[test]
  fn 항목을_추가하면_파일에_저장되고_다시_열어도_남아_있다() {
    let mut fx = Fixture::new("persist");
    let store = fx.open();
    assert_eq!(store.status(), Status::Ok);
    assert!(!fx.file().exists(), "처음에는 파일을 만들지 않는다");

    let card = add_card(&store, "https://example.com/hello").unwrap();
    assert!(matches!(fx.notices.try_recv(), Ok(Notice::Changed(library)) if library.link_count() == 1));
    store.flush();

    let saved = read_json(&fx.file());
    assert_eq!(schema_errors(&saved), Vec::<String>::new());
    assert_eq!(saved["links"]["categories"][0]["cards"][0]["url"], "https://example.com/hello");
    drop(store);

    let reopened = fx.open();
    assert_eq!(reopened.status(), Status::Ok);
    let library = reopened.get();
    assert_eq!(library.links.categories[0].cards[0].id, card.id);
    assert_eq!(library.link_count(), 1);
  }

  #[test]
  fn 저장은_바로_하지_않고_모았다가_한다() {
    let mut fx = Fixture::new("debounce");
    let store = fx.open();
    add_card(&store, "https://example.com/1").unwrap();
    add_card(&store, "https://example.com/2").unwrap();
    assert!(!fx.file().exists(), "변경 직후에는 아직 쓰지 않는다");
    store.flush();
    assert_eq!(read_json(&fx.file())["links"]["categories"][0]["cards"].as_array().unwrap().len(), 2);
  }

  #[test]
  fn 진짜_디바운스로도_저장된다() {
    let fx = Fixture::new("debounce-real");
    let store = LibraryStore::open_with(fx.dir(), Duration::from_millis(50), |_| {});
    add_card(&store, "https://example.com/soon").unwrap();
    let start = std::time::Instant::now();
    while !fx.file().exists() && start.elapsed() < Duration::from_secs(3) {
      std::thread::sleep(Duration::from_millis(10));
    }
    assert!(fx.file().exists());
  }

  #[test]
  fn 실패한_연산은_아무것도_바꾸지_않는다() {
    let mut fx = Fixture::new("failed-op");
    fs::write(fx.file(), SAMPLE).unwrap();
    let store = fx.open();
    let before = store.get();

    let error = add_card(&store, "https://portal.example.go.kr").unwrap_err();
    assert_eq!(error.code, ErrorCode::Duplicate);
    assert_eq!(store.get(), before);
    assert!(fx.notices.try_recv().is_err(), "바뀌지 않았으면 알리지 않는다");

    store.flush();
    assert_eq!(fs::read(fx.file()).unwrap(), SAMPLE.as_bytes(), "바뀐 것이 없으면 파일도 그대로다");
  }

  #[test]
  fn 모르는_필드는_저장한_뒤에도_남아_있다() {
    let mut fx = Fixture::new("unknown");
    let mut raw: Value = serde_json::from_str(SAMPLE).unwrap();
    raw["future"] = serde_json::json!({ "x": 1 });
    raw["links"]["categories"][0]["cards"][0]["future"] = serde_json::json!("keep");
    fs::write(fx.file(), serde_json::to_vec(&raw).unwrap()).unwrap();

    let store = fx.open();
    add_card(&store, "https://example.com/new").unwrap();
    store.flush();

    let saved = read_json(&fx.file());
    assert_eq!(saved["future"], serde_json::json!({ "x": 1 }));
    assert_eq!(saved["links"]["categories"][0]["cards"][0]["future"], "keep");
    assert_ne!(saved["updatedAt"], raw["updatedAt"]);
  }

  #[test]
  fn 메모장이_붙인_bom이_있어도_읽는다() {
    let mut fx = Fixture::new("bom");
    let mut bytes = b"\xEF\xBB\xBF".to_vec();
    bytes.extend_from_slice(SAMPLE.as_bytes());
    fs::write(fx.file(), bytes).unwrap();
    let store = fx.open();
    assert_eq!(store.status(), Status::Ok);
    assert_eq!(store.get().app_count(), 12);
  }

  // ── 완료 기준 2: 깨진 파일은 덮어쓰지 않고 백업에서 읽을지 묻는다 ──

  #[test]
  fn 깨진_파일은_옮겨_두고_덮어쓰지_않고_백업을_권한다() {
    let mut fx = Fixture::new("broken");
    fs::write(fx.file(), GARBAGE).unwrap();
    fx.put_backup(13, SAMPLE.as_bytes());
    fx.put_backup(14, SAMPLE.as_bytes());
    fx.put_backup(15, b"this backup is broken too");

    let store = fx.open();
    let Status::Broken { broken_file: Some(broken_file), backup: Some(backup) } = store.status() else {
      panic!("깨진 상태가 아니에요: {:?}", store.status());
    };
    // 가장 최근 백업은 읽을 수 없으니 그 앞의 것을 권한다.
    assert_eq!(backup.name, "library-2026-11-14T09-00-00.json");
    assert_eq!((backup.apps, backup.links), (Some(12), Some(30)));

    // 깨진 파일은 내용 그대로 옮겨져 있고, library.json은 없다.
    assert!(broken_file.starts_with("library.broken-") && broken_file.ends_with(".json"));
    assert_eq!(fs::read(fx.tmp.path().join(&broken_file)).unwrap(), GARBAGE);
    assert!(!fx.file().exists());

    // 정하기 전에는 바꿀 수도, 저장할 수도 없다.
    assert_eq!(add_card(&store, "https://example.com").unwrap_err().code, ErrorCode::Broken);
    assert_eq!(store.backup_now().unwrap_err().code, ErrorCode::Broken);
    store.flush();
    assert!(!fx.file().exists(), "빈 데이터로 덮어쓰지 않는다");
    assert_eq!(fx.names(), ["backups".to_string(), broken_file]);
  }

  #[test]
  fn 답하지_않고_끄면_다음에_다시_묻는다() {
    let mut fx = Fixture::new("broken-again");
    fs::write(fx.file(), GARBAGE).unwrap();
    fx.put_backup(14, SAMPLE.as_bytes());

    let first = fx.open();
    let Status::Broken { broken_file, .. } = first.status() else { panic!() };
    drop(first);

    let second = fx.open();
    let Status::Broken { broken_file: again, backup } = second.status() else {
      panic!("다시 묻지 않았어요: {:?}", second.status());
    };
    assert_eq!(again, broken_file);
    assert!(backup.is_some());
    assert!(!fx.file().exists());
  }

  #[test]
  fn 백업에서_읽으면_데이터가_돌아오고_저장된다() {
    let mut fx = Fixture::new("broken-restore");
    fs::write(fx.file(), GARBAGE).unwrap();
    let name = fx.put_backup(14, SAMPLE.as_bytes());

    let store = fx.open();
    store.restore(&name).unwrap();
    assert_eq!(store.status(), Status::Ok);
    assert_eq!(store.get().link_count(), 30);
    assert_eq!(fx.notices.try_recv(), Ok(Notice::Status(Status::Ok)));
    assert!(matches!(fx.notices.try_recv(), Ok(Notice::Changed(library)) if library.app_count() == 12));

    // 바로 파일에 쓰였고, 깨진 파일과 백업은 그대로 있다.
    assert_eq!(read_json(&fx.file())["apps"]["compartments"].as_array().unwrap().len(), 4);
    assert_eq!(fx.names().len(), 3);
    add_card(&store, "https://example.com/after").unwrap();
    drop(store);

    assert_eq!(fx.open().status(), Status::Ok);
  }

  #[test]
  fn 빈_서랍으로_시작하면_깨진_파일과_백업은_그대로_둔다() {
    let mut fx = Fixture::new("broken-empty");
    fs::write(fx.file(), GARBAGE).unwrap();
    fx.put_backup(14, SAMPLE.as_bytes());

    let store = fx.open();
    store.start_empty().unwrap();
    assert_eq!(store.status(), Status::Ok);
    assert_eq!(store.get().app_count(), 0);
    assert_eq!(schema_errors(&read_json(&fx.file())), Vec::<String>::new());
    assert_eq!(fx.names().len(), 3, "library.json, 깨진 파일, backups");
    assert_eq!(store.backup_list().len(), 1);

    // 문제가 없을 때는 빈 서랍으로 바꿀 수 없다.
    assert_eq!(store.start_empty().unwrap_err().code, ErrorCode::Invalid);
    drop(store);
    assert_eq!(fx.open().status(), Status::Ok);
  }

  #[test]
  fn 백업이_없으면_없다고_알린다() {
    let mut fx = Fixture::new("broken-nobackup");
    fs::write(fx.file(), GARBAGE).unwrap();
    let store = fx.open();
    assert!(matches!(store.status(), Status::Broken { broken_file: Some(_), backup: None }));
  }

  #[test]
  fn json이어도_규칙에_어긋나면_깨진_것으로_본다() {
    for (tag, change) in [
      ("no-compartments", (|v: &mut Value| v["apps"]["compartments"] = serde_json::json!([])) as fn(&mut Value)),
      ("no-version", |v: &mut Value| {
        v.as_object_mut().unwrap().remove("schemaVersion");
      }),
      ("missing-field", |v: &mut Value| {
        v["links"]["categories"][0]["cards"][0].as_object_mut().unwrap().remove("url");
      }),
      ("bad-scheme", |v: &mut Value| v["links"]["categories"][0]["cards"][0]["url"] = "javascript:alert(1)".into()),
      ("not-object", |v: &mut Value| *v = serde_json::json!([1, 2, 3])),
    ] {
      let mut fx = Fixture::new(tag);
      let mut raw: Value = serde_json::from_str(SAMPLE).unwrap();
      change(&mut raw);
      let bytes = serde_json::to_vec(&raw).unwrap();
      fs::write(fx.file(), &bytes).unwrap();

      let store = fx.open();
      let Status::Broken { broken_file: Some(broken_file), .. } = store.status() else {
        panic!("{tag}: 깨진 상태가 아니에요");
      };
      assert_eq!(fs::read(fx.tmp.path().join(broken_file)).unwrap(), bytes, "{tag}");
    }
  }

  // ── 더 새 버전 ──

  #[test]
  fn 더_새_버전의_데이터는_읽기만_하고_저장하지_않는다() {
    let mut fx = Fixture::new("newer");
    let mut raw: Value = serde_json::from_str(SAMPLE).unwrap();
    raw["schemaVersion"] = 2.into();
    raw["newThing"] = serde_json::json!([1, 2, 3]);
    let bytes = serde_json::to_vec_pretty(&raw).unwrap();
    fs::write(fx.file(), &bytes).unwrap();
    let name = fx.put_backup(14, SAMPLE.as_bytes());

    let store = fx.open();
    assert_eq!(store.status(), Status::Newer);
    assert_eq!(store.get().app_count(), 12, "볼 수는 있다");
    assert_eq!(add_card(&store, "https://example.com").unwrap_err().code, ErrorCode::ReadOnly);
    assert_eq!(store.restore(&name).unwrap_err().code, ErrorCode::ReadOnly);
    assert_eq!(store.start_empty().unwrap_err().code, ErrorCode::Invalid);
    store.flush();
    assert_eq!(fs::read(fx.file()).unwrap(), bytes, "파일을 건드리지 않는다");
  }

  // ── 백업 ──

  #[test]
  fn 그날_처음_저장하기_직전에_한_번_백업한다() {
    let mut fx = Fixture::new("daily");
    fs::write(fx.file(), SAMPLE).unwrap();
    let store = fx.open();
    assert!(store.backup_list().is_empty());

    add_card(&store, "https://example.com/1").unwrap();
    store.flush();
    let list = store.backup_list();
    assert_eq!(list.len(), 1);
    // 백업은 저장하기 전의 파일 그대로다.
    assert_eq!(backup::read(&fx.dir().backups(), &list[0].name).unwrap(), SAMPLE.as_bytes());
    assert_eq!((list[0].apps, list[0].links), (Some(12), Some(30)));

    add_card(&store, "https://example.com/2").unwrap();
    store.flush();
    assert_eq!(store.backup_list().len(), 1, "같은 날에는 한 번만");
    drop(store);

    // 다시 띄워도 그날의 백업이 이미 있으면 또 만들지 않는다.
    let again = fx.open();
    add_card(&again, "https://example.com/3").unwrap();
    again.flush();
    assert_eq!(again.backup_list().len(), 1);
  }

  #[test]
  fn 처음_쓰는_날에는_백업할_파일이_없다() {
    let mut fx = Fixture::new("daily-first");
    let store = fx.open();
    add_card(&store, "https://example.com/1").unwrap();
    store.flush();
    assert!(store.backup_list().is_empty());
  }

  #[test]
  fn 큰_변경은_바꾸기_직전_상태를_백업한다() {
    let mut fx = Fixture::new("big");
    fs::write(fx.file(), SAMPLE).unwrap();
    let store = fx.open();

    store
      .mutate(true, |library, _| {
        let id = library.links.categories[2].id.clone();
        ops::remove_category(library, &id, None)
      })
      .unwrap();
    assert_eq!(store.get().link_count(), 6);

    let list = store.backup_list();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].links, Some(30), "지우기 전의 카드가 백업에 있다");

    // 실패한 큰 변경은 백업을 만들지 않는다.
    let error = store.mutate(true, |library, _| ops::remove_category(library, "cat_nosuch", None)).unwrap_err();
    assert_eq!(error.code, ErrorCode::NotFound);
    assert_eq!(store.backup_list().len(), 1);
  }

  #[test]
  fn 지금_백업하고_되돌리면_되돌리기_직전_상태도_백업된다() {
    let mut fx = Fixture::new("restore");
    fs::write(fx.file(), SAMPLE).unwrap();
    let store = fx.open();

    let made = store.backup_now().unwrap();
    assert_eq!((made.apps, made.links), (Some(12), Some(30)));

    add_card(&store, "https://example.com/extra").unwrap();
    assert_eq!(store.get().link_count(), 31);

    store.restore(&made.name).unwrap();
    assert_eq!(store.get().link_count(), 30);
    assert_eq!(read_json(&fx.file())["links"]["categories"][0]["cards"].as_array().unwrap().len(), 3);

    let list = store.backup_list();
    assert_eq!(list.len(), 2);
    assert!(list.iter().any(|info| info.links == Some(31)), "되돌리기 직전 상태가 백업에 있다");
  }

  #[test]
  fn 없는_백업이나_읽을_수_없는_백업으로는_되돌리지_않는다() {
    let mut fx = Fixture::new("restore-bad");
    fs::write(fx.file(), SAMPLE).unwrap();
    let bad = fx.put_backup(14, b"not json");
    let store = fx.open();

    assert_eq!(store.restore("library-2026-01-01T00-00-00.json").unwrap_err().code, ErrorCode::NotFound);
    assert_eq!(store.restore("..\\library.json").unwrap_err().code, ErrorCode::NotFound);
    assert_eq!(store.restore(&bad).unwrap_err().code, ErrorCode::Invalid);
    assert_eq!(store.get().link_count(), 30);
    assert_eq!(store.backup_list().len(), 1, "실패한 되돌리기는 백업을 만들지 않는다");
  }

  #[test]
  fn 상태는_창이_읽을_수_있는_모양으로_전해진다() {
    assert_eq!(serde_json::to_value(Status::Ok).unwrap(), serde_json::json!({ "state": "ok" }));
    assert_eq!(serde_json::to_value(Status::Newer).unwrap(), serde_json::json!({ "state": "newer" }));
    let status = Status::Broken {
      broken_file: Some("library.broken-2026-11-30T10-00-00.json".into()),
      backup: Some(BackupInfo { name: "library-2026-11-29T09-00-00.json".into(), created_at: "2026-11-29T09:00:00".into(), apps: Some(12), links: None }),
    };
    assert_eq!(
      serde_json::to_value(status).unwrap(),
      serde_json::json!({
        "state": "broken",
        "brokenFile": "library.broken-2026-11-30T10-00-00.json",
        "backup": { "name": "library-2026-11-29T09-00-00.json", "createdAt": "2026-11-29T09:00:00", "apps": 12, "links": null },
      })
    );
  }
}
