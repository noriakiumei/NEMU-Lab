//! 曲ごとに覚えておくこと（決定 053・062）：ネットで調べたテンポと、使う人が貼ったコメントから読んだ雰囲気、音から読んだ雰囲気。
//!
//! - ドキュメント\NEMU\music\about.json に残す。別の PC へは送らない
//! - 雰囲気は 5 つ（はねる・ゆったり・しっとり・激しい・かっこいい）。曲全体のものと、「1:12」のように時刻の付いた、その場面だけのものがある
//! - コメントの文は残さない（書いた人のものなので）。残すのは、時刻・雰囲気・そう書いてあった数だけ
//!
//! ここは、ネットにもファイルにも触らない（テストできる）。読み書きは `mod.rs`、調べるのは `search.rs`。

use serde::{Deserialize, Serialize};

/// 覚えておく曲の数と、1 曲の雰囲気の数
const MAX_SONGS: usize = 500;
const MAX_NOTES: usize = 200;
/// 1 度に読むコメントの長さ（文字）
const MAX_TEXT: usize = 100_000;
/// 時刻の付いた雰囲気が続く長さ（秒）。次の時刻が先に来たら、そこまで
const SCENE: f64 = 20.0;
/// 書かれた時刻より、これだけ前（秒）から始める
const EARLY: f64 = 1.0;
/// これより近い時刻（秒）は、同じ場面のことを書いているとみなす
const SAME_SCENE: u32 = 4;

/// 曲の雰囲気
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Feel {
    /// はねる・リズムに乗りたくなる
    Bouncy,
    /// ゆったり・しっとり
    Gentle,
    /// しっとり・切ない
    Sad,
    /// 激しい・盛り上がる
    Intense,
    /// かっこいい・暗めのノリ
    Cool,
}

/// 雰囲気を表すことば。上から順に見て、使ったことばは消す（「縦ノリ」を「ノリ」と二重に数えない）
const WORDS: [(Feel, &[&str]); 5] = [
    (
        Feel::Intense,
        &[
            "縦ノリ", "縦のり", "たてのり", "激し", "ヘドバン", "疾走", "暴れ", "ぶち上が", "ブチ上が", "ぶちあが", "ブチアガ", "盛り上が", "迫力", "重低音", "headbang", "heavy", "hype", "intense", "energetic",
            "banger",
        ],
    ),
    (Feel::Sad, &["しっとり", "切な", "せつな", "悲し", "哀愁", "エモい", "泣け", "泣い", "melanchol", "heartbreak"]),
    (Feel::Cool, &["かっこい", "かっこよ", "カッコい", "カッコよ", "格好い", "格好よ", "クール", "おしゃれ", "オシャレ", "stylish"]),
    (
        Feel::Gentle,
        &[
            "ゆったり", "優しい", "やさしい", "落ち着", "癒", "静か", "チル", "心地", "穏やか", "chill", "calm", "relax", "gentle", "sooth", "mellow",
        ],
    ),
    (
        Feel::Bouncy,
        &[
            "ノリ", "ノれる", "のれる", "跳ね", "はねる", "弾む", "弾ん", "踊", "グルーヴ", "グルーブ", "リズム", "軽快", "軽やか", "groov", "danc", "bounc", "catchy", "funky", "rhythm",
        ],
    ),
];
/// ことばの後ろ、この文字数のうちにあれば、打ち消しとみなして数えない（「踊れない」「迫力がない」）
const DENIED: [&str; 5] = ["ない", "なか", "ません", "悪", "苦手"];
const DENIED_WITHIN: usize = 5;
/// 「ない」が付いても、打ち消しではない言い方（「踊らずにいられない」「リズムがたまらない」「踊らないと損」）
const NOT_DENIED: [&str; 7] = ["られな", "ずに", "仕方", "しかな", "たまらな", "止まらな", "ないと"];
const NOT_DENIED_WITHIN: usize = 9;

/// 読み取った雰囲気。`at` は曲の何秒目か（なければ曲全体）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Note {
    #[serde(default)]
    pub at: Option<u32>,
    pub feel: Feel,
    pub count: u32,
}

