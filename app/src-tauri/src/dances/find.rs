//! 曲ごとに、踊り（MMD のモーションなど）の配布情報を探す（決定 056）。使う人がボタンを押したときだけ、曲名を送る。
//!
//! - ニコニコ動画の「スナップショット検索 API v2」（登録は要らない。営利に使わないことが条件）に聞き、説明文から配布先と利用条件を抜き出す
//! - BowlRoll は機械で集めることを規約で禁じ、BOOTH も公開の API がない。検索のページをブラウザで開くだけにする
//! - 人が踊っている動画（踊ってみた）も、YouTube とニコニコ動画の検索のページを開くだけにする。動画サイトからの保存はしない
//! - ダウンロードはしない。使う人が利用条件を見て落とし、練習のフォルダに入れると覚える（`practice.rs`）

use std::sync::{Mutex, TryLockError};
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
const PLACES: [(&str, &str); 8] = [
    ("bowlroll.net", "BowlRoll"),
    ("3d.nicovideo.jp", "ニコニ立体"),
    ("seiga.nicovideo.jp", "ニコニコ静画"),
    ("booth.pm", "BOOTH"),
    ("www.nicovideo.jp", "ニコニコ動画"),
    ("nico.ms", "ニコニコ"),
    ("www.deviantart.com", "DeviantArt"),
    ("www.youtube.com", "YouTube"),
];

/// 混んでいる（503）と言われたあとに待つ長さ（API の決まりは 5 分以上）
const BUSY: Duration = Duration::from_secs(5 * 60);
/// 探しことばの長さの上限（文字）
const NAME_CHARS: usize = 80;

/// 次に聞いてよい時刻。1 度に 1 つだけ探すための鍵も兼ねる（API が、重ねて聞かないよう求めている）
static NEXT: Mutex<Option<Instant>> = Mutex::new(None);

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
    /// 人が踊っている動画を、自分で探すページ
    pub people: Vec<Link>,
    /// 途中でやめたときの、その理由。それまでに見つけた分は `found` に入っている
    pub stopped: Option<String>,
}

/// 聞いた曲の題名から、探すときの曲名の案を出す。画面の欄に入れるだけで、外へは送らない
#[tauri::command]
pub fn dance_find_name(title: String, artist: String) -> String {
    song_name(&title, &artist)
}

/// 「曲名 / だれか」「だれか - 曲名」の、人の名前でないほう
fn song_name(title: &str, artist: &str) -> String {
    let by = plain(artist);
    let list = names(title);
    let person = |n: &str| {
        let n = plain(n);
        !by.is_empty() && (by.contains(&n) || n.contains(&by))
    };
    list.iter().find(|n| !person(n)).or(list.first()).cloned().unwrap_or_default()
}

/// 曲の配布情報を探す。送るのは、画面の欄に見えている曲名だけ
#[tauri::command(async)]
pub fn dance_find(name: String) -> Result<Answer, String> {
    // `"` は検索の命令になるので外す
    let name: String = name.replace('"', " ").trim().chars().take(NAME_CHARS).collect();
    if plain(&name).is_empty() {
        return Err("曲名を入れてください".into());
    }
    let mut next = match NEXT.try_lock() {
        Ok(next) => next,
        Err(TryLockError::Poisoned(e)) => e.into_inner(),
        Err(TryLockError::WouldBlock) => return Err("前の曲を探しています。終わるまで待ってください".into()),
    };
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(TIMEOUT)).http_status_as_error(false).https_only(true).build().into();
    let (mut found, stopped) = search(&name, &mut next, |words| ask(&agent, words));
    // 題名で「モーション配布」と言っているもの、配布先が書いてあるものを先に
    found.sort_by_key(|f| (!gives_motion(&f.title), f.links.is_empty()));
    found.truncate(SHOWN);
    Ok(Answer { found, pages: pages(&name), people: people(&name), stopped })
}

/// 聞けなかった理由
#[derive(Debug, PartialEq)]
enum Trouble {
    Busy,
    Refused(u16),
    Lost,
}

