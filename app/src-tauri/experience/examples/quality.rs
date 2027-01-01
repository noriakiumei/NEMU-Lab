//! 架空の記録10万件。検索結果から正解を決めず、記録時に正解IDを固定する。
use nemu_experience::{new_id, Filter, Result, Room, Store, DAY};
use std::time::Instant;
const GROUPS: [&str; 8] = [
    "rare", "common", "short", "alias", "spelling", "negative", "time", "none",
];
const BASE: usize = 99_000;
const REPEAT: usize = 5;
struct Task {
    group: usize,
    query: String,
    day: i64,
    expected: Vec<String>,
}
fn main() -> Result<()> {
    let mut args = std::env::args().skip(1).peekable();
    let quick = args.peek().map(String::as_str) == Some("--small");
    let base = if quick {
        args.next();
        9_000
    } else {
        BASE
    };
    let tag = match args.next() {
        Some(s) if s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()) => s,
        None => new_id()?,
        _ => return Err("invalid fixture ID".into()),
    };
    println!("test profile {tag}");
    let prefix = if quick { "nemu-qa-small" } else { "nemu-qa" };
    let root = std::env::temp_dir().join(format!("{prefix}-{tag}"));
    if root.is_symlink() {
        return Err("unexpected link".into());
    }
    let mut db = Store::open(&root)?;
    db.quality_base(base)?;
    let mut tasks = Vec::new();
    for i in 0..100 {
        let day = (base as i64 / 100 + i) * DAY;
        let rare = format!("紺碧 ca{i:03}");
        let ids = db.quality_day(
            day / DAY,
            &[
                &rare,
                "ログを調査",
                "発表の準備",
                "朝まで作業した",
                "ぷりんの記録",
                "同期が好き",
                "同期は好きではない",
                "定例会で確認",
                "ログを送った",
                "朝まで作業していない",
            ],
        )?;
        for (group, (q, keys)) in [
            (rare.as_str(), vec![0]),
            ("ログ", vec![1, 8]),
            ("発表", vec![2]),
            ("徹夜", vec![3]),
            ("ﾌﾟﾘﾝ", vec![4]),
            ("好き", vec![5]),
            ("定例会", vec![7]),
            ("噴水", vec![]),
        ]
        .into_iter()
        .enumerate()
        {
            tasks.push(Task {
                group,
                query: q.into(),
                day,
                expected: keys.into_iter().map(|j: usize| ids[j].clone()).collect(),
            });
        }
    }
    db.check()?;
    println!(
        "{} items, 800 day-scoped tasks, 5 passes; {}",
        base + 1000,
        root.display()
    );
    let session = db.switch(Room::Nemu)?;
    let mut samples: [Vec<u128>; 8] = Default::default();
    let mut correct = [0.; 8];
    let mut score = [0.; 8];
    let mut extra = [0; 8];
    let mut timeouts = [0; 8];
    let discount = |j: usize| 1. / ((j + 2) as f64).log2();
    for round in 0..REPEAT {
        for i in 0..tasks.len() {
            let task = &tasks[(i * 173 + 31 * round) % tasks.len()];
            let g = task.group;
            let timer = Instant::now();
            let result = db.lookup(
                &session,
                Room::Nemu,
                &task.query,
                Filter {
                    since: Some(task.day),
                    until: Some(task.day + DAY),
                    origin: Some("USER"),
                    episode: None,
                },
            );
            samples[g].push(timer.elapsed().as_micros());
            let rows = match result {
                Ok(rows) => rows,
                Err(e) if e == "timeout" => {
                    timeouts[g] += 1;
                    continue;
                }
                Err(e) => return Err(e),
            };
            let mut hits = 0;
            let mut dcg = 0.;
            for (j, n) in rows.iter().enumerate() {
                if n.at != task.day || n.origin != "USER" {
                    return Err("scope".into());
                }
                if task.expected.contains(&n.id) {
                    hits += 1;
                    dcg += discount(j)
                } else {
                    extra[g] += 1
                }
            }
            if task.expected.is_empty() {
                if rows.is_empty() {
                    correct[g] += 1.;
                }
            } else {
                correct[g] += hits as f64 / task.expected.len() as f64;
                score[g] += dcg / (0..task.expected.len()).map(discount).sum::<f64>();
            }
        }
        println!("pass {}", round + 1);
    }
    for (g, v) in samples.iter_mut().enumerate() {
        v.sort_unstable();
        let n = v.len();
        println!("{} n={} recall_or_empty={:.3} nDCG={:.3} extra={} timeout={} p50={} p95={} p99={} max={} us",
         GROUPS[g],n,correct[g]/n as f64,score[g]/n as f64,extra[g],timeouts[g],v[n/2-1],v[95*n/100-1],v[99*n/100-1],v[n-1]);
    }
    db.check()
}
