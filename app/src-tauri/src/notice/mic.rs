//! マイクから聞こえた声に、本人か・ほかの声かの札を付ける（NEMU-Lab #313。決定 096）。
//! だれの声かの点数は、返事をするかを決めるために出したもの（決定 083）を使う。新しく計算しない。返事をするかは変えない

use super::{Cues, Notice, Shelf, Source, Sure, What};
use crate::hear::gate::Voice;

/// 登録した声とみる境（`Limits::voice`）から、これだけ高ければ「はっきり本人」
const SURE_ME: f32 = 0.09;
/// これだけ低ければ「はっきり、ほかの声」
const SURE_OTHER: f32 = 0.21;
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
    /// 登録した声とみる境
    pub limit: f32,
    pub began: f64,
    pub ended: f64,
    /// PC の音が混ざった・ネムの読み上げに重なった
    pub mixed: bool,
    /// 笑った・歌った
    pub laughed: bool,
    pub sang: bool,
}

fn judge(said: &Said) -> (What, Sure) {
    let seconds = (said.ended - said.began) as f32;
    // 混ざった声は、点数がどちらへも動く
    let apart = |long: f32| said.score.filter(|_| !said.mixed && seconds >= long);
    match said.voice {
        Voice::Mine if apart(LONG_ME).is_some_and(|score| score >= said.limit + SURE_ME) => (What::Me, Sure::Clear),
        Voice::Mine => (What::Me, Sure::Maybe),
        // PC から出た声の消し残りかもしれない
        Voice::Other if said.mixed => (What::Unknown, Sure::Unknown),
        Voice::Other if apart(LONG_OTHER).is_some_and(|score| score < said.limit - SURE_OTHER) => (What::Someone, Sure::Clear),
        Voice::Other => (What::Someone, Sure::Maybe),
        Voice::Any | Voice::Unsure => (What::Unknown, Sure::Unknown),
    }
}

/// 声を棚に入れる。変わったら true
pub fn hear(shelf: &mut Shelf, said: &Said) -> bool {
    let (what, sure) = judge(said);
    // 笑った・歌ったは、本人とはっきり分かったときだけ
    let me = what == What::Me && sure == Sure::Clear;
    let with = shelf.together(Source::Pc, said.began, said.ended, what == What::Me);
    let cues = Cues { laughed: me && said.laughed, sang: me && said.sang, with, ..Cues::default() };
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
        Said { voice, score: Some(score), limit: 0.36, began: 10.0, ended: 10.0 + seconds, mixed: false, laughed: false, sang: false }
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
            (Voice::Unsure, 0.25, 4.0, (What::Unknown, Sure::Unknown)),
        ] {
            assert_eq!(judge(&said(voice, score, seconds)), label, "{voice:?} {score} {seconds}");
        }
        // 登録していない・モデルがない
        assert_eq!(judge(&Said { score: None, ..said(Voice::Any, 0.0, 4.0) }), (What::Unknown, Sure::Unknown));
    }

    #[test]
    fn a_mixed_voice_is_never_clear() {
        let mixed = |voice, score| judge(&Said { mixed: true, ..said(voice, score, 5.0) });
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
        shelf.see(song(0.0, 9.0), 7.0);
        hear(&mut shelf, &said(Voice::Other, 0.0, 4.0));
        assert!(!shelf.now().iter().any(|n| n.cues.over_me), "本人の声ではない");
        // 曲は 4 秒ごとにしか見ないので、まだ 9 秒までしか分かっていない。続いている音とは重なったとみる
        hear(&mut shelf, &said(Voice::Mine, 0.6, 2.0));
        let pc = shelf.now().iter().find(|n| n.from == Source::Pc).unwrap();
        let mic = shelf.now().iter().find(|n| n.from == Source::Mic).unwrap();
        assert_eq!((pc.cues.over_me, mic.cues.with, mic.what), (true, Some(What::Music), What::Me));
        assert!(!quiet(&mut shelf, 17.0) && quiet(&mut shelf, 19.0));
    }
}
