//! 使う人と一緒に聞いた曲の記録（決定 050）。
//!
//! - 曲名・アーティスト名・聞いた回数と長さ・最後に聞いた時刻・テンポを、ドキュメント\NEMU\music\heard.json に残す
//! - チャットで話しかけられたとき、いま流れている曲と、最近聞いた曲を、頭脳に渡す（曲の話についていけるように）
//! - 前に聞いた曲がまた流れたら、覚えているテンポを手がかりにする（倍・半分の数え間違いを減らす）
//! - 1 回通して聞いた曲は、区切りの時刻と盛り上がりの高さも残す（`plan.rs`。決定 070）
//! - 「〜は忘れて」と言われたら、そのことばをふくむ曲を消す。「チャットの記録を消す」では全部消す
//!
//! ここは、OS にもファイルにも触らない（テストできる）。読み書きは `mod.rs`。

use serde::{Deserialize, Serialize};

use super::plan::Plan;

/// 覚えておく曲の数。越えたら、最後に聞いたのが古いものから忘れる
const MAX_SONGS: usize = 500;
/// チャットに渡す、最近聞いた曲の数
const RECENT: usize = 5;
/// 曲名・アーティスト名の長さの上限（文字）
const NAME_CHARS: usize = 80;

/// 1 曲の記録
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    /// 聞いた回数と、合わせた長さ（秒）
    pub plays: u32,
    pub seconds: u64,
    /// 最後に聞いた時刻（`YYYY-MM-DD HH:MM`）
    pub last: String,
    /// テンポ（BPM）。分からなければ 0
    #[serde(default)]
    pub bpm: f64,
    /// 曲の区切り。1 回通して聞くまで・はっきりしない曲では None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<Plan>,
}

/// 聞き終えた 1 回分
#[derive(Debug, Clone, PartialEq)]
pub struct Listen {
    pub title: String,
    pub artist: String,
    pub seconds: f64,
    /// 聞いているあいだのテンポ（まん中の値）。分からなければ 0
    pub bpm: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Heard {
    #[serde(default)]
    pub songs: Vec<Song>,
}

/// 曲名は、再生しているページやアプリが決める文字。1 行にして、渡す文の区切りに使う括弧を外す（指示文のふりをさせない）
pub fn clip(text: &str) -> String {
    let plain: String = text.chars().map(|c| if "（）()「」『』[]【】<>".contains(c) || c.is_control() { ' ' } else { c }).collect();
    let line = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    line.chars().take(NAME_CHARS).collect::<String>().trim_end().to_string()
}

impl Heard {
    fn find(&mut self, title: &str, artist: &str) -> Option<&mut Song> {
        self.songs.iter_mut().find(|s| s.title == title && s.artist == artist)
    }

    /// 聞き終えた曲を足す。`at` は、聞き終えた時刻（`YYYY-MM-DD HH:MM`）
    pub fn add(&mut self, listen: &Listen, at: &str) {
        let (title, artist) = (clip(&listen.title), clip(&listen.artist));
        if title.is_empty() {
            return;
        }
        let seconds = listen.seconds.max(0.0).round() as u64;
        match self.find(&title, &artist) {
            Some(song) => {
                song.plays += 1;
                song.seconds += seconds;
                song.last = at.to_string();
                if listen.bpm > 0.0 {
                    song.bpm = listen.bpm;
                }
            }
            None => self.songs.push(Song { title, artist, plays: 1, seconds, last: at.to_string(), bpm: listen.bpm.max(0.0), plan: None }),
        }
        if self.songs.len() > MAX_SONGS {
            // 時刻は桁をそろえた文字なので、文字の順が時刻の順
            self.songs.sort_by(|a, b| b.last.cmp(&a.last));
            self.songs.truncate(MAX_SONGS);
        }
    }

    /// 聞いた曲を、最後に聞いたのが新しい順に
    pub fn recent(&self) -> Vec<&Song> {
        let mut songs: Vec<&Song> = self.songs.iter().collect();
        songs.sort_by(|a, b| b.last.cmp(&a.last));
        songs
    }

    /// 前に聞いたときのテンポ
    pub fn bpm_of(&self, title: &str, artist: &str) -> Option<f64> {
        let (title, artist) = (clip(title), clip(artist));
        self.songs.iter().find(|s| s.title == title && s.artist == artist).map(|s| s.bpm).filter(|b| *b > 0.0)
    }

    /// 覚えている曲の区切り
    pub fn plan_of(&self, title: &str, artist: &str) -> Option<&Plan> {
        self.songs.iter().find(|s| s.title == title && s.artist == artist)?.plan.as_ref()
    }

    /// 曲の区切りを覚える（None なら忘れる）。記録にない曲なら false
    pub fn set_plan(&mut self, title: &str, artist: &str, plan: Option<Plan>) -> bool {
        let song = self.find(title, artist);
        song.map(|s| s.plan = plan).is_some()
    }

    /// `words` のどれかを曲名かアーティスト名にふくむ曲を忘れる。忘れたものがあれば true
    pub fn forget(&mut self, words: &[String]) -> bool {
        let before = self.songs.len();
        let words: Vec<String> = words.iter().map(|w| w.trim().to_lowercase()).filter(|w| !w.is_empty()).collect();
        self.songs.retain(|s| !words.iter().any(|w| s.title.to_lowercase().contains(w) || s.artist.to_lowercase().contains(w)));
        self.songs.len() != before
    }

