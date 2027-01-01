//! 永続状態はStoreが所有。選択式では入力本文も渡さない。
#[path = "conversation.rs"]
mod conversation;
#[path = "voice.rs"]
mod voice;
use crate::{new_id, Act, Command, Result, SessionKey, Store, View};
pub use conversation::*;
use serde::{Deserialize, Serialize};
pub use voice::*;

/// モデルが受け取れるのは使い捨ての参照、行為、表現の選択肢だけ。
#[derive(Debug, Serialize)]
pub struct ReplyRequest {
    pub turn: String,
    pub act: Act,
    pub refs: Vec<String>,
    pub mood: &'static str,
    pub style: ReplyStyle,
    pub choices: Vec<String>,
}

/// 室内で確定した傾向だけを3段階で渡す。本文・永続ID・内部の連続値は含めない。
#[derive(Debug, Serialize)]
pub struct ReplyStyle {
    pub habit: &'static str,
    pub trust: u8,
    pub closeness: u8,
    pub skill: u8,
    pub caution: bool,
}
fn band(v: f64) -> u8 {
    if v < 0.35 {
        0
    } else if v < 0.7 {
        1
    } else {
        2
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub turn: String,
    pub act: Act,
    pub refs: Vec<String>,
    pub choice: usize,
}

/// 推論が必要な実装は DB のロックを解放した後に呼ぶ。内部に長期記憶を持たせない。
pub trait ReplyProvider {
    fn select(&self, input: &ReplyRequest) -> Result<Selection>;
    fn compose_packet(
        &self,
        input: &DialogueRequest,
        _packet: &[u8],
        _usage: &mut Option<TokenUsage>,
    ) -> Result<Vec<u8>> {
        self.compose(input)
    }
    fn compose(&self, _input: &DialogueRequest) -> Result<Vec<u8>> {
        Err("offline".into())
    }
}
/// 開発版の既定。AI 推論・外部送信は行わない。
pub struct LocalRules;
impl ReplyProvider for LocalRules {
    fn select(&self, input: &ReplyRequest) -> Result<Selection> {
        let quiet = input.style.caution
            || input.style.trust == 0
            || matches!(input.mood, "不安" | "悲しみ" | "怒り");
        Ok(Selection {
            turn: input.turn.clone(),
            act: input.act,
            refs: input.refs.clone(),
            choice: usize::from(quiet && input.choices.len() > 1),
        })
    }
}

impl ReplyStyle {
    fn from_person(person: &crate::Personality, now: i64) -> Self {
        Self {
            habit: person.habit(now),
            trust: band(person.relationship[0]),
            closeness: band(person.relationship[1]),
            skill: band(person.skill()),
            caution: !person.safe_to_initiate(),
        }
    }
}
pub struct Turn {
    key: SessionKey,
    decision: View,
    token: String,
    input: Option<ReplyRequest>,
    revision: i64,
}
impl Turn {
    pub fn render(&self, provider: &dyn ReplyProvider) -> Result<Option<Selection>> {
        self.input.as_ref().map(|q| provider.select(q)).transpose()
    }
}
impl Store {
    /// 記憶への反映は一度だけ。応答が壊れても経験を再投入しない。
    pub fn begin_turn(&mut self, c: &Command) -> Result<Turn> {
        if c.action != "say" {
            return Err("not a message".into());
        }
        let decision = self.apply(c)?;
        let key = self.switch(c.room)?;
        let token = self
            .keys
            .mac(&format!("request/{}/{}", c.room.name(), c.request));
        let alternate = match decision.act {
            Act::OfferPair => Some("一緒にログ見てみる？　無理ならあとでいいよ"),
            Act::AskForLog if !decision.reply.contains("最小") => {
                Some("まず落ちたところのログ、少しだけ見せてくれる？")
            }
            _ => None,
        };
        // 内緒、待機、訂正、想起と未確定の自由文はモデルを呼ばない。
        let input = if let Some(line) = alternate {
            let context = self.context(&key, &decision)?;
            let person = self.person(c.room)?;
            Some(ReplyRequest {
                turn: new_id()?,
                act: context.act,
                refs: (0..context.evidence.len())
                    .map(|n| format!("e{}", n + 1))
                    .collect(),
                mood: person.mood.label(),
                style: ReplyStyle::from_person(&person, decision.now),
                choices: vec![context.decision, line.into()],
            })
        } else {
            None
        };
        Ok(Turn {
            key,
            decision,
            token,
            input,
            revision: self.meta("revision")?,
        })
    }
    /// 取消、部屋変更、後続ターンの後に届いた旧出力を拒否する。
    pub fn finish_turn(
        &mut self,
        turn: Turn,
        result: Result<Option<Selection>>,
    ) -> Result<(View, SessionKey, bool)> {
        let Turn {
            key,
            mut decision,
            token,
            input,
            revision,
        } = turn;
        self.authorize(&key, decision.room, "reply")?;
        if self.meta("revision")? != revision {
            return Err("superseded".into());
        }
        let mut fallback = false;
        match (input, result) {
            (None, Ok(None)) => {}
            (Some(q), Ok(Some(a)))
                if a.turn == q.turn
                    && a.act == q.act
                    && a.refs == q.refs
                    && a.choice < q.choices.len() =>
            {
                if a.choice != 0 {
                    let text = &q.choices[a.choice];
                    self.db.tx(|| {
                        self.authorize(&key, decision.room, "reply")?;
                        self.reword(decision.room.name(), &token, text)
                    })?;
                    decision.reply = text.clone();
                }
            }
            (Some(q), _) => {
                fallback = true;
                let local = LocalRules.select(&q)?;
                if local.choice != 0 {
                    decision.reply = q.choices[local.choice].clone();
                    self.db
                        .tx(|| self.reword(decision.room.name(), &token, &decision.reply))?;
                }
            }
            _ => fallback = true,
        }
        Ok((decision, key, fallback))
    }
}
/// 端末内アダプタの境界。プロセス起動・通信・再試行をしない。実モデルは未接続。
pub struct JsonSelector<F>(pub F);
impl<F: Fn(&[u8]) -> Result<Vec<u8>>> ReplyProvider for JsonSelector<F> {
    fn compose_packet(
        &self,
        _: &DialogueRequest,
        packet: &[u8],
        _: &mut Option<TokenUsage>,
    ) -> Result<Vec<u8>> {
        (self.0)(packet)
    }
    fn compose(&self, input: &DialogueRequest) -> Result<Vec<u8>> {
        (self.0)(&input.encode()?)
    }
    fn select(&self, input: &ReplyRequest) -> Result<Selection> {
        let data = serde_json::to_vec(input).map_err(|_| "request encoding")?;
        if data.len() > 1536 {
            return Err("request limit".into());
        }
        let result = (self.0)(&data)?;
        if result.len() > 512 {
            return Err("selection limit".into());
        }
        serde_json::from_slice(&result).map_err(|_| "selection format".into())
    }
}
