//! 1 回通して聞いた曲の、区切り（A メロ・サビなど）と盛り上がりの高さを覚える（決定 070）。
//! 次に同じ曲が流れたら、体（`actor/song-level.ts`）が、先を知って動ける。
//!
//! - 聞きながら（`Notes`）、再生位置の 0.5 秒ごとに、音色・和音・低音・大きさの特徴をメモリに置く。再生位置と長さを教えてくれるアプリの曲だけ
//! - 終わりまで聞いたら（`plan`）、特徴が入れ替わる所で区切り、くり返し出てくる強い所をサビとみなす。特徴は、ここで捨てる
//! - ファイルに残すのは、区切りの時刻と高さだけ（`heard.rs`）。音も、音を作り直せるものも残さない
//!
//! サビがくり返さない曲・はっきりしない曲では、何も覚えない（いままでどおり、聞きながら見分ける）。

use serde::{Deserialize, Serialize};

use super::onset::fft;

/// 特徴をまとめる長さ（秒）
const SLOT: f64 = 0.5;
/// 1 回に見る長さ（サンプル数）と、1 秒に見る回数
const SIZE: usize = 4096;
const FPS: f64 = 10.0;
/// 音色を見る帯の境目（Hz）。はじめの `DARK` 個が暗い音、あとが明るい音
const EDGES: [f64; 14] = [100.0, 200.0, 300.0, 450.0, 650.0, 900.0, 1250.0, 1750.0, 2450.0, 3400.0, 4800.0, 6800.0, 9500.0, 14_000.0];
const TONES: usize = EDGES.len() - 1;
const DARK: usize = 8;
/// 和音と低音を見る高さ（Hz）
const CHORD: (f64, f64) = (130.0, 2000.0);
const BASS: (f64, f64) = (40.0, 100.0);
/// 左右で違う成分が、同じ成分のこの割合（パワー）より小さければ、左右に分かれていない音とみなす
const MONO: f64 = 1e-3;

/// 覚える曲の長さ（秒）
const LENGTH: (f64, f64) = (75.0, 600.0);
/// 曲のこの割合より多く聞いていて、そのうちこの割合より多くが音楽だったら、覚える
const COVERED: f64 = 0.93;
const MUSICAL: f64 = 0.7;
/// 終わりまでこの長さ（秒）になったら、まとめる
const NEAR_END: f64 = 4.0;
/// 覚えた曲と同じ音源とみなす、長さの違い（秒）
const SAME_LENGTH: f64 = 2.0;

/// 区切りとみなす、特徴の入れ替わりの大きさ（この曲でいちばん大きい所を 1 とする）と、区切りどうしの最短の長さ（`SLOT` の数）
const CHANGE: f64 = 0.13;
const APART: usize = 8;
/// 大きさ・低音・明るさがそろって変わる所も、区切りにする
const SHIFT: f64 = 1.8;
/// 同じ場面とみなす和音の並びの似かた（-1〜1）と、比べる長さ・ずらす幅（`SLOT` の数）
const ALIKE: f64 = 0.62;
const WINDOW: usize = 32;
const SLIDE: isize = 3;
/// サビとみなすのに、いちばん強い区切りから、これだけ下までの強さ
const STRONG: f64 = 0.15;
/// まん中がこれより前（秒）の区切りは、前奏とみなす
const OPENING: f64 = 30.0;
/// サビの合計が、曲のこの割合からはずれたら、見分けられなかったとみなす
const SHARE: (f64, f64) = (0.08, 0.7);
/// サビの高さ（1 番め〜最後）と、ほかの場面の高さ（いちばん弱い所〜強い所）。`actor/song-level.ts` と合わせる
const CHORUS: (f64, f64) = (0.8, 0.96);
const OTHER: (f64, f64) = (0.2, 0.66);
/// これだけ強さが違う区切りの境目では、一気に変える（強さは 0〜1）
const SUDDEN: f64 = 0.22;

/// 0.5 秒分の特徴：帯ごとの強さ・12 の音の強さ・低音・全体の大きさ（大きさは対数）
type Row = [f64; ROW];
const BASS_AT: usize = TONES + 12;
const LOUD_AT: usize = BASS_AT + 1;
const ROW: usize = LOUD_AT + 1;

