//! 見せない画面の見分け。前にあるウィンドウの題名と画像を、AI に見せてよいかを決める。
//!
//! 迷ったら見せない。見せるのは、次のどれにも当たらないと確かめられたときだけ：
//! - 使う人が「触らせないアプリ」に入れたもの・パスワードを管理するアプリ
//! - メッセージ・メール・通話・会議（「だれかと話している」とだけ分かる）
//! - NEMU. の拡張で、ふつうのウィンドウの、選ばれているタブだと確かめられなかったブラウザ（シークレットウィンドウもここに入る）
//! - パスワードの欄が見えている、または、あるかを確かめられない画面
//! - 支払い・銀行の画面
//! - ログイン・認証コードの画面（「パスワードを表示」を押すと、ふつうの欄と見分けられない）
//! - 種類を知らないアプリ（使う人が「見せてよい」と決めたものは除く）
//!
//! 防ぎきれないもの：ふつうのページの中の DM の小窓、配信のコメント、題名やファイル名に入った人の名前、
//! 画面を自分で描くアプリ（ゲームなど）の中のパスワードの欄。設定の画面にも書いてある

use serde::Serialize;

/// 前にあるウィンドウについて読めたこと
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Front {
    /// 実行ファイルの名前。読めなければ空
    pub exe: String,
    pub title: String,
    /// NEMU. のウィンドウか
    pub own: bool,
    /// 拡張で確かめた、選ばれているタブ。ブラウザでない・確かめられなければ None
    pub tab: Option<Tab>,
    /// パスワードの欄が見えているか。確かめられなければ None
    pub password: Option<bool>,
}

/// 拡張（`background.js` の `focused`）が答えた、いま使っているウィンドウの選ばれているタブ
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Tab {
    pub id: i64,
    /// 出ているブラウザのウィンドウ（拡張の番号）
    pub window: i64,
    pub url: String,
    pub title: String,
    pub incognito: bool,
}

/// 見分けた結果
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "seen", content = "why")]
pub enum Seen {
    /// 見せてよい
    Show,
    /// だれかと話している。題名も画面も見せない
    Talking,
    Hidden(Hide),
}

/// 見せないわけ
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Hide {
    /// ウィンドウがない・どのアプリか読めない・読んでいるあいだに替わった
    Unread,
    /// NEMU. のウィンドウ
    Own,
    /// 触らせないアプリ
    Blocked,
    /// パスワードを管理するアプリ
    Secret,
    /// ふつうのタブだと確かめられないブラウザ
    Browser,
    /// Web のページでない（設定の画面・手元のファイルなど）
    Page,
    /// 支払い・銀行
    Payment,
    /// ログイン・認証コード
    Login,
    /// パスワードの欄が見えている
    Password,
    /// パスワードの欄があるかを確かめられない
    PasswordUnknown,
    /// 種類を知らないアプリ
    UnknownApp,
}

