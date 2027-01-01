use nemu_experience::{
    fixture::{sample, QUERIES},
    legacy, new_id, Filter, Result, Room, Store,
};
use std::time::Instant;
fn measure(label: &str, mut f: impl FnMut(&str) -> Result<usize>) -> Result<()> {
    let mut us = vec![];
    for _ in 0..5 {
        for q in QUERIES {
            let t = Instant::now();
            let n = f(q).map_err(|e| format!("{q} {e} {:?}", t.elapsed()))?;
            let dt = t.elapsed().as_micros();
            if n != 6 {
                return Err(format!("{q}: {n}"));
            }
            us.push(dt);
        }
    }
    us.sort();
    println!(
        "{label} n={} p50={} p95={} max={} us",
        us.len(),
        us[12],
        us[23],
        us[24]
    );
    Ok(())
}
fn main() -> Result<()> {
    let root = std::env::temp_dir().join(format!("nemu-bench-{}", new_id()?));
    let mut db = Store::open(&root)?;
    let mut start = 0;
    for n in [36500, 100000, 109500, 182500, 365000] {
        let t = Instant::now();
        db.seed(start, n)?;
        start = n;
        println!(
            "seed {n} took {:?}, db bytes={}",
            t.elapsed(),
            root.join("memory.db").metadata().map_err(|_| "size")?.len()
        );
        let key = db.switch(Room::Nemu)?;
        measure("SQLite", |q| {
            Ok(db.lookup(&key, Room::Nemu, q, Filter::default())?.len())
        })?;
        if n == 100000 {
            let docs = (0..n)
                .map(|i| legacy::Chunk {
                    path: "day.md".into(),
                    start: i,
                    end: i,
                    snippet: sample(i),
                })
                .collect::<Vec<_>>();
            measure("legacy", |q| Ok(legacy::search(&docs, q, 6, false).len()))?;
        }
        db.check()?;
    }
    println!("fixture directory {}", root.display());
    Ok(())
}
