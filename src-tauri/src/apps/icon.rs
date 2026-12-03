//! 아이콘 추출 → PNG (docs/03-architecture.md 6절).
//!
//! 셸에서 그림을 받아(`IShellItemImageFactory::GetImage`, 안 되면 `HICON`) 픽셀을 고친 뒤
//! `png` 크레이트로 적는다. 픽셀을 고치는 일(색 순서, 알파, 여백 자르기)은 OS를 모르는 순수한 계산이다.
//!
//! 셸은 큰 아이콘이 없는 파일(48px짜리뿐인 옛 프로그램 등)의 아이콘을 256px로 키우지 않고
//! 256 캔버스 한가운데에 작게(48px쯤) 그린 뒤 캔버스에 옅은 테두리를 두른다. 그래서 앱 아이콘은
//! 테두리와 투명한 여백을 잘라 그림이 꽉 차게 한다 (`trim_framed`). 결과는 256px보다 작을 수 있다.

use std::path::Path;

use super::lnk;
use super::resolve::{self, IconSource};

/// 셸에 청하는 크기이자 결과의 한 변 최대값 (px).
const SIZE: u32 = 256;

/// 앱 아이콘을 PNG로 뽑는다. 정사각형, 한 변 256px 이하. 실패하면 None.
/// 어느 스레드에서 불러도 된다.
pub fn extract(source: &IconSource) -> Option<Vec<u8>> {
  encode(&imp::icon(source)?)
}

/// 사용자가 고른 파일(그림 png/jpg/bmp/ico, 또는 exe/lnk)을 아이콘용 PNG로 바꾼다.
/// 정사각형, 한 변 256px 이하. 실패하면 None. 어느 스레드에서 불러도 된다.
pub fn from_image(path: &Path) -> Option<Vec<u8>> {
  let text = path.to_str()?;
  let extension = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();

  if extension == "lnk" {
    // 바로가기 파일의 셸 아이콘에는 화살표가 붙는다. 바로가기가 가리키는 아이콘을 직접 뽑는다.
    // 대상도 아이콘 지정도 없는 바로가기(스토어 앱 등)와 읽지 못한 바로가기는 화살표가 붙더라도 셸 아이콘을 쓴다.
    let own = || IconSource::File(text.to_string());
    let source = match lnk::read(path).map(|shortcut| resolve::shortcut_icon(&shortcut)) {
      Ok(IconSource::File(target)) if target.is_empty() => own(),
      Ok(source) => source,
      Err(_) => own(),
    };
    return extract(&source);
  }
  if resolve::is_executable_name(text) {
    return extract(&IconSource::File(text.to_string()));
  }
  // 그림: 셸의 미리 보기 그림을 정사각형 캔버스 가운데에 놓는다. 여백은 자르지 않는다 (그림에 든 여백은 고른 사람의 뜻이다).
  match imp::thumbnail(text) {
    Some(image) => encode(&pad_to_square(&image)),
    // .ico는 미리 보기가 아니라 아이콘으로 나온다.
    None if extension == "ico" => extract(&IconSource::File(text.to_string())),
    None => None,
  }
}

// ── 픽셀 (순수한 계산) ─────────────────────────────────────

/// 그림 한 장. 픽셀마다 R, G, B, A 4바이트(곱하지 않은 알파)이고 위에서 아래로 놓인다.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Image {
  width: u32,
  height: u32,
  pixels: Vec<u8>,
}

impl Image {
  /// GDI가 준 픽셀(B, G, R, A. 미리 곱한 알파)로 만든다. 크기가 맞지 않으면 None.
  fn from_gdi(width: u32, height: u32, mut pixels: Vec<u8>) -> Option<Image> {
    if width == 0 || height == 0 || pixels.len() != width as usize * height as usize * 4 {
      return None;
    }
    gdi_to_rgba(&mut pixels);
    Some(Image { width, height, pixels })
  }

  fn alpha(&self, x: u32, y: u32) -> u8 {
    self.pixels[(y as usize * self.width as usize + x as usize) * 4 + 3]
  }
}

/// B, G, R, A(미리 곱한 알파) → R, G, B, A(곱하지 않은 알파). 제자리에서 바꾼다.
///
/// 알파가 전부 0이면 알파가 없는 그림(JPG, BMP의 미리 보기 등)이므로 불투명하게 만든다.
fn gdi_to_rgba(pixels: &mut [u8]) {
  let opaque = pixels.chunks_exact(4).all(|p| p[3] == 0);
  for p in pixels.chunks_exact_mut(4) {
    let alpha = if opaque { 255 } else { p[3] };
    let straight = |c: u8| match alpha {
      0 => 0,
      255 => c,
      // 반올림. 곱한 값이 알파보다 큰 이상한 픽셀은 255에서 멈춘다.
      a => ((u32::from(c) * 255 + u32::from(a) / 2) / u32::from(a)).min(255) as u8,
    };
    let (b, g, r) = (p[0], p[1], p[2]);
    p[0] = straight(r);
    p[1] = straight(g);
    p[2] = straight(b);
    p[3] = alpha;
  }
}

/// 알파가 없는 옛 아이콘에 마스크로 알파를 채운다. 마스크가 검은 곳이 보이는 곳이다.
/// 둘 다 GDI 픽셀(4바이트)이고 길이가 같다.
fn apply_mask(pixels: &mut [u8], mask: &[u8]) {
  for (p, m) in pixels.chunks_exact_mut(4).zip(mask.chunks_exact(4)) {
    let visible = m[0] == 0 && m[1] == 0 && m[2] == 0;
    if visible {
      p[3] = 255;
    } else {
      p.fill(0);
    }
  }
}

