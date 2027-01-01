//! Copilot キーの Windows の設定（設定 → Bluetooth とデバイス → キーボード →「Copilot キーをカスタマイズする」と同じ場所）。
//! 置き換えをオンにしたら、変える前の値を `HKCU\Software\NEMU\CopilotKey` に残してから、Copilot キーで開くアプリを NEMU. にする。
//! オフにしたら残した値に戻す。アンインストールのときは、インストーラーの `windows/hooks.nsh` が同じ値から戻す。
//!
//! 値の場所は Microsoft のドキュメント（Copilot hardware key provider）にある
//! `HKCU\Software\Microsoft\Windows\Shell\BrandedKey` の `BrandedKeyChoiceType`（"Search"・"App" など）と `AppAumid`。
//! NEMU. はパッケージ（MSIX）のアプリではないので、Windows が Copilot キーで NEMU. を開くかは、実機で確かめていない。
//! 開かなくても、Copilot のアプリは開かなくなる。NEMU. が動いているあいだは、キーボードのフック（`hear.rs` の `copilot`）が先に受け取る

// Windows のほかでは、テストからだけ使う
#![cfg_attr(not(windows), allow(dead_code))]

/// Windows が Copilot キーの設定を読む場所
pub const SHELL_KEY: &str = r"Software\Microsoft\Windows\Shell\BrandedKey";
/// 変える前の値を残す場所（`windows/hooks.nsh` も読む）
pub const BACKUP_KEY: &str = r"Software\NEMU\CopilotKey";
/// 変える値
pub const VALUES: [&str; 2] = ["BrandedKeyChoiceType", "AppAumid"];

/// レジストリ（HKCU の文字列の値）の読み書き。テストではメモリの表を使う
pub trait Store {
    fn get(&self, key: &str, name: &str) -> Option<String>;
    fn set(&mut self, key: &str, name: &str, value: &str) -> Result<(), String>;
    fn delete(&mut self, key: &str, name: &str) -> Result<(), String>;
}

/// 置き換えているか（変える前の値を残してあるか）
pub fn active(store: &impl Store) -> bool {
    store.get(BACKUP_KEY, "Active").as_deref() == Some("1")
}

/// Copilot キーで NEMU.（`aumid`）を開くようにする。変える前の値は、まだ残していなければ残す（何回呼んでも同じ）
pub fn apply(store: &mut impl Store, aumid: &str) -> Result<(), String> {
    if !active(store) {
        for name in VALUES {
            match store.get(SHELL_KEY, name) {
                Some(value) => {
                    store.set(BACKUP_KEY, &format!("Had{name}"), "1")?;
                    store.set(BACKUP_KEY, name, &value)?;
                }
                None => store.set(BACKUP_KEY, &format!("Had{name}"), "0")?,
            }
        }
        store.set(BACKUP_KEY, "Active", "1")?;
    }
    let result = store.set(SHELL_KEY, "BrandedKeyChoiceType", "App").and_then(|()| store.set(SHELL_KEY, "AppAumid", aumid));
    if result.is_err() {
        // 途中で書けなくなったら、書いた分を戻して、残した値も消す（半分だけ変わった状態にしない）
        let _ = restore(store);
    }
    result
}

/// 残した値に戻す。置き換えていなければ何もしない
pub fn restore(store: &mut impl Store) -> Result<(), String> {
    if !active(store) {
        return Ok(());
    }
    for name in VALUES {
        if store.get(BACKUP_KEY, &format!("Had{name}")).as_deref() == Some("1") {
            let value = store.get(BACKUP_KEY, name).unwrap_or_default();
            store.set(SHELL_KEY, name, &value)?;
        } else {
            store.delete(SHELL_KEY, name)?;
        }
        store.delete(BACKUP_KEY, name)?;
        store.delete(BACKUP_KEY, &format!("Had{name}"))?;
    }
    store.delete(BACKUP_KEY, "Active")
}

/// Windows のレジストリ（reg.exe で読み書きする）
#[cfg(windows)]
pub struct Registry;

#[cfg(windows)]
impl Registry {
    fn reg(args: &[&str]) -> std::io::Result<std::process::Output> {
        crate::chrome::hidden(std::process::Command::new("reg.exe")).args(args).output()
    }

    fn path(key: &str) -> String {
        format!(r"HKCU\{key}")
    }
}

#[cfg(windows)]
impl Store for Registry {
    fn get(&self, key: &str, name: &str) -> Option<String> {
        let output = Self::reg(&["query", &Self::path(key), "/v", name]).ok()?;
        if !output.status.success() {
            return None;
        }
        parse_query(&String::from_utf8_lossy(&output.stdout), name)
    }

