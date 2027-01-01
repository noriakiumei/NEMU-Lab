//! 気づいたことの形と、いまのもの・少し前のものを置く棚。アプリにも OS にも触らないので、録音で試せる

use serde::Serialize;
use std::collections::VecDeque;

/// 何か
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    Music,
    Talk,
    /// 曲でも話し声でもない音
    Other,
    /// 登録した本人の声
    Me,
    /// 本人でない声。そばにいる人か、スマホやテレビから出た声かは、分けられない
    Someone,
    Unknown,
}

/// どれだけ確かか。測った割合で分ける（決定 097）。点数は、外に見せない
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Sure {
    Unknown,
    Maybe,
    Clear,
}

/// 出どころ
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Pc,
    Mic,
}

/// 手がかり。分かったものだけを入れる
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cues {
    /// 音の大きさ（dB。いちばん大きく出せる音が 0）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loud: Option<f32>,
    /// 急に大きくなった
    pub sudden: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bpm: Option<f32>,
    /// にぎやかさ（ここ十数秒の平均の何倍か）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lively: Option<f32>,
    /// 本人の声と重なった
    pub over_me: bool,
    /// ほかの種類の音も一緒に鳴っている（話し声の後ろの曲など）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub with: Option<What>,
    /// ほかのアプリがマイクを使っている（通話中かもしれない）ので、決めなかった
    pub call: bool,
    /// 本人が笑った・歌った。はっきり分かったときだけ。頭脳には渡さない（決定 090）
    pub laughed: bool,
    pub sang: bool,
}

impl Cues {
    /// 同じ 1 件の、続きの手がかりを足す。大きさなどは新しいものに、起きたことは残す
    fn add(&mut self, next: Self) {
        let before = std::mem::take(self);
        *self = Self {
            loud: next.loud.or(before.loud),
            title: next.title.or(before.title),
            bpm: next.bpm.or(before.bpm),
            lively: next.lively.or(before.lively),
            with: next.with,
            sudden: before.sudden || next.sudden,
            over_me: before.over_me || next.over_me,
            call: before.call || next.call,
            laughed: before.laughed || next.laughed,
            sang: before.sang || next.sang,
        };
    }
}

/// 気づいたこと 1 件。時刻は、アプリを開いてからの秒
#[derive(Debug, Clone, PartialEq)]
pub struct Notice {
    pub what: What,
    pub sure: Sure,
    pub from: Source,
    pub began: f64,
    pub ended: f64,
    pub going: bool,
    pub cues: Cues,
}

/// 少し前のものを、これだけ覚えておく（件と秒）
const KEEP: usize = 30;
const LATELY: f64 = 600.0;

/// いまのものと、少し前のもの
#[derive(Default)]
pub struct Shelf {
    now: Vec<Notice>,
    past: VecDeque<Notice>,
    /// 重なりを見るための、ひとことごとの始まり・終わり・本人の声か（1 件には、黙っていた間も入る）
    voices: VecDeque<(f64, f64, bool)>,
    /// 題名を消した回数
    forgets: u32,
}

impl Shelf {
    pub const fn new() -> Self {
        Self { now: Vec::new(), past: VecDeque::new(), voices: VecDeque::new(), forgets: 0 }
    }

    /// 気づいた。同じ出どころの同じ札が続いていれば 1 件にまとめる。`gap` は、あいだがあいても続きとみる長さ（秒）。
    /// マイクの声は、確かさが違えば別の 1 件にする（ひとこと前がはっきり本人でも、次が本人とは限らない）。
    /// 札・確かさ・重なりが変わった（新しい 1 件になった）ら true
    pub fn see(&mut self, notice: Notice, gap: f64) -> bool {
        if notice.from == Source::Mic {
            self.voices.push_front((notice.began, notice.ended, notice.what == What::Me));
            self.voices.truncate(4 * KEEP);
        }
        // 重なりの両方を見直すので、|| で省かない
        self.put_in(notice, gap) | self.cross()
    }