/// 투명한 여백을 잘라 낸다: 보이는 픽셀을 모두 감싸는 사각형을 구하고,
/// 그것을 가운데에 둔 정사각형을 돌려준다. 완전히 투명하면 None.
fn trim(image: &Image) -> Option<Image> {
  Some(crop(image, bounds(image, 0)?))
}

/// 셸이 그려 준 아이콘(`GetImage`)의 여백을 잘라 낸다.
///
/// 큰 아이콘이 없는 파일이면 셸은 작은 아이콘을 캔버스 한가운데에 작게(48px쯤) 그린 다음
/// 캔버스 가장자리에 옅은 테두리를 두른다 (Windows 11에서 5px. 탐색기의 "아주 큰 아이콘" 보기에서 보이는 그 테두리).
/// 테두리까지 그림으로 치면 자를 것이 없으므로, 가장자리와 뚝 떨어진 그림이 있으면 그것만 남긴다.
/// (이 PC의 exe 1039개 가운데 147개가 이 꼴이었고, 잘라 낸 그림은 31~48px이었다.)
fn trim_framed(image: &Image) -> Option<Image> {
  let island = bounds(image, FRAME).filter(|b| {
    let clear = FRAME + GAP;
    b.left >= clear && b.top >= clear && b.right + clear < image.width && b.bottom + clear < image.height
  });
  match island {
    Some(bounds) => Some(crop(image, bounds)),
    None => trim(image),
  }
}

/// 셸의 테두리가 들어갈 수 있는 가장자리 폭 (px).
const FRAME: u32 = 8;
/// 테두리와 그림 사이에 비어 있어야 하는 폭 (px). 이만큼 떨어져 있어야 "따로 그린 작은 아이콘"으로 본다.
const GAP: u32 = 8;

/// 보이는 픽셀을 모두 감싸는 사각형 (양 끝 포함).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Bounds {
  left: u32,
  top: u32,
  right: u32,
  bottom: u32,
}

/// 가장자리에서 `inset`만큼 들어간 안쪽만 보고 구한 `Bounds`. 보이는 픽셀이 없으면 None.
fn bounds(image: &Image, inset: u32) -> Option<Bounds> {
  let mut found: Option<Bounds> = None;
  for y in inset..image.height.saturating_sub(inset) {
    for x in inset..image.width.saturating_sub(inset) {
      if image.alpha(x, y) != 0 {
        let b = found.get_or_insert(Bounds { left: x, top: y, right: x, bottom: y });
        b.left = b.left.min(x);
        b.right = b.right.max(x);
        b.top = b.top.min(y);
        b.bottom = b.bottom.max(y);
      }
    }
  }
  found
}

/// 사각형만 떼어 내 정사각형 가운데에 놓는다.
fn crop(image: &Image, b: Bounds) -> Image {
  pad_to_square(&copy(image, b.left, b.top, b.right - b.left + 1, b.bottom - b.top + 1))
}

/// 투명한 정사각형 캔버스의 가운데에 그림을 놓는다. 이미 정사각형이면 그대로다.
fn pad_to_square(image: &Image) -> Image {
  let side = image.width.max(image.height);
  if image.width == image.height {
    return image.clone();
  }
  let (dx, dy) = ((side - image.width) / 2, (side - image.height) / 2);
  let mut pixels = vec![0u8; side as usize * side as usize * 4];
  let row = image.width as usize * 4;
  for y in 0..image.height as usize {
    let from = y * row;
    let to = ((y + dy as usize) * side as usize + dx as usize) * 4;
    pixels[to..to + row].copy_from_slice(&image.pixels[from..from + row]);
  }
  Image { width: side, height: side, pixels }
}

/// 그림의 한 부분을 떼어 낸다. 범위는 그림 안이어야 한다.
fn copy(image: &Image, left: u32, top: u32, width: u32, height: u32) -> Image {
  let mut pixels = Vec::with_capacity(width as usize * height as usize * 4);
  for y in top..top + height {
    let from = (y as usize * image.width as usize + left as usize) * 4;
    pixels.extend_from_slice(&image.pixels[from..from + width as usize * 4]);
  }
  Image { width, height, pixels }
}

/// PNG로 적는다. 정사각형이 아니거나 한 변이 256px을 넘으면 None (그런 그림은 여기까지 오지 않아야 한다).
fn encode(image: &Image) -> Option<Vec<u8>> {
  if image.width != image.height || image.width == 0 || image.width > SIZE {
    return None;
  }
  let mut out = Vec::new();
  let mut encoder = png::Encoder::new(&mut out, image.width, image.height);
  encoder.set_color(png::ColorType::Rgba);
  encoder.set_depth(png::BitDepth::Eight);
  let mut writer = encoder.write_header().ok()?;
  writer.write_image_data(&image.pixels).ok()?;
  writer.finish().ok()?;
  Some(out)
}

// ── Windows ────────────────────────────────────────────────

#[cfg(windows)]
mod imp {
  use std::ffi::c_void;
  use std::sync::{Mutex, MutexGuard, PoisonError};
  use std::time::Duration;

