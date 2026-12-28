//! マイクから聞こえた声に、本人か・ほかの声かの札を付ける（NEMU-Lab #313。決定 097）。
//! だれの声かの点数は、返事をするかを決めるために出したもの（決定 083）を使う。新しく計算しない。返事をするかは変えない

use super::{Cues, Notice, Shelf, Source, Sure, What};
use crate::hear::gate::Voice;

/// 「はっきり本人」とみる点数と、「はっきり、ほかの声」とみる点数。測った割合で決めたので、使う人が登録した声とみる境
/// （`Limits::voice`）を動かしても、変えない
const SURE_ME: f32 = 0.45;
const SURE_OTHER: f32 = 0.15;
/// 「はっきり」とみる声の長さ（秒）
const LONG_ME: f32 = 1.5;
const LONG_OTHER: f32 = 3.0;
/// 次の声までの間がこれより短ければ、続いているとみる（秒）
const GONE: f64 = 6.0;

/// 言い終えた声 1 つ
pub struct Said {
    pub voice: Voice,
    /// 登録した声に似ている点数
    pub score: Option<f32>,
    /// 声が長いとき、`score` を出したところ（終わりの 6 秒）より前の点数
    pub before: Vec<Option<f32>>,
    pub began: f64,
    pub ended: f64,
    /// 間を除いた、声の長さ（秒）
    pub seconds: f32,
    /// PC の音が小さくても混ざったか、混ざっていないと確かめられない・ネムの読み上げに重なった
    pub doubtful: bool,
    /// 笑った・歌った
    pub laughed: bool,
    pub sang: bool,
}

fn judge(said: &Said) -> (What, Sure) {
    // 混ざった声は点数がどちらへも動き、長い声は前のほうが別の人かもしれない
    let clear = |long: f32, enough: fn(f32) -> bool| !said.doubtful && said.seconds >= long && said.before.iter().chain([&said.score]).all(|score| score.is_some_and(enough));
    match said.voice {
        Voice::Mine if clear(LONG_ME, |score| score >= SURE_ME) => (What::Me, Sure::Clear),
        Voice::Mine => (What::Me, Sure::Maybe),
        // PC から出た声の消し残りかもしれない
        Voice::Other if said.doubtful => (What::Unknown, Sure::Unknown),
        Voice::Other if clear(LONG_OTHER, |score| score < SURE_OTHER) => (What::Someone, Sure::Clear),
        Voice::Other => (What::Someone, Sure::Maybe),
        Voice::Any | Voice::Unsure => (What::Unknown, Sure::Unknown),
    }
}

/// `before` を見なければ、「はっきり」になるか
pub fn is_clear(said: &Said) -> bool {
    judge(said).1 == Sure::Clear
}

/// 声を棚に入れる。変わったら true
pub fn hear(shelf: &mut Shelf, said: &Said) -> bool {
    let (what, sure) = judge(said);
    // 笑った・歌ったは、本人とはっきり分かったときだけ
    let me = what == What::Me && sure == Sure::Clear;
    let cues = Cues { laughed: me && said.laughed, sang: me && said.sang, ..Cues::default() };
    shelf.see(Notice { what, sure, from: Source::Mic, began: said.began, ended: said.ended, going: true, cues }, GONE)
}