/// 区切り 1 つ
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Part {
    /// 始まり（秒）
    pub at: f64,
    /// 高さ（0〜1）
    pub height: f64,
    /// 何番めのサビか。サビでなければ 0
    pub chorus: u32,
    /// 始まりで、一気に変わるか
    pub sudden: bool,
}

/// 1 曲の区切り
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    /// 曲の長さ（秒）。長さの違う音源（ライブ版など）では使わない
    pub length: f64,
    pub parts: Vec<Part>,
}

/// 体に送る、いまの区切りと次の区切り
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Ahead {
    pub height: f64,
    pub chorus: u32,
    /// いまの区切りに入ってからの長さ（秒）
    pub since: f64,
    /// いまの区切りの始まりで、一気に変わったか
    pub sudden: bool,
    pub next: Option<Next>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Next {
    pub height: f64,
    pub chorus: u32,
    /// 次の区切りまでの長さ（秒）
    pub wait: f64,
    pub sudden: bool,
}

impl Plan {
    /// 長さ `length` 秒の曲の `position` 秒目が、どの区切りか。別の音源らしければ None
    pub fn at(&self, position: f64, length: Option<f64>) -> Option<Ahead> {
        if (length? - self.length).abs() > SAME_LENGTH {
            return None;
        }
        let i = self.parts.iter().rposition(|p| p.at <= position)?;
        let now = self.parts[i];
        let next = self.parts.get(i + 1).map(|p| Next { height: p.height, chorus: p.chorus, wait: p.at - position, sudden: p.sudden });
        Some(Ahead { height: now.height, chorus: now.chorus, since: position - now.at, sudden: now.sudden, next })
    }
}

#[derive(Clone)]
struct Slot {
    side: Row,
    mid: Row,
    n: f64,
    music: bool,
}

/// 聞いている曲の特徴を、再生位置ごとに置いておく
#[derive(Default)]
pub struct Notes {
    song: Option<(String, String)>,
    length: f64,
    /// いま鳴っているのが、曲の何秒目か。分からない・覚えなくてよいあいだは None
    position: Option<f64>,
    music: bool,
    slots: Vec<Option<Slot>>,
    /// この曲は、もうまとめた
    done: bool,
    /// 何回めに聞く曲か（`MusicPayload::round`）と、その回では集めないか（忘れてと言われた）
    round: u32,
    stopped: bool,
    rate: f64,
    window: Vec<f64>,
    ring: Vec<(f64, f64)>,
    at: usize,
    filled: usize,
    wait: f64,
}

impl Notes {
    /// いま聞いている曲と、その何秒目か。`music` は、音楽だと聞き分けているか。`round` は、何回めに聞く曲か。終わりまで聞いたら、集めた特徴を返す（1 回だけ）
    pub fn place(&mut self, song: Option<(&str, &str)>, position: Option<f64>, length: Option<f64>, music: bool, round: u32) -> Option<Heard> {
        // はじめから聞き直したら、まとめ終えた曲・忘れた曲も、また集める
        if self.round != round {
            self.round = round;
            self.stopped = false;
            if self.done {
                self.song = None;
            }
        }
        let length = length.filter(|l| (LENGTH.0..=LENGTH.1).contains(l));
        let (Some(song), Some(position), Some(length)) = (song.filter(|_| !self.stopped), position, length) else {
            self.position = None;
            return None;
        };
        let same = self.song.as_ref().is_some_and(|(title, artist)| (title.as_str(), artist.as_str()) == song) && (self.length - length).abs() <= SAME_LENGTH;
        if !same {
            self.song = Some((song.0.to_string(), song.1.to_string()));
            self.length = length;
            self.slots = vec![None; (length / SLOT) as usize];
            self.done = false;
        }
        self.music = music;
        self.position = (!self.done).then_some(position);
        if self.done || length - position > NEAR_END {
            return None;
        }
        let heard: Vec<&Slot> = self.slots.iter().flatten().collect();
        let share = heard.len() as f64 / self.slots.len() as f64;
        let musical = heard.iter().filter(|s| s.music).count() as f64 / heard.len().max(1) as f64;
        // 終わりの NEAR_END 秒は、まだ聞いていない
        if share < COVERED * (1.0 - NEAR_END / length) || musical < MUSICAL {
            return None;
        }
        self.done = true;
        self.position = None;
        let slots = std::mem::take(&mut self.slots);
        Some(Heard { title: song.0.to_string(), artist: song.1.to_string(), length, slots })
    }

    /// 集めている曲（曲名, アーティスト名）
    pub fn song(&self) -> Option<(&str, &str)> {
        self.song.as_ref().map(|(title, artist)| (title.as_str(), artist.as_str()))
    }

    /// 集めたものを捨てて、はじめから聞き直すまで集めない（「忘れて」と言われた）
    pub fn forget(&mut self) {
        self.stopped = true;
        self.position = None;
        self.song = None;
        self.slots = Vec::new();
    }

    /// 波形が途切れた
    pub fn lost(&mut self) {
        self.filled = 0;
    }

    /// 1 サンプルの、左と右を入れる
    pub fn sample(&mut self, rate: f64, left: f64, right: f64) {
        let Some(position) = self.position else {
            self.filled = 0;
            return;
        };
        if self.rate != rate {
            self.rate = rate;
            self.window = (0..SIZE).map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / SIZE as f64).cos()).collect();
            self.ring = vec![(0.0, 0.0); SIZE];
            self.filled = 0;
        }
        let finite = left.is_finite() && right.is_finite();
        self.ring[self.at] = if finite { ((left - right) / 2.0, (left + right) / 2.0) } else { (0.0, 0.0) };
        self.at = (self.at + 1) % SIZE;
        self.filled += 1;
        self.wait -= 1.0;
        if self.wait <= 0.0 && self.filled >= SIZE {
            self.wait = rate / FPS;
            // 見ている長さのまん中が、曲のどこか
            self.frame((position - SIZE as f64 / rate / 2.0).max(0.0));
        }
    }

    fn frame(&mut self, position: f64) {
        let index = (position / SLOT) as usize;
        if index >= self.slots.len() {
            return;
        }
        // 左右で違う成分を実部、同じ成分を虚部に入れて、1 回で両方を出す
        let (mut re, mut im): (Vec<f64>, Vec<f64>) = (0..SIZE).map(|i| (self.ring[(self.at + i) % SIZE], self.window[i])).map(|((s, m), w)| (s * w, m * w)).unzip();
        fft(&mut re, &mut im);
        let (mut side, mut mid) = (vec![0.0; SIZE / 2], vec![0.0; SIZE / 2]);
        for k in 1..SIZE / 2 {
            let (x, y, u, v) = (re[k], im[k], re[SIZE - k], im[SIZE - k]);
            side[k] = ((x + u) / 2.0).powi(2) + ((y - v) / 2.0).powi(2);
            mid[k] = ((y + v) / 2.0).powi(2) + ((u - x) / 2.0).powi(2);
        }
        let bin = self.rate / SIZE as f64;
        // 低音は、ふつう左右の真ん中に置かれる
        let bass = power(&mid, bin, BASS);
        let (side, mid) = (row(&side, bin, bass), row(&mid, bin, bass));
        let slot = self.slots[index].get_or_insert(Slot { side: [0.0; ROW], mid: [0.0; ROW], n: 0.0, music: false });
        for (kept, new) in [(&mut slot.side, side), (&mut slot.mid, mid)] {
            kept.iter_mut().zip(new).for_each(|(k, v)| *k += v);
        }
        slot.n += 1.0;
        slot.music |= self.music;
    }
}