  use windows::Win32::Foundation::SIZE as Extent;
  use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC, GdiFlush, GetDIBits, GetObjectW,
    HBITMAP, HDC, HGDIOBJ, SelectObject,
  };
  use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
  use windows::Win32::UI::Shell::{
    IShellItemImageFactory, SHCreateItemFromParsingName, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGetFileInfoW, SIIGBF, SIIGBF_ICONONLY,
    SIIGBF_THUMBNAILONLY,
  };
  use windows::Win32::UI::WindowsAndMessaging::{DI_FLAGS, DI_MASK, DI_NORMAL, DrawIconEx, GetIconInfo, HICON, ICONINFO, PrivateExtractIconsW};
  use windows::core::{HRESULT, Owned, PCWSTR};

  use super::super::lnk::{wide, with_com};
  use super::{Image, IconSource, SIZE, apply_mask, trim, trim_framed};

  /// 받아들이는 비트맵의 한 변 최대값. 셸이 이상한 크기를 주어도 메모리를 한없이 잡지 않게 한다.
  const MAX_SIDE: i32 = 1024;

  /// 셸이 "아직 준비되지 않았다"고 할 때 다시 청하는 횟수와 그 사이에 쉬는 시간 (모두 0.5초).
  const PENDING_TRIES: u32 = 20;
  const PENDING_WAIT: Duration = Duration::from_millis(25);
  /// "아직 준비되지 않았다". `windows` 크레이트 0.62의 `Win32::Foundation`에는 이 상수가 없다.
  const E_PENDING: HRESULT = HRESULT(0x8000000A_u32 as i32);

  /// 여백을 잘라 낸 앱 아이콘.
  pub fn icon(source: &IconSource) -> Option<Image> {
    let _one_at_a_time = shell_turn();
    with_com(|| match source {
      IconSource::File(path) => file_icon(path),
      IconSource::Indexed { path, index } => indexed_icon(path, *index).or_else(|| file_icon(path)),
    })
    .flatten()
  }

  /// 그림 파일의 미리 보기. 비율을 지켜 256px 안에 맞춘 크기로 온다 (작은 그림은 키우지 않는다).
  pub fn thumbnail(path: &str) -> Option<Image> {
    let _one_at_a_time = shell_turn();
    with_com(|| shell_image(path, SIIGBF_THUMBNAILONLY)).flatten()
  }

  /// 셸에서 그림을 받는 일은 한 번에 하나씩 한다.
  ///
  /// 여러 스레드가 함께 청하면 셸이 "아직 준비되지 않았다"(`E_PENDING`)며 거절하고,
  /// 그동안에는 `SHGetFileInfoW`도 아이콘 없이 돌아온다 (테스트를 나란히 돌려 확인).
  pub(super) fn shell_turn() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
  }

  /// 파일의 셸 아이콘. 탐색기가 보여 주는 그 아이콘이다 (`.lnk`면 화살표가 붙는다).
  fn file_icon(path: &str) -> Option<Image> {
    shell_image(path, SIIGBF_ICONONLY).and_then(|image| trim_framed(&image)).or_else(|| large_icon(path))
  }

  /// `IShellItemImageFactory::GetImage`. COM 스레드에서 부른다.
  fn shell_image(path: &str, flags: SIIGBF) -> Option<Image> {
    let path = wide(path);
    let factory: IShellItemImageFactory = unsafe { SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None) }.ok()?;
    let size = Extent { cx: SIZE as i32, cy: SIZE as i32 };
    let mut waited = 0;
    let bitmap = loop {
      match unsafe { factory.GetImage(size, flags) } {
        Ok(bitmap) => break unsafe { Owned::new(bitmap) },
        // 셸이 그 아이콘을 아직 뽑는 중이다. 잠깐 기다렸다 다시 청한다.
        // (`shell_turn`으로 줄을 세운 뒤로는 테스트에서 보이지 않았다. 만일을 위해 남겨 둔다.)
        Err(error) if error.code() == E_PENDING && waited < PENDING_TRIES => {
          waited += 1;
          std::thread::sleep(PENDING_WAIT);
        }
        Err(_) => return None,
      }
    };
    bitmap_image(*bitmap)
  }

  /// `SHGetFileInfoW`의 큰 아이콘(보통 32px). `GetImage`가 안 될 때 쓴다. COM 스레드에서 부른다.
  pub(super) fn large_icon(path: &str) -> Option<Image> {
    let path = wide(path);
    let mut info = SHFILEINFOW::default();
    let size = size_of::<SHFILEINFOW>() as u32;
    let found = unsafe { SHGetFileInfoW(PCWSTR(path.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(0), Some(&mut info), size, SHGFI_ICON | SHGFI_LARGEICON) };
    let icon = unsafe { Owned::new(info.hIcon) };
    if found == 0 || icon.is_invalid() {
      return None;
    }
    icon_image(*icon).and_then(|image| trim(&image))
  }

  /// 파일 안의 아이콘 하나를 256px로 뽑는다. 번호가 음수면 리소스 id다 (`ExtractIconEx`와 같은 관례).
  /// 256px짜리가 없는 아이콘은 Windows가 가장 큰 것을 256px로 늘려 준다 (픽셀이 네모나게 커진다).
  fn indexed_icon(path: &str, index: i32) -> Option<Image> {
    // 이 함수는 260자 버퍼만 받는다. 더 긴 경로는 포기하고 파일의 셸 아이콘으로 넘어간다.
    let source = wide(path);
    let mut name = [0u16; 260];
    name.get_mut(..source.len())?.copy_from_slice(&source);

    let mut icons = [HICON::default()];
    let count = unsafe { PrivateExtractIconsW(&name, index, SIZE as i32, SIZE as i32, Some(&mut icons), None, 0) };
    let icon = unsafe { Owned::new(icons[0]) };
    // 파일을 찾지 못하면 0xFFFFFFFF, 아이콘이 없으면 0이 온다.
    if count == 0 || count == u32::MAX || icon.is_invalid() {
      return None;
    }
    icon_image(*icon).and_then(|image| trim(&image))
  }

  // ── GDI ──────────────────────────────────────────────────

  /// 메모리 DC. 놓일 때 지운다.
  struct MemoryDc(HDC);

  impl MemoryDc {
    fn new() -> Option<MemoryDc> {
      let dc = unsafe { CreateCompatibleDC(None) };
      (!dc.is_invalid()).then_some(MemoryDc(dc))
    }
  }

  impl Drop for MemoryDc {
    fn drop(&mut self) {
      let _ = unsafe { DeleteDC(self.0) };
    }
  }

  /// 32비트, 위에서 아래로 놓인 비트맵의 머리말.
  fn top_down(width: i32, height: i32) -> BITMAPINFO {
    BITMAPINFO {
      bmiHeader: BITMAPINFOHEADER {
        biSize: size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width,
        // 음수면 첫 줄이 맨 위다.
        biHeight: -height,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
      },
      ..Default::default()
    }
  }

  /// 비트맵의 폭과 높이. 너무 크거나 읽지 못하면 None.
  fn bitmap_size(bitmap: HBITMAP) -> Option<(i32, i32)> {
    let mut info = BITMAP::default();
    let read = unsafe { GetObjectW(HGDIOBJ(bitmap.0), size_of::<BITMAP>() as i32, Some(&mut info as *mut BITMAP as *mut c_void)) };
    let (width, height) = (info.bmWidth, info.bmHeight.abs());
    (read != 0 && (1..=MAX_SIDE).contains(&width) && (1..=MAX_SIDE).contains(&height)).then_some((width, height))
  }

  /// 비트맵(`GetImage`가 준 것)의 픽셀을 읽는다. 비트맵은 지우지 않는다.
  fn bitmap_image(bitmap: HBITMAP) -> Option<Image> {
    let (width, height) = bitmap_size(bitmap)?;
    let dc = MemoryDc::new()?;
    let mut info = top_down(width, height);
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let lines = unsafe { GetDIBits(dc.0, bitmap, 0, height as u32, Some(pixels.as_mut_ptr() as *mut c_void), &mut info, DIB_RGB_COLORS) };
    if lines != height {
      return None;
    }
    Image::from_gdi(width as u32, height as u32, pixels)
  }

  /// 아이콘을 투명한 바탕에 그려 픽셀을 읽는다. 아이콘은 지우지 않는다.
  ///
  /// 색 비트맵을 바로 읽지 않고 그리는 까닭: 알파가 든 아이콘을 0으로 채운 바탕에 그리면
  /// 결과가 늘 "미리 곱한 알파"로 나와 `GetImage`의 비트맵과 같은 길로 처리할 수 있다.
  fn icon_image(icon: HICON) -> Option<Image> {
    let mut info = ICONINFO::default();
    unsafe { GetIconInfo(icon, &mut info) }.ok()?;
    // 둘 다 우리가 지워야 하는 복사본이다.
    let (color, mask) = unsafe { (Owned::new(info.hbmColor), Owned::new(info.hbmMask)) };
    let (width, height) = if color.is_invalid() {
      // 흑백 아이콘은 마스크 하나에 두 그림이 위아래로 들어 있다.
      let (width, height) = bitmap_size(*mask)?;
      (width, height / 2)
    } else {
      bitmap_size(*color)?
    };
    if height == 0 {
      return None;
    }

    let dc = MemoryDc::new()?;
    let mut bits: *mut c_void = std::ptr::null_mut();
    let canvas = unsafe { Owned::new(CreateDIBSection(Some(dc.0), &top_down(width, height), DIB_RGB_COLORS, &mut bits, None, 0).ok()?) };
    if bits.is_null() {
      return None;
    }
    let length = width as usize * height as usize * 4;

    let previous = unsafe { SelectObject(dc.0, HGDIOBJ(canvas.0)) };
    // 바탕을 0으로 채우고 그린 뒤 픽셀을 복사한다.
    let draw = |flags: DI_FLAGS| -> Option<Vec<u8>> {
      unsafe {
        std::ptr::write_bytes(bits as *mut u8, 0, length);
        DrawIconEx(dc.0, 0, 0, icon, width, height, 0, None, flags).ok()?;
        let _ = GdiFlush();
        Some(std::slice::from_raw_parts(bits as *const u8, length).to_vec())
      }
    };
    let pixels = draw(DI_NORMAL).and_then(|mut pixels| {
      // 알파가 전부 0이면 알파가 없는 옛 아이콘이다. 마스크로 보이는 곳을 정한다.
      if pixels.chunks_exact(4).all(|p| p[3] == 0) {
        apply_mask(&mut pixels, &draw(DI_MASK)?);
      }
      Some(pixels)
    });
    // 비트맵을 지우기 전에 DC에서 빼낸다.
    unsafe { SelectObject(dc.0, previous) };

    let pixels = pixels?;
    // 마스크까지 입혔는데 보이는 픽셀이 없으면 빈 아이콘이다 (알파 없는 그림으로 잘못 보지 않게 여기서 거른다).
    if pixels.chunks_exact(4).all(|p| p[3] == 0) {
      return None;
    }
    Image::from_gdi(width as u32, height as u32, pixels)
  }
}

