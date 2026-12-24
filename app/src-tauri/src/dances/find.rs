//! 曲ごとに、踊り（MMD のモーションなど）の配布情報を探す（決定 056）。使う人がボタンを押したときだけ、曲名を送る。
//!
//! - ニコニコ動画の「スナップショット検索 API v2」（登録は要らない。営利に使わないことが条件）に聞き、説明文から配布先と利用条件を抜き出す
//! - BowlRoll は機械で集めることを規約で禁じ、BOOTH も公開の API がない。検索のページをブラウザで開くだけにする
//! - ダウンロードはしない。使う人が利用条件を見て落とし、練習のフォルダに入れると覚える（`practice.rs`）

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::music::search::{names, plain};

const API: &str = "https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search";
const TIMEOUT: Duration = Duration::from_secs(20);
/// 1 つの探しことばで受け取る数・見せる数・1 件に見せる利用条件の行数・配布先の数・1 行の長さ
const LIMIT: &str = "50";
const SHOWN: usize = 12;
const TERMS: usize = 6;
const LINKS: usize = 4;
const TERM_CHARS: usize = 120;
/// 曲名のうしろに付けて探すことば
const WORDS: [&str; 3] = ["モーション配布", "MMD モーション", "振り付け 配布"];
/// 配布先として見せる場所。ここにない場所のリンクは、見せも開きもしない
const PLACES: [(&str, &str); 7] = [
    ("bowlroll.net", "BowlRoll"),
    ("3d.nicovideo.jp", "ニコニ立体"),
    ("seiga.nicovideo.jp", "ニコニコ静画"),
    ("booth.pm", "BOOTH"),
    ("www.nicovideo.jp", "ニコニコ動画"),
    ("nico.ms", "ニコニコ"),
    ("www.deviantart.com", "DeviantArt"),
];

/// 1 度に 1 つだけ探す（API が、重ねて聞かないよう求めている）
static ONE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Link {
    pub place: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Found {
    pub title: String,
    pub url: String,
    pub links: Vec<Link>,
    /// 説明文のうち、利用条件らしい行
    pub terms: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Answer {
    pub found: Vec<Found>,
    /// 自分で探すページ
    pub pages: Vec<Link>,
}

/// 曲の配布情報を探す。押した曲の名前だけを送る（アーティスト名は送らない）
#[tauri::command(async)]
pub fn dance_find(title: String) -> Result<Answer, String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let name = names(&title).into_iter().next().ok_or("曲名が読めませんでした")?;
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(TIMEOUT)).http_status_as_error(false).https_only(true).build().into();
    let mut found: Vec<Found> = Vec::new();
    for word in WORDS {
        let began = Instant::now();
        let answer = ask(&agent, &format!("{name} {word}"))?;
        for f in pick(&answer, &name) {
            if !found.iter().any(|x| x.url == f.url) {
                found.push(f);
            }
        }
        // 返事にかかったのと同じだけ待ってから、次を聞く（API の決まり）
        std::thread::sleep(began.elapsed().min(TIMEOUT));
    }
    // 題名で「モーション配布」と言っているもの、配布先が書いてあるものを先に
    found.sort_by_key(|f| (!gives_motion(&f.title), f.links.is_empty()));
    found.truncate(SHOWN);
    Ok(Answer { found, pages: pages(&name) })
}

