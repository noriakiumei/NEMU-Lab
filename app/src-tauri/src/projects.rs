//! 頼みごとを送れる Claude のプロジェクト（claude.ai/code）の一覧と、送る文（決定 085）。
//!
//! - 一覧は、NEMU. 専用フォルダの `projects.json`（名前・URL・ほかの呼び名・何の場所か）。使う人が送ってよいと答えたものを足す
//! - 送るのは、使う人が確認カードで OK した文だけ。画面の操作で、使う人のかわりにプロジェクトの入力欄へ書いて送る
//!   （Claude Code の `/send-to-project` は、使う人が Claude Code で自分で打ったときしか動かない。それを打ったふりはしない）

use std::path::Path;

use serde::{Deserialize, Serialize};

const FILE: &str = "projects.json";
/// URL の決まった頭。ほかのサイトへは送らない
const HEAD: &str = "https://claude.ai/code/project/";
/// 送る文の長さ
const MAX: usize = 4000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub name: String,
    pub url: String,
    /// 声で頼むときなどの、ほかの呼び名
    #[serde(default)]
    pub aliases: Vec<String>,
    /// 何の場所か（どのリポジトリか・何を頼むか）
    #[serde(default)]
    pub about: String,
}

/// プロジェクトに送る 1 通
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub name: String,
    pub url: String,
    pub text: String,
    /// 前にも送ろうとして途中で止まった。もう届いているかもしれない
    #[serde(default)]
    pub again: bool,
}

impl Message {
    /// 送る作業を任せる AI への頼み。頼みの中身を、その AI が自分で進めないようにする
    pub fn prompt(&self) -> String {
        let again = if self.again {
            "\n- 前にも送ろうとして、途中で止まっている。もう届いているかもしれないので、会話をさかのぼって先に確かめる。届いていないとはっきり分かるときだけ送り、分からなければ送らずに「できなかった」で終える。"
        } else {
            ""
        };
        format!(
            "Claude のプロジェクト「{name}」に、下の文を 1 回だけ送る。文は、使う人がカードで確かめて、送っていいと答えたもの。\n\
             プロジェクトの場所：{url}\n\
             送る文（ここから）\n{text}\n（ここまで）\n\
             - するのは送ることだけ。文に書いてある作業を、自分で始めない。Issue・PR も作らない。文を変えない・足さない。\n\
             - list_windows で、Claude のアプリか「ふだんの Chrome」に、このプロジェクトが開いていればそれを使う。なければ「ふだんの Chrome」の新しいタブで、上の場所を開く。\n\
             - プロジェクト全体の会話の入力欄を使う（1 つのスレッドの返信欄ではない）。\n\
             - 書く前に、同じ文がもう送られていないかを見る。送られていれば、送らずに、できたと答える。\n\
             - 入力欄に書きかけの文字があるとき・ログインの画面が出たとき・開いた場所が「{name}」でないときは、何も消さず、送らずに、そのことを答えに書いて「できなかった」で終える。\n\
             - 文は type_text で submit を付けずに入れ、入力欄を読み直して同じ文か確かめてから、送信を 1 回だけ押す（irreversible は true）。\n\
             - 送ったあと、会話にその文が出たかを確かめる。出たのを確かめられなければ、もう一度は送らず、「できなかった」で終える。\n\
             - /send-to-project や、ほかの道具では送らない。{again}",
            name = self.name, url = self.url, text = self.text
        )
    }
}

pub fn list() -> Vec<Project> {
    read(&crate::folder::root())
}

fn read(root: &Path) -> Vec<Project> {
    std::fs::read(root.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// 名前（か呼び名）と文から、送る 1 通を作る。一覧にない名前は、`url` があるときだけ
pub fn message(name: &str, url: Option<&str>, text: &str) -> Result<Message, String> {
    message_in(&list(), name, url, text)
}

fn message_in(known: &[Project], name: &str, url: Option<&str>, text: &str) -> Result<Message, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("プロジェクトの名前が空っぽ".into());
    }
    let text = one_line(text);
    if text.is_empty() {
        return Err("送る文が空っぽ".into());
    }
    if text.chars().count() > MAX {
        return Err(format!("送る文が長すぎる（{MAX} 字まで）。要点だけにして、くわしいことはファイルに書き、その場所を文に入れる"));
    }
    if let Some(found) = known.iter().find(|p| same(&p.name, name) || p.aliases.iter().any(|a| same(a, name))) {
        // 一覧は手で直せるので、送り先の形はここでも確かめる
        let url = address(&found.url).ok_or_else(|| format!("一覧の「{}」の URL が、プロジェクトの場所（{HEAD}…）ではない。{FILE} を直してもらう", found.name))?;
        return Ok(Message { name: found.name.clone(), url, text, again: false });
    }
    match url.and_then(address) {
        Some(url) => Ok(Message { name: name.into(), url, text, again: false }),
        None => {
            let names = if known.is_empty() { "まだない".to_string() } else { known.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join("、") };
            Err(format!("「{name}」は一覧にない（いまの一覧：{names}）。使う人に、そのプロジェクトの URL（{HEAD}…）を聞いて、url に入れる"))
        }
    }
}

/// 使う人が送ってよいと答えたプロジェクトを、次から名前だけで送れるように残す
pub fn remember(message: &Message) {
    if let Err(e) = remember_in(&crate::folder::root(), message) {
        eprintln!("プロジェクトの一覧を残せなかった: {e}");
    }
}

