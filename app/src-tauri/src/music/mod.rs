//! 使う人が曲を聞いているかを見て、聞いていればテンポと拍の位置をフロントエンドに送る（#204）。
//! フロントエンド（`app/src/actor/groove.ts`）は、これに合わせて NEMU. の体を揺らす。
//!
//! 曲を聞いているかは、2 つを合わせて決める。
//! - Windows の再生コントロール（SMTC）：Spotify・ブラウザの YouTube など、音量のパネルに出るアプリが「再生中」か。曲が替わったかも分かる
//! - スピーカーに出ている音の大きさ（WASAPI の音量メーター）：本当に音が出ているか。テンポと拍は、この大きさの移り変わりから推定する（`beat.rs`）
//!
//! 再生中でも、中身が音楽とは限らない（動画の話し声・広告・効果音）。NEMU. が乗るのは、波形から音楽だと聞き分けたあいだだけ（`sense.rs`。決定 066）。
//! 踊ると決めてある曲は、曲名で分かるので、待たずに踊る。
//!
//! SMTC に出ないアプリでも、拍のはっきりした音がしばらく続いたら、曲とみなす。
//!
//! 曲を聞いているあいだは、出ている音の波形も読んで、音の鳴り始めを帯ごとに見る（`onset.rs`。決定 050）。音量だけだと、
//! 音を大きく詰めた曲でテンポを間違えやすい。波形は、鳴り始めの強さを出したら捨てる。残さず、どこにも送らない。
//!
//! 波形からは、曲の雰囲気も読む（`mood.rs`。決定 063）。使う人が貼ったコメントがあれば、そちらを先に使う。
//!
//! 踊りにサビの音の特徴が置いてある曲では、波形から同じ特徴を出して、サビのどこかを聞き分ける（`print.rs`。決定 058）。
//! これも、比べたら捨てる。持っているのは、直近 3 秒ぶんの特徴だけ。
//!
//! 1 回通して聞いた曲は、区切りと盛り上がりの高さを覚えて、次からは先を知って動く（`plan.rs`。決定 070）。残すのは、時刻と高さだけ。
//!
//! 曲名・アーティスト名は、曲が替わったかを見るのと、聞いた曲を覚えておく（`heard.rs`）のに使う。フロントエンドには送らない。
//! 使う人が設定で入れたときだけ、テンポを調べるために曲名を外へ送る（`search.rs`。決定 053）。
//! Windows 以外では何もしない。

mod about;
mod beat;
mod heard;
mod mood;
mod onset;
#[cfg_attr(not(windows), allow(dead_code))]
mod plan;
#[cfg_attr(not(windows), allow(dead_code))]
mod sense;
#[cfg_attr(not(windows), allow(dead_code))]
mod section;
pub(crate) mod print;
pub(crate) mod search;
#[cfg(windows)]
pub(crate) mod windows;

use std::sync::Mutex;

use about::{About, Feel};
use beat::{Beat, BeatTracker};
use heard::{Heard, Listen};
use onset::Attack;
pub use onset::fft;

/// 音の大きさを測る間隔
#[cfg(windows)]
const SAMPLE: std::time::Duration = std::time::Duration::from_millis(10);
/// 出ている音の波形を読めなかったとき、次に試すまで（秒）
#[cfg(windows)]
const WAVE_RETRY: f64 = 5.0;
/// 波形が、これだけ届かなければ、開き直す（秒。出力先を替えると、前の出力先からは何も届かなくなる）
#[cfg(windows)]
const WAVE_LOST: f64 = 2.0;
/// フロントエンドに送る間隔（秒）
const SEND_EVERY: f64 = 0.1;
/// これより大きければ、音が出ている（音量メーターの値。0〜1）
const AUDIBLE: f64 = 0.004;
/// 最後に音が出てから、この秒数は鳴っているとみなす
const HOLD: f64 = 0.3;
/// 曲を聞いているあいだに、音がこれより長く（秒）止まってからまた鳴ったら、次の曲の鳴り始めとみなす
const GAP: f64 = 1.5;
/// 再生中のままでも、音がこれより長く（秒）しなければ、聞いていないとみなす
const SILENT_STOP: f64 = 4.0;
/// 曲のこれより先（秒）から手前へ戻ったら、はじめから聞き直しているとみなす
const MIDWAY: f64 = 10.0;
/// アプリの言う曲の長さより、これだけ（秒）長く鳴っても、曲の終わりとみなす
const OVERRUN: f64 = 5.0;
/// SMTC に出ないアプリ：拍のはっきりした音が、これより長く（秒）続いたら曲とみなす
const SOUND_ONLY_AFTER: f64 = 8.0;
const SOUND_ONLY_CONFIDENCE: f64 = 0.25;
/// 曲が始まってからこの秒数は、SMTC の曲名が変わっても次の曲とみなさない（曲名は、鳴り始めより少し遅れて届くことがある）
const TRACK_SETTLE: f64 = 3.0;
/// 聞いた曲として覚えるのに要る長さ（秒）。拍がはっきりしているあいだだけ数える（話し声の動画などを、曲として覚えないように）
const HEARD_AFTER: f64 = 45.0;
const HEARD_CONFIDENCE: f64 = 0.3;
/// ネムの声が鳴り終えてから、出ている音にまだ残っているとみる長さ
#[cfg(windows)]
const OWN_TAIL: std::time::Duration = std::time::Duration::from_millis(800);
/// ネムの声のほかの音がこれだけ（秒）しなければ、静かとみなす（話し声の息つぎで、静かとみなさない長さ）
const QUIET: f64 = 10.0;
/// 再生が始まってからこれだけ（秒）は、曲かどうかをまだ聞き分けていないかもしれない（`sense.rs`）
const UNDECIDED: f64 = 8.0;
static IS_QUIET: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// この PC から、ネムの声のほかに何も鳴っていないか。何の音かは見分けない（鼻歌を、動画の話し声・ゲームの音にも重ねないため。決定 094）
pub fn quiet() -> bool {
    IS_QUIET.load(std::sync::atomic::Ordering::Relaxed)
}

/// ネムの声のほかに、何も鳴っていない長さを数える
#[derive(Default)]
struct Calm {
    seconds: f64,
    at: f64,
}

impl Calm {
    /// 時刻 `t`（秒）に音が出ていたか（`loud`）。ネムの声が鳴っているあいだ（`own`）は、ほかの音が分からないので数えない
    fn hear(&mut self, t: f64, loud: bool, own: bool) -> bool {
        let passed = t - std::mem::replace(&mut self.at, t);
        if !own {
            self.seconds = if loud { 0.0 } else { self.seconds + passed };
        }
        self.seconds >= QUIET
    }
}

/// フロントエンドに送るもの（`app/src/backend.ts` の `Music` と同じ形）
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicPayload {
    /// 曲を聞いているか
    pub playing: bool,
    /// 曲の番号。曲が鳴り始めるたびに 1 増える（フロントエンドは、変わったら鳴り始めの動きをする）
    pub song: u32,
    /// テンポ。まだ分からなければ 0
    pub bpm: f64,
    /// 送ったときに、拍のどこか（0 で拍ちょうど）
    pub phase: f64,
    /// 拍がどれくらいはっきりしているか（0〜1）
    pub confidence: f64,
    /// いまの大きさが、ここ十数秒の平均の何倍か（サビで 1 を超える）
    pub energy: f64,
    /// 左右で違う成分の大きさ（対数。`section.rs`）。曲の区切りを見分けるのに使う。左右に分かれていない音・波形を読めないときは None
    pub wide: Option<f64>,
    /// 何回めに聞く曲か。`song` は鳴り直すたびに増えるが、これは、別の曲になったとき・はじめから聞き直したときだけ増える（サビの数を、続きから数えるのに使う）
    pub round: u32,
    /// 音の大きさ（対数）。音が出ていなければ None
    pub loud: Option<f64>,
    /// 曲の終わりまでの長さ（秒）。再生しているアプリが教えてくれなければ None
    pub left: Option<f64>,
    /// 低音の大きさと、明るさ（どちらも対数。`section.rs`）。使い方は `wide` と同じ
    pub low: Option<f64>,
    pub bright: Option<f64>,
    /// 曲の中の手拍子（2 拍に 1 回）から何拍たったか（0〜2）。はっきりしなければ None
    pub claps: Option<f64>,
    /// この曲で踊ると決めてある踊り（`dances.rs`）。曲名の代わりに、踊りの id だけを送る
    pub dance: Option<String>,
    /// その踊りを踊るところ。フルなら None
    pub part: Option<String>,
    /// サビの始まりから何秒たったか（始まる前は負）。サビの始まりを書いていない曲・何秒目か分からないアプリでは None
    pub chorus: Option<f64>,
    /// `chorus` を、流れている音を聞き分けて決めたか（`print.rs`。拍までちょうど合っている）
    pub chorus_heard: bool,
    /// いまの（まだなら次の）サビは、上半身だけで踊るか（`dances.rs` の `Song::upper`）
    pub upper: bool,
    /// いまの場面の雰囲気。使う人が貼ったコメント（`about.rs`）か、音（`mood.rs`）から読んだもの
    pub feel: Option<Feel>,
    /// 音から読んだ雰囲気がはっきり分けられないときの、もう 1 つの雰囲気
    pub near: Option<Feel>,
    /// 覚えている曲の、いまの区切りと次の区切り（`plan.rs`）。覚えていない曲・何秒目か分からないアプリでは None
    pub plan: Option<plan::Ahead>,
}