/// メッセージ・メール・通話・会議のアプリ
const TALK_APPS: &[&str] = &[
    "discord", "discordptb", "discordcanary", "vesktop", "webcord", "legcord", "beeper", "ferdium", "franz", "rambox", "station", "caprine", "zalo", "simplex", "session", "wire", "threema", "zulip", "google chat", "gather", "ovice", "remotemouse", "line", "slack", "teams", "ms-teams", "msteams", "zoom", "cpthost", "skype", "webex", "webexhost", "ciscocollabhost",
    "telegram", "whatsapp", "whatsapp.root", "signal", "messenger", "wechat", "weixin", "wechatappex", "kakaotalk", "viber", "element", "mattermost", "rocket.chat", "chatwork",
    "guilded", "teamspeak", "teamspeak3", "ts3client_win64", "mumble", "ventrilo", "facetime", "phoneexperiencehost", "yourphone", "phonelink",
    "outlook", "olk", "hxoutlook", "hxmail", "thunderbird", "becky", "b2", "mailspring", "em client", "mailclient", "postbox", "sparkmail", "spark desktop", "protonmail", "proton mail",
];
/// パスワード・鍵を管理するアプリ
const SECRET_APPS: &[&str] = &[
    "1password", "keepass", "keepassxc", "bitwarden", "lastpass", "dashlane", "enpass", "nordpass", "roboform", "protonpass", "proton pass", "authy", "authy desktop", "winauth",
    "credentialuibroker", "consent", "lockapp", "logonui", "certmgr", "ledger live", "exodus", "electrum",
];
const BROWSERS: &[&str] = &[
    "chrome", "msedge", "firefox", "brave", "opera", "opera_gx", "vivaldi", "arc", "chromium", "iexplore", "librewolf", "waterfox", "floorp", "zen", "thorium", "tor", "sidekick", "whale", "duckduckgo", "comet", "dia", "sleipnir", "browser", "yandex", "maxthon", "palemoon", "seamonkey", "kinza", "ulaa", "helium", "wavebox", "shift", "min", "qutebrowser",
];
/// 中でいろいろなアプリが動くもの。名前だけでは、何の画面か分からない
const HOSTS: &[&str] = &[
    "applicationframehost", "msedgewebview2", "electron", "java", "javaw", "python", "pythonw", "node", "dllhost", "rundll32", "wwahost", "mmc", "mstsc", "msrdc", "vmconnect", "virtualboxvm", "vmware",
    "anydesk", "teamviewer", "parsecd", "scrcpy", "hd-player", "dnplayer", "nox", "ldplayer", "memu", "rustdesk", "vncviewer", "tvnviewer", "nxplayer", "sunshine", "moonlight", "obs64", "obs32", "streamlabs obs", "snippingtool", "chrome_proxy", "msedge_proxy", "explorer",
];
/// 題名と画面を見せてよいと分かっているアプリ。ほかは、使う人が決める
const KNOWN_APPS: &[&str] = &[
    "code", "cursor", "devenv", "idea64", "pycharm64", "webstorm64", "rider64", "clion64", "studio64", "sublime_text", "zed",
    "winword", "excel", "powerpnt", "acrobat", "acrord32", "sumatrapdf",
    "mspaint", "photoshop", "illustrator", "clipstudiopaint", "krita", "gimp", "blender", "unity", "unrealeditor", "godot", "aseprite", "inkscape", "affinity",
    "premiere pro", "afterfx", "resolve", "aviutl", "audacity", "reaper",
    "vlc", "mpc-hc64", "mpv", "musicbee", "foobar2000", "itunes", "applemusic",
];

