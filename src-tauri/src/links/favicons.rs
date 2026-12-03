//! 브라우저가 저장해 둔 사이트 아이콘 읽기 (docs/03-architecture.md 6절 "브라우저 파일 위치", docs/04-data-model.md 7절).
//!
//! 프로필 폴더의 `Favicons`는 SQLite 파일이다. 브라우저가 켜져 있으면 잠겨 있으므로
//! 임시 폴더로 복사한 뒤 읽기 전용으로 연다. 브라우저의 파일은 **읽기만** 한다.
//!
//! SQLite는 Windows에 들어 있는 `winsqlite3.dll`을 실행 중에 불러 쓴다. DLL이나 함수가 없으면
//! 아이콘만 못 읽을 뿐 프로그램은 뜬다 (그래서 빌드할 때 묶지 않는다).
//! 읽지 못하면 어디서든 `None`이고, 화면은 배지로 대신 그린다.

use std::path::Path;

/// 열어 둔 `Favicons` 복사본. 놓으면(Drop) 닫고 임시 파일을 지운다.
pub struct FaviconDb(imp::Database);

impl FaviconDb {
  /// 프로필 폴더의 `Favicons`를 임시 파일로 복사해 연다. 어떤 이유로든 못 열면 `None`.
  pub fn open(profile_dir: &Path) -> Option<FaviconDb> {
    imp::Database::open(profile_dir).map(FaviconDb)
  }

  /// 이 주소의 사이트 아이콘 (PNG 바이트). 가장 큰 것을 준다.
  ///
  /// 주소가 정확히 같은 쪽을 먼저 보고, 거기에 쓸 만한 것이 없으면 같은 출처(`scheme://host[:port]/`로
  /// 시작하는 주소)에서 찾는다. 폭이 16 이하인 것뿐이면 `None`이다 (확대하면 흐려진다).
  pub fn icon_for(&self, page_url: &str) -> Option<Vec<u8>> {
    self.0.icon_for(page_url)
  }
}

// ── Windows ────────────────────────────────────────────────

#[cfg(windows)]
mod imp {
  use std::ffi::{CString, c_char, c_int, c_void};
  use std::fs::{File, OpenOptions};
  use std::path::{Path, PathBuf};
  use std::ptr::{null, null_mut};
  use std::sync::OnceLock;
  use std::sync::atomic::{AtomicU32, Ordering};
  use std::time::{SystemTime, UNIX_EPOCH};