/// SMTC から読んだこと
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Media {
    /// 再生中のアプリがあるか
    pub playing: bool,
    /// 再生中の曲を見分ける文字列（アプリ・曲名・アーティスト）
    pub track: String,
    pub title: String,
    pub artist: String,
    /// 曲の何秒目か・曲の長さ（秒）。アプリが教えてくれなければ None
    pub position: Option<f64>,
    /// `position` を読んだ時刻
    pub read_at: Option<std::time::Instant>,
    pub length: Option<f64>,
}

impl Media {
    /// いま曲の何秒目か。読んでからたった分を足す
    pub fn position_now(&self) -> Option<f64> {
        Some(self.position? + self.read_at.map_or(0.0, |at| at.elapsed().as_secs_f64()))
    }

    /// 曲の終わりまでの長さ（秒）
    fn left(&self) -> Option<f64> {
        let left = self.length? - self.position_now()?;
        (self.playing && left >= -OVERRUN).then_some(left.max(0.0))
    }
}

/// いま聞いている曲の、ここまでの様子
#[derive(Default)]
struct Current {
    title: String,
    artist: String,
    /// 拍がはっきりしていた長さ（秒）
    seconds: f64,
    /// 1 秒ごとのテンポ
    tempos: Vec<f64>,
    next_tempo: f64,
    /// 「忘れて」と言われた曲。聞き終えても残さない
    forgotten: bool,
}

/// 測った値から、曲を聞いているか・曲の鳴り始めを決める（OS には触らないので、テストできる）
#[derive(Default)]
pub struct Listener {
    tracker: BeatTracker,
    media: Media,
    playing: bool,
    song: u32,
    song_at: f64,
    track: String,
    /// 何回めに聞く曲か（`MusicPayload::round`）と、その曲（`Media::track`）・最後に分かった位置（秒）
    round: u32,
    round_track: String,
    round_at: Option<f64>,
    /// 最後に音が出ていた時刻
    heard: Option<f64>,
    quiet_since: Option<f64>,
    steady_since: Option<f64>,
    next_send: f64,
    current: Current,
    /// 聞き終えた曲（`take_heard` で取り出す）
    finished: Vec<Listen>,
    /// ネムが口ずさんでいる（`aside`）。中は、そのとき再生中だったもの（`Media::track`）
    humming: Option<Option<String>>,
    /// 再生中のもの（`Media::track`）と、それになった時刻
    on: Option<String>,
    on_at: f64,
}

impl Listener {
    pub fn set_media(&mut self, media: Media) {
        self.media = media;
    }

    /// 出ている音の波形を読むか：曲を聞いているあいだと、再生中のアプリがあるあいだだけ
    pub fn wants_wave(&self) -> bool {
        self.playing || self.media.playing
    }

    /// 時刻 `t`（秒）までに波形から出した、音の鳴り始めの強さ（1/100 秒ごと。最後のものが `t`）
    pub fn attacks(&mut self, t: f64, found: &[Attack]) {
        let n = found.len();
        for (i, attack) in found.iter().enumerate() {
            self.tracker.attack(t - (n - 1 - i) as f64 / beat::RATE, *attack);
        }
    }

    /// 波形を読んでいない（読めなかった・聞いていない）。音量から推定する
    pub fn no_wave(&mut self) {
        self.tracker.coarse();
    }

    /// いま流れているもの（曲名, アーティスト名）。聞いていない・曲名が分からなければ None。曲かどうかは、まだ分からない
    pub fn current_song(&self) -> Option<(&str, &str)> {
        (self.playing && !self.current.forgotten && !self.current.title.is_empty()).then_some((self.current.title.as_str(), self.current.artist.as_str()))
    }

    /// いま聞いている曲。拍がはっきりしたまま、覚える長さだけ聞いてから（動画や話し声の題名を、曲として渡さない）
    pub fn now_playing(&self) -> Option<(&str, &str)> {
        self.current_song().filter(|_| self.current.seconds >= HEARD_AFTER)
    }

    /// いま流れている曲を、覚えない（「忘れて」・記録を消したとき）
    pub fn forget_current(&mut self) {
        self.current.forgotten = true;
    }

    /// 前に同じ曲を聞いたときのテンポを、手がかりにする
    pub fn set_hint(&mut self, bpm: Option<f64>) {
        self.tracker.set_hint(bpm);
    }

    /// 聞き終えた曲を取り出す
    pub fn take_heard(&mut self) -> Vec<Listen> {
        std::mem::take(&mut self.finished)
    }

    /// いまの曲を聞き終えた。長く聞いていて、曲名が分かっていれば、聞いた曲に足す
    fn finish(&mut self) {
        let mut done = std::mem::take(&mut self.current);
        if done.forgotten || done.seconds < HEARD_AFTER || done.title.trim().is_empty() {
            return;
        }
        done.tempos.sort_by(f64::total_cmp);
        let bpm = done.tempos.get(done.tempos.len() / 2).copied().unwrap_or(0.0);
        self.finished.push(Listen { title: done.title, artist: done.artist, seconds: done.seconds, bpm });
    }

    /// ネムが口ずさんでいるあいだ、`step` の代わりに呼ぶ。自分の鼻歌を、曲の始まり・拍・聞いた長さに数えない。
    /// そのあいだか、すぐ前（まだ曲か聞き分けていないとき）に、使う人がほかのものを再生し始めたら true（口ずさむのをやめて、そちらを聞く）
    pub fn aside(&mut self, t: f64) -> bool {
        let media = self.media.playing.then(|| self.media.track.clone());
        let Some(before) = &mut self.humming else {
            // 鳴っていると分かる前に、少し聞いているかもしれない
            self.tracker.reset();
            self.quiet_since = None;
            self.steady_since = None;
            let began = media.is_some() && (media != self.on || t - self.on_at < UNDECIDED);
            self.humming = Some(media);
            return began;
        };
        let began = media.is_some() && media != *before;
        *before = media;
        began
    }

    /// 時刻 `t`（秒）に測った音の大きさを入れる。フロントエンドに送るときは、送るものを返す
    pub fn step(&mut self, t: f64, peak: f64) -> Option<MusicPayload> {
        self.humming = None;
        let on = self.media.playing.then_some(&self.media.track);
        if on != self.on.as_ref() {
            self.on = on.cloned();
            self.on_at = t;
        }
        self.tracker.push(t, peak);
        if peak > AUDIBLE {
            self.heard = Some(t);
        }
        if t < self.next_send {
            return None;
        }
        self.next_send = t + SEND_EVERY;
        // 拍と拍のあいだの小さい音でも止まったとみなさないよう、少しのあいだ音が出ていなかっただけなら、鳴っているとみなす
        let audible = self.heard.is_some_and(|h| t - h < HOLD);
        let mut next_song = false;
        if audible {
            if self.quiet_since.is_some_and(|q| t - q + HOLD >= GAP) {
                next_song = true;
            }
            self.quiet_since = None;
        } else {
            self.quiet_since.get_or_insert(t);
        }
        let beat = self.tracker.estimate(t);
        // 曲とみなしたあとで波形を読み始めると、数秒は推定が出ない。そのあいだは、拍が続いているとみなす
        let steady = audible && beat.map_or(self.playing, |b| b.confidence > SOUND_ONLY_CONFIDENCE);
        if steady {
            self.steady_since.get_or_insert(t);
        } else {
            self.steady_since = None;
        }
        let sounding = self.quiet_since.is_none_or(|q| t - q < SILENT_STOP);
        let sound_only = self.steady_since.is_some_and(|s| t - s >= SOUND_ONLY_AFTER);
        let want = sounding && (self.media.playing || sound_only);
        let was = self.playing;
        let song = self.song;
        if want && !was {
            self.start_song(t);
        } else if !want && was {
            self.finish();
            self.playing = false;
            self.tracker.reset();
            self.quiet_since = None;
            self.steady_since = None;
        } else if want {
            let track_changed = self.media.playing && self.media.track != self.track && t - self.song_at > TRACK_SETTLE;
            if next_song || track_changed {
                // 次の曲。テンポも変わるので、聞き直す
                self.tracker.reset();
                self.tracker.push(t, peak);
                self.start_song(t);
            }
        }
        if self.media.playing {
            self.track.clone_from(&self.media.track);
            // 曲名は、鳴り始めより少し遅れて届くことがある
            if self.playing {
                self.current.title.clone_from(&self.media.title);
                self.current.artist.clone_from(&self.media.artist);
            }
        }
        if !self.playing && !was {
            return None;
        }
        self.count_round(self.song != song);
        let beat = if self.playing { self.tracker.estimate(t).or(beat) } else { None };
        let Beat { bpm, phase, confidence } = beat.unwrap_or(Beat { bpm: 0.0, phase: 0.0, confidence: 0.0 });
        if self.playing && audible && confidence > HEARD_CONFIDENCE {
            self.current.seconds += SEND_EVERY;
            if t >= self.current.next_tempo {
                self.current.next_tempo = t + 1.0;
                self.current.tempos.push(bpm);
            }
        }
        Some(MusicPayload {
            playing: self.playing,
            song: self.song,
            bpm,
            phase,
            confidence,
            energy: if self.playing { self.tracker.energy() } else { 0.0 },
            wide: None,
            round: self.round,
            loud: if self.playing { self.tracker.loudness() } else { None },
            left: self.media.left(),
            low: None,
            bright: None,
            claps: None,
            dance: None,
            part: None,
            chorus: None,
            chorus_heard: false,
            upper: false,
            feel: None,
            near: None,
            plan: None,
        })
    }

