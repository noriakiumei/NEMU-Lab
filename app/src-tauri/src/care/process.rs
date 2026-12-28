//! 使っていないバックグラウンドプロセスを探して閉じる（PC の手入れ）。
//!
//! 「使っていない」は、次のどれにも当てはまらないアプリ。迷うものは「使っている」に倒す。
//! - 見えているウィンドウ（最小化・別の仮想デスクトップも含む）がある。親や子、同じ実行ファイルのどれかにあるときも同じ
//! - 音を出している、または測った 1 秒のあいだに CPU を使っている
//! - Windows・セキュリティ・ドライバーのもの、「触らせないアプリ」、NEMU. と、その親や子
//!
//! 閉じる直前にもう一度調べ、プロセスの番号が別のプロセスに使い回されていないかを、始まった時刻で確かめる。

use std::collections::{HashMap, HashSet};

use serde::Serialize;

/// 1 つのプロセス
#[derive(Debug, Clone, Default)]
pub struct Proc {
    pub pid: u32,
    pub parent: u32,
    /// 始まった時刻（1601 年からの 100 ナノ秒）。読めなければ 0
    pub started: u64,
    /// 実行ファイルの場所。読めなければ空
    pub path: String,
    pub memory: u64,
    /// 測ったあいだに使った CPU（1 つのコアを使い切ると 1.0）
    pub cpu: f64,
    pub window: bool,
    pub sound: bool,
}

/// 使っていないアプリ 1 つ（親と子をまとめたもの）
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Idle {
    /// 閉じるときに渡す印
    pub key: String,
    pub name: String,
    pub path: String,
    pub memory: u64,
    pub count: usize,
    /// 起動したアプリがもう終わっていて、残されている
    pub leftover: bool,
    /// 閉じるプロセス（番号と、始まった時刻）
    #[serde(skip)]
    pub members: Vec<(u32, u64)>,
}

/// これより CPU を使っていたら、裏で仕事をしている
const BUSY_CPU: f64 = 0.02;

/// アプリを起動するだけの Windows の部品。ここから先の親は、同じアプリとみなさない
const STARTERS: [&str; 9] = [
    "explorer.exe", "svchost.exe", "services.exe", "wininit.exe", "winlogon.exe", "userinit.exe", "sihost.exe", "taskhostw.exe",
    "runtimebroker.exe",
];

/// 閉じる候補に出さないものの場所（小文字）。セキュリティ・ドライバー・Windows に付いているもの
const KEEP_PATHS: [&str; 14] = [
    "\\windows defender", "\\windows security", "\\windowsapps\\microsoftwindows.", "\\windowsapps\\microsoft.windows",
    "\\windowsapps\\microsoft.sechealthui", "\\synaptics\\", "\\realtek\\", "\\intel\\", "\\nvidia corporation\\", "\\amd\\",
    "\\norton", "\\mcafee", "\\eset\\", "\\trend micro\\",
];

fn file_name(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or("")
}

/// 候補に出さないアプリか。`windows` は Windows のフォルダ（小文字）
fn keep(path: &str, windows: &str, blocked: &[String]) -> bool {
    let lower = path.to_lowercase();
    lower.is_empty()
        || lower.starts_with(windows)
        || KEEP_PATHS.iter().any(|p| lower.contains(p))
        || file_name(&lower) == "nemu.exe"
        || blocked.iter().any(|b| b.trim().eq_ignore_ascii_case(file_name(path)))
}

