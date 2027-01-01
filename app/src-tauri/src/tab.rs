//! ふだんの Chrome（使う人がログインしている Chrome）の1つのタブを、読む・操作する。
//! NEMU. の Chrome 拡張（`extension.rs`）を通して、DevTools Protocol の命令を送る（`cdp.rs` の `Cdp::extension`）。
//! タブが後ろにあっても、ほかのウィンドウに隠れていても、ページの中を読んで押せる（本物のマウス・キーボードは使わない）。
//!
//! 読むのは UI Automation ではなく、ページの中のスクリプト（`scripts/read-page.js`）。1 番はいつも「アドレスバー」で、
//! 入れて送ると、その URL を開くか検索する（専用の Chrome のアドレスバーと同じ使い方）。
//! 画面の座標（`Point`）は、ページの CSS ピクセルを Chrome のウィンドウの位置から見積もったもの（NEMU. が歩いていく先に使う）。

// Windows のほかでは `screen/` が使わないので、使われない警告を出さない
#![cfg_attr(not(windows), allow(dead_code))]

use serde_json::{json, Value};

use crate::cdp::Cdp;
use crate::perform::Point;
use crate::screen::{BaseKey, ClickKind, Done, Item, KeySpec};

const READ_PAGE: &str = include_str!("../scripts/read-page.js");

/// ページの見え方（最後に読んだとき）
#[derive(Debug, Clone, Copy)]
struct Frame {
    /// Chrome のウィンドウの左上（CSS ピクセル）
    screen_x: f64,
    screen_y: f64,
    /// タブの並びとツールバーの高さ（CSS ピクセル）
    chrome_top: f64,
    /// 物理ピクセル ÷ CSS ピクセル
    dpr: f64,
    /// ページの表示の範囲の幅（CSS ピクセル）
    width: f64,
}

/// 画面の上で、ページが見えている場所（Windows の UI Automation で測った、物理ピクセル）。
/// あれば、ページの点を画面の点にするのに見積もり（`Frame`）でなくこちらを使う（ページの拡大率を変えていてもずれない）
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct View {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    /// 物理ピクセル ÷ DIP（Windows の表示スケール。100% なら 1）
    pub dip: f64,
}

impl Default for Frame {
    fn default() -> Self {
        Self { screen_x: 0.0, screen_y: 0.0, chrome_top: 0.0, dpr: 1.0, width: 0.0 }
    }
}

/// ふだんの Chrome のタブ
pub struct Tab {
    id: i64,
    /// 最後に読んだもの（1 番はアドレスバー）と、ページの CSS ピクセルの点
    items: Vec<(Item, f64, f64)>,
    frame: Frame,
    /// 最後に `see` で撮った画像の、画像のピクセル ÷ CSS ピクセル
    shot_scale: Option<f64>,
    /// 画面の上で、ページが見えている場所（見えていなければ None）
    view: Option<View>,
}

impl Tab {
    /// いま開いているタブ `id` を使う
    pub fn attach(id: i64) -> Result<Self, String> {
        crate::extension::call("tab", json!({ "tabId": id }))?;
        Ok(Self::with_id(id))
    }

    /// NEMU. 用の新しいタブを開いて使う（NEMU. 用のウィンドウに開く。使う人のウィンドウは前に出さない）
    pub fn open_new() -> Result<Self, String> {
        let tab = crate::extension::call("new_tab", json!({ "url": "about:blank" }))?;
        let id = tab["id"].as_i64().ok_or("新しいタブを開けなかった")?;
        Ok(Self::with_id(id))
    }

    fn with_id(id: i64) -> Self {
        Self { id, items: Vec::new(), frame: Frame::default(), shot_scale: None, view: None }
    }

    pub fn id(&self) -> i64 {
        self.id
    }

    fn cdp(&self) -> Cdp {
        Cdp::extension(self.id)
    }

    fn info(&self) -> Result<Value, String> {
        crate::extension::call("tab", json!({ "tabId": self.id }))
            .map_err(|e| format!("{e}（タブが閉じられた？ list_windows で選び直して）"))
    }

    /// ページのタイトル
    pub fn title(&self) -> String {
        self.info().ok().and_then(|t| t["title"].as_str().map(str::to_string)).unwrap_or_default()
    }

    /// タブから音が出ているか
    pub fn sound(&self) -> Option<bool> {
        self.info().ok().and_then(|t| t["audible"].as_bool())
    }

    /// ページのスクリプトを動かして、答えを返す
    fn eval(&self, expression: &str) -> Result<Value, String> {
        let result = self.cdp().call(
            "",
            "Runtime.evaluate",
            json!({ "expression": expression, "returnByValue": true, "awaitPromise": true }),
        )?;
        if let Some(error) = result.get("exceptionDetails") {
            let text = error["exception"]["description"].as_str().or(error["text"].as_str()).unwrap_or("");
            return Err(format!("ページで読めなかった：{text}"));
        }
        Ok(result["result"]["value"].clone())
    }