fn power(power: &[f64], bin: f64, (from, to): (f64, f64)) -> f64 {
    let end = ((to / bin).ceil() as usize).min(power.len());
    power[((from / bin).ceil() as usize).min(end)..end].iter().sum()
}

fn row(spectrum: &[f64], bin: f64, bass: f64) -> Row {
    let log = |p: f64| (p + 1e-7).ln();
    let mut row = [0.0; ROW];
    for (k, edge) in EDGES.windows(2).enumerate() {
        row[k] = log(power(spectrum, bin, (edge[0], edge[1])));
    }
    let end = ((CHORD.1 / bin) as usize).min(spectrum.len());
    for (k, p) in spectrum.iter().enumerate().take(end).skip((CHORD.0 / bin).ceil() as usize) {
        let note = 69.0 + 12.0 * (k as f64 * bin / 440.0).log2();
        row[TONES + (note.round() as i64).rem_euclid(12) as usize] += p.sqrt();
    }
    row[BASS_AT] = log(bass);
    row[LOUD_AT] = log(power(spectrum, bin, (EDGES[0], EDGES[TONES])));
    row
}

/// 終わりまで聞いた曲の特徴
pub struct Heard {
    pub title: String,
    pub artist: String,
    length: f64,
    slots: Vec<Option<Slot>>,
}