  use windows::Win32::Foundation::HMODULE;
  use windows::Win32::System::LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW};
  use windows::core::{PCSTR, w};

  use super::super::url;

  /// SQLite의 연결(`sqlite3*`)과 문장(`sqlite3_stmt*`).
  pub(super) type Handle = *mut c_void;

  pub(super) const SQLITE_OK: c_int = 0;
  const SQLITE_ROW: c_int = 100;
  const SQLITE_OPEN_READONLY: c_int = 1;
  /// `sqlite3_bind_*`의 마지막 인자: 넘긴 바이트를 SQLite가 복사해 둔다.
  pub(super) const SQLITE_TRANSIENT: isize = -1;

  const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  /// 이 폭 이하의 그림은 쓰지 않는다.
  const TOO_SMALL: c_int = 16;
  /// 이보다 큰 그림은 버린다.
  const MAX_ICON_BYTES: usize = 2 * 1024 * 1024;
  /// 이보다 큰 `Favicons`는 복사하지 않는다. 보통 몇 MB에서 수십 MB다.
  const MAX_DB_BYTES: u64 = 512 * 1024 * 1024;

  /// 주소가 정확히 같은 것의 그림. 큰 것부터.
  const EXACT: &str = "SELECT b.image_data, b.width FROM icon_mapping m JOIN favicon_bitmaps b ON b.icon_id = m.icon_id \
    WHERE m.page_url = ?1 AND b.width > 16 AND length(b.image_data) <= 2097152 ORDER BY b.width DESC";
  /// 같은 출처의 그림. 큰 것부터. `?1`은 "출처/", `?2`는 "출처0"이다: `/` 바로 다음 글자가 `0`이라
  /// 그 사이에 드는 것이 곧 "출처/"로 시작하는 주소다. `LIKE`와 달리 `%`, `_`를 신경 쓸 일이 없고 색인을 탄다.
  const SAME_ORIGIN: &str = "SELECT b.image_data, b.width FROM icon_mapping m JOIN favicon_bitmaps b ON b.icon_id = m.icon_id \
    WHERE m.page_url >= ?1 AND m.page_url < ?2 AND b.width > 16 AND length(b.image_data) <= 2097152 ORDER BY b.width DESC";

  /// `winsqlite3.dll`에서 찾은 함수들. x86에서는 stdcall이라 `extern "system"`이다.
  pub(super) struct Api {
    pub(super) open_v2: unsafe extern "system" fn(*const c_char, *mut Handle, c_int, *const c_char) -> c_int,
    pub(super) close: unsafe extern "system" fn(Handle) -> c_int,
    pub(super) prepare_v2: unsafe extern "system" fn(Handle, *const c_char, c_int, *mut Handle, *mut *const c_char) -> c_int,
    bind_text: unsafe extern "system" fn(Handle, c_int, *const c_char, c_int, isize) -> c_int,
    pub(super) step: unsafe extern "system" fn(Handle) -> c_int,
    column_blob: unsafe extern "system" fn(Handle, c_int) -> *const c_void,
    column_bytes: unsafe extern "system" fn(Handle, c_int) -> c_int,
    column_int: unsafe extern "system" fn(Handle, c_int) -> c_int,
    reset: unsafe extern "system" fn(Handle) -> c_int,
    pub(super) finalize: unsafe extern "system" fn(Handle) -> c_int,
  }

  /// DLL에서 함수 하나를 찾는다. 없으면 감싼 함수가 `None`을 돌려준다.
  /// 함수의 모양은 받는 자리(구조체 필드)의 형을 따른다. SQLite 문서에 적힌 모양과 같아야 한다.
  macro_rules! symbol {
    ($module:expr, $name:literal) => {
      unsafe { std::mem::transmute::<unsafe extern "system" fn() -> isize, _>(GetProcAddress($module, PCSTR(concat!($name, "\0").as_ptr()))?) }
    };
  }

  /// `winsqlite3.dll`을 부른다. Windows 폴더(System32)의 것만 쓴다. 한 번 부르면 프로그램이 끝날 때까지 둔다.
  pub(super) fn module() -> Option<HMODULE> {
    unsafe { LoadLibraryExW(w!("winsqlite3.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }.ok()
  }

  fn load() -> Option<Api> {
    let module = module()?;
    Some(Api {
      open_v2: symbol!(module, "sqlite3_open_v2"),
      close: symbol!(module, "sqlite3_close"),
      prepare_v2: symbol!(module, "sqlite3_prepare_v2"),
      bind_text: symbol!(module, "sqlite3_bind_text"),
      step: symbol!(module, "sqlite3_step"),
      column_blob: symbol!(module, "sqlite3_column_blob"),
      column_bytes: symbol!(module, "sqlite3_column_bytes"),
      column_int: symbol!(module, "sqlite3_column_int"),
      reset: symbol!(module, "sqlite3_reset"),
      finalize: symbol!(module, "sqlite3_finalize"),
    })
  }

  pub(super) fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API
      .get_or_init(|| {
        let api = load();
        if api.is_none() {
          log::warn!("winsqlite3.dll을 쓸 수 없어서 브라우저에 저장된 사이트 아이콘을 읽지 못해요");
        }
        api
      })
      .as_ref()
  }

  pub struct Database {
    api: &'static Api,
    db: Handle,
    exact: Handle,
    same_origin: Handle,
    /// 복사해 둔 임시 파일
    pub(super) temp: PathBuf,
  }

  // 연결과 문장은 한 번에 한 스레드만 쓰면 다른 스레드로 넘겨도 된다 (`&self`를 나눠 쓰는 `Sync`는 아니다).
  unsafe impl Send for Database {}

  impl Database {
    pub fn open(profile_dir: &Path) -> Option<Database> {
      let api = api()?;
      let source = profile_dir.join("Favicons");
      let temp = copy_to_temp(&source)?;
      // 여기서부터는 중간에 그만둬도 `Drop`이 닫고 임시 파일을 지운다.
      let mut opened = Database { api, db: null_mut(), exact: null_mut(), same_origin: null_mut(), temp };

      // SQLite는 파일 이름을 UTF-8로 받는다.
      let name = CString::new(opened.temp.to_str()?).ok()?;
      let status = unsafe { (api.open_v2)(name.as_ptr(), &mut opened.db, SQLITE_OPEN_READONLY, null()) };
      if status != SQLITE_OK {
        log::warn!("사이트 아이콘 파일을 열지 못했어요: {} (SQLite {status})", source.display());
        return None;
      }
      opened.exact = opened.prepare(EXACT, &source)?;
      opened.same_origin = opened.prepare(SAME_ORIGIN, &source)?;
      Some(opened)
    }

    /// 문장을 준비한다. SQLite 파일이 아니거나 표가 없으면 여기서 실패한다.
    fn prepare(&self, sql: &str, source: &Path) -> Option<Handle> {
      let text = CString::new(sql).ok()?;
      let mut statement = null_mut();
      let status = unsafe { (self.api.prepare_v2)(self.db, text.as_ptr(), -1, &mut statement, null_mut()) };
      if status != SQLITE_OK || statement.is_null() {
        log::warn!("사이트 아이콘 파일을 읽지 못했어요: {} (SQLite {status})", source.display());
        return None;
      }
      Some(statement)
    }

    pub fn icon_for(&self, page_url: &str) -> Option<Vec<u8>> {
      let lookup = Lookup::of(page_url)?;
      lookup.exact.iter().find_map(|url| self.largest(self.exact, &[url])).or_else(|| self.largest(self.same_origin, &[&lookup.from, &lookup.before]))
    }

    /// 문장에 글자를 묶어 돌리고, 쓸 수 있는 그림 가운데 가장 큰 것을 돌려준다.
    fn largest(&self, statement: Handle, texts: &[&String]) -> Option<Vec<u8>> {
      let api = self.api;
      unsafe {
        (api.reset)(statement);
        let bound = texts.iter().enumerate().all(|(i, text)| (api.bind_text)(statement, i as c_int + 1, text.as_ptr().cast(), text.len() as c_int, SQLITE_TRANSIENT) == SQLITE_OK);

        let mut found = None;
        // 큰 것부터 온다.
        while bound && (api.step)(statement) == SQLITE_ROW {
          if (api.column_int)(statement, 1) <= TOO_SMALL {
            break;
          }
          // 바이트를 먼저 받고 길이를 묻는다 (SQLite가 권하는 순서). 포인터는 다음 step이나 reset까지만 산다.
          let data = (api.column_blob)(statement, 0).cast::<u8>();
          let length = (api.column_bytes)(statement, 0);
          if data.is_null() || length <= 0 || length as usize > MAX_ICON_BYTES {
            continue;
          }
          let image = std::slice::from_raw_parts(data, length as usize);
          if is_png(image) {
            found = Some(image.to_vec());
            break;
          }
        }
        (api.reset)(statement);
        found
      }
    }
  }

  impl Drop for Database {
    fn drop(&mut self) {
      // 빈 문장과 빈 연결을 넘겨도 SQLite는 아무 일도 하지 않는다.
      unsafe {
        (self.api.finalize)(self.exact);
        (self.api.finalize)(self.same_origin);
        (self.api.close)(self.db);
      }
      let _ = std::fs::remove_file(&self.temp);
      // 읽기만 해도 SQLite가 옆에 만들 수 있는 파일들.
      for suffix in ["-journal", "-wal", "-shm"] {
        let mut side = self.temp.clone().into_os_string();
        side.push(suffix);
        let _ = std::fs::remove_file(side);
      }
    }
  }

  /// PNG 서명으로 시작하는가.
  pub(super) fn is_png(bytes: &[u8]) -> bool {
    bytes.starts_with(&PNG_SIGNATURE)
  }

  /// 찾을 주소들.
  #[derive(Debug, PartialEq, Eq)]
  pub(super) struct Lookup {
    /// 정확히 같은지 볼 주소: 받은 그대로와, 브라우저가 적는 모양(호스트 소문자, 빈 경로는 `/`)
    pub(super) exact: Vec<String>,
    /// 같은 출처의 범위: `from` 이상, `before` 미만
    pub(super) from: String,
    pub(super) before: String,
  }

  impl Lookup {
    /// `http`, `https` 주소가 아니면 `None`.
    pub(super) fn of(page_url: &str) -> Option<Lookup> {
      let stored = url::stored(page_url)?;
      let (scheme, rest) = stored.split_once("://")?;
      let (authority, tail) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
      // 출처에는 "사용자:암호@"가 들지 않는다.
      let host_port = authority.rsplit_once('@').map_or(authority, |(_, host_port)| host_port);
      let origin = format!("{scheme}://{}", host_port.to_lowercase());

      let canonical = if tail.starts_with('/') { format!("{origin}{tail}") } else { format!("{origin}/{tail}") };
      let mut exact = vec![stored.clone()];
      if canonical != stored {
        exact.push(canonical);
      }
      Some(Lookup { exact, from: format!("{origin}/"), before: format!("{origin}0") })
    }
  }

  /// `Favicons`를 임시 폴더로 복사한다. 없거나 복사하지 못하면 `None`.
  fn copy_to_temp(source: &Path) -> Option<PathBuf> {
    // 없는 것은 흔한 일이다 (그 프로필로 아직 아무 데도 가지 않았다). 알리지 않는다.
    let meta = std::fs::metadata(source).ok()?;
    if !meta.is_file() || meta.len() > MAX_DB_BYTES {
      log::warn!("사이트 아이콘 파일이 파일이 아니거나 너무 커서 읽지 않았어요: {} ({}바이트)", source.display(), meta.len());
      return None;
    }

    let temp = temp_file();
    // 브라우저가 열어 둔 파일이라 함께 쓰기를 허락하고 연다 (`File::open`이 그렇게 연다).
    // 받는 쪽은 새 파일이어야 한다. 누가 미리 만들어 둔 파일에는 쓰지 않는다.
    let copied = File::open(source).and_then(|mut from| {
      let mut to = OpenOptions::new().write(true).create_new(true).open(&temp)?;
      std::io::copy(&mut from, &mut to).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp);
      })
    });
    match copied {
      Ok(_) => Some(temp),
      Err(e) => {
        log::warn!("사이트 아이콘 파일을 복사하지 못했어요: {} ({e})", source.display());
        None
      }
    }
  }

  /// 겹치지 않는 임시 파일 이름: 프로세스 번호, 순번, 시각.
  fn temp_file() -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.subsec_nanos());
    std::env::temp_dir().join(format!("seolhap-favicons-{}-{n}-{nanos:09}.db", std::process::id()))
  }
}