    /// 見えている、押せるもの・入れられるものを読む
    pub fn read(&mut self) -> Result<Vec<Item>, String> {
        let page = self.eval(READ_PAGE)?;
        let number = |key: &str, default: f64| page[key].as_f64().unwrap_or(default);
        self.frame = Frame {
            screen_x: number("screenX", 0.0),
            screen_y: number("screenY", 0.0),
            chrome_top: number("chromeTop", 0.0),
            dpr: number("dpr", 1.0).max(0.1),
            width: number("width", 0.0),
        };
        let url = page["url"].as_str().unwrap_or("").to_string();
        let mut items = vec![(
            Item {
                id: 1,
                kind: "textbox",
                name: "アドレスバー".into(),
                value: Some(clip(&url, 120)),
                at: self.address_bar(),
                in_page: false,
            },
            0.0,
            0.0,
        )];
        for raw in page["items"].as_array().cloned().unwrap_or_default() {
            let (x, y) = (raw["x"].as_f64().unwrap_or(0.0), raw["y"].as_f64().unwrap_or(0.0));
            let kind = kind_name(raw["kind"].as_str().unwrap_or("button"));
            let item = Item {
                id: items.len() + 1,
                kind,
                // 文は設問や課題文なので、長めに残す
                name: clip(raw["name"].as_str().unwrap_or(""), if kind == "text" { 300 } else { 80 }),
                value: raw["value"].as_str().map(|v| clip(v, 120)),
                at: self.to_screen(x, y),
                in_page: true,
            };
            items.push((item, x, y));
        }
        self.items = items;
        Ok(self.items.iter().map(|(item, _, _)| item.clone()).collect())
    }

    /// 画面の上でページが見えている場所を覚える（`screen` が測る。見えていなければ None）
    pub fn set_view(&mut self, view: Option<View>) {
        self.view = view;
    }

    /// 物理ピクセル ÷ CSS ピクセル。測った場所があれば、その幅とページの幅から（ページの拡大率もふくむ）
    fn scale(&self) -> Option<(View, f64)> {
        let view = self.view?;
        (self.frame.width > 0.0 && view.width > 0.0).then(|| (view, view.width / self.frame.width))
    }

    /// ページの CSS ピクセルの点を、画面の物理ピクセルにする。
    /// 測った場所がなければ、ページから読んだウィンドウの位置で見積もる（ページの拡大率を変えているとずれる）
    fn to_screen(&self, x: f64, y: f64) -> Point {
        if let Some((view, scale)) = self.scale() {
            return Point { x: (view.left + x * scale).round() as i32, y: (view.top + y * scale).round() as i32 };
        }
        let f = self.frame;
        Point {
            x: ((f.screen_x + x) * f.dpr).round() as i32,
            y: ((f.screen_y + f.chrome_top + y) * f.dpr).round() as i32,
        }
    }

    /// 画面の物理ピクセルの点を、ページの CSS ピクセルにする（`to_screen` の逆）
    fn to_page(&self, at: Point) -> (f64, f64) {
        if let Some((view, scale)) = self.scale() {
            return ((f64::from(at.x) - view.left) / scale, (f64::from(at.y) - view.top) / scale);
        }
        let f = self.frame;
        (f64::from(at.x) / f.dpr - f.screen_x, f64::from(at.y) / f.dpr - f.screen_y - f.chrome_top)
    }

    /// アドレスバーのあたり（ページの上のツールバーの、左のほう）
    fn address_bar(&self) -> Point {
        match self.view {
            Some(view) => Point { x: (view.left + 240.0 * view.dip).round() as i32, y: (view.top - 22.0 * view.dip).round() as i32 },
            None => self.to_screen(0.0, -self.frame.chrome_top / 2.0),
        }
    }

    fn entry(&self, id: usize) -> Result<&(Item, f64, f64), String> {
        self.items
            .iter()
            .find(|(item, _, _)| item.id == id)
            .ok_or_else(|| "その番号はない。read_screen で画面を読み直して".to_string())
    }

    /// `id` のもの（読んだあとに動いていたら、新しい場所）
    pub fn locate(&self, id: usize) -> Result<Item, String> {
        let (item, _, _) = self.entry(id)?;
        if !item.in_page {
            return Ok(item.clone());
        }
        let (x, y) = self.bring_into_view(id)?;
        Ok(Item { at: self.to_screen(x, y), ..item.clone() })
    }