impl Heard {
    /// 区切りを出す。少し時間がかかるので、音を聞いているスレッドでは呼ばない。はっきりしなければ None
    pub fn plan(self) -> Option<Plan> {
        // 左右に分かれた曲では、歌の入らない、左右で違う成分で見る
        let loud = |pick: fn(&Slot) -> &Row| self.slots.iter().flatten().map(|s| pick(s)[LOUD_AT] / s.n).sum::<f64>();
        let count = self.slots.iter().flatten().count() as f64;
        let apart = loud(|s| &s.side) - loud(|s| &s.mid) > MONO.ln() * count;
        let mut rows: Vec<Row> = Vec::new();
        // 聞けなかった所は、前と同じとみなす
        let first = self.slots.iter().position(Option::is_some)?;
        for slot in &self.slots {
            let row = match slot {
                Some(s) => (if apart { &s.side } else { &s.mid }).map(|v| v / s.n),
                None => match rows.last() {
                    Some(before) => *before,
                    None => self.slots[first].as_ref().map(|s| (if apart { &s.side } else { &s.mid }).map(|v| v / s.n))?,
                },
            };
            rows.push(row);
        }
        Some(Plan { length: self.length, parts: parts(&rows)? })
    }
}

fn mean(values: impl IntoIterator<Item = f64>) -> f64 {
    let (sum, n) = values.into_iter().fold((0.0, 0.0), |(s, n), v| (s + v, n + 1.0));
    if n > 0.0 { sum / n } else { 0.0 }
}

/// 小さいほうから `k`（0〜1）の順位の値
fn ranked(values: &[f64], k: f64) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted[(k * (sorted.len() - 1) as f64) as usize]
}

/// この曲の弱い所を 0、強い所を 1 にする
fn scaled(values: &[f64]) -> Vec<f64> {
    let (low, high) = (ranked(values, 0.05), ranked(values, 0.95));
    values.iter().map(|v| ((v - low) / (high - low).max(1e-6)).clamp(0.0, 1.0)).collect()
}

/// 前後 `reach` のあいだで、まとまりがどれだけ入れ替わるか（いちばん大きい所を 1 とする）
fn novelty(rows: &[Vec<f64>], reach: isize) -> Vec<f64> {
    let n = rows.len() as isize;
    let apart = |a: isize, b: isize| rows[a as usize].iter().zip(&rows[b as usize]).map(|(x, y)| (x - y).powi(2)).sum::<f64>();
    // 近い 2 コマの違いは、何度も使う
    let near: Vec<Vec<f64>> = (0..n).map(|a| (a..n.min(a + 2 * reach)).map(|b| apart(a, b)).collect()).collect();
    let mut found: Vec<f64> = (0..n)
        .map(|i| {
            let (mut within, mut across) = ((0.0, 0.0), (0.0, 0.0));
            for p in -reach..reach {
                for q in p + 1..reach {
                    let (a, b) = (i + p, i + q);
                    if a < 0 || b >= n {
                        continue;
                    }
                    let weight = (-((p * p + q * q) as f64) / (reach * reach) as f64).exp();
                    let sum = if (p < 0) == (q < 0) { &mut within } else { &mut across };
                    sum.0 += weight * near[a as usize][(b - a) as usize];
                    sum.1 += weight;
                }
            }
            if across.1 > 0.0 { across.0 / across.1 - within.0 / f64::max(within.1, 1.0) } else { 0.0 }
        })
        .collect();
    let top = found.iter().copied().fold(1e-9, f64::max);
    found.iter_mut().for_each(|v| *v /= top);
    found
}