/// 探しことばを順に聞く。1 つでもだめなら、そこでやめて、見つけた分と理由を返す
fn search(name: &str, next: &mut Option<Instant>, mut ask: impl FnMut(&str) -> Result<Value, Trouble>) -> (Vec<Found>, Option<String>) {
    let mut found: Vec<Found> = Vec::new();
    for word in WORDS {
        let wait = next.map_or(Duration::ZERO, |at| at.saturating_duration_since(Instant::now()));
        if wait > TIMEOUT {
            return (found, Some(format!("ニコニコ動画が混んでいます。あと {} 分ほどたってから、もう一度押してください", wait.as_secs().div_ceil(60))));
        }
        std::thread::sleep(wait);
        let began = Instant::now();
        // 曲名の中の記号（先頭の「-」など）が検索の命令にならないように、まとめて囲む
        let answer = ask(&format!("\"{name}\" {word}"));
        // 返事にかかったのと同じだけ、次を聞くまであける（API の決まり）。だめだったときも同じ
        let gap = if answer == Err(Trouble::Busy) { BUSY } else { began.elapsed().min(TIMEOUT) };
        *next = Some(Instant::now() + gap);
        match answer {
            Ok(answer) => {
                for f in pick(&answer, name) {
                    if !found.iter().any(|x| x.url == f.url) {
                        found.push(f);
                    }
                }
            }
            Err(trouble) => {
                let why = match trouble {
                    Trouble::Busy => "ニコニコ動画が混んでいます。5 分ほどたってから、もう一度押してください".to_string(),
                    Trouble::Refused(status) => format!("ニコニコ動画に断られました（{status}）"),
                    Trouble::Lost => "ニコニコ動画につながりませんでした".to_string(),
                };
                return (found, Some(why));
            }
        }
    }
    (found, None)
}

/// 見つけたページを、ふだんのブラウザで開く
#[tauri::command(async)]
pub fn dance_find_open(url: String) -> Result<(), String> {
    if place(&url).is_none() {
        return Err("開けないアドレス".into());
    }
    #[cfg(windows)]
    if !crate::screen::open_page(&url) {
        return Err("ブラウザで開けなかった".into());
    }
    Ok(())
}