// ── 다른 OS ────────────────────────────────────────────────

#[cfg(not(windows))]
mod imp {
  use super::{Image, IconSource};

  /// 셸이 없다. 빌드만 되게 한다.
  pub fn icon(_source: &IconSource) -> Option<Image> {
    None
  }

  pub fn thumbnail(_path: &str) -> Option<Image> {
    None
  }
}

// ── 테스트 ─────────────────────────────────────────────────

#[cfg(test)]
mod tests {
  use super::*;

  /// 한 글자가 한 픽셀인 그림. `.`은 투명, 그 밖은 불투명한 색.
  fn picture(rows: &[&str]) -> Image {
    let width = rows[0].chars().count() as u32;
    let mut pixels = Vec::new();
    for row in rows {
      assert_eq!(row.chars().count() as u32, width);
      for c in row.chars() {
        pixels.extend_from_slice(match c {
          '.' => &[0, 0, 0, 0],
          'r' => &[255, 0, 0, 255],
          'g' => &[0, 255, 0, 255],
          _ => &[0, 0, 255, 255],
        });
      }
    }
    Image { width, height: rows.len() as u32, pixels }
  }

  /// PNG를 다시 읽는다 (폭, 높이, RGBA).
  pub fn decode(png: &[u8]) -> Image {
    let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
    let mut pixels = vec![0u8; reader.output_buffer_size().unwrap()];
    let frame = reader.next_frame(&mut pixels).unwrap();
    assert_eq!(frame.color_type, png::ColorType::Rgba);
    assert_eq!(frame.bit_depth, png::BitDepth::Eight);
    pixels.truncate(frame.buffer_size());
    Image { width: frame.width, height: frame.height, pixels }
  }