    /// 別の曲になったか、はじめから聞き直しているかを見る。次の曲が鳴ってから曲名・位置が届くまで少し遅れるので、毎回見る
    fn count_round(&mut self, started: bool) {
        if !self.playing {
            return;
        }
        if !self.media.playing {
            // 曲名が分からない音は、鳴り直したら別の曲とみなす
            if started {
                self.round += 1;
                self.round_track.clear();
                self.round_at = None;
            }
            return;
        }
        let at = self.media.position_now();
        let back = self.round_at.is_some_and(|before| before > MIDWAY) && at.is_some_and(|now| now < MIDWAY);
        if back || self.media.track != self.round_track {
            self.round += 1;
            self.round_track.clone_from(&self.media.track);
            self.round_at = at;
        } else if at.is_some() {
            self.round_at = at;
        }
    }

    fn start_song(&mut self, t: f64) {
        self.finish();
        self.playing = true;
        self.song += 1;
        self.song_at = t;
        self.track.clone_from(&self.media.track);
    }
}

/// 聞いた曲の記録と、いま聞いている曲（曲名, アーティスト名, テンポ）。記録は、はじめて使うときにファイルから読む
#[derive(Default)]
struct Shelf {
    heard: Option<Heard>,
    now: Option<(String, String, f64)>,
    /// いま流れている曲を忘れるよう、音を聞いているスレッドに伝える
    drop_now: bool,
    /// 区切りを出したが、まだ聞き終えていない（聞いた曲の記録に入っていない）曲（曲名, アーティスト名, 区切り）
    planned: Option<(String, String, plan::Plan)>,
    /// 忘れるよう言われた曲。音を聞いているスレッドが受け取って、集めている途中のものも捨てる
    forgot: Vec<Forgot>,
    /// いま流れているもの（曲名, アーティスト名）。曲かどうかは、まだ分からないものも
    current: Option<(String, String)>,
    /// ネムが気にした曲（曲名, アーティスト名）。別の曲になったら忘れる（決定 102）
    cared: Option<(String, String)>,
    /// チャットの頭脳（ネム・ネルカ）に、前に渡した文と、その会話の番号
    sent: [(u64, String); 2],
}

/// 忘れるよう言われたこと
enum Forgot {
    /// このことばのどれかを、曲名かアーティスト名にふくむ曲
    Words(Vec<String>),
    /// この曲（曲名, アーティスト名）の区切り
    Plan(String, String),
}

impl Forgot {
    #[cfg_attr(not(windows), allow(dead_code))]
    fn covers(&self, (title, artist): (&str, &str)) -> bool {
        match self {
            Self::Words(words) => named(words, title) || named(words, artist),
            Self::Plan(t, a) => plain(title) == *t && plain(artist) == *a,
        }
    }
}

static SHELF: Mutex<Option<Shelf>> = Mutex::new(None);

fn heard_path() -> std::path::PathBuf {
    crate::folder::root().join("music").join("heard.json")
}

fn with_shelf<T>(work: impl FnOnce(&mut Shelf) -> T) -> T {
    let mut slot = SHELF.lock().unwrap_or_else(|e| e.into_inner());
    let shelf = slot.get_or_insert_with(Shelf::default);
    if shelf.heard.is_none() {
        let path = heard_path();
        shelf.heard = Some(match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                // 読めない記録は、上書きする前に別の名前で残す
                eprintln!("聞いた曲の記録を読めなかった: {e}");
                let _ = std::fs::rename(&path, path.with_extension("broken.json"));
                Heard::default()
            }),
            Err(_) => Heard::default(),
        });
    }
    work(shelf)
}

fn save_heard(heard: &Heard) {
    let path = heard_path();
    let written = serde_json::to_vec_pretty(heard).map_err(|e| e.to_string()).and_then(|bytes| {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        crate::folder::write_atomic(&path, &bytes).map_err(|e| e.to_string())
    });
    if let Err(e) = written {
        eprintln!("聞いた曲を残せなかった: {e}");
    }
}

/// ネムが、いま流れている曲を気にした（耳をすます・乗る・つぶやくなど）
pub fn cared() {
    with_shelf(|shelf| shelf.cared.clone_from(&shelf.current));
}

/// ネムの曲への反応を「前のまま」にした：気にしたことを忘れる
#[tauri::command]
pub fn song_uncared() {
    with_shelf(|shelf| shelf.cared = None);
}

impl Shelf {
    /// 渡す文と、前と同じかを比べる文。`asked` はたずねられた（いまの曲と最近の曲）、`noticed` は、ネムが気にした曲を渡してよい
    fn tell(&self, asked: bool, noticed: bool) -> Option<(String, String)> {
        let now = self.now.as_ref().map(|(t, a, bpm)| (t.as_str(), a.as_str(), *bpm));
        let cared = self.now.as_ref().is_some_and(|(t, a, _)| self.cared.as_ref().is_some_and(|(ct, ca)| ct == t && ca == a));
        if !asked && !(noticed && cared) {
            return None;
        }
        let heard = self.heard.as_ref()?;
        let text = |now| if asked { heard.context(now) } else { heard.now_line(now) };
        // 同じかどうかは、テンポを除いて比べる（測るたびに 1 くらい動くので）
        let (shown, key) = (text(now), text(now.map(|(t, a, _)| (t, a, 0.0))));
        (!shown.is_empty()).then_some((shown, key))
    }
}

/// チャットの頭脳に話しかける前に渡す文（決定 102）。`request` は使う人のことば。
/// 曲のことをたずねたときは、いまの曲と最近の曲。そうでなければ、ネムが気にした、いまの 1 曲だけ（ネムがデスクトップにいるとき）。
/// 同じ会話で前に渡したのと同じ・渡すことがない・「曲の名前」がオフか「ちょっと見ないで」なら空
pub fn for_chat(app: &tauri::AppHandle, owner: crate::memory::Owner, conversation: u64, request: Option<&str>) -> String {
    let asked = request.is_some_and(heard::asks_about_song);
    let noticed = owner == crate::memory::Owner::Nemu && crate::place::out() == Some(crate::place::Who::Nemu);
    let Some((text, key)) = with_shelf(|shelf| shelf.tell(asked, noticed).filter(|(_, key)| shelf.sent[owner as usize] != (conversation, key.clone()))) else {
        return String::new();
    };
    use crate::see::{Kind, Why};
    // 「見せるもの」で渡したと残せなければ、渡さない
    if crate::see::sent(app, &[Kind::Song], if asked { Why::Asked } else { Why::Talked }).is_empty() {
        return String::new();
    }
    with_shelf(|shelf| shelf.sent[owner as usize] = (conversation, key));
    format!("（使う人が聞いている曲。NEMU. のアプリの記録で、使う人のことばではない。曲の話が出たときの手がかりにする）\n{text}\n（ここまで）\n\n")
}

/// 雰囲気の記録と、いま調べている曲から忘れる（None なら全部）
fn forget_about(words: Option<&[String]>) {
    let kept = change_about(|about| {
        looking(|l| match words {
            Some(words) => l.retain(|(title, artist)| !named(words, title) && !named(words, artist)),
            None => l.clear(),
        });
        match words {
            Some(words) => {
                about.forget(words);
            }
            None => about.songs.clear(),
        }
    });
    if let Err(e) = kept {
        eprintln!("曲の雰囲気の記録から忘れられなかった: {e}");
    }
}