fn ask(agent: &ureq::Agent, words: &str) -> Result<Value, Trouble> {
    let lost = |e: String| {
        eprintln!("踊りの配布情報を聞けなかった: {e}");
        Trouble::Lost
    };
    let query = [("q", words), ("targets", "title,description,tags"), ("fields", "contentId,title,tags,description"), ("_sort", "-viewCounter"), ("_limit", LIMIT), ("_context", "NEMU")];
    let mut response = agent.get(API).query_pairs(query).header("User-Agent", concat!("NEMU/", env!("CARGO_PKG_VERSION"))).call().map_err(|e| lost(e.to_string()))?;
    match response.status().as_u16() {
        200 => serde_json::from_str(&response.body_mut().read_to_string().map_err(|e| lost(e.to_string()))?).map_err(|e| lost(e.to_string())),
        503 => Err(Trouble::Busy),
        status => Err(Trouble::Refused(status)),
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
    let clean = url.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~:/%?=&#".contains(&b));
    PLACES.iter().find(|(h, _)| clean && (host == *h || (*h == "booth.pm" && host.ends_with(".booth.pm")))).map(|(_, name)| *name)
}

/// 説明文から、踊りのモーションの配布先らしいリンクを抜き出す。
/// 借りたもの（クレジット）と、ステージ・モデル・カメラだけの配布は出さない。動画のページからは、どれも見られる
fn links(lines: &[String]) -> Vec<Link> {
    let has = |line: &str, words: &[&str]| words.iter().any(|w| line.contains(w));
    let mut sure: Vec<Link> = Vec::new();
    let mut maybe: Vec<Link> = Vec::new();
    // 見出しの次の行にリンクがあることが多いので、見出しの意味を次の行へ持ちこす
    let (mut borrowed, mut dance) = (false, false);
    for line in lines {
        let urls = urls(line);
        let motion = has(line, &["モーション", "振り付け", "振付"]) && !line.contains("カメラモーション");
        let other = has(line, &["ステージ", "モデル", "カメラ", "テクスチャ", "スカイドーム", "エフェクト"]);
        if has(line, &["借り", "クレジット", "使用モデル", "使用モーション", "使用ステージ"]) {
            (borrowed, dance) = (true, false);
        } else if has(line, &["配布", "ダウンロード", "DL"]) {
            (borrowed, dance) = (false, motion);
        } else if motion || other {
            dance = motion;
        }
        if borrowed || (other && !motion) {
            continue;
        }
        for url in urls {
            let Some(place) = place(&url).filter(|_| !video(&url) && !sure.iter().chain(&maybe).any(|l| l.url == url)) else { continue };
            if dance { &mut sure } else { &mut maybe }.push(Link { place: place.into(), url });
        }
    }
    sure.append(&mut maybe);
    sure.truncate(LINKS);
    sure
}

/// 動画のページか（元の動画や、借りたものの紹介なので、配布先には出さない）
fn video(url: &str) -> bool {
    ["https://www.nicovideo.jp/", "https://www.youtube.com/"].iter().any(|site| url.starts_with(site)) || ["sm", "nm", "so"].iter().any(|id| url.starts_with(&format!("https://nico.ms/{id}")))
}

/// 行の中のアドレスと、番号だけで書いたニコニ立体（td1234）
fn urls(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    for (at, _) in line.match_indices("http") {
        let url: String = line[at..].chars().take_while(|c| c.is_ascii() && !c.is_ascii_whitespace() && !"\"'<>()[]".contains(*c)).collect();
        out.push(url.trim_end_matches([',', '.', ';', ':', '!', '?']).replacen("http://", "https://", 1));
    }
    for (at, _) in line.match_indices("td") {
        let number: String = line[at + 2..].chars().take_while(char::is_ascii_digit).collect();
        let alone = !line[..at].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '/');
        if alone && number.len() >= 3 {
            out.push(format!("https://3d.nicovideo.jp/works/td{number}"));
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

fn people(name: &str) -> Vec<Link> {
    let words = encode(&format!("{name} 踊ってみた"));
    vec![
        Link { place: "YouTube".into(), url: format!("https://www.youtube.com/results?search_query={words}") },
        Link { place: "ニコニコ動画".into(), url: format!("https://www.nicovideo.jp/search/{words}") },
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
    fn the_song_is_told_from_the_person() {
        assert_eq!(song_name("夜の歌 / だれか【MV】", "だれか Official"), "夜の歌");
        assert_eq!(song_name("だれか - 夜の歌 (Official Video)", "だれか"), "夜の歌");
        assert_eq!(song_name("夜の歌", ""), "夜の歌");
        assert_eq!(song_name("だれか", "だれか"), "だれか", "曲名と人の名前が同じでも、空にしない");
    }

    #[test]
    fn it_stops_at_the_first_trouble_and_keeps_what_it_found() {
        let hit = json!({ "data": [video("sm1", "夜の歌【モーション配布】", "", "")] });
        let (mut next, mut asked) = (None, Vec::new());
        let (found, stopped) = search("-夜の歌", &mut next, |words| {
            asked.push(words.to_string());
            if asked.len() == 1 { Ok(hit.clone()) } else { Err(Trouble::Busy) }
        });
        assert_eq!((found.len(), asked.len()), (1, 2));
        assert_eq!(asked[0], "\"-夜の歌\" モーション配布");
        assert!(stopped.unwrap().contains("5 分"));
        // 混んでいると言われたあとは、5 分たつまで送らない
        let (_, stopped) = search("夜の歌", &mut next, |_| panic!("送った"));
        assert!(stopped.unwrap().contains("混んでいます"));
        let (_, stopped) = search("夜の歌", &mut None, |_| Err(Trouble::Lost));
        assert!(stopped.unwrap().contains("つながりません"));
    }

    #[test]
    fn links_of_borrowed_things_are_left_out() {
        let text = |s: &str| s.lines().map(str::to_string).collect::<Vec<_>>();
        let urls = |s: &str| links(&text(s)).into_iter().map(|l| l.url).collect::<Vec<_>>();
        let page = |n: u32| format!("https://bowlroll.net/file/{n}");
        assert_eq!(urls("ステージ：https://bowlroll.net/file/1\nカメラ配布 https://bowlroll.net/file/2\nhttps://bowlroll.net/file/3\nモーション配布\nhttps://bowlroll.net/file/4,"), [page(4), page(3)]);
        assert_eq!(urls("モーション・カメラ配布 https://bowlroll.net/file/5\nお借りしたもの\nhttps://bowlroll.net/file/6\nモーション：td123"), [page(5)]);
        assert_eq!(urls("https://nico.ms/sm9 https://nico.ms/td77"), ["https://nico.ms/td77"]);
        assert!(urls("モーション配布 https://www.youtube.com/watch?v=abc").is_empty());
    }

    #[test]
    fn only_known_places_can_be_opened() {
        for good in ["https://bowlroll.net/file/1", "https://someone.booth.pm/items/1", "https://nico.ms/sm9"] {
            assert!(place(good).is_some(), "{good}");
        }
        for bad in ["http://bowlroll.net/file/1", "https://bowlroll.net.example.com/", "https://evil@bowlroll.net/", "file:///C:/x", "calc.exe", "https://notbooth.pm/", "https://bowlroll.net/ /x\""] {
            assert!(place(bad).is_none(), "{bad}");
        }
        assert!(pages("夜の歌 / だれか").iter().chain(&people("夜の歌 / だれか")).all(|l| place(&l.url).is_some()));
    }

    /// 本物のサイトに聞く。`cargo test -- --ignored` のときだけ
    #[test]
    #[ignore]
    fn the_real_site_answers() {
        let answer = dance_find("ラビットホール".into()).unwrap();
        for f in &answer.found {
            println!("{} {} {:?} {:?}", f.title, f.url, f.links, f.terms);
        }
        assert_eq!(answer.stopped, None);
        assert!(!answer.found.is_empty());
    }
}
