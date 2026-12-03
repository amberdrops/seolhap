//! OS에 따라 달라지는 호출. Windows 전용 코드는 `windows.rs`에 두고,
//! 다른 OS에서는 아무 일도 하지 않는 `stub.rs`가 대신한다.

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::*;

#[cfg(not(windows))]
mod stub;
#[cfg(not(windows))]
pub use self::stub::*;
