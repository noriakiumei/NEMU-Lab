//! 話した声を、文字にしたことばと一緒に、声のまま頭脳に渡す（決定 092）。渡せるのは Antigravity の `agy acp`（`acp.rs`）だけ。はじめはオフ。
//! - 渡すのは、登録した本人の声とみた、待ち受けの声だけ。ファイルには残さない
//! - 頭脳は、返事の 1 行目に、声と文字を比べた結果（［同じ］か［違う：…］）を書く。画面にも読み上げにも出さない
//! - 結果が届くまでと、食い違ったときは、何かを変える道具を使わせず、聞いたことを覚えない
//! - 渡せなかったら、文字だけで頼み直し、設定を入れ直すかアプリを開き直すまで文字で渡す

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;

use crate::hear::who;

/// 声と一緒に渡す頼み（チャットの記録には残さない）
pub(super) const HINT: &str = "（話した声そのものも添えた。返事の 1 行目に、声と、上の文字にしたことばを比べた結果だけを書く。名前・日時・数・頼みごとが同じなら［同じ］、どれかが違えば［違う：声で聞こえた、違うところのことば］（短く）。漢字とかな・句読点・言いよどみの違いは、同じとする。1 行目は使う人には見えない。道具を使うなら、その前に書く。リアクションを付けるなら、そのあとに書く。\
［違う］のときは、頼みごとを進めず、覚えもせず、どちらが正しいかを短く聞き返す。\
笑い・歌・間と話の流れは、声のほうを信じる。声色から気持ちを決めつけない。わけを当てたり、心配したりしない）";

/// 声と文字を比べた結果
#[derive(Debug, Clone, PartialEq)]
enum Compared {
    /// まだ届いていない
    Waiting,
    Same,
    /// 食い違った。声で聞こえたことば
    Differs(String),
}

/// 話した声 1 つ。どのことばの声かを、話し終わりの時刻とことばで見分ける
struct Heard {
    closed: Instant,
    text: String,
    sound: String,
}

static HEARD: Mutex<Option<Heard>> = Mutex::new(None);
/// 声を添えて頼んでいるあいだの、比べた結果。声を添えていなければ None
static COMPARED: Mutex<Option<Compared>> = Mutex::new(None);
/// 比べている頼みの番号。終わるか、文字だけで頼み直すと進む（待っていた道具を、次の頼みとして通さない）
static TURN: AtomicU64 = AtomicU64::new(0);
/// 声を添えた頼みで、道具を使ったか。使ったあとは、同じことを 2 回しないように、頼み直さない
static USED: AtomicBool = AtomicBool::new(false);
/// 声を渡せなかった
static REFUSED: AtomicBool = AtomicBool::new(false);

/// これより長い声は渡さない（秒）
const LONGEST: usize = 60;
/// 何かを変える道具が、比べた結果を待つ長さ
const WAIT: Duration = Duration::from_secs(1);

fn lock<T>(of: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    of.lock().unwrap_or_else(|e| e.into_inner())
}

/// 設定で、声のまま渡すことにしているか
pub(super) fn chosen() -> bool {
    who::limits().send_voice
}

/// いま、声を渡せるか
pub fn on() -> bool {
    chosen() && !refused()
}

/// 声を渡せなかったので、文字で渡しているか（設定の画面に出す）
pub fn refused() -> bool {
    REFUSED.load(Ordering::SeqCst)
}

/// 声を渡せなかった。`false` なら、もう一度試す
pub fn refuse(on: bool) {
    REFUSED.store(on, Ordering::SeqCst);
}

/// 渡せる長さの声か
pub fn fits(samples: &[f32], rate: u32) -> bool {
    !samples.is_empty() && samples.len() <= LONGEST * rate as usize
}

/// 登録した本人の声と分かった声を、`text` を送るときのために置く。送るときに使わなければ、次の声で消える
pub fn offer(closed: Instant, text: &str, samples: &[f32], rate: u32) {
    let kept = fits(samples, rate);
    *lock(&HEARD) = kept.then(|| Heard { closed, text: text.trim().into(), sound: base64::engine::general_purpose::STANDARD.encode(wav(samples, rate)) });
}

/// 置いてある声を捨てる
pub fn forget() {
    *lock(&HEARD) = None;
}

