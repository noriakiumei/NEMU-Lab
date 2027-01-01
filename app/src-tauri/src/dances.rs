//! 覚えた踊り（決定 052）：1 つの踊りを、ドキュメント\NEMU\dances\<id>.json に残す。
//!
//! - 動画や動きの記録から踊りを覚えるのは画面側（`app/src/dance/`）。ここは、置く・読む・消すのと、曲に合う踊りを選ぶだけ
//! - 踊りの中身（動きの値）が正しいかは、画面側の `parseDance` が確かめる。ここでは、id・大きさ・曲だけを見る
//! - 曲名はフロントエンドの体に送らない。この曲で踊ると決めてある踊りの id だけを、`music` が送る

pub mod find;
pub mod notes;
pub mod practice;
pub mod watch;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter};

/// 踊り 1 つの大きさの上限（バイト。骨ごとの動きが 1 曲ぶん入る大きさ）と、置いておく数の上限
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_DANCES: usize = 200;
/// 踊りの布（前もって計算した服の動き）1 つの大きさの上限（バイト）
const MAX_CLOTH: u64 = 16 * 1024 * 1024;
/// サビの始まりの何秒前から、そのサビで数えるか（`actor/groove.ts` の CHORUS_LEAD と合わせる）
const CHORUS_LEAD: f64 = 1.0;
/// 音で見つけたサビの始まりが、もう書いてある始まりからこの秒数より近ければ、同じサビとみなして書き足さない
const CHORUS_SAME: f64 = 5.0;
/// サビの始まりどうしがこの秒数より近ければ、同じ番のサビの中のくり返しとみなす（何番めのサビかを数えるとき）
const CHORUS_REPEAT: f64 = 30.0;
/// 1 つの曲に書くサビの始まりの数の上限
const MAX_CHORUSES: usize = 8;
/// 動画の音の長さの上限（サンプル数。16 kHz で 62 秒）
const MAX_SOUND: usize = 16_000 * 62;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Song {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    /// NEMU. が自分で選んだ（使う人が選んだのではない）。「チャットの記録を消す」で消す
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own: bool,
    /// 踊るところ（`hype` サビだけ・`some` 一部だけ）。なければフル。意味は `dance/dance.ts` の `DancePart`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
    /// サビの始まり（曲の何秒目か。使う人が書く。踊りにサビの音の特徴があれば、聞き分けて見つけたものも足す）。空なら、音の大きさでサビを見分ける
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub at: Vec<f64>,
    /// サビごとの踊り方（1 番めのサビから順に `upper` 上半身だけ・`full` 全身）。足りない分は、終わりのものを続ける
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "styles")]
    pub each: Vec<String>,
}

/// サビごとの踊り方を読む。手で書いた形が違っても、踊りのファイルごと読めなくしない（どのサビも全身にする）
fn styles<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Vec<String>, D::Error> {
    Ok(serde_json::from_value(Value::deserialize(from)?).unwrap_or_default())
}

impl Song {
    /// NEMU. が、テンポが近いというだけで付けた曲（「踊りを覚える」。`practice.rs` の `learn_song`）。
    /// その曲の振り付けを見て覚えた・音で同じ曲だと分かったら、そちらの踊りへ移してよい
    pub fn guessed(&self) -> bool {
        self.own && self.part.is_none()
    }

    fn same(&self, other: &Song) -> bool {
        self.title == other.title && self.artist == other.artist
    }

    /// 曲の `position` 秒目が、いちばん近いサビの始まりから何秒たったところか（始まる前は負）。サビの始まりか、いまの場所が分からなければ None
    pub fn since_chorus(&self, position: Option<f64>) -> Option<f64> {
        let now = position.filter(|_| self.part.as_deref() == Some("hype"))?;
        let passed = self.at.iter().copied().filter(|at| *at <= now + CHORUS_LEAD).reduce(f64::max);
        passed.or_else(|| self.at.iter().copied().reduce(f64::min)).map(|at| now - at)
    }

