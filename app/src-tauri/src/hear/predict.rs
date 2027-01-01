//! 次に来そうな使う人の反応を予測しておく試し（決定 103。改善 `guess-reply`。はじめはオフ）。
//! 返事のあとで、反応を 3 つと、それぞれの手がかりのことば・返事の向き・出だしの一言を AI に考えてもらい、出だしの声を先に作る。
//! 次に話しかけられて手がかりが 1 つの予測にだけ当たれば、出だしから話し、頭脳には続きを書いてもらう。
//! 予測はメモリーにだけ置き、記憶・日記・チャットの記録には残さない

use serde::Deserialize;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Guess {
    /// どんな反応か（「賛成」「迷い」など）
    reaction: String,
    /// その反応なら、使う人のことばに入りそうな短いことば
    cues: Vec<String>,
    /// 返事の向き
    direction: String,
    /// 返事の出だしの一言
    opener: String,
}

/// これより古い予測は使わない
const FRESH: Duration = Duration::from_secs(180);
/// これより長いことばには、出だしを決め打ちしない（話が変わっていることが多い）
const SHORT: usize = 40;
/// 出だしの一言の長さ（字）
const OPENER: usize = 20;
/// 予測に渡す、直近のやりとりの数
const TALKS: usize = 4;

static READY: Mutex<Option<(Instant, Vec<Guess>)>> = Mutex::new(None);
static SAID: Mutex<VecDeque<(String, String)>> = Mutex::new(VecDeque::new());
/// 予測を捨てた回数。考えているあいだに増えたら、その予測は使わない
static AGE: AtomicU64 = AtomicU64::new(0);

fn lock<T>(value: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    value.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn on() -> bool {
    crate::improvements::on(crate::improvements::GUESS_REPLY)
}

/// いまの予測を捨てる
pub fn clear() {
    AGE.fetch_add(1, Ordering::SeqCst);
    *lock(&READY) = None;
}

/// 忘れさせた回数
static FORGOTTEN: AtomicU64 = AtomicU64::new(0);

/// 返事を始めるときに読む。`after_reply` までに忘れさせていれば、そのやりとりは使わない
pub fn forgotten() -> u64 {
    FORGOTTEN.load(Ordering::SeqCst)
}

/// 忘れさせた：直近のやりとりも捨てる
pub fn forget() {
    FORGOTTEN.fetch_add(1, Ordering::SeqCst);
    lock(&SAID).clear();
    clear();
}

/// 予測があれば、頭脳に添える文と、当たったときの出だし
pub fn note(text: &str) -> Option<(String, Option<String>)> {
    if !on() {
        return None;
    }
    let ready = lock(&READY);
    let (_, guesses) = ready.as_ref().filter(|(at, _)| at.elapsed() < FRESH)?;
    Some(noted(guesses, text))
}

/// 使う人のことば `text` が、予測に当たっているか（出だしが決まるか）
pub fn hits(text: &str) -> bool {
    note(text).is_some_and(|(_, opener)| opener.is_some())
}

fn noted(guesses: &[Guess], text: &str) -> (String, Option<String>) {
    if let Some(guess) = matched(guesses, text) {
        let note = format!(
            "\n\n（NEMU. のアプリから：この反応は予測していた（{}）。この返事は、アプリが先に声で「{}」と言ってから読む（話が続けば、返事ごと捨てて何も言わない）。その続きになる文だけを書く。同じ出だしをくり返さず、リアクションも PASS も付けない。向き：{}。予測が本人のことばと合わなければ、ことばのほうに合わせて言い直してよい）",
            guess.reaction, guess.opener, guess.direction
        );
        return (note, Some(guess.opener.clone()));
    }
    let list: Vec<String> = guesses.iter().map(|guess| format!("{}なら{}", guess.reaction, guess.direction)).collect();
    (format!("\n\n（NEMU. のアプリから：これは予測で、使う人が言ったことではない：{}。合わなければ無視する）", list.join("／")), None)
}

/// 手がかりが 1 つの予測にだけ当たれば、その予測。打ち消し（「いいね」に対する「よくない」「いいとは思わない」）は当てない
fn matched<'a>(guesses: &'a [Guess], text: &str) -> Option<&'a Guess> {
    let text: String = text.chars().filter(|c| !matches!(c, '、' | '。' | '？' | '！' | '?' | '!' | ' ' | '　')).collect();
    if text.chars().count() > SHORT {
        return None;
    }
    let hit = |guess: &&Guess| {
        guess.cues.iter().filter(|cue| cue.chars().count() >= 2).any(|cue| {
            // 手がかりのあとに打ち消しや「けど」があれば、当てない（迷うときは、出だしを決め打ちしない）
            text.match_indices(cue.as_str()).any(|(at, _)| {
                let after = &text[at + cue.len()..];
                !["ない", "なく", "なか", "ません", "わな", "じゃ", "けど", "でも"].iter().any(|no| after.contains(no))
            })
        })
    };
    let mut found = guesses.iter().filter(hit);
    found.next().filter(|_| found.next().is_none())
}

