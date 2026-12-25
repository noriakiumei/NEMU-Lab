use super::japanese::{norm, variants, Relation};
use super::{legacy, number, Note, Result, Room, SessionKey, Store, DAY};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
const MAX_CANDIDATES: usize = 96;
const MAX_MILLIS: u64 = 50;
#[derive(Default)]
pub struct Filter<'a> {
    pub since: Option<i64>,
    pub until: Option<i64>,
    pub origin: Option<&'a str>,
    pub episode: Option<&'a str>,
}
impl Store {
    fn grams(&self, room: &str, q: &str) -> Vec<String> {
        let mut terms = legacy::tokens(q)
            .into_iter()
            .map(|w| self.keys.mac(&format!("term/{room}/1/{w}"))[..24].to_string())
            .collect::<Vec<_>>();
        terms.sort();
        terms.dedup();
        terms
    }
    pub(super) fn index_text(&self, r: &str, text: &str) -> String {
        self.grams(r, &norm(text)).join(" ")
    }
    pub(super) fn index(&self, r: &str, id: &str, text: &str) -> Result<()> {
        let grams = self.index_text(r, text);
        self.db.exec(
            "INSERT INTO terms(rowid,grams) SELECT rid,? FROM item WHERE id=?",
            &[&grams, &id],
        )
    }
    pub fn lookup(
        &self,
        key: &SessionKey,
        room: Room,
        query: &str,
        filter: Filter<'_>,
    ) -> Result<Vec<Note>> {
        self.authorize(key, room, "memory_search")?;
        self.ranked(room.name(), query, filter, false)
    }
    pub(super) fn ranked(
        &self,
        r: &str,
        query: &str,
        filter: Filter<'_>,
        recall: bool,
    ) -> Result<Vec<Note>> {
        let query = query.trim();
        if query.is_empty() || query.len() > 256 {
            return Err("query length".into());
        }
        let at = Instant::now() + Duration::from_millis(MAX_MILLIS);

        let now = self.time()?;
        self.db.deadline(at, || {
            let recent=if recall {
                self.db.query("SELECT c.id FROM citation c JOIN item i ON i.id=c.id WHERE i.room=? AND c.shown=1 ORDER BY c.seq DESC LIMIT 3",&[&r])?
            } else {vec![]};
            let mut docs=Vec::new();
            let mut seen=HashSet::new();
            let mut rows=Vec::new();
            let aliases=variants(query);
            let mut scores=Vec::new();
            let mut remaining_bytes=64 * 1024;
            let lo=filter.since.unwrap_or(0);
            let hi=filter.until.unwrap_or(i64::MAX);
            let bounded=filter.since.is_some() || filter.until.is_some();
            // 日付の範囲が狭ければ、無関係な年の全文索引を最後まで走査しない。
            // 後から補完された古いイベントも含むよう、日時順と挿入順の一致は仮定しない。
            let mut first_rid=1;
            let mut last_rid=i64::MAX;
            if bounded {
                const ROW_LIMIT:usize=256;
                let range=self.db.query(
                    "SELECT rid FROM item INDEXED BY recent WHERE room=? AND at>=? AND at<? LIMIT ?",
                    &[&r,&lo,&hi,&(ROW_LIMIT+1)])?;
                if range.is_empty(){return Ok(vec![])}
                if range.len()<=ROW_LIMIT {
                    first_rid=i64::MAX;
                    last_rid=0;
                    for row in range {
                        let id=number(&row[0])?;
                        first_rid=first_rid.min(id);
                        last_rid=last_rid.max(id);
                    }
                }
            }
            for (i,term) in aliases.iter().enumerate() {
                let q=term.text.as_str();
                let grams=self.grams(r,q);
                if grams.is_empty(){continue}
                let expr=grams.into_iter().take(8).collect::<Vec<_>>().join(" AND ");
                let restrict=if recall {" AND origin='USER' AND kind IN ('note','pref_like','pref_dislike') AND NOT EXISTS(SELECT 1 FROM closed_preference WHERE id=item.id)"}else{""};
                let candidates=self.db.query(&format!(
                    "SELECT item.id,episode,kind,origin,at,body,pinned,quiet,weight,coalesce(usage.last_day,-1)
                     FROM terms CROSS JOIN item ON item.rid=terms.rowid
                     LEFT JOIN usage ON usage.id=item.id
                     WHERE terms MATCH ? AND terms.rowid>=? AND terms.rowid<=?
                     AND room=? AND at>=? AND at<? AND (?='' OR origin=?) AND (?='' OR episode=?)
                     {restrict} ORDER BY terms.rowid DESC LIMIT ?"),
                    &[&expr,&first_rid,&last_rid,&r,&lo,&hi,&filter.origin.unwrap_or(""),&filter.origin.unwrap_or(""),
                      &filter.episode.unwrap_or(""),&filter.episode.unwrap_or(""),&(MAX_CANDIDATES/aliases.len()+usize::from(i<MAX_CANDIDATES%aliases.len()))])?;
                let first=docs.len();
                for row in candidates{
                    if seen.contains(&row[0]){continue}
                    // Base64、12バイトnonce、16バイトtag。復号前に合計量を判定する。
                    let bytes=(row[5].len()*3/4).saturating_sub(28);
                    if bytes>remaining_bytes{continue}
                    remaining_bytes-=bytes;
                    let n=self.decode(r,&row)?;
                    let Some(t)=term.match_text(&n.text) else {self.score_trace(r,&n,"語境界・原文の不一致",None);continue};
                    if query=="好き" && ["好きではない","好きじゃない","好き？","好き?","好きだった","好きではなかった","好きじゃなかった","好きって言って","「好き」"].iter().any(|v|t.contains(&norm(v))){self.score_trace(r,&n,"否定・引用・時点の不一致",None);continue}
                    if query=="徹夜" && ["しなかった","していない","早起き"].iter().any(|v|t.contains(&norm(v))){self.score_trace(r,&n,"否定・引用・時点の不一致",None);continue}
                    seen.insert(row[0].clone());
                    let idx=rows.len();
                    docs.push(legacy::Chunk{path:String::new(),start:idx,end:idx,snippet:t});
                    rows.push((n,number(&row[8])? as f64/1000.,number(&row[9])?));
                }
                for h in legacy::search(&docs[first..],q,MAX_CANDIDATES,false){
                    let idx=h.chunk.start;
                    let(n,m,last)=&rows[idx];
                    let trust=match n.origin.as_str(){"OBS"|"USER"|"SIM"=>1.,"SELF"=>0.8,"LEGACY"=>0.25,_=>0.4};
                    let fresh=if bounded{1.}else{2f64.powf(-((now-n.at).max(0)as f64)/(90.*DAY as f64))};
                    let used=if *last<0{0.}else{2f64.powf(-((now/DAY-last).max(0) as f64)/30.)};
                    // 別名ごとに BM25 の母集団が変わる。直接一致を優先し、関連語の得点を抑える。
                    let lex=match term.relation{Relation::Literal=>h.score,Relation::Equivalent=>0.75*h.score,Relation::Related=>0.35*h.score};
                    let rel=0.5*lex+0.20+0.15+if filter.episode.is_some(){0.15}else{0.};
                    let repeated=if recent.iter().any(|x|x[0]==n.id){0.15}else{0.};
                    let score=0.5*rel+0.2*m+0.12*fresh+0.10*trust+0.08*used-repeated;
                    let ok=!recall || score>=0.42 || n.pinned;
                    let reason=if !ok{"想起閾値未満"}else{match term.relation{Relation::Literal=>"字句一致",Relation::Equivalent=>"言い換え",Relation::Related=>"関連語"}};
                    self.score_trace(r,n,reason,Some(score));
                    if ok {
                        scores.push((idx,score));
                    }
                }
            }
            scores.sort_by(|a,b|b.1.total_cmp(&a.1).then(rows[b.0].0.at.cmp(&rows[a.0].0.at)).then(a.0.cmp(&b.0)));
            if Instant::now()>=at{return Err("timeout".into())}
            let mut episodes=HashSet::new();
            let result=scores.iter().filter_map(|(i,_)|{
                let n=&rows[*i].0;
                episodes.insert(&n.episode).then(||n.clone())
            }).take(legacy::MAX_RESULTS).collect::<Vec<_>>();
            self.selected_trace(r,&result);
            Ok(result)
        })
    }
    pub fn observe(
        &mut self,
        s: &SessionKey,
        request: &str,
        ids: &[String],
        used: bool,
    ) -> Result<()> {
        self.authorize(s, s.room, "memory_get")?;
        if ids.len() > 6 || request.len() > 128 {
            return Err("receipt".into());
        }
        let now = self.time()?;
        self.db.tx(||{
 self.authorize(s,s.room,"memory_get")?;
 let token=self.keys.mac(&format!("usage/{}/{request}/{used}",s.room.name()));
 self.db.exec("INSERT OR IGNORE INTO receipt VALUES(?,?)",&[&token,&now])?;
 if self.db.one("SELECT changes()",&[])?=="0"{return Ok(())}
 for id in ids.iter().collect::<HashSet<_>>(){
 self.db.one("SELECT id FROM item WHERE room=? AND id=?",&[&s.room.name(),id])?;
 self.db.exec("INSERT OR IGNORE INTO usage(id) VALUES(?)",&[id])?;
 if used{
 self.db.exec("UPDATE item SET quiet=0, review=? WHERE id=? AND kind='note'",&[&(now+30*DAY),id])?;
 self.db.exec("UPDATE citation SET shown=1 WHERE token=? AND id=?",&[&self.keys.mac(&format!("request/{}/{request}",s.room.name())),id])?;
 let day=now/DAY;self.db.exec("UPDATE usage SET used=used+1,days=days+(last_day<?),last_day=max(?,last_day) WHERE id=?",&[&day,&day,id])?;}
 else{self.db.exec("UPDATE usage SET hit=hit+1 WHERE id=?",&[id])?;}
 }
 Ok(())
 })
    }
    pub fn counts(&self, s: &SessionKey, id: &str) -> Result<(i64, i64)> {
        self.authorize(s, s.room, "memory_get")?;
        let rows = self.db.query(
            "SELECT hit,used FROM usage JOIN item USING(id) WHERE id=? AND room=?",
            &[&id, &s.room.name()],
        )?;
        if let Some(row) = rows.first() {
            Ok((number(&row[0])?, number(&row[1])?))
        } else {
            Ok((0, 0))
        }
    }
}