// ── 다른 OS ────────────────────────────────────────────────

#[cfg(not(windows))]
mod imp {
  use std::path::Path;

  /// 지원 대상이 아니다. 빌드만 되게 한다. 값을 만들 수 없는 형이라 `open`은 늘 `None`이다.
  pub enum Database {}

  impl Database {
    pub fn open(_profile_dir: &Path) -> Option<Database> {
      None
    }

    pub fn icon_for(&self, _page_url: &str) -> Option<Vec<u8>> {
      match *self {}
    }
  }
}

// ── 테스트 ─────────────────────────────────────────────────

#[cfg(all(test, windows))]
mod tests {
  use std::ffi::{CString, c_char, c_int, c_void};
  use std::path::PathBuf;
  use std::ptr::{null, null_mut};

  use windows::Win32::System::LibraryLoader::GetProcAddress;
  use windows::core::s;

  use super::imp::{Api, Handle, Lookup, SQLITE_OK, SQLITE_TRANSIENT, api, is_png, module};
  use super::*;
  use crate::links::bookmarks;
  use crate::storage::testing::TempDir;

  const SQLITE_DONE: c_int = 101;
  const SQLITE_OPEN_READWRITE_CREATE: c_int = 2 | 4;

  type Exec = unsafe extern "system" fn(Handle, *const c_char, *const c_void, *mut c_void, *mut *mut c_char) -> c_int;
  type BindBlob = unsafe extern "system" fn(Handle, c_int, *const c_void, c_int, isize) -> c_int;

