fn main() {
    // 声で話しかける（#569）：sherpa-onnx の DLL を、インストーラーに入れる場所（tauri.conf.json の bundle.resources）に用意する
    sherpa_dlls();
    // sherpa-onnx の DLL は、起動時ではなく初めて使うときに読む（遅延読み込み）。
    // 起動時に読むと、exe の隣に DLL がないとき（cargo test など）に、依存の onnxruntime.dll が
    // System32 の古い版（Windows 付属の 1.17）で読まれ、文字起こしでアクセス違反になる。
    // 使う前に src/hear/runtime.rs が同梱の DLL をフルパスで読み込み、版を確かめる
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg=/DELAYLOAD:sherpa-onnx-c-api.dll");
        println!("cargo:rustc-link-arg=delayimp.lib");
    }
    // フロントエンドから呼べるコマンドを、ここに並べたものだけにする。
    // 並べたコマンドは、capabilities/default.json で allow-<コマンド名> として許可する
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "body_event",
            "stage_info",
            "stage_follow_cursor",
            "stage_neighbors",
            "stage_walk_over",
            "stage_go_home",
            "stage_may_go_home",
            "screen_mode",
            "set_screen_mode",
            "find_frames",
            "find_grounds",
            "window_ledges",
            "toggle_settings",
            "compact_chat",
            "chat_ime",
            "play_motion",
            "set_shadow",
            "configure_cue",
            "cue_status",
            "app_icon",
            "set_app_icon",
            "chat_brains",
            "chat_models",
            "chat_send",
            "chat_status",
            "chat_history_load",
            "chat_history_save",
            "chat_stop",
            "chat_forget",
            "memory_list",
            "memory_forget",
            "memory_dreaming",
            "set_memory_dreaming",
            "persona_view",
            "persona_intent",
            "persona_edit",
            "persona_forget",
            "persona_pin",
            "persona_backup",
            "persona_restore",
            "talk_debug",
            "life_now",
            "chat_photo",
            "chat_open_photo",
            "chat_attach",
            "chat_attach_file",
            "chat_open_file",
            "chat_open_link",
            "nemu_place",
            "set_nemu_place",
            "desktop_character",
            "show_effect",
            "routine_list",
            "routine_save",
            "routine_try",
            "ai_confirm_status",
            "ai_confirm",
            "ai_settings",
            "set_full_access",
            "set_blocked_apps",
            "set_background",
            "ai_takeover",
            "ai_manual_start",
            "ai_manual_stop",
            "open_nemu_folder",
            "tasks_list",
            "task_again",
            "task_mine",
            "task_close",
            "task_stop",
            "sync_status",
            "sync_connect",
            "sync_disconnect",
            "sync_now",
            "sync_pair",
            "sync_set_main",
            "voice_available",
            "voice_engines",
            "voice_setup_state",
            "voice_setup_start",
            "voice_setup_stop",
            "voice_pattern_state",
            "voice_request",
            "voice_cloud_get",
            "voice_cloud_set",
            "hear_settings",
            "hear_always_set",
            "hear_key_set",
            "hear_copilot_set",
            "hear_models",
            "hear_model_set",
            "hear_model_stop",
            "consent_get",
            "consent_set",
            "improvements_set",
            "notify_level",
            "set_notify_level",
            "dials_get",
            "dial_set",
            "dances_list",
            "dance_cloth",
            "dance_save",
            "dance_remove",
            "dance_songs",
            "dance_sound",
            "dance_try",
            "dance_find",
            "dance_find_name",
            "dance_find_open",
            "dance_learning",
            "dance_learning_set",
            "dance_practice_open",
            "dance_practice_read",
            "dance_practice_done",
            "dance_watching",
            "dance_watching_set",
            "dance_watch_start",
            "dance_watch_frame",
            "dance_watch_alive",
            "dance_watch_sound",
            "dance_watch_done",
            "song_feels",
            "song_look_up",
            "song_feel_add",
            "song_feel_clear",
            "notify_try",
            "care_settings",
            "care_switch",
            "care_keep_days",
            "care_processes",
            "care_close",
            "care_drives",
            "care_storage",
            "care_storage_progress",
            "care_storage_stop",
            "care_builds",
            "care_builds_remove",
        ]),
    ))
    .expect("tauri-build に失敗した");
}

/// sherpa-onnx（Cargo.toml と同じ版）の Windows 用の DLL を `sherpa-dlls/` に置く。もうあれば何もしない。
/// どの OS で check しても tauri.conf.json の resources が見つかるように、Windows 用のものを置く
fn sherpa_dlls() {
    use sha2::Digest;
    use std::io::Read;
    // 版・大きさ・SHA-256・DLL の名前は tools/dev/supply.json と同じ（tools/dev/tests/supply.test.mjs が比べる）。
    // 期待の値はリリースの digest と checksum.txt で確かめたもの。取ったその場のファイルから計算した値ではない（INF-006）
    const VERSION: &str = "2.0.4";
    const SIZE: usize = 8720908;
    const SHA256: &str = "895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050";
    const DLLS: [&str; 4] = ["onnxruntime.dll", "onnxruntime_providers_shared.dll", "sherpa-onnx-c-api.dll", "sherpa-onnx-cxx-api.dll"];
    let dir = std::path::Path::new("sherpa-dlls");
    println!("cargo:rerun-if-changed=sherpa-dlls");
    if DLLS.iter().all(|name| dir.join(name).is_file()) {
        return;
    }
    let stem = format!("sherpa-onnx-v{VERSION}-win-x64-shared-MT-Release-lib");
    let url = format!("https://github.com/k2-fsa/sherpa-onnx/releases/download/v{VERSION}/{stem}.tar.bz2");
    let response = ureq::get(&url).call().unwrap_or_else(|e| panic!("sherpa-onnx の DLL をダウンロードできなかった（{url}）: {e}"));
    // 全部を読んでから確かめ、合ったときだけ展開する
    let mut bytes = Vec::with_capacity(SIZE);
    response.into_reader().take(SIZE as u64 + 1).read_to_end(&mut bytes).unwrap_or_else(|e| panic!("sherpa-onnx の DLL を読めなかった（{url}）: {e}"));
    let got: String = sha2::Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != SIZE || got != SHA256 {
        panic!("sherpa-onnx の DLL のアーカイブが期待と違うので、展開しないで止めた（{url}。大きさ {} / 期待 {SIZE}、SHA-256 {got} / 期待 {SHA256}）", bytes.len());
    }
    let mut archive = tar::Archive::new(bzip2::read::BzDecoder::new(&bytes[..]));
    std::fs::create_dir_all(dir).expect("sherpa-dlls を作れなかった");
    for entry in archive.entries().expect("sherpa-onnx の DLL の tar を読めなかった") {
        let mut entry = entry.expect("sherpa-onnx の DLL の tar を読めなかった");
        let path = entry.path().expect("tar の名前を読めなかった").into_owned();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()).filter(|n| DLLS.contains(n)) {
            entry.unpack(dir.join(name)).expect("DLL を書けなかった");
        }
    }
}