    fn set(&mut self, key: &str, name: &str, value: &str) -> Result<(), String> {
        let output = Self::reg(&["add", &Self::path(key), "/v", name, "/t", "REG_SZ", "/d", value, "/f"]).map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            // reg.exe の理由は OEM の文字コード（日本語の Windows では Shift_JIS）で来るので、UTF-8 で読めたときだけ添える
            let reason = std::str::from_utf8(&output.stderr).map(|text| text.trim().to_string()).unwrap_or_default();
            let code = output.status.code().unwrap_or(-1);
            Err(if reason.is_empty() {
                format!("Windows の設定（{name}）を変えられなかった（reg.exe の終了コード {code}。書きこみを Windows が止めている可能性があります）")
            } else {
                format!("Windows の設定（{name}）を変えられなかった：{reason}")
            })
        }
    }

    fn delete(&mut self, key: &str, name: &str) -> Result<(), String> {
        // ない値を消すのは失敗にしない
        let _ = Self::reg(&["delete", &Self::path(key), "/v", name, "/f"]);
        Ok(())
    }
}

/// `reg query` の出力から、値を読む（例：`    AppAumid    REG_SZ    Microsoft.Copilot_8wekyb3d8bbwe!App`）
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_query(text: &str, name: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let rest = line.trim_start().strip_prefix(name)?;
        let rest = rest.trim_start();
        let (kind, value) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
        kind.starts_with("REG_").then(|| value.trim().to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[derive(Default, Clone, PartialEq, Debug)]
    struct Memory(BTreeMap<(String, String), String>);

    impl Store for Memory {
        fn get(&self, key: &str, name: &str) -> Option<String> {
            self.0.get(&(key.into(), name.into())).cloned()
        }
        fn set(&mut self, key: &str, name: &str, value: &str) -> Result<(), String> {
            self.0.insert((key.into(), name.into()), value.into());
            Ok(())
        }
        fn delete(&mut self, key: &str, name: &str) -> Result<(), String> {
            self.0.remove(&(key.into(), name.into()));
            Ok(())
        }
    }

    const NEMU: &str = "dev.oyasumidopatec.nemu";

    #[test]
    fn turning_off_restores_the_previous_setting() {
        let mut store = Memory::default();
        store.set(SHELL_KEY, "BrandedKeyChoiceType", "App").unwrap();
        store.set(SHELL_KEY, "AppAumid", "Microsoft.Copilot_8wekyb3d8bbwe!App").unwrap();
        let before = store.clone();
        apply(&mut store, NEMU).unwrap();
        assert_eq!(store.get(SHELL_KEY, "AppAumid").as_deref(), Some(NEMU));
        // 起動のたびにもう一度呼んでも、残した値は NEMU. で上書きされない
        apply(&mut store, NEMU).unwrap();
        restore(&mut store).unwrap();
        assert_eq!(store, before);
    }

    #[test]
    fn values_that_did_not_exist_are_removed_again() {
        let mut store = Memory::default();
        apply(&mut store, NEMU).unwrap();
        assert_eq!(store.get(SHELL_KEY, "BrandedKeyChoiceType").as_deref(), Some("App"));
        restore(&mut store).unwrap();
        assert_eq!(store, Memory::default());
    }

    #[test]
    fn restoring_without_applying_changes_nothing() {
        let mut store = Memory::default();
        store.set(SHELL_KEY, "BrandedKeyChoiceType", "Search").unwrap();
        let before = store.clone();
        restore(&mut store).unwrap();
        assert_eq!(store, before);
    }

    /// 書きこめない値がある Windows（ほかの値は書ける）
    struct Locked(Memory);

    impl Store for Locked {
        fn get(&self, key: &str, name: &str) -> Option<String> {
            self.0.get(key, name)
        }
        fn set(&mut self, key: &str, name: &str, value: &str) -> Result<(), String> {
            if key == SHELL_KEY && name == "AppAumid" {
                return Err("アクセスが拒否されました".into());
            }
            self.0.set(key, name, value)
        }
        fn delete(&mut self, key: &str, name: &str) -> Result<(), String> {
            self.0.delete(key, name)
        }
    }

    #[test]
    fn a_failed_write_leaves_the_setting_as_it_was() {
        let mut memory = Memory::default();
        memory.set(SHELL_KEY, "BrandedKeyChoiceType", "Search").unwrap();
        let before = memory.clone();
        let mut store = Locked(memory);
        assert!(apply(&mut store, NEMU).is_err());
        assert_eq!(store.0, before);
    }

    #[test]
    fn reads_reg_query_output() {
        let text = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\BrandedKey\r\n    AppAumid    REG_SZ    Microsoft.Copilot_8wekyb3d8bbwe!App\r\n\r\n";
        assert_eq!(parse_query(text, "AppAumid").as_deref(), Some("Microsoft.Copilot_8wekyb3d8bbwe!App"));
        assert_eq!(parse_query(text, "BrandedKeyChoiceType"), None);
    }

    #[test]
    fn installer_restores_the_same_values() {
        // アンインストールで戻す処理（hooks.nsh）が、ここと同じ場所・名前を読んでいるか
        let hooks = include_str!("../../windows/hooks.nsh");
        assert!(hooks.contains(BACKUP_KEY));
        assert!(hooks.contains(SHELL_KEY));
        assert!(hooks.contains("\"Had${NAME}\""));
        for name in VALUES {
            assert!(hooks.contains(&format!("NEMU_RESTORE_COPILOT_VALUE \"{name}\"")), "hooks.nsh が {name} を戻していない");
        }
    }
}