    /// 始まりから `since` 秒たった（始まる前は負）サビを、上半身だけで踊るか。何番めのサビかは、曲の中でその前にあるサビの数で決める。
    /// 続けてくり返すサビ（`CHORUS_REPEAT`）は、まとめて 1 つと数える。まだ書いていないサビでも、音で聞き分けた時刻から数えられる。
    /// いまの場所が分からなければ、全身で踊る
    pub fn upper(&self, position: Option<f64>, since: Option<f64>) -> bool {
        let (Some(now), Some(since)) = (position, since) else { return false };
        let start = now - since;
        let mut starts: Vec<f64> = self.at.iter().copied().filter(|at| *at < start - CHORUS_SAME).collect();
        starts.sort_by(f64::total_cmp);
        starts.push(start);
        let before = starts.windows(2).filter(|pair| pair[1] - pair[0] >= CHORUS_REPEAT).count();
        self.each.get(before).or(self.each.last()).is_some_and(|style| style == "upper")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Dance {
    pub id: String,
    /// この曲が流れたら踊る
    #[serde(default)]
    pub songs: Vec<Song>,
    /// 名前・テンポ・動きの値など。画面側が決める
    #[serde(flatten)]
    rest: Map<String, Value>,
}

static DANCES: Mutex<Option<Vec<Dance>>> = Mutex::new(None);

fn folder() -> PathBuf {
    crate::folder::root().join("dances")
}

/// ファイルの名前にしてよい id か（フォルダの外を指させない）
fn valid(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// フォルダの踊りを、名前の順に読む。読めないファイルは飛ばす（消さない）
fn read(dir: &Path) -> Vec<Dance> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "json")).collect();
    paths.sort();
    let mut dances = Vec::new();
    for path in paths.into_iter().take(MAX_DANCES) {
        if !std::fs::metadata(&path).is_ok_and(|m| m.len() <= MAX_BYTES) {
            continue;
        }
        let dance = std::fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Dance>(&text).ok());
        // 名前と id が違うファイルは、直す・消すときに別のファイルを触ってしまうので使わない
        match dance.filter(|d| valid(&d.id) && path.file_stem().is_some_and(|s| s == d.id.as_str())) {
            Some(dance) => dances.push(dance),
            None => eprintln!("踊りのファイルを読めなかった: {}", path.display()),
        }
    }
    dances
}

fn with<T>(work: impl FnOnce(&mut Vec<Dance>) -> T) -> T {
    let mut slot = DANCES.lock().unwrap_or_else(|e| e.into_inner());
    work(slot.get_or_insert_with(|| read(&folder())))
}

/// 曲に合う踊りを選ぶ
fn pick(dances: &[Dance], title: &str, artist: &str) -> Option<(String, Song)> {
    let (title, artist) = (crate::music::plain(title), crate::music::plain(artist));
    dances.iter().find_map(|d| d.songs.iter().find(|s| s.title == title && s.artist == artist).map(|s| (d.id.clone(), s.clone())))
}

/// この曲で踊ると決めてある踊りの id と、踊るところが入った曲
pub fn for_song(title: &str, artist: &str) -> Option<(String, Song)> {
    with(|dances| pick(dances, title, artist))
}

/// 踊りと一緒に置いてある、サビの音の特徴（決定 058）。なければ・読めなければ None
pub fn sound_for(id: &str) -> Option<crate::music::print::Sound> {
    let sound = with(|dances| dances.iter().find(|d| d.id == id).and_then(|d| d.rest.get("sound").cloned()))?;
    serde_json::from_value::<crate::music::print::Sound>(sound).ok().filter(crate::music::print::Sound::valid)
}

/// 曲にサビの始まり（`at` 秒目）を書き足す。近くにもう書いてあれば、足さない
fn add_chorus(dance: &mut Dance, title: &str, artist: &str, at: f64) -> bool {
    let Some(song) = dance.songs.iter_mut().find(|s| s.title == title && s.artist == artist) else { return false };
    if !(at.is_finite() && at >= 0.0) || song.at.len() >= MAX_CHORUSES || song.at.iter().any(|a| (a - at).abs() < CHORUS_SAME) {
        return false;
    }
    song.at.push((at * 10.0).round() / 10.0);
    song.at.sort_by(f64::total_cmp);
    true
}

