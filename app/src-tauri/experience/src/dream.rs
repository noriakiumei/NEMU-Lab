use crate::{number, Result, Room, Store, DAY};
const SLICE: usize = 32;
pub fn importance(
    n: u32,
    used_days: u32,
    last: Option<i64>,
    strength: f64,
    impact: f64,
    trust: f64,
    pin: bool,
) -> f64 {
    let scaled = |x: u32| ((1. + x as f64).ln() / 6f64.ln()).min(1.);
    let recent = last
        .map(|d| 2f64.powf(-(d.max(0) as f64) / 30.))
        .unwrap_or(0.);
    0.22 * scaled(n)
        + 0.07 * scaled(used_days)
        + 0.05 * recent
        + 0.15 * strength
        + 0.18 * impact
        + 0.18 * trust
        + if pin { 0.15 } else { 0. }
}
impl Store {
    pub fn dream(&mut self, room: Room) -> Result<usize> {
        let r = room.name();
        let now = self.time()?;
        let day = (now - 3 * crate::HOUR).div_euclid(DAY);
        if day < 0 {
            return Ok(0);
        }
        self.check_guard()?;
        let result=self.db.tx(||{
 self.expire_plans(now)?;
 self.db.exec("INSERT OR IGNORE INTO job VALUES(?,0,0,-1)",&[&r])?;
 self.db.exec("UPDATE job SET cutoff=(SELECT coalesce(max(rid),0) FROM item WHERE room=?),day=? WHERE room=? AND day<? AND cursor>=cutoff",&[&r,&day,&r,&day])?;
 let batch=self.db.query("SELECT rid,id,kind,origin,pinned FROM item INDEXED BY by_room_id WHERE room=? AND rid>(SELECT cursor FROM job WHERE room=?) AND rid<=(SELECT cutoff FROM job WHERE room=?) ORDER BY rid LIMIT ?",&[&r,&r,&r,&SLICE])?;
 for row in &batch{
 let kind=row[2].as_str();
 let (impact,emotion)=match kind{"failure"=>(1.,0.55),"success"=>(0.7,0.8),"pair"=>(0.7,0.),_=>(0.2,0.)};
 let trust=match row[3].as_str(){"USER"|"OBS"|"SIM"=>1.,"LEGACY"=>0.25,"HYP"=>0.4,_=>0.8};
 let usage=self.db.query("SELECT days,last_day FROM usage WHERE id=?",&[&row[1]])?;
 let (u,d)=if let Some(v)=usage.first(){(number(&v[0])? as u32,Some(now/DAY-number(&v[1])?))}else{(0,None)};
 let n=if kind=="pair"{self.facts(r)?.positive.len()as u32}else{1};
 let m=importance(n,u,d,emotion,impact,trust,row[4]=="1");
 self.db.exec("UPDATE item SET weight=? WHERE rid=?",&[&((m*1000.).round()as u32),&row[0]])?;
 }
 if batch.len()<SLICE{self.db.exec("UPDATE job SET cursor=cutoff WHERE room=?",&[&r])?;}
 else if let Some(last)=batch.last(){self.db.exec("UPDATE job SET cursor=? WHERE room=?",&[&last[0],&r])?;}
 let b=self.facts(r)?;
 if b.decide(now,false)==crate::Act::OfferPair{
 let ids=b.positive.iter().rev().take(2).map(|x|x.0.as_str()).collect::<Vec<_>>();
 let source=self.keys.mac(&format!("lesson/{r}/{}/{}",ids[0],ids[1]));
 if self.db.one("SELECT EXISTS(SELECT 1 FROM item WHERE room=? AND kind='lesson')",&[&r])?=="0"{
 let candidate=self.keys.mac(&format!("item/{r}/{source}/lesson"));
 if self.db.one("SELECT EXISTS(SELECT 1 FROM tombstone WHERE id=?)",&[&candidate])?=="0"{
 let lesson=self.add(r,&source,&source,"lesson","HYP","同じ種類の不具合なら共同調査を一度提案できる",now)?;
 for id in ids{self.edge(id,&lesson)?;}
 }
 }
 }
 // 寿命が明示された一時記録だけを回収。一般の記憶は本人指定の削除に限定。
 let stale=self.db.query("SELECT id FROM item WHERE room=? AND kind='pause' AND at<? AND NOT EXISTS(SELECT 1 FROM edge WHERE src=item.id) LIMIT 4",&[&r,&(now-30*DAY)])?;
 for row in stale{self.erase(r,&row[0])?;}
 self.review(r,now)?;
 self.project(r)?;Ok(batch.len())
 })?;
        self.finish_erase()?;
        Ok(result)
    }
}
