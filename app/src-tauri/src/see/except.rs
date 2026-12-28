//! 見せない画面の見分け。前にあるウィンドウの題名と画像を、AI に見せてよいかを決める。
//!
//! 迷ったら見せない。見せるのは、次のどれにも当たらないと確かめられたときだけ：
//! - 使う人が「触らせないアプリ」に入れたもの・パスワードを管理するアプリ
//! - メッセージ・メール・通話・会議（「だれかと話している」とだけ分かる）
//! - NEMU. の拡張で、ふつうのウィンドウの、選ばれているタブだと確かめられなかったブラウザ（シークレットウィンドウもここに入る）
//! - パスワードの欄が見えている、または、あるかを確かめられない画面
//! - 支払い・銀行の画面
//! - 種類を知らないアプリ（使う人が「見せてよい」と決めたものは除く）
//!
//! 防ぎきれないもの：ふつうのページの中の DM の小窓、配信のコメント、題名やファイル名に入った人の名前。設定の画面にも書いてある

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
    /// パスワードの欄が見えている
    Password,
    /// パスワードの欄があるかを確かめられない
    PasswordUnknown,
    /// 種類を知らないアプリ
    UnknownApp,
}

/// メッセージ・メール・通話・会議のアプリ
const TALK_APPS: &[&str] = &[
    "discord", "discordptb", "discordcanary", "line", "slack", "teams", "ms-teams", "msteams", "zoom", "cpthost", "skype", "webex", "webexhost", "ciscocollabhost",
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
    "chrome", "msedge", "firefox", "brave", "opera", "opera_gx", "vivaldi", "arc", "chromium", "iexplore", "librewolf", "waterfox", "floorp", "zen", "thorium", "tor", "sidekick", "whale", "duckduckgo", "comet", "dia",
];
/// 中でいろいろなアプリが動くもの。名前だけでは、何の画面か分からない
const HOSTS: &[&str] = &[
    "applicationframehost", "msedgewebview2", "electron", "java", "javaw", "python", "pythonw", "node", "dllhost", "rundll32", "wwahost", "mmc", "mstsc", "msrdc", "vmconnect", "virtualboxvm", "vmware",
    "anydesk", "teamviewer", "parsecd", "scrcpy", "hd-player", "chrome_proxy", "msedge_proxy", "explorer",
];
/// 題名と画面を見せてよいと分かっているアプリ。ほかは、使う人が決める
const KNOWN_APPS: &[&str] = &[
    "code", "cursor", "devenv", "idea64", "pycharm64", "webstorm64", "rider64", "clion64", "studio64", "sublime_text", "zed",
    "winword", "excel", "powerpnt", "acrobat", "acrord32", "sumatrapdf",
    "mspaint", "photoshop", "illustrator", "clipstudiopaint", "krita", "gimp", "blender", "unity", "unrealeditor", "godot", "aseprite", "inkscape", "affinity",
    "premiere pro", "afterfx", "resolve", "aviutl", "audacity", "reaper", "obs64",
    "vlc", "mpc-hc64", "mpv", "musicbee", "foobar2000", "spotify", "itunes", "applemusic",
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
    ("chatwork.com", ""), ("mail.yahoo.co.jp", ""), ("mail.yahoo.com", ""), ("mail.proton.me", ""), ("icloud.com", "/mail"), ("mail.goo.ne.jp", ""), ("fastmail.com", ""), ("mail.nifty.com", ""),
    ("wechat.com", ""), ("wx.qq.com", ""), ("mail.qq.com", ""), ("band.us", ""), ("element.io", ""), ("guilded.gg", ""), ("gather.town", ""), ("ovice.com", ""),
];
/// 支払い・銀行・パスワードを扱うページのホスト
const PAY_PAGES: &[&str] = &[
    "paypal.com", "stripe.com", "pay.google.com", "payments.google.com", "wallet.google.com", "passwords.google.com", "myaccount.google.com", "accounts.google.com", "pay.amazon.co.jp", "pay.amazon.com",
    "paypay.ne.jp", "paypay-card.co.jp", "paypay-bank.co.jp", "rakuten-card.co.jp", "rakuten-bank.co.jp", "pay.rakuten.co.jp", "smbc.co.jp", "smbc-card.com", "mufg.jp", "mizuhobank.co.jp",
    "jp-bank.japanpost.jp", "resonabank.co.jp", "sbi-sec.co.jp", "netbk.co.jp", "rakuten-sec.co.jp", "jcb.co.jp", "saisoncard.co.jp", "eposcard.co.jp", "aeon.co.jp", "aeonbank.co.jp",
    "visa.com", "visa.co.jp", "mastercard.com", "americanexpress.com", "wise.com", "coincheck.com", "bitflyer.com", "vault.bitwarden.com", "my.1password.com", "lastpass.com",
];
/// URL の道・問い合わせの中の、支払いを表すことば（区切りで挟まれたことばとして見る）
const PAY_WORDS: &[&str] = &["checkout", "payment", "payments", "pay", "billing", "purchase", "invoice", "invoices", "bank", "banking", "creditcard", "credit", "card", "cards", "wallet", "buy", "spc", "order", "orders", "settlement", "kessai"];
/// 題名の中の、支払いを表すことば
const PAY_TITLES: &[&str] = &["お支払", "支払い", "支払方法", "決済", "クレジットカード", "カード情報", "カード番号", "口座", "銀行", "バンキング", "ご注文内容", "注文の確定", "レジに進む", "checkout", "payment", "billing", "credit card", "bank account", "パスワード", "password", "暗証番号", "ワンタイム"];
/// 題名の中の、メール・メッセージを表すことば
const TALK_TITLES: &[&str] = &["受信トレイ", "受信箱", "inbox", "webmail", "ウェブメール", "ダイレクトメッセージ", "direct message"];

