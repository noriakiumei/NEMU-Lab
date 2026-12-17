use std::time::{Duration, Instant};

use chrono::{NaiveDateTime, NaiveTime};

use super::{Routine, State, When};

/// 毎日の時刻を過ぎてから、これより遅れたら出さない（朝 9 時の分を、昼に起動したときに出さない）
const DAILY_LATE: Duration = Duration::from_secs(30 * 60);
/// 毎日のルーティンを出せなかったとき（チャットの返事を考えていた・頭脳が答えなかった）、これだけ待ってやり直す
const DAILY_RETRY: Duration = Duration::from_secs(2 * 60);

impl State {
    pub(super) fn retry_daily(&mut self, id: &str, tick: Instant) {
        self.fired.remove(id);
        self.save_fired();
        self.checked.insert(id.to_owned(), tick);
    }

    /// `wait` は、時刻になったが、まだ出さないもの（出したことにしない）
    pub(super) fn next_due(&mut self, local: NaiveDateTime, tick: Instant, wait: impl Fn(&Routine) -> bool) -> Option<Routine> {
        let routine = self
            .routines
            .iter()
            .find(|r| r.on && !r.ask.trim().is_empty() && self.is_due(r, local, tick) && !wait(r))?
            .clone();
        match routine.when {
            When::Daily { .. } => {
                self.fired.insert(routine.id.clone(), local.date());
                self.save_fired();
            }
            When::Quiet { .. } => self.last_talk = tick,
            When::Every { .. } => {
                self.checked.insert(routine.id.clone(), tick);
            }
        }
        Some(routine)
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
            When::Quiet { minutes } => tick.duration_since(self.last_talk) >= interval(*minutes),
            When::Every { minutes } => since_check.is_none_or(|d| d >= interval(*minutes)),
        }
    }
}

fn interval(minutes: u32) -> Duration {
    Duration::from_secs(u64::from(minutes.max(1)) * 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(tick: Instant, routines: Vec<Routine>) -> State {
        State {
            routines,
            last_talk: tick,
            fired_file: None,
            fired: Default::default(),
            checked: Default::default(),
            told: Default::default(),
        }
    }

    fn at(hour: u32, minute: u32) -> NaiveDateTime {
        chrono::NaiveDate::from_ymd_opt(2026, 12, 10)
            .unwrap()
            .and_hms_opt(hour, minute, 0)
            .unwrap()
    }

    #[test]
    fn daily_respects_time_window_retry_delay_and_fired_date() {
        let tick = Instant::now();
        let morning = super::super::defaults().remove(0);
        let mut state = state(tick, vec![morning]);
        assert!(state.next_due(at(8, 59), tick, |_| false).is_none());
        assert!(state.next_due(at(9, 30), tick, |_| false).is_none());
        assert!(state.next_due(at(9, 0), tick, |_| false).is_some());
        assert!(state.next_due(at(9, 1), tick, |_| false).is_none());

        state.retry_daily("morning", tick);
        assert!(state
            .next_due(at(9, 1), tick + Duration::from_secs(119), |_| false)
            .is_none());
        assert!(state
            .next_due(at(9, 2), tick + Duration::from_secs(120), |_| false)
            .is_some());
    }

    #[test]
    fn first_due_wins_and_intervals_have_a_one_minute_minimum() {
        let routine = |id: &str, when| Routine {
            id: id.into(),
            on: true,
            when,
            ask: "話す".into(),
        };
        let tick = Instant::now();
        let local = at(12, 0);
        let mut state = state(
            tick,
            vec![
                routine("quiet", When::Quiet { minutes: 0 }),
                routine("every", When::Every { minutes: 0 }),
            ],
        );
        assert_eq!(state.next_due(local, tick, |_| false).unwrap().id, "every");
        assert!(state
            .next_due(local, tick + Duration::from_secs(59), |_| false)
            .is_none());
        let later = tick + Duration::from_secs(60);
        assert_eq!(state.next_due(local, later, |_| false).unwrap().id, "quiet");
        assert_eq!(state.next_due(local, later, |_| false).unwrap().id, "every");
        assert!(state.next_due(local, later, |_| false).is_none());
    }

    #[test]
    fn waiting_routines_are_not_used_up() {
        let tick = Instant::now();
        let mut state = state(tick, super::super::defaults());
        // 話したばかりで待つあいだは、出したことにしない。待つ理由がなくなったら出る
        assert!(state.next_due(at(9, 0), tick, |_| true).is_none());
        assert_eq!(state.next_due(at(9, 5), tick, |_| false).unwrap().id, "morning");
        // 待っているものがあっても、ほかのルーティンは止めない
        state.routines[2].on = true;
        let later = tick + Duration::from_secs(3600);
        assert_eq!(state.next_due(at(10, 0), later, |r| r.id == "quiet").unwrap().id, "before-event");
        assert_eq!(state.next_due(at(10, 0), later, |_| false).unwrap().id, "quiet");
    }
}