/// `i` が、前後 `reach` のあいだでいちばん大きいか（同じ大きさなら、先のもの）
fn is_peak(values: &[f64], i: usize, reach: usize) -> bool {
    let (from, to) = (i.saturating_sub(reach), (i + reach + 1).min(values.len()));
    (from..to).all(|j| values[j] < values[i] || (values[j] == values[i] && j >= i))
}

/// 区切り（`SLOT` の番号。0 から始まる）
fn cuts(rows: &[Row], measures: [&[f64]; 3]) -> Vec<usize> {
    let n = rows.len();
    // 音色と低音を、この曲の中でのばらつきでそろえる
    let column = |k: usize, weight: f64| {
        let centre = mean(rows.iter().map(|r| r[k]));
        let spread = mean(rows.iter().map(|r| (r[k] - centre).powi(2))).sqrt().max(1e-6);
        rows.iter().map(|r| ((r[k] - centre) / spread).clamp(-2.5, 2.5) * weight).collect::<Vec<_>>()
    };
    let columns: Vec<Vec<f64>> = (0..TONES).map(|k| column(k, 1.0 / (TONES as f64).sqrt())).chain([column(BASS_AT, 0.6)]).collect();
    let sound: Vec<Vec<f64>> = (0..n).map(|i| columns.iter().map(|c| c[i]).collect()).collect();
    let chord: Vec<Vec<f64>> = rows.iter().map(|r| unit(&r[TONES..BASS_AT])).collect();
    let (wide, close, harmony) = (novelty(&sound, 16), novelty(&sound, 8), novelty(&chord, 16));
    let change: Vec<f64> = (0..n).map(|i| 0.6 * wide[i] + 0.25 * close[i] + 0.15 * harmony[i]).collect();
    let mut found = vec![0];
    found.extend((APART..n - APART).filter(|&i| change[i] > CHANGE && is_peak(&change, i, APART)));
    let shift: Vec<f64> = (0..n)
        .map(|i| {
            if i < APART || i + APART > n {
                return 0.0;
            }
            let score = |m: &[f64]| {
                let (a, b) = (&m[i - APART..i], &m[i..i + APART]);
                let (x, y) = (mean(a.iter().copied()), mean(b.iter().copied()));
                let ragged = mean(a.iter().map(|v| (v - x).powi(2))) + mean(b.iter().map(|v| (v - y).powi(2)));
                (x - y).powi(2) / (ragged + 0.02)
            };
            measures.iter().map(|m| score(m)).sum::<f64>().sqrt()
        })
        .collect();
    for i in APART..n - APART {
        if shift[i] > SHIFT && is_peak(&shift, i, APART) && found.iter().all(|c| c.abs_diff(i) >= APART) {
            found.push(i);
        }
    }
    found.sort_unstable();
    found
}

/// 長さを 1 にそろえる
fn unit(values: &[f64]) -> Vec<f64> {
    let size = values.iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-9);
    values.iter().map(|v| v / size).collect()
}

/// 和音の並び。曲全体の平均を引いてあるので、同じ調の別の場面とも見分けられる
struct Chords(Vec<Vec<f64>>);

impl Chords {
    fn new(rows: &[Row]) -> Self {
        let plain: Vec<Vec<f64>> = rows.iter().map(|r| unit(&r[TONES..BASS_AT])).collect();
        let usual: Vec<f64> = (0..12).map(|k| mean(plain.iter().map(|c| c[k]))).collect();
        Self(plain.iter().map(|c| unit(&c.iter().zip(&usual).map(|(v, u)| v - u).collect::<Vec<_>>())).collect())
    }

    /// `a` からと `b` からの並びが、`off` ずらしたときにどれだけ似ているか（-1〜1）。長さが足りなければ None
    fn slid(&self, a: usize, b: usize, off: isize) -> Option<f64> {
        let pairs = (0..WINDOW).filter_map(|k| {
            let b = usize::try_from((b + k) as isize + off).ok()?;
            Some(self.0.get(a + k)?.iter().zip(self.0.get(b)?).map(|(x, y)| x * y).sum::<f64>())
        });
        let (sum, n) = pairs.fold((0.0, 0), |(s, n), v| (s + v, n + 1));
        (n * 5 > WINDOW * 4).then(|| sum / n as f64)
    }