  #[test]
  fn 색_순서를_바꾸고_알파를_나눈다() {
    // B, G, R, A (미리 곱한 알파)
    let mut pixels = vec![
      10, 20, 30, 255, // 불투명: 그대로
      50, 100, 25, 100, // 반투명: 255/100을 곱한다
      0, 0, 0, 0, // 투명
      200, 200, 200, 100, // 곱한 값이 알파보다 큰 이상한 픽셀: 255에서 멈춘다
    ];
    gdi_to_rgba(&mut pixels);
    assert_eq!(pixels, vec![30, 20, 10, 255, 64, 255, 128, 100, 0, 0, 0, 0, 255, 255, 255, 100]);
  }

  #[test]
  fn 알파가_전부_0이면_불투명한_그림이다() {
    let mut pixels = vec![10, 20, 30, 0, 0, 0, 0, 0];
    gdi_to_rgba(&mut pixels);
    assert_eq!(pixels, vec![30, 20, 10, 255, 0, 0, 0, 255]);
  }

  #[test]
  fn 크기가_맞지_않는_픽셀은_받지_않는다() {
    assert!(Image::from_gdi(2, 2, vec![0; 16]).is_some());
    assert!(Image::from_gdi(2, 2, vec![0; 15]).is_none());
    assert!(Image::from_gdi(0, 2, vec![]).is_none());
  }

  #[test]
  fn 마스크가_검은_곳만_보인다() {
    let mut pixels = vec![10, 20, 30, 0, 40, 50, 60, 0];
    let mask = vec![0, 0, 0, 0, 255, 255, 255, 0];
    apply_mask(&mut pixels, &mask);
    assert_eq!(pixels, vec![10, 20, 30, 255, 0, 0, 0, 0]);
  }

  #[test]
  fn 구석에_작게_그려진_아이콘의_여백을_자른다() {
    let image = picture(&["........", ".rg.....", ".bb.....", "........", "........", "........", "........", "........"]);
    assert_eq!(trim(&image), Some(picture(&["rg", "bb"])));
  }

  #[test]
  fn 길쭉한_그림은_정사각형의_가운데에_놓는다() {
    // 가로로 긴 것: 위아래에 투명한 줄이 생긴다
    let wide = picture(&["......", "..rrrr", "..gggg", "......"]);
    assert_eq!(trim(&wide), Some(picture(&["....", "rrrr", "gggg", "...."])));
    // 차이가 홀수면 아래쪽(오른쪽)이 한 줄 더 많다
    let wide_odd = picture(&["rrrr", "...."]);
    assert_eq!(trim(&wide_odd), Some(picture(&["....", "rrrr", "....", "...."])));
    // 세로로 긴 것
    let tall = picture(&["r...", "g...", "b...", "...."]);
    assert_eq!(trim(&tall), Some(picture(&[".r.", ".g.", ".b."])));
  }

  #[test]
  fn 꽉_찬_그림은_그대로다() {
    let full = picture(&["rg", "br"]);
    assert_eq!(trim(&full), Some(full.clone()));
    // 가운데가 비어도 가장자리가 차 있으면 그대로다
    let ring = picture(&["rrr", "r.r", "rrr"]);
    assert_eq!(trim(&ring), Some(ring.clone()));
  }

  #[test]
  fn 완전히_투명하면_없는_것이다() {
    assert_eq!(trim(&picture(&["...", "..."])), None);
    assert_eq!(trim_framed(&picture(&["...", "..."])), None);
  }

  /// 한 변이 `side`인 투명한 캔버스에 불투명한 네모들을 그린다 (왼쪽, 위, 폭, 높이).
  fn canvas(side: u32, boxes: &[(u32, u32, u32, u32)]) -> Image {
    let mut image = Image { width: side, height: side, pixels: vec![0; (side * side * 4) as usize] };
    for &(left, top, width, height) in boxes {
      for y in top..top + height {
        for x in left..left + width {
          let at = ((y * side + x) * 4) as usize;
          image.pixels[at..at + 4].copy_from_slice(&[255, 0, 0, 255]);
        }
      }
    }
    image
  }

  /// 캔버스 가장자리를 따라 두른 테두리 (두께 `width`).
  fn frame(side: u32, width: u32) -> [(u32, u32, u32, u32); 4] {
    [(0, 0, side, width), (0, side - width, side, width), (0, 0, width, side), (side - width, 0, width, side)]
  }

  #[test]
  fn 셸이_두른_테두리는_빼고_가운데_그림만_남긴다() {
    // 256 캔버스, 5px 테두리, 가운데에 48px 아이콘 (Windows 11이 그려 주는 모양)
    let mut boxes = frame(256, 5).to_vec();
    boxes.push((104, 104, 48, 48));
    let framed = canvas(256, &boxes);
    assert_eq!(trim(&framed).unwrap().width, 256, "테두리까지 치면 자를 것이 없다");
    assert_eq!(trim_framed(&framed), Some(canvas(48, &[(0, 0, 48, 48)])));

    // 길쭉한 그림은 정사각형 가운데에 놓인다
    let mut boxes = frame(256, 5).to_vec();
    boxes.push((100, 120, 40, 20));
    assert_eq!(trim_framed(&canvas(256, &boxes)), Some(canvas(40, &[(0, 10, 40, 20)])));
  }