/// 音で聞き分けて見つけたサビの始まりを、その踊りのその曲に書き足す。足したら、その踊りの番号を返す
fn keep_chorus(dances: &mut [Dance], found: &crate::music::print::Found) -> Option<usize> {
    let index = dances.iter().position(|d| d.id == found.id)?;
    add_chorus(&mut dances[index], &crate::music::plain(&found.title), &crate::music::plain(&found.artist), found.at).then_some(index)
}

/// サビの始まりを、音で聞き分けて見つけた。次からは、サビの頭から踊れるように、その曲に書き足して残す
pub fn heard_chorus(app: &AppHandle, found: &crate::music::print::Found) {
    with(|dances| {
        let Some(index) = keep_chorus(dances, found) else { return };
        if let Err(e) = write(&folder(), &dances[index]) {
            eprintln!("サビの始まりを残せなかった: {e}");
        }
        tell(app, dances);
    });
}

/// 1 つの踊りに、音で聞き分けて足す曲の数の上限
const MAX_HEARD_SONGS: usize = 20;
/// 音で聞き分ける相手にする踊りの数の上限（測るスレッドを重くしない）
const MAX_GUESSED: usize = 60;
/// 曲名がこれより短い曲には、足さない（「見て覚える」の `MIN_NAME` と同じ。ありふれた短い名前に、踊りを付けない）
const MIN_HEARD_NAME: usize = 3;

/// 音の特徴を置いてある踊りの、id と音の特徴。曲名に踊りのない曲を、音だけで聞き分けるのに使う（`music/print.rs` の `Guess`）。
/// 使う人が踊りを外した曲では、聞き分けない（空を返す）
pub fn sounds_to_guess(app: &AppHandle, title: &str, artist: &str) -> Vec<(String, crate::music::print::Sound)> {
    let (title, artist) = (crate::music::plain(title), crate::music::plain(artist));
    if title.chars().count() < MIN_HEARD_NAME || !practice::hearing(app) || practice::is_declined(app, &title, &artist) {
        return Vec::new();
    }
    let sound = |d: &Dance| serde_json::from_value::<crate::music::print::Sound>(d.rest.get("sound")?.clone()).ok().filter(crate::music::print::Sound::valid);
    with(|dances| dances.iter().filter_map(|d| Some((d.id.clone(), sound(d)?))).take(MAX_GUESSED).collect())
}

/// 音で聞き分けた曲（踊り `id` の曲だと分かった、曲名に踊りのない曲）を、その踊りに「サビだけ」として足す。足したら、その踊りの番号を返す。
/// サビごとの踊り方（`each`）は、その踊りの、はじめの「サビだけ」の曲と同じにする
fn add_heard(dances: &mut [Dance], id: &str, title: &str, artist: &str) -> Option<Vec<usize>> {
    // もう踊りのある曲には、足さない。ただし、NEMU. がテンポだけで付けた曲は、音で分かった踊りへ移す
    let held = pick(dances, title, artist);
    if title.chars().count() < MIN_HEARD_NAME || held.as_ref().is_some_and(|(_, song)| !song.guessed()) {
        return None;
    }
    let index = dances.iter().position(|d| d.id == id)?;
    if dances[index].songs.len() >= MAX_HEARD_SONGS {
        return None;
    }
    let mut changed = vec![index];
    if let Some(from) = held.and_then(|(other, _)| dances.iter().position(|d| d.id == other)) {
        dances[from].songs.retain(|s| !(s.title == title && s.artist == artist));
        if from != index {
            changed.push(from);
        }
    }
    let dance = &mut dances[index];
    let each = dance.songs.iter().find(|s| s.part.as_deref() == Some("hype")).map(|s| s.each.clone()).unwrap_or_default();
    dance.songs.push(Song { title: title.into(), artist: artist.into(), own: true, part: Some("hype".into()), at: vec![], each });
    Some(changed)
}

