//! 同じ CLI・道具・課題で、NEMU. の頼み方と CLI への直接の依頼を比べる。
//! ログイン済みの CLI を使うので明示して実行する。画面はテストデータだけを返す。

use super::{kill_tree, launch};
use crate::cli::Brain;
use crate::hand::{self, Job, Request};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

const TASK: &str = "テスト用の『予約一覧』を nemu の道具で開き、会議室 B の予約詳細にある受付番号を教えて。実際のアプリ、ファイルや Web は使わないで。";

fn compare(brain: Brain) {
    static MOCK_SCREEN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _screen = MOCK_SCREEN.lock().unwrap_or_else(|e| e.into_inner());
    let mut failed = Vec::new();
    let url = hand::serve().unwrap();
    for refresh in [false, true] {
        for (mode, input) in [("CLI", TASK.to_string()), ("NEMU.", launch::prompt(TASK, None))] {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap();
            let work = std::env::temp_dir().join(format!(
                "nemu-eval-{}-{}",
                std::process::id(),
                stamp.as_nanos()
            ));
            std::fs::create_dir(&work).unwrap();
            let (sender, inbox) = channel::<Request>();
            hand::connect(sender);
            let code = format!(
                "B-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .subsec_nanos()
            );
            let mut child =
                launch::launch(brain, &brain.default_setup(), &url, &input, &work, None, false).unwrap();
            let start = Instant::now();
            let mut selected = false;
            let mut opened = false;
            let mut refreshed = false;
            let mut calls = 0;
            let status = loop {
                if let Some(status) = child.try_wait().unwrap() {
                    break status;
                }
                if start.elapsed() > Duration::from_secs(180) {
                    kill_tree(&mut child);
                    panic!("{mode} timed out");
                }
                if let Ok((job, _, reply)) = inbox.recv_timeout(Duration::from_millis(100)) {
                    calls += 1;
                    let answer = match job {
                        Job::Windows => Ok("1 予約一覧".to_string()),
                        Job::Read { window }
                            if window == Some(1) || (window.is_none() && selected) =>
                        {
                            selected = true;
                            if opened {
                                Ok(format!("予約詳細：会議室 B、受付番号 {code}"))
                            } else {
                                let id = if refreshed { 4 } else { 3 };
                                Ok(format!("予約一覧\n2 button 会議室 A の詳細\n{id} button 会議室 B の詳細"))
                            }
                        }
                        Job::Click { id: 3, .. } if selected && refresh && !refreshed => {
                            refreshed = true;
                            Err(
                                "予約一覧が更新されて項目が移動しました。一覧を読み直してください"
                                    .into(),
                            )
                        }
                        Job::Click { id, .. }
                            if selected && id == (if refreshed { 4 } else { 3 }) =>
                        {
                            opened = true;
                            Ok(format!("予約詳細：会議室 B、受付番号 {code}"))
                        }
                        _ => Err("このテストでは予約一覧を読んで該当の詳細を開けます".into()),
                    };
                    let _ = reply.send(answer);
                }
            };
            hand::disconnect();
            let answer = launch::answer(brain, TASK, None, &work, status.success());
            let passed = opened && answer.as_ref().is_ok_and(|s| s.contains(&code));
            println!(
                "{mode} {} refresh={refresh}: passed={passed}, calls={calls}, {:.1}s",
                brain.label(),
                start.elapsed().as_secs_f64()
            );
            if passed {
                std::fs::remove_dir_all(work).unwrap();
            } else {
                failed.push(format!(
                    "{mode} refresh={refresh}: status={status}, logs: {}",
                    work.display()
                ));
            }
        }
    }
    assert!(failed.is_empty(), "{}", failed.join("\n"));
}

#[test]
#[ignore = "ログイン済みの Codex を実際に 4 回使う"]
fn codex_task() {
    compare(Brain::Codex);
}

#[test]
#[ignore = "ログイン済みの Claude Code を実際に 4 回使う"]
fn claude_task() {
    compare(Brain::Claude);
}