    fn alike(&self, a: usize, b: usize) -> f64 {
        (-SLIDE..=SLIDE).filter_map(|off| self.slid(a, b, off)).fold(-1.0, f64::max)
    }
}

/// サビ（始まりと終わり。`SLOT` の番号）。くり返す強い所がなければ空
fn choruses(rows: &[Row], strength: &[f64], cuts: &[usize]) -> Vec<(usize, usize)> {
    let n = rows.len();
    let chords = Chords::new(rows);
    let end = |i: usize| cuts.get(i + 1).copied().unwrap_or(n);
    let len = |i: usize| (end(i) - cuts[i]) as f64;
    let strong = |from: usize, to: usize| mean(strength[from..to].iter().copied());
    let height: Vec<f64> = (0..cuts.len()).map(|i| strong(cuts[i], end(i))).collect();
    // 似た区切りを、似ている順にまとめる
    let alike: Vec<Vec<f64>> = cuts.iter().map(|&a| cuts.iter().map(|&b| chords.alike(a, b)).collect()).collect();
    let mut groups: Vec<Vec<usize>> = (0..cuts.len()).map(|i| vec![i]).collect();
    loop {
        let mut best = (ALIKE, 0, 0);
        for j in 1..groups.len() {
            for i in 0..j {
                let score = mean(groups[i].iter().flat_map(|&x| groups[j].iter().map(move |&y| (x, y))).map(|(x, y)| alike[x][y]));
                if score > best.0 {
                    best = (score, i, j);
                }
            }
        }
        if best.2 == 0 {
            break;
        }
        let taken = groups.remove(best.2);
        groups[best.1].extend(taken);
    }
    let Some(top) = (0..cuts.len()).filter(|&i| len(i) >= 12.0).map(|i| height[i]).reduce(f64::max) else { return Vec::new() };
    let opening = |from: usize, to: usize| (from + to) as f64 / 2.0 * SLOT < OPENING;
    // 前奏と、まとまりの中で弱い所は、サビに入れない
    let kept = |group: &Vec<usize>| -> Vec<usize> { group.iter().copied().filter(|&i| !opening(cuts[i], end(i)) && height[i] >= top - STRONG * 2.0).collect() };
    let weigh = |group: &[usize], power: i32| group.iter().map(|&i| height[i].powi(power) * len(i)).sum::<f64>();
    let chosen = groups
        .iter()
        .filter(|g| g.len() > 1)
        .map(kept)
        .filter(|g| !g.is_empty() && weigh(g, 1) / weigh(g, 0) >= top - STRONG)
        .max_by(|a, b| weigh(a, 2).total_cmp(&weigh(b, 2)));
    let Some(mut chosen) = chosen else { return Vec::new() };
    chosen.sort_unstable();
    let mut found: Vec<(usize, usize)> = Vec::new();
    for i in chosen {
        match found.last_mut() {
            Some(last) if last.1 == cuts[i] => last.1 = end(i),
            _ => found.push((cuts[i], end(i))),
        }
    }
    // サビの始まりと同じ和音の並びを、曲の中からずらしながら探す（区切りを見つけそこねたサビも拾う）
    let starts: Vec<usize> = found.iter().map(|f| f.0).collect();
    let score: Vec<f64> = (0..n).map(|t| mean(starts.iter().map(|&s| chords.slid(s, t, 0).unwrap_or(-1.0)))).collect();
    let usual = ranked(&found.iter().map(|f| (f.1 - f.0) as f64).collect::<Vec<_>>(), 0.5) as usize;
    let least = mean(found.iter().map(|f| strong(f.0, f.1))) - STRONG;
    for t in 0..n {
        if score[t] < ALIKE || !is_peak(&score, t, WINDOW / 2) {
            continue;
        }
        // 近くに区切りがあれば、そこで終わる
        let to = (t + usual).min(n);
        let to = cuts.iter().copied().filter(|c| c.abs_diff(to) <= APART && *c > t).min_by_key(|c| c.abs_diff(to)).unwrap_or(to);
        let to = found.iter().map(|f| f.0).filter(|&f| f > t).fold(to, usize::min);
        if to >= t + APART && !opening(t, to) && strong(t, to) >= least && found.iter().all(|f| to <= f.0 || t >= f.1) {
            found.push((t, to));
        }
    }
    found.sort_unstable();
    found
}

