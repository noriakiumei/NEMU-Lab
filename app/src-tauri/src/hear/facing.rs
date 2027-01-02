//! 顔の向きで、NEMU. に話しているかを見分ける試し（決定 111。改善 `face-address`、はじめはオフ）。
//! いまは記録するだけで、ことばは流さない。向きは「横を向いているか」だけを、時刻を付けてメモリーに短く持つ。
//! 記録（`hear/facing.jsonl`）に残すのは数と印だけで、ことばも画像も入れない

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::gate::{self, Around, Why};
use super::who::{append, read_rows, rewrite_rows};

/// 向きを覚えておく長さ（話の上限より長く）
const KEEP: Duration = Duration::from_secs(120);
/// この区切りごとに、顔が読めていたかを見る
const BIN: f32 = 0.5;
/// NEMU. の返事の直後、向きでは落とさない長さ（秒）
const SOON: f32 = 10.0;

/// いつ・横を向いていたか（顔が読めなければ None）
static SEEN: Mutex<VecDeque<(Instant, Option<bool>)>> = Mutex::new(VecDeque::new());
/// 記録のファイルを、1 か所ずつ触る
static LOG: Mutex<()> = Mutex::new(());

fn keep(seen: &mut VecDeque<(Instant, Option<bool>)>, now: Instant, aside: Option<bool>) {
    seen.push_back((now, aside));
    while seen.front().is_some_and(|(at, _)| now.saturating_duration_since(*at) > KEEP) {
        seen.pop_front();
    }
}

/// `from` から `to` までのうち、横を向いていた割合。顔が読めていた時間が半分もなければ None
fn share_of(seen: &VecDeque<(Instant, Option<bool>)>, from: Instant, to: Instant) -> Option<f32> {
    let length = to.saturating_duration_since(from).as_secs_f32();
    let mut bins = vec![false; (length / BIN).ceil().max(1.0) as usize];
    let (mut read, mut aside) = (0, 0);
    for (at, side) in seen.iter().filter(|(at, _)| *at >= from && *at <= to) {
        let Some(side) = side else { continue };
        let bin = (at.duration_since(from).as_secs_f32() / BIN) as usize;
        let last = bins.len() - 1;
        bins[bin.min(last)] = true;
        read += 1;
        aside += usize::from(*side);
    }
    let covered = bins.iter().filter(|bin| **bin).count() * 2 >= bins.len();
    (covered && read > 0).then(|| aside as f32 / read as f32)
}

/// 向きの決まりが、どうするか
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Rule {
    /// 名前を呼んだ
    Called,
    /// NEMU. の質問への答え
    Answer,
    /// NEMU. の返事の直後・割り込み
    Soon,
    /// 顔が読めなかった
    Unknown,
    /// こちらを向いていた：いまの決まりのまま
    Keep,
    /// 半分以上、横を向いていた：流すことになる
    Drop,
}