    /// `id` のものを、ページの表示の範囲に入れて、真ん中の点（CSS ピクセル）を返す
    fn bring_into_view(&self, id: usize) -> Result<(f64, f64), String> {
        // ページの中のものは 2 番から（1 番はアドレスバー）
        let index = id.checked_sub(2).ok_or("それはページの中のものではない")?;
        let point = self.eval(&format!(
            "(() => {{ const el = (window.__nemuItems || [])[{index}]; \
             if (!el || !el.isConnected) return null; \
             const r0 = el.getBoundingClientRect(); \
             if (r0.top < 0 || r0.bottom > innerHeight || r0.left < 0 || r0.right > innerWidth) el.scrollIntoView({{ block: 'center', inline: 'center' }}); \
             const r = el.getBoundingClientRect(); let x = r.left + r.width / 2, y = r.top + r.height / 2; \
             let w = el.ownerDocument.defaultView; \
             while (w && w.frameElement) {{ const f = w.frameElement.getBoundingClientRect(); x += f.left + w.frameElement.clientLeft; y += f.top + w.frameElement.clientTop; w = w.parent; }} \
             return [x, y]; }})()"
        ))?;
        match (point[0].as_f64(), point[1].as_f64()) {
            (Some(x), Some(y)) => Ok((x, y)),
            _ => Err("画面が変わって、それはもうない。read_screen で画面を読み直して".into()),
        }
    }

    /// `id` のものを押す
    pub fn press(&self, id: usize) -> Result<Done, String> {
        let (item, _, _) = self.entry(id)?;
        if !item.in_page {
            // アドレスバーを押すだけでは何もしない（type_text で入れて送る）
            return Ok(Done::Quietly);
        }
        let (x, y) = self.bring_into_view(id)?;
        self.cdp().click("", x, y)?;
        Ok(Done::Quietly)
    }

    /// `id` のもの（入れられるもの）に文字を入れる。前に入っていた文字は消える。
    /// 選ぶ欄（select）なら、`text` を名前にふくむ選択肢を選ぶ
    pub fn type_into(&self, id: usize, text: &str) -> Result<Done, String> {
        let (item, _, _) = self.entry(id)?;
        if !item.in_page {
            // アドレスバー：送る（submit）ときに開く。入れるだけなら何もしない
            return Ok(Done::Quietly);
        }
        let index = id - 2;
        let text_json = serde_json::to_string(text).map_err(|e| e.to_string())?;
        let selected = self.eval(&format!(
            "(() => {{ const el = (window.__nemuItems || [])[{index}]; \
             if (!el || el.tagName !== 'SELECT') return null; \
             const want = {text_json}.trim(); \
             const o = [...el.options].find(o => o.text.trim() === want) || [...el.options].find(o => o.text.includes(want) || o.value === want); \
             if (!o) return false; el.value = o.value; \
             el.dispatchEvent(new Event('input', {{ bubbles: true }})); el.dispatchEvent(new Event('change', {{ bubbles: true }})); return true; }})()"
        ))?;
        match selected.as_bool() {
            Some(true) => return Ok(Done::Quietly),
            Some(false) => return Err(format!("「{text}」という選択肢がない")),
            None => {}
        }
        let (x, y) = self.bring_into_view(id)?;
        let mut cdp = self.cdp();
        cdp.click("", x, y)?;
        cdp.replace_text("", text)?;
        Ok(Done::Quietly)
    }

    /// 入れた文字を送る。アドレスバーならその URL を開くか検索し、ページの中なら Enter を押す
    pub fn submit(&self, id: usize, text: &str) -> Result<Done, String> {
        let (item, _, _) = self.entry(id)?;
        let mut cdp = self.cdp();
        if item.in_page {
            cdp.enter("")?;
        } else {
            let before = self.eval("location.href").ok();
            // ブラウザのほうで開く（拡張 0.3.1 から）。古い拡張なら DevTools で開く
            match crate::extension::call("navigate", json!({ "tabId": self.id, "url": crate::cdp::address(text) })) {
                Err(e) if e.contains("知らない頼み") => cdp.open("", text)?,
                result => {
                    result?;
                }
            }
            let before = before.as_ref().and_then(Value::as_str);
            // 同じ URL を開き直すときは、URL が変わらなくてよい
            let same = before == Some(crate::cdp::address(text).as_str());
            self.wait_for_page(before.filter(|_| !same), &crate::cdp::address(text))?;
        }
        Ok(Done::Quietly)
    }

