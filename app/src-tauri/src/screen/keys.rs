//! AI が押すキーの名前（`press_key`）を読む

/// AI が押すキー（`press_key`）。名前は小文字で、`ctrl+f` のように + でつなぐ
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeySpec {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub key: BaseKey,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BaseKey {
    /// 再生・次の曲・音量などのメディアキー（Windows の仮想キーコード）。どのウィンドウにも向けずに押す
    Media(u16),
    /// Enter・矢印・F1 などの名前のあるキー（Windows の仮想キーコード）
    Named(u16),
    /// 1文字
    Char(char),
}

impl KeySpec {
    /// Ctrl・Alt・Shift といっしょに押すか
    pub fn has_modifiers(&self) -> bool {
        self.ctrl || self.alt || self.shift
    }
}

/// メディアキーの名前と仮想キーコード
const MEDIA_KEYS: [(&str, u16); 7] = [
    ("play_pause", 0xB3),
    ("next_track", 0xB0),
    ("prev_track", 0xB1),
    ("stop", 0xB2),
    ("volume_up", 0xAF),
    ("volume_down", 0xAE),
    ("mute", 0xAD),
];

/// 名前のあるキーと仮想キーコード
const NAMED_KEYS: [(&str, u16); 14] = [
    ("enter", 0x0D),
    ("tab", 0x09),
    ("escape", 0x1B),
    ("esc", 0x1B),
    ("space", 0x20),
    ("backspace", 0x08),
    ("delete", 0x2E),
    ("up", 0x26),
    ("down", 0x28),
    ("left", 0x25),
    ("right", 0x27),
    ("home", 0x24),
    ("end", 0x23),
    ("pageup", 0x21),
];

/// `press_key` のキーの名前を読む
pub fn parse_key(text: &str) -> Result<KeySpec, String> {
    let text = text.trim().to_lowercase();
    let mut spec = KeySpec { ctrl: false, alt: false, shift: false, key: BaseKey::Char(' ') };
    let parts: Vec<&str> = if text == "+" { vec!["+"] } else { text.split('+').map(str::trim).collect() };
    let (last, mods) = parts.split_last().ok_or("キーが空っぽ")?;
    for m in mods {
        match *m {
            "ctrl" | "control" => spec.ctrl = true,
            "alt" => spec.alt = true,
            "shift" => spec.shift = true,
            other => return Err(format!("知らないキー「{other}」。ctrl・alt・shift と組み合わせる")),
        }
    }
    let name = *last;
    spec.key = if let Some((_, vk)) = MEDIA_KEYS.iter().find(|(n, _)| *n == name) {
        BaseKey::Media(*vk)
    } else if let Some((_, vk)) = NAMED_KEYS.iter().find(|(n, _)| *n == name) {
        BaseKey::Named(*vk)
    } else if name == "pagedown" {
        BaseKey::Named(0x22)
    } else if let Some(n) = name.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=12).contains(n)) {
        BaseKey::Named(0x6F + n)
    } else {
        let mut chars = name.chars();
        match (chars.next(), chars.next()) {
            (Some(c), None) => BaseKey::Char(c),
            _ => return Err(format!("知らないキー「{name}」")),
        }
    };
    if matches!(spec.key, BaseKey::Media(_)) && spec.has_modifiers() {
        return Err("メディアキーは ctrl などと組み合わせない".into());
    }
    Ok(spec)
}

#[cfg(test)]
mod tests {
    use super::{parse_key, BaseKey};

    #[test]
    fn reads_keys() {
        assert_eq!(parse_key("play_pause").unwrap().key, BaseKey::Media(0xB3));
        assert_eq!(parse_key(" Enter ").unwrap().key, BaseKey::Named(0x0D));
        assert_eq!(parse_key("pagedown").unwrap().key, BaseKey::Named(0x22));
        assert_eq!(parse_key("f5").unwrap().key, BaseKey::Named(0x74));
        let ctrl_f = parse_key("ctrl+f").unwrap();
        assert!(ctrl_f.ctrl && !ctrl_f.alt && ctrl_f.key == BaseKey::Char('f'));
        assert!(!ctrl_f.key.eq(&BaseKey::Char('F')));
        assert_eq!(parse_key("+").unwrap().key, BaseKey::Char('+'));
        assert!(parse_key("ctrl+play_pause").is_err());
        assert!(parse_key("hyper+a").is_err());
        assert!(parse_key("f13").is_err());
        assert!(parse_key("").is_err());
    }
}
