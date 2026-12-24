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
//!
//! ショートカットのアプリ ID（AppUserModelID）も、NEMU. のもの（tauri.conf.json の identifier）にそろえる。
//! 前の版は 1 つの ShellLink を使い回して全部のショートカットを読んでいたので、直前に読んだほかのアプリの ID が
//! NEMU. のショートカットに保存され、Windows が NEMU. をそのアプリ（Arduino IDE など）として扱っていた。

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

    use std::mem::ManuallyDrop;

    use windows::core::{Interface, GUID, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
    use windows::Win32::System::Com::StructuredStorage::{
        PropVariantToStringAlloc, PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE,
    };
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_RoamingAppData, IShellLinkW, SHChangeNotify,
        SHGetKnownFolderPath, SHStrDupW, ShellLink, KF_FLAG_DEFAULT, SHCNE_UPDATEITEM, SHCNF_PATHW,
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

    /// ショートカットに付いているアプリ ID。付いていなければ空
    unsafe fn app_id_of(link: &IShellLinkW) -> windows::core::Result<String> {
        let store: IPropertyStore = link.cast()?;
        let value = store.GetValue(&PKEY_AppUserModel_ID)?;
        let raw = PropVariantToStringAlloc(&value)?;
        let id = raw.to_string().unwrap_or_default();
        CoTaskMemFree(Some(raw.0 as _));
        Ok(id)
    }

    /// ショートカットにアプリ ID を付ける（保存は呼ぶ側）
    unsafe fn set_app_id(link: &IShellLinkW, app_id: &str) -> windows::core::Result<()> {
        // 文字列は PROPVARIANT が消えるときに PropVariantClear が解放する
        let value = PROPVARIANT {
            Anonymous: PROPVARIANT_0 {
                Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                    vt: VT_LPWSTR,
                    wReserved1: 0,
                    wReserved2: 0,
                    wReserved3: 0,
                    Anonymous: PROPVARIANT_0_0_0 {
                        pwszVal: SHStrDupW(&HSTRING::from(app_id))?,
                    },
                }),
            },
        };
        let store: IPropertyStore = link.cast()?;
        store.SetValue(&PKEY_AppUserModel_ID, &value)?;
        store.Commit()
    }

    /// ショートカットが exe を指していて、アイコンが ico でないか、アプリ ID が app_id でなければ、直す。直したら true。
    /// ShellLink はショートカットごとに新しく作る。使い回すと、前に読んだショートカットのアプリ ID が残り、
    /// 次のショートカットに保存されてしまう
    unsafe fn retarget(
        path: &Path,
        exe: &Path,
        ico: &Path,
        app_id: &str,
    ) -> windows::core::Result<bool> {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = link.cast()?;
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
        let icon_ok = same_path(&from_wide(&icon), ico) && index == 0;
        let id_ok = app_id_of(&link).is_ok_and(|id| id == app_id);
        if icon_ok && id_ok {
            return Ok(false);
        }
        if !icon_ok {
            let wide_ico = wide(ico);
            link.SetIconLocation(PCWSTR(wide_ico.as_ptr()), 0)?;
        }
        if !id_ok {
            set_app_id(&link, app_id)?;
        }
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

    /// NEMU. を指すショートカットのアイコンとアプリ ID をそろえる。COM を使うので、専用のスレッドで呼ぶ
    pub fn sync_shortcuts(exe: &Path, ico: &Path, app_id: &str) {
        sync_links(&candidate_links(), exe, ico, app_id);
    }

    fn sync_links(links: &[PathBuf], exe: &Path, ico: &Path, app_id: &str) {
        unsafe {
            if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
                return;
            }
            for path in links {
                match retarget(path, exe, ico, app_id) {
                    Ok(true) => eprintln!("ショートカットを直した: {}", path.display()),
                    Ok(false) => {}
                    Err(error) => eprintln!(
                        "ショートカットを直せなかった（{}）: {error}",
                        path.display()
                    ),
                }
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

    #[cfg(test)]
    mod tests {
        use super::*;

        const OURS: &str = "dev.example.nemu-test";
        const OTHER: &str = "cc.example.other-app";

        unsafe fn make(path: &Path, target: &Path, id: Option<&str>) {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            link.SetPath(PCWSTR(wide(target).as_ptr())).unwrap();
            if let Some(id) = id {
                set_app_id(&link, id).unwrap();
            }
            let file: IPersistFile = link.cast().unwrap();
            file.Save(PCWSTR(wide(path).as_ptr()), true).unwrap();
        }

        unsafe fn read(path: &Path) -> (String, PathBuf) {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let file: IPersistFile = link.cast().unwrap();
            file.Load(PCWSTR(wide(path).as_ptr()), STGM_READWRITE)
                .unwrap();
            let mut icon = [0u16; 1024];
            let mut index = 0;
            link.GetIconLocation(&mut icon, &mut index).unwrap();
            (app_id_of(&link).unwrap(), from_wide(&icon))
        }

        /// 先に読んだほかのアプリの ID が混ざらず、前の版で混ざった ID も直る。ほかのアプリのものは変えない
        #[test]
        fn shortcuts_keep_their_own_app_id() {
            let dir =
                std::env::temp_dir().join(format!("nemu-shortcut-test-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            // CI の一時フォルダは短い名前（RUNNER~1）で渡される。ショートカットは長い名前を返すので、長い名前にそろえる
            let dir = std::fs::canonicalize(&dir).unwrap();
            let dir = PathBuf::from(dir.to_string_lossy().trim_start_matches(r"\\?\"));
            let exe = dir.join("nemu.exe");
            let other_exe = dir.join("other.exe");
            let ico = dir.join("nemu-a.ico");
            for file in [&exe, &other_exe, &ico] {
                std::fs::write(file, b"x").unwrap();
            }
            let other = dir.join("a-other.lnk");
            let ours = [
                (dir.join("b-correct.lnk"), Some(OURS)),
                (dir.join("c-none.lnk"), None),
                (dir.join("d-broken.lnk"), Some(OTHER)),
            ];
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
                make(&other, &other_exe, Some(OTHER));
                for (path, id) in &ours {
                    make(path, &exe, *id);
                }
                let before = std::fs::read(&other).unwrap();
                let mut links = vec![other.clone()];
                links.extend(ours.iter().map(|(path, _)| path.clone()));
                sync_links(&links, &exe, &ico, OURS);
                assert_eq!(std::fs::read(&other).unwrap(), before);
                for (path, _) in &ours {
                    let (id, icon) = read(path);
                    assert_eq!(id, OURS, "{}", path.display());
                    assert!(same_path(&icon, &ico), "{}", path.display());
                    // 2 回目は、もうそろっているので書き直さない
                    assert!(!retarget(path, &exe, &ico, OURS).unwrap());
                }
                CoUninitialize();
            }
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

/// ショートカットのアイコンとアプリ ID をそろえる（裏のスレッドで。Windows 以外では何もしない）
pub fn sync_shortcuts(app: &AppHandle, ico: &Path) {
    #[cfg(windows)]
    {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let ico = ico.to_path_buf();
        let app_id = app.config().identifier.clone();
        std::thread::spawn(move || platform::sync_shortcuts(&exe, &ico, &app_id));
    }
    #[cfg(not(windows))]
    let _ = (app, ico);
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
