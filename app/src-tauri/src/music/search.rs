//! 聞いている曲のテンポを、ネットで調べる（決定 053）。使う人が設定で入れたときだけ動く。
//!
//! 1. MusicBrainz（musicbrainz.org）へ曲名とアーティスト名を送り、曲の番号をもらう
//! 2. AcousticBrainz（acousticbrainz.org）へその番号を送り、測ってあるテンポをもらう（CC0。2022 年までの曲だけ）
//!
//! どちらも無料で、登録は要らない。MusicBrainz は 1 秒に 1 回までなので、1 曲ずつ、間をあけて聞く。

use std::sync::Mutex;
use std::time::Duration;

use serde_json::Value;

const TIMEOUT: Duration = Duration::from_secs(15);
/// MusicBrainz に続けて聞くときの間と、混んでいるときに待つ長さ・聞き直す回数
const PAUSE: Duration = Duration::from_millis(1200);
const BUSY: Duration = Duration::from_secs(4);
const TRIES: usize = 4;
/// 曲名の候補の数
const NAMES: usize = 3;
/// アーティスト名として送る、ことばの数
const ARTIST_WORDS: usize = 12;
/// 同じ録音とみなす長さの差（秒）と、同じテンポとみなす差
const SAME_LENGTH: f64 = 4.0;
const SAME_TEMPO: f64 = 0.03;

/// 1 度に 1 曲だけ調べる
static ONE: Mutex<()> = Mutex::new(());

/// 調べた結果のテンポ。見つからなければ Ok(None)、つながらない・途中でやめたら Err。
/// `go` は、送るたびに、その直前に見る。false なら、もう何も送らない（スイッチを切った・「忘れて」と言われた）
pub fn tempo(title: &str, artist: &str, length: Option<f64>, go: &dyn Fn() -> bool) -> Result<Option<f64>, String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(TIMEOUT)).http_status_as_error(false).https_only(true).build().into();
    for name in names(title) {
        std::thread::sleep(PAUSE);
        let found = get(&agent, go, "https://musicbrainz.org/ws/2/recording", &[("query", &query(&name, title, artist)), ("fmt", "json"), ("limit", "25")])?;
        let ids = recordings(&found, &name, title, artist);
        if ids.is_empty() {
            continue;
        }
        let measured = get(&agent, go, "https://acousticbrainz.org/api/v1/low-level", &[("recording_ids", &ids.join(";")), ("features", "rhythm.bpm;metadata.audio_properties.length")])?;
        if let Some(bpm) = choose(&tempos(&measured), length) {
            return Ok(Some(bpm));
        }
    }
    Ok(None)
}

/// 混んでいたら待って聞き直しながら、JSON を取る
fn get(agent: &ureq::Agent, go: &dyn Fn() -> bool, url: &str, query: &[(&str, &str)]) -> Result<Value, String> {
    let mut last = String::new();
    for i in 0..TRIES {
        if i > 0 {
            std::thread::sleep(BUSY);
        }
        if !go() {
            return Err("途中でやめた".into());
        }
        let sent = agent.get(url).query_pairs(query.iter().copied()).header("User-Agent", concat!("NEMU/", env!("CARGO_PKG_VERSION"))).call();
        match sent {
            Ok(mut response) if response.status().is_success() => {
                let text = response.body_mut().read_to_string().map_err(|e| e.to_string())?;
                return serde_json::from_str(&text).map_err(|e| e.to_string());
            }
            // 混んでいる（503）・聞きすぎ（429）は、待って聞き直す
            Ok(response) if [429, 503].contains(&response.status().as_u16()) => last = response.status().to_string(),
            Ok(response) => return Err(response.status().to_string()),
            Err(e) => last = e.to_string(),
        }
    }
    Err(last)
}