/// AI の答え（JSON の配列。前後に文があってもよい）から、使える予測を取り出す
fn parse(answer: &str) -> Vec<Guess> {
    let (Some(from), Some(to)) = (answer.find('['), answer.rfind(']')) else { return Vec::new() };
    let guesses: Vec<Guess> = answer.get(from..=to).and_then(|json| serde_json::from_str(json).ok()).unwrap_or_default();
    guesses
        .into_iter()
        .filter_map(|mut guess| {
            guess.opener = guess.opener.split_whitespace().collect::<Vec<_>>().join("");
            // 声は、文の終わりまで届いて読み上げる
            if !guess.opener.ends_with(['。', '！', '？']) {
                guess.opener.push('。');
            }
            let length = guess.opener.chars().count();
            (length > 1 && length <= OPENER && !guess.opener.starts_with(['［', '['])).then_some(guess)
        })
        .take(3)
        .collect()
}

fn prompt(talks: &VecDeque<(String, String)>) -> String {
    let talks: String = talks.iter().map(|(user, reply)| format!("使う人：{user}\nネム：{reply}\n")).collect();
    format!(
        "ネムは使う人のデスクトップに住むキャラクター。下は声の会話の直近のやりとり。最後のネムのことばに、使う人が次に返しそうな反応を 3 つ予測する。\
         賛成・反対だけでなく、何に引っかかるか、迷い、話題を変える、意見と共感のどちらがほしいかまで考える。\n\
         答えは JSON の配列だけ。各要素は {{\"reaction\": 反応の短い説明, \"cues\": その反応なら使う人が言いそうな短いことば（2 字以上を 3〜8 個。ほかの反応と重ならないもの）, \
         \"direction\": ネムの返事の向き（40 字まで）, \"opener\": ネムの返事の出だしの一言（15 字まで。事実を言わず、受け止めるだけ。「。」で終える）}}。\n\n{talks}"
    )
}

/// 声の返事が終わった。次の反応を、裏で予測する。できた出だしは `ready` に渡す
pub fn after_reply(exe: PathBuf, since: u64, user: &str, reply: &str, ready: impl FnOnce(Vec<String>) + Send + 'static) {
    clear();
    if !on() || since != forgotten() || user.trim().is_empty() || reply.trim().is_empty() {
        return;
    }
    let prompt = {
        let mut said = lock(&SAID);
        said.push_back((user.trim().into(), reply.trim().into()));
        let extra = said.len().saturating_sub(TALKS);
        said.drain(..extra);
        prompt(&said)
    };
    let age = AGE.load(Ordering::SeqCst);
    std::thread::spawn(move || {
        let Some(answer) = crate::memory::ask_once_model(&exe, "haiku", &prompt) else { return };
        let guesses = parse(&answer);
        if guesses.is_empty() || AGE.load(Ordering::SeqCst) != age {
            return;
        }
        let openers = guesses.iter().map(|guess| guess.opener.clone()).collect();
        *lock(&READY) = Some((Instant::now(), guesses));
        ready(openers);
    });
}