/// 人と話すページ：ホスト（下のドメインも）と、道の始まり（空なら全部）
const TALK_PAGES: &[(&str, &str)] = &[
    ("mail.google.com", ""), ("chat.google.com", ""), ("meet.google.com", ""), ("messages.google.com", ""), ("voice.google.com", ""),
    ("outlook.com", ""), ("outlook.live.com", ""), ("outlook.office.com", ""), ("outlook.office365.com", ""), ("outlook.cloud.microsoft", ""),
    ("teams.microsoft.com", ""), ("teams.live.com", ""), ("teams.cloud.microsoft", ""), ("skype.com", ""),
    ("discord.com", "/channels"), ("discord.com", "/app"), ("discordapp.com", ""), ("slack.com", ""), ("line.me", ""), ("line.biz", ""), ("line.worksmobile.com", ""),
    ("zoom.us", ""), ("zoom.com", ""), ("webex.com", ""), ("whereby.com", ""), ("whatsapp.com", ""), ("telegram.org", ""), ("t.me", ""), ("signal.org", ""), ("messenger.com", ""),
    ("facebook.com", "/messages"), ("instagram.com", "/direct"), ("x.com", "/messages"), ("x.com", "/i/chat"), ("twitter.com", "/messages"), ("tiktok.com", "/messages"),
    ("linkedin.com", "/messaging"), ("reddit.com", "/message"), ("reddit.com", "/chat"), ("chat.reddit.com", ""), ("pixiv.net", "/messages.php"), ("bsky.app", "/messages"),
    ("chatwork.com", ""), ("pro.x.com", ""), ("tweetdeck.com", ""), ("remotedesktop.google.com", ""), ("zulipchat.com", ""), ("business.facebook.com", ""), ("mail.yahoo.co.jp", ""), ("mail.yahoo.com", ""), ("mail.proton.me", ""), ("icloud.com", "/mail"), ("mail.goo.ne.jp", ""), ("fastmail.com", ""), ("mail.nifty.com", ""),
    ("wechat.com", ""), ("wx.qq.com", ""), ("mail.qq.com", ""), ("band.us", ""), ("element.io", ""), ("guilded.gg", ""), ("gather.town", ""), ("ovice.com", ""),
];
/// 支払い・銀行・パスワードを扱うページのホスト
const PAY_PAGES: &[&str] = &[
    "paypal.com", "stripe.com", "pay.google.com", "payments.google.com", "wallet.google.com", "passwords.google.com", "myaccount.google.com", "accounts.google.com", "pay.amazon.co.jp", "pay.amazon.com",
    "paypay.ne.jp", "paypay-card.co.jp", "paypay-bank.co.jp", "rakuten-card.co.jp", "rakuten-bank.co.jp", "pay.rakuten.co.jp", "smbc.co.jp", "smbc-card.com", "mufg.jp", "mizuhobank.co.jp",
    "jp-bank.japanpost.jp", "resonabank.co.jp", "sbi-sec.co.jp", "netbk.co.jp", "rakuten-sec.co.jp", "jcb.co.jp", "saisoncard.co.jp", "eposcard.co.jp", "aeon.co.jp", "aeonbank.co.jp",
    "visa.com", "visa.co.jp", "mastercard.com", "americanexpress.com", "wise.com", "coincheck.com", "bitflyer.com", "vpass.ne.jp", "moneyforward.com", "zaim.net", "moneytree.jp", "freee.co.jp", "monex.co.jp", "matsui.co.jp", "nomura.co.jp", "daiwa.jp", "smbcnikko.co.jp", "aucfan.com", "kabu.com", "binance.com", "coinbase.com", "revolut.com", "kyash.co", "vault.bitwarden.com", "my.1password.com", "lastpass.com",
];
/// URL の中の、支払いを表すことば。これで始まることばに合う（`checkouts`・`paymentMethods` など）
const PAY_STEMS: &[&str] = &["checkout", "payment", "billing", "purchas", "invoice", "bank", "creditcard", "wallet", "kessai", "paypal"];
/// URL の中の、支払いを表すことば。ちょうど同じことばだけに合う
const PAY_WORDS: &[&str] = &["pay", "credit", "card", "cards", "buy", "cart", "spc", "order", "orders", "settlement"];
/// URL の中の、人と話すことを表すことば
const TALK_WORDS: &[&str] = &["message", "messages", "messaging", "messenger", "inbox", "dm", "dms", "pm", "pms", "chat", "chats", "mail", "mails", "email", "webmail", "roundcube", "conversation", "conversations", "channels", "meet", "meeting", "meetings"];
/// URL の中の、ログインを表すことば。これで始まることばに合う
const LOGIN_STEMS: &[&str] = &["login", "logon", "signin", "signup", "register", "password", "passwd", "passcode", "reset", "2fa", "mfa", "otp", "totp", "verif", "oauth", "sso", "credential", "token", "secret", "apikey", "authent", "authoriz"];
/// 題名の中の、支払いを表すことば
const PAY_TITLES: &[&str] = &["お支払", "支払い", "支払方法", "決済", "クレジットカード", "カード情報", "カード番号", "口座", "銀行", "バンキング", "ご注文内容", "注文の確定", "レジに進む", "checkout", "payment", "billing", "credit card", "bank account", "チェックアウト", "購入手続き", "残高", "明細", "振込", "振り込み", "入出金", "証券", "家計"];
/// 題名の中の、ログインと、鍵やパスワードを書いたファイルを表すことば
const LOGIN_TITLES: &[&str] = &["ログイン", "サインイン", "ログオン", "新規登録", "認証", "確認コード", "パスワード", "暗証番号", "ワンタイム", "login", "log in", "sign in", "signin", "sign up", "password", "passcode", "verification", "two-factor", "api key", "enter your code", ".env", "credential", "secret", "token", "id_rsa", "id_ed25519", ".pem", ".pfx", ".p12", ".ppk"];
/// 題名の中の、メール・メッセージを表すことば
const TALK_TITLES: &[&str] = &["受信", "inbox", "webmail", "ウェブメール", "ダイレクトメッセージ", "direct message"];

/// 実行ファイルの名前から、フォルダと .exe を除き、小文字にする
fn stem(exe: &str) -> String {
    let name = exe.trim().to_lowercase();
    let name = name.rsplit(['\\', '/']).next().unwrap_or("");
    name.strip_suffix(".exe").unwrap_or(name).to_string()
}

fn is(list: &[&str], name: &str) -> bool {
    list.contains(&name)
}

