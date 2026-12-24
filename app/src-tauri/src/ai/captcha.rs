//! ロボット確認（CAPTCHA）が出たら、AI に解かせずに使う人に頼む（#371）。
//!
//! CAPTCHA は人が解くためのもの。AI が操作したあとに読んだ画面に CAPTCHA が出ていたら、作業を止めて「確認待ち」になり、
//! CAPTCHA のウィンドウを使う人の画面に出して、チャットの OK／やめる のカードで頼む（`confirm::ask`）。
//! 使う人が解いて OK を押したら、画面を読み直して AI に続けてもらう。やめるなら、AI にここでやめてもらう。
//! 「全部任せる（フルアクセスモード）」がオンでも聞く（AI には解けないし、解かせない）。

use crate::confirm;
use crate::messages::AgentState;
use crate::perform::Performer;
use crate::screen::Screen;
use super::look::look;
use super::STOP;

/// 使う人に頼むことば（NEMU. が言い、チャットのカードにも出る）
const QUESTION: &str = "ロボット確認が出たよ。解いてくれる？ 解けたら OK を押してね";

/// タイトルにあれば CAPTCHA のページとみなすことば（Google の「通常と異なるトラフィック」、Cloudflare の確認のページ）
const TITLE_SIGNS: [&str; 4] = ["google.com/sorry", "Just a moment", "しばらくお待ちください", "Attention Required"];

/// 画面の一覧のどこかにあれば CAPTCHA が出ているとみなすことば（reCAPTCHA・hCaptcha・Cloudflare のチェックボックスと、Google の知らせ）。
/// 記事の中の「CAPTCHA」という言葉だけでは止めないよう、確認の部品に出る文だけにする
const PAGE_SIGNS: [&str; 9] = [
    "私はロボットではありません",
    "I'm not a robot",
    "通常と異なるトラフィック",
    "unusual traffic from your computer network",
    "人間であることを確認",
    "Verify you are human",
    "I am human",
    "ロボットによる操作ではないことを確認",
    "画像をすべて選択",
];

/// AI に返す画面の一覧（`look` の形。1行目が「いまの画面: タイトル」）に、CAPTCHA が出ているか
pub(super) fn found(screen_text: &str) -> bool {
    let title = screen_text
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("いまの画面: "))
        .unwrap_or("");
    TITLE_SIGNS.iter().any(|sign| title.contains(sign)) || PAGE_SIGNS.iter().any(|sign| screen_text.contains(sign))
}

/// CAPTCHA が出たので、使う人に頼む。返すのは AI への返事（画面を読み直した一覧か、やめてという知らせ）
pub(super) fn ask_user(performer: &Performer, screen: &mut Screen) -> Result<String, String> {
    // 裏で操作していたら、CAPTCHA のウィンドウを使う人の画面に戻して前に出す。
    // 次の操作のときに、裏で操作するならまた「NEMU.」の仮想デスクトップに移す（`act` の `go_away`）
    screen.hand_over();
    let solved = confirm::ask(performer.app(), QUESTION, AgentState::Working, || {
        STOP.load(std::sync::atomic::Ordering::Relaxed)
    });
    if !solved {
        return Ok(
            "ロボット確認（CAPTCHA）が出たので使う人に頼んだが、解いてもらえなかった。ロボット確認は自分で解かない。ここでやめて、ロボット確認が出て進めなかったと答える。"
                .into(),
        );
    }
    Ok(format!(
        "ロボット確認（CAPTCHA）が出たので、使う人に解いてもらった。いまの画面を見て、続きをする。\n{}",
        look(screen)?
    ))
}

#[cfg(test)]
mod tests {
    use super::found;

    #[test]
    fn finds_google_unusual_traffic_page() {
        let text = "いまの画面: https://www.google.com/sorry/index?continue=... - Google Chrome\n\
                    1 text \"お使いのコンピュータ ネットワークから通常と異なるトラフィックが検出されました\"\n";
        assert!(found(text));
    }

    /// 実機で本物の CAPTCHA が出たときに AI に返した画面の一覧（2026年12月9日の `logs\nemu-ai-*.log` から、検索のことばを短くした）
    #[test]
    fn finds_the_page_seen_on_a_real_machine() {
        let text = "いまの画面: スピッツ ロビンソンgoogle.com/sorry/index?continue=https://www.google.com/search?q=... - Google Chrome\n\
                    8 textbox \"アドレス検索バー\" 入っている文字=\"google.com/sorry/index?continue=https://www.google.com/search…\"\n\
                    12 checkbox \"私はロボットではありません\"\n";
        assert!(found(text));
    }

    #[test]
    fn finds_recaptcha_checkbox() {
        let text = "いまの画面: ログイン - Google Chrome\n3 checkbox \"私はロボットではありません\"\n";
        assert!(found(text));
    }

    #[test]
    fn finds_cloudflare_check_by_title() {
        assert!(found("いまの画面: Just a moment... - Google Chrome\n"));
    }

    #[test]
    fn ignores_pages_that_only_talk_about_captcha() {
        let text = "いまの画面: CAPTCHA とは - Wikipedia - Google Chrome\n\
                    1 text \"CAPTCHA は、人間とコンピュータを見分けるためのテスト\"\n";
        assert!(!found(text));
    }

    #[test]
    fn ignores_ordinary_pages() {
        let text = "いまの画面: 明日の天気 - Google 検索 - Google Chrome\n1 link \"tenki.jp\"\n";
        assert!(!found(text));
    }
}
