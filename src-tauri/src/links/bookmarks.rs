//! 크롬·엣지·웨일의 즐겨찾기 파일 읽기 (docs/03-architecture.md 6절 "브라우저 파일 위치", docs/04-data-model.md 8절).
//!
//! 사용자 데이터 폴더(`User Data`) 아래에서 `Bookmarks` 파일이 있는 폴더가 프로필이다.
//! 브라우저의 파일은 **읽기만** 한다. 읽지 못하는 파일은 로그만 남기고 건너뛴다.
//!
//! 묶음(group) 하나가 나중에 카테고리 하나가 된다:
//! - 루트(즐겨찾기 모음, 기타, 모바일) 바로 아래의 주소들 → 묶음 하나. 키는 `bookmark_bar` 같은 루트 이름.
//! - 루트 바로 아래의 폴더 F → 묶음 "F" = F 바로 아래의 주소들. 키는 `bookmark_bar/<순번>`.
//! - F의 하위 폴더 S → 묶음 "F / S" = S 아래의 모든 주소 (더 깊은 폴더는 여기에 합친다). 키는 `bookmark_bar/<F 순번>/<S 순번>`.
//!
//! 순번은 `children` 배열에서의 자리(0부터)다. `http`, `https` 주소만 센다.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use super::url;

/// 프로필 하나와 그 안의 묶음 목록. 창에 보여 줄 모양이다.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserProfile {
  /// `chrome`, `edge`, `whale`
  pub browser: &'static str,
  /// "크롬", "엣지", "웨일"
  pub browser_name: &'static str,
  /// 프로필 폴더 이름 (`Default`, `Profile 1` …)
  pub profile: String,
  /// 브라우저에서 지어 둔 프로필 이름. 모르면 폴더 이름
  pub profile_name: String,
  /// 주소가 하나라도 있는 묶음만, 파일에 적힌 순서대로
  pub groups: Vec<Group>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Group {
  pub key: String,
  pub name: String,
  /// `http`, `https` 주소의 수
  pub count: usize,
}

/// 가져올 묶음 하나의 내용.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Collected {
  pub name: String,
  pub links: Vec<Bookmark>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bookmark {
  /// 저장할 모양의 주소 (`url::stored`)
  pub url: String,
  /// 브라우저에 적혀 있던 이름. 비어 있을 수 있다
  pub title: String,
}

/// 브라우저 식별자, 화면에 보일 이름, `%LOCALAPPDATA%` 아래 사용자 데이터 폴더.
const BROWSERS: [(&str, &str, &[&str]); 3] =
  [("chrome", "크롬", &["Google", "Chrome", "User Data"]), ("edge", "엣지", &["Microsoft", "Edge", "User Data"]), ("whale", "웨일", &["Naver", "Naver Whale", "User Data"])];

/// `roots` 아래의 루트 이름과, 루트에 이름이 없을 때 쓸 이름.
const ROOTS: [(&str, &str); 3] = [("bookmark_bar", "즐겨찾기 모음"), ("other", "기타 즐겨찾기"), ("synced", "모바일 즐겨찾기")];

const NAMELESS_FOLDER: &str = "이름 없는 폴더";
const BOOKMARKS: &str = "Bookmarks";
/// 사이트 아이콘이 든 파일 (`favicons.rs`가 읽는다)
const FAVICONS: &str = "Favicons";
const LOCAL_STATE: &str = "Local State";

/// 이보다 큰 파일은 읽지 않는다. 즐겨찾기 파일은 커도 몇 MB다.
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// 세 브라우저의 사용자 데이터 폴더. 폴더가 있든 없든 돌려준다. `LOCALAPPDATA`를 모르면 빈 목록.
pub fn user_data_dirs() -> Vec<(&'static str, PathBuf)> {
  let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|path| path.is_absolute()) else {
    log::warn!("LOCALAPPDATA를 알 수 없어서 브라우저의 즐겨찾기를 찾지 못했어요");
    return Vec::new();
  };
  BROWSERS.iter().map(|(browser, _, folder)| (*browser, folder.iter().fold(local.clone(), |path, part| path.join(part)))).collect()
}