/// 見つけたページを、ふだんのブラウザで開く
#[tauri::command]
pub fn dance_find_open(url: String) -> Result<(), String> {
    if place(&url).is_none() {
        return Err("開けないアドレス".into());
    }
    #[cfg(windows)]
    std::process::Command::new("explorer.exe").arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

fn ask(agent: &ureq::Agent, words: &str) -> Result<Value, String> {
    let query = [("q", words), ("targets", "title,description,tags"), ("fields", "contentId,title,tags,description"), ("_sort", "-viewCounter"), ("_limit", LIMIT), ("_context", "NEMU")];
    let mut response = agent.get(API).query_pairs(query).header("User-Agent", concat!("NEMU/", env!("CARGO_PKG_VERSION"))).call().map_err(|e| {
        eprintln!("踊りの配布情報を聞けなかった: {e}");
        "ニコニコ動画につながりませんでした".to_string()
    })?;
    match response.status().as_u16() {
        200 => serde_json::from_str(&response.body_mut().read_to_string().map_err(|e| e.to_string())?).map_err(|e| e.to_string()),
        503 => Err("ニコニコ動画が混んでいます。5 分ほどたってから、もう一度押してください".into()),
        status => Err(format!("ニコニコ動画に断られました（{status}）")),
    }
}

/// 返事から、この曲のモーションの配布らしいものだけを選ぶ。
/// 再生数の順なので、曲名が題名かタグになく、説明文にだけ出てくる別の曲の動画も混ざっている
fn pick(answer: &Value, name: &str) -> Vec<Found> {
    let name = plain(name);
    let text = |v: &Value, key: &str| v[key].as_str().unwrap_or_default().to_string();
    let list = answer["data"].as_array().map(Vec::as_slice).unwrap_or_default();
    list.iter()
        .filter_map(|v| {
            let (id, title, tags) = (text(v, "contentId"), text(v, "title"), text(v, "tags"));
            if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return None;
            }
            let lines = lines(&text(v, "description"));
            let song = plain(&title).contains(&name) || tags.split(' ').any(|t| plain(t) == name);
            // ほかの人のモーションを借りただけの動画も「配布」と書くので、同じ行・同じタグで「モーション配布」と言っているものだけ
            let given = tags.split(' ').chain([title.as_str()]).chain(lines.iter().map(String::as_str)).any(gives_motion);
            let adult = ["R18", "R-18", "紳士向け"].iter().any(|w| title.contains(w) || tags.contains(w));
            (song && given && !adult && !name.is_empty()).then(|| Found { title, url: format!("https://www.nicovideo.jp/watch/{id}"), links: links(&lines), terms: terms(&lines) })
        })
        .collect()
}

/// 踊りのモーションを配っている、と書いてあるか（カメラの動きの配布は、踊りではない）
fn gives_motion(text: &str) -> bool {
    let text = text.replace("カメラモーション", "カメラ");
    text.contains("配布") && ["モーション", "振り付け", "振付"].iter().any(|w| text.contains(w)) && !text.contains("お借り")
}

/// 説明文（HTML）を、行に分ける
fn lines(html: &str) -> Vec<String> {
    let mut out = String::new();
    let mut tag: Option<String> = None;
    for c in html.chars() {
        match (&mut tag, c) {
            (None, '<') => tag = Some(String::new()),
            (None, c) => out.push(c),
            (Some(t), '>') => {
                if t.starts_with("br") {
                    out.push('\n');
                }
                tag = None;
            }
            (Some(t), c) => t.push(c),
        }
    }
    let out = out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#039;", "'").replace("&nbsp;", " ").replace("&amp;", "&");
    out.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()
}

/// 知っている配布先の名前。https で、アドレスに使う文字だけのもの
fn place(url: &str) -> Option<&'static str> {
    let host = url.strip_prefix("https://")?.split('/').next()?;
    let clean = url.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~:/%?=#".contains(&b));
    PLACES.iter().find(|(h, _)| clean && (host == *h || (*h == "booth.pm" && host.ends_with(".booth.pm")))).map(|(_, name)| *name)
}

fn links(lines: &[String]) -> Vec<Link> {
    let mut out: Vec<Link> = Vec::new();
    let mut add = |url: String| {
        // ニコニコ動画へのリンクは、元の動画や、借りたものの紹介なので出さない
        let video = url.starts_with("https://www.nicovideo.jp/") || url.starts_with("https://nico.ms/");
        if let Some(name) = place(&url).filter(|_| !video && out.len() < LINKS && !out.iter().any(|l| l.url == url)) {
            out.push(Link { place: name.into(), url });
        }
    };
    for line in lines {
        for (at, _) in line.match_indices("http") {
            let url: String = line[at..].chars().take_while(|c| c.is_ascii() && !c.is_ascii_whitespace() && !"\"'<>()[]".contains(*c)).collect();
            add(url.replacen("http://", "https://", 1));
        }
        // ニコニ立体は、番号だけ書くことが多い
        for (at, _) in line.match_indices("td") {
            let number: String = line[at + 2..].chars().take_while(char::is_ascii_digit).collect();
            let alone = !line[..at].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '/');
            if alone && number.len() >= 3 {
                add(format!("https://3d.nicovideo.jp/works/td{number}"));
            }
        }
    }
    out
}

