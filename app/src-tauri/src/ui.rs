//! UI の一覧（`app/src/ui.json`）。画面・設定画面の欄・タスクトレイのメニューの項目ごとに、
//! 使う人向け（`user`）かデバッグ用（`debug`）かを書く。どこに出すかは、この一覧の種別で決まる。
//! - 設定画面：`user` の欄はふだんの設定、`debug` の欄は「デバッグ」の画面に出る（`app/src/settings.ts`）
//! - タスクトレイ：`user` の項目はメニューの上に、`debug` の項目は「デバッグ」のサブメニューにまとまる（`tray.rs`）
//!
//! 一覧にない UI や、種別が書いていない UI があると、下のテストが落ちる（CI の `cargo test`）。
//! 足し方は `docs/ui.md`。

/// UI の一覧。設定の画面（`app/src/settings.ts`）と同じファイルを読む
const UI_LIST: &str = include_str!("../../src/ui.json");

#[derive(serde::Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// 使う人向け
    User,
    /// デバッグ用（作る人が確かめるためのもの）
    Debug,
}

#[derive(serde::Deserialize)]
pub struct UiEntry {
    pub id: String,
    pub kind: Kind,
    /// この項目を入れるサブメニューの id（タスクトレイだけ。`menu` はメニューのいちばん上の段）。
    /// なければ種別で決まる場所（使う人向けはメニューの上、デバッグ用は「デバッグ」）に出す
    #[serde(default, rename = "in")]
    pub parent: Option<String>,
    #[allow(dead_code)] // 人が読むための名前。テストで空でないことだけ見る
    pub label: String,
}

#[derive(serde::Deserialize, Default)]
pub struct UiList {
    #[allow(dead_code)] // テストで見る
    pub pages: Vec<UiEntry>,
    #[allow(dead_code)] // 設定画面（settings.ts）が読む。テストで見る
    pub settings: Vec<UiEntry>,
    pub tray: Vec<UiEntry>,
}

pub fn ui_list() -> UiList {
    serde_json::from_str(UI_LIST).unwrap_or_else(|e| {
        eprintln!("UI の一覧（app/src/ui.json）が読めない: {e}");
        UiList::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    const SETTINGS_HTML: &str = include_str!("../../settings.html");
    const TRAY_RS: &str = include_str!("tray.rs");

    /// 一覧に足すときの書き方（落ちたときに出す）
    const HOW: &str = "app/src/ui.json に、種別（kind：\"user\" か \"debug\"）と一緒に足す。足し方は docs/ui.md";

    fn ids(entries: &[UiEntry]) -> HashMap<&str, &UiEntry> {
        let mut map = HashMap::new();
        for e in entries {
            assert!(!e.label.is_empty(), "ui.json の {} の label が空", e.id);
            assert!(map.insert(e.id.as_str(), e).is_none(), "ui.json に {} が2回ある", e.id);
        }
        map
    }

    /// `text` の中で、`start` のあとに続く `"…"` の中身を順に返す
    fn quoted_after<'a>(text: &'a str, start: &str) -> Vec<(usize, &'a str)> {
        let mut found = Vec::new();
        let mut from = 0;
        while let Some(i) = text[from..].find(start) {
            let at = from + i + start.len();
            let rest = &text[at..];
            if let Some(open) = rest.find('"') {
                // start と " のあいだは空白だけ（`with_id(app, "id"` の app, も飛ばす）
                if rest[..open].trim().trim_start_matches("app,").trim().is_empty() {
                    let body = &rest[open + 1..];
                    if let Some(close) = body.find('"') {
                        found.push((at, &body[..close]));
                    }
                }
            }
            from = at;
        }
        found
    }

    #[test]
    fn ui_list_is_readable() {
        let list = ui_list();
        assert!(!list.pages.is_empty() && !list.settings.is_empty() && !list.tray.is_empty());
    }

    /// app/ の HTML の画面は、どれも一覧の pages にある
    #[test]
    fn every_page_has_a_kind() {
        let list = ui_list();
        let pages = ids(&list.pages);
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut seen = HashSet::new();
        for entry in std::fs::read_dir(&dir).expect("app/ が読めない").flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".html") {
                assert!(pages.contains_key(name.as_str()), "画面 app/{name} が UI の一覧にない。{HOW}");
                seen.insert(name);
            }
        }
        for id in pages.keys() {
            assert!(seen.contains(*id), "ui.json の pages の {id} が app/ にない。消した画面なら一覧からも消す");
        }
    }

    /// 設定画面の欄（`<section>`）は、どれも data-ui で一覧の id を持つ。一覧の欄は、どれも settings.html にある
    #[test]
    fn every_settings_section_has_a_kind() {
        let list = ui_list();
        let settings = ids(&list.settings);
        let sections = SETTINGS_HTML.matches("<section").count();
        let tagged = quoted_after(SETTINGS_HTML, "data-ui=");
        assert_eq!(
            sections,
            tagged.len(),
            "settings.html に data-ui のない <section> がある。欄には data-ui=\"<id>\" を付け、{HOW}"
        );
        let mut seen = HashSet::new();
        for (_, id) in &tagged {
            assert!(settings.contains_key(id), "設定画面の欄 data-ui=\"{id}\" が UI の一覧にない。{HOW}");
            assert!(seen.insert(*id), "設定画面に data-ui=\"{id}\" が2つある");
        }
        for id in settings.keys() {
            assert!(seen.contains(*id), "ui.json の settings の {id} が settings.html にない。消した欄なら一覧からも消す");
        }
    }

    /// タスクトレイのメニューで、id を書いて作る項目は、どれも一覧の tray にある。
    /// 一覧の項目は、どれも tray.rs で作っている
    #[test]
    fn every_tray_item_has_a_kind() {
        let list = ui_list();
        let tray = ids(&list.tray);
        let mut made = HashSet::new();
        for start in ["MenuItem::with_id(", "CheckMenuItem::with_id(", "Submenu::with_id("] {
            for (_, id) in quoted_after(TRAY_RS, start) {
                if id == crate::tray::DEBUG_MENU {
                    continue;
                }
                assert!(tray.contains_key(id), "タスクトレイの項目 \"{id}\" が UI の一覧にない。{HOW}");
                made.insert(id);
            }
        }
        for e in &list.tray {
            assert!(made.contains(e.id.as_str()), "ui.json の tray の {} を tray.rs で作っていない", e.id);
            // 使う人向けの項目を、デバッグ用のサブメニューの中に入れない（使う人が見つけられない）
            if let Some(parent) = e.parent.as_deref().filter(|p| *p != crate::tray::TOP_MENU) {
                let p = tray.get(parent).unwrap_or_else(|| panic!("{} の in の {parent} が一覧にない", e.id));
                assert!(
                    !(e.kind == Kind::User && p.kind == Kind::Debug),
                    "使う人向けの {} を、デバッグ用の {parent} の中に入れている",
                    e.id
                );
            }
        }
    }
}