    fn put_in(&mut self, notice: Notice, gap: f64) -> bool {
        // 声は言い終えてから届くので、長く話すあいだに、前の声が「少し前」に移っていることがある
        if notice.from == Source::Mic && !self.now.iter().any(|now| now.from == Source::Mic) {
            let last = self.past.iter().position(|old| old.from == Source::Mic);
            if let Some(old) = last.filter(|&at| notice.began - self.past[at].ended <= gap).and_then(|at| self.past.remove(at)) {
                self.now.push(Notice { going: true, ..old });
            }
        }
        let at = self.now.iter().position(|now| now.from == notice.from);
        if let Some(now) = at.map(|at| &mut self.now[at]).filter(|now| now.what == notice.what && (now.sure == notice.sure || now.from == Source::Pc) && notice.began - now.ended <= gap) {
            let surer = notice.sure > now.sure;
            now.sure = now.sure.max(notice.sure);
            now.ended = now.ended.max(notice.ended);
            // マイクの声の「一緒に鳴っている音」は、`cross` が書いたものを残す
            let with = now.cues.with.filter(|_| now.from == Source::Mic);
            now.cues.add(notice.cues);
            now.cues.with = now.cues.with.or(with);
            return surer;
        }
        if let Some(at) = at {
            let old = self.now.remove(at);
            // 重ねて聞いた分（4 秒ずつ聞くので、前の分と重なる）は、新しいほうに数える
            let ended = old.ended.min(notice.began).max(old.began);
            self.put(Notice { ended, ..old });
        }
        self.now.push(notice);
        true
    }

    /// `from` の音が、`before` より前に終わっていれば、少し前のものにする
    pub fn quiet(&mut self, from: Source, before: f64) -> bool {
        self.past.retain(|notice| before - notice.ended <= LATELY);
        let Some(at) = self.now.iter().position(|now| now.from == from && now.ended < before) else { return false };
        let old = self.now.remove(at);
        self.put(old);
        true
    }

    /// マイクの声と PC の音の重なりを、両方に書く。PC の音は遅れて分かるので、どちらが増えたときにも見直す。変わったら true
    fn cross(&mut self) -> bool {
        let (pc, mut mic): (Vec<_>, Vec<_>) = self.now.iter_mut().chain(&mut self.past).partition(|notice| notice.from == Source::Pc);
        let mut changed = false;
        for sound in pc {
            for &(began, ended, me) in self.voices.iter().filter(|voice| voice.0 < sound.ended && sound.began < voice.1) {
                changed |= me && !sound.cues.over_me;
                sound.cues.over_me |= me;
                // はじめ分からなかった音が、あとで分かることがある
                let voice = mic.iter_mut().find(|voice| voice.began <= began && ended <= voice.ended);
                if let Some(voice) = voice.filter(|voice| matches!(voice.cues.with, None | Some(What::Unknown)) && voice.cues.with != Some(sound.what)) {
                    voice.cues.with = Some(sound.what);
                    changed = true;
                }
            }
        }
        changed
    }

    /// 題名を消す（曲を忘れるよう言われたとき）
    pub fn forget_titles(&mut self) {
        self.now.iter_mut().chain(&mut self.past).for_each(|notice| notice.cues.title = None);
        self.forgets += 1;
    }

    /// 題名を消した回数。前に受け取った題名が、忘れるよう言われる前のものかを見る
    pub fn forgets(&self) -> u32 {
        self.forgets
    }

    fn put(&mut self, old: Notice) {
        self.past.retain(|notice| old.ended - notice.ended <= LATELY);
        self.past.push_front(Notice { going: false, ..old });
        self.past.truncate(KEEP);
    }

    pub fn now(&self) -> &[Notice] {
        &self.now
    }