/// 比べるために、記号と空白を外して小文字にする
pub(crate) fn plain(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// 括弧とその中を外す
fn without_brackets(text: &str) -> String {
    let mut depth = 0u32;
    let mut out = String::new();
    for c in text.chars() {
        match c {
            '(' | '（' | '[' | '［' | '【' | '〔' => depth += 1,
            ')' | '）' | ']' | '］' | '】' | '〕' => depth = depth.saturating_sub(1),
            c if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out.trim().to_string()
}

/// 動画の題名などから、曲名らしいところを順に出す（「だれか - 曲名 (Official Video)」「だれか MV「曲名」」）
pub(crate) fn names(title: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for (open, close) in [('「', '」'), ('『', '』')] {
        if let Some((_, rest)) = title.split_once(open) {
            found.extend(rest.split_once(close).map(|(name, _)| name.trim().to_string()));
        }
    }
    let short = without_brackets(title);
    let mut parts: Vec<String> = [" - ", " – ", " — ", " / ", "／", " | ", "｜"].iter().fold(vec![short.clone()], |parts, mark| parts.iter().flat_map(|p| p.split(mark)).map(|p| p.trim().to_string()).collect());
    // 「だれか - 曲名」の並びが多いので、うしろを先に
    if parts.len() > 1 {
        parts.swap(0, 1);
    } else {
        found.push(short);
    }
    found.extend(parts);
    let mut names: Vec<String> = Vec::new();
    for name in found {
        if !plain(&name).is_empty() && !names.iter().any(|n| plain(n) == plain(&name)) {
            names.push(name);
        }
    }
    names.truncate(NAMES);
    names
}

/// MusicBrainz の検索の文。アーティスト名は、動画だと題名のほうに入っていることがあるので、題名のことばも候補にする
fn query(name: &str, title: &str, artist: &str) -> String {
    let quote = |text: &str| format!("\"{}\"", text.replace(['"', '\\'], " "));
    let mut words: Vec<&str> = Vec::new();
    for word in artist.split(|c: char| !c.is_alphanumeric()).chain(title.split(|c: char| !c.is_alphanumeric())) {
        if !word.is_empty() && !words.contains(&word) && words.len() < ARTIST_WORDS {
            words.push(word);
        }
    }
    let artists = words.into_iter().map(quote).collect::<Vec<_>>().join(" OR ");
    format!("recording:{} AND artist:({artists})", quote(name))
}

/// 見つかった曲のうち、曲名が同じで、アーティスト名が元の題名かアーティスト名に出てくるものの番号
fn recordings(found: &Value, name: &str, title: &str, artist: &str) -> Vec<String> {
    let whole = plain(&format!("{artist} {title}"));
    let (name, title) = (plain(name), plain(title));
    let list = found["recordings"].as_array().map(Vec::as_slice).unwrap_or_default();
    list.iter()
        .filter(|r| {
            let heading = plain(r["title"].as_str().unwrap_or_default());
            let same = heading == name || (heading.len() > name.len() && heading.contains(&name) && title.contains(&heading));
            let known = r["artist-credit"].as_array().is_some_and(|credits| {
                credits.iter().any(|c| {
                    let by = plain(c["name"].as_str().unwrap_or_default());
                    by.chars().count() >= 2 && by != name && whole.contains(&by)
                })
            });
            same && known
        })
        .filter_map(|r| r["id"].as_str())
        // 番号は URL に入れるので、番号の形のものだけ
        .filter(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
        .map(str::to_string)
        .collect()
}

/// AcousticBrainz の返事から、（テンポ, 長さ）を取り出す
fn tempos(measured: &Value) -> Vec<(f64, f64)> {
    let songs = measured.as_object().into_iter().flatten().filter(|(id, _)| id.as_str() != "mbid_mapping");
    songs
        .filter_map(|(_, takes)| takes.as_object())
        .flat_map(|takes| takes.values())
        .filter_map(|take| Some((take["rhythm"]["bpm"].as_f64().filter(|b| (40.0..=240.0).contains(b))?, take["metadata"]["audio_properties"]["length"].as_f64().unwrap_or(0.0))))
        .collect()
}

/// テンポを 1 つ選ぶ。長さが分かれば、同じ長さの録音を先に見る。いちばん多くそろっているテンポにし、割れていたら決めない
fn choose(found: &[(f64, f64)], length: Option<f64>) -> Option<f64> {
    let near: Vec<(f64, f64)> = found.iter().copied().filter(|(_, l)| length.is_some_and(|want| (want - l).abs() <= SAME_LENGTH)).collect();
    let found = if near.is_empty() { found } else { &near };
    let alike = |bpm: f64| found.iter().filter(|(b, _)| (b / bpm - 1.0).abs() < SAME_TEMPO).count();
    let (bpm, count) = found.iter().map(|&(b, _)| (b, alike(b))).max_by_key(|&(_, n)| n)?;
    let split = found.iter().any(|&(b, _)| (b / bpm - 1.0).abs() >= SAME_TEMPO && alike(b) == count);
    (!split).then(|| (bpm * 10.0).round() / 10.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const A: &str = "0347d102-b653-4c6c-a0b2-cc9a58c5c585";
    const B: &str = "345e4a72-46b4-48ba-8541-27c6b23c3b8c";

    #[test]
    fn song_names_come_out_of_video_titles() {
        assert_eq!(names("夜の歌"), ["夜の歌"]);
        assert_eq!(names("だれか - 夜の歌 (Official Video)"), ["夜の歌", "だれか"]);
        assert_eq!(names("夜の歌 / だれか【MV】"), ["だれか", "夜の歌"]);
        assert_eq!(names("だれか MV「夜の歌」")[0], "夜の歌");
        assert!(names("【】").is_empty());
    }

    #[test]
    fn the_query_cannot_be_broken_by_a_title() {
        assert_eq!(query("a\" OR b", "a\" OR b", "人"), "recording:\"a  OR b\" AND artist:(\"人\" OR \"a\" OR \"OR\" OR \"b\")");
    }

    #[test]
    fn only_the_same_song_by_a_named_artist_is_used() {
        let song = |id: &str, title: &str, by: &str| json!({ "id": id, "title": title, "artist-credit": [{ "name": by }] });
        let found = json!({ "recordings": [song(A, "夜の歌", "だれか"), song(B, "夜の歌 (Remix)", "だれか"), song(B, "夜の歌", "べつの人"), song("../x", "夜の歌", "だれか")] });
        assert_eq!(recordings(&found, "夜の歌", "だれか - 夜の歌", "だれか Official"), [A]);
        assert_eq!(recordings(&found, "夜の歌", "だれか - 夜の歌 (Remix)", ""), [A, B]);
        assert!(recordings(&json!({}), "夜の歌", "夜の歌", "").is_empty());
    }

    #[test]
    fn tempos_are_chosen_by_length_then_by_agreement() {
        let take = |bpm: f64, length: f64| json!({ "rhythm": { "bpm": bpm }, "metadata": { "audio_properties": { "length": length } } });
        let measured = json!({ A: { "0": take(172.3, 282.0), "1": take(153.8, 243.0) }, B: { "0": take(153.7, 245.0) }, "mbid_mapping": {} });
        let found = tempos(&measured);
        assert_eq!(found.len(), 3);
        assert_eq!(choose(&found, None).map(f64::round), Some(154.0));
        assert_eq!(choose(&found, Some(281.0)), Some(172.3));
        assert_eq!(choose(&[(100.0, 0.0), (150.0, 0.0)], None), None, "割れていたら決めない");
        assert_eq!(choose(&[], None), None);
    }

    #[test]
    fn nothing_is_sent_after_it_is_switched_off() {
        assert_eq!(tempo("夜の歌", "だれか", None, &|| false), Err("途中でやめた".into()));
    }

    /// 本物のサイトに聞く。`cargo test -- --ignored` のときだけ
    #[test]
    #[ignore]
    fn the_real_sites_answer() {
        assert_eq!(tempo("Daft Punk - Get Lucky (Official Audio)", "Daft Punk", None, &|| true).unwrap().map(f64::round), Some(116.0));
    }
}