/// アプリの種類（話す係に渡すのは、名前ではなくこれだけ）
pub fn group(exe: &str) -> &'static str {
    const CODE: &[&str] = &["code", "cursor", "devenv", "idea64", "pycharm64", "webstorm64", "rider64", "clion64", "studio64", "sublime_text", "zed"];
    const WRITE: &[&str] = &["winword", "excel", "powerpnt", "notepad", "acrobat", "acrord32", "sumatrapdf", "onenote", "obsidian", "notion"];
    const DRAW: &[&str] = &["mspaint", "photoshop", "illustrator", "clipstudiopaint", "krita", "gimp", "blender", "unity", "unrealeditor", "godot", "aseprite", "inkscape", "affinity", "premiere pro", "afterfx", "resolve", "aviutl", "audacity", "reaper"];
    let name = stem(exe);
    match () {
        _ if is(TALK_APPS, &name) => "人と話すアプリ",
        _ if is(BROWSERS, &name) => "ブラウザ",
        _ if is(CODE, &name) => "プログラムを書くアプリ",
        _ if is(WRITE, &name) => "文書のアプリ",
        _ if is(DRAW, &name) => "絵や動画を作るアプリ",
        _ => "ほかのアプリ",
    }
}

fn has_any(text: &str, words: &[&str]) -> bool {
    let text = text.to_lowercase();
    words.iter().any(|w| text.contains(w))
}

/// 使う人が「見せてよい」と決められるアプリか。人と話すもの・秘密を扱うもの・ブラウザ・中で何が動いているか分からないものは、決められない
pub fn may_choose(exe: &str) -> bool {
    let name = stem(exe);
    !name.is_empty() && ![TALK_APPS, SECRET_APPS, BROWSERS, HOSTS].iter().any(|list| is(list, &name))
}

/// 見せてよいか。`blocked` は触らせないアプリ、`chosen` は使う人が「見せてよい」と決めたアプリ
pub fn judge(front: &Front, blocked: &[String], chosen: &[String]) -> Seen {
    let name = stem(&front.exe);
    if front.own {
        return Seen::Hidden(Hide::Own);
    }
    if name.is_empty() {
        return Seen::Hidden(Hide::Unread);
    }
    if crate::blocked::is_blocked(&front.exe, blocked) {
        return Seen::Hidden(Hide::Blocked);
    }
    if is(SECRET_APPS, &name) {
        return Seen::Hidden(Hide::Secret);
    }
    if is(TALK_APPS, &name) {
        return Seen::Talking;
    }
    if is(BROWSERS, &name) {
        let Some(tab) = front.tab.as_ref().filter(|tab| same_page(&front.title, tab)) else {
            return Seen::Hidden(Hide::Browser);
        };
        if let Some(seen) = page(&tab.url) {
            return seen;
        }
    } else if is(HOSTS, &name) || !(is(KNOWN_APPS, &name) || chosen.iter().any(|a| stem(a) == name)) {
        return Seen::Hidden(Hide::UnknownApp);
    }
    if let Some(seen) = worded(&front.title) {
        return seen;
    }
    match front.password {
        Some(false) => Seen::Show,
        Some(true) => Seen::Hidden(Hide::Password),
        None => Seen::Hidden(Hide::PasswordUnknown),
    }
}

/// 動画を見るためのページ：ホスト（`www.` は除く。ほかの下のドメインは合わない）と、道の始まり。
/// ここの音は、通話でもボイスメッセージでもないと分かる。知らないページの音は、使わない
const VIDEO_PAGES: &[(&str, &str)] = &[
    ("youtube.com", "/watch"), ("youtube.com", "/shorts/"), ("youtube.com", "/live/"), ("m.youtube.com", "/watch"),
    ("nicovideo.jp", "/watch/"), ("live.nicovideo.jp", "/watch/"), ("twitch.tv", "/"), ("vimeo.com", "/"), ("dailymotion.com", "/video/"), ("bilibili.com", "/video/"),
    ("abema.tv", "/"), ("tver.jp", "/"), ("netflix.com", "/watch/"), ("amazon.co.jp", "/gp/video/"), ("primevideo.com", "/"), ("disneyplus.com", "/"), ("hulu.jp", "/"), ("video.unext.jp", "/"),
    ("animestore.docomo.ne.jp", "/"), ("crunchyroll.com", "/watch/"), ("plus.nhk.jp", "/"), ("ted.com", "/talks/"), ("udemy.com", "/course/"), ("coursera.org", "/learn/"),
];