/// `closed` に話し終わった `text` の声。まとめて送ることば（言い足し）には、声が 1 つでは足りないので渡さない
pub(super) fn take(closed: Instant, text: &str) -> Option<String> {
    lock(&HEARD).take().filter(|heard| on() && heard.closed == closed && heard.text == text.trim()).map(|heard| heard.sound)
}

/// 16 ビット・モノラルの WAV にする
fn wav(samples: &[f32], rate: u32) -> Vec<u8> {
    let bytes = samples.len() as u32 * 2;
    let mut out = Vec::with_capacity(44 + bytes as usize);
    out.extend(b"RIFF");
    out.extend((36 + bytes).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(rate.to_le_bytes());
    out.extend((rate * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(bytes.to_le_bytes());
    for x in samples {
        out.extend(((x.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).to_le_bytes());
    }
    out
}

/// 声を添えた 1 回の頼み。終わったら（失敗しても）道具を開ける
pub(super) struct Turn;

impl Turn {
    pub(super) fn begin() -> Self {
        USED.store(false, Ordering::SeqCst);
        change(Some(Compared::Waiting));
        Self
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        change(None);
    }
}

/// 比べる頼みを、始める・終える
fn change(to: Option<Compared>) {
    let mut now = lock(&COMPARED);
    TURN.fetch_add(1, Ordering::SeqCst);
    *now = to;
}

/// 頭脳が道具を使った（使ってよいかを聞いてきた）
pub(super) fn used() {
    USED.store(true, Ordering::SeqCst);
}

/// 失敗したとき、文字だけで頼み直してよいか。道具を使ったか、食い違ったあとなら、頼み直さない
pub(super) fn may_retry() -> bool {
    !USED.load(Ordering::SeqCst) && differs().is_none()
}

/// 声を渡せず、文字だけで頼み直す。比べるものがないので、道具はふだんどおり使える
pub(super) fn text_only() {
    change(None);
}

/// 食い違ったなら、声で聞こえたことば
pub(super) fn differs() -> Option<String> {
    match &*lock(&COMPARED) {
        Some(Compared::Differs(words)) => Some(words.clone()),
        _ => None,
    }
}

/// いま、何かを変えてよいか。だめなら、頭脳に返すことば
pub(super) fn settled() -> Result<(), &'static str> {
    allowed(&lock(&COMPARED))
}

fn allowed(compared: &Option<Compared>) -> Result<(), &'static str> {
    match compared {
        None | Some(Compared::Same) => Ok(()),
        Some(Compared::Waiting) => Err("声と文字を比べた結果（［同じ］か［違う：…］）が、まだ届いていないので使えない。先にそれだけを書いてから、もう一度使う"),
        Some(Compared::Differs(_)) => Err("声と文字が食い違っているので、使えない。どちらが正しいかを、使う人に短く聞き返す"),
    }
}

/// 記憶の道具が、何かを変えてよいか。比べた結果は、道具の頼みとほぼ同時に届くことがあるので、少し待つ（tokio のスレッドの外で呼ぶ）
pub fn may_change() -> Result<(), &'static str> {
    let since = Instant::now();
    let turn = TURN.load(Ordering::SeqCst);
    loop {
        let now = lock(&COMPARED);
        if TURN.load(Ordering::SeqCst) != turn {
            return Err("この頼みは終わったので、使えない");
        }
        if *now != Some(Compared::Waiting) || since.elapsed() > WAIT {
            if now.is_some() {
                used();
            }
            return allowed(&now);
        }
        drop(now);
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// 返事の頭から、比べた結果を外す
#[derive(Default)]
pub(super) struct Mark {
    held: String,
    /// 印かどうかが決まった
    done: bool,
    /// 印を外したあと、本文が始まるまでの改行と空白も外す
    trim: bool,
}

/// これだけ書いても閉じないかっこは、印とみない（字）。「違う」と書きはじめたものは、閉じなくても食い違いとみる
const LONG_MARK: usize = 300;

impl Mark {
    /// 道具のあとの文。頭脳がもう一度書くことがあるので、また見る
    pub(super) fn again(&mut self) {
        self.done = false;
    }

    /// 届いた続き `delta` のうち、使う人に見せる分
    pub(super) fn feed(&mut self, delta: &str) -> String {
        if self.done {
            return self.shown(delta);
        }
        self.held.push_str(delta);
        let all = self.held.trim_start();
        // リアクションを先に書いたら、その次を見る
        let body = super::room::split_reaction(all).1;
        let front = all[..all.len() - body.len()].trim_end().to_string();
        if body.is_empty() {
            return String::new();
        }
        let Some(open) = body.strip_prefix(['［', '[']) else { return self.end() };
        let Some((inner, rest)) = open.split_once(['］', ']']) else {
            // 閉じるのを待たずに、道具を止める
            if let Some(found @ Compared::Differs(_)) = compared(open) {
                settle(found);
                return String::new();
            }
            return if open.chars().count() > LONG_MARK { self.end() } else { String::new() };
        };
        let Some(found) = compared(inner) else { return self.end() };
        let shown = front + rest.trim_start();
        self.held.clear();
        (self.done, self.trim) = (true, true);
        settle(found);
        self.shown(&shown)
    }

    /// 印ではなかった・ここで終わり：ためていた分を返す。閉じなかった［違う：… は見せない
    pub(super) fn end(&mut self) -> String {
        self.done = true;
        let held = std::mem::take(&mut self.held);
        let all = held.trim_start();
        let body = super::room::split_reaction(all).1;
        if body.strip_prefix(['［', '[']).is_some_and(|open| !open.contains(['］', ']']) && matches!(compared(open), Some(Compared::Differs(_)))) {
            let front = all[..all.len() - body.len()].to_string();
            return self.shown(&front);
        }
        self.shown(&held)
    }

    fn shown(&mut self, text: &str) -> String {
        let text = if self.trim { text.trim_start() } else { text };
        self.trim &= text.is_empty();
        text.to_string()
    }
}

/// 比べた結果を置く。食い違いと決まったら、同じ頼みのあいだは［同じ］に戻さない
fn settle(found: Compared) {
    let mut now = lock(&COMPARED);
    if now.is_some() && (!matches!(*now, Some(Compared::Differs(_))) || matches!(&found, Compared::Differs(words) if !words.is_empty())) {
        *now = Some(found);
    }
}

/// 食い違ったのに、頭脳が何も言わなかったときの聞き返し
pub(super) fn ask_back(words: &str) -> String {
    if words.is_empty() || words.chars().count() > 40 {
        "うまく聞き取れなかったみたい。もう一度言ってくれる？".into()
    } else {
        format!("「{words}」って聞こえたけど、合ってる？")
    }
}

/// かっこの中 `inner` が、比べた結果なら読む
fn compared(inner: &str) -> Option<Compared> {
    let inner = inner.trim();
    if inner == "同じ" {
        return Some(Compared::Same);
    }
    let words = inner.strip_prefix("違う")?.trim_start_matches(['：', ':', ' ', '　']).trim();
    Some(Compared::Differs(words.into()))
}

/// 印は 1 つしかないので、使うテストを同時に動かさない
#[cfg(test)]
pub(super) static IN_TESTS: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    fn read(chunks: &[&str]) -> (String, Option<Compared>) {
        let _turn = Turn::begin();
        let mut mark = Mark::default();
        let shown = chunks.iter().map(|chunk| mark.feed(chunk)).collect::<String>() + &mark.end();
        let found = lock(&COMPARED).clone();
        (shown, found)
    }

    #[test]
    fn the_first_line_is_read_and_not_shown() {
        let _one = lock(&IN_TESTS);
        assert_eq!(read(&["［同", "じ］", "\n", "おはよう", "。\n元気？"]), ("おはよう。\n元気？".into(), Some(Compared::Same)));
        assert_eq!(read(&["\n[違う: 明日の1時に起こして]\n1時？ 7時？"]), ("1時？ 7時？".into(), Some(Compared::Differs("明日の1時に起こして".into()))));
        assert_eq!(read(&["［違う］どっち？"]).1, Some(Compared::Differs(String::new())), "何と聞こえたか書いていなくても、食い違い");
    }

    #[test]
    fn other_brackets_stay_and_decide_nothing() {
        let _one = lock(&IN_TESTS);
        assert_eq!(read(&["［👍］", "いいね"]), ("［👍］いいね".into(), Some(Compared::Waiting)));
        assert_eq!(read(&["おは", "よう［同じ］"]), ("おはよう［同じ］".into(), Some(Compared::Waiting)));
        let long = format!("［{}", "あ".repeat(LONG_MARK));
        assert_eq!(read(&[&long, "い"]).0, format!("{long}い"));
    }

    #[test]
    fn a_mark_after_a_reaction_or_without_its_end_still_counts() {
        let _one = lock(&IN_TESTS);
        let differs = |words: &str| Some(Compared::Differs(words.into()));
        assert_eq!(read(&["［👍", "］", "\n［違う：1", "時］\n", "1時？"]), ("［👍］1時？".into(), differs("1時")));
        assert_eq!(read(&["［👍］［同じ］", "\nいいね"]), ("［👍］\nいいね".into(), Some(Compared::Same)));
        assert_eq!(read(&["［👍］"]), ("［👍］".into(), Some(Compared::Waiting)));
        assert_eq!(read(&["［違う：とちゅう"]), (String::new(), differs("とちゅう")), "閉じなくても、見せない");
        let long = "あ".repeat(LONG_MARK * 2);
        assert_eq!(read(&[&format!("［違う：{long}"), "］どっち？"]), ("どっち？".into(), differs(&long)));
        assert!(ask_back("1時").contains("1時") && !ask_back(&long).contains('あ'));
    }

    /// 比べた結果を待っている道具は、止めた・文字で頼み直した・次の頼みが始まったときに、通らない
    #[test]
    fn a_waiting_tool_is_refused_when_its_turn_ends() {
        let _one = lock(&IN_TESTS);
        for end in [|turn: Turn| drop(turn), |turn: Turn| { text_only(); std::mem::forget(turn) }, |turn: Turn| { drop(turn); std::mem::forget(Turn::begin()); settle(Compared::Same) }] {
            let turn = Turn::begin();
            let tool = std::thread::spawn(may_change);
            std::thread::sleep(Duration::from_millis(200));
            end(turn);
            assert!(tool.join().unwrap().unwrap_err().contains("終わった"));
            change(None);
        }
    }

    #[test]
    fn nothing_changes_until_the_voice_and_the_words_agree() {
        let _one = lock(&IN_TESTS);
        assert!(may_change().is_ok(), "文字で話しかけたとき");
        let turn = Turn::begin();
        assert!(may_change().unwrap_err().contains("まだ届いていない"));
        let mut mark = Mark::default();
        mark.feed("［違う：1時］");
        assert!(may_change().unwrap_err().contains("食い違っている"));
        mark.again();
        assert_eq!(mark.feed("［同じ］やっておくね"), "やっておくね");
        assert_eq!((differs().as_deref(), may_change().is_err()), (Some("1時"), true), "あとから同じと書いても、開けない");
        drop(turn);
        assert!(may_change().is_ok(), "次の頼みには残らない");
    }

    #[test]
    fn a_sound_is_used_only_with_its_own_words() {
        let _one = lock(&IN_TESTS);
        let (closed, other) = (Instant::now() - Duration::from_secs(1), Instant::now());
        let taken = |at, text: &str| lock(&HEARD).take().filter(|heard| heard.closed == at && heard.text == text).is_some();
        offer(closed, " ねえ ", &[0.0; 160], 16_000);
        assert!(taken(closed, "ねえ"));
        offer(closed, "ねえ", &[0.0; 160], 16_000);
        assert!(!taken(other, "ねえ"), "同じことばでも、別のときの声");
        offer(closed, "ねえ", &vec![0.0; LONGEST * 100 + 1], 100);
        assert!(!taken(closed, "ねえ"), "長すぎる声");
        offer(closed, "ねえ", &[0.0; 160], 16_000);
        assert_eq!(take(closed, "ねえ"), None, "はじめはオフ");
        assert!(lock(&HEARD).is_none(), "使わなかった声は残さない");
    }

    #[test]
    fn a_wav_has_its_header_and_samples() {
        let bytes = wav(&[0.0, 1.0, -2.0], 16_000);
        assert_eq!((bytes.len(), &bytes[..4], &bytes[8..16]), (50, &b"RIFF"[..], &b"WAVEfmt "[..]));
        assert_eq!(u32::from_le_bytes(bytes[24..28].try_into().unwrap()), 16_000);
        assert_eq!(bytes[44..], [0, 0, 0xFF, 0x7F, 0x01, 0x80]);
    }
}