    /// 開いたページを読み終わるまで待つ（すぐ read_screen すると、前のページを読んでしまう）。
    /// `before` は開く前の URL（URL が変わるまで待つ。`None` なら変わらなくてよい）。`target` は開こうとした URL。
    /// 変わらないまま時間が過ぎたら、開けなかったとことわる（新しいタブが about:blank のままなのを「開いた」にしない）
    fn wait_for_page(&self, before: Option<&str>, target: &str) -> Result<(), String> {
        use std::time::{Duration, Instant};
        const LIMIT: Duration = Duration::from_secs(10);
        let blank = |href: &str| href == "about:blank" && target != "about:blank";
        let since = Instant::now();
        let mut last = None;
        while since.elapsed() < LIMIT {
            std::thread::sleep(Duration::from_millis(300));
            // 止めてと言われたら、待たずに返す（「止める」を押してから止まるまで 8 秒ほどかかっていた）
            if crate::ai::stopping() {
                return Err("止められたので、ページを待つのをやめた".into());
            }
            // 移っている途中は、答えないことや、ことわることがある
            let Ok(now) = self.eval("[location.href, document.readyState]") else { continue };
            let href = now[0].as_str().unwrap_or("").to_string();
            let moved = before != Some(href.as_str()) && !blank(&href);
            if moved && now[1].as_str() == Some("complete") {
                return Ok(());
            }
            last = Some(href);
        }
        // ページが一度も答えなかったときは、ブラウザに聞く（成功にしてしまうと、開けていないのに AI が進む）
        if last.is_none() {
            last = crate::extension::call("tab", json!({ "tabId": self.id }))
                .ok()
                .and_then(|t| t["url"].as_str().map(str::to_string));
        }
        match last {
            Some(href) if blank(&href) => {
                Err("ページが開かなかった（about:blank のまま）。もう一度アドレスバーに入れるか、開いているタブを使う".into())
            }
            Some(href) if before == Some(href.as_str()) => Err(format!("ページが移らなかった（いまも {href}）")),
            // 移ったが、読み終わらない（重いページ）。読める分だけ読めばよい
            _ => Ok(()),
        }
    }

    /// フォーカスのあるところに文字を入れる。`submit` なら最後に Enter
    pub fn type_here(&self, text: &str, submit: bool) -> Result<Done, String> {
        let mut cdp = self.cdp();
        cdp.call("", "Input.insertText", json!({ "text": text }))?;
        if submit {
            cdp.enter("")?;
        }
        Ok(Done::Quietly)
    }