    /// 少し前のもの。新しい順
    pub fn past(&self, now: f64) -> impl Iterator<Item = &Notice> {
        self.past.iter().filter(move |notice| now - notice.ended <= LATELY)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(from: Source, what: What, sure: Sure, began: f64, ended: f64) -> Notice {
        Notice { what, sure, from, began, ended, going: true, cues: Cues::default() }
    }

    #[test]
    fn the_same_sound_stays_one_notice() {
        let mut shelf = Shelf::default();
        assert!(shelf.see(heard(Source::Pc, What::Music, Sure::Maybe, 0.0, 6.0), 5.0));
        assert!(!shelf.see(heard(Source::Pc, What::Music, Sure::Maybe, 4.0, 8.0), 5.0), "変わっていないので、知らせない");
        assert!(shelf.see(heard(Source::Pc, What::Music, Sure::Clear, 6.0, 10.0), 5.0), "確かになった");
        assert!(!shelf.see(heard(Source::Pc, What::Music, Sure::Maybe, 8.0, 12.0), 5.0), "同じ曲の途中で、確かさは下げない");
        assert_eq!((shelf.now().len(), shelf.now()[0].began, shelf.now()[0].ended, shelf.now()[0].sure), (1, 0.0, 12.0, Sure::Clear));
        // マイクの声は、別に数える
        assert!(shelf.see(heard(Source::Mic, What::Me, Sure::Clear, 5.0, 7.0), 5.0));
        assert_eq!((shelf.now().len(), shelf.past(12.0).count()), (2, 0));
    }

    #[test]
    fn a_change_or_silence_moves_it_to_the_past() {
        let mut shelf = Shelf::default();
        shelf.see(heard(Source::Pc, What::Music, Sure::Clear, 0.0, 20.0), 5.0);
        assert!(shelf.see(heard(Source::Pc, What::Talk, Sure::Maybe, 18.0, 24.0), 5.0));
        let old = shelf.past(24.0).next().unwrap();
        assert_eq!((old.what, old.ended, old.going), (What::Music, 18.0, false));
        assert!(!shelf.quiet(Source::Pc, 20.0) && !shelf.quiet(Source::Mic, 99.0));
        assert!(shelf.quiet(Source::Pc, 25.0));
        assert!(shelf.now().is_empty());
        assert_eq!(shelf.past(30.0).map(|n| n.what).collect::<Vec<_>>(), [What::Talk, What::Music]);
        assert_eq!(shelf.past(24.0 + LATELY + 1.0).count(), 0, "古いものは出さない");
        // 長く黙ったあとの同じ札は、別の 1 件
        shelf.see(heard(Source::Mic, What::Me, Sure::Clear, 0.0, 2.0), 5.0);
        assert!(shelf.see(heard(Source::Mic, What::Me, Sure::Clear, 60.0, 62.0), 5.0));
    }

    #[test]
    fn titles_are_forgotten_and_old_ones_are_dropped() {
        let song = |from, began, ended| Notice { cues: Cues { title: Some("曲".into()), ..Cues::default() }, ..heard(from, What::Music, Sure::Clear, began, ended) };
        let mut shelf = Shelf::default();
        shelf.see(song(Source::Pc, 0.0, 10.0), 5.0);
        shelf.quiet(Source::Pc, 20.0);
        shelf.see(song(Source::Pc, 20.0, 30.0), 5.0);
        shelf.forget_titles();
        assert!(shelf.now().iter().chain(&shelf.past).all(|n| n.cues.title.is_none()));
        assert_eq!((shelf.now().len(), shelf.past.len()), (1, 1), "音のことは残る");
        shelf.quiet(Source::Pc, 10.0 + LATELY + 1.0);
        assert_eq!(shelf.past.len(), 1, "10 分より前のものは、メモリーからも消す");
    }

    #[test]
    fn what_happened_stays_and_what_is_measured_is_renewed() {
        let mut cues = Cues { loud: Some(-20.0), sudden: true, title: Some("曲".into()), with: Some(What::Music), ..Cues::default() };
        cues.add(Cues { loud: Some(-30.0), over_me: true, ..Cues::default() });
        assert_eq!(cues, Cues { loud: Some(-30.0), sudden: true, over_me: true, title: Some("曲".into()), ..Cues::default() });
    }
}