  /// 같은 DLL로 만드는 가짜 `Favicons`. 표의 모양은 크롬의 것을 따랐다.
  struct Fake {
    api: &'static Api,
    exec: Exec,
    bind_blob: BindBlob,
    db: Handle,
  }

  impl Fake {
    fn create(profile_dir: &Path) -> Fake {
      let api = api().expect("winsqlite3.dll을 쓸 수 없어요");
      let module = module().unwrap();
      let exec: Exec = unsafe { std::mem::transmute(GetProcAddress(module, s!("sqlite3_exec")).unwrap()) };
      let bind_blob: BindBlob = unsafe { std::mem::transmute(GetProcAddress(module, s!("sqlite3_bind_blob")).unwrap()) };

      let name = CString::new(profile_dir.join("Favicons").to_str().unwrap()).unwrap();
      let mut db = null_mut();
      assert_eq!(unsafe { (api.open_v2)(name.as_ptr(), &mut db, SQLITE_OPEN_READWRITE_CREATE, null()) }, SQLITE_OK);
      let fake = Fake { api, exec, bind_blob, db };
      fake.run(
        "CREATE TABLE favicons(id INTEGER PRIMARY KEY, url LONGVARCHAR NOT NULL, icon_type INTEGER DEFAULT 1);
         CREATE TABLE favicon_bitmaps(id INTEGER PRIMARY KEY, icon_id INTEGER NOT NULL, last_updated INTEGER DEFAULT 0, image_data BLOB, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0, last_requested INTEGER DEFAULT 0);
         CREATE TABLE icon_mapping(id INTEGER PRIMARY KEY, page_url LONGVARCHAR NOT NULL, icon_id INTEGER);
         CREATE INDEX icon_mapping_page_url_idx ON icon_mapping(page_url);",
      );
      fake
    }