/// 1 曲について覚えていること。曲名・アーティスト名は、聞いた曲の記録（`heard.rs`）と同じ形
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Song {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    /// ネットで調べ終えたか（見つからなかったときも true。同じ曲を何度も調べない）
    #[serde(default)]
    pub looked: bool,
    /// 調べて分かったテンポ（BPM）
    #[serde(default)]
    pub bpm: Option<f64>,
    #[serde(default)]
    pub notes: Vec<Note>,
    /// 音から読んだ雰囲気（`mood.rs`）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<Sound>,
}

/// 音から読んだ雰囲気と、そのもとになった特徴（10 個の数。音には戻せない。読み違いを、あとから調べて直すため）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sound {
    pub feel: Feel,
    /// はっきり分けられないときの、もう 1 つの雰囲気
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub near: Option<Feel>,
    #[serde(default)]
    pub traits: Vec<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    /// 曲をネットで調べてよいか。使う人が設定で入れるまで、調べない
    #[serde(default)]
    pub look_up: bool,
    #[serde(default)]
    pub songs: Vec<Song>,
}

impl About {
    pub fn get(&self, title: &str, artist: &str) -> Option<&Song> {
        self.songs.iter().find(|s| s.title == title && s.artist == artist)
    }

    fn entry(&mut self, title: &str, artist: &str) -> &mut Song {
        let i = self.songs.iter().position(|s| s.title == title && s.artist == artist).unwrap_or_else(|| {
            if self.songs.len() >= MAX_SONGS {
                // 調べただけの曲から忘れる。使う人が貼ったものは、なるべく残す
                let old = self.songs.iter().position(|s| s.notes.is_empty()).unwrap_or(0);
                self.songs.remove(old);
            }
            self.songs.push(Song { title: title.into(), artist: artist.into(), ..Song::default() });
            self.songs.len() - 1
        });
        &mut self.songs[i]
    }

    /// 調べた結果を残す
    pub fn looked(&mut self, title: &str, artist: &str, bpm: Option<f64>) {
        let song = self.entry(title, artist);
        song.looked = true;
        song.bpm = bpm;
    }

    /// コメントから読んだ雰囲気を足す。読み取れた数を返す（0 なら何も変えない）
    pub fn add(&mut self, title: &str, artist: &str, text: &str) -> usize {
        let found = read(text);
        if !found.is_empty() {
            let song = self.entry(title, artist);
            song.notes = merge(song.notes.iter().cloned().chain(found.iter().cloned()).collect());
        }
        found.iter().map(|n| n.count as usize).sum()
    }

    /// 音から読んだ雰囲気を残す。前と同じ雰囲気なら、何もせず false
    pub fn heard(&mut self, title: &str, artist: &str, sound: Sound) -> bool {
        if self.get(title, artist).and_then(|s| s.sound.as_ref()).is_some_and(|s| (s.feel, s.near) == (sound.feel, sound.near)) {
            return false;
        }
        self.entry(title, artist).sound = Some(sound);
        true
    }

    /// 貼ったコメントの分を忘れる
    pub fn clear_notes(&mut self, title: &str, artist: &str) {
        if let Some(song) = self.songs.iter_mut().find(|s| s.title == title && s.artist == artist) {
            song.notes.clear();
        }
        self.songs.retain(|s| s.looked || s.sound.is_some() || !s.notes.is_empty());
    }

    /// `words` をふくむ曲を忘れる。変わったら true
    pub fn forget(&mut self, words: &[String]) -> bool {
        let words: Vec<String> = words.iter().map(|w| w.trim().to_lowercase()).filter(|w| !w.is_empty()).collect();
        let before = self.songs.len();
        self.songs.retain(|s| !words.iter().any(|w| s.title.to_lowercase().contains(w) || s.artist.to_lowercase().contains(w)));
        self.songs.len() != before
    }
}

impl Song {
    /// 曲の `position` 秒目の雰囲気。その場面のことが書かれていればそれ、なければ曲全体のもの
    pub fn feel(&self, position: Option<f64>) -> Option<Feel> {
        let scene = position.and_then(|now| {
            let at = self.notes.iter().filter_map(|n| n.at).filter(|&at| f64::from(at) - EARLY <= now).max()?;
            (now < f64::from(at) + SCENE).then(|| self.most(Some(at))).flatten()
        });
        scene.or_else(|| self.most(None))
    }

    /// `at` のことを書いたもののうち、いちばん多い雰囲気。同じ数で割れていたら、決めない
    fn most(&self, at: Option<u32>) -> Option<Feel> {
        let here = || self.notes.iter().filter(|n| n.at == at);
        let top = here().max_by_key(|n| n.count)?;
        here().all(|n| n.feel == top.feel || n.count < top.count).then_some(top.feel)
    }
}