/// 特徴から、区切りと高さを出す
fn parts(rows: &[Row]) -> Option<Vec<Part>> {
    let n = rows.len();
    if (n as f64) * SLOT < LENGTH.0 - 1.0 {
        return None;
    }
    let column = |pick: &dyn Fn(&Row) -> f64| scaled(&rows.iter().map(pick).collect::<Vec<_>>());
    let loud = column(&|r| r[LOUD_AT]);
    let bass = column(&|r| r[BASS_AT]);
    let bright = column(&|r| mean(r[DARK..TONES].iter().copied()) - mean(r[..DARK].iter().copied()));
    let strength: Vec<f64> = (0..n).map(|i| 0.5 * loud[i] + 0.2 * bass[i] + 0.3 * bright[i]).collect();
    let cuts = cuts(rows, [&loud, &bass, &bright]);
    let found = choruses(rows, &strength, &cuts);
    let share = found.iter().map(|f| f.1 - f.0).sum::<usize>() as f64 / n as f64;
    if !(SHARE.0..=SHARE.1).contains(&share) {
        return None;
    }
    // ほかの区切りは、サビの中に入ったものを除き、サビの始まり・終わりを足す
    let mut starts: Vec<usize> = cuts.into_iter().filter(|&c| found.iter().all(|f| c + APART / 2 <= f.0 || c >= f.1 + APART / 2)).collect();
    starts.extend(found.iter().flat_map(|f| [f.0, f.1]).filter(|&c| c < n));
    starts.sort_unstable();
    starts.dedup();
    let last = found.len();
    let mut parts: Vec<Part> = Vec::new();
    for (i, &from) in starts.iter().enumerate() {
        let to = starts.get(i + 1).copied().unwrap_or(n);
        let strong = mean(strength[from..to].iter().copied());
        let chorus = found.iter().position(|f| f.0 == from).map_or(0, |k| k + 1);
        let height = match chorus {
            0 => OTHER.0 + (OTHER.1 - OTHER.0) * strong,
            _ if last == 1 => (CHORUS.0 + CHORUS.1) / 2.0,
            k => CHORUS.0 + (CHORUS.1 - CHORUS.0) * (k - 1) as f64 / (last - 1) as f64,
        };
        let jump = mean(strength[from..(from + 3).min(to)].iter().copied()) - mean(strength[from.saturating_sub(3)..from].iter().copied());
        let round = |v: f64| (v * 100.0).round() / 100.0;
        parts.push(Part { at: from as f64 * SLOT, height: round(height), chorus: chorus as u32, sudden: from > 0 && jump.abs() > SUDDEN });
    }
    Some(parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 16_000.0;
    /// 前奏・A メロ・サビ・A メロ・サビ・間奏・サビ・終わり（始まりの秒・和音の並び・強さ）
    const SONG: [(f64, usize, f64); 8] = [(0.0, 2, 0.3), (12.0, 0, 0.25), (40.0, 1, 1.0), (64.0, 0, 0.3), (92.0, 1, 1.0), (116.0, 2, 0.2), (132.0, 1, 1.0), (156.0, 2, 0.15)];
    const LENGTH: f64 = 168.0;
    /// 場面ごとの、2 秒ずつの和音（A からの半音の数）
    const CHORDS: [[f64; 4]; 3] = [[0.0, 5.0, 3.0, 7.0], [8.0, 10.0, 0.0, 2.0], [1.0, 6.0, 11.0, 4.0]];

    fn sound(t: f64, stereo: bool) -> (f64, f64) {
        let (from, chord, strong) = *SONG.iter().rfind(|s| s.0 <= t).unwrap();
        let root = 220.0 * 2f64.powf(CHORDS[chord][((t - from) / 2.0) as usize % 4] / 12.0);
        let wave = |hz: f64| (t * hz * std::f64::consts::TAU).sin();
        let pad = 0.1 * strong * (wave(root) + wave(root * 1.5) + strong * wave(root * 12.0));
        let kick = 0.2 * strong * wave(60.0);
        if stereo { (kick + pad, kick - pad) } else { (kick + pad, kick + pad) }
    }

    /// `from` 秒から `to` 秒まで聞く
    fn listen(notes: &mut Notes, from: f64, to: f64, music: bool, stereo: bool) -> Option<Heard> {
        listen_in(notes, 0, from, to, music, stereo)
    }

    fn listen_in(notes: &mut Notes, round: u32, from: f64, to: f64, music: bool, stereo: bool) -> Option<Heard> {
        let mut got = None;
        for step in 0..((to - from) * 100.0) as usize {
            let at = from + step as f64 / 100.0;
            got = got.or(notes.place(Some(("曲", "だれか")), Some(at), Some(LENGTH), music, round));
            for i in 0..(RATE / 100.0) as usize {
                let (l, r) = sound(at + i as f64 / RATE, stereo);
                notes.sample(RATE, l, r);
            }
        }
        got
    }

    #[test]
    fn a_song_heard_once_gives_its_choruses_each_higher_than_the_last() {
        for stereo in [true, false] {
            let plan = listen(&mut Notes::default(), 0.0, LENGTH, true, stereo).expect("終わりまで聞いた").plan().expect("区切り");
            let chorus: Vec<&Part> = plan.parts.iter().filter(|p| p.chorus > 0).collect();
            assert_eq!(chorus.len(), 3, "{plan:?}");
            for (part, at) in chorus.iter().zip([40.0, 92.0, 132.0]) {
                assert!((part.at - at).abs() <= 1.5, "{plan:?}");
            }
            assert!(chorus.windows(2).all(|w| w[0].height < w[1].height));
            assert!(plan.parts.iter().all(|p| p.chorus > 0 || p.height <= OTHER.1), "サビのほかは、サビより低い");
        }
    }

    #[test]
    fn only_a_whole_song_that_is_music_is_kept() {
        let mut notes = Notes::default();
        assert!(listen(&mut notes, 60.0, LENGTH, true, true).is_none(), "途中から");
        // 続けて、はじめから聞き直すと、足りないところが埋まる
        assert!(listen(&mut notes, 0.0, 60.0, true, true).is_none());
        assert!(listen(&mut notes, 160.0, LENGTH, true, true).is_some());
        assert!(listen(&mut Notes::default(), 0.0, LENGTH, false, true).is_none(), "話し声など");
        let mut notes = Notes::default();
        listen(&mut notes, 0.0, 5.0, true, true);
        notes.forget();
        assert!(listen(&mut notes, 5.0, LENGTH, true, true).is_none(), "忘れてと言われたら、その回では集めない");
        assert!(listen_in(&mut notes, 1, 0.0, LENGTH, true, true).is_some(), "はじめから聞き直したら、また集める");
        assert!(listen_in(&mut notes, 1, 160.0, LENGTH, true, true).is_none(), "まとめるのは 1 回だけ");
        assert!(listen_in(&mut notes, 2, 0.0, LENGTH, true, true).is_some());
    }

    #[test]
    fn a_song_that_never_changes_gives_nothing() {
        let rows = vec![[1.0; ROW]; 400];
        assert_eq!(parts(&rows), None);
    }

    #[test]
    fn tells_what_comes_next_only_for_the_same_recording() {
        let part = |at, height, chorus| Part { at, height, chorus, sudden: true };
        let plan = Plan { length: 200.0, parts: vec![part(0.0, 0.3, 0), part(50.0, 0.8, 1)] };
        let ahead = plan.at(48.0, Some(201.0)).unwrap();
        assert_eq!((ahead.height, ahead.chorus, ahead.since), (0.3, 0, 48.0));
        assert_eq!(ahead.next, Some(Next { height: 0.8, chorus: 1, wait: 2.0, sudden: true }));
        assert_eq!(plan.at(60.0, Some(200.0)).unwrap().next, None);
        assert_eq!(plan.at(48.0, Some(230.0)), None);
        assert_eq!(plan.at(48.0, None), None);
    }
}
