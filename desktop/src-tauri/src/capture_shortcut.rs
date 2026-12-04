//! 截图全局热键的持久化与改键命令（卡 57b5f320）。
//! 默认 alt+t；独立落 %APPDATA%\AgentBoard\capture-shortcut.json：
//! config.json 由 server 的 mergeValidFields 白名单写回，放进去的未知字段会被抹掉。
use std::fs;
use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::server_process;

pub const DEFAULT_SHORTCUT: &str = "alt+t";
const FILE_NAME: &str = "capture-shortcut.json";
const MODIFIERS: [&str; 8] = [
    "ctrl", "control", "alt", "option", "shift", "meta", "cmd", "super",
];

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

/// 读取已保存的截图热键；文件缺失 / 损坏 / 值非法一律回落默认值。
pub fn load() -> String {
    let Ok(text) = fs::read_to_string(config_path()) else {
        return DEFAULT_SHORTCUT.to_string();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return DEFAULT_SHORTCUT.to_string();
    };
    match value.get("shortcut").and_then(|v| v.as_str()) {
        Some(saved) if valid(&normalize(saved)) => normalize(saved),
        _ => DEFAULT_SHORTCUT.to_string(),
    }
}

fn persist(shortcut: &str) -> Result<(), String> {
    let dir = server_process::config_dir_for_logs();
    fs::create_dir_all(&dir).map_err(|error| format!("创建配置目录失败：{error}"))?;
    let body = serde_json::json!({ "shortcut": shortcut }).to_string();
    fs::write(config_path(), body).map_err(|error| format!("写入截图快捷键配置失败：{error}"))
}

#[tauri::command]
pub fn capture_get_shortcut() -> String {
    load()
}

/// 先注册新键再注销旧键：注册失败时旧键仍生效，配置也不落盘。
#[tauri::command]
pub fn capture_set_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    let next = normalize(&shortcut);
    if !valid(&next) {
        return Err("快捷键必须带 Ctrl / Alt / Shift / Cmd 修饰键，并包含一个按键".to_string());
    }
    let old = load();
    if next == old {
        return Ok(());
    }

    let shortcuts = app.global_shortcut();
    shortcuts
        .register(next.as_str())
        .map_err(|error| format!("快捷键注册失败（可能与其他程序冲突）：{error}"))?;
    if let Err(error) = persist(&next) {
        let _ = shortcuts.unregister(next.as_str());
        return Err(error);
    }
    let _ = shortcuts.unregister(old.as_str());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{normalize, valid, DEFAULT_SHORTCUT};

    #[test]
    fn shortcut_default_and_validation() {
        assert_eq!(DEFAULT_SHORTCUT, "alt+t");
        assert_eq!(normalize(" Alt+T "), "alt+t");
        assert!(valid("alt+t"));
        assert!(valid("ctrl+shift+k"));
        assert!(!valid("t"));
        assert!(!valid("alt"));
        assert!(!valid("+t"));
    }
}
