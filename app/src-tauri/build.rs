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
            "chat_look",
            "chat_camera",
            "chat_brain",
            "chat_refuse",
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
            "guess_list",
            "guess_right",
            "guess_forget",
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
            "routine_said",
            "ai_confirm_status",
            "ai_confirm",
            "ai_settings",
            "set_full_access",
            "set_quick_voice",
            "set_talk_state",
            "set_tell_cut",
            "set_blocked_apps",
            "set_background",
            "ai_takeover",
            "ai_manual_start",
            "ai_manual_stop",
            "open_nemu_folder",
            "tasks_list",
            "task_again",
            "task_answer",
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
            "voice_quiet",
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
            "hear_who",
            "hear_who_start",
            "hear_who_finish",
            "hear_who_forget",
            "hear_who_clear",
            "hear_who_label",
            "hear_who_relabel",
            "hear_who_limits",
            "hear_who_kinds",
            "hear_hail_last",
            "hear_nods",
            "notices",
            "hear_pace",
            "hear_pace_mark",
            "hear_pace_clear",
            "consent_get",
            "consent_set",
            "login_status",
            "login_start",
            "login_open",
            "login_code",
            "login_cancel",
            "improvements_set",
            "smallbrain_trial",
            "notify_level",
            "set_notify_level",
            "dials_get",
            "dial_set",
            "will_think",
            "will_finished",
            "will_cared",
            "body_now",
            "body_chose",
            "heed_choose",
            "heed_call",
            "heed_missed",
            "song_uncared",
            "heed_lessons",
            "heed_forget",
            "heed_back",
            "will_view",
            "will_log_open",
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
            "dance_hearing",
            "dance_hearing_set",
            "dance_notes_next",
            "dance_notes_done",
            "dance_watching",
            "dance_watching_set",
            "dance_watch_start",
            "dance_watch_frame",
            "dance_watch_alive",
            "dance_watch_sound",
            "dance_watch_like",
            "dance_watch_done",
            "song_feels",
            "song_look_up",
            "song_feel_add",
            "song_feel_clear",
            "song_plan_clear",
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
            "see_view",
            "see_camera",
            "see_face",
            "see_face_model",
            "see_faces",
            "see_facing",
            "face_address_answer",
            "face_address_summary",
            "see_camera_wanted",
            "see_switch",
            "see_pause",
            "see_app",
            "see_clear",
            "see_others",
            "see_callers",
            "see_look",
            "see_told",
        ]),
    ))
    .expect("tauri-build に失敗した");
}

/// sherpa-onnx（Cargo.toml と同じ版）の Windows 用の DLL を `sherpa-dlls/` に置く。
/// もうあるものは中身を確かめ、期待と違えば（版を上げた・壊れた）取り直す。
/// どの OS で check しても tauri.conf.json の resources が見つかるように、Windows 用のものを置く
fn sherpa_dlls() {
    use std::io::Read;
    // 期待の値は supply.json の 1 か所だけに書く（ここには書き写さない。tools/dev/tests/supply.test.mjs が見る）
    const SUPPLY: &str = "../../tools/dev/supply.json";
    println!("cargo:rerun-if-changed=sherpa-dlls");
    println!("cargo:rerun-if-changed={SUPPLY}");
    let text = std::fs::read_to_string(SUPPLY).unwrap_or_else(|e| panic!("{SUPPLY} を読めなかった: {e}"));
    let supply: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{SUPPLY} の形がおかしい: {e}"));
    let spec = &supply["archives"]["sherpa-onnx"];
    let need = |key: &str| spec[key].as_str().unwrap_or_else(|| panic!("{SUPPLY} の sherpa-onnx に {key} がない"));
    let (url, want) = (need("url"), need("sha256"));
    let size = spec["size"].as_u64().unwrap_or_else(|| panic!("{SUPPLY} の sherpa-onnx に size がない"));
    let dlls = spec["dlls"].as_object().filter(|d| !d.is_empty()).unwrap_or_else(|| panic!("{SUPPLY} の sherpa-onnx に dlls がない"));
    let dir = std::path::Path::new("sherpa-dlls");
    // 期待と違う DLL の名前と理由
    let problems = || -> Vec<String> {
        dlls.iter()
            .filter_map(|(name, hash)| match std::fs::read(dir.join(name)) {
                Ok(bytes) if Some(sha256(&bytes).as_str()) == hash.as_str() => None,
                Ok(_) => Some(format!("{name}（中身が期待と違う）")),
                Err(e) => Some(format!("{name}（{e}）")),
            })
            .collect()
    };
    if problems().is_empty() {
        return;
    }
    let response = ureq::get(url).call().unwrap_or_else(|e| panic!("sherpa-onnx の DLL をダウンロードできなかった（{url}）: {e}"));
    // 全部を読んでから確かめ、合ったときだけ展開する
    let mut bytes = Vec::with_capacity(size as usize);
    response.into_reader().take(size + 1).read_to_end(&mut bytes).unwrap_or_else(|e| panic!("sherpa-onnx の DLL を読めなかった（{url}）: {e}"));
    let got = sha256(&bytes);
    if bytes.len() as u64 != size || got != want {
        panic!("sherpa-onnx の DLL のアーカイブが期待と違うので、展開しないで止めた（{url}。大きさ {} / 期待 {size}、SHA-256 {got} / 期待 {want}）", bytes.len());
    }
    let mut archive = tar::Archive::new(bzip2::read::BzDecoder::new(&bytes[..]));
    std::fs::create_dir_all(dir).expect("sherpa-dlls を作れなかった");
    for entry in archive.entries().expect("sherpa-onnx の DLL の tar を読めなかった") {
        let mut entry = entry.expect("sherpa-onnx の DLL の tar を読めなかった");
        let path = entry.path().expect("tar の名前を読めなかった").into_owned();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()).filter(|n| dlls.contains_key(*n)) {
            entry.unpack(dir.join(name)).expect("DLL を書けなかった");
        }
    }
    let left = problems();
    if !left.is_empty() {
        panic!("取り直した sherpa-onnx の DLL が期待と違うので、ビルドを止めた：{}", left.join("、"));
    }
}

fn sha256(bytes: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}
