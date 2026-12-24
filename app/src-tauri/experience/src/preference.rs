//! 端末で確認できる本人の好みだけを対象別に保存する。
//! 文章全体を再掲せず、他の節の削除後にも独立して引用できる単位にする。
use crate::{japanese::norm, Act, Result, Store};
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

type Decision = (Act, String, Vec<String>);
#[derive(Debug)]
struct Clause<'a> {
    object: &'a str,
    like: bool,
    past: bool,
}
fn safe_object(s: &str) -> bool {
    !s.is_empty()
        && s.chars().count() <= 32
        && s.chars()
            .all(|ch| ch.is_alphanumeric() || ch == 'ー' || ch == '・')
        && ![
            "ネム",
            "ネルカ",
            "彼女",
            "彼は",
            "僕",
            "私",
            "友達",
            "あの人",
            "誰か",
            "らしい",
            "かも",
            "なら",
            "って",
            "今日は",
            "だけ",
            "以前",
            "昔",
            "今は",
            "最近",
            "前は",
            "たぶん",
            "多分",
            "仮に",
            "もし",
            "冗談",
            "ない",
            "人は",
            "さん",
            "の話",
            // たずねることば（「何が好き」は質問で、好みではない）
            "何",
            "なに",
            "どっち",
            "どちら",
            "どれ",
            "どんな",
            "誰",
            // 本人ではない人たち
            "みんな",
            "皆",
            "全員",
            // 過去のある時点まで
            "まで",
            "昨日",
            "去年",
            "さっき",
            "この前",
            "頃",
        ]
        .iter()
        .any(|v| s.contains(v))
        && !s.contains(['が', 'は', 'を', 'も'])
}
/// 「弟もピーマンも苦手」の「弟」のように、並べた先頭が人なら、その人の話として保存しない。
const PEOPLE: [&str; 20] = [
    "弟",
    "妹",
    "姉",
    "兄",
    "母",
    "父",
    "親",
    "祖母",
    "祖父",
    "夫",
    "妻",
    "子供",
    "子ども",
    "息子",
    "娘",
    "友人",
    "彼氏",
    "先生",
    "上司",
    "同僚",
];
/// 対象の前に付く、強さやつなぎのことば。対象には入れない。
const ADVERBS: [&str; 16] = [
    "すごく",
    "やっぱり",
    "やっぱ",
    "とても",
    "本当に",
    "ほんとに",
    "めっちゃ",
    "かなり",
    "わりと",
    "結構",
    "けっこう",
    "一番",
    "いちばん",
    "特に",
    "とくに",
    "ずっと",
];
fn parse(text: &str) -> Option<Vec<Clause<'_>>> {
    let mut out: Vec<Clause<'_>> = Vec::new();
    let mut seen = HashSet::new();
    for sentence in text.trim_end_matches('。').split(['。', '、', ',']) {
        let mut t = sentence.trim();
        for first in ["私は", "僕は", "俺は", "わたしは", "ぼくは"] {
            if let Some(v) = t.strip_prefix(first) {
                t = v.trim();
                break;
            }
        }
        let past = t.starts_with("前は") || t.starts_with("以前は");
        let current = t.starts_with("今は");
        let t = t
            .strip_prefix("前は")
            .or_else(|| t.strip_prefix("以前は"))
            .or_else(|| t.strip_prefix("今は"))
            .unwrap_or(t)
            .trim();
        let t = ADVERBS
            .iter()
            .find_map(|a| t.strip_prefix(a))
            .unwrap_or(t)
            .trim();
        let t = t
            .strip_suffix("です")
            .or_else(|| t.strip_suffix("だよ"))
            .or_else(|| t.strip_suffix('だ'))
            .unwrap_or(t);
        let (subject, like) = if let Some(x) = t.strip_suffix("好き") {
            (x, true)
        } else {
            (t.strip_suffix("苦手")?, false)
        };
        let subjects = if current && subject.is_empty() {
            let [Clause {
                object, past: true, ..
            }] = out.as_slice()
            else {
                return None;
            };
            vec![*object]
        } else if let Some(list) = subject.strip_suffix('も') {
            let list = list.split('も').collect::<Vec<_>>();
            if list.iter().any(|x| PEOPLE.contains(&x.trim())) {
                return None;
            }
            list
        } else {
            let object = subject
                .strip_suffix(['が', 'は'])
                .or_else(|| past.then_some(subject))?;
            if object.contains('と') && !object.starts_with('と') {
                // 読みが単語内部の「と」か区別できない場合、勝手に二対象に分割しない。
                return None;
            }
            vec![object]
        };
        for object in subjects {
            let object = object.trim();
            if !safe_object(object) || !seen.insert((norm(object), past)) || out.len() >= 16 {
                return None;
            }
            out.push(Clause { object, like, past });
        }
    }
    (!out.is_empty()).then_some(out)
}
impl Store {
    pub(super) fn check_preference_heads(&self) -> Result<()> {
        if self.db.one(
            "SELECT EXISTS(
            SELECT 1 FROM preference p JOIN item i USING(id)
            LEFT JOIN closed_preference c USING(id) LEFT JOIN preference_head h USING(id)
            WHERE i.origin<>'USER' OR (c.id IS NULL AND (h.id IS NULL OR h.tag<>p.object_tag
              OR h.room<>i.room OR i.kind NOT IN ('pref_like','pref_dislike')))
              OR (c.id IS NOT NULL AND h.id IS NOT NULL))",
            &[],
        )? != "0"
        {
            return Err("preference index mismatch".into());
        }
        Ok(())
    }
    fn preference_key(&self, room: &str, object: &str) -> String {
        self.keys
            .mac(&format!("pref/v1/{room}/speaker/{}", norm(object)))
    }
    pub(super) fn preference_turn(
        &self,
        r: &str,
        token: &str,
        t: &str,
        now: i64,
    ) -> Result<Option<Decision>> {
        let normalized: String = t.nfkc().collect();
        let t = normalized.as_str();
        if let Some(q) = t.strip_suffix('?') {
            let past = q.starts_with("前は") || q.starts_with("以前は");
            let q = q
                .strip_prefix("前は")
                .or_else(|| q.strip_prefix("以前は"))
                .unwrap_or(q);
            let object = if past {
                q.strip_suffix("が好きだった")
                    .or_else(|| q.strip_suffix("は好きだった"))
            } else {
                q.strip_suffix("は好き")
                    .or_else(|| q.strip_suffix("が好き"))
            };
            if let Some(object) = object.filter(|x| safe_object(x)) {
                let tag = self.preference_key(r, object);
                let rows = if past {
                    self.db.query(
                        "SELECT i.id,i.episode,i.kind,i.origin,i.at,i.body,i.pinned,i.quiet,p.sign
                     FROM preference p JOIN item i USING(id)
                     WHERE i.rid IN (
                       SELECT max(hist.rid) FROM preference q JOIN item hist USING(id)
                       JOIN closed_preference c USING(id)
                       WHERE hist.room=? AND hist.origin='USER' AND q.object_tag=?
                       GROUP BY q.sign
                     )",
                        &[&r, &tag],
                    )?
                } else {
                    self.db.query("SELECT h.id,i.episode,i.kind,i.origin,i.at,i.body,i.pinned,i.quiet,p.sign
                     FROM preference_head h JOIN preference p ON p.id=h.id AND p.object_tag=h.tag
                     JOIN item i ON i.id=h.id AND i.room=h.room
                     WHERE h.room=? AND h.tag=? AND i.origin='USER' AND i.kind IN ('pref_like','pref_dislike')
                     AND NOT EXISTS(SELECT 1 FROM closed_preference c WHERE c.id=h.id)",&[&r,&tag])?
                };
                // 「前は」だけでは対象期間を絞れない。両極の記録が残れば引用しない。
                if past && rows.len() > 1 {
                    return Ok(Some((
                        Act::Clarify,
                        "前の記録が食い違ってる。どの頃のこと？".into(),
                        vec![],
                    )));
                }
                if let Some(row) = rows.first() {
                    let note = self.decode(r, row)?;
                    let Some(clauses) = parse(&note.text) else {
                        return Err("preference body".into());
                    };
                    let [clause] = clauses.as_slice() else {
                        return Err("preference scope".into());
                    };
                    if self.preference_key(r, clause.object) != tag
                        || clause.like != (row[8] == "1")
                    {
                        return Err("preference tag".into());
                    }
                    let answer = match (past, clause.like) {
                        (true, true) => "以前は好きって聞いたよ",
                        (true, false) => "以前は苦手って聞いたよ",
                        (false, true) => "好きって聞いたよ",
                        (false, false) => "今は苦手って聞いたよ",
                    };
                    let purpose = if past { "past" } else { "fact" };
                    self.db.exec(
                        "INSERT INTO citation(token,id,purpose) VALUES(?,?,?)",
                        &[&token, &note.id, &purpose],
                    )?;
                    return Ok(Some((
                        if past { Act::RecallPast } else { Act::Recall },
                        answer.into(),
                        vec![note.id],
                    )));
                }
                return Ok(Some((Act::Clarify, "まだ聞いてないかも".into(), vec![])));
            }
        }
        let Some(clauses) = parse(t) else {
            return Ok(None);
        };
        let answer = if clauses.len() > 1 {
            "それぞれ分けて覚えたよ"
        } else if clauses[0].past {
            "前の好みとして覚えたよ"
        } else {
            "今の好み、覚えたよ"
        };
        for (part, clause) in clauses.iter().enumerate() {
            let tag = self.preference_key(r, clause.object);
            if !clause.past {
                self.db.exec("INSERT INTO closed_preference(id,until)
                 SELECT h.id,? FROM preference_head h JOIN preference p ON p.id=h.id AND p.object_tag=h.tag
                 JOIN item i ON i.id=h.id AND i.room=h.room WHERE h.room=? AND h.tag=? AND i.origin='USER'",
                &[&now,&r,&tag])?;
                self.fence_replacement()?;
            }
            let role = if clause.past {
                "pref_past"
            } else if clause.like {
                "pref_like"
            } else {
                "pref_dislike"
            };
            let source = self.keys.mac(&format!("clause/{token}/{part}"));
            let sign = if clause.like { 1 } else { -1 };
            let words = format!(
                "{}{}が{}",
                if clause.past { "以前は" } else { "" },
                clause.object,
                if clause.like { "好き" } else { "苦手" }
            );
            self.db
                .exec("INSERT INTO receipt VALUES(?,?)", &[&source, &now])?;
            let id = self.add(r, &source, &source, role, "USER", &words, now)?;
            self.db.exec(
                "INSERT INTO preference VALUES(?,?,?,?,'speaker','prefers',?)",
                &[&id, &token, &part, &tag, &sign],
            )?;
            if clause.past {
                self.db
                    .exec("INSERT INTO closed_preference VALUES(?,?)", &[&id, &now])?;
            } else {
                self.db.exec(
                    "INSERT INTO preference_head(room,tag,id) VALUES(?,?,?)
                   ON CONFLICT(room,tag) DO UPDATE SET id=excluded.id
                   WHERE EXISTS(SELECT 1 FROM closed_preference c WHERE c.id=preference_head.id)",
                    &[&r, &tag, &id],
                )?;
                if self.db.one("SELECT changes()", &[])? != "1" {
                    return Err("preference index mismatch".into());
                }
            }
            self.remember_exchange(r, &source, now, &words, answer)?;
        }
        Ok(Some((Act::Wait, answer.into(), vec![])))
    }
}