/// 이 PC의 브라우저 프로필과 묶음 목록.
pub fn scan() -> Vec<BrowserProfile> {
  scan_in(&user_data_dirs())
}

/// `roots`(브라우저 식별자, 사용자 데이터 폴더)에서 프로필과 묶음을 찾는다. 묶음이 하나도 없는 프로필은 뺀다.
pub fn scan_in(roots: &[(&'static str, PathBuf)]) -> Vec<BrowserProfile> {
  let mut found = Vec::new();
  for (browser, user_data) in roots {
    let profiles = profile_folders(user_data, BOOKMARKS);
    if profiles.is_empty() {
      continue;
    }
    let names = profile_names(user_data);
    for profile in profiles {
      let Some(tree) = read_json(&user_data.join(&profile).join(BOOKMARKS)) else {
        continue;
      };
      let groups: Vec<Group> =
        groups_of(&tree).into_iter().filter(|group| !group.links.is_empty()).map(|group| Group { key: group.key, name: group.name, count: group.links.len() }).collect();
      if groups.is_empty() {
        continue;
      }
      let profile_name = names.get(&profile).cloned().unwrap_or_else(|| profile.clone());
      found.push(BrowserProfile { browser, browser_name: browser_name(browser), profile, profile_name, groups });
    }
  }
  found
}

/// 창이 고른 브라우저와 프로필의 폴더. `Bookmarks` 파일이 있는 폴더만 돌려준다.
///
/// `profile`은 창에서 온 문자열이라 폴더 이름 하나인지 확인한다
/// (`..`, 경로 구분자, 드라이브 문자가 들어 있으면 `None`).
pub fn profile_dir(roots: &[(&'static str, PathBuf)], browser: &str, profile: &str) -> Option<PathBuf> {
  if !is_folder_name(profile) {
    return None;
  }
  let (_, user_data) = roots.iter().find(|(id, _)| *id == browser)?;
  let dir = user_data.join(profile);
  dir.join(BOOKMARKS).is_file().then_some(dir)
}

/// 고른 묶음의 주소들. `keys`에 적힌 순서대로 돌려준다. 모르는 키와 빈 묶음은 건너뛰고,
/// 같은 키가 두 번 오면 처음 것만 쓴다.
pub fn collect(profile_dir: &Path, keys: &[String]) -> Vec<Collected> {
  let Some(tree) = read_json(&profile_dir.join(BOOKMARKS)) else {
    return Vec::new();
  };
  let mut groups: Vec<Option<Found>> = groups_of(&tree).into_iter().map(Some).collect();
  keys
    .iter()
    .filter_map(|key| {
      let found = groups.iter_mut().find(|slot| slot.as_ref().is_some_and(|group| group.key == *key))?.take()?;
      (!found.links.is_empty()).then_some(Collected { name: found.name, links: found.links })
    })
    .collect()
}

// ── 프로필 찾기 ────────────────────────────────────────────

fn browser_name(browser: &'static str) -> &'static str {
  BROWSERS.iter().find(|(id, _, _)| *id == browser).map_or(browser, |(_, name, _)| name)
}

/// 사이트 아이콘을 찾아볼 프로필 폴더들: 세 브라우저에서 `Favicons` 파일이 있는 프로필 모두
/// (즐겨찾기가 하나도 없는 프로필도 들어간다). 브라우저마다 `Default`가 맨 앞이다.
pub fn favicon_profile_dirs() -> Vec<PathBuf> {
  user_data_dirs().into_iter().flat_map(|(_, user_data)| profile_folders(&user_data, FAVICONS).into_iter().map(move |name| user_data.join(name))).collect()
}

/// `marker` 파일이 있는 폴더의 이름. `Default`가 맨 앞이고 `Profile N`이 번호 순으로 따른다.
fn profile_folders(user_data: &Path, marker: &str) -> Vec<String> {
  let entries = match std::fs::read_dir(user_data) {
    Ok(entries) => entries,
    // 그 브라우저를 쓰지 않는 PC다. 알릴 일이 아니다.
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
    Err(e) => {
      log::warn!("브라우저의 사용자 데이터 폴더를 읽지 못했어요: {} ({e})", user_data.display());
      return Vec::new();
    }
  };
  let mut folders: Vec<String> =
    entries.flatten().filter(|entry| entry.path().join(marker).is_file()).filter_map(|entry| entry.file_name().into_string().ok()).filter(|name| is_folder_name(name)).collect();
  folders.sort_by_cached_key(|name| {
    let number = name.strip_prefix("Profile ").and_then(|n| n.parse::<u32>().ok());
    (name != "Default", number.is_none(), number, name.clone())
  });
  folders
}

/// 프로필 폴더 이름 → 브라우저에서 지어 둔 이름 (`Local State`의 `profile.info_cache.<폴더>.name`).
fn profile_names(user_data: &Path) -> HashMap<String, String> {
  let Some(state) = read_json(&user_data.join(LOCAL_STATE)) else {
    return HashMap::new();
  };
  let Some(cache) = state["profile"]["info_cache"].as_object() else {
    return HashMap::new();
  };
  cache.iter().filter_map(|(folder, info)| Some((folder.clone(), info["name"].as_str().map(str::trim).filter(|name| !name.is_empty())?.to_string()))).collect()
}

/// 폴더 이름 하나인가. 경로로 읽힐 수 있는 것은 받지 않는다.
fn is_folder_name(name: &str) -> bool {
  let forbidden = |c: char| matches!(c, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*') || c.is_control();
  !name.is_empty() && name.chars().count() <= 255 && name != "." && !name.contains("..") && !name.contains(forbidden) && name.trim() == name && !name.ends_with('.')
}

/// JSON 파일을 읽는다. 맨 앞의 BOM은 뗀다. 없거나 깨졌으면 로그를 남기고 `None`.
fn read_json(path: &Path) -> Option<Value> {
  match std::fs::metadata(path) {
    Ok(meta) if meta.len() > MAX_FILE_BYTES => {
      log::warn!("파일이 너무 커서 읽지 않았어요: {} ({}바이트)", path.display(), meta.len());
      return None;
    }
    _ => {}
  }
  let bytes = std::fs::read(path).map_err(|e| log::warn!("파일을 읽지 못했어요: {} ({e})", path.display())).ok()?;
  let json = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
  serde_json::from_slice(json).map_err(|e| log::warn!("JSON으로 읽지 못했어요: {} ({e})", path.display())).ok()
}

// ── 묶음 만들기 ────────────────────────────────────────────

/// 묶음 하나. 주소가 없는 것도 들어 있다 (부르는 쪽이 뺀다).
struct Found {
  key: String,
  name: String,
  links: Vec<Bookmark>,
}

/// `Bookmarks` 파일의 내용을 묶음으로 편다. 파일에 적힌 순서대로다.
fn groups_of(tree: &Value) -> Vec<Found> {
  let mut groups = Vec::new();
  for (root_key, root_name) in ROOTS {
    let root = &tree["roots"][root_key];
    let Some(children) = root["children"].as_array() else {
      continue;
    };
    groups.push(Found { key: root_key.to_string(), name: name_of(root, root_name), links: direct_links(children) });

    for (i, folder) in children.iter().enumerate() {
      let Some(inside) = folder_children(folder) else {
        continue;
      };
      let folder_name = name_of(folder, NAMELESS_FOLDER);
      groups.push(Found { key: format!("{root_key}/{i}"), name: folder_name.clone(), links: direct_links(inside) });

      for (j, sub) in inside.iter().enumerate() {
        let Some(deep) = folder_children(sub) else {
          continue;
        };
        let mut links = Vec::new();
        all_links(deep, &mut links);
        groups.push(Found { key: format!("{root_key}/{i}/{j}"), name: format!("{folder_name} / {}", name_of(sub, NAMELESS_FOLDER)), links });
      }
    }
  }
  groups
}

/// 노드의 이름. 비어 있으면 `fallback`.
fn name_of(node: &Value, fallback: &str) -> String {
  node["name"].as_str().map(str::trim).filter(|name| !name.is_empty()).unwrap_or(fallback).to_string()
}

/// 폴더 노드면 그 자식들.
fn folder_children(node: &Value) -> Option<&Vec<Value>> {
  if node["type"].as_str() == Some("folder") { node["children"].as_array() } else { None }
}

/// 주소 노드면 즐겨찾기 하나. `http`, `https`가 아니면 버린다.
fn link_of(node: &Value) -> Option<Bookmark> {
  if node["type"].as_str() != Some("url") {
    return None;
  }
  let url = url::stored(node["url"].as_str()?)?;
  Some(Bookmark { url, title: node["name"].as_str().unwrap_or_default().trim().to_string() })
}

/// 바로 아래의 주소들.
fn direct_links(children: &[Value]) -> Vec<Bookmark> {
  children.iter().filter_map(link_of).collect()
}

/// 아래의 모든 주소. 하위 폴더는 그 자리에서 끝까지 들어간다 (문서 순서, 깊이 우선).
/// JSON 해석기가 중첩 깊이를 막아 주므로(128단계) 재귀가 끝없이 깊어지지 않는다.
fn all_links(children: &[Value], out: &mut Vec<Bookmark>) {
  for node in children {
    if let Some(inside) = folder_children(node) {
      all_links(inside, out);
    } else if let Some(link) = link_of(node) {
      out.push(link);
    }
  }
}

// ── 테스트 ─────────────────────────────────────────────────

#[cfg(test)]
mod tests {
  use serde_json::json;

  use super::*;
  use crate::storage::testing::TempDir;

  fn link(name: &str, url: &str) -> Value {
    json!({ "type": "url", "name": name, "url": url, "id": "1", "guid": "x" })
  }

  fn folder(name: &str, children: Vec<Value>) -> Value {
    json!({ "type": "folder", "name": name, "children": children })
  }

  /// 묶음 규칙을 모두 건드리는 즐겨찾기 파일.
  fn sample() -> Value {
    json!({
      "checksum": "0",
      "version": 1,
      "roots": {
        "bookmark_bar": folder("북마크바", vec![
          link("가", "https://a.example/"),                                   // 0
          folder("업무", vec![                                                // 1
            link("나", "https://b.example/1"),
            folder("결재", vec![                                              // 1/1
              link("다", "https://c.example/"),
              folder("깊은 곳", vec![
                link("라", "https://d.example/"),
                folder("더 깊은 곳", vec![link("마", "http://e.example/x?y=1")]),
              ]),
              link("바", "https://f.example/"),
            ]),
            link("사", "HTTPS://G.example/Path"),
            folder("빈 하위", vec![link("스크립트", "javascript:void(0)")]),    // 1/3
            folder("", vec![link("아", "https://h.example/")]),               // 1/4
          ]),
          link("버림", "javascript:alert(1)"),                                // 2
          link("설정", "chrome://settings"),                                  // 3
          folder("빈 폴더", vec![]),                                          // 4
          folder("하위만 있는 폴더", vec![folder("안", vec![link("자", "https://i.example/")])]),   // 5, 5/0
          link("차", "https://j.example/"),                                   // 6
          folder("", vec![link("카", "https://k.example/")]),                 // 7
        ]),
        "other": folder("", vec![link("타", "https://l.example/"), link("파일", "file:///c:/x")]),
        "synced": folder("모바일 북마크", vec![]),
      }
    })
  }

  fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
  }

  /// 가짜 사용자 데이터 폴더: `Default`와 `Profile 1`, `Profile 2`, `Profile 10`, 그리고 프로필이 아닌 폴더들.
  fn fake_user_data(tmp: &TempDir) -> PathBuf {
    let user_data = tmp.path().join("Chrome").join("User Data");
    write(&user_data.join("Default").join(BOOKMARKS), &sample().to_string());
    let one = json!({ "roots": { "bookmark_bar": folder("바", vec![link("하나", "https://one.example/")]) } });
    for profile in ["Profile 10", "Profile 2", "Profile 1"] {
      write(&user_data.join(profile).join(BOOKMARKS), &one.to_string());
    }
    // 즐겨찾기 파일이 없는 폴더와, 주소가 하나도 없는 프로필은 나오지 않는다.
    write(&user_data.join("Crashpad").join("settings.dat"), "x");
    write(&user_data.join("Profile 3").join(BOOKMARKS), &json!({ "roots": { "bookmark_bar": folder("바", vec![link("x", "chrome://newtab")]) } }).to_string());
    let state = json!({ "profile": { "info_cache": { "Default": { "name": "회사" }, "Profile 1": { "name": "  집  " }, "Profile 2": { "name": "" }, "없는 폴더": { "name": "유령" } } } });
    write(&user_data.join(LOCAL_STATE), &state.to_string());
    user_data
  }

  fn group(key: &str, name: &str, count: usize) -> Group {
    Group { key: key.into(), name: name.into(), count }
  }

  fn urls(collected: &Collected) -> Vec<&str> {
    collected.links.iter().map(|link| link.url.as_str()).collect()
  }

  fn keys(list: &[&str]) -> Vec<String> {
    list.iter().map(|key| key.to_string()).collect()
  }

  #[test]
  fn 프로필과_표시_이름을_찾는다() {
    let tmp = TempDir::new("bookmarks-profiles");
    let roots = [("chrome", fake_user_data(&tmp)), ("edge", tmp.path().join("없는 브라우저")), ("whale", tmp.path().to_path_buf())];

    let found = scan_in(&roots);
    let summary: Vec<(&str, &str, &str, &str)> = found.iter().map(|p| (p.browser, p.browser_name, p.profile.as_str(), p.profile_name.as_str())).collect();
    // Default가 먼저, Profile은 번호 순. 이름이 비어 있거나 Local State에 없으면 폴더 이름이다.
    assert_eq!(summary, [("chrome", "크롬", "Default", "회사"), ("chrome", "크롬", "Profile 1", "집"), ("chrome", "크롬", "Profile 2", "Profile 2"), ("chrome", "크롬", "Profile 10", "Profile 10")]);
    assert_eq!(found[1].groups, [group("bookmark_bar", "바", 1)]);
  }

  #[test]
  fn local_state가_없으면_폴더_이름을_쓴다() {
    let tmp = TempDir::new("bookmarks-no-state");
    let user_data = fake_user_data(&tmp);
    std::fs::remove_file(user_data.join(LOCAL_STATE)).unwrap();
    let found = scan_in(&[("edge", user_data.clone())]);
    assert_eq!(found[0].browser_name, "엣지");
    assert_eq!(found.iter().map(|p| p.profile_name.as_str()).collect::<Vec<_>>(), ["Default", "Profile 1", "Profile 2", "Profile 10"]);

    // 깨진 Local State도 마찬가지다.
    write(&user_data.join(LOCAL_STATE), "{ 깨짐");
    assert_eq!(scan_in(&[("edge", user_data)])[0].profile_name, "Default");
  }

  #[test]
  fn 묶음_규칙대로_편다() {
    let tmp = TempDir::new("bookmarks-groups");
    let found = scan_in(&[("chrome", fake_user_data(&tmp))]);
    assert_eq!(
      found[0].groups,
      [
        // 루트 바로 아래의 주소 (http가 아닌 둘은 버림)
        group("bookmark_bar", "북마크바", 2),
        // 폴더 바로 아래의 주소
        group("bookmark_bar/1", "업무", 2),
        // 하위 폴더는 "상위 / 하위". 3단계부터는 여기에 합친다
        group("bookmark_bar/1/1", "업무 / 결재", 4),
        // "업무 / 빈 하위"는 http 주소가 없어서 빠진다. 이름 없는 폴더
        group("bookmark_bar/1/4", "업무 / 이름 없는 폴더", 1),
        // "빈 폴더"는 빠지고, 하위 폴더에만 주소가 있는 폴더는 하위 묶음만 나온다
        group("bookmark_bar/5/0", "하위만 있는 폴더 / 안", 1),
        group("bookmark_bar/7", "이름 없는 폴더", 1),
        // 루트 이름이 비어 있으면 기본 이름. 모바일은 비어서 빠진다
        group("other", "기타 즐겨찾기", 1),
      ]
    );
  }

  #[test]
  fn 루트_이름이_없으면_기본_이름을_쓴다() {
    let tree = json!({ "roots": {
      "bookmark_bar": { "type": "folder", "children": [link("a", "https://a.example/")] },
      "other": { "type": "folder", "name": "  ", "children": [link("b", "https://b.example/")] },
      "synced": { "type": "folder", "name": "", "children": [link("c", "https://c.example/")] },
      "모르는 루트": folder("x", vec![link("d", "https://d.example/")]),
    } });
    let names: Vec<(String, String)> = groups_of(&tree).into_iter().map(|g| (g.key, g.name)).collect();
    assert_eq!(names, [("bookmark_bar".into(), "즐겨찾기 모음".into()), ("other".into(), "기타 즐겨찾기".into()), ("synced".into(), "모바일 즐겨찾기".into())]);
  }

  #[test]
  fn 고른_묶음을_키_순서대로_모은다() {
    let tmp = TempDir::new("bookmarks-collect");
    let dir = fake_user_data(&tmp).join("Default");

    // 모르는 키, 빈 묶음(4, 1/3, synced), 두 번 온 키, 모양이 이상한 키는 건너뛴다.
    let collected =
      collect(&dir, &keys(&["other", "bookmark_bar/1/1", "없는 키", "bookmark_bar/4", "bookmark_bar/1/3", "synced", "bookmark_bar", "other", "bookmark_bar/99", "bookmark_bar/1/1/0", "../other", "bookmark_bar/1"]));
    let names: Vec<&str> = collected.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["기타 즐겨찾기", "업무 / 결재", "북마크바", "업무"]);

    assert_eq!(urls(&collected[0]), ["https://l.example/"]);
    // 깊은 폴더는 그 자리에서 끝까지 들어간다 (문서 순서).
    assert_eq!(urls(&collected[1]), ["https://c.example/", "https://d.example/", "http://e.example/x?y=1", "https://f.example/"]);
    assert_eq!(collected[1].links.iter().map(|l| l.title.as_str()).collect::<Vec<_>>(), ["다", "라", "마", "바"]);
    assert_eq!(urls(&collected[2]), ["https://a.example/", "https://j.example/"]);
    // 주소는 저장할 모양으로 (스킴만 소문자).
    assert_eq!(urls(&collected[3]), ["https://b.example/1", "https://G.example/Path"]);

    assert!(collect(&dir, &[]).is_empty());
    assert!(collect(&tmp.path().join("없는 폴더"), &keys(&["other"])).is_empty());
  }

  #[test]
  fn 목록의_수와_모은_수가_같다() {
    let tmp = TempDir::new("bookmarks-count");
    let user_data = fake_user_data(&tmp);
    let profile = scan_in(&[("chrome", user_data.clone())]).remove(0);
    let all: Vec<String> = profile.groups.iter().map(|g| g.key.clone()).collect();
    let collected = collect(&user_data.join("Default"), &all);
    let summary: Vec<Group> = all.iter().zip(&collected).map(|(key, c)| Group { key: key.clone(), name: c.name.clone(), count: c.links.len() }).collect();
    assert_eq!(summary, profile.groups);
  }

  #[test]
  fn 프로필_폴더는_이름_하나만_받는다() {
    let tmp = TempDir::new("bookmarks-profile-dir");
    let user_data = fake_user_data(&tmp);
    // 사용자 데이터 폴더 밖에 있는, 그럴듯한 폴더들.
    write(&tmp.path().join("Chrome").join(BOOKMARKS), "{}");
    write(&tmp.path().join(BOOKMARKS), "{}");
    write(&user_data.join("Default").join("안").join(BOOKMARKS), "{}");
    let roots = [("chrome", user_data.clone()), ("edge", tmp.path().join("없는 브라우저"))];

    assert_eq!(profile_dir(&roots, "chrome", "Default"), Some(user_data.join("Default")));
    assert_eq!(profile_dir(&roots, "chrome", "Profile 10"), Some(user_data.join("Profile 10")));

    let outside = tmp.path().to_string_lossy().to_string();
    for bad in ["", ".", "..", r"..\..", "../..", r"..\Bookmarks", r"C:\x", "C:", "C:Default", "a/b", r"a\b", r"Default\안", "Default/안", r"\Default", "/Default", "Default.", " Default", "Default ", "Default\0", "Default..", "a*", outside.as_str()] {
      assert_eq!(profile_dir(&roots, "chrome", bad), None, "{bad:?}");
    }
    // 즐겨찾기 파일이 없는 폴더, 없는 폴더, 모르는 브라우저, 폴더가 없는 브라우저.
    assert_eq!(profile_dir(&roots, "chrome", "Crashpad"), None);
    assert_eq!(profile_dir(&roots, "chrome", "Profile 4"), None);
    assert_eq!(profile_dir(&roots, "whale", "Default"), None);
    assert_eq!(profile_dir(&roots, "edge", "Default"), None);
    assert_eq!(profile_dir(&[], "chrome", "Default"), None);
  }

  #[test]
  fn 깨진_파일은_건너뛴다() {
    let tmp = TempDir::new("bookmarks-broken");
    let user_data = tmp.path().join("User Data");
    write(&user_data.join("Default").join(BOOKMARKS), "{ \"roots\": { \"bookmark_bar\": ");
    write(&user_data.join("Profile 1").join(BOOKMARKS), "");
    // JSON이지만 모양이 다른 것들.
    write(&user_data.join("Profile 2").join(BOOKMARKS), "[1, 2, 3]");
    write(&user_data.join("Profile 3").join(BOOKMARKS), &json!({ "roots": { "bookmark_bar": "글자", "other": { "children": "글자" }, "synced": { "children": [1, null, "x", { "type": "url" }, { "type": "url", "url": 3 }, { "type": "folder" }, { "type": "folder", "children": [null, { "type": "folder", "children": 7 }] }] } } }).to_string());
    write(&user_data.join("Profile 4").join(BOOKMARKS), &json!({ "roots": { "other": folder("기타", vec![link("멀쩡", "https://ok.example/")]) } }).to_string());

    let found = scan_in(&[("whale", user_data.clone())]);
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].browser_name, found[0].profile.as_str()), ("웨일", "Profile 4"));
    assert_eq!(found[0].groups, [group("other", "기타", 1)]);

    for profile in ["Default", "Profile 1", "Profile 2", "Profile 3"] {
      assert!(collect(&user_data.join(profile), &keys(&["bookmark_bar", "other", "synced"])).is_empty(), "{profile}");
    }
  }

  #[test]
  fn 맨_앞의_bom은_떼고_읽는다() {
    let tmp = TempDir::new("bookmarks-bom");
    let user_data = tmp.path().join("User Data");
    let tree = json!({ "roots": { "bookmark_bar": folder("바", vec![link("가", "https://a.example/")]) } });
    write(&user_data.join("Default").join(BOOKMARKS), &format!("\u{feff}{tree}"));
    write(&user_data.join(LOCAL_STATE), &format!("\u{feff}{}", json!({ "profile": { "info_cache": { "Default": { "name": "나" } } } })));

    let found = scan_in(&[("chrome", user_data)]);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].profile_name, "나");
    assert_eq!(found[0].groups, [group("bookmark_bar", "바", 1)]);
  }

  #[test]
  fn 창에_보낼_모양은_낙타_표기다() {
    let profile = BrowserProfile { browser: "edge", browser_name: "엣지", profile: "Default".into(), profile_name: "회사".into(), groups: vec![group("other", "기타", 3)] };
    assert_eq!(
      serde_json::to_value(&profile).unwrap(),
      json!({ "browser": "edge", "browserName": "엣지", "profile": "Default", "profileName": "회사", "groups": [{ "key": "other", "name": "기타", "count": 3 }] })
    );
  }

  #[test]
  fn 사용자_데이터_폴더는_세_곳이다() {
    let dirs = user_data_dirs();
    // LOCALAPPDATA가 없는 환경(다른 OS의 빌드 서버 등)에서는 빈 목록이다.
    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|p| p.is_absolute()) {
      assert_eq!(dirs.iter().map(|(browser, _)| *browser).collect::<Vec<_>>(), ["chrome", "edge", "whale"]);
      assert_eq!(dirs[0].1, local.join("Google").join("Chrome").join("User Data"));
      assert_eq!(dirs[1].1, local.join("Microsoft").join("Edge").join("User Data"));
      assert_eq!(dirs[2].1, local.join("Naver").join("Naver Whale").join("User Data"));
    } else {
      assert!(dirs.is_empty());
    }
  }
}
