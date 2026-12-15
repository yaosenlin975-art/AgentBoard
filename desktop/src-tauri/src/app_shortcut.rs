//! 卡 3cbba66f：应用内组合快捷键的壳侧全局注册（窗口非前置也能唤起）。
//!
//! 背景：`apps/web/src/lib/shortcuts.ts` 的绑定表走 webview 的 keydown，窗口不在前台时
//! 收不到任何键，于是「部分组合快捷键在窗口非前置状态下无法唤起」。壳已经为截图（alt+t）、
//! 新建任务（alt+n）、唤起看板（alt+b）注册了固定全局热键，这里补上**用户可改的那部分**：
//! 带 Ctrl / Alt / Cmd 的组合键同步过来注册成系统热键，命中后把主窗捞到前台，并向页面
//! 派发 `agentboard:shell-shortcut`（detail.action），web 侧复用窗口内 keydown 的同一条分发路径。
//!
//! 刻意不注册裸键（n / 1 / / 等）：系统级裸键会把输入抢走，默认表只在窗口前置时生效。
use std::str::FromStr;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::{board_shortcut, capture_shortcut, diagnostics, new_issue_shortcut};

/// 壳 → 页面：命中的全局组合键动作。
pub const EVENT_NAME: &str = "agentboard:shell-shortcut";

#[derive(Debug, Clone, Deserialize)]
pub struct AppShortcutEntry {
    pub action: String,
    pub accelerator: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FailedShortcut {
    pub action: String,
    pub accelerator: String,
    pub reason: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SyncReport {
    /// 本轮真正注册成功的加速键（归一化形式）。
    pub registered: Vec<String>,
    /// 未注册成功的原因，设置页直接展示。
    pub failed: Vec<FailedShortcut>,
}

/// 当前已注册的 (归一化加速键, 动作)；热键回调据此分流。
static REGISTERED: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

fn normalize(shortcut: &str) -> String {
    shortcut.trim().to_lowercase().replace(' ', "")
}

/// 加速键是否可注册：插件认识 + 带 Ctrl / Alt / Cmd（仅 Shift 的仍会抢输入，不注册）。
fn check(raw: &str) -> Result<String, String> {
    let accelerator = normalize(raw);
    if accelerator.is_empty() {
        return Err("组合键为空".to_string());
    }
    if Shortcut::from_str(&accelerator).is_err() {
        return Err(format!("壳不认识这个组合键：{accelerator}"));
    }
    let has_command_modifier = accelerator.split('+').any(|part| {
        matches!(part, "ctrl" | "control" | "alt" | "option" | "meta" | "cmd" | "super")
    });
    if !has_command_modifier {
        return Err("全局组合键必须带 Ctrl / Alt / Cmd 修饰键".to_string());
    }
    Ok(accelerator)
}

/// 动作名进 JS 之前先限字符集，避免拼接脚本被注入。
fn valid_action(action: &str) -> bool {
    !action.is_empty()
        && action.len() <= 64
        && action
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == ':' || ch == '-' || ch == '_')
}

fn matches(pressed: &Shortcut, accelerator: &str) -> bool {
    accelerator
        .trim()
        .parse::<Shortcut>()
        .is_ok_and(|parsed| parsed.mods == pressed.mods && parsed.key == pressed.key)
}

fn same_accelerator(left: &str, right: &str) -> bool {
    left.trim()
        .parse::<Shortcut>()
        .is_ok_and(|parsed| matches(&parsed, right))
}

/// 与壳内三条固定热键撞车时返回占用者说明：撞车必须挡在注册之前，
/// 否则插件注册失败只会给一句系统错误，用户看不懂。
fn reserved_owner(accelerator: &str) -> Option<&'static str> {
    [
        ("截图全局热键", capture_shortcut::load()),
        ("新建任务全局热键", new_issue_shortcut::load()),
        ("唤起看板全局热键", board_shortcut::load()),
    ]
    .into_iter()
    .find(|(_, saved)| same_accelerator(accelerator, saved))
    .map(|(owner, _)| owner)
}

fn unregister_all(app: &AppHandle) {
    let previous = std::mem::take(&mut *REGISTERED.lock().unwrap());
    let manager = app.global_shortcut();
    for (accelerator, _) in previous {
        if let Err(error) = manager.unregister(accelerator.as_str()) {
            diagnostics::warn(format!("注销应用组合键 {accelerator} 失败：{error}"));
        }
    }
}

/// 热键回调分流：命中的应用组合键返回动作名。
pub fn match_action(pressed: &Shortcut) -> Option<String> {
    REGISTERED
        .lock()
        .unwrap()
        .iter()
        .find(|(accelerator, _)| matches(pressed, accelerator))
        .map(|(_, action)| action.clone())
}