fn terms(lines: &[String]) -> Vec<String> {
    const SIGNS: [&str; 16] = ["規約", "ご利用", "利用は", "利用可", "利用条件", "ご使用", "使用条件", "禁止", "改変は", "改変可", "改変自由", "商用", "再配布", "ご自由", "readme", "りどみ"];
    lines.iter().filter(|l| SIGNS.iter().any(|s| l.to_lowercase().contains(s))).take(TERMS).map(|l| l.chars().take(TERM_CHARS).collect()).collect()
}

fn encode(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn pages(name: &str) -> Vec<Link> {
    let link = |place: &str, url: String| Link { place: place.into(), url };
    vec![
        link("BowlRoll", format!("https://bowlroll.net/file/keyword/{}", encode(name))),
        link("BOOTH", format!("https://booth.pm/ja/search/{}", encode(&format!("{name} モーション")))),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn video(id: &str, title: &str, tags: &str, description: &str) -> Value {
        json!({ "contentId": id, "title": title, "tags": tags, "description": description })
    }

    #[test]
    fn only_motions_of_the_song_are_picked() {
        let answer = json!({ "data": [
            video("sm1", "【MMD】夜の歌【モーション配布】", "MMD", "配布先<br>http://bowlroll.net/file/123<br>立体 td4567<br />改変は自由、商用利用は禁止です"),
            video("sm2", "べつの曲【モーション配布】", "MMD", "前に作った「夜の歌」も配布中"),
            video("sm3", "踊ってみた", "夜の歌 MMDモーション配布あり", ""),
            video("sm4", "夜の歌 歌ってみた", "", "よろしく"),
            video("sm5", "夜の歌【カメラ配布あり】", "MMD", "モーション：だれか様<br>カメラモーション配布"),
            video("sm6", "【R18】夜の歌 モーション配布", "", ""),
            video("../x", "夜の歌 モーション配布", "", ""),
        ] });
        let found = pick(&answer, "夜の歌");
        assert_eq!(found.iter().map(|f| f.url.as_str()).collect::<Vec<_>>(), ["https://www.nicovideo.jp/watch/sm1", "https://www.nicovideo.jp/watch/sm3"]);
        assert_eq!(found[0].links.iter().map(|l| l.url.as_str()).collect::<Vec<_>>(), ["https://bowlroll.net/file/123", "https://3d.nicovideo.jp/works/td4567"]);
        assert_eq!(found[0].terms, ["改変は自由、商用利用は禁止です"]);
        assert!(pick(&json!({}), "夜の歌").is_empty());
    }

    #[test]
    fn only_known_places_can_be_opened() {
        for good in ["https://bowlroll.net/file/1", "https://someone.booth.pm/items/1", "https://nico.ms/sm9"] {
            assert!(place(good).is_some(), "{good}");
        }
        for bad in ["http://bowlroll.net/file/1", "https://bowlroll.net.example.com/", "https://evil@bowlroll.net/", "file:///C:/x", "calc.exe", "https://notbooth.pm/", "https://bowlroll.net/ /x\""] {
            assert!(place(bad).is_none(), "{bad}");
        }
        assert!(pages("夜の歌 / だれか").iter().all(|l| place(&l.url).is_some()));
    }

    /// 本物のサイトに聞く。`cargo test -- --ignored` のときだけ
    #[test]
    #[ignore]
    fn the_real_site_answers() {
        let answer = dance_find("ラビットホール".into()).unwrap();
        for f in &answer.found {
            println!("{} {} {:?} {:?}", f.title, f.url, f.links, f.terms);
        }
        assert!(!answer.found.is_empty());
    }
}
