//! PC から出ている音が、曲・話し声・そのほかのどれかを見分ける（NEMU-Lab #313。決定 096）。音の種類を見分けるモデル（CED-tiny。hear/kind.rs と同じもの）を使う。
//! 波形は、聞き分けるまでの 4 秒ぶんをメモリーに持ち、見分けたら捨てる。ファイルにも外にも出さない。
//! 音は新しく開かない。曲を聞いている（music）あいだに読んでいるものを、分けてもらう

use super::{Cues, Notice, Shelf, Source, Sure, What};

/// 1 回に見る長さと、次に見るまで。札が決まって変わらないあいだは、間をあける（秒）
pub const SPAN: f64 = 4.0;
const OFTEN: f64 = 2.0;
const SELDOM: f64 = 4.0;
/// これより小さいところ（0.1 秒ごとの大きさ）は、無音とみる。半分より多く鳴っているところだけを見る
const SILENT: f32 = 3e-4;
/// 音がこれだけ途切れたら、終わったとみる（秒）。間をあけて見ているとき（`SELDOM`）に 1 回とんでも、次（`OFTEN`）で続きにできる長さ
const GONE: f64 = 7.0;
/// ネム自身の声が鳴っているあいだは、まわりの音がこれだけ続いているとみる（秒）
const COVERED: f64 = 30.0;

/// 話し声・曲とみる点数と、「はっきり」とみる点数（公開の録音の半分で選び、残りの半分で確かめた。決定 096）
const TALK: f32 = 0.35;
const MUSIC: f32 = 0.3;
const CLEAR_MUSIC: f32 = 0.5;
const CLEAR_TALK: f32 = 0.65;
/// 人ごみのざわめきとみる点数。ことばの聞こえない声の集まりは、話し声に数えない
const CROWD: f32 = 0.1;
/// ざわめきがこれより混ざっていたら、話し声を「はっきり」にしない
const NO_CROWD: f32 = 0.05;
/// ほかの種類の音も一緒に鳴っているとみる点数
const WITH: f32 = 0.2;
/// 前の大きさより、これだけ大きくなったら「急に大きくなった」（dB）
const SUDDEN: f32 = 12.0;

/// 話し声・曲・ざわめきの、それらしさ（0〜1）
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Score {
    pub talk: f32,
    pub music: f32,
    pub crowd: f32,
}

/// 2 回分をならして、札と確かさを決める
fn judge(before: Score, now: Score) -> (What, Sure, Option<What>) {
    let (talk, music, crowd) = ((before.talk + now.talk) / 2.0, (before.music + now.music) / 2.0, (before.crowd + now.crowd) / 2.0);
    let sure = |clear| if clear { Sure::Clear } else { Sure::Maybe };
    if talk >= TALK && talk >= music && crowd >= CROWD {
        (What::Other, Sure::Maybe, None)
    } else if talk >= TALK && talk >= music {
        (What::Talk, sure(talk - music / 2.0 >= CLEAR_TALK && crowd < NO_CROWD), (music >= WITH).then_some(What::Music))
    } else if music >= MUSIC {
        (What::Music, sure(music - talk / 2.0 >= CLEAR_MUSIC), (talk >= WITH).then_some(What::Talk))
    } else {
        (What::Other, Sure::Maybe, None)
    }
}

/// 聞いたときの、まわりのようす
#[derive(Debug, Clone, Default)]
pub struct Scene {
    /// ネム自身の声・相づちが、この 4 秒のどこかで鳴った
    pub own: bool,
    /// ほかのアプリがマイクを使っている（通話中かもしれない）
    pub call: bool,
    /// いま聞いている曲。曲の札にだけ付ける
    pub title: Option<String>,
    pub bpm: Option<f32>,
    pub lively: Option<f32>,
    /// `title` を受け取ったときまでに、題名を忘れた回数（`Shelf::forgets`）。増えていたら、題名を使わない
    pub forgets: u32,
}

/// 見分けの続き。`Shelf` に入れるところまでを決める
#[derive(Default)]
pub struct Judge {
    /// 前に聞いた時刻・点数・急に大きくなったか
    before: Option<(f64, Score, bool)>,
    loud: Option<f32>,
    /// ネム自身の声が鳴っていた、最後の時刻
    own: Option<f64>,
    /// 通話していた、最後の時刻
    call: Option<f64>,
    /// 札が決まって、変わっていないか
    steady: bool,
}

