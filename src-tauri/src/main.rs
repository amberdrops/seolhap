// 릴리스 빌드에서 콘솔 창이 뜨지 않게 한다. 지우지 않는다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  seolhap_lib::run();
}
