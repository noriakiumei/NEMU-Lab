use super::{Done, Frame, Item, Point, Wheel, Window};
use crate::cdp::Cdp;

const ONLY_WINDOWS: &str = "画面を読む・操作するのは Windows だけ";

pub fn fullscreen_app_running(_body: Option<isize>) -> bool {
    false
}

pub fn find_frames(_own: u32, _blocked: &[String], _scale: f64) -> Result<Vec<Frame>, String> {
    Ok(Vec::new())
}

pub fn find_grounds(_own: u32, _blocked: &[String], _scale: f64) -> Result<Vec<super::Ground>, String> {
    Ok(Vec::new())
}

pub fn click_anywhere(_at: Point) -> Result<(), String> {
    Err(ONLY_WINDOWS.into())
}

pub struct Screen;

impl Screen {
    pub fn new() -> Result<Self, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn set_chrome(&mut self, _pid: u32) {}
    pub fn go_away(&mut self, _on: bool) {}
    pub fn hand_over(&mut self) {}
    pub fn has_chrome(&self) -> bool {
        false
    }
    pub fn use_chrome(&mut self) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn start_button(&self, _blocked: &[String]) -> Result<Point, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn click_start(&mut self, _at: Point, _blocked: &[String]) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn launcher_active(&self) -> bool {
        false
    }
    pub fn refresh_start_search(&mut self, _blocked: &[String]) -> Result<bool, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn open_app(&mut self, _name: &str, _blocked: &[String]) -> Result<String, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn open_files(
        &mut self,
        _files: &[std::path::PathBuf],
        _app: Option<&str>,
        _blocked: &[String],
    ) -> Result<String, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn sound(&self) -> Option<bool> {
        None
    }
    pub fn bring_up(&mut self) {}
    pub fn bring_up_point(&self, _app: &tauri::AppHandle) -> Option<(isize, Point)> {
        None
    }
    pub fn check_bring_up_point(&self, _hwnd: isize, _at: Point) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn bring_up_at_touch(&self, _hwnd: isize) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn out_of_sight(&mut self) -> bool {
        false
    }
    pub fn download(&mut self, _url: Option<&str>) -> Result<String, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn see(&mut self) -> Result<(Vec<u8>, u32, u32), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn shot_point(&self, _x: f64, _y: f64) -> Result<Point, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn check_shot(&self, _x: f64, _y: f64) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn click_quietly(&mut self, _at: Point, _kind: super::ClickKind) -> Result<Done, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn click_with_mouse_as(&self, _at: Point, _kind: super::ClickKind) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn type_here(&mut self, _text: &str, _submit: bool, _real: bool) -> Result<Done, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn press_key(&mut self, _spec: &super::KeySpec, _real: bool) -> Result<Done, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn use_cdp(&mut self, _cdp: Cdp) {}
    pub fn on_browser(&self) -> bool {
        false
    }
    pub fn title(&self) -> String {
        String::new()
    }
    pub fn app_name(&self) -> String {
        String::new()
    }
    pub fn windows(&mut self, _blocked: &[String]) -> Result<Vec<Window>, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn opens_new_tab(&self, _id: usize) -> bool {
        false
    }
    pub fn new_tab_choice(&self) -> Option<usize> {
        None
    }
    pub fn on_browser_tab(&self) -> bool {
        false
    }
    pub fn close_tab(&mut self, _id: Option<usize>, _blocked: &[String]) -> Result<String, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn new_tab_spot(&self, _scale: f64) -> Option<Point> {
        None
    }
    pub fn switch(&mut self, _id: usize, _blocked: &[String]) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn read(&mut self) -> Result<Vec<Item>, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn locate(&self, _id: usize) -> Result<Item, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn press(&mut self, _id: usize) -> Result<Done, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn click_with_mouse(&self, _at: Point) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn type_into(&mut self, _id: usize, _text: &str) -> Result<Done, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn type_with_keyboard(&self, _id: usize, _text: &str) -> Result<bool, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn submit(&mut self, _id: usize, _text: &str) -> Result<Done, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn press_enter_with_keyboard(&self) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn scroll(&mut self, _wheel: Wheel) -> Result<Done, String> {
        Err(ONLY_WINDOWS.into())
    }
    pub fn scroll_with_mouse(&self, _wheel: Wheel) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }
}