    fn run(&self, sql: &str) {
      let sql = CString::new(sql).unwrap();
      assert_eq!(unsafe { (self.exec)(self.db, sql.as_ptr(), null(), null_mut(), null_mut()) }, SQLITE_OK, "{sql:?}");
    }

    /// 아이콘 하나에 그림 하나를 더한다.
    fn bitmap(&self, icon_id: i32, width: i32, data: &[u8]) -> &Fake {
      let sql = CString::new(format!("INSERT INTO favicon_bitmaps(icon_id, image_data, width, height) VALUES ({icon_id}, ?1, {width}, {width})")).unwrap();
      let mut statement = null_mut();
      unsafe {
        assert_eq!((self.api.prepare_v2)(self.db, sql.as_ptr(), -1, &mut statement, null_mut()), SQLITE_OK);
        assert_eq!((self.bind_blob)(statement, 1, data.as_ptr().cast(), data.len() as c_int, SQLITE_TRANSIENT), SQLITE_OK);
        assert_eq!((self.api.step)(statement), SQLITE_DONE);
        assert_eq!((self.api.finalize)(statement), SQLITE_OK);
      }
      self
    }

    /// 쪽 주소를 아이콘에 잇는다. 주소에 작은따옴표가 없어야 한다.
    fn map(&self, page_url: &str, icon_id: i32) -> &Fake {
      self.run(&format!("INSERT INTO icon_mapping(page_url, icon_id) VALUES ('{page_url}', {icon_id})"));
      self
    }

