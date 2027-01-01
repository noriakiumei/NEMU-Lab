//! WinSQLite3 の所有権をここに閉じ込める。SQL文は固定、値はすべてバインド。
use super::Result;
use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    path::Path,
    ptr::{self, null_mut},
    time::Instant,
};
type Raw = *mut c_void;
type Destructor = Option<unsafe extern "C" fn(Raw)>;
#[link(name = "winsqlite3")]
extern "C" {
    fn sqlite3_open_v2(
        path: *const c_char,
        out: *mut Raw,
        flags: c_int,
        vfs: *const c_char,
    ) -> c_int;
    fn sqlite3_close_v2(db: Raw) -> c_int;
    fn sqlite3_errmsg(db: Raw) -> *const c_char;
    fn sqlite3_prepare_v2(
        db: Raw,
        sql: *const c_char,
        len: c_int,
        out: *mut Raw,
        tail: *mut *const c_char,
    ) -> c_int;
    fn sqlite3_step(stmt: Raw) -> c_int;
    fn sqlite3_finalize(stmt: Raw) -> c_int;
    fn sqlite3_bind_text(
        stmt: Raw,
        index: c_int,
        value: *const c_char,
        len: c_int,
        drop: Destructor,
    ) -> c_int;
    fn sqlite3_bind_parameter_count(stmt: Raw) -> c_int;
    fn sqlite3_column_text(stmt: Raw, col: c_int) -> *const c_char;
    fn sqlite3_column_count(stmt: Raw) -> c_int;
    fn sqlite3_progress_handler(
        db: Raw,
        n: c_int,
        callback: Option<unsafe extern "C" fn(Raw) -> c_int>,
        ctx: Raw,
    );
    fn sqlite3_backup_init(dst: Raw, name: *const c_char, src: Raw, from: *const c_char) -> Raw;
    fn sqlite3_backup_step(b: Raw, pages: c_int) -> c_int;
    fn sqlite3_backup_finish(b: Raw) -> c_int;
}
pub type Rows = Vec<Vec<String>>;
pub struct Db(Raw);
// 一つの所有者だけが FULLMUTEX 接続を使う。共有参照をスレッド間で渡さない。
unsafe impl Send for Db {}
struct Stmt(Raw);
impl Drop for Stmt {
    fn drop(&mut self) {
        unsafe {
            sqlite3_finalize(self.0);
        }
    }
}
impl Drop for Db {
    fn drop(&mut self) {
        unsafe {
            sqlite3_close_v2(self.0);
        }
    }
}
struct Budget(Raw);
impl Drop for Budget {
    fn drop(&mut self) {
        unsafe { sqlite3_progress_handler(self.0, 0, None, null_mut()) }
    }
}
unsafe extern "C" fn elapsed(p: Raw) -> c_int {
    (Instant::now() >= *(p as *const Instant)) as c_int
}
impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let path = CString::new(path.to_str().ok_or("path")?).map_err(|_| "path")?;
        let mut p = null_mut();
        // READWRITE | CREATE | FULLMUTEX。URI と拡張のロードは使わない。
        let rc = unsafe { sqlite3_open_v2(path.as_ptr(), &mut p, 0x10006, ptr::null()) };
        if p.is_null() {
            return Err("open".into());
        }
        let db = Self(p);
        db.check(rc)?;
        for s in [
            "PRAGMA busy_timeout=5",
            "PRAGMA foreign_keys=ON",
            "PRAGMA trusted_schema=OFF",
            "PRAGMA secure_delete=ON",
            "PRAGMA synchronous=FULL",
            "PRAGMA temp_store=MEMORY",
            "PRAGMA mmap_size=0",
            "PRAGMA cache_size=-2048",
            "PRAGMA wal_autocheckpoint=256",
        ] {
            db.exec(s, &[])?;
        }
        Ok(db)
    }
    fn check(&self, rc: c_int) -> Result<()> {
        if rc == 0 {
            return Ok(());
        }
        if rc == 9 {
            return Err("timeout".into());
        }
        let e = unsafe { CStr::from_ptr(sqlite3_errmsg(self.0)) }.to_string_lossy();
        Err(format!("SQLite {rc} {e}"))
    }
    pub fn query(&self, sql: &str, params: &[&dyn ToString]) -> Result<Rows> {
        let sql = CString::new(sql).map_err(|_| "sql")?;
        // SQLITE_STATIC。値の寿命は必ず Stmt の drop より長い。
        let values = params
            .iter()
            .map(|v| CString::new(v.to_string()).map_err(|_| "nul"))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut raw = null_mut();
        unsafe {
            self.check(sqlite3_prepare_v2(
                self.0,
                sql.as_ptr(),
                -1,
                &mut raw,
                null_mut(),
            ))?;
            if raw.is_null() {
                return Err("empty sql".into());
            }
            let stmt = Stmt(raw);
            if sqlite3_bind_parameter_count(raw) as usize != values.len() {
                return Err("arity".into());
            }
            for (i, s) in values.iter().enumerate() {
                self.check(sqlite3_bind_text(raw, (i + 1) as i32, s.as_ptr(), -1, None))?;
            }
            let mut rows = vec![];
            loop {
                match sqlite3_step(stmt.0) {
                    100 => {
                        let mut row = vec![];
                        for col in 0..sqlite3_column_count(raw) {
                            let p = sqlite3_column_text(raw, col);
                            if p.is_null() {
                                return Err("unexpected NULL".into());
                            }
                            row.push(CStr::from_ptr(p).to_str().map_err(|_| "utf8")?.to_owned());
                        }
                        rows.push(row);
                    }
                    101 => return Ok(rows),
                    rc => self.check(rc)?,
                }
            }
        }
    }
    pub fn exec(&self, sql: &str, params: &[&dyn ToString]) -> Result<()> {
        self.query(sql, params).map(drop)
    }
    pub fn one(&self, sql: &str, p: &[&dyn ToString]) -> Result<String> {
        self.query(sql, p)?
            .into_iter()
            .next()
            .and_then(|r| r.into_iter().next())
            .ok_or_else(|| "missing row".into())
    }
    pub fn tx<T>(&self, f: impl FnOnce() -> Result<T>) -> Result<T> {
        // BEGIN だけを再試行する。副作用のある本体は1回しか呼び出さない。
        for wait in [20u64, 80, 320, 0] {
            match self.exec("BEGIN IMMEDIATE", &[]) {
                Ok(()) => break,
                Err(e)
                    if wait != 0 && (e.starts_with("SQLite 5 ") || e.starts_with("SQLite 6 ")) =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(wait));
                }
                Err(e) => return Err(e),
            }
        }
        struct Rollback<'a>(&'a Db, bool);
        impl Drop for Rollback<'_> {
            fn drop(&mut self) {
                if self.1 {
                    let _ = self.0.exec("ROLLBACK", &[]);
                }
            }
        }
        let mut guard = Rollback(self, true);
        let v = f()?;
        self.exec("COMMIT", &[])?;
        guard.1 = false;
        Ok(v)
    }
    pub fn deadline<T>(&self, mut at: Instant, f: impl FnOnce() -> Result<T>) -> Result<T> {
        // コールバックを外してから at の寿命が切れる。
        unsafe {
            sqlite3_progress_handler(self.0, 256, Some(elapsed), (&mut at as *mut Instant).cast())
        }
        let _reset = Budget(self.0);
        f()
    }
    pub fn backup(&self, target: &Db) -> Result<()> {
        unsafe {
            let b = sqlite3_backup_init(target.0, c"main".as_ptr(), self.0, c"main".as_ptr());
            if b.is_null() {
                return Err("backup init".into());
            }
            let rc = sqlite3_backup_step(b, -1);
            target.check(sqlite3_backup_finish(b))?;
            if rc != 101 {
                return Err(format!("backup {rc}"));
            }
        }
        Ok(())
    }
}