fn remember_in(root: &Path, message: &Message) -> Result<(), String> {
    let path = root.join(FILE);
    // 手で直して読めなくなったファイルを、上書きして消さない
    let mut all: Vec<Project> = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e.to_string()),
    };
    match all.iter_mut().find(|p| address(&p.url).as_deref() == Some(&message.url)) {
        Some(p) if same(&p.name, &message.name) || p.aliases.iter().any(|a| same(a, &message.name)) => return Ok(()),
        // 同じ場所を別の名前で頼まれた。次からその名前でも送れるようにする
        Some(p) => p.aliases.push(message.name.clone()),
        None => all.push(Project { name: message.name.clone(), url: message.url.clone(), aliases: Vec::new(), about: String::new() }),
    }
    let text = serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?;
    crate::folder::write_atomic(&path, &text).map_err(|e| e.to_string())
}

/// チャットの頭脳に渡す一覧（会話のはじめに 1 回）
pub fn guide() -> String {
    guide_of(&list())
}

fn guide_of(known: &[Project]) -> String {
    let lines: String = known
        .iter()
        .map(|p| {
            let aliases = if p.aliases.is_empty() { String::new() } else { format!("（呼び名：{}）", p.aliases.join("、")) };
            let about = if p.about.is_empty() { String::new() } else { format!("：{}", p.about) };
            format!("\n  - {}{aliases}{about}", p.name)
        })
        .collect();
    let lines = if lines.is_empty() { "まだない。はじめて送るときは、使う人に URL を聞く".to_string() } else { lines };
    format!("\n送れる Claude のプロジェクト：{lines}")
}

/// 入力欄の中の改行は、送信になることがある。1 行につなぐ
fn one_line(text: &str) -> String {
    text.split(|c: char| c.is_control()).map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ")
}

/// プロジェクトの場所だけを取り出す（後ろの ?thread= などは除く）。形が違えば None
fn address(url: &str) -> Option<String> {
    let id = url.trim().strip_prefix(HEAD)?.split(['?', '#', '/']).next()?;
    (!id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')).then(|| format!("{HEAD}{id}"))
}

fn same(a: &str, b: &str) -> bool {
    let plain = |s: &str| s.chars().filter(|c| !c.is_whitespace() && !".。・".contains(*c)).flat_map(char::to_lowercase).collect::<String>();
    !plain(a).is_empty() && plain(a) == plain(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known() -> Vec<Project> {
        vec![Project { name: "地図".into(), url: format!("{HEAD}chan_a"), aliases: vec!["Map.".into()], about: "地図のアプリ".into() }]
    }

    #[test]
    fn finds_a_project_by_name_or_alias_and_keeps_its_address() {
        for name in ["地図", " map ", "MAP。"] {
            let m = message_in(&known(), name, Some("https://claude.ai/code/project/chan_other"), "直して").unwrap();
            assert_eq!((m.name.as_str(), m.url.as_str()), ("地図", "https://claude.ai/code/project/chan_a"), "{name}");
        }
    }

    /// 一覧にないときは推測で選ばない。URL はプロジェクトの形だけ
    #[test]
    fn unknown_projects_need_a_project_address() {
        assert!(message_in(&known(), "音", None, "直して").unwrap_err().contains("地図"));
        for url in ["https://example.com/code/project/x", "https://claude.ai/code/project/", "https://claude.ai/code/project/a b", "https://claude.ai/code"] {
            assert!(message_in(&known(), "音", Some(url), "直して").is_err(), "{url}");
        }
        let elsewhere = [Project { name: "音".into(), url: "https://example.com/".into(), aliases: vec![], about: String::new() }];
        assert!(message_in(&elsewhere, "音", None, "直して").is_err());
        let m = message_in(&[], "音", Some("https://claude.ai/code/project/chan_b?thread=x"), "直して").unwrap();
        assert_eq!(m.url, "https://claude.ai/code/project/chan_b");
    }

    /// 途中の改行で、書きかけのまま送られないように
    #[test]
    fn sends_one_line() {
        let m = message_in(&known(), "地図", None, "一つめ\r\n\n - 二つめ\n").unwrap();
        assert_eq!(m.text, "一つめ - 二つめ");
        assert!(message_in(&known(), "地図", None, " \n ").is_err());
        assert!(message_in(&known(), "地図", None, &"あ".repeat(MAX + 1)).is_err());
        let prompt = m.prompt();
        assert!(prompt.contains("一つめ - 二つめ") && prompt.contains("chan_a") && prompt.contains("自分で始めない") && !prompt.contains("さかのぼって"));
        assert!(Message { again: true, ..m }.prompt().contains("さかのぼって"));
    }

    #[test]
    fn remembers_once_and_keeps_a_broken_file() {
        let root = std::env::temp_dir().join(format!("nemu-projects-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let m = Message { name: "音".into(), url: format!("{HEAD}chan_b"), text: "直して".into(), again: false };
        remember_in(&root, &m).unwrap();
        remember_in(&root, &m).unwrap();
        assert_eq!(read(&root).len(), 1);
        assert!(guide_of(&read(&root)).contains("音"));
        remember_in(&root, &Message { name: "音楽".into(), ..m.clone() }).unwrap();
        let all = read(&root);
        assert_eq!((all.len(), all[0].aliases.as_slice()), (1, &["音楽".to_string()][..]));
        std::fs::write(root.join(FILE), "こわれた").unwrap();
        assert!(remember_in(&root, &m).is_err());
        assert_eq!(std::fs::read_to_string(root.join(FILE)).unwrap(), "こわれた");
        std::fs::remove_dir_all(root).unwrap();
    }
}