    /// キーを押す（Ctrl などとの組み合わせも、ページの中に送れる）
    pub fn press_key(&self, spec: &KeySpec) -> Result<Done, String> {
        let (key, code, vk, text) = key_event(spec.key).ok_or("そのキーはページに送れない")?;
        let modifiers = i32::from(spec.alt) | (i32::from(spec.ctrl) << 1) | (i32::from(spec.shift) << 3);
        let typed = !text.is_empty() && !spec.ctrl && !spec.alt;
        let mut down = json!({
            "type": if typed { "keyDown" } else { "rawKeyDown" },
            "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "modifiers": modifiers,
        });
        if typed {
            down["text"] = json!(text);
        }
        let up = json!({ "type": "keyUp", "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "modifiers": modifiers });
        let mut cdp = self.cdp();
        cdp.call("", "Input.dispatchKeyEvent", down)?;
        cdp.call("", "Input.dispatchKeyEvent", up)?;
        Ok(Done::Quietly)
    }

    /// 1 画面ぶんスクロールする
    pub fn scroll(&self, down: bool) -> Result<Done, String> {
        self.cdp().scroll("", down)?;
        Ok(Done::Quietly)
    }

    /// ページの画像（JPEG）と、その幅・高さ（長いほうの辺が `screen::SHOT_MAX` まで）
    pub fn see(&mut self) -> Result<(Vec<u8>, u32, u32), String> {
        use base64::Engine;
        // 撮る前にページの見え方を読み直す（see の座標を押すときに使う）
        self.read()?;
        let mut cdp = self.cdp();
        let view = cdp.viewport("")?;
        let scale = (f64::from(crate::screen::SHOT_MAX) / (view.width.max(view.height) * view.ratio)).min(1.0);
        let data = cdp.screenshot("", scale)?;
        let jpeg = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
        let (width, height) = jpeg_size(&jpeg).ok_or("画面を撮れなかった（画像が読めない）")?;
        self.shot_scale = Some(f64::from(width) / view.width);
        Ok((jpeg, width, height))
    }

    /// このタブで開いているページ（Chrome で表示している PDF など）か `url` を、ログインしたままダウンロードする（#391）
    pub fn download(&self, url: Option<&str>) -> Result<String, String> {
        download(url, Some(self.id))
    }

    /// 最後に `see` で撮った画像の座標（x, y）が、画面のどこか
    pub fn shot_point(&self, x: f64, y: f64) -> Result<Point, String> {
        let scale = self.shot_scale.ok_or("先に see でタブの画像を見て、その画像の座標を入れる")?;
        Ok(self.to_screen(x / scale, y / scale))
    }

    /// 画面の `at`（`shot_point` か `locate` の点）を押す
    pub fn click_at(&self, at: Point, kind: ClickKind) -> Result<Done, String> {
        let (x, y) = self.to_page(at);
        let (button, clicks) = match kind {
            ClickKind::Left => ("left", 1),
            ClickKind::Double => ("left", 2),
            ClickKind::Right => ("right", 1),
        };
        self.cdp().click_as("", x, y, button, clicks)?;
        Ok(Done::Quietly)
    }
}

impl Drop for Tab {
    /// 使い終わったら、拡張に debugger を外してもらう（Chrome の「デバッグを開始しました」の帯を消す）
    fn drop(&mut self) {
        let _ = crate::extension::call("release", json!({ "tabId": self.id }));
    }
}

/// read-page.js の種類の名前を、`Item::kind` にする
fn kind_name(kind: &str) -> &'static str {
    match kind {
        "link" => "link",
        "textbox" => "textbox",
        "combobox" => "combobox",
        "tab" => "tab",
        "menuitem" => "menuitem",
        "listitem" => "listitem",
        "treeitem" => "treeitem",
        "checkbox" => "checkbox",
        "radio" => "radio",
        // 押せない文（設問・課題文・説明など）
        "text" => "text",
        _ => "button",
    }
}

/// キーを、DevTools Protocol のキーの知らせ（key・code・仮想キーコード・打つ文字）にする
fn key_event(key: BaseKey) -> Option<(String, String, u16, String)> {
    let named = |key: &str, code: &str, vk: u16, text: &str| Some((key.to_string(), code.to_string(), vk, text.to_string()));
    match key {
        BaseKey::Media(_) => None,
        BaseKey::Named(vk) => match vk {
            0x0D => named("Enter", "Enter", vk, "\r"),
            0x09 => named("Tab", "Tab", vk, ""),
            0x1B => named("Escape", "Escape", vk, ""),
            0x20 => named(" ", "Space", vk, " "),
            0x08 => named("Backspace", "Backspace", vk, ""),
            0x2E => named("Delete", "Delete", vk, ""),
            0x26 => named("ArrowUp", "ArrowUp", vk, ""),
            0x28 => named("ArrowDown", "ArrowDown", vk, ""),
            0x25 => named("ArrowLeft", "ArrowLeft", vk, ""),
            0x27 => named("ArrowRight", "ArrowRight", vk, ""),
            0x24 => named("Home", "Home", vk, ""),
            0x23 => named("End", "End", vk, ""),
            0x21 => named("PageUp", "PageUp", vk, ""),
            0x22 => named("PageDown", "PageDown", vk, ""),
            0x70..=0x7B => {
                let name = format!("F{}", vk - 0x6F);
                named(&name, &name, vk, "")
            }
            _ => None,
        },
        BaseKey::Char(c) => {
            let upper = c.to_ascii_uppercase();
            let (code, vk) = if upper.is_ascii_alphabetic() {
                (format!("Key{upper}"), upper as u16)
            } else if c.is_ascii_digit() {
                (format!("Digit{c}"), c as u16)
            } else {
                (String::new(), 0)
            };
            Some((c.to_string(), code, vk, c.to_string()))
        }
    }
}

/// JPEG の幅と高さ（SOF の印から読む）
fn jpeg_size(jpeg: &[u8]) -> Option<(u32, u32)> {
    let mut i = 2;
    while i + 9 < jpeg.len() {
        if jpeg[i] != 0xFF {
            return None;
        }
        let marker = jpeg[i + 1];
        let length = usize::from(u16::from_be_bytes([jpeg[i + 2], jpeg[i + 3]]));
        if (0xC0..=0xCF).contains(&marker) && ![0xC4, 0xC8, 0xCC].contains(&marker) {
            let height = u16::from_be_bytes([jpeg[i + 5], jpeg[i + 6]]);
            let width = u16::from_be_bytes([jpeg[i + 7], jpeg[i + 8]]);
            return Some((u32::from(width), u32::from(height)));
        }
        i += 2 + length;
    }
    None
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        text.to_string()
    } else {
        text.chars().take(max).collect::<String>() + "…"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_jpeg_sizes() {
        // 幅 3・高さ 2 の SOF0 だけの JPEG の頭
        let jpeg = [0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x03, 0x03, 0, 0, 0, 0, 0, 0];
        assert_eq!(jpeg_size(&jpeg), Some((3, 2)));
        assert_eq!(jpeg_size(&[0xFF, 0xD8]), None);
    }

    #[test]
    fn maps_page_points_to_the_measured_view() {
        let mut tab = Tab::with_id(1);
        // 表示スケール 150%・ページの拡大率 67%（Ctrl+- を 3 回）：ページの幅 1910 CSS ピクセルが、画面では 1920 物理ピクセル
        tab.frame = Frame { screen_x: -8.0, screen_y: -8.0, chrome_top: 0.0, dpr: 1.0, width: 1910.0 };
        tab.set_view(Some(View { left: 0.0, top: 130.0, width: 1920.0, dip: 1.5 }));
        let at = tab.to_screen(955.0, 100.0);
        assert_eq!((at.x, at.y), (960, 231));
        let (x, y) = tab.to_page(at);
        assert!((x - 955.0).abs() < 1.0 && (y - 100.0).abs() < 1.0, "{x} {y}");
        assert_eq!(tab.address_bar().y, 97);
        // 測れなければ、前と同じ見積もり
        tab.set_view(None);
        assert_eq!(tab.to_screen(10.0, 20.0).x, 2);
    }

    #[test]
    fn makes_key_events() {
        assert_eq!(key_event(BaseKey::Named(0x0D)).unwrap().0, "Enter");
        assert_eq!(key_event(BaseKey::Named(0x74)).unwrap().0, "F5");
        let a = key_event(BaseKey::Char('a')).unwrap();
        assert_eq!((a.1.as_str(), a.2), ("KeyA", 0x41));
        assert!(key_event(BaseKey::Media(0xB3)).is_none());
    }

    /// ふだんの Chrome（拡張を入れたもの）で、後ろにあるタブを読み、新しいタブで URL を開く。NEMU. を止めてから動かす
    /// （`NEMU_TEST_TAB=<タブの URL の一部> NEMU_TEST_PRESS=<押すリンクの名前> NEMU_TEST_OPEN=<開く URL> cargo test tab::tests::drives_the_usual_chrome -- --ignored --nocapture`）
    #[test]
    #[ignore]
    fn drives_the_usual_chrome() {
        use std::time::{Duration, Instant};
        crate::extension::listen(|| {});
        let since = Instant::now();
        while !crate::extension::connected() {
            assert!(since.elapsed() < Duration::from_secs(30), "拡張がつないでこなかった");
            std::thread::sleep(Duration::from_millis(200));
        }
        let want = std::env::var("NEMU_TEST_TAB").unwrap();
        let tabs = crate::extension::call("tabs", json!({})).unwrap();
        let found = tabs.as_array().unwrap().iter().find(|t| t["url"].as_str().unwrap_or("").contains(&want)).cloned();
        let found = found.unwrap_or_else(|| panic!("{want} のタブがない"));
        println!("タブ: {found}");
        let started = Instant::now();
        let mut tab = Tab::attach(found["id"].as_i64().unwrap()).unwrap();
        let items = tab.read();
        println!("読んだ（{} ms）: {:?}", started.elapsed().as_millis(), items.as_ref().map(|i| i.iter().take(8).map(|i| i.name.clone()).collect::<Vec<_>>()));
        let items = items.unwrap();
        assert!(items.len() > 1, "ページの中のものが読めない");
        // NEMU_TEST_PRESS の名前のもの（リンクなど）を押して、ページが移るか
        if let Ok(name) = std::env::var("NEMU_TEST_PRESS") {
            let id = items.iter().find(|i| i.name == name).unwrap_or_else(|| panic!("「{name}」がない")).id;
            let before = tab.eval("location.href").unwrap();
            tab.press(id).unwrap();
            std::thread::sleep(Duration::from_millis(2000));
            let after = tab.eval("location.href").unwrap();
            println!("押した: {before} → {after}");
            assert_ne!(before, after);
        }
        drop(tab);

        let open = std::env::var("NEMU_TEST_OPEN").unwrap();
        let mut tab = Tab::open_new().unwrap();
        tab.read().unwrap();
        let started = Instant::now();
        tab.submit(1, &open).unwrap();
        let items = tab.read().unwrap();
        println!("開いた（{} ms）: {:?}", started.elapsed().as_millis(), items.iter().take(8).map(|i| (i.name.clone(), i.value.clone())).collect::<Vec<_>>());
        assert_ne!(items[0].value.as_deref(), Some("about:blank"));
    }

    /// 入っている Chromium に NEMU. の拡張を入れて、拡張を通して読む・押す・打つ・送る・撮るができるか
    /// （`cargo test tab::tests::drives_a_tab_through_the_extension -- --ignored`。ポート 47615 を使う）
    #[test]
    #[ignore]
    fn drives_a_tab_through_the_extension() {
        use std::time::{Duration, Instant};
        let exe = std::env::var("NEMU_TEST_CHROME").map(std::path::PathBuf::from).unwrap_or_else(|_| {
            std::fs::read_dir("/opt/pw-browsers")
                .unwrap()
                .flatten()
                .flat_map(|e| [e.path().join("chrome-linux64/chrome"), e.path().join("chrome-linux/chrome")])
                .find(|p| p.exists() && !p.to_string_lossy().contains("headless"))
                .unwrap()
        });
        let extension = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../chrome-extension");
        let profile = std::env::temp_dir().join(format!("nemu-tab-test-{}", std::process::id()));
        crate::extension::listen(|| {});
        let mut child = std::process::Command::new(exe)
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(format!("--load-extension={}", extension.display()))
            .arg(format!("--disable-extensions-except={}", extension.display()))
            .args(["--headless=new", "--no-sandbox", "--no-first-run", "--window-size=900,700", "about:blank"])
            .spawn()
            .unwrap();
        let result = (|| -> Result<(), String> {
            let since = Instant::now();
            while !crate::extension::connected() {
                if since.elapsed() > Duration::from_secs(30) {
                    return Err("拡張がつないでこなかった".into());
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            let tabs = crate::extension::call("tabs", json!({}))?;
            assert!(!tabs.as_array().unwrap().is_empty(), "{tabs}");

            let mut tab = Tab::open_new()?;
            // ページは小さな HTTP サーバーで出す（拡張からは data: の URL に移れないため）
            let html = "<!doctype html><meta charset=utf-8><title>Test</title>\
                <p>問1 <b>正しいもの</b>を選べ</p><label><input type=radio name=r>盲点は見えない</label>\
                <input type=radio name=r aria-labelledby=a2><div id=a2>b. 色は恒常</div>\
                <label>名前 <input id=q></label>\
                <button onclick=\"document.title='clicked:'+q.value\">go</button>\
                <select id=s onchange=\"document.title='picked:'+s.value\"><option value=a>りんご</option><option value=b>みかん</option></select>\
                <form onsubmit=\"document.title='sent:'+t.value;return false\"><input id=t aria-label=送る欄></form>\
                <div style='height:3000px'></div><a href='#end' id=end>いちばん下</a>";
            let server = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
            let url = format!("http://127.0.0.1:{}/", server.local_addr().unwrap().port());
            std::thread::spawn(move || {
                use std::io::{Read, Write};
                for mut stream in server.incoming().flatten() {
                    let mut buf = [0u8; 2048];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    // /AIprog10.pdf は PDF として返す（ダウンロードを試す）
                    let (kind, body) = if String::from_utf8_lossy(&buf[..n]).starts_with("GET /AIprog10.pdf") {
                        ("application/pdf", "%PDF-1.4 test")
                    } else {
                        ("text/html; charset=utf-8", html)
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                }
            });
            // アドレスバー（1 番）に URL を入れて送ると開く
            tab.read()?;
            tab.submit(1, &url)?;
            std::thread::sleep(Duration::from_millis(800));
            let title = |tab: &Tab| -> String { tab.eval("document.title").unwrap().as_str().unwrap_or("").to_string() };

            let items = tab.read()?;
            let find = |items: &[Item], name: &str| items.iter().find(|i| i.name == name).map(|i| i.id).unwrap_or_else(|| panic!("「{name}」がない: {items:?}"));
            assert_eq!(items[0].name, "アドレスバー");
            // 設問の文は text で読め、ラベル・ボタンの文はくり返さない
            let texts: Vec<&str> = items.iter().filter(|i| i.kind == "text").map(|i| i.name.as_str()).collect();
            assert!(texts.contains(&"問1 正しいものを選べ"), "{texts:?}");
            assert!(!texts.iter().any(|t| t.contains("盲点") || t.contains("恒常") || t.contains("go") || t.contains("名前")), "{texts:?}");
            assert!(items.iter().any(|i| i.kind == "radio" && i.name == "盲点は見えない"), "{items:?}");
            assert!(items.iter().all(|i| i.name != "いちばん下"), "画面の外のものは出さない: {items:?}");
            let input = find(&items, "名前");
            let button = find(&items, "go");
            tab.type_into(input, "こんにちは")?;
            tab.press(button)?;
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(title(&tab), "clicked:こんにちは");

            let select = items.iter().find(|i| i.kind == "combobox").map(|i| i.id).unwrap();
            tab.type_into(select, "みかん")?;
            assert_eq!(title(&tab), "picked:b");

            let field = find(&items, "送る欄");
            tab.type_into(field, "やあ")?;
            tab.submit(field, "やあ")?;
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(title(&tab), "sent:やあ");

            // 画面の外のものは、押すときに表示の範囲に入れる
            tab.scroll(true)?;
            std::thread::sleep(Duration::from_millis(300));
            assert!(tab.eval("scrollY")?.as_f64().unwrap_or(0.0) > 100.0);

            let (jpeg, width, height) = tab.see()?;
            assert!(jpeg.len() > 500 && width > 100 && height > 100, "{width}x{height}");
            // 画像の左上あたりを押しても、エラーにならない
            let at = tab.shot_point(10.0, 10.0)?;
            tab.click_at(at, ClickKind::Left)?;

            tab.press_key(&crate::screen::parse_key("end")?)?;

            // ふだんの Chrome のダウンロードで、保存の画面を出さずにファイルを落とす（#391）
            let done = tab.download(Some(&format!("{url}AIprog10.pdf")))?;
            println!("{done}");
            let path = done.trim_start_matches("ダウンロードした：").split('（').next().unwrap_or("").to_string();
            assert_eq!(std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?, "%PDF-1.4 test");
            let _ = std::fs::remove_file(&path);
            // アドレスバーで開く
            tab.read()?;
            tab.submit(1, "about:blank")?;
            std::thread::sleep(Duration::from_millis(500));
            assert_eq!(tab.eval("location.href")?.as_str(), Some("about:blank"));
            Ok(())
        })();
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&profile);
        result.unwrap();
    }
}

/// ダウンロードが終わるのを待つ長さ
const DOWNLOAD_LIMIT: std::time::Duration = std::time::Duration::from_secs(180);

/// ふだんの Chrome（ログインしたまま）で `url` をダウンロードし、終わったら保存した場所を返す（#391）。
/// `url` がなければ、タブ `tab` で開いているページを落とす。保存の画面は出さない
pub fn download(url: Option<&str>, tab: Option<i64>) -> Result<String, String> {
    let mut args = json!({});
    if let Some(url) = url.map(str::trim).filter(|u| !u.is_empty()) {
        args["url"] = json!(url);
    } else if let Some(tab) = tab {
        args["tabId"] = json!(tab);
    } else {
        return Err("落とす URL がない。url を入れるか、ふだんの Chrome のタブを read_screen で選んでから使う".into());
    }
    let started = crate::extension::call("download_start", args).map_err(old_extension)?;
    let id = started["downloadId"].as_i64().ok_or("ダウンロードを始められなかった")?;
    let since = std::time::Instant::now();
    loop {
        let state = crate::extension::call("download_state", json!({ "downloadId": id })).map_err(old_extension)?;
        if let Some(done) = download_done(&state) {
            return done;
        }
        if since.elapsed() > DOWNLOAD_LIMIT {
            return Err(format!("{} 秒たってもダウンロードが終わらない（{}）", DOWNLOAD_LIMIT.as_secs(), progress(&state)));
        }
        if crate::ai::stopping() {
            return Err("止められた".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
}

/// ふだんの Chrome のタブ `id` を閉じる（#573。拡張の chrome.tabs.remove。debugger は拡張が先に外す）
pub fn close(id: i64) -> Result<(), String> {
    crate::extension::call("close_tab", json!({ "tabId": id })).map(|_| ()).map_err(old_extension)
}

/// 拡張が古くて頼み（ダウンロード・タブを閉じるなど）を知らないときは、更新のしかたを言う
fn old_extension(error: String) -> String {
    if error.contains("知らない頼み") {
        "NEMU. の拡張が古くて、これができない。使う人に、chrome://extensions の NEMU. のカードの ↻ を押してもらう".into()
    } else {
        error
    }
}

/// ダウンロードの様子（拡張の download_state）から、終わっていれば保存した場所かエラーを返す。まだなら None
fn download_done(state: &Value) -> Option<Result<String, String>> {
    match state["state"].as_str() {
        Some("complete") => {
            let path = state["filename"].as_str().unwrap_or("");
            let bytes = state["bytes"].as_u64().unwrap_or(0);
            let mime = state["mime"].as_str().unwrap_or("");
            if path.is_empty() {
                return Some(Err("ダウンロードは終わったが、保存した場所が分からない".into()));
            }
            // ファイルでなくページのリンクだった・ログインが切れていてログインのページが落ちた。使う人のダウンロードのフォルダに残さない
            if mime.contains("html") {
                let _ = std::fs::remove_file(path);
                return Some(Err(
                    "落ちてきたのはファイルではなく Web ページ（HTML）だったので、消した。ページへのリンクだったか、ログインが切れている。read_screen でファイルのリンク（PDF など）を探して、その URL を download に入れる".into(),
                ));
            }
            Some(Ok(format!("ダウンロードした：{path}（{} KB{}）", bytes.div_ceil(1024), if mime.is_empty() { String::new() } else { format!("、{mime}") })))
        }
        Some("interrupted") => Some(Err(format!("ダウンロードが止まった（{}）", state["error"].as_str().unwrap_or("理由は不明")))),
        _ => None,
    }
}

fn progress(state: &Value) -> String {
    let bytes = state["bytes"].as_u64().unwrap_or(0);
    match state["total"].as_u64().filter(|t| *t > 0) {
        Some(total) => format!("{} / {} KB", bytes / 1024, total / 1024),
        None => format!("{} KB", bytes / 1024),
    }
}

#[cfg(test)]
mod download_tests {
    use super::*;

    #[test]
    fn reads_the_download_state() {
        assert!(download_done(&json!({ "state": "in_progress", "bytes": 10 })).is_none());
        let done = download_done(&json!({ "state": "complete", "filename": "C:\\Users\\a\\Downloads\\AIprog10.pdf", "bytes": 2048, "mime": "application/pdf" }))
            .unwrap()
            .unwrap();
        assert!(done.contains("AIprog10.pdf") && done.contains("2 KB"), "{done}");
        // ログインのページが落ちたら、そう言う
        // ページ（HTML）が落ちたら、消してそう言う
        let page = std::env::temp_dir().join(format!("nemu-download-page-{}.htm", std::process::id()));
        std::fs::write(&page, "<html></html>").unwrap();
        let html = download_done(&json!({ "state": "complete", "filename": page.to_string_lossy(), "bytes": 13, "mime": "text/html" })).unwrap().unwrap_err();
        assert!(html.contains("消した") && !page.exists(), "{html}");
        let stopped = download_done(&json!({ "state": "interrupted", "error": "NETWORK_FAILED" })).unwrap().unwrap_err();
        assert!(stopped.contains("NETWORK_FAILED"));
        assert!(old_extension("知らない頼み「download_start」".into()).contains("↻"));
    }
}