impl Judge {
    /// 途切れても続きとみる長さ。ネムの声の前後で同じ音なら、続いていたとみる
    fn gap(&self, at: f64) -> f64 {
        if self.own.is_some_and(|own| at - own <= SPAN + 2.0 * SELDOM) { COVERED } else { GONE }
    }

    /// 次に見るまで、間をあけてよいか
    pub fn steady(&self) -> bool {
        self.steady
    }

    /// `at` 秒までの 4 秒に、通話の相手の声が入りうるか。`now` は、いま通話しているか。通話の終わりは、見る間隔の分だけ遅れて分かる
    pub fn calling(&mut self, at: f64, now: bool) -> bool {
        if now {
            self.call = Some(at);
        }
        self.call.is_some_and(|call| at - call <= SPAN + SELDOM)
    }

    /// `at` 秒に、見分ける音がなかった。前の音が終わっていれば、少し前のものにする
    pub fn quiet(&self, shelf: &mut Shelf, at: f64) -> bool {
        shelf.quiet(Source::Pc, at - self.gap(at))
    }

    /// `at` 秒までの 4 秒の音。`score` は、モデルを使えなければ None。変わったら true
    pub fn hear(&mut self, shelf: &mut Shelf, at: f64, loud: f32, scene: Scene, score: Option<Score>) -> bool {
        self.steady = false;
        if scene.own {
            // ネム自身の声には札を付けない。鳴り終わってから、聞き直す
            self.before = None;
            self.own = Some(at);
            return self.quiet(shelf, at);
        }
        let sudden = self.loud.is_some_and(|before| loud - before >= SUDDEN);
        self.loud = Some(loud);
        let cues = Cues { loud: Some(loud), sudden, call: scene.call, ..Cues::default() };
        let began = at - SPAN;
        let gap = self.gap(at);
        let notice = |what, sure, cues| Notice { what, sure, from: Source::Pc, began, ended: at, going: true, cues };
        // 通話中は、相手の声が混ざりうるので、分けない
        let Some(score) = score.filter(|_| !scene.call) else {
            self.before = None;
            self.steady = !shelf.see(notice(What::Unknown, Sure::Unknown, cues), gap);
            return !self.steady;
        };
        let before = self.before.replace((at, score, sudden)).filter(|(then, ..)| at - then <= GONE);
        // 1 回だけでは決めない
        let Some((_, before, jumped)) = before else { return false };
        let (what, sure, with) = judge(before, score);
        let cues = if what == What::Music { Cues { title: scene.title.filter(|_| scene.forgets == shelf.forgets()), bpm: scene.bpm, lively: scene.lively, ..cues } } else { cues };
        self.steady = !shelf.see(notice(what, sure, Cues { with, sudden: sudden || jumped, ..cues }), gap);
        !self.steady
    }
}

/// 読んだ波形を、見分けるまでためておくところ
pub struct Ring {
    rate: f64,
    samples: Vec<f32>,
    wait: f64,
}

impl Ring {
    pub fn new(rate: f64) -> Self {
        Self { rate, samples: Vec::new(), wait: SPAN }
    }

    /// 1 サンプル（左右を混ぜたもの）を足す
    pub fn push(&mut self, sample: f64) {
        self.samples.push(if sample.is_finite() { sample as f32 } else { 0.0 });
        self.wait -= 1.0 / self.rate;
    }

    /// 波形が `seconds` 秒届かなかった（鳴っていないあいだは届かない）。そのあいだを無音にする
    pub fn rest(&mut self, seconds: f64) {
        (0..(seconds.min(SPAN) * self.rate) as usize).for_each(|_| self.push(0.0));
    }

