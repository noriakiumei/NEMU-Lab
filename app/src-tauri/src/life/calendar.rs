//! 箱庭のカレンダー：曜日・祝日・学校の長期休み・季節・行事・天気。日付だけで決まる（乱数を使わない）ので、
//! 同じ日はいつも同じ天気・同じ行事になる。

use chrono::{Datelike, NaiveDate, Weekday};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Weather {
    Sunny,
    Cloudy,
    Rain,
    Snow,
}

/// その日のこと
#[derive(Debug, Clone, PartialEq)]
pub struct Today {
    pub date: NaiveDate,
    /// 祝日の名前（土日は入らない）
    pub holiday: Option<&'static str>,
    /// 学校の長期休みの名前
    pub school_break: Option<&'static str>,
    /// ネルカが学校に行く日
    pub school: bool,
    /// 土日・祝日・長期休み
    pub day_off: bool,
    pub season: &'static str,
    /// 行事（クリスマスなど）
    pub event: Option<&'static str>,
    pub weather: Weather,
}

/// 日本の祝日（振替休日・国民の休日を含む）。2026・2027 年分。ほかの年は土日だけで動く
const HOLIDAYS: &[(i32, u32, u32, &str)] = &[
    (2026, 1, 1, "元日"),
    (2026, 1, 12, "成人の日"),
    (2026, 2, 11, "建国記念の日"),
    (2026, 2, 23, "天皇誕生日"),
    (2026, 3, 20, "春分の日"),
    (2026, 4, 29, "昭和の日"),
    (2026, 5, 3, "憲法記念日"),
    (2026, 5, 4, "みどりの日"),
    (2026, 5, 5, "こどもの日"),
    (2026, 5, 6, "振替休日"),
    (2026, 7, 20, "海の日"),
    (2026, 8, 11, "山の日"),
    (2026, 9, 21, "敬老の日"),
    (2026, 9, 22, "国民の休日"),
    (2026, 9, 23, "秋分の日"),
    (2026, 10, 12, "スポーツの日"),
    (2026, 11, 3, "文化の日"),
    (2026, 11, 23, "勤労感謝の日"),
    (2027, 1, 1, "元日"),
    (2027, 1, 11, "成人の日"),
    (2027, 2, 11, "建国記念の日"),
    (2027, 2, 23, "天皇誕生日"),
    (2027, 3, 21, "春分の日"),
    (2027, 3, 22, "振替休日"),
    (2027, 4, 29, "昭和の日"),
    (2027, 5, 3, "憲法記念日"),
    (2027, 5, 4, "みどりの日"),
    (2027, 5, 5, "こどもの日"),
    (2027, 7, 19, "海の日"),
    (2027, 8, 11, "山の日"),
    (2027, 9, 20, "敬老の日"),
    (2027, 9, 23, "秋分の日"),
    (2027, 10, 11, "スポーツの日"),
    (2027, 11, 3, "文化の日"),
    (2027, 11, 23, "勤労感謝の日"),
];

/// 行事（月・日・名前）。`catalog::EVENTS` に、その日の出来事の文がある
const EVENTS: &[(u32, u32, &str)] = &[
    (1, 1, "正月"),
    (1, 2, "正月"),
    (1, 3, "正月"),
    (2, 3, "節分"),
    (2, 14, "バレンタイン"),
    (3, 14, "ホワイトデー"),
    (4, 1, "エイプリルフール"),
    (7, 7, "七夕"),
    (8, 13, "お盆"),
    (8, 14, "お盆"),
    (8, 15, "お盆"),
    (10, 31, "ハロウィン"),
    (12, 24, "クリスマスイブ"),
    (12, 25, "クリスマス"),
    (12, 31, "大晦日"),
];

fn school_break(date: NaiveDate) -> Option<&'static str> {
    let md = (date.month(), date.day());
    if ((3, 25)..=(4, 6)).contains(&md) {
        Some("春休み")
    } else if ((7, 21)..=(8, 31)).contains(&md) {
        Some("夏休み")
    } else if md >= (12, 25) || md <= (1, 7) {
        Some("冬休み")
    } else {
        None
    }
}

/// 日付から決まる乱数（0〜1）。天気に使う
fn date_unit(date: NaiveDate) -> f32 {
    let mut z = (date.num_days_from_ce() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    ((z ^ (z >> 31)) >> 40) as f32 / (1u64 << 24) as f32
}

fn weather(date: NaiveDate) -> Weather {
    let roll = date_unit(date);
    let (rain, snow) = match date.month() {
        6 | 7 => (0.45, 0.0),
        9 => (0.3, 0.0),
        1 | 2 => (0.12, 0.12),
        12 => (0.12, 0.05),
        _ => (0.2, 0.0),
    };
    if roll < snow {
        Weather::Snow
    } else if roll < snow + rain {
        Weather::Rain
    } else if roll < snow + rain + 0.25 {
        Weather::Cloudy
    } else {
        Weather::Sunny
    }
}

pub fn today(date: NaiveDate) -> Today {
    let holiday = HOLIDAYS.iter().find(|h| (h.0, h.1, h.2) == (date.year(), date.month(), date.day())).map(|h| h.3);
    let school_break = school_break(date);
    let weekend = matches!(date.weekday(), Weekday::Sat | Weekday::Sun);
    let day_off = weekend || holiday.is_some() || school_break.is_some();
    let season = match date.month() {
        3..=5 => "春",
        6..=8 => "夏",
        9..=11 => "秋",
        _ => "冬",
    };
    let event = EVENTS.iter().find(|e| (e.0, e.1) == (date.month(), date.day())).map(|e| e.2);
    Today { date, holiday, school_break, school: !day_off, day_off, season, event, weather: weather(date) }
}

impl Weather {
    pub fn label(self) -> &'static str {
        match self {
            Weather::Sunny => "晴れ",
            Weather::Cloudy => "くもり",
            Weather::Rain => "雨",
            Weather::Snow => "雪",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    #[test]
    fn days_are_right() {
        // 2026-12-09 は水曜の平日
        let t = today(d(2026, 12, 9));
        assert!(t.school && !t.day_off && t.event.is_none() && t.season == "冬");
        // 土曜は休み
        assert!(today(d(2026, 12, 12)).day_off);
        // 祝日
        assert_eq!(today(d(2026, 11, 23)).holiday, Some("勤労感謝の日"));
        assert!(!today(d(2026, 11, 23)).school);
        // 冬休みとクリスマス
        let xmas = today(d(2026, 12, 25));
        assert_eq!((xmas.school_break, xmas.event), (Some("冬休み"), Some("クリスマス")));
        assert_eq!(today(d(2027, 1, 5)).school_break, Some("冬休み"));
        assert_eq!(today(d(2026, 8, 1)).school_break, Some("夏休み"));
        // 同じ日はいつも同じ天気
        assert_eq!(today(d(2026, 6, 10)).weather, today(d(2026, 6, 10)).weather);
        // 梅雨は雨が多く、冬は雪も降る
        let rainy = (1..=30).filter(|&day| today(d(2026, 6, day)).weather == Weather::Rain).count();
        let dry = (1..=30).filter(|&day| today(d(2026, 11, day)).weather == Weather::Rain).count();
        assert!(rainy > dry, "6 月の雨 {rainy} 日、11 月 {dry} 日");
        assert!((1..=31).any(|day| today(d(2027, 1, day)).weather == Weather::Snow));
    }
}
