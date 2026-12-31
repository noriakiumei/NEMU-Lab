use std::time::{Duration, Instant};

use chrono::{NaiveDateTime, NaiveTime};

use super::{Routine, State, When};
use crate::hear::entry::{Answer, Timed};

/// 毎日の時刻を過ぎてから、これより遅れたら出さない（朝 9 時の分を、昼に起動したときに出さない）
const DAILY_LATE: Duration = Duration::from_secs(30 * 60);
/// 毎日のルーティンを出せなかったとき（チャットの返事を考えていた・頭脳が答えなかった）、これだけ待ってやり直す
const DAILY_RETRY: Duration = Duration::from_secs(2 * 60);

impl State {
    /// 黙って飛ばさない毎日のルーティンは、時刻が来たら「待っている」に入れる。あとは、届くまで残る
    pub(super) fn arrive(&mut self, local: NaiveDateTime, tick: Instant) {
        let due: Vec<String> = self
            .routines
            .iter()
            .filter(|r| r.on && !r.ask.trim().is_empty() && r.waits_until_delivered() && self.is_due(r, local, tick))
            .map(|r| r.id.clone())
            .collect();
        if due.is_empty() {
            return;
        }
        for id in due {
            self.marked.remove(&id);
            self.failed.remove(&id);
            self.fired.insert(id.clone(), local.date());
            self.waiting.insert(id, local.date());
        }
        self.save_waiting();
        self.save_fired();
    }

    /// 時間が来ている（待っている）ルーティン
    pub(super) fn ready(&self, local: NaiveDateTime, tick: Instant) -> impl Iterator<Item = &Routine> {
        self.routines.iter().filter(move |r| {
            r.on && !r.ask.trim().is_empty() && !self.making.contains(&r.id)
                && if r.waits_until_delivered() {
                    self.waiting.contains_key(&r.id) && self.checked.get(&r.id).is_none_or(|at| tick.duration_since(*at) >= DAILY_RETRY)
                } else {
                    self.is_due(r, local, tick)
                }
        })
    }

    /// いま何かをするルーティンと、することを返す。`Later` は出したことにしない。
    /// 待たせておくもの（`waits_until_delivered`）は、届くまで（`delivered`）残す
    pub(super) fn next_due(&mut self, local: NaiveDateTime, tick: Instant, judge: impl Fn(&Routine) -> Timed) -> Option<(Routine, Timed)> {
        let ready: Vec<Routine> = self.ready(local, tick).cloned().collect();
        for routine in ready {
            let timed = judge(&routine);
            self.said.insert(routine.id.clone(), (local.time(), timed.answer, timed.why));
            if timed.answer == Answer::Later {
                if timed.mark && self.marked.insert(routine.id.clone()) {
                    // 「！」を出したら、毎日のものは届いたことにする（あとで頭脳に作らせ直さない）
                    self.delivered(&routine.id);
                    return Some((routine, timed));
                }
                continue;
            }
            match routine.when {
                When::Daily { .. } if !routine.waits_until_delivered() => {
                    self.fired.insert(routine.id.clone(), local.date());
                    self.save_fired();
                }
                When::Daily { .. } => {}
                // 話しかけなかった分は、このルーティンだけ数え直す（ほかの「話していないとき」を止めない）
                When::Quiet { .. } if timed.answer == Answer::Talk => self.last_talk = tick,
                When::Quiet { .. } | When::Every { .. } => {
                    self.checked.insert(routine.id.clone(), tick);
                }
            }
            return Some((routine, timed));
        }
        None
    }

    pub(super) fn finished(&mut self, id: &str) {
        self.making.remove(id);
    }

    pub(super) fn delivered(&mut self, id: &str) {
        self.failed.remove(id);
        if self.waiting.remove(id).is_some() {
            self.save_waiting();
        }
    }

    pub(super) fn retry_daily(&mut self, id: &str, tick: Instant) {
        self.checked.insert(id.to_owned(), tick);
        if self.waiting.contains_key(id) {
            *self.failed.entry(id.to_owned()).or_default() += 1;
            return;
        }
        self.fired.remove(id);
        self.save_fired();
    }

    fn is_due(&self, routine: &Routine, local: NaiveDateTime, tick: Instant) -> bool {
        let since_check = self
            .checked
            .get(&routine.id)
            .map(|at| tick.duration_since(*at));
        match &routine.when {
            When::Daily { time } => {
                let Ok(at) = NaiveTime::parse_from_str(time, "%H:%M") else {
                    return false;
                };
                let late = local.time().signed_duration_since(at).to_std();
                late.is_ok_and(|d| d < DAILY_LATE)
                    && since_check.is_none_or(|d| d >= DAILY_RETRY)
                    && self.fired.get(&routine.id) != Some(&local.date())
            }
            When::Quiet { minutes } => {
                tick.duration_since(self.last_talk) >= interval(*minutes) && since_check.is_none_or(|d| d >= interval(*minutes))
            }
            When::Every { minutes } => since_check.is_none_or(|d| d >= interval(*minutes)),
        }
    }
}

fn interval(minutes: u32) -> Duration {
    Duration::from_secs(u64::from(minutes.max(1)) * 60)
}

#[cfg(test)]
mod tests;
