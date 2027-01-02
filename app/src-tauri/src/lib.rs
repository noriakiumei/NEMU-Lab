mod ai;
mod app_icon;
mod blocked;
mod brain;
mod care;
mod cdp;
mod chat;
mod chrome;
mod cli;
mod confirm;
mod consent;
mod cue;
mod cursor;
mod demo;
mod desk;
mod dances;
mod download;
mod dials;
#[cfg(test)]
mod eval;
mod extension;
mod files;
mod folder;
mod frames;
mod front;
mod hand;
mod hear;
mod ime;
mod home_window;
mod improvements;
mod ledges;
mod life;
mod links;
mod login;
mod mcp;
mod memory;
mod messages;
mod music;
mod notice;
mod notify;
mod outward;
mod perform;
#[cfg(windows)]
mod persona;
#[cfg(not(windows))]
#[path = "persona/off.rs"]
mod persona;
mod photo;
mod place;
mod pocket;
mod policy;
mod preview;
mod projects;
mod routine;
mod screen;
mod screens;
mod see;
mod settings;
mod shortcut;
mod shortcut_icon;
mod single;
mod smallbrain;
mod stage;
mod sync;
mod tab;
mod talk;
mod tasks;
mod topmost;
mod tray;
mod typing;
mod ui;
mod vdesk;
mod voice;
mod voice_quiet;
mod voice_setup;
mod will;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(cue::Cue::default())
        .manage(voice::Voice::default())
        // 2 つ目の起動は、ほかの準備を始める前にここで終わる
        .plugin(single::plugin())
        .plugin(shortcut::plugin())
        // フロントエンドから呼べるコマンド。足すときは build.rs と capabilities/default.json にも足す
        .invoke_handler(tauri::generate_handler![
            brain::body_event,
            stage::stage_info,
            stage::stage_follow_cursor,
            stage::stage_neighbors,
            stage::stage_walk_over,
            screens::stage_go_home,
            screens::stage_may_go_home,
            screens::screen_mode,
            screens::set_screen_mode,
            frames::find_frames,
            frames::find_grounds,
            ledges::window_ledges,
            settings::toggle_settings,
            settings::compact_chat,
            ime::chat_ime,
            settings::play_motion,
            settings::set_shadow,
            cue::configure_cue,
            cue::cue_status,
            app_icon::app_icon,
            app_icon::set_app_icon,
            chat::chat_brains,
            chat::chat_models,
            chat::chat_send,
            chat::chat_look,
            chat::chat_camera,
            chat::chat_brain,
            chat::chat_refuse,
            chat::chat_status,
            chat::history::chat_history_load,
            chat::history::chat_history_save,
            chat::chat_stop,
            chat::chat_forget,
            chat::memory_list,
            chat::memory_forget,
            memory::memory_dreaming,
            life::life_now,
            photo::chat_photo,
            photo::chat_open_photo,
            photo::chat_attach,
            files::chat_attach_file,
            files::chat_open_file,
            links::chat_open_link,
            place::nemu_place,
            place::set_nemu_place,
            place::desktop_character,
            settings::show_effect,
            memory::set_memory_dreaming,
            persona::persona_view,
            persona::persona_intent,
            persona::persona_edit,
            persona::persona_forget,
            persona::persona_pin,
            persona::persona_backup,
            persona::persona_restore,
            talk::talk_debug,
            talk::guess::guess_list,
            talk::guess::guess_right,
            talk::guess::guess_forget,
            routine::routine_list,
            routine::routine_save,
            routine::routine_try,
            routine::routine_said,
            confirm::ai_confirm_status,
            confirm::ai_confirm,
            confirm::ai_settings,
            confirm::set_full_access,
            confirm::set_quick_voice,
            confirm::set_talk_state,
            confirm::set_tell_cut,
            confirm::set_blocked_apps,
            confirm::set_background,
            preview::ai_takeover,
            ai::ai_manual_start,
            ai::ai_manual_stop,
            folder::open_nemu_folder,
            tasks::tasks_list,
            tasks::task_again,
            tasks::task_answer,
            tasks::task_mine,
            tasks::task_close,
            tasks::task_stop,
            sync::sync_status,
            sync::sync_connect,
            sync::sync_disconnect,
            sync::sync_now,
            sync::sync_pair,
            sync::sync_set_main,
            voice::voice_available,
            voice::voice_engines,
            voice_setup::voice_setup_state,
            voice_setup::voice_setup_start,
            voice_setup::voice_setup_stop,
            voice::voice_pattern_state,
            voice_quiet::voice_quiet,
            voice::voice_request,
            voice::voice_cloud_get,
            voice::voice_cloud_set,
            hear::hear_settings,
            hear::hear_always_set,
            hear::hear_key_set,
            hear::hear_copilot_set,
            hear::model::hear_models,
            hear::model::hear_model_set,
            hear::model::hear_model_stop,
            hear::who::hear_who,
            hear::who::hear_who_start,
            hear::who::hear_who_finish,
            hear::who::hear_who_forget,
            hear::who::hear_who_clear,
            hear::who::hear_who_label,
            hear::who::hear_who_relabel,
            hear::who::hear_who_limits,
            hear::who::hear_who_kinds,
            hear::hail::hear_hail_last,
            hear::hear_nods,
            notice::notices,
            hear::pace::hear_pace,
            hear::pace::hear_pace_mark,
            hear::pace::hear_pace_clear,
            consent::consent_get,
            consent::consent_set,
            login::login_status,
            login::login_start,
            login::login_open,
            login::login_code,
            login::login_cancel,
            improvements::improvements_set,
            smallbrain_trial,
            notify::notify_level,
            notify::set_notify_level,
            dials::dials_get,
            dials::dial_set,
            will::will_think,
            will::will_finished,
            will::will_cared,
            will::body::body_now,
            will::body::body_chose,
            will::heed_choose,
            music::song_uncared,
            will::heed_call,
            will::heed_missed,
            will::heed_lessons,
            will::heed_forget,
            will::heed_back,
            will::will_view,
            will::will_log_open,
            dances::dances_list,
            dances::dance_cloth,
            dances::dance_save,
            dances::dance_remove,
            dances::dance_songs,
            dances::dance_sound,
            dances::dance_try,
            dances::find::dance_find,
            dances::find::dance_find_name,
            dances::find::dance_find_open,
            dances::practice::dance_learning,
            dances::practice::dance_learning_set,
            dances::practice::dance_practice_open,
            dances::practice::dance_practice_read,
            dances::practice::dance_practice_done,
            dances::dance_hearing,
            dances::dance_hearing_set,
            dances::notes::dance_notes_next,
            dances::notes::dance_notes_done,
            dances::watch::dance_watching,
            dances::watch::dance_watching_set,
            dances::watch::dance_watch_start,
            dances::watch::dance_watch_frame,
            dances::watch::dance_watch_alive,
            dances::watch::dance_watch_sound,
            dances::watch::dance_watch_like,
            dances::watch::dance_watch_done,
            music::song_feels,
            music::song_look_up,
            music::song_feel_add,
            music::song_feel_clear,
            music::song_plan_clear,
            notify::notify_try,
            care::care_settings,
            care::care_switch,
            care::care_keep_days,
            care::care_processes,
            care::care_close,
            care::care_drives,
            care::care_storage,
            care::care_storage_progress,
            care::care_storage_stop,
            care::care_builds,
            care::care_builds_remove,
            see::see_view,
            see::see_camera,
            see::face::see_face,
            see::face::see_face_model,
            see::face::see_faces,
            hear::facing::see_facing,
            hear::facing::face_address_answer,
            hear::facing::face_address_summary,
            see::see_camera_wanted,
            see::see_switch,
            see::see_pause,
            see::see_app,
            see::see_clear,
            see::see_others,
            see::see_callers,
            see::see_look,
            see::told::see_told
        ])
        .setup(|app| {
            let window = app
                .get_webview_window("main")
                .expect("tauri.conf.json に main のウィンドウがない");
            // 画面全体を覆うので、まずクリックを下に通す。
            // フロントエンドが読み込めなかったときも、下のアプリを操作できるようにするため
            window.set_ignore_cursor_events(true)?;
            stage::place(&window)?;
            // 体は隠したまま読み込んでおき、準備ができたらネムがデスクトップに出てくる（`place::body_ready`、#658）
            if place::current() == place::Place::Desktop {
                window.show()?;
            }
            // ほかのアプリの最前面ウィンドウが体の上へ回ってきたら、体を前に戻す
            topmost::keep(&window);
            // 使う人が曲を聞いていたら、テンポと拍を送る（#204）
            music::watch(window.clone());
            // ウィンドウが動いた・前に出たなどを、画面の地図にしてすぐ送る（腰かけるふち・後ろに隠れる）
            desk::watch(window.clone());
            // モニターを外したら、残った画面へ戻す（#33）
            stage::watch_monitors(window.clone());
            cursor::watch(window);
            // AI との接続の同意を読む。同意するまで、頭脳（AI の CLI）も ElevenLabs も使わない（`consent.rs`）
            improvements::init(app.handle());
            consent::init(app.handle());
            // Claude Code のログインが切れたら知らせて、ログインし直せるようにする
            login::init(app.handle());
            folder::init(app.handle());
            // 前の形の記憶を引っ越して、Dreaming（毎日 3 時に日記から長期記憶へ）の時計を立てる
            memory::init(app.handle());
            // 記憶・人格（V2）を別のスレッドで開く。開けなくても、ほかは前と同じに動く
            persona::init(app.handle());
            // 会話の短期記憶（いまの話題・聞いたこと・言ったこと）を読む。ルーティンとチャットより前
            talk::init(app.handle());
            talk::guess::init(app.handle());
            // ふだんの Chrome に入れた NEMU. の拡張を待つ（`extension.rs`）
            extension::start(app.handle().clone());
            tray::setup(app)?;
            // どのアプリからでも Ctrl+Alt+N でチャットを開く（#430）。Copilot キー（設定で替えられる）を押しているあいだは声で話しかけられる（#569、#624）
            shortcut::register(app.handle());
            // 待ち受け（#624）をオンにしていれば始める
            hear::setup(app.handle());
            app_icon::setup(app.handle());
            tasks::start(app.handle());
            routine::start(app.handle().clone());
            // ビルドの片づけをオンにしていれば、古いビルドを消す
            care::start(app.handle().clone());
            see::init(app.handle());
            // 使っていないあいだに、自分から踊りを覚える（はじめは「しない」）
            dances::practice::start(app.handle().clone());
            // クラウドにつないでいれば同期を始める。箱庭を進める PC かどうかを、箱庭より前に決める
            sync::init(app.handle());
            life::start(app.handle().clone());
            // ネムの意思（決定 073）。箱庭の欲求を使うので、箱庭のあと
            will::init(app.handle());
            // アプリの本体：家とチャットのウィンドウを開く
            if place::current() == place::Place::Room {
                place::to_room(app.handle());
            }
            single::ready();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Tauri の起動に失敗した")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                login::stop();
                single::exited(app);
            }
        });
}