/// 同じ場面・同じ雰囲気をまとめ、時刻の順に並べる（曲全体のものが先）
fn merge(mut notes: Vec<Note>) -> Vec<Note> {
    notes.sort_by_key(|n| n.at);
    let mut out: Vec<Note> = Vec::new();
    let mut scene: Option<u32> = None;
    for mut note in notes {
        if let Some(at) = note.at {
            match scene {
                Some(start) if at - start <= SAME_SCENE => note.at = scene,
                _ => scene = Some(at),
            }
        }
        match out.iter_mut().find(|o| o.at == note.at && o.feel == note.feel) {
            Some(same) => same.count = same.count.saturating_add(note.count),
            None => out.push(note),
        }
    }
    out.truncate(MAX_NOTES);
    out
}

/// コメントを読む。1 行を 1 つとして、時刻と雰囲気のことばを探す
pub fn read(text: &str) -> Vec<Note> {
    let text: String = text.chars().take(MAX_TEXT).collect();
    let mut notes = Vec::new();
    // 「1:12」だけの行は、次の行のこと
    let mut carried: Vec<u32> = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        // YouTube からまとめて写すと付いてくる、書いた人の名前
        if line.starts_with('@') {
            carried.clear();
            continue;
        }
        let mut times = times(line);
        let feels = feels(line);
        if feels.is_empty() {
            carried = times;
            continue;
        }
        if times.is_empty() {
            times = std::mem::take(&mut carried);
        }
        carried.clear();
        for feel in feels {
            if times.is_empty() {
                notes.push(Note { at: None, feel, count: 1 });
            }
            notes.extend(times.iter().map(|&at| Note { at: Some(at), feel, count: 1 }));
        }
    }
    merge(notes)
}

/// 行の中の時刻（`1:12`・`1:02:03`）を、秒にして返す
fn times(line: &str) -> Vec<u32> {
    let plain: String = line
        .chars()
        .map(|c| match c {
            '：' => ':',
            '０'..='９' => char::from(b'0' + (c as u32 - '０' as u32) as u8),
            c => c,
        })
        .collect();
    plain
        .split(|c: char| !c.is_ascii_digit() && c != ':')
        .filter_map(|word| {
            let parts: Vec<&str> = word.split(':').collect();
            if !(2..=3).contains(&parts.len()) || parts[0].is_empty() || parts[0].len() > 2 || parts[1..].iter().any(|p| p.len() != 2) {
                return None;
            }
            let numbers: Vec<u32> = parts.iter().filter_map(|p| p.parse().ok()).collect();
            numbers[1..].iter().all(|&n| n < 60).then(|| numbers.iter().fold(0, |sum, n| sum * 60 + n))
        })
        .collect()
}

/// 前後の文から、打ち消されているかを見る。句読点の先は見ない
fn denied(before: &str, after: &str) -> bool {
    let near = |n: usize| after.chars().take_while(|c| !"、。,.！!？?\n".contains(*c)).take(n).collect::<String>();
    let has = |text: String, list: &[&str]| list.iter().any(|w| text.contains(w));
    before.ends_with("not ") || (has(near(DENIED_WITHIN), &DENIED) && !has(near(NOT_DENIED_WITHIN), &NOT_DENIED))
}