/// 声が続いていなければ、少し前のものにする
pub fn quiet(shelf: &mut Shelf, at: f64) -> bool {
    shelf.quiet(Source::Mic, at - GONE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(voice: Voice, score: f32, seconds: f64) -> Said {
        Said { voice, score: Some(score), began: 10.0, ended: 10.0 + seconds, seconds: seconds as f32, before: Vec::new(), doubtful: false, laughed: false, sang: false }
    }

    #[test]
    fn a_voice_is_me_someone_or_unknown() {
        for (voice, score, seconds, label) in [
            (Voice::Mine, 0.6, 2.0, (What::Me, Sure::Clear)),
            (Voice::Mine, 0.6, 0.8, (What::Me, Sure::Maybe)),
            (Voice::Mine, 0.4, 5.0, (What::Me, Sure::Maybe)),
            (Voice::Other, 0.05, 4.0, (What::Someone, Sure::Clear)),
            (Voice::Other, 0.05, 2.0, (What::Someone, Sure::Maybe)),
            (Voice::Other, 0.18, 4.0, (What::Someone, Sure::Maybe)),
            // 境を低く・高くしている人
            (Voice::Mine, 0.19, 4.0, (What::Me, Sure::Maybe)),
            (Voice::Other, 0.38, 4.0, (What::Someone, Sure::Maybe)),
            (Voice::Unsure, 0.25, 4.0, (What::Unknown, Sure::Unknown)),
        ] {
            assert_eq!(judge(&said(voice, score, seconds)), label, "{voice:?} {score} {seconds}");
        }
        // 登録していない・モデルがない
        assert_eq!(judge(&Said { score: None, ..said(Voice::Any, 0.0, 4.0) }), (What::Unknown, Sure::Unknown));
    }

    #[test]
    fn a_mixed_voice_is_never_clear() {
        let mixed = |voice, score| judge(&Said { doubtful: true, ..said(voice, score, 5.0) });
        let long = |before| judge(&Said { before, ..said(Voice::Mine, 0.7, 14.0) }).1;
        assert_eq!((long(vec![Some(0.5), Some(0.6)]), long(vec![Some(0.5), Some(0.1)]), long(vec![None])), (Sure::Clear, Sure::Maybe, Sure::Maybe), "前のほうが別の人の声");
        assert_eq!((mixed(Voice::Mine, 0.7), mixed(Voice::Other, 0.0)), ((What::Me, Sure::Maybe), (What::Unknown, Sure::Unknown)));
    }

    #[test]
    fn a_laugh_is_marked_only_when_it_is_clearly_me() {
        for (voice, score, seconds, marked) in [(Voice::Mine, 0.6, 2.0, true), (Voice::Mine, 0.4, 2.0, false), (Voice::Other, 0.0, 5.0, false)] {
            let mut shelf = Shelf::default();
            hear(&mut shelf, &Said { laughed: true, ..said(voice, score, seconds) });
            assert_eq!(shelf.now()[0].cues.laughed, marked, "{voice:?}");
        }
    }

    #[test]
    fn my_voice_marks_the_sound_it_overlaps() {
        let mut shelf = Shelf::default();
        let song = |began, ended| Notice { what: What::Music, sure: Sure::Clear, from: Source::Pc, began, ended, going: true, cues: Cues::default() };
        let cues = |shelf: &Shelf, from| shelf.now().iter().find(|n| n.from == from).unwrap().cues.clone();
        shelf.see(song(0.0, 9.0), 7.0);
        hear(&mut shelf, &said(Voice::Mine, 0.6, 2.0));
        assert!(!cues(&shelf, Source::Pc).over_me, "10 秒からの曲は、まだ聞いていない");
        // PC の音は、遅れて分かる
        assert!(shelf.see(song(9.0, 13.0), 7.0), "重なりを知らせる");
        assert_eq!((cues(&shelf, Source::Pc).over_me, cues(&shelf, Source::Mic).with), (true, Some(What::Music)));
        assert!(!shelf.see(song(13.0, 17.0), 7.0), "もう知らせた");
        assert!(!quiet(&mut shelf, 17.0) && quiet(&mut shelf, 19.0));
        // 本人でない声は、曲に印を付けない
        let mut shelf = Shelf::default();
        shelf.see(song(0.0, 20.0), 7.0);
        hear(&mut shelf, &said(Voice::Other, 0.0, 4.0));
        assert_eq!((cues(&shelf, Source::Pc).over_me, cues(&shelf, Source::Mic).with), (false, Some(What::Music)));
    }

    #[test]
    fn a_doubtful_voice_does_not_join_a_clear_one() {
        let mut shelf = Shelf::default();
        hear(&mut shelf, &said(Voice::Mine, 0.6, 2.0));
        let next = |doubtful| Said { began: 13.0, ended: 15.0, doubtful, ..said(Voice::Mine, 0.6, 2.0) };
        hear(&mut shelf, &next(true));
        assert_eq!((shelf.now()[0].sure, shelf.now()[0].began, shelf.past(15.0).count()), (Sure::Maybe, 13.0, 1));
        hear(&mut shelf, &Said { began: 16.0, ended: 18.0, ..next(true) });
        assert_eq!((shelf.now()[0].ended, shelf.past(18.0).count()), (18.0, 1), "同じ確かさなら 1 件");
    }

    #[test]
    fn a_long_answer_after_a_short_break_stays_one_notice() {
        let mut shelf = Shelf::default();
        hear(&mut shelf, &said(Voice::Mine, 0.6, 2.0));
        // 14 秒から 24 秒まで話すあいだに、前の声が「少し前」に移っている
        assert!(quiet(&mut shelf, 20.0));
        hear(&mut shelf, &Said { began: 14.0, ended: 24.0, ..said(Voice::Mine, 0.6, 9.0) });
        assert_eq!((shelf.now()[0].began, shelf.now()[0].ended, shelf.past(24.0).count()), (10.0, 24.0, 0));
        assert!(shelf.now()[0].going);
    }

    #[test]
    fn a_sound_between_two_words_is_not_overlapped() {
        let mut shelf = Shelf::default();
        let sound = |what, began, ended| Notice { what, sure: Sure::Clear, from: Source::Pc, began, ended, going: true, cues: Cues::default() };
        hear(&mut shelf, &said(Voice::Mine, 0.6, 2.0));
        hear(&mut shelf, &Said { began: 17.0, ended: 19.0, ..said(Voice::Mine, 0.6, 2.0) });
        assert_eq!(shelf.now().len(), 1);
        shelf.see(sound(What::Other, 12.5, 16.5), 7.0);
        assert!(shelf.now().iter().all(|n| !n.cues.over_me && n.cues.with.is_none()));
        // はじめ分からなかった音が、曲と分かった
        shelf.see(sound(What::Unknown, 16.5, 17.5), 0.0);
        shelf.see(sound(What::Music, 17.5, 22.0), 0.0);
        assert_eq!(shelf.now().iter().find(|n| n.from == Source::Mic).unwrap().cues.with, Some(What::Music));
    }
}
