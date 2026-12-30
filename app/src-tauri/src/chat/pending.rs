//! 声で話しかけられたことばは、返すと決まってからチャットに出す（決定 100）。返事が PASS なら、チャットにも記録にも残さない。
//! ここで持つことばは、決まるまでメモリーに置くだけ

use super::{Heard, INBOX};

/// 返事が決まったら呼ぶ、記録（`who.rs`）。true なら、話しかけられたことばとして残してよい
pub type Record = Box<dyn FnOnce(bool) + Send>;

/// まだチャットに出すか決まっていないことば。`pass` を呼ばずに捨てると、出す（失敗したときも、話しかけたことばは見せる）
pub struct Pending {
    line: Option<Heard>,
    records: Vec<Record>,
    /// この返事だけに一緒に渡す文（流したばかりの本人のことば）
    pub(super) recalled: Option<String>,
}

impl Pending {
    pub(super) fn new(line: Heard, records: Vec<Record>) -> Self {
        Self { line: Some(line), records, recalled: None }
    }

    /// まだ出していないか
    pub(super) fn waiting(&self) -> bool {
        self.line.is_some()
    }

    /// チャットに出す（何度呼んでも 1 回だけ）。出したら true
    pub(super) fn show(&mut self) -> bool {
        let Some(line) = self.line.take() else { return false };
        if let Ok(mut inbox) = INBOX.lock() {
            inbox.heard.push(line);
        }
        true
    }

    /// 返事が PASS だった。もう出していれば、そのまま
    pub(super) fn pass(mut self) {
        let shown = self.line.take().is_none();
        self.records.drain(..).for_each(|record| record(shown));
    }

    /// まだ出していないことばに、忘れることば（`has`）が入っていれば、出さない
    pub(super) fn forget(&mut self, has: impl Fn(&str) -> bool) {
        if self.line.as_ref().is_some_and(|line| has(&line.text)) {
            self.line = None;
            self.records.drain(..).for_each(|record| record(false));
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.show();
        self.records.drain(..).for_each(|record| record(true));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::Room;
    use std::sync::{Arc, Mutex};

    fn pending(text: &str, told: &Arc<Mutex<Vec<bool>>>) -> Pending {
        let told = told.clone();
        Pending::new(Heard { id: 1, room: Room::Nemu, text: text.into() }, vec![Box::new(move |addressed| told.lock().unwrap().push(addressed))])
    }

    fn lines(text: &str) -> usize {
        INBOX.lock().unwrap().heard.iter().filter(|line| line.text == text).count()
    }

    /// 作った例文。PASS のことばは、チャットの画面に渡すところに 1 度も入らず、記録にも「話しかけられていない」と伝える
    #[test]
    fn a_passed_line_never_reaches_the_chat() {
        let told = Arc::default();
        pending("袋はいりますか？（PASS の試験）", &told).pass();
        assert_eq!((lines("袋はいりますか？（PASS の試験）"), told.lock().unwrap().clone()), (0, vec![false]));
    }

    #[test]
    fn an_answered_or_failed_line_is_shown_once() {
        let told = Arc::default();
        let mut line = pending("明日の天気教えて。（返す試験）", &told);
        assert!(line.show() && !line.show() && !line.waiting());
        drop(line);
        drop(pending("今何時？（失敗の試験）", &told));
        assert_eq!((lines("明日の天気教えて。（返す試験）"), lines("今何時？（失敗の試験）")), (1, 1));
        assert_eq!(*told.lock().unwrap(), [true, true]);
    }

    #[test]
    fn a_line_to_be_forgotten_is_not_shown() {
        let told = Arc::default();
        let mut line = pending("ひみつの話（忘れる試験）", &told);
        line.forget(|text| text.contains("ひみつ"));
        drop(line);
        assert_eq!((lines("ひみつの話（忘れる試験）"), told.lock().unwrap().clone()), (0, vec![false]));
    }
}