/// 行に書かれている雰囲気（同じものは 1 つに）
fn feels(line: &str) -> Vec<Feel> {
    let mut rest = line.to_lowercase();
    let mut found = Vec::new();
    for (feel, words) in WORDS {
        for word in words {
            let word = word.to_lowercase();
            while let Some(i) = rest.find(&word) {
                if !denied(&rest[..i], &rest[i + word.len()..]) && !found.contains(&feel) {
                    found.push(feel);
                }
                rest.replace_range(i..i + word.len(), "\n");
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(at: Option<u32>, feel: Feel, count: u32) -> Note {
        Note { at, feel, count }
    }

    #[test]
    fn comments_become_feels_with_and_without_times() {
        let notes = read("ここのリズム好きなんだよね\n1:12 からのリズムが好き\n２：０５ しっとりしてて泣ける\n@dance_fan\n2 年前\n最高");
        assert_eq!(notes, [note(None, Feel::Bouncy, 1), note(Some(72), Feel::Bouncy, 1), note(Some(125), Feel::Sad, 1)]);
        assert_eq!(read("1:02:03 heavy!"), [note(Some(3723), Feel::Intense, 1)]);
        assert!(read("12:345 リズ\n1:75\n").is_empty());
    }

    #[test]
    fn a_time_alone_belongs_to_the_next_line() {
        assert_eq!(read("0:45\nここ踊りたくなる\n静かな曲"), [note(None, Feel::Gentle, 1), note(Some(45), Feel::Bouncy, 1)]);
    }

    #[test]
    fn words_are_not_counted_twice_or_when_denied() {
        assert_eq!(read("縦ノリ最高"), [note(None, Feel::Intense, 1)]);
        for text in ["激しくない", "ノリが悪い", "踊れない", "盛り上がらない", "落ち着かない曲", "迫力がない", "静かじゃない", "not heavy"] {
            assert!(read(text).is_empty(), "{text}");
        }
        for text in ["踊らずにいられない", "このリズムたまらない", "踊らないと損", "踊れる。間奏がない"] {
            assert_eq!(read(text), [note(None, Feel::Bouncy, 1)], "{text}");
        }
    }

    #[test]
    fn near_times_are_one_scene() {
        assert_eq!(read("1:12 踊れる\n1:14 踊れる\n1:30 激しい"), [note(Some(72), Feel::Bouncy, 2), note(Some(90), Feel::Intense, 1)]);
    }

    #[test]
    fn the_scene_wins_over_the_whole_song() {
        let mut about = About::default();
        assert_eq!(about.add("曲", "人", "ゆったりした曲\n1:00 激しい\n1:10 踊れる"), 3);
        let song = about.get("曲", "人").unwrap();
        for (at, feel) in [(None, Feel::Gentle), (Some(30.0), Feel::Gentle), (Some(59.5), Feel::Intense), (Some(69.5), Feel::Bouncy), (Some(89.0), Feel::Bouncy), (Some(91.0), Feel::Gentle)] {
            assert_eq!(song.feel(at), Some(feel), "{at:?}");
        }
    }

    #[test]
    fn a_split_opinion_decides_nothing() {
        let mut about = About::default();
        about.add("曲", "", "激しい\n静かな曲");
        assert_eq!(about.get("曲", "").unwrap().feel(None), None);
        about.add("曲", "", "激しい");
        assert_eq!(about.get("曲", "").unwrap().feel(None), Some(Feel::Intense));
    }

    #[test]
    fn the_feel_read_from_the_sound_is_kept_until_it_changes() {
        let mut about = About::default();
        let sound = |feel| Sound { feel, near: None, traits: vec![1.0, 2.0] };
        assert!(about.heard("曲", "人", sound(Feel::Sad)));
        assert!(!about.heard("曲", "人", sound(Feel::Sad)), "同じなら書かない");
        assert!(about.heard("曲", "人", sound(Feel::Cool)));
        about.add("曲", "人", "激しい");
        about.clear_notes("曲", "人");
        let song = about.get("曲", "人").expect("コメントを消しても、音から読んだものは残る");
        assert_eq!((song.feel(None), song.sound.as_ref().map(|s| s.feel)), (None, Some(Feel::Cool)));
        let old: Song = serde_json::from_str(r#"{"title":"前の版の記録","notes":[{"at":null,"feel":"gentle","count":1}]}"#).unwrap();
        assert_eq!(old.sound, None);
    }

    #[test]
    fn sad_and_cool_words_are_read() {
        assert_eq!(read("切ない曲"), [note(None, Feel::Sad, 1)]);
        assert_eq!(read("かっこよすぎる"), [note(None, Feel::Cool, 1)]);
    }

    #[test]
    fn songs_are_forgotten() {
        let mut about = About::default();
        assert_eq!(about.add("曲", "", "最高"), 0);
        assert!(about.songs.is_empty(), "何も読めなければ、曲も足さない");
        about.add("夜の歌", "だれか", "踊れる");
        about.looked("朝の歌", "だれか", Some(120.0));
        about.clear_notes("夜の歌", "だれか");
        assert_eq!(about.songs.len(), 1, "調べてもいない曲は、コメントを消したら残らない");
        assert!(about.forget(&["朝の".into()]));
        assert!(about.songs.is_empty());
    }
}
