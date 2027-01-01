//! Windows のほかの OS では、記憶・人格の中核（Windows の DPAPI と SQLite を使う）がないので、何もしない。
//! 呼ぶ側（チャット・記憶）を OS で分けないための入り口で、形は `persona/mod.rs` と同じ。
#![allow(clippy::unnecessary_wraps)]

use serde_json::Value;
use tauri::AppHandle;

use crate::chat::early::When;
use crate::chat::Room;
use crate::memory::Owner;

pub const GUIDE: &str = "";
const NONE: &str = "この OS では、記憶・人格は使えない";

pub fn init(_: &AppHandle) {}
pub fn heard(_: &AppHandle, _: Room, _: &str, _: crate::talk::Hush) {}
pub fn context(_: Owner, _: Room, _: u64, _: bool, _: When) -> String {
    String::new()
}
pub fn replied(_: Room, _: Option<&str>) {}
pub fn hold_back(_: &AppHandle, _: Room) {}
pub fn mood(_: Room) -> Option<&'static str> {
    None
}
pub fn settled(_: Room) -> bool {
    true
}
pub fn feeling(_: Room) -> Option<(&'static str, f64)> {
    None
}
pub fn search(_: Owner, _: &str) -> Vec<String> {
    Vec::new()
}
pub fn forget(_: Owner, _: &str) -> Vec<String> {
    Vec::new()
}
pub fn clear() -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub fn persona_view(_room: Room) -> Result<Value, String> {
    Ok(serde_json::json!({ "available": false, "error": NONE, "notes": [] }))
}
#[tauri::command]
pub fn persona_intent() -> Option<Value> {
    None
}
#[tauri::command]
pub fn persona_edit(_room: Room, _id: String, _text: String) -> Result<(), String> {
    Err(NONE.into())
}
#[tauri::command]
pub fn persona_forget(_room: Room, _id: String) -> Result<(), String> {
    Err(NONE.into())
}
#[tauri::command]
pub fn persona_pin(_room: Room, _id: String, _pinned: bool) -> Result<(), String> {
    Err(NONE.into())
}
#[tauri::command]
pub fn persona_backup() -> Result<(), String> {
    Err(NONE.into())
}
#[tauri::command]
pub fn persona_restore() -> Result<(), String> {
    Err(NONE.into())
}
