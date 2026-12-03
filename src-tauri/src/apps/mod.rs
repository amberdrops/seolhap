//! 앱 서랍의 Windows 쪽 일 (docs/03-architecture.md 6절).
//!
//! - `resolve.rs` 놓인 파일이 서랍에 넣을 수 있는 실행파일인지 가리고, 넣을 내용을 만든다
//! - `lnk.rs` `.lnk` 해석 (대상, 인자, 작업 폴더, 아이콘 위치)
//! - `icon.rs` 아이콘 추출 → PNG
//! - `icons.rs` 데이터 폴더의 `icons/`: 저장, 지우기, 주인 없는 파일 정리
//! - `launch.rs` 실행, 파일 위치 열기
//! - `commands.rs` 창이 부르는 명령
//!
//! Windows 전용 호출은 각 파일 안에서 `#[cfg(windows)]`로 감싸고 다른 OS용 빈 구현을 둔다.

pub mod commands;
pub mod icon;
pub mod icons;
pub mod launch;
pub mod lnk;
pub mod resolve;