/// `text` に、`words` のどれかがふくまれるか
fn named(words: &[String], text: &str) -> bool {
    words.iter().any(|w| !w.trim().is_empty() && text.to_lowercase().contains(&w.trim().to_lowercase()))
}

/// `words` をふくむ曲を、聞いた曲の記録から忘れる（チャットで「〜は忘れて」・設定画面の「忘れる」）
pub fn forget(words: &[String]) {
    with_shelf(|shelf| {
        if let Some(heard) = shelf.heard.as_mut() {
            if heard.forget(words) {
                save_heard(heard);
            }
        }
        shelf.planned.take_if(|(title, artist, _)| named(words, title) || named(words, artist));
        shelf.forgot.push(Forgot::Words(words.to_vec()));
        // いま流れている曲も、言われた言葉を含んでいれば忘れる
        if shelf.now.as_ref().is_some_and(|(title, artist, _)| named(words, title) || named(words, artist)) {
            shelf.now = None;
            shelf.drop_now = true;
        }
        shelf.current.take_if(|(title, artist)| named(words, title) || named(words, artist));
        shelf.cared.take_if(|(title, artist)| named(words, title) || named(words, artist));
        shelf.sent = Default::default();
    });
    // いまの曲を忘れさせてから消す（先に消すと、そのあいだに、また調べ始めることがある）
    forget_about(Some(words));
}

/// いま流れている曲と、聞いた曲（曲名, アーティスト名。新しい順）。設定の「ネムの踊り」で、踊る曲を選ぶのに使う
pub fn songs() -> Vec<(String, String)> {
    with_shelf(|shelf| {
        let now = shelf.now.as_ref().map(|(title, artist, _)| (heard::clip(title), heard::clip(artist)));
        let mut songs: Vec<(String, String)> = now.into_iter().collect();
        for song in shelf.heard.iter().flat_map(Heard::recent) {
            let song = (song.title.clone(), song.artist.clone());
            if !songs.contains(&song) {
                songs.push(song);
            }
        }
        songs
    })
}

/// 聞いた曲と、聞いた回数・テンポ（自分から踊りを覚える曲を選ぶ。`dances/practice.rs`）
pub fn played() -> Vec<crate::dances::practice::Played> {
    with_shelf(|shelf| {
        let songs = shelf.heard.iter().flat_map(|h| &h.songs);
        songs.map(|s| crate::dances::practice::Played { title: s.title.clone(), artist: s.artist.clone(), plays: s.plays, bpm: s.bpm }).collect()
    })
}

static ABOUT: Mutex<Option<About>> = Mutex::new(None);
/// いま調べている曲（曲名, アーティスト名）。「忘れて」と言われたら外す。外れた曲は、もう送らず、結果も残さない。
/// `ABOUT` をにぎっているあいだだけ触る
static LOOKING: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

fn looking<T>(work: impl FnOnce(&mut Vec<(String, String)>) -> T) -> T {
    work(&mut LOOKING.lock().unwrap_or_else(|e| e.into_inner()))
}

fn about_path() -> std::path::PathBuf {
    crate::folder::root().join("music").join("about.json")
}

fn with_about<T>(work: impl FnOnce(&mut About) -> T) -> T {
    let mut slot = ABOUT.lock().unwrap_or_else(|e| e.into_inner());
    let about = slot.get_or_insert_with(|| {
        let path = about_path();
        std::fs::read_to_string(&path).map_or_else(
            |_| About::default(),
            |text| {
                serde_json::from_str(&text).unwrap_or_else(|e| {
                    eprintln!("曲の雰囲気の記録を読めなかった: {e}");
                    let _ = std::fs::rename(&path, path.with_extension("broken.json"));
                    About::default()
                })
            },
        )
    });
    work(about)
}

fn save_about(about: &About) -> Result<(), String> {
    let path = about_path();
    let bytes = serde_json::to_vec_pretty(about).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    crate::folder::write_atomic(&path, &bytes).map_err(|e| e.to_string())
}

/// 覚えていることを変えて、残す。残せなければ、変えない
fn change_about<T>(work: impl FnOnce(&mut About) -> T) -> Result<T, String> {
    with_about(|about| {
        let mut next = about.clone();
        let out = work(&mut next);
        save_about(&next)?;
        *about = next;
        Ok(out)
    })
}

/// 設定画面に見せる、曲 1 つ
#[derive(serde::Serialize)]
pub struct SongView {
    title: String,
    artist: String,
    bpm: Option<f64>,
    notes: Vec<about::Note>,
    /// 音から読んだ雰囲気（はっきり分けられなければ 2 つ）
    sound: Vec<Feel>,
    /// 覚えている、サビの始まり（秒）。区切りを覚えていなければ None
    choruses: Option<Vec<f64>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeelView {
    look_up: bool,
    songs: Vec<SongView>,
}

/// いま流れている曲・聞いた曲と、覚えている雰囲気
#[tauri::command(async)]
pub fn song_feels() -> FeelView {
    let songs = songs();
    let mut plans: std::collections::HashMap<(String, String), Vec<f64>> = with_shelf(|shelf| {
        let kept = shelf.heard.iter().flat_map(|h| &h.songs).filter_map(|s| Some((&s.title, &s.artist, s.plan.as_ref()?)));
        let fresh = shelf.planned.iter().map(|(title, artist, plan)| (title, artist, plan));
        kept.chain(fresh).map(|(title, artist, plan)| ((title.clone(), artist.clone()), plan.parts.iter().filter(|p| p.chorus > 0).map(|p| p.at).collect())).collect()
    });
    with_about(|about| FeelView {
        look_up: about.look_up,
        songs: songs
            .into_iter()
            .map(|(title, artist)| {
                let known = about.get(&title, &artist);
                let choruses = plans.remove(&(title.clone(), artist.clone()));
                SongView { choruses, bpm: known.and_then(|s| s.bpm), notes: known.map(|s| s.notes.clone()).unwrap_or_default(), sound: known.and_then(|s| s.sound.as_ref()).map(|s| std::iter::once(s.feel).chain(s.near).collect()).unwrap_or_default(), title, artist }
            })
            .collect(),
    })
}

/// 曲をネットで調べるかを切りかえる
#[tauri::command(async)]
pub fn song_look_up(on: bool) -> Result<(), String> {
    change_about(|about| about.look_up = on)
}

/// 貼られたコメントから雰囲気を読んで、足す。読み取れた数を返す。文は残さない
#[tauri::command(async)]
pub fn song_feel_add(title: String, artist: String, text: String) -> Result<usize, String> {
    change_about(|about| about.add(&plain(&title), &plain(&artist), &text))
}

/// 貼ったコメントから読んだ雰囲気を消す
#[tauri::command(async)]
pub fn song_feel_clear(title: String, artist: String) -> Result<(), String> {
    change_about(|about| about.clear_notes(&title, &artist))
}

/// 覚えた区切りを忘れる。次に通して聞いたら、また覚える
#[tauri::command(async)]
pub fn song_plan_clear(title: String, artist: String) {
    with_shelf(|shelf| {
        shelf.planned.take_if(|(t, a, _)| *t == title && *a == artist);
        if let Some(heard) = shelf.heard.as_mut() {
            if heard.set_plan(&title, &artist, None) {
                save_heard(heard);
            }
        }
        shelf.forgot.push(Forgot::Plan(title, artist));
    });
}

/// 終わりまで聞いた曲の区切りを出して、残す。「忘れて」と言われた曲・曲として数えない音は残さない
#[cfg(windows)]
fn keep_plan(heard: plan::Heard) {
    let (title, artist) = (plain(&heard.title), plain(&heard.artist));
    let Some(plan) = heard.plan() else { return };
    with_shelf(|shelf| {
        // 記録にもう入っている曲なら、すぐ残す。はじめての曲は、聞き終えて記録に入るまで待つ
        if let Some(heard) = shelf.heard.as_mut() {
            if heard.set_plan(&title, &artist, Some(plan.clone())) {
                save_heard(heard);
                return;
            }
        }
        if shelf.now.as_ref().is_some_and(|(t, a, _)| plain(t) == title && plain(a) == artist) {
            shelf.planned = Some((title, artist, plan));
        }
    });
}

/// 覚えている曲の、いまの区切りと次の区切り
#[cfg(windows)]
fn ahead(title: &str, artist: &str, media: &Media) -> Option<plan::Ahead> {
    let position = media.position_now()?;
    with_shelf(|shelf| {
        let fresh = shelf.planned.as_ref().filter(|(t, a, _)| t == title && a == artist).map(|(_, _, plan)| plan);
        fresh.or_else(|| shelf.heard.as_ref()?.plan_of(title, artist))?.at(position, media.length)
    })
}

/// 音から読んだ雰囲気を残す。前と同じなら書かない。「忘れて」と言われた曲は残さない
#[cfg(windows)]
fn keep_sound(title: &str, artist: &str, sound: about::Sound) {
    if !with_shelf(|shelf| shelf.now.as_ref().is_some_and(|(t, a, _)| plain(t) == title && plain(a) == artist)) {
        return;
    }
    if with_about(|about| about.clone().heard(title, artist, sound.clone())) {
        if let Err(e) = change_about(|about| about.heard(title, artist, sound)) {
            eprintln!("音から読んだ雰囲気を残せなかった: {e}");
        }
    }
}

/// 調べていない曲なら、別のスレッドでテンポを調べて残す。スイッチが切なら何もせず false
#[cfg(windows)]
fn look_up(title: String, artist: String, length: Option<f64>) -> bool {
    let song = (plain(&title), plain(&artist));
    let (on, start) = with_about(|about| {
        let known = about.get(&song.0, &song.1).is_some_and(|s| s.looked);
        let start = about.look_up && !known && looking(|l| !l.contains(&song) && { l.push(song.clone()); true });
        (about.look_up, start)
    });
    if start {
        std::thread::spawn(move || {
            let wanted = || with_about(|about| about.look_up && looking(|l| l.contains(&song)));
            let found = search::tempo(&title, &artist, length, &wanted);
            let kept = match found {
                Ok(bpm) => change_about(|about| {
                    if looking(|l| l.contains(&song)) {
                        about.looked(&song.0, &song.1, bpm);
                    }
                }),
                // 次に流れたときに、また調べる。曲名はログに出さない
                Err(e) => Err(e),
            };
            if let Err(e) = kept {
                eprintln!("曲のテンポを調べられなかった: {e}");
            }
            looking(|l| l.retain(|s| *s != song));
        });
    }
    on
}

/// サビがまだなのを伝える値（秒）。合うのを待っているあいだ、体が音の大きさでサビを見分けて踊り出さないように送る
#[cfg(any(windows, test))]
const CHORUS_NOT_YET: f64 = -3600.0;

/// 体に送る「サビの始まりから何秒」と、それを音で聞き分けたか。
/// 聞き分けた時刻 → 書いてあるサビの始まりから数えた時刻 → 合うのを待っているなら「まだ」、の順に選ぶ
#[cfg(any(windows, test))]
fn chorus_now(heard: Option<f64>, written: Option<f64>, waiting: bool) -> (Option<f64>, bool) {
    (heard.or(written).or(waiting.then_some(CHORUS_NOT_YET)), heard.is_some())
}

/// 記録に残すときと同じ形にそろえた曲名（比べるため）
pub fn plain(name: &str) -> String {
    heard::clip(name)
}

/// 聞いた曲の記録を全部消す（設定画面の「チャットの記録を消す」）
pub fn clear() {
    with_shelf(|shelf| {
        shelf.heard = Some(Heard::default());
        shelf.now = None;
        shelf.drop_now = true;
        shelf.planned = None;
        shelf.current = None;
        shelf.cared = None;
        shelf.sent = Default::default();
    });
    forget_about(None);
    crate::notice::forget_titles();
    if let Err(e) = std::fs::remove_file(heard_path()) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!("聞いた曲の記録を消せなかった: {e}");
        }
    }
}