/// 設定の「デバッグ」の「小さな脳を試す」：仮の場所に作り話の脳を作って確かめ、終わったら消す（決定 113）
#[tauri::command]
async fn smallbrain_trial() -> Result<Vec<smallbrain::trial::Check>, String> {
    tauri::async_runtime::spawn_blocking(smallbrain::trial::run).await.map_err(|e| format!("小さな脳を試せなかった: {e}"))
}

#[cfg(test)]
mod command_permission_tests {
    /// `generate_handler!` に足したコマンドを、build.rs の一覧と capabilities にも足し忘れていないか。
    /// 足し忘れると、フロントエンドから呼んでも断られる（モデルの一覧がずっと「読み込み中…」になった）
    #[test]
    fn every_command_is_listed_and_allowed() {
        let lib = include_str!("lib.rs");
        let handler = lib.split("generate_handler![").nth(1).expect("generate_handler がない");
        let handler = handler.split(']').next().unwrap();
        let build = include_str!("../build.rs");
        let capabilities = [
            include_str!("../capabilities/default.json"),
            include_str!("../capabilities/settings.json"),
            include_str!("../capabilities/preview.json"),
        ];
        for path in handler.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let name = path.rsplit("::").next().unwrap();
            assert!(build.contains(&format!("\"{name}\"")), "build.rs の commands に {name} がない");
            let allow = format!("\"allow-{}\"", name.replace('_', "-"));
            assert!(capabilities.iter().any(|c| c.contains(&allow)), "capabilities に {allow} がない");
        }
    }
}