/// 曲名に踊りのない曲が、音で、踊り `id` の曲だと分かった。次からは曲名で分かるように、その踊りに足して残す。
/// 取り違えていたら、使う人が設定でその曲を踊りから外す。外した曲は、もう聞き分けない（`sounds_to_guess`）
pub fn heard_song(app: &AppHandle, id: &str, title: &str, artist: &str) {
    let (title, artist) = (crate::music::plain(title), crate::music::plain(artist));
    if !practice::hearing(app) || practice::is_declined(app, &title, &artist) || watch::busy() {
        return;
    }
    let added = with(|dances| {
        for index in add_heard(dances, id, &title, &artist)? {
            if let Err(e) = write(&folder(), &dances[index]) {
                eprintln!("聞き分けた曲を残せなかった: {e}");
            }
        }
        tell(app, dances);
        Some(())
    });
    if added.is_some() {
        // 曲名は残さない
        practice::note(app, "流れている曲を音で聞き分けて、覚えた踊りの曲に足した");
    }
}

/// 流れている曲を、音で聞き分けて、覚えた踊りの曲に足すか（設定）
#[tauri::command(async)]
pub fn dance_hearing(app: AppHandle) -> bool {
    practice::hearing(&app)
}

#[tauri::command(async)]
pub fn dance_hearing_set(app: AppHandle, on: bool) {
    practice::set_hearing(&app, on);
}

/// `dance` を入れる（同じ id なら置きかえる）。1 つの曲で踊るのは 1 つだけなので、ほかの踊りからは同じ曲を外す。変わった踊りの id を返す
fn put(dances: &mut Vec<Dance>, dance: Dance) -> Vec<String> {
    let mut changed = vec![dance.id.clone()];
    for other in dances.iter_mut().filter(|d| d.id != dance.id) {
        let before = other.songs.len();
        other.songs.retain(|s| !dance.songs.iter().any(|x| x.same(s)));
        if other.songs.len() != before {
            changed.push(other.id.clone());
        }
    }
    match dances.iter_mut().find(|d| d.id == dance.id) {
        Some(old) => *old = dance,
        None => dances.push(dance),
    }
    changed
}

