// Windows のリリースビルドで、黒いコンソールのウィンドウを出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    nemu_click_through_lib::run()
}