/// 実行ファイルの名前から、フォルダと .exe を除き、小文字にする
fn stem(exe: &str) -> String {
    let name = exe.trim().to_lowercase();
    let name = name.rsplit(['\\', '/']).next().unwrap_or("");
    name.strip_suffix(".exe").unwrap_or(name).to_string()
}

fn is(list: &[&str], name: &str) -> bool {
    list.contains(&name)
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
    if has_any(&front.title, TALK_TITLES) {
        return Seen::Talking;
    }
    if has_any(&front.title, PAY_TITLES) {
        return Seen::Hidden(Hide::Payment);
    }
    match front.password {
        Some(false) => Seen::Show,
        Some(true) => Seen::Hidden(Hide::Password),
        None => Seen::Hidden(Hide::PasswordUnknown),
    }
}

/// 拡張が答えたタブが、前にあるウィンドウのものか。ウィンドウの題名は「タブの題名 - Google Chrome」の形
fn same_page(window: &str, tab: &Tab) -> bool {
    let title = tab.title.trim();
    !tab.incognito && !title.is_empty() && window.trim().strip_prefix(title).is_some_and(|rest| rest.is_empty() || rest.starts_with(" -") || rest.starts_with(" –") || rest.starts_with(" —"))
}

/// ページの場所から、見せないと分かるもの。分からなければ None（ほかの見分けに進む）
fn page(url: &str) -> Option<Seen> {
    let Ok(url) = tauri::Url::parse(url) else { return Some(Seen::Hidden(Hide::Page)) };
    let host = url.host_str().map(|h| h.trim_end_matches('.').to_lowercase()).filter(|_| matches!(url.scheme(), "http" | "https"));
    let Some(host) = host else { return Some(Seen::Hidden(Hide::Page)) };
    let within = |site: &str| host == site || host.strip_suffix(site).is_some_and(|sub| sub.ends_with('.'));
    let path = url.path().to_lowercase();
    // 「/messages」は「/messages/123」に合い、「/messagesabc」には合わない
    let under = |start: &str| path.strip_prefix(start).is_some_and(|rest| start.is_empty() || rest.is_empty() || rest.starts_with('/'));
    if TALK_PAGES.iter().any(|(site, start)| within(site) && under(start)) {
        return Some(Seen::Talking);
    }
    // 名前の分からないところに置いたメールのページ（mail.example.ac.jp・webmail.example.com など）
    if host.split('.').any(|part| matches!(part, "mail" | "webmail" | "email" | "roundcube" | "chat" | "meet" | "messages")) {
        return Some(Seen::Talking);
    }
    let words = format!("{path} {} {}", url.query().unwrap_or(""), url.fragment().unwrap_or("")).to_lowercase();
    let pays = words.split(|c: char| !c.is_ascii_alphanumeric()).any(|word| is(PAY_WORDS, word))
        || host.split(['.', '-']).any(|part| matches!(part, "pay" | "payment" | "payments" | "checkout" | "billing" | "bank" | "secure"));
    (pays || PAY_PAGES.iter().any(|site| within(site))).then_some(Seen::Hidden(Hide::Payment))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(exe: &str) -> Front {
        Front { exe: exe.into(), title: "作った例".into(), password: Some(false), ..Default::default() }
    }

    fn web(url: &str) -> Front {
        let title = "作ったページ".to_string();
        let tab = Tab { url: url.into(), title: title.clone(), incognito: false };
        Front { exe: "chrome.exe".into(), title: format!("{title} - Google Chrome"), tab: Some(tab), password: Some(false), ..Default::default() }
    }

    fn see(front: &Front) -> Seen {
        judge(front, &[], &[])
    }

    #[test]
    fn shows_only_what_is_known_to_be_fine() {
        assert_eq!(see(&app("Code.exe")), Seen::Show);
        assert_eq!(see(&web("https://example.com/articles/1")), Seen::Show);
        assert_eq!(see(&app("some-game.exe")), Seen::Hidden(Hide::UnknownApp));
        assert_eq!(judge(&app("Some-Game.exe"), &[], &["some-game.exe".into()]), Seen::Show);
        assert_eq!(see(&app("")), Seen::Hidden(Hide::Unread));
        assert_eq!(see(&Front::default()), Seen::Hidden(Hide::Unread));
        assert_eq!(see(&Front { own: true, ..app("nemu.exe") }), Seen::Hidden(Hide::Own));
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
        ] {
            assert_eq!(see(&web(url)), Seen::Talking, "{url}");
        }
        let mut inbox = web("https://example.com/box");
        inbox.title = "受信トレイ (3) - Google Chrome".into();
        inbox.tab.as_mut().unwrap().title = "受信トレイ (3)".into();
        assert_eq!(see(&inbox), Seen::Talking);
        // 名前が似ているだけのページは、別のもの
        assert_eq!(see(&web("https://x.com/messagesabc")), Seen::Show);
        assert_eq!(see(&web("https://notdiscord.com/channels")), Seen::Show);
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
        ] {
            assert_eq!(see(&web(url)), Seen::Hidden(Hide::Payment), "{url}");
        }
        assert_eq!(see(&Front { title: "カード番号の入力".into(), ..app("Code.exe") }), Seen::Hidden(Hide::Payment));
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
        for exe in ["ApplicationFrameHost.exe", "msedgewebview2.exe", "javaw.exe", "mstsc.exe"] {
            assert_eq!(judge(&app(exe), &[], &[exe.into()]), Seen::Hidden(Hide::UnknownApp));
            assert!(!may_choose(exe));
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