/// 言いはじめた出だしと、そのうち頭脳がくり返して、まだためている字数
#[derive(Default)]
pub struct Echo {
    opener: String,
    held: usize,
}

impl Echo {
    pub fn of(opener: &str) -> Self {
        Self { opener: opener.into(), held: 0 }
    }

    /// 届いた文から、出だしのくり返しを落とす。途中まで同じで違った字は、戻して出す
    pub fn unrepeated(&mut self, delta: &str) -> String {
        let mut rest = delta;
        while let (Some(want), Some(got)) = (self.opener.chars().nth(self.held), rest.chars().next()) {
            // 頭の改行などは、読み飛ばして比べる
            if self.held == 0 && got.is_whitespace() {
                rest = &rest[got.len_utf8()..];
            } else if want == got {
                self.held += 1;
                rest = &rest[got.len_utf8()..];
            } else {
                let back: String = self.opener.chars().take(self.held).collect();
                *self = Self::default();
                return back + rest;
            }
        }
        if self.held == self.opener.chars().count() {
            // 全部くり返した
            *self = Self::default();
        }
        rest.into()
    }
}

/// 言いはじめた出だしと、頭脳が書いた続きを、1 つの返事にする
pub fn joined(opener: &str, reply: &str) -> String {
    let reply = reply.trim();
    let rest = reply.strip_prefix(opener).unwrap_or(reply).trim_start();
    let rest = if crate::chat::is_pass(rest) { "" } else { rest };
    format!("{opener}{rest}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guesses() -> Vec<Guess> {
        parse(r#"考えました。[
            {"reaction":"賛成","cues":["いいね","そうだね","好き","嬉し","いいと"],"direction":"一緒に喜ぶ","opener":"だよね"},
            {"reaction":"反対","cues":["いやだ","ちがう"],"direction":"理由を聞く","opener":"そっか。"},
            {"reaction":"長すぎる","cues":["べつ"],"direction":"x","opener":"これは二十字を超えるとても長い出だしの一言です。"}
        ]"#)
    }

    #[test]
    fn only_usable_guesses_are_kept() {
        assert_eq!(guesses().iter().map(|g| g.opener.as_str()).collect::<Vec<_>>(), ["だよね。", "そっか。"]);
        assert_eq!(parse("分からない"), []);
        assert_eq!(parse("] ["), []);
    }

    #[test]
    fn one_clear_cue_decides_the_opener() {
        let opener = |text: &str| noted(&guesses(), text).1;
        assert_eq!(opener("うん、いいね！").as_deref(), Some("だよね。"));
        assert_eq!(opener("ちがうと思う").as_deref(), Some("そっか。"));
        for text in ["好きではない", "いいと思わない", "嬉しくはない", "いいねとは思わない", "そうだねでも", "いいね、ちがうかも", "今日は寒いね", &"いいね".repeat(20)] {
            assert_eq!(opener(text), None, "{text}");
        }
    }

    #[test]
    fn a_repeated_opener_is_dropped() {
        let stream = |parts: &[&str]| {
            let mut echo = Echo::of("だよね。");
            parts.iter().map(|part| echo.unrepeated(part)).collect::<String>()
        };
        assert_eq!(stream(&["だ", "から楽しみ。"]), "だから楽しみ。", "途中まで同じ字は消さない");
        assert_eq!(stream(&["\nだよ", "ね。", "楽しみ。"]), "楽しみ。");
        assert_eq!(stream(&["楽しみ。", "だよね。"]), "楽しみ。だよね。");
        assert_eq!(joined("だよね。", "だよね。楽しみ。"), "だよね。楽しみ。");
        assert_eq!(joined("だよね。", "楽しみ。"), "だよね。楽しみ。");
        assert_eq!(joined("だよね。", "PASS"), "だよね。");
    }
}