    fn finish(self) {
      assert_eq!(unsafe { (self.api.close)(self.db) }, SQLITE_OK);
    }
  }

  /// PNG 서명으로 시작하는 바이트. `tag`로 서로 구별한다.
  fn png(tag: u8) -> Vec<u8> {
    let mut bytes = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend([tag; 24]);
    bytes
  }

  /// 가짜 프로필 폴더. 아이콘 번호와 그림:
  /// 1 = 16px과 32px, 2 = 64px, 3 = 16px뿐, 4 = PNG가 아닌 32px, 5 = 128px(남의 사이트), 6 = 너무 큰 32px과 24px.
  fn fake_profile(tmp: &TempDir) -> PathBuf {
    let dir = tmp.path().join("Default");
    std::fs::create_dir_all(&dir).unwrap();
    let fake = Fake::create(&dir);
    let mut huge = png(60);
    huge.resize(2 * 1024 * 1024 + 1, 0);

    fake.bitmap(1, 16, &png(16)).bitmap(1, 32, &png(32)).bitmap(2, 64, &png(64)).bitmap(3, 16, &png(3));
    fake.bitmap(4, 32, b"\xFF\xD8\xFF\xE0 JFIF, not a png").bitmap(5, 128, &png(128)).bitmap(6, 32, &huge).bitmap(6, 24, &png(24));
    fake.map("https://example.com/docs/page", 1).map("https://example.com/big", 2);
    fake.map("https://small.example/", 3).map("https://small.example/other", 3);
    fake.map("https://jpeg.example/", 4);
    // 출처가 비슷해 보이지만 다른 사이트들.
    fake.map("https://example.com.evil.test/", 5).map("https://example.community/", 5).map("http://example.com/", 5).map("https://example.com:8443/", 5);
    fake.map("https://axb.example/", 5).map("https://a%b.example/", 5);
    fake.map("https://huge.example/", 6);
    fake.map("https://only.example/", 2);
    fake.finish();
    dir
  }

  #[test]
  fn 정확히_같은_주소의_가장_큰_그림을_준다() {
    let tmp = TempDir::new("favicons-exact");
    let db = FaviconDb::open(&fake_profile(&tmp)).unwrap();
    // 같은 출처에 더 큰 것(64px)이 있어도 그 주소의 것(32px)을 준다. 16px은 고르지 않는다.
    assert_eq!(db.icon_for("https://example.com/docs/page"), Some(png(32)));
    assert_eq!(db.icon_for("https://example.com/big"), Some(png(64)));
    // 여러 번 물어도 같다 (문장을 다시 쓴다).
    assert_eq!(db.icon_for("https://example.com/docs/page"), Some(png(32)));
    // 앞뒤 공백, 스킴과 호스트의 대소문자, 빈 경로는 브라우저가 적는 모양으로 맞춰 찾는다.
    assert_eq!(db.icon_for("  HTTPS://Only.Example  "), Some(png(64)));
  }

  #[test]
  fn 같은_주소가_없으면_같은_출처에서_찾는다() {
    let tmp = TempDir::new("favicons-origin");
    let db = FaviconDb::open(&fake_profile(&tmp)).unwrap();
    // 같은 출처에서 가장 큰 것. 비슷해 보이는 다른 출처(128px)는 고르지 않는다.
    assert_eq!(db.icon_for("https://example.com/elsewhere?x=1#y"), Some(png(64)));
    assert_eq!(db.icon_for("https://example.com"), Some(png(64)));
    assert_eq!(db.icon_for("https://EXAMPLE.com/"), Some(png(64)));
    // 스킴과 포트가 다르면 다른 출처다.
    assert_eq!(db.icon_for("http://example.com/page"), Some(png(128)));
    assert_eq!(db.icon_for("https://example.com:8443/page"), Some(png(128)));
    assert_eq!(db.icon_for("https://example.com:9000/page"), None);
    // 주소에 든 `_`와 `%`는 아무 글자로 읽히지 않는다.
    assert_eq!(db.icon_for("https://a_b.example/"), None);
    assert_eq!(db.icon_for("https://a%.example/"), None);
    assert_eq!(db.icon_for("https://%/"), None);
  }