/// 聞き終えた曲を記録に足し、いま聞いている曲を覚える（shown：曲として渡してよいほど聞いたか）。
/// 返すのは、いまの曲のテンポの手がかり（調べたもの・前に聞いたときのもの）と、いまの曲を忘れるよう言われたか
#[cfg(windows)]
fn note(finished: Vec<Listen>, now: Option<(&str, &str)>, shown: bool, bpm: f64) -> (Option<f64>, bool) {
    with_shelf(|shelf| {
        let heard = shelf.heard.get_or_insert_with(Heard::default);
        if !finished.is_empty() {
            let at = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
            for listen in &finished {
                heard.add(listen, &at);
            }
            // 区切りは、曲を聞き終えて、記録に入ってから足す
            if let Some((title, artist, plan)) = shelf.planned.take() {
                heard.set_plan(&title, &artist, Some(plan));
            }
            save_heard(heard);
        }
        // 調べたテンポがあれば、それを。なければ、前に自分で測ったもの
        let known = now.and_then(|(title, artist)| with_about(|about| about.get(&plain(title), &plain(artist)).and_then(|s| s.bpm)));
        let hint = known.map(beat::fit).or_else(|| now.and_then(|(title, artist)| heard.bpm_of(title, artist)));
        let dropped = std::mem::take(&mut shelf.drop_now);
        let current = now.filter(|_| !dropped).map(|(title, artist)| (title.to_string(), artist.to_string()));
        if current != shelf.current {
            shelf.cared = None;
            shelf.current = current;
        }
        shelf.now = now.filter(|_| shown && !dropped).map(|(title, artist)| (title.to_string(), artist.to_string(), bpm));
        (hint, dropped)
    })
}

