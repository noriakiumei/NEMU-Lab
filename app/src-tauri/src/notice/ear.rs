//! PC から出ている音を分けてもらい、別のスレッドで見分けて、棚に入れる（判断は pc.rs）

use super::pc::{Judge, Ring, Scene, Score};
use crate::hear::{call, kind};
use kind::Tagger;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::AppHandle;

/// ネム自身の声の余韻。録音の遅れも入れる
const TAIL: Duration = Duration::from_millis(800);
/// 波形がこれだけ届かなければ、鳴っていなかったとみる（秒）
const REST: f64 = 0.3;
/// 音がこれだけなければ、モデルをメモリーから下ろす
const IDLE: Duration = Duration::from_secs(60);

/// モデルと、それを取った回数。読み込めなかったら中が None で、取り直すか下ろすまで試さない
type Loaded = Option<(u32, Option<Tagger>)>;

/// 見分ける 4 秒ぶん
struct Heard {
    sound: Vec<f32>,
    rate: f64,
    loud: f32,
    at: f64,
    scene: Scene,
}

/// いま聞いている曲の手がかり。`tempo` は、テンポとにぎやかさ
pub fn song(title: Option<&str>, tempo: (Option<f32>, Option<f32>)) -> Scene {
    Scene { title: title.map(str::to_string), bpm: tempo.0, lively: tempo.1, ..Scene::default() }
}

pub struct Ear {
    ring: Option<Ring>,
    rate: f64,
    /// 最後に波形が届いた時刻
    last: f64,
    to: SyncSender<Heard>,
    steady: Arc<AtomicBool>,
}

impl Ear {
    pub fn new(app: AppHandle) -> Self {
        // 見分けが間に合わなければ、その回は捨てる（曲を聞く側を待たせない）
        let (to, from) = sync_channel(1);
        let steady = Arc::new(AtomicBool::new(false));
        let mark = steady.clone();
        std::thread::spawn(move || work(&app, &from, &mark));
        Self { ring: None, rate: 0.0, last: 0.0, to, steady }
    }

    /// 1 サンプル（左右を混ぜたもの）
    pub fn sample(&mut self, rate: f64, sample: f64) {
        if self.rate != rate {
            (self.ring, self.rate) = (None, rate);
        }
        self.ring.get_or_insert_with(|| Ring::new(rate)).push(sample);
    }

    /// 波形を読み終えたら呼ぶ。見分けるときが来ていれば、別のスレッドに渡す。`fresh` は、いま波形が届いたか
    pub fn look(&mut self, fresh: bool, scene: impl FnOnce() -> Scene) {
        let at = super::seconds();
        let Some(ring) = &mut self.ring else { return };
        if fresh {
            self.last = at;
        } else if at - self.last > REST {
            ring.rest(at - std::mem::replace(&mut self.last, at));
        }
        if let Some((sound, loud)) = ring.take(self.steady.load(Ordering::SeqCst)) {
            let from = Instant::now().checked_sub(Duration::from_secs_f64(super::pc::SPAN)).unwrap_or_else(Instant::now);
            let own = crate::voice::sounded_since(from, TAIL);
            // 題名を受け取る前に数える（あいだに忘れるよう言われたら、使わない）
            let forgets = super::forgets();
            if self.to.try_send(Heard { sound, rate: self.rate, loud, at, scene: Scene { own, forgets, ..scene() } }).is_err() {
                ring.soon();
            }
        }
    }

    /// 波形を読まなくなった
    pub fn lost(&mut self) {
        self.ring = None;
    }
}

fn work(app: &AppHandle, from: &Receiver<Heard>, steady: &AtomicBool) {
    let mut judge = Judge::default();
    let mut tagger = None;
    let mut last = Instant::now();
    loop {
        // マイクの声は、待ち受けが入れる（hear.rs）。終わりは、ここで見る
        if !crate::hear::talking() {
            super::change(app, |shelf| super::mic::quiet(shelf, super::seconds()));
        }
        match from.recv_timeout(Duration::from_secs(1)) {
            Ok(heard) => {
                last = Instant::now();
                let scene = Scene { call: judge.calling(heard.at, call::now()), ..heard.scene };
                // ネムの声・通話の相手の声は、モデルにも聞かせない
                let score = if scene.own || scene.call { None } else { score(app, &mut tagger, heard.rate, &heard.sound) };
                super::change(app, |shelf| judge.hear(shelf, heard.at, heard.loud, scene, score));
                steady.store(judge.steady(), Ordering::SeqCst);
            }
            Err(RecvTimeoutError::Timeout) => {
                super::change(app, |shelf| judge.quiet(shelf, super::seconds()));
                if last.elapsed() > IDLE {
                    tagger = None;
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// モデルを用意していなければ None
fn score(app: &AppHandle, tagger: &mut Loaded, rate: f64, sound: &[f32]) -> Option<Score> {
    let fetched = kind::fetched();
    if tagger.as_ref().is_none_or(|(when, _)| *when != fetched) {
        *tagger = kind::another(app).map(|opened| (fetched, opened));
    }
    let (talk, music, crowd) = kind::around(tagger.as_ref()?.1.as_ref()?, rate as i32, sound)?;
    Some(Score { talk, music, crowd })
}