fn write(dir: &Path, dance: &Dance) -> Result<(), String> {
    let text = serde_json::to_string(dance).map_err(|e| e.to_string())?;
    if text.len() as u64 > MAX_BYTES {
        return Err("踊りが大きすぎる".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    crate::folder::write_atomic(&dir.join(format!("{}.json", dance.id)), text.as_bytes()).map_err(|e| e.to_string())
}

/// 踊りから曲を外し、変わった踊りの id を返す
fn drop_songs(dances: &mut [Dance], gone: impl Fn(&Song) -> bool) -> Vec<String> {
    let mut changed = Vec::new();
    for dance in dances {
        let before = dance.songs.len();
        dance.songs.retain(|s| !gone(s));
        if dance.songs.len() != before {
            changed.push(dance.id.clone());
        }
    }
    changed
}

fn drop_and_keep(app: &AppHandle, gone: impl Fn(&Song) -> bool) {
    with(|dances| {
        let changed = drop_songs(dances, gone);
        for dance in dances.iter().filter(|d| changed.contains(&d.id)) {
            if let Err(e) = write(&folder(), dance) {
                eprintln!("踊りから曲を外せなかった: {e}");
            }
        }
        if !changed.is_empty() {
            tell(app, dances);
        }
    });
}

fn named(song: &Song, words: &[String]) -> bool {
    let (title, artist) = (song.title.to_lowercase(), song.artist.to_lowercase());
    words.iter().map(|w| w.trim().to_lowercase()).any(|w| !w.is_empty() && (title.contains(&w) || artist.contains(&w)))
}

/// `before` にあって、いまはどの踊りにもない曲
fn lost(before: &[Dance], after: &[Dance]) -> Vec<Song> {
    let has = |song: &Song| after.iter().any(|d| d.songs.iter().any(|s| s.same(song)));
    before.iter().flat_map(|d| &d.songs).filter(|s| !has(s)).cloned().collect()
}

/// `words` をふくむ曲を、どの踊りからも外す（チャットで「〜は忘れて」）
pub fn forget(app: &AppHandle, words: &[String]) {
    drop_and_keep(app, |s| named(s, words));
}

/// NEMU. が自分で選んだ曲を、踊りから外す（「チャットの記録を消す」）。使う人が選んだ曲は残す
pub fn clear(app: &AppHandle) {
    drop_and_keep(app, |s| s.own);
}

/// 体（デスクトップの NEMU.）に、いまの踊りを知らせる。設定の画面には、変わったことだけを知らせる（読み直す）
fn tell(app: &AppHandle, dances: &[Dance]) {
    if let Err(e) = app.emit_to("main", "dances", dances) {
        eprintln!("踊りを体に知らせられなかった: {e}");
    }
    let _ = app.emit_to("settings", "dances-changed", ());
}

// ---- 画面から呼ぶコマンド ----

/// 覚えた踊りの一覧
#[tauri::command(async)]
pub fn dances_list() -> Vec<Dance> {
    with(|dances| dances.clone())
}

/// 踊りを残す（新しく覚えた・名前や曲を変えた）。替えたあとの一覧を返す
#[tauri::command(async)]
pub fn dance_save(app: AppHandle, dance: Dance) -> Result<Vec<Dance>, String> {
    if !valid(&dance.id) {
        return Err("踊りの id が正しくない".into());
    }
    let (all, lost) = with(|dances| {
        let mut next = dances.clone();
        let changed = put(&mut next, dance);
        if next.len() > MAX_DANCES {
            return Err("覚えられる踊りの数を超えた".into());
        }
        for dance in next.iter().filter(|d| changed.contains(&d.id)) {
            write(&folder(), dance)?;
        }
        let lost = lost(dances, &next);
        *dances = next;
        tell(&app, dances);
        Ok::<_, String>((dances.clone(), lost))
    })?;
    practice::declined(&app, &lost);
    Ok(all)
}

/// 踊りを忘れる。ファイルも消す。替えたあとの一覧を返す
#[tauri::command(async)]
pub fn dance_remove(app: AppHandle, id: String) -> Result<Vec<Dance>, String> {
    if !valid(&id) {
        return Err("踊りの id が正しくない".into());
    }
    let (all, lost) = with(|dances| {
        match std::fs::remove_file(folder().join(format!("{id}.json"))) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
        notes::forget(&id);
        let before = dances.clone();
        dances.retain(|d| d.id != id);
        tell(&app, dances);
        Ok((dances.clone(), lost(&before, dances)))
    })?;
    practice::declined(&app, &lost);
    Ok(all)
}

/// 踊りの布（前もって計算した服の動き）。アプリに入っていない踊りの分を、踊りと同じフォルダの `<id>.cloth.bin` から読む。なければ None
fn read_cloth(dir: &Path, id: &str) -> Option<Vec<u8>> {
    let path = dir.join(format!("{id}.cloth.bin"));
    if !valid(id) || !std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_CLOTH) {
        return None;
    }
    std::fs::read(path).ok()
}

/// 踊りの布を渡す。ないときは空
#[tauri::command(async)]
pub fn dance_cloth(id: String) -> tauri::ipc::Response {
    tauri::ipc::Response::new(read_cloth(&folder(), &id).unwrap_or_default())
}

/// 踊る曲の候補：いま流れている曲と、最近聞いた曲
#[tauri::command(async)]
pub fn dance_songs() -> Vec<Song> {
    crate::music::songs().into_iter().map(|(title, artist)| Song { title, artist, own: false, part: None, at: vec![], each: vec![] }).collect()
}

/// 動画の音（16 kHz、−1〜1）から、サビの音の特徴を作る。start は、音のはじめから、踊りのはじめの拍までの秒数。短すぎる・長すぎる音は None
#[tauri::command(async)]
pub fn dance_sound(samples: Vec<f32>, start: f64) -> Option<crate::music::print::Sound> {
    if samples.len() > MAX_SOUND || !start.is_finite() {
        return None;
    }
    Some(crate::music::print::Sound::of(&samples, start)).filter(crate::music::print::Sound::valid)
}

/// 踊ってみる（曲が流れているふりをして、1 回り踊る）
#[tauri::command]
pub fn dance_try(app: AppHandle, id: String) {
    crate::messages::send_to_body(&app, crate::messages::BodyCommand::TryDance { dance: id });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dance(id: &str, songs: &[(&str, &str)]) -> Dance {
        let songs = songs.iter().map(|(t, a)| Song { title: t.to_string(), artist: a.to_string(), own: false, part: None, at: vec![], each: vec![] }).collect();
        let mut rest = Map::new();
        rest.insert("name".into(), Value::from("踊り"));
        Dance { id: id.into(), songs, rest }
    }

    #[test]
    fn a_song_told_by_its_sound_is_added_to_that_dance() {
        let mut dances = vec![dance("watch-a", &[("動画の題名", "")]), dance("dance-b", &[("ほかの曲", "歌う人")])];
        dances[0].songs[0].part = Some("hype".into());
        dances[0].songs[0].each = vec!["upper".into(), "full".into()];
        assert_eq!(add_heard(&mut dances, "watch-a", "配信の曲", "歌う人"), Some(vec![0]));
        let added = dances[0].songs.last().unwrap();
        assert_eq!(*added, Song { title: "配信の曲".into(), artist: "歌う人".into(), own: true, part: Some("hype".into()), at: vec![], each: vec!["upper".into(), "full".into()] });
        assert_eq!(pick(&dances, "配信の曲", "歌う人").map(|(id, _)| id).as_deref(), Some("watch-a"));
        // もう踊りのある曲・名前のない曲・知らない踊りには、足さない
        assert_eq!(add_heard(&mut dances, "watch-a", "配信の曲", "歌う人"), None);
        assert_eq!(add_heard(&mut dances, "watch-a", "ほかの曲", "歌う人"), None, "ほかの踊りの曲を、取らない");
        assert_eq!(add_heard(&mut dances, "watch-a", "", ""), None);
        assert_eq!(add_heard(&mut dances, "watch-a", "曲", ""), None, "短い名前には、足さない");
        assert_eq!(add_heard(&mut dances, "watch-x", "新しい曲", ""), None);
        // NEMU. がテンポだけで付けた曲（フルで踊る・自分で選んだ）は、音で分かった踊りへ移す
        dances[1].songs.push(Song { title: "よく聞く曲".into(), artist: String::new(), own: true, part: None, at: vec![], each: vec![] });
        assert_eq!(add_heard(&mut dances, "watch-a", "よく聞く曲", ""), Some(vec![0, 1]));
        assert_eq!(pick(&dances, "よく聞く曲", "").map(|(id, song)| (id, song.part)), Some(("watch-a".to_string(), Some("hype".to_string()))));
        assert_eq!(dances[1].songs.len(), 1);
        // 足す数には上限がある
        for i in 0..MAX_HEARD_SONGS {
            add_heard(&mut dances, "watch-a", &format!("曲 {i}"), "");
        }
        assert_eq!(dances[0].songs.len(), MAX_HEARD_SONGS);
    }

    #[test]
    fn a_cloth_is_read_only_from_the_folder() {
        let dir = std::env::temp_dir().join(format!("nemu-dance-cloth-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("dance-1.cloth.bin"), [1, 2, 3]).unwrap();
        assert_eq!(read_cloth(&dir, "dance-1"), Some(vec![1, 2, 3]));
        assert_eq!(read_cloth(&dir, "dance-2"), None);
        assert_eq!(read_cloth(&dir.join("in"), "../dance-1"), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_id_never_points_outside_the_folder() {
        assert!(valid("dance-1a"));
        for bad in ["", "../a", "a/b", "a\\b", "A", "a.json", "踊り", "c:"] {
            assert!(!valid(bad), "{bad}");
        }
    }

    #[test]
    fn forgetting_drops_songs_but_moving_a_song_does_not_lose_it() {
        let before = vec![dance("a", &[("Night Song", "Who"), ("朝の歌", "")]), dance("b", &[])];
        let mut all = before.clone();
        assert_eq!(drop_songs(&mut all, |s| named(s, &[" ".into(), "night".into()])), ["a"]);
        assert_eq!(lost(&before, &all).iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), ["Night Song"]);
        // ほかの踊りに移した曲は、外したことにしない
        let mut moved = before.clone();
        put(&mut moved, dance("b", &[("朝の歌", "")]));
        assert!(lost(&before, &moved).is_empty());
        // 「チャットの記録を消す」では、NEMU. が選んだ曲だけを外す
        let mut own = before.clone();
        own[0].songs[1].own = true;
        drop_songs(&mut own, |s| s.own);
        assert_eq!(own[0].songs.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), ["Night Song"]);
    }

    #[test]
    fn a_song_belongs_to_one_dance_only() {
        let mut all = vec![dance("a", &[("夜の歌", "だれか"), ("朝の歌", "")])];
        let changed = put(&mut all, dance("b", &[("夜の歌", "だれか")]));
        assert_eq!(changed, ["b", "a"]);
        all[1].songs[0].part = Some("hype".into());
        let part = |title: &str, artist: &str| pick(&all, title, artist).map(|(id, song)| (id, song.part));
        assert_eq!(part("夜の歌", "だれか"), Some(("b".into(), Some("hype".into()))));
        assert_eq!(part("朝の歌", ""), Some(("a".into(), None)));
        assert_eq!(pick(&all, "夜の歌", "べつの人"), None);
        assert_eq!(put(&mut all, dance("a", &[])), ["a"], "同じ id は置きかえる");
        assert_eq!(all.len(), 2);
    }

    #[test]
    fn song_names_are_compared_as_they_are_kept_in_the_record() {
        // 記録では括弧を外すので、流れている曲の題名も同じ形にして比べる
        let all = vec![dance("a", &[(crate::music::plain("夜の歌（Live）").as_str(), "")])];
        assert_eq!(pick(&all, "夜の歌（Live）", "").map(|p| p.0).as_deref(), Some("a"));
    }

    #[test]
    fn a_heard_chorus_is_added_once_to_the_song_it_was_heard_in() {
        let mut d = dance("a", &[("あの曲", "歌う人"), ("別の曲", "")]);
        assert!(add_chorus(&mut d, "あの曲", "歌う人", 63.24));
        assert!(add_chorus(&mut d, "あの曲", "歌う人", 20.0));
        assert_eq!(d.songs[0].at, vec![20.0, 63.2]);
        // 同じサビ（5 秒以内）・知らない曲・おかしな値は、足さない
        assert!(!add_chorus(&mut d, "あの曲", "歌う人", 61.0));
        assert!(!add_chorus(&mut d, "知らない曲", "", 10.0));
        assert!(!add_chorus(&mut d, "あの曲", "歌う人", -3.0));
        assert!(!add_chorus(&mut d, "あの曲", "歌う人", f64::NAN));
        assert!(d.songs[1].at.is_empty());
        for k in 0..20 {
            add_chorus(&mut d, "別の曲", "", 30.0 * f64::from(k));
        }
        assert_eq!(d.songs[1].at.len(), MAX_CHORUSES);
    }

    #[test]
    fn a_heard_chorus_finds_its_dance_and_song_by_the_plain_names() {
        let found = |id: &str, title: &str, at: f64| crate::music::print::Found { id: id.into(), title: title.into(), artist: "歌う人".into(), at };
        let (title, artist) = (crate::music::plain("あの曲 (Official MV)"), crate::music::plain("歌う人"));
        let mut dances = vec![dance("a", &[("別の曲", "")]), dance("b", &[(title.as_str(), artist.as_str())])];
        assert_eq!(keep_chorus(&mut dances, &found("b", "あの曲 (Official MV)", 42.0)), Some(1));
        assert_eq!(dances[1].songs[0].at, vec![42.0]);
        // 同じサビをもう一度・知らない踊り・その踊りで踊らない曲
        assert_eq!(keep_chorus(&mut dances, &found("b", "あの曲 (Official MV)", 43.0)), None);
        assert_eq!(keep_chorus(&mut dances, &found("c", "あの曲 (Official MV)", 90.0)), None);
        assert_eq!(keep_chorus(&mut dances, &found("a", "あの曲 (Official MV)", 90.0)), None);
        assert!(dances[0].songs[0].at.is_empty());
    }

    #[test]
    fn a_sound_is_made_only_from_a_sound_of_a_usable_length() {
        let tone = |seconds: f64| (0..(16_000.0 * seconds) as usize).map(|n| (n as f32 * 0.2).sin() * 0.5).collect::<Vec<f32>>();
        let sound = dance_sound(tone(5.0), 0.5).expect("5 秒の音");
        assert_eq!(sound.frames.len(), 100);
        assert!((sound.start - 0.5).abs() < 1e-9);
        assert_eq!(dance_sound(tone(1.0), 0.0), None, "短すぎる");
        assert_eq!(dance_sound(vec![0.0; MAX_SOUND + 1], 0.0), None, "長すぎる");
        assert_eq!(dance_sound(tone(5.0), f64::NAN), None);
    }

    #[test]
    fn each_chorus_can_be_danced_in_its_own_way() {
        let mut song = Song { title: "a".into(), artist: String::new(), own: false, part: Some("hype".into()), at: vec![78.7, 167.7], each: vec!["upper".into(), "full".into()] };
        let now = |song: &Song, at: f64| song.upper(Some(at), song.since_chorus(Some(at)));
        assert!(now(&song, 30.0), "1 番のサビの前");
        assert!(now(&song, 80.0));
        assert!(!now(&song, 167.0), "2 番のサビの少し前から");
        assert!(!now(&song, 175.0));
        // 音で聞き分けた時刻は、書いてある時刻と少しずれる
        assert!(song.upper(Some(80.0), Some(0.2)));
        assert!(!song.upper(Some(170.0), Some(3.4)));
        // 3 つめからは、終わりのものを続ける
        song.at.push(200.0);
        assert!(!now(&song, 201.0));
        // まだ何も書いていない曲。1 番を聞いて書き足したあとの 2 番
        song.at.clear();
        assert!(song.upper(Some(83.0), Some(4.0)));
        song.at.push(79.0);
        assert!(!song.upper(Some(171.0), Some(3.0)));
        assert!(!song.upper(None, Some(3.0)));
        // 1 番のサビの中のくり返しが書き足されても、1 番のまま。2 番もずれない
        song.at = vec![167.7, 92.0, 78.7];
        assert!(now(&song, 95.0));
        assert!(!now(&song, 170.0));
        song.each.clear();
        assert!(!song.upper(Some(80.0), Some(1.0)));
    }

    #[test]
    fn the_ways_to_dance_survive_writing_a_chorus() {
        let text = |each: &str| format!(r#"{{"version":1,"id":"a","songs":[{{"title":"a","artist":"","part":"hype"{each}}}],"upper":{{"size":[1]}}}}"#);
        let mut dance: Dance = serde_json::from_str(&text(r#","each":["upper","full"]"#)).unwrap();
        assert!(add_chorus(&mut dance, "a", "", 78.7));
        let saved = serde_json::to_value(&dance).unwrap();
        assert_eq!(saved["songs"][0]["each"], serde_json::json!(["upper", "full"]));
        assert_eq!(saved["upper"], serde_json::json!({ "size": [1] }));
        // 書いていない・形の違うものは、空として読み、書き戻さない
        for each in ["", r#","each":"upper""#, r#","each":null"#, r#","each":[1]"#] {
            let dance: Dance = serde_json::from_str(&text(each)).unwrap();
            assert!(serde_json::to_value(&dance).unwrap()["songs"][0].get("each").is_none(), "{each}");
        }
    }

    #[test]
    fn the_nearest_chorus_is_counted_from_its_start() {
        let mut song = Song { title: "a".into(), artist: String::new(), own: false, part: Some("hype".into()), at: vec![60.0, 73.0], each: vec![] };
        assert_eq!(song.since_chorus(Some(50.0)), Some(-10.0));
        assert_eq!(song.since_chorus(Some(65.0)), Some(5.0));
        assert_eq!(song.since_chorus(Some(72.5)), Some(-0.5), "次のサビの少し前からは、次のサビで数える");
        assert_eq!(song.since_chorus(Some(100.0)), Some(27.0));
        assert_eq!(song.since_chorus(None), None);
        song.part = None;
        assert_eq!(song.since_chorus(Some(65.0)), None);
    }

    #[test]
    fn dances_read_back_and_broken_files_are_skipped() {
        let dir = std::env::temp_dir().join(format!("nemu-dances-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        write(&dir, &dance("a", &[("曲", "")])).unwrap();
        std::fs::write(dir.join("broken.json"), "{").unwrap();
        std::fs::write(dir.join("other.json"), serde_json::to_string(&dance("a", &[])).unwrap()).unwrap();
        assert_eq!(read(&dir), [dance("a", &[("曲", "")])]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
