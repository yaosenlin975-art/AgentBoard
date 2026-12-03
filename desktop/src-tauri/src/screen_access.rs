//! 【capture-6】屏幕录制 TCC 授权引导。
//!
//! 平台差异（设计稿 §6）：macOS 需要「屏幕录制」授权，Windows 无此概念。
//! - macOS：`CGPreflightScreenCaptureAccess`（10.15+）只读检测，`CGRequestScreenCaptureAccess`
//!   触发系统授权弹窗。被拒后系统只在**下次启动**才重新弹窗，所以引导文案必须写明「授权后需重启应用」。
//! - 其他平台：恒为 `Granted`，所有入口都直接放行，不引入任何条件分支到 Windows 路径。
//!
//! 检测结果统一映射成 `capture://ocr-ready` 的 `{ error }` payload（与 capture-5 同一契约），
//! 由浮窗既有的 `capture-error` 区域展示，Web 侧不需要新增事件。

/// 屏幕录制授权状态。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // 非 mac 只会构造 Granted，变体留给 mac
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScreenAccess {
    /// 已授权（或该平台没有这个概念）。
    Granted,
    /// 未授权：首次使用，可以弹系统授权框。
    Undetermined,
    /// 已拒绝 / 用户关掉了设置里的开关：必须去系统设置手动打开，且需要重启应用。
    Denied,
}

/// 引导文案。macOS 的授权开关在「系统设置 → 隐私与安全性 → 屏幕录制」；
/// 授权生效需要退出并重开应用，这是 TCC 的既定行为，不是本实现的限制。
pub const GUIDE_TEXT: &str =
    "需要在「系统设置 → 隐私与安全性 → 屏幕录制」里允许 AgentBoard；授权后请退出并重新打开应用再截屏。";

/// 未授权时的错误文案（走 `capture://ocr-ready` 的 `{ error }`）。
pub fn denied_message(state: ScreenAccess) -> Option<String> {
    match state {
        ScreenAccess::Granted => None,
        ScreenAccess::Undetermined => Some(format!("尚未授予屏幕录制权限。{GUIDE_TEXT}")),
        ScreenAccess::Denied => Some(format!("屏幕录制权限已被拒绝。{GUIDE_TEXT}")),
    }
}

/// CoreGraphics 的两个 TCC 入口（macOS 10.15+）。符号由 CoreGraphics.framework 提供，
/// 链接参数见 `build_vc.rs`；C 侧签名都是 `bool fn(void)`，`bool` 在 SysV/ARM64 AAPCS 下
/// 就是 1 字节，与 `std::os::raw::c_bool` 一致。
#[cfg(target_os = "macos")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> std::os::raw::c_bool;
    fn CGRequestScreenCaptureAccess() -> std::os::raw::c_bool;
}

/// 只读检测当前授权状态。Windows 恒 `Granted`。
#[cfg(target_os = "macos")]
pub fn screen_access() -> ScreenAccess {
    // SAFETY: 两个函数都不接收参数、不持有指针、只读 TCC 状态；
    // CGRequestScreenCaptureAccess 首次调用会弹系统授权框，这在「用户按了截屏热键」时才发生。
    if unsafe { CGPreflightScreenCaptureAccess() } != 0 {
        return ScreenAccess::Granted;
    }
    // 无授权时请求一次：首次调用弹系统框，已拒绝时返回 false 且不再弹。
    if unsafe { CGRequestScreenCaptureAccess() } != 0 {
        ScreenAccess::Granted
    } else {
        ScreenAccess::Denied
    }
}

#[cfg(not(target_os = "macos"))]
pub fn screen_access() -> ScreenAccess {
    ScreenAccess::Granted
}

/// 截屏开始时调用：返回 `Some(error)` 表示不该继续抓屏。
/// 失败态复用 capture-5 的 `{ error }` 契约，由浮窗展示；同时落日志便于取证。
pub fn preflight_or_error() -> Option<String> {
    let state = screen_access();
    crate::diagnostics::info(format!("capture 屏幕录制授权：{state:?}"));
    denied_message(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn granted_has_no_error() {
        assert_eq!(denied_message(ScreenAccess::Granted), None);
    }

    #[test]
    fn undetermined_and_denied_explain_how_to_fix_and_restart() {
        for state in [ScreenAccess::Undetermined, ScreenAccess::Denied] {
            let msg = denied_message(state).expect("未授权必须给文案");
            assert!(msg.contains("屏幕录制"), "{msg}");
            assert!(msg.contains("系统设置"), "{msg}");
            assert!(msg.contains("重新打开应用"), "{msg}");
        }
    }

    #[test]
    fn windows_side_always_granted() {
        #[cfg(not(target_os = "macos"))]
        assert_eq!(screen_access(), ScreenAccess::Granted);
    }
}