  #[test]
  fn 테두리가_없으면_보통대로_자른다() {
    // 구석에 작게 그려진 아이콘
    assert_eq!(trim_framed(&canvas(256, &[(0, 0, 48, 48)])), Some(canvas(48, &[(0, 0, 48, 48)])));
    // 가운데에 작게 그려진 아이콘
    assert_eq!(trim_framed(&canvas(256, &[(104, 104, 48, 48)])), Some(canvas(48, &[(0, 0, 48, 48)])));
    // 꽉 찬 아이콘
    let full = canvas(256, &[(0, 0, 256, 256)]);
    assert_eq!(trim_framed(&full), Some(full.clone()));
  }

  #[test]
  fn 가장자리까지_이어진_그림은_테두리로_보지_않는다() {
    // 여백이 조금 있는 큰 아이콘 (가장자리에서 10px): 가장자리 띠(8px)와 그림 사이가 8px보다 좁다
    let padded = canvas(256, &[(10, 10, 236, 236)]);
    assert_eq!(trim_framed(&padded).unwrap().width, 236);
    // 가장자리의 얇은 선과 그 안쪽 그림이 붙어 있는 아이콘: 선도 그림이다
    let mut boxes = frame(256, 2).to_vec();
    boxes.push((12, 12, 232, 232));
    assert_eq!(trim_framed(&canvas(256, &boxes)).unwrap().width, 256);
    // 작은 그림에는 가장자리 띠가 그림 전체를 덮는다
    assert_eq!(trim_framed(&canvas(16, &[(2, 2, 12, 12)])).unwrap().width, 12);
    assert_eq!(trim_framed(&canvas(32, &frame(32, 2))).unwrap().width, 32);
  }

  #[test]
  fn 반투명한_픽셀도_그림에_든다() {
    let mut image = picture(&["...", "...", "..."]);
    image.pixels[(1 * 3 + 2) * 4 + 3] = 1;
    let trimmed = trim(&image).unwrap();
    assert_eq!((trimmed.width, trimmed.height), (1, 1));
    assert_eq!(trimmed.pixels[3], 1);
  }

  #[test]
  fn 정사각형_캔버스는_여백을_자르지_않고_맞춘다() {
    let image = picture(&["....", ".rr."]);
    assert_eq!(pad_to_square(&image), picture(&["....", "....", ".rr.", "...."]));
    let square = picture(&["..", ".r"]);
    assert_eq!(pad_to_square(&square), square);
  }

  #[test]
  fn png로_적고_다시_읽으면_같다() {
    let image = picture(&["rg.", "b.r", ".gb"]);
    let png = encode(&image).unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(decode(&png), image);
  }

  #[test]
  fn 정사각형이_아니거나_너무_크면_적지_않는다() {
    assert!(encode(&picture(&["rg"])).is_none());
    let side = SIZE + 1;
    assert!(encode(&Image { width: side, height: side, pixels: vec![255; (side * side * 4) as usize] }).is_none());
    assert!(encode(&Image { width: SIZE, height: SIZE, pixels: vec![255; (SIZE * SIZE * 4) as usize] }).is_some());
  }
}

#[cfg(all(test, windows))]
mod shell_tests {
  use super::tests::decode;
  use super::*;
  use crate::apps::lnk::testing::create_shortcut;
  use crate::storage::testing::TempDir;

  const NOTEPAD: &str = r"C:\Windows\System32\notepad.exe";
  const SHELL32: &str = r"C:\Windows\System32\shell32.dll";

  /// 뽑은 아이콘이 약속한 모양인지 본다: 정사각형, 256 이하, 네 변 모두에 보이는 픽셀이 닿아 있다.
  fn check_icon(png: &[u8]) -> Image {
    let image = decode(png);
    assert_eq!(image.width, image.height);
    assert!((1..=SIZE).contains(&image.width), "{}", image.width);
    let last = image.width - 1;
    let column = |x: u32| (0..=last).any(|y| image.alpha(x, y) != 0);
    let row = |y: u32| (0..=last).any(|x| image.alpha(x, y) != 0);
    // 여백을 잘랐으니 가로든 세로든 한쪽은 양 끝에 닿아야 한다.
    let horizontal = column(0) && column(last);
    let vertical = row(0) && row(last);
    assert!(horizontal || vertical, "여백이 남았어요");
    image
  }

  fn pixel(image: &Image, x: u32, y: u32) -> [u8; 4] {
    let at = (y as usize * image.width as usize + x as usize) * 4;
    image.pixels[at..at + 4].try_into().unwrap()
  }

