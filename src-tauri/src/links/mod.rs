//! 링크 쪽 기능.
//!
//! - `url.rs` 주소 검증과 정규화 (2단계)
//! - `browser.rs` 기본 브라우저나 지정한 브라우저로 주소 열기
//! - `bookmarks.rs` 크롬·엣지·웨일의 즐겨찾기 파일 읽기
//! - `favicons.rs` 브라우저가 저장해 둔 사이트 아이콘 읽기
//! - `online.rs` 인터넷에서 사이트 아이콘 받기 (설정에서 켰을 때만. 하나뿐인 네트워크 호출)
//! - `commands.rs` 링크 서랍 명령 (`open_link`, `bookmarks_scan`, `bookmarks_import`)

pub mod bookmarks;
pub mod browser;
pub mod commands;
pub mod favicons;
pub mod online;
pub mod url;
