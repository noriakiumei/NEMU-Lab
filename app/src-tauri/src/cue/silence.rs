use std::time::{Duration, Instant};

const QUIET_FOR: Duration = Duration::from_secs(3);
const QUIET_PEAK: f32 = 0.018;

pub enum Notice {
    Show,
    Hide,
}

#[derive(Default)]
pub struct Silence {
    since: Option<Instant>,
    showing: bool,
}

impl Silence {
    pub fn sample(&mut self, now: Instant, output: f32, microphone: f32) -> Option<Notice> {
        if !(output < QUIET_PEAK && microphone < QUIET_PEAK) {
            self.since = None;
            return std::mem::take(&mut self.showing).then_some(Notice::Hide);
        }

        let since = *self.since.get_or_insert(now);
        if !self.showing && now.duration_since(since) >= QUIET_FOR {
            self.showing = true;
            return Some(Notice::Show);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_once_after_both_have_been_quiet_for_three_seconds() {
        let start = Instant::now();
        let mut detector = Silence::default();
        assert!(detector.sample(start, 0.0, 0.0).is_none());
        assert!(detector
            .sample(start + Duration::from_millis(2999), 0.0, 0.0)
            .is_none());
        assert!(matches!(
            detector.sample(start + QUIET_FOR, 0.0, 0.0),
            Some(Notice::Show)
        ));
        assert!(detector
            .sample(start + Duration::from_secs(6), 0.0, 0.0)
            .is_none());
    }

    #[test]
    fn either_source_breaks_the_quiet_period() {
        for (output, microphone) in [(0.2, 0.0), (0.0, 0.2)] {
            let start = Instant::now();
            let at = |seconds| start + Duration::from_secs(seconds);
            let mut detector = Silence::default();
            assert!(detector.sample(at(0), 0.0, 0.0).is_none());
            assert!(detector.sample(at(2), output, microphone).is_none());
            assert!(detector.sample(at(3), 0.0, 0.0).is_none());
            assert!(detector.sample(at(5), 0.0, 0.0).is_none());
            assert!(matches!(
                detector.sample(at(6), 0.0, 0.0),
                Some(Notice::Show)
            ));
            assert!(matches!(
                detector.sample(at(7), output, microphone),
                Some(Notice::Hide)
            ));
        }
    }
}