  #[test]
  fn 쓸_수_없는_그림뿐이면_없다고_한다() {
    let tmp = TempDir::new("favicons-none");
    let db = FaviconDb::open(&fake_profile(&tmp)).unwrap();
    // 16px뿐 (정확히 같은 주소로도, 같은 출처로도)
    assert_eq!(db.icon_for("https://small.example/"), None);
    assert_eq!(db.icon_for("https://small.example/third"), None);
    // PNG가 아님
    assert_eq!(db.icon_for("https://jpeg.example/"), None);
    // 2MB를 넘는 것은 버리고 그다음 것을 준다
    assert_eq!(db.icon_for("https://huge.example/"), Some(png(24)));
    // 없는 주소, 웹 주소가 아닌 것
    assert_eq!(db.icon_for("https://nowhere.example/"), None);
    for url in ["", "example.com", "javascript:alert(1)", "file:///c:/x", "https://example.com/' OR 1=1 --"] {
      assert_eq!(db.icon_for(url), None, "{url:?}");
    }
  }

  #[test]
  fn 파일이_없거나_sqlite가_아니면_열지_못한다() {
    let tmp = TempDir::new("favicons-missing");
    assert!(FaviconDb::open(tmp.path()).is_none());
    assert!(FaviconDb::open(&tmp.path().join("없는 폴더")).is_none());

    // SQLite 파일이 아닌 것, 표가 없는 SQLite 파일, 폴더.
    let garbage = tmp.path().join("garbage");
    std::fs::create_dir_all(&garbage).unwrap();
    std::fs::write(garbage.join("Favicons"), "SQLite가 아니에요".repeat(100)).unwrap();
    assert!(FaviconDb::open(&garbage).is_none());

    let empty = tmp.path().join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    std::fs::write(empty.join("Favicons"), "").unwrap();
    assert!(FaviconDb::open(&empty).is_none());

    let folder = tmp.path().join("folder");
    std::fs::create_dir_all(folder.join("Favicons")).unwrap();
    assert!(FaviconDb::open(&folder).is_none());
  }

  #[test]
  fn 놓으면_임시_파일을_지운다() {
    let tmp = TempDir::new("favicons-drop");
    let profile = fake_profile(&tmp);
    let original = std::fs::read(profile.join("Favicons")).unwrap();

    let db = FaviconDb::open(&profile).unwrap();
    let temp = db.0.temp.clone();
    assert!(temp.is_file());
    assert!(temp.starts_with(std::env::temp_dir()));
    assert_ne!(temp, profile.join("Favicons"));
    // 둘을 함께 열어도 서로 다른 파일을 쓴다.
    let second = FaviconDb::open(&profile).unwrap();
    assert_ne!(second.0.temp, temp);
    assert_eq!(second.icon_for("https://example.com/big"), Some(png(64)));
    drop(second);

    assert_eq!(db.icon_for("https://example.com/big"), Some(png(64)));
    drop(db);
    assert!(!temp.exists());
    // 원본은 그대로다.
    assert_eq!(std::fs::read(profile.join("Favicons")).unwrap(), original);
  }