    /// チャットの頭脳に渡す文。`now` は、いま流れている曲（曲名, アーティスト名, テンポ）。渡すことがなければ空
    pub fn context(&self, now: Option<(&str, &str, f64)>) -> String {
        let name = |title: &str, artist: &str| if artist.is_empty() { format!("「{title}」") } else { format!("「{title}」（{artist}）") };
        let mut lines = Vec::new();
        let playing = now.map(|(t, a, bpm)| (clip(t), clip(a), bpm)).filter(|(t, _, _)| !t.is_empty());
        if let Some((title, artist, bpm)) = &playing {
            let before = self.songs.iter().find(|s| &s.title == title && &s.artist == artist);
            let times = before.map_or("はじめて聞く曲".to_string(), |s| format!("前にも {} 回聞いた", s.plays));
            let tempo = if *bpm > 0.0 { format!("、テンポは {} BPM くらい", bpm.round()) } else { String::new() };
            lines.push(format!("- いま使う人が聞いている曲：{}（{times}{tempo}）", name(title, artist)));
        }
        let recent = self
            .recent()
            .into_iter()
            .filter(|s| playing.as_ref().is_none_or(|(t, a, _)| &s.title != t || &s.artist != a))
            .take(RECENT);
        for s in recent {
            lines.push(format!("- 最近聞いた曲：{}（{} 回、最後は {}）", name(&s.title, &s.artist), s.plays, s.last));
        }
        lines.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listen(title: &str, artist: &str, bpm: f64) -> Listen {
        Listen { title: title.into(), artist: artist.into(), seconds: 200.0, bpm }
    }

    #[test]
    fn counts_the_same_song_and_keeps_the_tempo() {
        let mut h = Heard::default();
        h.add(&listen("夜の歌", "だれか", 128.0), "2026-12-24 10:00");
        h.add(&listen("夜の歌", "だれか", 0.0), "2026-12-24 11:00");
        assert_eq!(h.songs.len(), 1);
        assert_eq!((h.songs[0].plays, h.songs[0].seconds), (2, 400));
        assert_eq!(h.songs[0].last, "2026-12-24 11:00");
        assert_eq!(h.bpm_of("夜の歌", "だれか"), Some(128.0), "テンポが分からなかった回では、前のテンポを残す");
        assert_eq!(h.bpm_of("夜の歌", "べつの人"), None);
    }

    #[test]
    fn keeps_the_plan_until_it_is_forgotten() {
        let plan = Plan { length: 200.0, parts: Vec::new() };
        let mut h = Heard::default();
        assert!(!h.set_plan("夜の歌", "だれか", Some(plan.clone())), "聞いた曲の記録にない曲");
        h.add(&listen("夜の歌", "だれか", 128.0), "2026-12-24 10:00");
        assert!(!serde_json::to_string(&h).unwrap().contains("plan"));
        assert!(h.set_plan("夜の歌", "だれか", Some(plan.clone())));
        h.add(&listen("夜の歌", "だれか", 128.0), "2026-12-24 11:00");
        let read: Heard = serde_json::from_str(&serde_json::to_string(&h).unwrap()).unwrap();
        assert_eq!(read.plan_of("夜の歌", "だれか"), Some(&plan));
        h.set_plan("夜の歌", "だれか", None);
        assert_eq!(h.plan_of("夜の歌", "だれか"), None);
    }

    #[test]
    fn a_song_without_a_title_is_not_kept() {
        let mut h = Heard::default();
        h.add(&listen("  ", "だれか", 100.0), "2026-12-24 10:00");
        assert!(h.songs.is_empty());
        let long = format!("{} つづき", "あ".repeat(NAME_CHARS - 1));
        assert_eq!(clip(&clip(&long)), clip(&long), "切ったところが空白でも、もう一度そろえて変わらない");
    }

    #[test]
    fn forgets_by_word_and_drops_the_oldest() {
        let mut h = Heard::default();
        for i in 0..MAX_SONGS + 3 {
            h.add(&listen(&format!("曲{i:04}"), "", 100.0), &format!("2026-12-{:02} 10:{:02}", 1 + i / 60, i % 60));
        }
        assert_eq!(h.songs.len(), MAX_SONGS);
        assert!(h.songs.iter().all(|s| s.title != "曲0000"), "いちばん古い曲から忘れる");
        h.add(&listen("Night Song", "", 100.0), "2026-12-30 10:00");
        assert!(h.forget(&["night".to_string()]), "大文字と小文字は区別しない");
        assert!(h.forget(&["曲0499".to_string()]));
        assert!(!h.forget(&["曲0499".to_string(), " ".to_string()]), "空のことばでは何も忘れない");
    }

    #[test]
    fn tells_the_chat_what_is_playing_and_what_was_heard() {
        let mut h = Heard::default();
        assert_eq!(h.context(None), "");
        h.add(&listen("夜の歌", "だれか", 128.0), "2026-12-24 10:00");
        h.add(&listen("朝の歌", "", 90.0), "2026-12-24 11:00");
        let text = h.context(Some(("夜の歌", "だれか", 127.6)));
        assert!(text.contains("いま使う人が聞いている曲：「夜の歌」（だれか）（前にも 1 回聞いた、テンポは 128 BPM くらい）"), "{text}");
        assert!(text.contains("最近聞いた曲：「朝の歌」（1 回、最後は 2026-12-24 11:00）"), "{text}");
        assert_eq!(text.matches("夜の歌").count(), 1, "いま聞いている曲は、最近聞いた曲に重ねない");
        assert!(h.context(Some(("新しい歌", "", 0.0))).contains("はじめて聞く曲"));
    }
}