/// 音を出しているタブが、動画のページで、見せてよいものか
pub fn video(tab: &Tab) -> bool {
    let Ok(url) = tauri::Url::parse(&tab.url) else { return false };
    let host = url.host_str().unwrap_or("").to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    !tab.incognito
        && url.scheme() == "https"
        && VIDEO_PAGES.iter().any(|(site, start)| *site == host && url.path().starts_with(start))
        && page(&tab.url).is_none()
        && worded(&tab.title).is_none()
}

/// 通話のアプリ。見せない見分け（`TALK_APPS`）は広めなので、聞いてよいほうは別に、短く決める
const CALL_APPS: &[&str] = &[
    "discord", "discordptb", "discordcanary", "vesktop", "line", "slack", "teams", "ms-teams", "msteams", "zoom", "skype", "webex", "ciscocollabhost", "telegram", "whatsapp", "whatsapp.root", "signal", "messenger",
    "wechat", "weixin", "kakaotalk", "viber", "element", "guilded", "teamspeak", "teamspeak3", "ts3client_win64", "mumble",
];
/// 通話できるページ：ホスト（下のドメインも）・道の始まり・道が会議を表すか（表さないものは、通話したまま別の会話を開くと道が変わる）
const CALL_PAGES: &[(&str, &str, bool)] = &[
    ("meet.google.com", "/", true), ("teams.microsoft.com", "/", false), ("teams.live.com", "/", false), ("teams.cloud.microsoft", "/", false), ("discord.com", "/channels/", false), ("app.zoom.us", "/wc/", true),
    ("whereby.com", "/", true), ("webex.com", "/", true), ("app.slack.com", "/", false), ("messenger.com", "/", false), ("web.whatsapp.com", "/", false), ("app.gather.town", "/", true), ("ovice.com", "/", true),
];

/// 通話のアプリか
pub fn calls(exe: &str) -> bool {
    is(CALL_APPS, &stem(exe))
}

/// 通話できるページなら、そのサイトと、会議を表す道
pub fn call_place(url: &str) -> Option<(&'static str, String)> {
    let url = tauri::Url::parse(url).ok().filter(|url| url.scheme() == "https")?;
    let host = url.host_str().unwrap_or("").to_lowercase();
    let (site, _, meeting) = CALL_PAGES.iter().find(|(site, start, _)| (host == *site || host.ends_with(&format!(".{site}"))) && url.path().starts_with(start))?;
    Some((*site, if *meeting { url.path().to_string() } else { String::new() }))
}

/// 音を出していたら、だれかと話しているかもしれないアプリか。Chrome のほかのブラウザと、中で何が動いているか分からないものも（聞くだけの通話かもしれない）
pub fn may_talk(exe: &str) -> bool {
    let name = stem(exe);
    name != "chrome" && [TALK_APPS, BROWSERS, HOSTS].iter().any(|list| is(list, &name))
}

/// 題名（か、読める形に直した URL）の中のことばで、見せないと分かるもの
fn worded(text: &str) -> Option<Seen> {
    if has_any(text, TALK_TITLES) {
        return Some(Seen::Talking);
    }
    if has_any(text, PAY_TITLES) {
        return Some(Seen::Hidden(Hide::Payment));
    }
    has_any(text, LOGIN_TITLES).then_some(Seen::Hidden(Hide::Login))
}

/// 拡張が答えたタブが、前にあるウィンドウのものか。Chrome のウィンドウの題名は「タブの題名 - Google Chrome」
fn same_page(window: &str, tab: &Tab) -> bool {
    let title = tab.title.trim();
    !tab.incognito && !title.is_empty() && window.trim().strip_prefix(title) == Some(" - Google Chrome")
}

/// `%E3%81%82` の形を、もとの文字に戻す。戻せないものは、そのまま。大文字と小文字は、呼ぶ側でそろえる
fn decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let code = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten().and_then(|hex| u8::from_str_radix(hex, 16).ok());
        out.push(code.unwrap_or(bytes[i]));
        i += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// ページの場所から、見せないと分かるもの。分からなければ None（ほかの見分けに進む）