/// 曲を聞いているかを見続けて、フロントエンドに "music" で送る
#[cfg(windows)]
pub fn watch(window: tauri::WebviewWindow) {
    use std::sync::{Arc, Mutex};
    use std::time::Instant;
    use tauri::{Emitter, Manager};

    let media = Arc::new(Mutex::new(Media::default()));
    // SMTC は答えが遅いことがあるので、別のスレッドで 1 秒ごとに読む（音の大きさを測る間隔を乱さないため）
    {
        let media = Arc::clone(&media);
        std::thread::spawn(move || {
            let mut smtc = windows::Smtc::new();
            loop {
                let now = smtc.read();
                if let Ok(mut m) = media.lock() {
                    *m = now;
                }
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
        });
    }
    std::thread::spawn(move || {
        let mut meter = windows::Meter::new();
        let mut listener = Listener::default();
        // 出ている音の波形を読むもの。曲を聞いているあいだだけ開く
        let mut wave: Option<(windows::Loopback, onset::Onsets)> = None;
        let mut wave_retry = 0.0;
        // 最後に波形が届いた時刻。音は出ているのに届かなければ、出力先が替わったとみなして開き直す
        let mut wave_at = 0.0;
        let mut found: Vec<Attack> = Vec::new();
        let mut taped: Vec<f64> = Vec::new();
        // サビを音で聞き分ける係（決定 058）
        let mut chorus = print::Chorus::default();
        // 曲名に踊りのない曲を、音だけで聞き分ける係（決定 062 の追記）。分かった踊りの id と、その曲の名前
        let mut guess = print::Guess::default();
        let mut guessed: Option<(String, String, String)> = None;
        // 曲の雰囲気を、音から読む係（決定 063）
        let mut mood = mood::Judge::default();
        // 音楽か、話し声や効果音かを、音から聞き分ける係（決定 066）
        let mut gate = sense::Gate::default();
        let mut section = section::Section::default();
        // 曲の区切りを覚える係（決定 070）。known は、いまの曲の区切りをもう覚えているか
        let mut notes = plan::Notes::default();
        let mut known = false;
        let mut musical = false;
        let mut forgot_at = 0.0;
        let mut noted: Option<(String, String)> = None;
        // テンポを調べたか確かめた、曲の鳴り始めの番号と曲名。同じ曲が続いているあいだは、調べ直さない
        let mut asked: Option<(u32, String, String)> = None;
        let mut calm = Calm::default();
        let mut told_quiet = None;
        // 曲・話し声・そのほかの札を付ける係（決定 097）。読んだ波形を分けるだけで、新しくは開かない
        let mut ear = crate::notice::ear::Ear::new(window.app_handle().clone());
        let mut tempo = (None, None);
        let start = Instant::now();
        loop {
            std::thread::sleep(SAMPLE);
            if let Ok(m) = media.lock() {
                if *m != listener.media {
                    listener.set_media(m.clone());
                }
            }
            let t = start.elapsed().as_secs_f64();
            if !listener.wants_wave() {
                if wave.take().is_some() {
                    listener.no_wave();
                    gate.lost();
                    section.lost();
                    ear.lost();
                }
            } else if wave.is_none() && t >= wave_retry {
                // 開けなければ（出力先がない・ほかのアプリが占有している）、音量だけで推定して、しばらくしてからまた試す
                wave_retry = t + WAVE_RETRY;
                wave_at = t;
                wave = windows::Loopback::open().map(|w| {
                    let onsets = onset::Onsets::new(w.rate());
                    (w, onsets)
                });
            }
            let peak = meter.peak();
            // 自分の鼻歌も、出ている音に混ざっている。曲と取り違えないように、そのあいだの音は使わない
            let humming = crate::voice::humming(OWN_TAIL);
            let quiet = calm.hear(t, peak > AUDIBLE, crate::voice::sounded_since(Instant::now(), OWN_TAIL));
            if told_quiet != Some(quiet) {
                told_quiet = Some(quiet);
                IS_QUIET.store(quiet, std::sync::atomic::Ordering::Relaxed);
                if window.emit_to(window.label(), "pc-quiet", quiet).is_err() {
                    break;
                }
            }
            // 忘れるよう言われた曲は、まだ記録に入っていなくても・止めているあいだでも、集めたものを捨てる
            if t >= forgot_at {
                forgot_at = t + SEND_EVERY;
                for forgot in with_shelf(|shelf| std::mem::take(&mut shelf.forgot)) {
                    crate::notice::forget_titles();
                    let now = listener.current_song().is_some_and(|song| forgot.covers(song));
                    if now || notes.song().is_some_and(|song| forgot.covers(song)) {
                        notes.forget();
                    }
                    if now && matches!(forgot, Forgot::Words(_)) {
                        listener.forget_current();
                    }
                }
            }
            if let Some(heard) = notes.place(listener.current_song().filter(|_| !known), listener.media.position_now(), listener.media.length, musical, listener.round) {
                std::thread::spawn(move || keep_plan(heard));
            }
            if let Some((loopback, onsets)) = wave.as_mut() {
                found.clear();
                let rate = loopback.rate();
                // 「見て覚える」の最中は、音も渡す（`dances/watch.rs`）
                let taping = crate::dances::watch::taping();
                taped.clear();
                let alive = loopback.read(|sample, left, right| {
                    found.extend(onsets.push(sample));
                    if taping {
                        taped.push(sample);
                    }
                    // ネムの声が鳴っているあいだは、札を付ける側で外している
                    ear.sample(rate, sample);
                    if humming {
                        return;
                    }
                    mood.sample(rate, sample);
                    gate.sample(rate, sample);
                    section.sample(rate, left, right);
                    notes.sample(rate, left, right);
                    chorus.sample(rate, sample);
                    if let Some(found) = guess.sample(rate, sample) {
                        guessed = Some(found);
                    }
                });
                if taping {
                    crate::dances::watch::hear(rate, &taped);
                }
                // 何も鳴っていないあいだは、波形も届かない
                if !found.is_empty() || peak <= AUDIBLE {
                    wave_at = t;
                }
                if alive && t - wave_at < WAVE_LOST {
                    if !humming {
                        listener.attacks(t, &found);
                        mood.attacks(&found);
                        chorus.heard(t, listener.media.position_now());
                    }
                } else {
                    // 出力先が替わった・外れた
                    wave = None;
                    listener.no_wave();
                    chorus.lost();
                    guess.lost();
                    gate.lost();
                    section.lost();
                    notes.lost();
                    ear.lost();
                }
                ear.look(!found.is_empty(), || crate::notice::ear::song(listener.current_song().map(|(title, _)| title), tempo));
            }
            if humming {
                chorus.lost();
                guess.lost();
                gate.lost();
                section.lost();
                notes.lost();
                if listener.aside(t) && window.emit_to(window.label(), "hum-yield", ()).is_err() {
                    break;
                }
                continue;
            }
            let payload = listener.step(t, peak);
            if let Some(payload) = &payload {
                tempo = if payload.playing && payload.bpm > 0.0 { (Some(payload.bpm as f32), Some(payload.energy as f32)) } else { (None, None) };
            }
            // 聞き終えた曲を残し、曲が替わったら、前に聞いたときのテンポを手がかりにする
            let finished = listener.take_heard();
            let now = listener.current_song().map(|(title, artist)| (title.to_string(), artist.to_string()));
            if !finished.is_empty() || now != noted || payload.is_some() {
                let bpm = payload.as_ref().map_or(0.0, |p| p.bpm);
                let shown = listener.now_playing().is_some();
                let (hint, dropped) = note(finished, now.as_ref().map(|(title, artist)| (title.as_str(), artist.as_str())), shown, bpm);
                if dropped {
                    listener.forget_current();
                    notes.forget();
                    crate::notice::forget_titles();
                }
                // 調べたテンポは、曲の途中で届く
                listener.set_hint(hint);
                noted = now;
                let current = noted.clone().filter(|_| shown && !dropped).map(|(title, artist)| (listener.song, title, artist));
                if let Some((_, title, artist)) = current.clone().filter(|_| current != asked) {
                    if look_up(title, artist, listener.media.length) {
                        asked = current;
                    }
                }
            }
            if let Some(mut payload) = payload {
                crate::dances::watch::playing(noted.as_ref().filter(|_| payload.playing).map(|(title, artist)| (payload.song, title.as_str(), artist.as_str())));
                // 聞き分けて分かったサビの始まり。踊り終わってから・曲が替わってから、その曲に書き足す（次からは、サビの頭から踊れる）
                let mut kept: Vec<print::Found> = Vec::new();
                let mut danced = false;
                // NEMU. がテンポだけで付けた踊りの曲。音で、ほかの踊りの曲だと分かったら、そちらへ移す
                let mut guessed_dance = false;
                if let Some((title, artist)) = noted.as_ref().filter(|_| payload.playing) {
                    if let Some((id, song)) = crate::dances::for_song(title, artist) {
                        danced = true;
                        guessed_dance = song.guessed();
                        // サビだけ踊る曲で、踊りにサビの音の特徴があれば、聞き分ける
                        let hype = song.part.as_deref() == Some("hype");
                        kept.extend(chorus.tune(payload.song, hype.then_some(id.as_str()), title, artist, crate::dances::sound_for));
                        kept.extend(chorus.take_found(t));
                        (payload.chorus, payload.chorus_heard) = chorus_now(chorus.now(t), song.since_chorus(listener.media.position_now()), chorus.waiting(t));
                        payload.upper = song.upper(listener.media.position_now(), payload.chorus);
                        (payload.dance, payload.part) = (Some(id), song.part);
                    }
                    // 貼ったコメント → 音から読んだもの → 前に聞いたときに読んだもの、の順
                    let (title, artist) = (plain(title), plain(artist));
                    let (written, before) = with_about(|about| about.get(&title, &artist).map_or((None, None), |s| (s.feel(listener.media.position), s.sound.as_ref().map(|s| (s.feel, s.near)))));
                    let heard = mood.feel(payload.song, t).map(|feel| (feel, mood.near()));
                    (payload.feel, payload.near) = match written.map(|feel| (feel, None)).or(heard).or(before) {
                        Some((feel, near)) => (Some(feel), near),
                        None => (None, None),
                    };
                    // 長く聞いてから、読んだ雰囲気を残す（次からは、鳴り始めから合わせられる）
                    if listener.now_playing().is_some() {
                        if let Some(sound) = mood.take_sure() {
                            std::thread::spawn(move || keep_sound(&title, &artist, sound));
                        }
                    }
                } else if payload.playing {
                    // 曲名の分からないアプリ
                    payload.feel = mood.feel(payload.song, t);
                    payload.near = mood.near();
                }
                if !danced {
                    kept.extend(chorus.tune(payload.song, None, "", "", |_| None));
                }
                // 曲名に踊りのない曲は、置いてある音の特徴のどれかと合うかを聞く。「見て覚える」で見ている最中は、聞かない（見終えてから、踊りに結びつける）
                let unknown = noted.as_ref().filter(|_| payload.playing && (!danced || guessed_dance) && !crate::dances::watch::busy());
                guess.tune(unknown.map(|(title, artist)| (payload.song, title.as_str(), artist.as_str())), || {
                    unknown.map_or_else(Vec::new, |(title, artist)| crate::dances::sounds_to_guess(window.app_handle(), title, artist))
                });
                if let Some((id, title, artist)) = guessed.take() {
                    let app = window.app_handle().clone();
                    std::thread::spawn(move || crate::dances::heard_song(&app, &id, &title, &artist));
                }
                // 音楽だと分かるまで・話し声や効果音のあいだは、体には「鳴っていない」と伝える。踊ると決めてある曲は、待たない
                let beat = beat::Beat { bpm: payload.bpm, phase: payload.phase, confidence: payload.confidence };
                let music = gate.music(payload.playing, payload.song, &listener.track, Some(beat), t);
                musical = music;
                payload.playing &= music || danced;
                let ahead = noted.as_ref().and_then(|(title, artist)| ahead(&plain(title), &plain(artist), &listener.media));
                known = ahead.is_some();
                if payload.playing {
                    payload.wide = section.wide();
                    payload.low = section.low();
                    payload.bright = section.bright();
                    payload.claps = section.claps(&beat);
                    payload.plan = ahead;
                }
                // ファイルに書いて体に知らせるあいだ、測るのを止めないように、別のスレッドで
                if !kept.is_empty() {
                    let app = window.app_handle().clone();
                    std::thread::spawn(move || kept.iter().for_each(|found| crate::dances::heard_chorus(&app, found)));
                }
                if window.emit_to(window.label(), "music", payload).is_err() {
                    break; // ウィンドウが閉じられた
                }
            }
        }
    });
}

#[cfg(not(windows))]
pub fn watch(_window: tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_chorus_time_prefers_what_was_heard_then_what_is_written() {
        assert_eq!(chorus_now(Some(2.5), Some(9.0), false), (Some(2.5), true));
        assert_eq!(chorus_now(None, Some(9.0), true), (Some(9.0), false));
        // 合うのを待っているあいだは「まだ」。待っていなければ、分からない（体が、音の大きさで見分ける）
        assert_eq!(chorus_now(None, None, true), (Some(CHORUS_NOT_YET), false));
        assert_eq!(chorus_now(None, None, false), (None, false));
    }

    #[test]
    fn what_was_forgotten_covers_the_songs_it_names() {
        let words = Forgot::Words(vec!["夜の".into()]);
        assert!(words.covers(("夜の歌", "だれか")) && !words.covers(("朝の歌", "だれか")));
        let plan = Forgot::Plan("夜の歌".into(), "だれか".into());
        assert!(plan.covers(("夜の歌 ", "だれか")) && !plan.covers(("夜の歌", "べつの人")));
    }

    /// 120 BPM のキックと、ずっと鳴っている音
    fn music(t: f64) -> f64 {
        0.15 + 0.6 * (-(t.rem_euclid(0.5)) / 0.08).exp()
    }

    fn playing_media(track: &str) -> Media {
        Media { playing: true, track: track.into(), title: track.into(), artist: "だれか".into(), ..Media::default() }
    }

    /// from〜to 秒のあいだ、10 ミリ秒ごとに測って、送ったものを全部返す
    fn run(l: &mut Listener, from: f64, to: f64, peak: impl Fn(f64) -> f64) -> Vec<MusicPayload> {
        let mut sent = Vec::new();
        let mut t = from;
        while t < to {
            sent.extend(l.step(t, peak(t)));
            t += 0.01;
        }
        sent
    }

    #[test]
    fn starts_when_the_player_plays_and_sound_comes_out() {
        let mut l = Listener::default();
        assert!(run(&mut l, 0.0, 2.0, |_| 0.0).is_empty(), "何も鳴っていなければ送らない");
        l.set_media(playing_media("a"));
        let sent = run(&mut l, 2.0, 10.0, music);
        assert!(sent.first().is_some_and(|p| p.playing && p.song == 1), "鳴り始めたらすぐ送る");
        let last = sent.last().unwrap();
        assert!((last.bpm - 120.0).abs() < 3.0, "テンポ {}", last.bpm);
    }

    #[test]
    fn a_paused_player_is_not_music() {
        let mut l = Listener::default();
        // 再生中でないアプリの音（通知音など、拍がはっきりしない音）は、曲とみなさない
        let sent = run(&mut l, 0.0, 6.0, |t| if t.fract() < 0.3 { 0.4 } else { 0.0 });
        assert!(sent.is_empty());
    }

    #[test]
    fn stops_when_paused_and_counts_the_next_song() {
        let mut l = Listener::default();
        l.set_media(playing_media("a"));
        run(&mut l, 0.0, 8.0, music);
        l.set_media(Media::default());
        let sent = run(&mut l, 8.0, 9.0, |_| 0.0);
        assert!(sent.iter().any(|p| !p.playing), "一時停止したら止まったと送る");
        assert!(run(&mut l, 9.0, 10.0, |_| 0.0).is_empty(), "止まったあとは送らない");
        l.set_media(playing_media("a"));
        let sent = run(&mut l, 10.0, 12.0, music);
        assert_eq!(sent.first().map(|p| p.song), Some(2), "また再生したら、次の鳴り始め");
    }

    #[test]
    fn counts_a_new_round_only_when_a_song_starts_over() {
        let at = |track, position| Media { position, length: Some(200.0), ..playing_media(track) };
        let mut l = Listener::default();
        l.set_media(at("a", Some(60.0)));
        let sent = run(&mut l, 0.0, 8.0, music);
        assert_eq!(sent.last().and_then(|p| p.left), Some(140.0));
        let mut round = sent.last().map(|p| p.round).unwrap();
        let mut t = 8.0;
        // 止めて（または短い無音のあと）鳴り直す
        for (track, position, new, why) in [
            ("a", Some(70.0), 0, "続きから"),
            ("a", None, 0, "位置を教えないアプリ"),
            ("a", Some(0.0), 1, "はじめから"),
            ("a", Some(199.0), 0, "次の曲の知らせが、まだ届いていない"),
        ] {
            l.set_media(Media::default());
            run(&mut l, t, t + 2.0, |_| 0.0);
            l.set_media(at(track, position));
            let sent = run(&mut l, t + 2.0, t + 4.0, music);
            assert_eq!(sent.last().map(|p| p.round), Some(round + new), "{why}");
            round += new;
            t += 4.0;
        }
        // 鳴り始めてすぐ曲名が届いた・無音をはさまずに頭へ戻った
        for (track, position) in [("b", Some(1.0)), ("b", Some(90.0)), ("b", Some(2.0))] {
            l.set_media(at(track, position));
            let sent = run(&mut l, t, t + 1.0, music);
            round += u32::from(position != Some(90.0));
            assert_eq!(sent.last().map(|p| p.round), Some(round), "{track} {position:?}");
            t += 1.0;
        }
        // アプリの言う長さより、少し長く鳴る
        l.set_media(at("b", Some(202.0)));
        assert_eq!(run(&mut l, t, t + 1.0, music).last().and_then(|p| p.left), Some(0.0));
    }

    #[test]
    fn next_track_and_silence_between_songs_start_a_new_song() {
        let mut l = Listener::default();
        l.set_media(playing_media("a"));
        run(&mut l, 0.0, 8.0, music);
        // 曲名が替わる
        l.set_media(playing_media("b"));
        let sent = run(&mut l, 8.0, 9.0, music);
        assert_eq!(sent.last().map(|p| p.song), Some(2));
        // 曲と曲のあいだの 2 秒の無音（再生中のまま）
        run(&mut l, 9.0, 13.0, music);
        let quiet = run(&mut l, 13.0, 15.0, |_| 0.0);
        assert!(quiet.iter().all(|p| p.playing), "短い無音では止めない");
        let sent = run(&mut l, 15.0, 16.0, music);
        assert_eq!(sent.last().map(|p| p.song), Some(3));
    }

    #[test]
    fn remembers_a_song_heard_long_enough() {
        let mut l = Listener::default();
        l.set_media(playing_media("a"));
        run(&mut l, 0.0, 20.0, music);
        assert_eq!(l.current_song(), Some(("a", "だれか")));
        assert_eq!(l.now_playing(), None, "聞き始めてすぐは、まだ曲として渡さない");
        // 20 秒で次の曲へ：短いので覚えない
        l.set_media(playing_media("b"));
        run(&mut l, 20.0, 90.0, music);
        assert_eq!(l.now_playing(), Some(("b", "だれか")));
        assert!(l.take_heard().is_empty(), "聞いている途中の曲と、すぐ飛ばした曲は覚えない");
        l.set_media(Media::default());
        run(&mut l, 90.0, 91.0, |_| 0.0);
        let heard = l.take_heard();
        assert_eq!(heard.len(), 1);
        assert_eq!((heard[0].title.as_str(), heard[0].artist.as_str()), ("b", "だれか"));
        assert!(heard[0].seconds > 55.0 && heard[0].seconds < 71.0, "{} 秒", heard[0].seconds);
        assert!((heard[0].bpm - 120.0).abs() < 3.0, "テンポ {}", heard[0].bpm);
        assert_eq!(l.now_playing(), None);
    }

    #[test]
    fn a_forgotten_song_is_not_remembered() {
        let mut l = Listener::default();
        l.set_media(playing_media("a"));
        run(&mut l, 0.0, 70.0, music);
        l.forget_current();
        assert_eq!(l.now_playing(), None);
        run(&mut l, 70.0, 90.0, music);
        l.set_media(Media::default());
        run(&mut l, 90.0, 91.0, |_| 0.0);
        assert!(l.take_heard().is_empty());
    }

    #[test]
    fn a_video_of_talking_is_not_remembered_as_a_song() {
        let mut l = Listener::default();
        l.set_media(playing_media("講義"));
        // 拍のない音（話し声のふり）
        let mut seed = 1u64;
        let mut sent = Vec::new();
        let mut t = 0.0;
        while t < 120.0 {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            sent.extend(l.step(t, 0.2 + 0.3 * ((seed >> 11) as f64 / (1u64 << 53) as f64)));
            t += 0.01;
        }
        l.set_media(Media::default());
        run(&mut l, 120.0, 121.0, |_| 0.0);
        assert!(l.take_heard().is_empty());
    }

    #[test]
    fn keeps_going_when_the_wave_starts_after_a_sound_only_song() {
        let mut l = Listener::default();
        run(&mut l, 0.0, 20.0, music);
        // 曲とみなしたので、波形を読み始める。推定が出るまでの数秒で、止まったことにしない
        assert!(l.wants_wave());
        let mut t: f64 = 20.0;
        let mut sent = Vec::new();
        while t < 30.0 {
            let attack = if (t.rem_euclid(0.5)) < 0.01 { 4.0 } else { 0.1 };
            l.attacks(t, &[Attack { all: attack, low: attack }]);
            sent.extend(l.step(t, music(t)));
            t += 0.01;
        }
        assert!(sent.iter().all(|p| p.playing && p.song == 1));
        assert!((sent.last().unwrap().bpm - 120.0).abs() < 3.0, "テンポ {}", sent.last().unwrap().bpm);
    }

    #[test]
    fn steady_beat_without_a_player_counts_as_music() {
        let mut l = Listener::default();
        let sent = run(&mut l, 0.0, 20.0, music);
        let first = sent.iter().find(|p| p.playing).expect("拍のはっきりした音が続けば曲とみなす");
        assert_eq!(first.song, 1);
    }

    /// 動画（`media`）か無音のあとに、鼻歌の録音を流す。`own` なら、自分の鼻歌と分かっている。
    /// 返すのは、曲とみなしたか・音楽と聞き分けたか・聞いた長さに数えた秒
    fn hum_after(media: Option<&str>, file: &str, own: bool) -> (bool, bool, f64) {
        let bytes = std::fs::read(format!("{}/voice/{file}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let wave: Vec<f64> = bytes[44..].as_chunks::<2>().0.iter().map(|b| f64::from(i16::from_le_bytes(*b)) / 32768.0).collect();
        let (mut listener, mut gate, mut onsets) = (Listener::default(), sense::Gate::default(), onset::Onsets::new(48_000.0));
        if let Some(track) = media {
            listener.set_media(playing_media(track));
        }
        let (mut song, mut music, mut counted) = (false, false, 0.0f64);
        for (i, part) in wave.chunks(480).enumerate() {
            let t = i as f64 / 100.0;
            // 音が出てから、鼻歌だと知らせが届くまで、少し遅れる
            if own && t >= 0.1 {
                listener.aside(t);
                gate.lost();
                continue;
            }
            if listener.wants_wave() {
                let found: Vec<Attack> = part.iter().filter_map(|s| {
                    gate.sample(48_000.0, *s);
                    onsets.push(*s)
                }).collect();
                listener.attacks(t, &found);
            }
            if let Some(sent) = listener.step(t, part.iter().fold(0.0, |top, s| s.abs().max(top))) {
                song |= sent.playing;
                let beat = Beat { bpm: sent.bpm, phase: sent.phase, confidence: sent.confidence };
                music |= gate.music(sent.playing, sent.song, media.unwrap_or(""), Some(beat), t);
                counted = counted.max(listener.current.seconds);
            }
        }
        (song, music, counted)
    }

    #[test]
    fn her_own_hum_is_not_taken_for_a_song() {
        // 知らなければ、長い鼻歌を取り違える（この録音で、確かめる意味がある）
        assert!(hum_after(None, "hum-6.wav", false).0);
        let (_, music, counted) = hum_after(Some("動画"), "hum-6.wav", false);
        assert!(music && counted > 1.0);
        for n in 1..=6 {
            let file = format!("hum-{n}.wav");
            assert_eq!(hum_after(None, &file, true), (false, false, 0.0), "{file}");
            let (_, music, counted) = hum_after(Some("動画"), &file, true);
            assert!(!music && counted == 0.0, "{file}");
        }
    }

    #[test]
    fn a_song_that_starts_during_her_hum_is_heard_after_it() {
        let mut l = Listener::default();
        l.set_media(playing_media("動画"));
        run(&mut l, 0.0, 10.0, music);
        assert!(!l.aside(10.0) && !l.aside(10.1), "前から流れているもの");
        l.set_media(playing_media("曲"));
        assert!(l.aside(10.2), "使う人が流し始めた");
        assert!(!l.aside(10.3), "知らせるのは 1 回");
        l.set_media(Media::default());
        assert!(!l.aside(10.4), "止めただけ");
        l.set_media(playing_media("曲"));
        assert!(l.aside(10.5));
        let sent = run(&mut l, 12.0, 24.0, music);
        assert!(sent.last().unwrap().playing && (sent.last().unwrap().bpm - 120.0).abs() < 2.0);
        // 次の鼻歌では、また始めから見る
        assert!(!l.aside(24.0));
        // 口ずさむ直前に流し始めたもの。まだ曲か分からないので、譲る
        l.set_media(playing_media("次の曲"));
        run(&mut l, 24.1, 27.0, music);
        assert!(l.aside(27.0) && !l.aside(27.1));
    }

    #[test]
    fn quiet_means_nothing_but_nemus_voice_for_a_while() {
        // from〜to 秒のあいだ、1 秒ごとに入れて、最後の答えを返す
        fn go(calm: &mut Calm, from: u32, to: u32, loud: bool, own: bool) -> bool {
            (from..to).map(|t| calm.hear(f64::from(t), loud, own)).last().unwrap()
        }
        let mut calm = Calm::default();
        assert!(go(&mut calm, 0, 20, false, false));
        assert!(go(&mut calm, 20, 60, true, true), "自分の声だけ");
        assert!(!go(&mut calm, 60, 62, true, false), "動画");
        assert!(!go(&mut calm, 62, 71, false, false), "息つぎ");
        assert!(go(&mut calm, 71, 73, false, false));
        // 動画の上で長く話しても、そのあいだを静かだったことにしない
        assert!(!go(&mut calm, 73, 75, true, false));
        assert!(!go(&mut calm, 75, 120, true, true));
        assert!(!go(&mut calm, 120, 122, false, false));
    }

    /// 作り物の 1 日（決定 102）。曲名が AI への頼みに付いて行く回数を、前（いつも付ける）と後で数える。AI は呼ばない
    #[test]
    fn a_made_up_day_sends_song_names_less_often() {
        // (起きたこと, いま流れている曲, ネムがその曲を気にした, 使う人のことば, 後で渡るか: 0 なし・1 いまの曲だけ・2 いまと最近の曲)
        type Step = (&'static str, Option<&'static str>, bool, Option<&'static str>, usize);
        let day: [Step; 10] = [
            ("起床のあいさつ", None, false, Some("おはよう"), 0),
            ("作業中の相談", Some("曲A"), false, Some("この資料を短くして"), 0),
            ("曲Aに乗った", Some("曲A"), true, Some("お昼なににしよう"), 1),
            ("同じ曲で続けて話す", Some("曲A"), true, Some("やっぱりうどん"), 0),
            ("曲が替わる（気にしない）", Some("曲B"), false, Some("会議が長かった"), 0),
            ("曲をたずねる", Some("曲B"), false, Some("この曲なに？"), 2),
            ("ルーティン", Some("曲C"), false, None, 0),
            ("曲Dに耳をすます", Some("曲D"), true, Some("ちょっと休憩"), 1),
            ("曲が止まってたずねる", None, false, Some("さっきの曲なんだっけ"), 2),
            ("夜", None, false, Some("おやすみ"), 0),
        ];
        let mut shelf = Shelf::default();
        let mut heard = Heard::default();
        heard.add(&Listen { title: "前の曲".into(), artist: "だれか".into(), seconds: 200.0, bpm: 100.0 }, "2026-12-30 20:00");
        shelf.heard = Some(heard);
        let (mut before, mut after) = (0, 0);
        let (mut sent_before, mut sent_after) = (String::new(), String::new());
        for (what, song, cared, words, expected) in day {
            shelf.now = song.map(|title| (title.to_string(), "だれか".to_string(), 120.0));
            shelf.cared = cared.then(|| (song.unwrap().to_string(), "だれか".to_string()));
            // 前：いつも、いまの曲と最近の曲。同じ会話で前と同じなら付けない
            let all = shelf.tell(true, false).unwrap();
            if all.1 != sent_before {
                sent_before = all.1;
                before += 1;
            }
            let told = shelf.tell(words.is_some_and(heard::asks_about_song), true).filter(|(_, key)| *key != sent_after);
            let kind = told.as_ref().map_or(0, |(text, _)| if text.contains("最近聞いた曲") { 2 } else { 1 });
            assert_eq!(kind, expected, "{what}");
            if let Some((_, key)) = told {
                sent_after = key;
                after += 1;
            }
        }
        println!("曲名が付いて行く回数: 前 {before} / 後 {after}（話しかけ {} 回）", day.len());
        assert_eq!((before, after), (6, 4));
        // ネムがデスクトップにいない・曲の反応が「前のまま」なら、気にした曲も渡らない
        shelf.now = Some(("曲E".into(), "だれか".into(), 0.0));
        shelf.cared = Some(("曲E".into(), "だれか".into()));
        assert!(shelf.tell(false, false).is_none() && shelf.tell(false, true).is_some());
    }
}

