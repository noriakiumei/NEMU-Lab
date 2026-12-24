//! 実際の会話やユーザーフォルダを使わず、同じ SQLite に繰り返し接続する。
use nemu_experience::{new_id, Command, Result, Room, Store};
fn main() -> Result<()> {
    let root = std::env::temp_dir().join("NEMU-Memory-CLI-v1");
    let mut db = Store::open(&root)?;
    println!(
        "架空データのみ。 /next 翌日 /verify 模擬検証 /list 一覧 /forget ID を削除 /quit 終了"
    );
    for line in std::io::stdin().lines() {
        let line = line.map_err(|_| "input")?;
        let (action, target) = match line.as_str() {
            "/quit" => break,
            "/list" => {
                for n in db.snapshot(Room::Nemu)?.history {
                    println!("{} {} {}", n.id, n.kind, n.text)
                }
                continue;
            }
            "/next" => ("next", ""),
            "/verify" => ("verify", ""),
            s if s.starts_with("/forget ") => ("forget", &s[8..]),
            _ => ("say", ""),
        };
        let c = Command {
            request: new_id()?,
            epoch: db.epoch()?,
            room: Room::Nemu,
            action: action.into(),
            text: line.clone(),
            secret: false,
            target: target.into(),
        };
        let v = db.apply(&c)?;
        println!(
            "{:?} B={:.3} 親しさ={:.3}  {}  {:?}",
            v.act, v.support, v.closeness, v.reply, v.evidence
        );
    }
    db.check()
}