  /// 32px짜리 그림 하나만 든 `.ico` (32비트, 가운데 16px만 빨갛게 불투명).
  fn small_ico() -> Vec<u8> {
    let mut image = Vec::new();
    // BITMAPINFOHEADER. 높이는 색 그림과 마스크를 합쳐 두 배로 적는다.
    for value in [40u32, 32, 64] {
      image.extend_from_slice(&value.to_le_bytes());
    }
    image.extend_from_slice(&1u16.to_le_bytes());
    image.extend_from_slice(&32u16.to_le_bytes());
    image.extend_from_slice(&[0u8; 24]);
    for y in 0..32 {
      for x in 0..32 {
        let inside = (8..24).contains(&x) && (8..24).contains(&y);
        image.extend_from_slice(if inside { &[0, 0, 255, 255] } else { &[0, 0, 0, 0] });
      }
    }
    // 마스크 (한 줄 4바이트). 알파가 있으므로 전부 0이어도 된다.
    image.extend_from_slice(&[0u8; 32 * 4]);

    let mut ico = Vec::new();
    for value in [0u16, 1, 1] {
      ico.extend_from_slice(&value.to_le_bytes());
    }
    ico.extend_from_slice(&[32, 32, 0, 0]);
    ico.extend_from_slice(&1u16.to_le_bytes());
    ico.extend_from_slice(&32u16.to_le_bytes());
    ico.extend_from_slice(&(image.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes());
    ico.extend_from_slice(&image);
    ico
  }

  /// 위쪽 왼편은 빨강, 아래쪽 왼편은 파랑, 오른쪽 절반은 투명한 64×32 PNG.
  fn sample_png() -> Vec<u8> {
    let mut pixels = Vec::new();
    for y in 0..32 {
      for x in 0..64 {
        pixels.extend_from_slice(match (x < 32, y < 16) {
          (true, true) => &[255, 0, 0, 255],
          (true, false) => &[0, 0, 255, 255],
          (false, _) => &[0, 0, 0, 0],
        });
      }
    }
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, 64, 32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    out
  }

  /// 위쪽은 빨강, 아래쪽은 파랑인 40×20 BMP (24비트, 알파 없음).
  fn sample_bmp() -> Vec<u8> {
    let (width, height) = (40u32, 20u32);
    let data = width * height * 3;
    let mut bmp = Vec::new();
    bmp.extend_from_slice(b"BM");
    for value in [54 + data, 0, 54, 40, width, height] {
      bmp.extend_from_slice(&value.to_le_bytes());
    }
    bmp.extend_from_slice(&1u16.to_le_bytes());
    bmp.extend_from_slice(&24u16.to_le_bytes());
    bmp.extend_from_slice(&[0u8; 24]);
    // 아래 줄부터 적는다 (B, G, R).
    for y in (0..height).rev() {
      for _ in 0..width {
        bmp.extend_from_slice(if y < height / 2 { &[0, 0, 255] } else { &[255, 0, 0] });
      }
    }
    bmp
  }

  #[test]
  fn 실행파일의_아이콘을_뽑는다() {
    let png = extract(&IconSource::File(NOTEPAD.into())).unwrap();
    let image = check_icon(&png);
    assert!(image.pixels.chunks_exact(4).any(|p| p[3] == 255), "불투명한 픽셀이 없어요");
    // 메모장 아이콘은 구석이 비어 있다. 전부 불투명하면 알파를 읽지 못한 것이다.
    assert!(image.pixels.chunks_exact(4).any(|p| p[3] == 0), "투명한 픽셀이 없어요");
  }

  #[test]
  fn 파일_안의_아이콘을_번호로_뽑는다() {
    let by_index = extract(&IconSource::Indexed { path: SHELL32.into(), index: 3 }).unwrap();
    let image = check_icon(&by_index);
    assert!(image.width > SIZE / 2, "shell32에는 256px 아이콘이 들어 있어요: {}", image.width);
    // 다른 번호는 다른 그림이다.
    let other = extract(&IconSource::Indexed { path: SHELL32.into(), index: 0 }).unwrap();
    check_icon(&other);
    assert_ne!(by_index, other);
  }

  #[test]
  fn 음수_번호는_리소스_id다() {
    // shell32.dll의 네 번째 아이콘(번호 3)의 리소스 id는 4다 (닫힌 폴더).
    let by_index = extract(&IconSource::Indexed { path: SHELL32.into(), index: 3 }).unwrap();
    let by_id = extract(&IconSource::Indexed { path: SHELL32.into(), index: -4 }).unwrap();
    assert_eq!(by_index, by_id);
  }

  #[test]
  fn 번호가_틀리면_파일의_아이콘으로_대신한다() {
    let fallback = extract(&IconSource::Indexed { path: NOTEPAD.into(), index: 9999 }).unwrap();
    assert_eq!(fallback, extract(&IconSource::File(NOTEPAD.into())).unwrap());
  }

  #[test]
  fn 없는_파일은_뽑지_못한다() {
    let tmp = TempDir::new("icon-missing");
    let missing = tmp.path().join("없음.exe").to_string_lossy().to_string();
    assert_eq!(extract(&IconSource::File(missing.clone())), None);
    assert_eq!(extract(&IconSource::Indexed { path: missing, index: 0 }), None);
    assert_eq!(from_image(&tmp.path().join("없음.png")), None);
  }

  #[test]
  fn 작은_아이콘뿐이어도_그림이_꽉_찬다() {
    let tmp = TempDir::new("icon-small");
    let ico = tmp.path().join("작은 아이콘.ico");
    std::fs::write(&ico, small_ico()).unwrap();
    let text = ico.to_string_lossy().to_string();

    // 셸은 작은 아이콘을 256 캔버스 가운데에 작게(이 PC에서는 48px로 조금 키워서) 그리고 테두리를 두른다.
    // 테두리와 여백을 빼면 빨간 네모만 남는다 (48px로 키웠다면 24px에 번진 가장자리 1px씩).
    let by_shell = check_icon(&extract(&IconSource::File(text.clone())).unwrap());
    assert!((16..=48).contains(&by_shell.width), "{}", by_shell.width);
    // 번호로 뽑으면 Windows가 256px로 늘려 준다. 그림은 그 절반(128px)에 번진 가장자리가 붙는다 (이 PC에서는 140px).
    let by_index = check_icon(&extract(&IconSource::Indexed { path: text, index: 0 }).unwrap());
    assert!((120..=160).contains(&by_index.width), "{}", by_index.width);

    // 어느 쪽이든 그림 가득 불투명한 빨강이다 (가장자리 한 줄은 번졌을 수 있어 조금 안쪽을 본다).
    for image in [by_shell, by_index] {
      let (near, far) = (image.width / 8, image.width - 1 - image.width / 8);
      for (x, y) in [(near, near), (far, near), (near, far), (far, far), (image.width / 2, image.width / 2)] {
        let [r, g, b, a] = pixel(&image, x, y);
        assert!(r > 200 && g < 50 && b < 50 && a > 200, "({x},{y}) = {:?}", [r, g, b, a]);
      }
    }
  }

  #[test]
  fn 알파가_없는_옛_아이콘은_마스크로_투명한_곳을_정한다() {
    // moricons.dll에는 16색 32px 아이콘만 들어 있다 (알파 없음).
    let moricons = r"C:\Windows\System32\moricons.dll";
    if !Path::new(moricons).is_file() {
      return;
    }
    let image = check_icon(&extract(&IconSource::Indexed { path: moricons.into(), index: 0 }).unwrap());
    // 알파는 0 아니면 255뿐이고, 둘 다 있다.
    assert!(image.pixels.chunks_exact(4).all(|p| p[3] == 0 || p[3] == 255));
    assert!(image.pixels.chunks_exact(4).any(|p| p[3] == 0));
    assert!(image.pixels.chunks_exact(4).any(|p| p[3] == 255));
  }

  #[test]
  fn 셸_그림을_받지_못하면_작은_아이콘으로_대신할_수_있다() {
    let _one_at_a_time = imp::shell_turn();
    let image = lnk::with_com(|| imp::large_icon(NOTEPAD)).flatten().unwrap();
    assert_eq!(image.width, image.height);
    assert!((16..=64).contains(&image.width), "{}", image.width);
    assert!(image.pixels.chunks_exact(4).any(|p| p[3] == 255));
    assert!(encode(&image).is_some());
  }

  #[test]
  fn 투명한_png를_정사각형에_맞춘다() {
    let tmp = TempDir::new("icon-png");
    let file = tmp.path().join("그림.png");
    std::fs::write(&file, sample_png()).unwrap();

    let image = decode(&from_image(&file).unwrap());
    assert_eq!((image.width, image.height), (64, 64), "작은 그림은 키우지 않고, 긴 변에 맞춘 정사각형이 된다");
    // 그림은 세로 가운데(16..48)에 놓인다. 위아래가 뒤집히지 않았는지도 본다.
    assert_eq!(pixel(&image, 10, 20), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 10, 44), [0, 0, 255, 255]);
    assert_eq!(pixel(&image, 50, 32)[3], 0, "그림의 투명한 곳");
    assert_eq!(pixel(&image, 10, 5)[3], 0, "위쪽 여백");
    assert_eq!(pixel(&image, 10, 60)[3], 0, "아래쪽 여백");
  }