/// 使っていないアプリを、メモリの大きい順に返す。`me` は NEMU. 自身の番号
pub fn idle(all: &[Proc], me: u32, windows: &str, blocked: &[String]) -> Vec<Idle> {
    let by_pid: HashMap<u32, &Proc> = all.iter().map(|p| (p.pid, p)).collect();
    // 生きている親。番号が使い回されていたら（親のほうが新しい）親ではない
    let parent = |p: &Proc| by_pid.get(&p.parent).copied().filter(|q| q.pid != p.pid && q.started <= p.started);
    let starter = |p: &Proc| STARTERS.contains(&file_name(&p.path).to_lowercase().as_str());
    let root = |p: &Proc| {
        let mut now = by_pid[&p.pid];
        for _ in 0..64 {
            match parent(now) {
                Some(up) if !starter(up) => now = up,
                _ => break,
            }
        }
        now.pid
    };
    let mut groups: HashMap<u32, Vec<&Proc>> = HashMap::new();
    for p in all.iter().filter(|p| !starter(p)) {
        groups.entry(root(p)).or_default().push(p);
    }
    let used = |p: &Proc| p.window || p.sound || p.cpu >= BUSY_CPU || p.pid == me;
    // 同じ実行ファイルの別のプロセスにウィンドウがあれば、そのアプリは使っている
    let used_paths: HashSet<String> = all.iter().filter(|p| used(p)).map(|p| p.path.to_lowercase()).collect();
    let mut found: Vec<Idle> = groups
        .into_iter()
        .filter(|(_, members)| !members.iter().any(|p| used(p) || used_paths.contains(&p.path.to_lowercase())))
        .filter_map(|(root, members)| {
            // 守るものが 1 つでも混ざっていたら（Windows の cmd.exe などの道具は別）、まとめて出さない
            if members.iter().any(|p| p.path.is_empty() || (keep(&p.path, windows, blocked) && !p.path.to_lowercase().starts_with(windows))) {
                return None;
            }
            let mut mine: Vec<&Proc> = members.into_iter().filter(|p| !keep(&p.path, windows, blocked) && p.started > 0).collect();
            mine.sort_by_key(|p| (p.pid != root, p.started, p.pid));
            let first = *mine.first()?;
            Some(Idle {
                key: format!("{}-{}", first.pid, first.started),
                name: file_name(&first.path).to_string(),
                path: first.path.clone(),
                memory: mine.iter().map(|p| p.memory).sum(),
                count: mine.len(),
                leftover: parent(by_pid[&root]).is_none(),
                members: mine.iter().map(|p| (p.pid, p.started)).collect(),
            })
        })
        .collect();
    found.sort_by(|a, b| b.memory.cmp(&a.memory).then_with(|| a.key.cmp(&b.key)));
    found
}

#[cfg(windows)]
pub use win::{close, entries, running_paths, snapshot, windows_dir};

#[cfg(not(windows))]
mod other {
    pub fn snapshot() -> Result<Vec<super::Proc>, String> {
        Err("プロセスを調べるのは Windows だけ".into())
    }
    pub fn close(_members: &[(u32, u64)]) -> Result<(), String> {
        Err("プロセスを閉じるのは Windows だけ".into())
    }
    pub fn running_paths() -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
    pub fn windows_dir() -> String {
        "c:\\windows\\".into()
    }
}
#[cfg(not(windows))]
pub use other::{close, running_paths, snapshot, windows_dir};

#[cfg(windows)]
mod win {
    use std::collections::{HashMap, HashSet};
    use std::time::{Duration, Instant};

    use windows::core::{Interface, BOOL, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, HWND, LPARAM, RECT, WAIT_OBJECT_0, WPARAM};
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::System::Threading::{
        GetCurrentProcessId, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
        PROCESS_ACCESS_RIGHTS, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible, PostMessageW, WM_CLOSE,
    };

    use super::Proc;

    /// CPU を測る長さ
    const SAMPLE: Duration = Duration::from_secs(1);
    /// 閉じるように頼んでから、強制で終わらせるまで
    const POLITE: Duration = Duration::from_millis(1500);