  #[test]
  fn 열지_못한_파일의_임시_복사본도_지운다() {
    let tmp = TempDir::new("favicons-cleanup");
    std::fs::write(tmp.path().join("Favicons"), "x".repeat(4096)).unwrap();
    let mine = |name: &str| name.starts_with(&format!("seolhap-favicons-{}-", std::process::id()));
    let size_4096 = || std::fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|e| mine(&e.file_name().to_string_lossy()) && e.metadata().is_ok_and(|m| m.len() == 4096)).count();
    assert!(FaviconDb::open(tmp.path()).is_none());
    // 이 크기의 복사본은 이 테스트만 만든다.
    assert_eq!(size_4096(), 0);
  }

  #[test]
  fn 다른_스레드로_넘겨_쓸_수_있다() {
    let tmp = TempDir::new("favicons-send");
    let db = FaviconDb::open(&fake_profile(&tmp)).unwrap();
    let icon = std::thread::spawn(move || db.icon_for("https://example.com/big")).join().unwrap();
    assert_eq!(icon, Some(png(64)));
  }

  #[test]
  fn 찾을_주소를_만든다() {
    let plain = Lookup::of("https://example.com/a?b#c").unwrap();
    assert_eq!(plain, Lookup { exact: vec!["https://example.com/a?b#c".into()], from: "https://example.com/".into(), before: "https://example.com0".into() });

    // 호스트는 소문자로, 빈 경로는 `/`로 바꾼 것도 찾는다. 경로의 대소문자는 그대로다.
    assert_eq!(Lookup::of(" HTTP://Example.COM:8080 ").unwrap().exact, ["http://Example.COM:8080", "http://example.com:8080/"]);
    assert_eq!(Lookup::of("https://Example.com/Path").unwrap().exact, ["https://Example.com/Path", "https://example.com/Path"]);
    assert_eq!(Lookup::of("https://example.com?q=1").unwrap().exact, ["https://example.com?q=1", "https://example.com/?q=1"]);
    // 출처에는 사용자 이름이 들지 않는다.
    let with_user = Lookup::of("https://me:pw@example.com/x").unwrap();
    assert_eq!((with_user.from.as_str(), with_user.before.as_str()), ("https://example.com/", "https://example.com0"));

    assert_eq!(Lookup::of("javascript:alert(1)"), None);
    assert_eq!(Lookup::of(""), None);
  }

  #[test]
  fn png_서명을_알아본다() {
    assert!(is_png(&png(1)));
    assert!(is_png(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
    assert!(!is_png(&[0x89, 0x50, 0x4E, 0x47]));
    assert!(!is_png(b"GIF89a"));
    assert!(!is_png(b""));
  }

  /// 이 PC의 진짜 브라우저 프로필에 대고 읽기만 해 본다. 수만 출력한다 (제목과 주소는 출력하지 않는다).
  /// `cargo test --lib links:: -- --ignored --nocapture`
  #[test]
  #[ignore = "이 PC의 브라우저 프로필을 읽는다 (읽기만)"]
  fn 진짜_프로필을_읽어_본다() {
    let roots = bookmarks::user_data_dirs();
    let profiles = bookmarks::scan_in(&roots);
    println!("프로필 {}개 (즐겨찾기가 있는 것)", profiles.len());

    for (i, profile) in profiles.iter().enumerate() {
      let dir = bookmarks::profile_dir(&roots, profile.browser, &profile.profile).expect("찾은 프로필의 폴더가 있어야 해요");
      let keys: Vec<String> = profile.groups.iter().map(|group| group.key.clone()).collect();
      let collected = bookmarks::collect(&dir, &keys);
      let links: Vec<&bookmarks::Bookmark> = collected.iter().flat_map(|group| &group.links).collect();
      assert_eq!(collected.len(), profile.groups.len());
      assert_eq!(links.len(), profile.groups.iter().map(|group| group.count).sum::<usize>());

      match FaviconDb::open(&dir) {
        Some(db) => {
          let temp = db.0.temp.clone();
          let icons: Vec<Vec<u8>> = links.iter().filter_map(|link| db.icon_for(&link.url)).collect();
          assert!(icons.iter().all(|icon| is_png(icon) && icon.len() <= 2 * 1024 * 1024));
          drop(db);
          assert!(!temp.exists());
          println!("프로필 {i} ({}): 묶음 {}개, 주소 {}개, 아이콘 {}/{}", profile.browser, profile.groups.len(), links.len(), icons.len(), links.len());
        }
        None => println!("프로필 {i} ({}): 묶음 {}개, 주소 {}개, Favicons를 열지 못했어요", profile.browser, profile.groups.len(), links.len()),
      }
    }
  }
}