    /// 見分けるときが来ていれば、直近の 4 秒と、その大きさ（dB）。ほとんど鳴っていなければ None。`steady` は、札が変わっていないか
    pub fn take(&mut self, steady: bool) -> Option<(Vec<f32>, f32)> {
        let span = (SPAN * self.rate) as usize;
        if self.wait > 0.0 || self.samples.len() < span {
            return None;
        }
        self.wait = if steady { SELDOM } else { OFTEN };
        self.samples.drain(..self.samples.len() - span);
        let size = |part: &[f32]| (part.iter().map(|x| x * x).sum::<f32>() / part.len().max(1) as f32).sqrt();
        let parts = self.samples.chunks((self.rate / 10.0) as usize);
        let (all, heard) = parts.fold((0, 0), |(all, heard), part| (all + 1, heard + usize::from(size(part) > SILENT)));
        if heard * 2 <= all {
            self.soon();
            return None;
        }
        Some((self.samples.clone(), 20.0 * size(&self.samples).max(1e-6).log10()))
    }

    /// 間をあけずに、もう一度見る（鳴っていなかった・見分けられなかったとき）
    pub fn soon(&mut self) {
        self.wait = OFTEN;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SONG: Score = Score { talk: 0.05, music: 0.9, crowd: 0.0 };
    const VOICE: Score = Score { talk: 0.9, music: 0.02, crowd: 0.01 };

    /// 2 秒ごとに `times` 回聞く。終わりの時刻を返す
    fn listen(judge: &mut Judge, shelf: &mut Shelf, from: f64, times: usize, scene: &Scene, score: Option<Score>) -> f64 {
        (1..=times).fold(from, |_, i| {
            let at = from + i as f64 * OFTEN;
            judge.hear(shelf, at, -20.0, scene.clone(), score);
            at
        })
    }

    fn labels(shelf: &Shelf, at: f64) -> Vec<(What, Sure)> {
        shelf.now().iter().chain(shelf.past(at)).map(|n| (n.what, n.sure)).collect()
    }

    #[test]
    fn a_song_and_talk_are_told_apart() {
        let (mut judge, mut shelf) = (Judge::default(), Shelf::default());
        let scene = Scene { title: Some("夜の歌".into()), bpm: Some(120.0), ..Scene::default() };
        assert!(!judge.hear(&mut shelf, 4.0, -20.0, scene.clone(), Some(SONG)), "1 回だけでは決めない");
        assert!(judge.hear(&mut shelf, 6.0, -20.0, scene.clone(), Some(SONG)));
        assert_eq!(shelf.now()[0].cues.title.as_deref(), Some("夜の歌"));
        let at = listen(&mut judge, &mut shelf, 6.0, 3, &scene, Some(VOICE));
        assert_eq!(labels(&shelf, at), [(What::Talk, Sure::Clear), (What::Music, Sure::Clear)]);
        assert_eq!((&shelf.now()[0].cues.title, shelf.now()[0].cues.bpm), (&None, None), "話し声に、曲の題名を付けない");
        assert!(judge.quiet(&mut shelf, at + GONE + 1.0) && shelf.now().is_empty());
        for (score, what) in [
            (Score { music: 0.4, talk: 0.0, crowd: 0.0 }, What::Music),
            (Score { music: 0.1, talk: 0.1, crowd: 0.0 }, What::Other),
            (Score { talk: 0.5, ..VOICE }, What::Talk),
            (Score { crowd: 0.07, ..VOICE }, What::Talk),
            // 人ごみのざわめきは、話し声の点数が高くても、話し声にしない
            (Score { crowd: 0.3, ..VOICE }, What::Other),
        ] {
            assert_eq!(super::judge(score, score).0, what, "{score:?}");
            assert_eq!(super::judge(score, score).1, Sure::Maybe, "{score:?}");
        }
    }

    #[test]
    fn her_own_voice_is_not_a_sound_around() {
        let (mut judge, mut shelf) = (Judge::default(), Shelf::default());
        let own = Scene { own: true, ..Scene::default() };
        let at = listen(&mut judge, &mut shelf, 0.0, 10, &own, Some(VOICE));
        assert!(labels(&shelf, at).is_empty());
        // 曲の途中でネムが話しても、曲は 1 件のまま
        let at = listen(&mut judge, &mut shelf, at, 5, &Scene::default(), Some(SONG));
        let at = listen(&mut judge, &mut shelf, at, 5, &own, Some(VOICE));
        let at = listen(&mut judge, &mut shelf, at, 5, &Scene::default(), Some(SONG));
        assert_eq!(labels(&shelf, at), [(What::Music, Sure::Clear)]);
    }

    #[test]
    fn calls_and_a_missing_model_stay_unknown() {
        for (scene, score) in [(Scene { call: true, title: Some("会議".into()), ..Scene::default() }, Some(VOICE)), (Scene::default(), None)] {
            let (mut judge, mut shelf) = (Judge::default(), Shelf::default());
            let at = listen(&mut judge, &mut shelf, 0.0, 5, &scene, score);
            assert_eq!(labels(&shelf, at), [(What::Unknown, Sure::Unknown)]);
            assert_eq!((shelf.now()[0].cues.call, &shelf.now()[0].cues.title), (scene.call, &None));
        }
    }

    #[test]
    fn the_other_side_of_a_call_is_not_talk_after_it_ends() {
        let mut judge = Judge::default();
        assert!(!judge.calling(0.0, false) && judge.calling(4.0, true));
        assert!(judge.calling(8.0, false) && judge.calling(12.0, false), "4 秒の音に、相手の声が残っている");
        assert!(!judge.calling(14.0, false));
    }

    #[test]
    fn a_forgotten_title_does_not_come_back() {
        let (mut judge, mut shelf) = (Judge::default(), Shelf::default());
        let scene = Scene { title: Some("夜の歌".into()), ..Scene::default() };
        let at = listen(&mut judge, &mut shelf, 0.0, 3, &scene, Some(SONG));
        shelf.forget_titles();
        // 忘れるよう言われる前に受け取った題名が、あとから届く
        listen(&mut judge, &mut shelf, at, 3, &scene, Some(SONG));
        assert_eq!(shelf.now()[0].cues.title, None);
    }

    #[test]
    fn a_short_pause_does_not_split_a_sound() {
        let (mut ring, mut judge, mut shelf) = (Ring::new(1000.0), Judge::default(), Shelf::default());
        for pause in [20.3, 21.0, 22.0, 23.5] {
            for i in 0..60_000 {
                let at = f64::from(i) / 1000.0;
                ring.push(if (pause..pause + 2.0).contains(&at) { 0.0 } else { 0.1 });
                if i % 10 == 0 {
                    if let Some((_, loud)) = ring.take(judge.steady()) {
                        judge.hear(&mut shelf, at, loud, Scene::default(), Some(SONG));
                    }
                }
                if i % 1000 == 0 {
                    judge.quiet(&mut shelf, at);
                }
            }
            assert_eq!(labels(&shelf, 60.0), [(What::Music, Sure::Clear)], "{pause}");
            (ring, judge, shelf) = (Ring::new(1000.0), Judge::default(), Shelf::default());
        }
    }

    #[test]
    fn a_jump_in_loudness_is_marked() {
        let (mut judge, mut shelf) = (Judge::default(), Shelf::default());
        for (at, loud, sudden) in [(4.0, -40.0, false), (6.0, -38.0, false), (8.0, -20.0, true)] {
            judge.hear(&mut shelf, at, loud, Scene::default(), Some(SONG));
            assert_eq!(shelf.now().first().is_some_and(|n| n.cues.sudden), sudden, "{at}");
        }
        // 札がまだ決まっていない 1 回めに大きくなった
        let (mut judge, mut shelf) = (Judge { loud: Some(-50.0), ..Judge::default() }, Shelf::default());
        listen(&mut judge, &mut shelf, 0.0, 2, &Scene::default(), Some(SONG));
        assert!(shelf.now()[0].cues.sudden);
    }

    #[test]
    fn mostly_silent_sound_is_not_judged() {
        let mut ring = Ring::new(1000.0);
        let push = |ring: &mut Ring, seconds: f64, loud: f64| (0..(seconds * 1000.0) as usize).for_each(|i| ring.push(if i % 2 == 0 { loud } else { -loud }));
        push(&mut ring, 3.9, 0.1);
        assert!(ring.take(false).is_none(), "まだ 4 秒たまっていない");
        push(&mut ring, 0.2, 0.1);
        let (sound, loud) = ring.take(false).unwrap();
        assert_eq!((sound.len(), loud.round()), (4000, -20.0));
        assert!(ring.take(false).is_none(), "次は 2 秒あと");
        // 短い通知音のあと、波形が届かなくなり、また短く鳴った。前の音とつなげない
        ring.rest(60.0);
        push(&mut ring, 1.0, 0.1);
        assert!(ring.take(false).is_none());
    }
}