fn page(url: &str) -> Option<Seen> {
    let Ok(url) = tauri::Url::parse(url) else { return Some(Seen::Hidden(Hide::Page)) };
    let host = url.host_str().map(|h| h.trim_end_matches('.').to_lowercase()).filter(|_| matches!(url.scheme(), "http" | "https"));
    let Some(host) = host else { return Some(Seen::Hidden(Hide::Page)) };
    let within = |site: &str| host == site || host.strip_suffix(site).is_some_and(|sub| sub.ends_with('.'));
    let path = decoded(url.path()).to_lowercase();
    // 「/messages」は「/messages/123」に合い、「/messagesabc」には合わない
    let under = |start: &str| path.strip_prefix(start).is_some_and(|rest| start.is_empty() || rest.is_empty() || rest.starts_with('/'));
    // 2 回符号にしてあるもの（%252F など）も読めるように、2 回戻す
    let written = decoded(&decoded(&format!("{} {} {}", url.path(), url.query().unwrap_or(""), url.fragment().unwrap_or(""))));
    let place = written.to_lowercase();
    // 「directMessages」「cardInfo」のようにつながったものは、大文字の前で切ったことばも見る。
    // 2 文字以下は、動画の番号などにたまたま出るので、切ったほうでは見ない
    let mut cut = String::new();
    for (i, c) in written.char_indices() {
        if c.is_ascii_uppercase() && written[..i].ends_with(|before: char| before.is_ascii_lowercase()) {
            cut.push(' ');
        }
        cut.push(c.to_ascii_lowercase());
    }
    let mut words: Vec<&str> = place.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    words.extend(cut.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| w.len() > 2));
    // webmail1.example.com・web-mail.example.com のように、数字や「-」が付くこともある
    let parts: Vec<&str> = host.split(['.', '-']).map(|part| part.trim_end_matches(|c: char| c.is_ascii_digit())).collect();
    if TALK_PAGES.iter().any(|(site, start)| within(site) && under(start))
        || words.iter().chain(&parts).any(|word| is(TALK_WORDS, word))
        || parts.iter().any(|part| part.ends_with("chat") || part.ends_with("mail"))
    {
        return Some(Seen::Talking);
    }
    let starts = |stems: &[&str], word: &str| stems.iter().any(|stem| word.starts_with(stem));
    if PAY_PAGES.iter().any(|site| within(site))
        || words.iter().chain(&parts).any(|word| is(PAY_WORDS, word) || starts(PAY_STEMS, word))
        || parts.iter().any(|part| part.contains("bank"))
    {
        return Some(Seen::Hidden(Hide::Payment));
    }
    // 「sign-in」「log_in」のように分かれるものは、つないで見る
    let joined = words.windows(2).any(|pair| matches!(pair, ["sign" | "log", "in" | "on" | "up"] | ["api", "key" | "keys"]));
    if joined || words.iter().chain(&parts).any(|word| starts(LOGIN_STEMS, word) || matches!(*word, "auth" | "accounts")) || parts.contains(&"id") {
        return Some(Seen::Hidden(Hide::Login));
    }
    worded(&place)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(exe: &str) -> Front {
        Front { exe: exe.into(), title: "作った例".into(), password: Some(false), ..Default::default() }
    }

    fn web(url: &str) -> Front {
        let title = "作ったページ".to_string();
        let tab = Tab { id: 1, window: 1, url: url.into(), title: title.clone(), incognito: false };
        Front { exe: "chrome.exe".into(), title: format!("{title} - Google Chrome"), tab: Some(tab), password: Some(false), ..Default::default() }
    }

    fn see(front: &Front) -> Seen {
        judge(front, &[], &[])
    }

    #[test]
    fn shows_only_what_is_known_to_be_fine() {
        assert_eq!(see(&app("Code.exe")), Seen::Show);
        // ふつうのページまで、全部見せなくなっていないか
        for url in ["https://example.com/articles/1", "https://www.youtube.com/watch?v=abc", "https://github.com/example/repo/issues/1", "https://ja.wikipedia.org/wiki/猫", "https://www.nicovideo.jp/watch/sm9", "https://docs.rs/serde/latest/serde/", "https://example.com/news?id=3&userId=4"] {
            assert_eq!(see(&web(url)), Seen::Show, "{url}");
        }
        assert_eq!(see(&app("some-game.exe")), Seen::Hidden(Hide::UnknownApp));
        assert_eq!(judge(&app("Some-Game.exe"), &[], &["some-game.exe".into()]), Seen::Show);
        assert_eq!(see(&app("")), Seen::Hidden(Hide::Unread));
        assert_eq!(see(&Front::default()), Seen::Hidden(Hide::Unread));
        assert_eq!(see(&Front { own: true, ..app("nemu.exe") }), Seen::Hidden(Hide::Own));
    }

    #[test]
    fn groups_never_name_the_app() {
        assert_eq!(group(r"C:\Apps\Code.exe"), "プログラムを書くアプリ");
        assert_eq!(group("Discord.exe"), "人と話すアプリ");
        for exe in ["keepassxc.exe", "secret-game.exe", ""] {
            assert_eq!(group(exe), "ほかのアプリ");
        }
    }

    #[test]
    fn people_talking_are_never_shown() {
        for exe in ["Discord.exe", "LINE.exe", "slack.exe", "ms-teams.exe", "Zoom.exe", "OUTLOOK.EXE", "olk.exe", "thunderbird.exe", "WhatsApp.Root.exe"] {
            assert_eq!(see(&app(exe)), Seen::Talking, "{exe}");
            // 「見せてよい」に書いてあっても、見せない
            assert_eq!(judge(&app(exe), &[], &[exe.to_lowercase()]), Seen::Talking, "{exe}");
            assert!(!may_choose(exe));
        }
        for url in [
            "https://mail.google.com/mail/u/0/#inbox", "https://discord.com/channels/@me", "https://app.slack.com/client/T0/C0", "https://x.com/messages/1-2", "https://x.com/i/chat/1",
            "https://www.instagram.com/direct/inbox/", "https://meet.google.com/abc-defg-hij", "https://us02web.zoom.us/j/1", "https://webmail.example.ac.jp/", "https://www.facebook.com/messages/t/1", "https://MAIL.google.com./",
            "https://www.airbnb.jp/messages", "https://misskey.example/chat", "https://business.facebook.com/latest/inbox/all", "https://mattermost.example.com/team/channels/town-square", "https://xxx.zulipchat.com/",
            "https://web-mail.example.ac.jp/", "https://webmail1.example.com/", "https://example.com/roundcube/?_task=mail&_action=show", "https://remotedesktop.google.com/access/session/1", "https://pro.x.com/i/decks/1",
            "https://example.com/#!/dm/3", "https://example.com/a%2Fmessages%2F1", "https://example.com/a%252Fmessages",
            "https://example.com/directMessages/1", "https://example.com/privateMessages", "https://forum.example.com/ucp.php?i=pm&mode=view",
        ] {
            assert_eq!(see(&web(url)), Seen::Talking, "{url}");
        }
        let mut inbox = web("https://example.com/box");
        inbox.title = "受信箱 (3) - Google Chrome".into();
        inbox.tab.as_mut().unwrap().title = "受信箱 (3)".into();
        assert_eq!(see(&inbox), Seen::Talking);
        // 名前が似ているだけのページは、別のもの
        assert_eq!(see(&web("https://x.com/messagesabc")), Seen::Show);
        assert_eq!(see(&web("https://notdiscord.com/about")), Seen::Show);
    }

    #[test]
    fn a_browser_needs_a_confirmed_normal_tab() {
        let hidden = Seen::Hidden(Hide::Browser);
        for exe in ["chrome.exe", "msedge.exe", "firefox.exe", "brave.exe"] {
            assert_eq!(see(&app(exe)), hidden, "{exe}");
            assert!(!may_choose(exe));
        }
        let good = web("https://example.com/");
        let mut secret = good.clone();
        secret.tab.as_mut().unwrap().incognito = true;
        assert_eq!(see(&secret), hidden);
        // 拡張が答えたタブと、前にあるウィンドウの題名が違う
        assert_eq!(see(&Front { title: "ほかのページ - Google Chrome".into(), ..good.clone() }), hidden);
        assert_eq!(see(&Front { title: "作ったページ - 別の件 - Google Chrome".into(), ..good.clone() }), hidden);
        assert_eq!(see(&Front { title: "作ったページのつづき - Google Chrome".into(), ..good.clone() }), hidden);
        let mut untitled = good.clone();
        untitled.tab.as_mut().unwrap().title.clear();
        assert_eq!(see(&untitled), hidden);
        // 設定の画面・手元のファイルなど
        for url in ["chrome://settings/passwords", "file:///C:/secret.txt", "about:blank", "", "view-source:https://example.com/", "chrome-extension://abc/vault.html"] {
            assert_eq!(see(&web(url)), Seen::Hidden(Hide::Page), "{url}");
        }
    }

    #[test]
    fn payments_and_passwords_are_not_shown() {
        for url in [
            "https://www.paypal.com/jp/home", "https://checkout.stripe.com/c/1", "https://shop.example.com/checkout/2", "https://example.com/account/billing", "https://example.com/a?step=payment",
            "https://www.amazon.co.jp/gp/buy/spc/handlers/display.html", "https://direct.example-bank.co.jp/login", "https://example.com/#/payment",
            "https://shop.example.com/checkouts/cn/abc/information", "https://example.com/account/paymentMethods", "https://moneyforward.com/", "https://www.sevenbank.co.jp/", "https://sonybank.jp/", "https://shop.example.jp/お支払い/", "https://example.com/mypage/cardInfo", "https://www.vpass.ne.jp/",
        ] {
            assert_eq!(see(&web(url)), Seen::Hidden(Hide::Payment), "{url}");
        }
        assert_eq!(see(&Front { title: "カード番号の入力".into(), ..app("Code.exe") }), Seen::Hidden(Hide::Payment));
        for url in [
            "https://example.com/login", "https://example.com/users/sign_in", "https://example.com/log-in", "https://example.com/2fa", "https://accounts.example.com/", "https://login.example.com/x", "https://example.com/?next=password_reset",
            "https://example.com/settings/api-keys", "https://example.com/パスワード/", "https://example.com/authenticate", "https://example.com/oauth/authorize", "https://example.com/authentication", "https://id.example.com/",
        ] {
            assert_eq!(see(&web(url)), Seen::Hidden(Hide::Login), "{url}");
        }
        for title in [".env.local - app - Visual Studio Code", "credentials.json - app - Visual Studio Code", "id_rsa - app - Visual Studio Code"] {
            assert_eq!(see(&Front { title: title.into(), ..app("Code.exe") }), Seen::Hidden(Hide::Login), "{title}");
        }
        assert_eq!(see(&Front { title: "認証コードの入力".into(), ..app("Code.exe") }), Seen::Hidden(Hide::Login));
        assert_eq!(see(&Front { password: Some(true), ..web("https://example.com/") }), Seen::Hidden(Hide::Password));
        assert_eq!(see(&Front { password: None, ..web("https://example.com/") }), Seen::Hidden(Hide::PasswordUnknown));
        assert_eq!(see(&Front { password: None, ..app("Code.exe") }), Seen::Hidden(Hide::PasswordUnknown));
        for exe in ["1Password.exe", "KeePassXC.exe", "CredentialUIBroker.exe"] {
            assert_eq!(judge(&app(exe), &[], &[exe.into()]), Seen::Hidden(Hide::Secret));
        }
    }

    /// 触らせないアプリは、見せてよいと分かっているアプリでも、確かめられたタブでも見せない
    #[test]
    fn blocked_apps_come_first() {
        let blocked = ["code.exe".to_string(), "Chrome".into(), "discord".into()];
        for front in [app("Code.exe"), web("https://example.com/"), app("Discord.exe")] {
            assert_eq!(judge(&front, &blocked, &["code.exe".into()]), Seen::Hidden(Hide::Blocked));
        }
    }

    /// 中で何が動いているか分からないものは、使う人にも選ばせない
    #[test]
    fn windows_that_hold_other_apps_stay_hidden() {
        for exe in ["ApplicationFrameHost.exe", "msedgewebview2.exe", "javaw.exe", "mstsc.exe", "obs64.exe", "rustdesk.exe"] {
            assert_eq!(judge(&app(exe), &[], &[exe.into()]), Seen::Hidden(Hide::UnknownApp));
            assert!(!may_choose(exe));
        }
        for exe in ["vesktop.exe", "beeper.exe", "ferdium.exe", "sleipnir.exe", "browser.exe", "dnplayer.exe"] {
            assert!(!may_choose(exe), "{exe}");
        }
        assert!(may_choose("some-game.exe") && !may_choose(""));
    }

    /// 一覧に、書き間違い（大文字・.exe）や、2 つの一覧にまたがるものがないか
    #[test]
    fn the_lists_are_clean() {
        let lists = [TALK_APPS, SECRET_APPS, BROWSERS, HOSTS, KNOWN_APPS];
        for (i, list) in lists.iter().enumerate() {
            for name in *list {
                assert_eq!(&stem(name), name);
                assert!(lists.iter().skip(i + 1).all(|other| !is(other, name)), "{name} が 2 つの一覧にある");
            }
        }
    }
}