  #[test]
  fn 알파가_없는_그림은_불투명하다() {
    let tmp = TempDir::new("icon-bmp");
    let file = tmp.path().join("그림.bmp");
    std::fs::write(&file, sample_bmp()).unwrap();

    let image = decode(&from_image(&file).unwrap());
    assert_eq!((image.width, image.height), (40, 40));
    assert_eq!(pixel(&image, 20, 13), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 20, 27), [0, 0, 255, 255]);
    assert_eq!(pixel(&image, 20, 3)[3], 0);
    assert_eq!(pixel(&image, 20, 37)[3], 0);
  }

  #[test]
  fn ico_파일도_그림으로_고를_수_있다() {
    let tmp = TempDir::new("icon-ico");
    let file = tmp.path().join("고른 아이콘.ico");
    std::fs::write(&file, small_ico()).unwrap();
    let image = decode(&from_image(&file).unwrap());
    assert_eq!(image.width, image.height);
    assert!(image.pixels.chunks_exact(4).any(|p| p[0] > 200 && p[3] > 200));
  }

  #[test]
  fn 실행파일과_바로가기를_고르면_그_아이콘이다() {
    let tmp = TempDir::new("icon-from-lnk");
    let icon = extract(&IconSource::File(NOTEPAD.into())).unwrap();
    assert_eq!(from_image(Path::new(NOTEPAD)).unwrap(), icon);

    // 바로가기 화살표가 붙지 않는다: 대상의 아이콘과 똑같다.
    let lnk = tmp.path().join("메모장.lnk");
    create_shortcut(&lnk, NOTEPAD, "", "", "");
    assert_eq!(from_image(&lnk).unwrap(), icon);

    // 아이콘을 따로 지정한 바로가기는 그 아이콘이다.
    let custom = tmp.path().join("폴더 모양.lnk");
    create_shortcut(&custom, NOTEPAD, "", "", &format!("{SHELL32},3"));
    assert_eq!(from_image(&custom).unwrap(), extract(&IconSource::Indexed { path: SHELL32.into(), index: 3 }).unwrap());
  }

  #[test]
  fn 그림이_아닌_파일은_받지_않는다() {
    let tmp = TempDir::new("icon-text");
    let file = tmp.path().join("메모.txt");
    std::fs::write(&file, "메모").unwrap();
    assert_eq!(from_image(&file), None);
  }

  #[test]
  fn 여러_스레드에서_함께_뽑아도_된다() {
    let expected = extract(&IconSource::File(NOTEPAD.into())).unwrap();
    std::thread::scope(|scope| {
      for _ in 0..4 {
        scope.spawn(|| {
          for _ in 0..3 {
            assert_eq!(extract(&IconSource::File(NOTEPAD.into())).unwrap(), expected);
          }
        });
      }
    });
  }
}

