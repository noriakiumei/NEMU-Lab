//! Windows のショートカット（デスクトップ・スタートメニュー・タスクバーのピン留め）と、
//! タスクバーのボタンのアイコンを、設定で選んだアイコンにそろえる（#176）。
//!
//! Windows はアイコンを「ファイルの場所」で覚えて（キャッシュして）いるので、exe の中のアイコンを替えても、
//! 前の版を入れた PC では前のアイコンが出続けることがある。そこで、選んだアイコンを
//! 中身から決めた名前（`nemu-<id>-<中身のハッシュ>.ico`）でアプリのデータフォルダに書き出し、
//! ショートカットがそのファイルを指すようにする。アイコンの絵が変われば名前も変わるので、
//! 古いキャッシュは使われない。
//!
//! 起動したとき（と、インストーラーがあとからデスクトップのショートカットを作る分を拾うため少しあと）と、
//! 設定でアイコンを選んだときに動く。ショートカットが NEMU. の exe を指していないものは触らない。

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, WebviewWindow};

/// 中身から作る短いハッシュ（FNV-1a）。ファイル名に入れて、絵が変わったら別のファイルにする
fn content_hash(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:08x}", hash as u32)
}

/// 選んだアイコンの .ico を書き出し、その場所を返す。前に書き出した別の .ico は消す
pub fn write_ico(app: &AppHandle, id: &str, ico: &[u8]) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("app-icons");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let name = format!("nemu-{id}-{}.ico", content_hash(ico));
    let path = dir.join(&name);
    if std::fs::read(&path).ok().as_deref() != Some(ico) {
        std::fs::write(&path, ico).map_err(|error| error.to_string())?;
    }
    // ほかの .ico（前に選んだもの・前の版の絵）は消す。ショートカットはこのあと新しいほうに向け直す
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let other = entry.file_name();
            let other = other.to_string_lossy();
            if other.starts_with("nemu-") && other.ends_with(".ico") && other != name {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(path)
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};

    use windows::core::{Interface, GUID, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE,
    };
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_RoamingAppData, IShellLinkW, SHChangeNotify,
        SHGetKnownFolderPath, ShellLink, KF_FLAG_DEFAULT, SHCNE_UPDATEITEM, SHCNF_PATHW,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, LoadImageW, SendMessageW, HICON, ICON_BIG, ICON_SMALL, IMAGE_ICON,
        LR_LOADFROMFILE, SM_CXICON, SM_CXSMICON, WM_SETICON,
    };

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn from_wide(buffer: &[u16]) -> PathBuf {
        let len = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
        PathBuf::from(OsString::from_wide(&buffer[..len]))
    }

    fn known_folder(id: &GUID) -> Option<PathBuf> {
        unsafe {
            let raw = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
            let path = PathBuf::from(raw.to_string().ok()?);
            CoTaskMemFree(Some(raw.0 as _));
            Some(path)
        }
    }

    /// NEMU. のショートカットがありそうなフォルダの .lnk（スタートメニューは1つ下のフォルダまで）
    fn candidate_links() -> Vec<PathBuf> {
        let mut dirs = Vec::new();
        if let Some(desktop) = known_folder(&FOLDERID_Desktop) {
            dirs.push((desktop, false));
        }
        if let Some(programs) = known_folder(&FOLDERID_Programs) {
            dirs.push((programs, true));
        }
        if let Some(roaming) = known_folder(&FOLDERID_RoamingAppData) {
            dirs.push((
                roaming.join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),
                false,
            ));
        }
        let mut links = Vec::new();
        for (dir, nested) in dirs {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    if nested {
                        if let Ok(inner) = std::fs::read_dir(&path) {
                            links.extend(inner.flatten().map(|e| e.path()).filter(|p| is_link(p)));
                        }
                    }
                } else if is_link(&path) {
                    links.push(path);
                }
            }
        }
        links
    }

    fn is_link(path: &Path) -> bool {
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
    }

    fn same_path(a: &Path, b: &Path) -> bool {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    }

    /// ショートカットが exe を指していて、アイコンが ico でなければ、ico に向け直す。向け直したら true
    unsafe fn retarget(
        link: &IShellLinkW,
        file: &IPersistFile,
        path: &Path,
        exe: &Path,
        ico: &Path,
    ) -> windows::core::Result<bool> {
        let wide_path = wide(path);
        file.Load(PCWSTR(wide_path.as_ptr()), STGM_READWRITE)?;
        let mut target = [0u16; 1024];
        link.GetPath(&mut target, std::ptr::null_mut(), 0)?;
        if !same_path(&from_wide(&target), exe) {
            return Ok(false);
        }
        let mut icon = [0u16; 1024];
        let mut index = 0;
        link.GetIconLocation(&mut icon, &mut index)?;
        if same_path(&from_wide(&icon), ico) && index == 0 {
            return Ok(false);
        }
        let wide_ico = wide(ico);
        link.SetIconLocation(PCWSTR(wide_ico.as_ptr()), 0)?;
        file.Save(PCWSTR(wide_path.as_ptr()), true)?;
        // このショートカットだけ「変わった」とエクスプローラーに知らせる（PC 全体のアイコンは読み直さない）
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW,
            Some(wide_path.as_ptr() as _),
            None,
        );
        Ok(true)
    }

    /// NEMU. を指すショートカットのアイコンを ico にそろえる。COM を使うので、専用のスレッドで呼ぶ
    pub fn sync_shortcuts(exe: &Path, ico: &Path) {
        unsafe {
            if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
                return;
            }
            match CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER) {
                Ok(link) => match link.cast::<IPersistFile>() {
                    Ok(file) => {
                        for path in candidate_links() {
                            match retarget(&link, &file, &path, exe, ico) {
                                Ok(true) => eprintln!(
                                    "ショートカットのアイコンを替えた: {}",
                                    path.display()
                                ),
                                Ok(false) => {}
                                Err(error) => eprintln!(
                                    "ショートカットのアイコンを替えられなかった（{}）: {error}",
                                    path.display()
                                ),
                            }
                        }
                    }
                    Err(error) => eprintln!("ショートカットを開けなかった: {error}"),
                },
                Err(error) => eprintln!("ショートカットを開けなかった: {error}"),
            }
            CoUninitialize();
        }
    }

    /// タスクバーのボタン（大きいアイコン）とタイトルバー（小さいアイコン）に ico を付ける。
    /// Tauri の set_icon は小さいほうしか替えないので、大きいほうは exe のアイコン（キャッシュ）のままになるため
    pub fn set_window_icons(hwnd: *mut core::ffi::c_void, ico: &Path) {
        let wide_ico = wide(ico);
        unsafe {
            for (kind, metric) in [(ICON_BIG, SM_CXICON), (ICON_SMALL, SM_CXSMICON)] {
                let size = GetSystemMetrics(metric);
                match LoadImageW(
                    None,
                    PCWSTR(wide_ico.as_ptr()),
                    IMAGE_ICON,
                    size,
                    size,
                    LR_LOADFROMFILE,
                ) {
                    Ok(handle) => {
                        SendMessageW(
                            HWND(hwnd),
                            WM_SETICON,
                            Some(WPARAM(kind as usize)),
                            Some(LPARAM(HICON(handle.0).0 as isize)),
                        );
                    }
                    Err(error) => eprintln!("ウィンドウのアイコンを読めなかった: {error}"),
                }
            }
        }
    }
}

/// ショートカットのアイコンをそろえる（裏のスレッドで。Windows 以外では何もしない）
pub fn sync_shortcuts(ico: &Path) {
    #[cfg(windows)]
    {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let ico = ico.to_path_buf();
        std::thread::spawn(move || platform::sync_shortcuts(&exe, &ico));
    }
    #[cfg(not(windows))]
    let _ = ico;
}

/// ウィンドウのタスクバーのボタンとタイトルバーのアイコンを ico にする（Windows 以外では何もしない）
pub fn set_window_icons(window: &WebviewWindow, ico: &Path) {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        platform::set_window_icons(hwnd.0 as _, ico);
    }
    #[cfg(not(windows))]
    let _ = (window, ico);
}
