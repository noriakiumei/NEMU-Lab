use std::ffi::{c_char, c_void, CStr, OsString};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use windows::core::{s, w, PCWSTR};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::System::LibraryLoader::{
    GetModuleFileNameW, GetModuleHandleExW, GetProcAddress, LoadLibraryExW,
    GET_MODULE_HANDLE_EX_FLAG_PIN, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
};

// sherpa-onnx 2.0.4 が使う ONNX Runtime API。同梱の ONNX Runtime 1.28.2 が提供する。
const REQUIRED_ORT_API: u32 = 28;
const ORT_DLL: &str = "onnxruntime.dll";
const SHERPA_DLL: &str = "sherpa-onnx-c-api.dll";

// onnxruntime_c_api.h の OrtApiBase。古い DLL も同じ ABI でこの 2 関数を公開する。
#[repr(C)]
struct OrtApiBase {
    get_api: unsafe extern "system" fn(u32) -> *const c_void,
    get_version_string: unsafe extern "system" fn() -> *const c_char,
}

/// sherpa-onnx を呼ぶ前に DLL を読み込む。待ち受けとキー入力で結果を共有する。
pub(super) fn prepare(resource_dir: Option<&Path>) -> Result<&'static str, String> {
    static RUNTIME: OnceLock<Result<String, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| initialize(resource_dir))
        .as_deref()
        .map_err(String::clone)
}

fn initialize(resource_dir: Option<&Path>) -> Result<String, String> {
    // sherpa-onnx の依存はファイル名で解決されるので、既にある同名モジュールを先に確かめる。
    let loaded = loaded_ort().map(check_api).transpose()?;
    let dir = bundled_dir(resource_dir)?;
    let ort = match loaded {
        Some(ort) => ort,
        None => {
            let path = dir.join(ORT_DLL);
            load_dll(&path)?;
            let module = loaded_ort()
                .ok_or_else(|| format!("読み込んだ {} を確認できなかった", path.display()))?;
            check_api(module)?
        }
    };
    load_dll(&dir.join(SHERPA_DLL))?;
    Ok(ort)
}

fn bundled_dir(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().ok();
    let debug_dir = cfg!(any(debug_assertions, test))
        .then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("sherpa-dlls"));
    let found = [
        exe.as_deref().and_then(Path::parent),
        resource_dir,
        debug_dir.as_deref(),
    ]
    .into_iter()
    .flatten()
    .find(|dir| dir.is_absolute() && dir.join(ORT_DLL).is_file() && dir.join(SHERPA_DLL).is_file())
    .map(Path::to_path_buf)
    .ok_or_else(|| format!("同梱の {ORT_DLL} と {SHERPA_DLL} が見つからない"));
    found
}

fn load_dll(path: &Path) -> Result<(), String> {
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // 絶対パスから読み込み、その依存は DLL のフォルダと System32 から探す。
    // sherpa-onnx の遅延読み込みからも使うため、プロセスが終わるまで参照を保持する。
    unsafe {
        LoadLibraryExW(
            PCWSTR(wide.as_ptr()),
            None,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    }
    .map(|_| ())
    .map_err(|e| format!("{} を読み込めなかった（{e}）", path.display()))
}

fn loaded_ort() -> Option<HMODULE> {
    let mut module = HMODULE::default();
    // 取得したハンドルと API テーブルを、プロセスが終わるまで有効にする。
    unsafe {
        GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_PIN,
            w!("onnxruntime.dll"),
            &mut module,
        )
    }
    .ok()
    .map(|()| module)
}

fn check_api(module: HMODULE) -> Result<String, String> {
    let mut path = vec![0; 32_768];
    // module は loaded_ort で固定済み。Windows のパスをそのまま取り出す。
    let len = unsafe { GetModuleFileNameW(Some(module), &mut path) } as usize;
    if len == 0 || len == path.len() {
        return Err(format!("読み込まれた {ORT_DLL} のパスが分からない"));
    }
    let path = PathBuf::from(OsString::from_wide(&path[..len]));
    let no_api_base = || format!("{} の OrtGetApiBase を取得できなかった", path.display());
    // OrtGetApiBase のエクスポートを、ONNX Runtime が公開するシグネチャで呼ぶ。
    let symbol = unsafe { GetProcAddress(module, s!("OrtGetApiBase")) }.ok_or_else(no_api_base)?;
    let get_api_base: unsafe extern "system" fn() -> *const OrtApiBase =
        unsafe { std::mem::transmute(symbol) };
    let api_base = unsafe { get_api_base().as_ref() }.ok_or_else(no_api_base)?;
    let version = unsafe { (api_base.get_version_string)() };
    let version = if version.is_null() {
        "不明".into()
    } else {
        // ONNX Runtime が返す NUL 終端の文字列。DLL が読み込まれているあいだ有効。
        unsafe { CStr::from_ptr(version) }.to_string_lossy()
    };
    let supported = !unsafe { (api_base.get_api)(REQUIRED_ORT_API) }.is_null();
    require_api(&path, &version, supported)
}

fn require_api(path: &Path, version: &str, supported: bool) -> Result<String, String> {
    let description = format!("ONNX Runtime {version} ({})", path.display());
    if supported {
        Ok(description)
    } else {
        Err(format!(
            "{description} は API {REQUIRED_ORT_API} に対応していない"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_runtime_with_required_api() {
        let path = Path::new(r"C:\NEMU\onnxruntime.dll");
        assert_eq!(
            require_api(path, "1.28.2", true).unwrap(),
            r"ONNX Runtime 1.28.2 (C:\NEMU\onnxruntime.dll)"
        );
    }

    #[test]
    fn reports_path_and_version_for_an_incompatible_runtime() {
        let path = Path::new(r"C:\Windows\System32\onnxruntime.dll");
        let error = require_api(path, "1.17.1", false).unwrap_err();
        assert!(error.contains(r"C:\Windows\System32\onnxruntime.dll"));
        assert!(error.contains("1.17.1"));
        assert!(error.contains(&format!("API {REQUIRED_ORT_API}")));
    }
}
