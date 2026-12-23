use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock};

use super::{Book, Delivery};

struct StoredBook {
    path: PathBuf,
    book: Book,
    pending_save: bool,
}

impl StoredBook {
    fn load(path: PathBuf) -> Self {
        let book = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Self {
            path,
            book,
            pending_save: false,
        }
    }

    fn read<T>(&mut self, f: impl FnOnce(&Book) -> T) -> T {
        self.flush();
        f(&self.book)
    }

    fn edit<T>(&mut self, f: impl FnOnce(&mut Book) -> T) -> T {
        self.pending_save = true;
        let out = f(&mut self.book);
        self.flush();
        out
    }

    fn flush(&mut self) {
        if self.pending_save {
            match self.save() {
                Ok(()) => self.pending_save = false,
                Err(e) => eprintln!("作業の記録を保存できなかった: {e}"),
            }
        }
    }

    fn save(&self) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        crate::folder::write_atomic(&self.path, &serde_json::to_vec_pretty(&self.book)?)
    }
}

static BOOK: OnceLock<Mutex<StoredBook>> = OnceLock::new();

fn lock() -> MutexGuard<'static, StoredBook> {
    BOOK.get_or_init(|| Mutex::new(StoredBook::load(crate::folder::root().join("tasks.json"))))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

pub(super) fn read_book<T>(f: impl FnOnce(&Book) -> T) -> T {
    lock().read(f)
}

pub(super) fn edit_book<T>(f: impl FnOnce(&mut Book) -> T) -> T {
    lock().edit(f)
}

pub(super) fn take_updates(id: u64, seen: &mut usize, delivery: Delivery) -> Option<String> {
    // 配達済みの位置と受付状態は、この起動のあいだだけ使う。
    BOOK.get()?
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .book
        .take_updates(id, seen, delivery)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_reads_skip_writes_and_failed_edits_retry() {
        let dir = std::env::temp_dir().join(format!("nemu-task-store-{}", std::process::id()));
        let path = dir.join("tasks.json");
        let mut store = StoredBook::load(path.clone());
        assert_eq!(store.read(|b| b.next_id), 0);
        assert!(!path.exists());

        // 親フォルダの作成を失敗させてから、次の参照で保存できるようにする。
        std::fs::write(&dir, "").unwrap();
        store.edit(|b| b.next_id = 7);
        std::fs::remove_file(&dir).unwrap();
        assert_eq!(store.read(|b| b.next_id), 7);
        assert_eq!(StoredBook::load(path.clone()).book.next_id, 7);

        let compact = serde_json::to_string(&store.book).unwrap();
        std::fs::write(&path, &compact).unwrap();
        assert_eq!(store.read(|b| b.next_id), 7);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), compact);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
