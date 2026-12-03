// 앱 명령마다 `allow-<명령>` 권한을 만든다. 어느 창이 어느 명령을 부를 수 있는지는
// `capabilities/`에 창별로 적는다 (docs/03-architecture.md 8절).
//
// 여기에 적지 않은 명령은 어느 창에서도 부를 수 없다. 명령을 더하면
// `src/lib.rs`의 `generate_handler!`와 이 목록, `capabilities/`를 함께 고친다.
const COMMANDS: &[&str] = &[
  // 창과 상태
  "tab_pointer",
  "tab_get_offset",
  "tab_set_offset",
  "drawer_open",
  "drawer_close",
  "drawer_pointer",
  "drawer_hold",
  "drawer_pin",
  "drawer_state",
  "drawer_set_height",
  "drawer_focus",
  "hotkey_status",
  // 설정
  "settings_get",
  "settings_set",
  // 자리, 설정 창, 데이터 폴더 (6단계)
  "settings_open",
  "anchor_options",
  "anchor_get",
  "anchor_set",
  "data_dir_open",
  // 데이터
  "library_get",
  "library_status",
  "library_start_empty",
  "app_update",
  "app_remove",
  "app_move",
  "compartment_add",
  "compartment_update",
  "compartment_remove",
  "compartment_move",
  "link_add",
  "link_update",
  "link_remove",
  "link_move",
  "category_add",
  "category_update",
  "category_remove",
  "category_move",
  // 백업
  "backup_now",
  "backup_list",
  "backup_restore",
  // 앱 서랍 (3단계)
  "app_add_paths",
  "app_relink",
  "app_set_icon",
  "launch_app",
  "reveal_in_explorer",
  "apps_missing",
  "icons_dir",
  "pick_files",
  // 링크 서랍 (4단계)
  "open_link",
  "link_set_icon",
  "link_find_icons",
  "bookmarks_scan",
  "bookmarks_import",
];

fn main() {
  let attributes = tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
  tauri_build::try_build(attributes).expect("tauri-build가 실패했어요");
}