fn dispatch_script(action: &str) -> String {
    let payload = serde_json::to_string(action).unwrap_or_else(|_| "\"\"".to_string());
    format!("window.dispatchEvent(new CustomEvent('{EVENT_NAME}',{{detail:{{action:{payload}}}}}))")
}

/// 命中全局组合键：先捞主窗（热键的意义就是窗口不在前台时也能用），再把动作派给页面。
pub fn dispatch(app: &AppHandle, action: &str) {
    crate::wake_main_window(app);
    let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) else {
        return;
    };
    if let Err(error) = window.eval(&dispatch_script(action)) {
        diagnostics::error(format!("应用组合键 {action} 派发失败：{error}"));
    }
}

/// 设置页把当前绑定表同步过来：先撤掉上一轮注册，再按顺序注册本轮。
/// 单条失败不影响其余条目，失败原因回传给设置页展示。
#[tauri::command]
pub fn app_shortcuts_sync(app: AppHandle, entries: Vec<AppShortcutEntry>) -> SyncReport {
    unregister_all(&app);
    let manager = app.global_shortcut();
    let mut report = SyncReport::default();
    let mut registered: Vec<(String, String)> = Vec::new();
    for entry in entries {
        let action = entry.action.trim().to_string();
        let accelerator = match check(&entry.accelerator) {
            Ok(value) => value,
            Err(reason) => {
                report.failed.push(FailedShortcut {
                    action,
                    accelerator: entry.accelerator,
                    reason,
                });
                continue;
            }
        };
        if !valid_action(&action) {
            report.failed.push(FailedShortcut {
                action,
                accelerator,
                reason: "动作名非法".to_string(),
            });
            continue;
        }
        if let Some(owner) = reserved_owner(&accelerator) {
            report.failed.push(FailedShortcut {
                action,
                accelerator,
                reason: format!("与{owner}冲突，请换一个组合"),
            });
            continue;
        }
        if registered
            .iter()
            .any(|(saved, _)| same_accelerator(saved, &accelerator))
        {
            report.failed.push(FailedShortcut {
                action,
                accelerator,
                reason: "与其他动作的全局组合键重复".to_string(),
            });
            continue;
        }
        match manager.register(accelerator.as_str()) {
            Ok(()) => {
                diagnostics::info(format!("应用组合键注册成功：{accelerator} → {action}"));
                registered.push((accelerator.clone(), action));
                report.registered.push(accelerator);
            }
            Err(error) => {
                diagnostics::warn(format!("应用组合键 {accelerator} 注册失败：{error}"));
                report.failed.push(FailedShortcut {
                    action,
                    accelerator,
                    reason: format!("系统拒绝注册：{error}"),
                });
            }
        }
    }
    *REGISTERED.lock().unwrap() = registered;
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_modifier_combos_only() {
        assert_eq!(check("Ctrl+K"), Ok("ctrl+k".to_string()));
        assert_eq!(check(" alt + n "), Ok("alt+n".to_string()));
        assert!(check("k").is_err());
        assert!(check("shift+k").is_err());
        assert!(check("").is_err());
        assert!(check("ctrl+").is_err());
    }

    #[test]
    fn compares_by_mods_and_key() {
        assert!(same_accelerator("ctrl+k", "Ctrl+K"));
        assert!(!same_accelerator("ctrl+k", "ctrl+j"));
        assert!(!same_accelerator("nonsense", "ctrl+j"));
    }

    #[test]
    fn rejects_actions_that_could_break_the_script() {
        assert!(valid_action("view:board"));
        assert!(valid_action("new-issue"));
        assert!(!valid_action("view');alert(1);//"));
        assert!(!valid_action(""));
    }

    #[test]
    fn dispatch_script_serializes_the_action() {
        assert_eq!(
            dispatch_script("palette"),
            "window.dispatchEvent(new CustomEvent('agentboard:shell-shortcut',{detail:{action:\"palette\"}}))"
        );
    }
    #[test]
    fn reserved_check_covers_the_three_fixed_hotkeys() {
        // 三条固定热键的当前值（可能被用户改过）都必须被识别为「已占用」，撞车挡在注册之前
        for saved in [
            capture_shortcut::load(),
            new_issue_shortcut::load(),
            board_shortcut::load(),
        ] {
            assert!(reserved_owner(&saved).is_some(), "{saved} 应判为固定热键");
        }
        assert!(reserved_owner("ctrl+alt+shift+k").is_none());
    }
}
