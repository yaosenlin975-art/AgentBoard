//! 新建任务全局热键的持久化与改键命令；默认 alt+n，独立落 new-issue-shortcut.json。
use std::fs;
use std::path::PathBuf;

use tauri::AppHandle;

use crate::{diagnostics, server_process};

pub const DEFAULT_SHORTCUT: &str = "alt+n";
const FILE_NAME: &str = "new-issue-shortcut.json";
const MODIFIERS: [&str; 8] = ["ctrl", "control", "alt", "option", "shift", "meta", "cmd", "super"];

fn config_path() -> PathBuf {
    server_process::config_dir_for_logs().join(FILE_NAME)
}

fn normalize(shortcut: &str) -> String {
    shortcut.trim().to_lowercase().replace(' ', "")
}

fn valid(shortcut: &str) -> bool {
    let parts: Vec<&str> = shortcut.split('+').filter(|part| !part.is_empty()).collect();
    parts.len() >= 2
        && parts.iter().any(|part| MODIFIERS.contains(part))
        && parts.iter().all(|part| !part.is_empty())
}

pub fn load() -> String {
    let Ok(text) = fs::read_to_string(config_path()) else {
        return DEFAULT_SHORTCUT.to_string();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return DEFAULT_SHORTCUT.to_string();
    };
    match value.get("shortcut").and_then(|value| value.as_str()) {
        Some(saved) if valid(&normalize(saved)) => normalize(saved),
        _ => DEFAULT_SHORTCUT.to_string(),
    }
}

fn persist(shortcut: &str) -> Result<(), String> {
    let dir = server_process::config_dir_for_logs();
    fs::create_dir_all(&dir).map_err(|error| format!("创建配置目录失败：{error}"))?;
    let body = serde_json::json!({ "shortcut": shortcut }).to_string();
    fs::write(config_path(), body).map_err(|error| format!("写入快捷键失败：{error}"))
}

#[tauri::command]
pub fn new_issue_get_shortcut() -> String {
    load()
}

#[tauri::command]
pub fn new_issue_set_shortcut(app: AppHandle, shortcut: String) -> Result<String, String> {
    let normalized = normalize(&shortcut);
    if !valid(&normalized) {
        return Err("快捷键必须带 Ctrl / Alt / Cmd / Shift 修饰键".into());
    }
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let old = load();
    if normalized == old {
        return Ok(normalized);
    }
    // 卡 6338c169：先注册新键再注销旧键（与 capture_set_shortcut 同口径）——
    // 注册失败时旧键仍生效，配置不落盘。
    let shortcuts = app.global_shortcut();
    shortcuts
        .register(normalized.as_str())
        .map_err(|error| format!("注册快捷键失败（可能与其他程序冲突）：{error}"))?;
    if let Err(error) = persist(&normalized) {
        let _ = shortcuts.unregister(normalized.as_str());
        return Err(error);
    }
    let _ = shortcuts.unregister(old.as_str());
    diagnostics::info(format!("new-issue 全局热键已更新：{normalized}"));
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::{normalize, valid, DEFAULT_SHORTCUT};

    #[test]
    fn shortcut_default_and_validation() {
        assert_eq!(DEFAULT_SHORTCUT, "alt+n");
        assert_eq!(normalize(" Alt+N "), "alt+n");
        assert!(valid("alt+n"));
        assert!(valid("ctrl+shift+k"));
        assert!(!valid("n"));
        assert!(!valid("alt"));
        assert!(!valid("+n"));
    }
}