    /// 使い終わったら閉じるハンドル
    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: `OpenProcess`・`CreateToolhelp32Snapshot` で開いたもので、ここでだけ閉じる
            let _ = unsafe { CloseHandle(self.0) };
        }
    }

    fn open(pid: u32, rights: PROCESS_ACCESS_RIGHTS) -> Option<Handle> {
        unsafe { OpenProcess(rights, false, pid) }.ok().map(Handle)
    }

    fn ticks(t: FILETIME) -> u64 {
        (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)
    }

    /// 始まった時刻と、使った CPU の時間（どちらも 100 ナノ秒）
    fn times(handle: &Handle) -> Option<(u64, u64)> {
        let (mut start, mut end, mut kernel, mut user) = Default::default();
        unsafe { GetProcessTimes(handle.0, &mut start, &mut end, &mut kernel, &mut user) }.ok()?;
        Some((ticks(start), ticks(kernel) + ticks(user)))
    }

    fn path(handle: &Handle) -> String {
        let mut buffer = [0u16; 1024];
        let mut size = buffer.len() as u32;
        match unsafe { QueryFullProcessImageNameW(handle.0, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut size) } {
            Ok(()) => String::from_utf16_lossy(&buffer[..size as usize]),
            Err(_) => String::new(),
        }
    }

    fn memory(handle: &Handle) -> u64 {
        let mut counters = PROCESS_MEMORY_COUNTERS::default();
        let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        match unsafe { GetProcessMemoryInfo(handle.0, &mut counters, size) } {
            Ok(()) => counters.WorkingSetSize as u64,
            Err(_) => 0,
        }
    }

    fn session(pid: u32) -> Option<u32> {
        let mut id = 0;
        unsafe { ProcessIdToSessionId(pid, &mut id) }.ok().map(|_| id)
    }

    /// 動いているプロセスの番号と親の番号
    pub fn entries() -> Result<Vec<(u32, u32)>, String> {
        let snapshot = Handle(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }.map_err(|e| e.to_string())?);
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found = Vec::new();
        let mut next = unsafe { Process32FirstW(snapshot.0, &mut entry) };
        while next.is_ok() {
            found.push((entry.th32ProcessID, entry.th32ParentProcessID));
            next = unsafe { Process32NextW(snapshot.0, &mut entry) };
        }
        Ok(found)
    }

    unsafe extern "system" fn collect(hwnd: HWND, all: LPARAM) -> BOOL {
        // SAFETY: `all` は下の `EnumWindows` に渡した `Vec<HWND>` を指す
        unsafe { (*(all.0 as *mut Vec<HWND>)).push(hwnd) };
        BOOL(1)
    }

    fn top_windows() -> Vec<(HWND, u32)> {
        let mut all: Vec<HWND> = Vec::new();
        let _ = unsafe { EnumWindows(Some(collect), LPARAM(&mut all as *mut Vec<HWND> as isize)) };
        all.into_iter()
            .map(|hwnd| {
                let mut pid = 0;
                unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
                (hwnd, pid)
            })
            .collect()
    }

    /// 見えている（最小化も）ウィンドウを持つプロセス。大きさのない、隠れたウィンドウは数えない
    fn with_window() -> HashSet<u32> {
        top_windows()
            .into_iter()
            .filter(|&(hwnd, _)| unsafe {
                let mut r = RECT::default();
                IsWindowVisible(hwnd).as_bool()
                    && (IsIconic(hwnd).as_bool() || (GetWindowRect(hwnd, &mut r).is_ok() && r.right - r.left > 1 && r.bottom - r.top > 1))
            })
            .map(|(_, pid)| pid)
            .collect()
    }

    /// 音を出している最中のプロセス（いまの出力先で）
    fn with_sound() -> HashSet<u32> {
        // SAFETY: 初めて呼ぶスレッドのために COM を用意し、成功した回だけ片づける。中で作ったものは片づける前に捨てる
        unsafe {
            let ready = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            let read = || -> windows::core::Result<HashSet<u32>> {
                let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let manager: IAudioSessionManager2 = devices.GetDefaultAudioEndpoint(eRender, eMultimedia)?.Activate(CLSCTX_ALL, None)?;
                let sessions = manager.GetSessionEnumerator()?;
                let mut found = HashSet::new();
                for i in 0..sessions.GetCount()? {
                    let control = sessions.GetSession(i)?;
                    if control.GetState()? == AudioSessionStateActive {
                        found.insert(control.cast::<IAudioSessionControl2>()?.GetProcessId()?);
                    }
                }
                Ok(found)
            };
            let found = read().unwrap_or_default();
            if ready {
                CoUninitialize();
            }
            found
        }
    }

    /// いま使っている人の、動いているプロセスを調べる（CPU を測るので 1 秒ほどかかる）
    pub fn snapshot() -> Result<Vec<Proc>, String> {
        let mine = session(unsafe { GetCurrentProcessId() });
        let entries: Vec<(u32, u32)> = entries()?.into_iter().filter(|&(pid, _)| pid > 4 && session(pid) == mine).collect();
        let read = |pid| open(pid, PROCESS_QUERY_LIMITED_INFORMATION);
        let before: HashMap<u32, (u64, u64)> = entries.iter().filter_map(|&(pid, _)| Some((pid, times(&read(pid)?)?))).collect();
        let from = Instant::now();
        std::thread::sleep(SAMPLE);
        let took = from.elapsed().as_secs_f64();
        let (windows, sounds) = (with_window(), with_sound());
        Ok(entries
            .into_iter()
            .map(|(pid, parent)| {
                let handle = read(pid);
                let now = handle.as_ref().and_then(times);
                let cpu = match (before.get(&pid), now) {
                    (Some(a), Some(b)) if a.0 == b.0 => (b.1 - a.1.min(b.1)) as f64 / 1e7 / took,
                    // 測っているあいだに始まったものは、使っているとみなす
                    _ => 1.0,
                };
                Proc {
                    pid,
                    parent,
                    started: now.map_or(0, |n| n.0),
                    path: handle.as_ref().map(path).unwrap_or_default(),
                    memory: handle.as_ref().map(memory).unwrap_or(0),
                    cpu,
                    window: windows.contains(&pid),
                    sound: sounds.contains(&pid),
                }
            })
            .collect())
    }

    /// 動いているプロセスの実行ファイルの場所
    pub fn running_paths() -> Result<Vec<String>, String> {
        Ok(entries()?
            .into_iter()
            .filter_map(|(pid, _)| open(pid, PROCESS_QUERY_LIMITED_INFORMATION).map(|h| path(&h)))
            .filter(|p| !p.is_empty())
            .collect())
    }

    /// Windows のフォルダ（小文字、最後は \）
    pub fn windows_dir() -> String {
        let dir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        format!("{}\\", dir.trim_end_matches('\\').to_lowercase())
    }

    /// プロセスを閉じる。まずウィンドウに閉じるように頼み、残ったものを終わらせる。
    /// 番号が別のプロセスに使い回されていたら（始まった時刻が違う）、触らない
    pub fn close(members: &[(u32, u64)]) -> Result<(), String> {
        let mut failed = 0;
        let mut open_now = Vec::new();
        for &(pid, started) in members {
            match open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE) {
                Some(handle) if times(&handle).is_some_and(|t| t.0 == started) => open_now.push((pid, handle)),
                Some(_) => {}
                // もういないなら閉じたのと同じ。いるのに開けないのは、権限が足りない
                None if open(pid, PROCESS_QUERY_LIMITED_INFORMATION).and_then(|h| times(&h)).is_some_and(|t| t.0 == started) => failed += 1,
                None => {}
            }
        }
        for (hwnd, pid) in top_windows() {
            if open_now.iter().any(|(p, _)| *p == pid) {
                let _ = unsafe { PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)) };
            }
        }
        let until = Instant::now() + POLITE;
        for (_, handle) in &open_now {
            let left = until.saturating_duration_since(Instant::now()).as_millis() as u32;
            let gone = |ms| unsafe { WaitForSingleObject(handle.0, ms) } == WAIT_OBJECT_0;
            if gone(left) {
                continue;
            }
            let _ = unsafe { TerminateProcess(handle.0, 1) };
            if !gone(2000) {
                failed += 1;
            }
        }
        match failed {
            0 => Ok(()),
            n => Err(format!("{n} 個のプロセスを閉じられなかった（管理者として動いているかもしれない）")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN: &str = "c:\\windows\\";

    fn p(pid: u32, parent: u32, path: &str) -> Proc {
        Proc { pid, parent, started: u64::from(pid), path: path.into(), memory: 10, ..Default::default() }
    }

    fn names(all: &[Proc], blocked: &[String]) -> Vec<String> {
        idle(all, 1, WIN, blocked).into_iter().map(|i| i.name).collect()
    }

    #[test]
    fn groups_children_and_marks_leftovers() {
        let all = [
            p(10, 5, "C:\\Windows\\explorer.exe"),
            p(20, 10, "C:\\Apps\\chat.exe"),
            p(21, 20, "C:\\Apps\\helper.exe"),
            p(30, 999, "C:\\node\\node.exe"),
        ];
        let found = idle(&all, 1, WIN, &[]);
        let chat = found.iter().find(|i| i.name == "chat.exe").unwrap();
        assert_eq!((chat.count, chat.memory, chat.leftover), (2, 20, false));
        assert_eq!(chat.members, vec![(20, 20), (21, 21)]);
        assert!(found.iter().find(|i| i.name == "node.exe").unwrap().leftover);
        assert_eq!(found.len(), 2);
    }

    /// 親・子・同じ実行ファイルのどれかを使っていれば、候補に出さない。あいだに cmd.exe がはさまっても、つながりをたどる
    #[test]
    fn keeps_what_is_in_use() {
        let window = |mut x: Proc| { x.window = true; x };
        let all = [
            window(p(20, 0, "C:\\Apps\\editor.exe")),
            p(21, 20, "C:\\Windows\\System32\\cmd.exe"),
            p(22, 21, "C:\\node\\node.exe"),
            p(40, 0, "C:\\Apps\\Editor.exe"),
            Proc { sound: true, ..p(50, 0, "C:\\Apps\\music.exe") },
            Proc { cpu: 0.5, ..p(60, 0, "C:\\Apps\\build.exe") },
        ];
        assert!(names(&all, &[]).is_empty());
    }

    #[test]
    fn keeps_windows_security_nemu_and_blocked_apps() {
        let all = [
            p(1, 0, "C:\\dev\\nemu-dev.exe"),
            p(2, 1, "C:\\Apps\\voice.exe"),
            p(11, 0, "C:\\Trial\\nemu.exe"),
            p(12, 11, "C:\\Apps\\python.exe"),
            p(13, 0, "C:\\Windows\\System32\\ctfmon.exe"),
            p(14, 0, "C:\\Program Files\\Windows Defender\\MsMpEng.exe"),
            p(15, 0, "C:\\Apps\\1Password.exe"),
            p(16, 0, ""),
        ];
        assert!(names(&all, &["1password.exe".into()]).is_empty());
    }

    /// 親の番号が、あとから始まった別のプロセスに使い回されていたら、つながりとみなさない
    #[test]
    fn ignores_reused_parent_ids() {
        let all = [Proc { window: true, started: 100, ..p(20, 0, "C:\\Apps\\new.exe") }, Proc { started: 50, ..p(30, 20, "C:\\Apps\\old.exe") }];
        assert_eq!(names(&all, &[]), ["old.exe"]);
    }

    /// このテストが自分で始めたプロセスだけを閉じる
    #[cfg(windows)]
    #[test]
    fn closes_only_the_same_process() {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let all = snapshot().unwrap();
        let mine = all.iter().find(|x| x.pid == child.id()).expect("始めたプロセスが一覧にない");
        assert!(!idle(&all, std::process::id(), &windows_dir(), &[]).iter().any(|i| i.members.iter().any(|m| m.0 == child.id())));
        close(&[(mine.pid, mine.started + 1)]).unwrap();
        assert!(child.try_wait().unwrap().is_none(), "始まった時刻が違うのに閉じた");
        close(&[(mine.pid, mine.started)]).unwrap();
        assert!(child.wait().is_ok_and(|s| !s.success()));
    }
}