/// 上から順に当てはめる。`aside` は、話している間に横を向いていた割合
pub fn rule(why: Why, around: &Around, cut_in: bool, aside: Option<f32>) -> Rule {
    let since = |limit: f32| around.since.is_some_and(|since| since <= limit);
    match aside {
        _ if why == Why::Called || around.attending => Rule::Called,
        _ if around.asked && since(gate::ASKED) => Rule::Answer,
        _ if cut_in || around.busy || since(SOON) => Rule::Soon,
        None => Rule::Unknown,
        Some(aside) if aside >= 0.5 => Rule::Drop,
        Some(_) => Rule::Keep,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Row {
    id: i64,
    at: String,
    aside: Option<f32>,
    rule: Rule,
    /// いまの決まりで、返事に回したか
    talked: bool,
    /// 使う人の答え：NEMU. 宛てだったか
    #[serde(default, skip_serializing_if = "Option::is_none")]
    nemu: Option<bool>,
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    Some(super::home(app)?.join("facing.jsonl"))
}

/// 名前を呼んだか・質問を待っているかは、「話しかけられたときだけ答える」がオフでも見る
pub struct Heard<'a> {
    pub text: &'a str,
    pub why: Why,
    /// 会話のほかで、答えを待っている（確認カード・作業の質問）
    pub asked: bool,
}

/// 聞いたことば 1 つ分を記録する。向きでは流すのに返事に回したときは、「ネム宛て？」を画面で聞く
pub fn note(app: &AppHandle, ended: Instant, seconds: f32, heard: Heard, around: &Around, cut_in: bool, talked: bool) {
    let why = if gate::names(heard.text) { Why::Called } else { heard.why };
    let began = ended.checked_sub(Duration::from_secs_f32(seconds)).unwrap_or(ended);
    let aside = share_of(&SEEN.lock().unwrap_or_else(|e| e.into_inner()), began, ended);
    let now = chrono::Local::now();
    let row = Row { id: now.timestamp_millis(), at: now.to_rfc3339(), aside: aside.map(|x| (x * 100.0).round() / 100.0), rule: if heard.asked && why != Why::Called { Rule::Answer } else { rule(why, around, cut_in, aside) }, talked, nemu: None };
    let Some(path) = file(app) else { return };
    {
        let _turn = LOG.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = append(&path, &row) {
            eprintln!("向きの試しの記録を残せなかった: {e}");
            return;
        }
    }
    if row.rule == Rule::Drop && talked {
        let _ = app.emit_to("main", "hear-face-ask", row.id);
    }
}

/// カメラの画面から：いま横を向いているか（顔が読めなければ null）。オフのあいだは持たない
#[tauri::command]
pub fn see_facing(aside: Option<bool>) {
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if crate::improvements::on(crate::improvements::FACE_ADDRESS) {
        keep(&mut seen, Instant::now(), aside);
    } else {
        seen.clear();
    }
}

/// 「ネム宛て／違う」の答え
#[tauri::command]
pub fn face_address_answer(app: AppHandle, id: i64, nemu: bool) -> Result<(), String> {
    let path = file(&app).ok_or("アプリのデータのフォルダがない")?;
    let _turn = LOG.lock().unwrap_or_else(|e| e.into_inner());
    rewrite_rows::<Row>(&path, false, |row| {
        if row.id == id {
            row.nemu = Some(nemu);
        }
    })
    .map_err(|e| e.to_string())
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    /// 記録したことば
    heard: usize,
    /// そのうち、顔が読めなかったもの
    unknown: usize,
    /// 返事に回したが、向きでは流すことになったもの
    dropped: usize,
    /// その答え
    nemu: usize,
    other: usize,
}

fn summary(rows: &[Row]) -> Summary {
    let dropped = || rows.iter().filter(|row| row.rule == Rule::Drop && row.talked);
    Summary {
        heard: rows.len(),
        unknown: rows.iter().filter(|row| row.rule == Rule::Unknown).count(),
        dropped: dropped().count(),
        nemu: dropped().filter(|row| row.nemu == Some(true)).count(),
        other: dropped().filter(|row| row.nemu == Some(false)).count(),
    }
}

/// 設定の画面に出す数
#[tauri::command]
pub fn face_address_summary(app: AppHandle) -> Summary {
    let _turn = LOG.lock().unwrap_or_else(|e| e.into_inner());
    file(&app).map(|path| summary(&read_rows(&path))).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_share_needs_a_face_for_half_of_the_talk() {
        let from = Instant::now();
        let at = |ms: u64| from + Duration::from_millis(ms);
        let mut seen = VecDeque::new();
        for ms in (0..4000).step_by(150) {
            keep(&mut seen, at(ms), Some(ms >= 1000));
        }
        assert!(share_of(&seen, at(0), at(4000)).unwrap() > 0.7);
        assert_eq!(share_of(&seen, at(0), at(900)), Some(0.0));
        assert_eq!(share_of(&seen, at(0), at(10_000)), None, "顔が読めたのは 4 割");
        keep(&mut seen, at(200_000), None);
        assert_eq!(seen.len(), 1, "古いものは持たない");
        assert_eq!(share_of(&seen, at(199_000), at(200_000)), None);
    }

    #[test]
    fn only_words_said_while_looking_away_would_be_dropped() {
        let quiet = Around::default();
        let after = |since: f32, asked: bool| Around { since: Some(since), asked, ..Around::default() };
        assert_eq!(rule(Why::Asking, &quiet, false, Some(0.5)), Rule::Drop);
        assert_eq!(rule(Why::Asking, &quiet, false, Some(0.4)), Rule::Keep);
        assert_eq!(rule(Why::Asking, &quiet, false, None), Rule::Unknown);
        assert_eq!(rule(Why::Called, &quiet, false, Some(1.0)), Rule::Called);
        assert_eq!(rule(Why::GoingOn, &after(9.0, false), false, Some(1.0)), Rule::Soon);
        assert_eq!(rule(Why::GoingOn, &after(11.0, false), false, Some(1.0)), Rule::Drop);
        assert_eq!(rule(Why::GoingOn, &after(15.0, true), false, Some(1.0)), Rule::Answer);
        assert_eq!(rule(Why::GoingOn, &quiet, true, Some(1.0)), Rule::Soon);
    }

    #[test]
    fn the_summary_counts_the_answers() {
        let row = |rule, talked, nemu| Row { id: 0, at: String::new(), aside: None, rule, talked, nemu };
        let rows = [row(Rule::Drop, true, Some(true)), row(Rule::Drop, true, Some(false)), row(Rule::Drop, true, None), row(Rule::Drop, false, None), row(Rule::Unknown, true, None)];
        assert_eq!(summary(&rows), Summary { heard: 5, unknown: 1, dropped: 3, nemu: 1, other: 1 });
    }
}
