//! 【DESKTOP-1】AgentBoard 桌面壳（Tauri v2）。
//!
//! 壳只做四件事：**窗口、托盘、单例、server 进程生命周期**。
//! - 窗口：本地启动页 → 健康检查通过后导航到服务地址（CR-6：端口读 config.json 的 port，缺省 8787）；
//! - 托盘：菜单含「显示」「退出」；关窗 = 隐藏到托盘，服务继续运行；
//! - 单例：Tauri 官方 `tauri-plugin-single-instance`（第二个实例直接退出，回调聚焦已有窗口）；
//! - 生命周期：目标端口未起时由壳用 node 拉起 server（见 `server_process.rs`），托盘「退出」时停服并释放 `server.lock`。
//!
//! 平台：Windows 与 macOS 共用同一套生命周期代码；窗口外观按平台分叉（B06）：
//! Windows 保留 `decorations(false)` 全自绘 ─□×，macOS 走原生红绿灯 overlay（`TitleBarStyle::Overlay`
//! + `hidden_title`），页面侧按壳注入的 `window.__AGENTBOARD_SHELL__` 隐藏自绘三键。

// release 用窗口子系统：不带此项时 exe 是 console 子系统，双击会先弹一个控制台黑窗。
// debug 保留控制台，排障时 stdout/stderr 可见。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_shortcut;
mod autostart;
mod board_shortcut;
mod capture;
mod capture_geom;
mod capture_shortcut;
mod new_issue_shortcut;
mod screen_access;
mod diagnostics;
mod ocr;
mod server_process;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::menu::{
    AboutMetadata, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
    WINDOW_SUBMENU_ID,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

use server_process::ServerHandle;
use tauri_plugin_global_shortcut::Shortcut;

/// 主窗口 label：托盘 / 菜单 / 单例 / 重建都按这一个 key 找窗口。
const MAIN_WINDOW: &str = "main";
/// 卡 6338c169：全局新建任务热键的独立小浮窗（URL /new-issue，复用共享 NewIssueDialog）。
const NEW_ISSUE_WINDOW: &str = "new-issue";
const TASK_WIDGET_WINDOW: &str = "task-widget";
const TASK_WIDGET_STATE_FILE: &str = "task-widget.json";
const TASK_WIDGET_EXPANDED_WIDTH: f64 = 400.0;
const TASK_WIDGET_MAX_HEIGHT: f64 = 700.0;
const TASK_WIDGET_RING_SIZE: f64 = 28.0;
/// 番茄钟胶囊宽度夹紧区间（设计 §5.4）；高度与圆环同值，语义分开。
const TASK_WIDGET_PILL_MIN_WIDTH: f64 = 132.0;
const TASK_WIDGET_PILL_MAX_WIDTH: f64 = 240.0;
const TASK_WIDGET_PILL_HEIGHT: f64 = 28.0;

/// 托盘 id：托盘句柄在 setup 里 `mem::forget`（必须活到进程结束），
/// 需要反查时统一用 `app.tray_by_id(TRAY_ID)`；菜单状态需要随启动结果变化时也靠它回取托盘。
const TRAY_ID: &str = "main-tray";
const DECISION_TARGET_EXTRA: &str = "agentboardDecisionTarget";
const DECISION_TARGET_EVENT: &str = "agentboard:open-decision";
const PENDING_DECISION_TARGET: &str = "__AGENTBOARD_PENDING_DECISION__";
const ISSUE_TARGET_EXTRA: &str = "agentboardIssueTarget";
const ISSUE_TARGET_EVENT: &str = "agentboard:open-issue";
const PENDING_ISSUE_TARGET: &str = "__AGENTBOARD_PENDING_ISSUE__";
/// 浮窗日历入口：事件名与 pending 槽（与 open-widget-issue 链同构，无参数目标）。
const DAILY_GOAL_CALENDAR_EVENT: &str = "agentboard:open-daily-goal-calendar";
const PENDING_DAILY_GOAL_CALENDAR: &str = "__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__";
/// 日历入口的目标路径（与 apps/web DailyGoalRouteSync 的 DAILY_GOAL_CALENDAR_PATH 同值）。
const DAILY_GOAL_CALENDAR_PATH: &str = "/daily-goal/calendar";

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct DecisionTarget {
    workspace_id: String,
    decision_id: String,
}

/// G3（AUTO-3）：「卡进入待验收」通知的点击跳转目标；与 DecisionTarget 同构、独立 extra key。
#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueTarget {
    workspace_id: String,
    issue_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskWidgetGeometry {
    monitor_name: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskWidgetPreferences {
    geometry: Option<TaskWidgetGeometry>,
}
/// 卡 254d1479：展开详情前的圆环位置。贴边展开时位置会被夹紧到工作区内，
/// 收起必须按展开前的位置还原，否则圆环会漂到夹紧后的位置。
#[derive(Clone, Debug)]
struct TaskWidgetAnchor {
    monitor_name: Option<String>,
    x: f64,
    y: f64,
    /// 展开前宽度：圆环 28 还是胶囊宽，收起时按它还原。
    width: f64,
}

struct TaskWidgetStore {
    path: PathBuf,
    preferences: Mutex<TaskWidgetPreferences>,
    creation: Mutex<()>,
    /// 展开态期间记住的圆环位置；收起时取走并还原
    compact_anchor: Mutex<Option<TaskWidgetAnchor>>,
}

impl TaskWidgetStore {
    fn load(path: PathBuf) -> Self {
        let preferences = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            preferences: Mutex::new(preferences),
            creation: Mutex::new(()),
            compact_anchor: Mutex::new(None),
        }
    }
}

#[derive(Clone, Copy)]
struct TaskWidgetWorkArea {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale_factor: f64,
}

fn fit_task_widget_geometry(
    geometry: &TaskWidgetGeometry,
    area: TaskWidgetWorkArea,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let scale_factor = if area.scale_factor.is_finite() && area.scale_factor > 0.0 {
        area.scale_factor
    } else {
        1.0
    };
    let area_width = area.width.max(1);
    let area_height = area.height.max(1);
    let width = (geometry.width.max(1.0) * scale_factor)
        .round()
        .clamp(1.0, area_width as f64) as u32;
    let height = (geometry.height.max(1.0) * scale_factor)
        .round()
        .clamp(1.0, area_height as f64) as u32;
    let right = area
        .x
        .saturating_add(area_width.min(i32::MAX as u32) as i32)
        .saturating_sub(width.min(i32::MAX as u32) as i32);
    let bottom = area
        .y
        .saturating_add(area_height.min(i32::MAX as u32) as i32)
        .saturating_sub(height.min(i32::MAX as u32) as i32);
    let x = (area.x as f64 + geometry.x.max(0.0) * scale_factor)
        .round()
        .clamp(area.x as f64, right.max(area.x) as f64) as i32;
    let y = (area.y as f64 + geometry.y.max(0.0) * scale_factor)
        .round()
        .clamp(area.y as f64, bottom.max(area.y) as f64) as i32;

    (
        PhysicalPosition::new(x, y),
        PhysicalSize::new(width, height),
    )
}

/// 在托盘上给一条可见反馈（不新增权限：走 tray tooltip + 系统通知）。
///
/// 用途有两处：退出时告知「正在停止服务…」、第二实例被拦时告知「已切到现有窗口」。
/// 两者都是「窗口已经消失/被抢焦点，用户需要一句解释」的场景。
///
/// 实现取舍：
/// - **先改 tooltip**：无条件生效，不依赖 Windows 通知中心设置，鼠标悬停托盘即可读到；
/// - **再发系统通知**：`tauri-plugin-notification` 的 Rust 侧 `show()` 在桌面端不需运行时授权
///   （capability 只约束 webview 的 IPC 调用），发送失败（被系统勿扰/策略禁用）时静默忽略，
///   不能让提示失败影响退出流程。
fn notify_user(app: &AppHandle, title: &str, body: &str) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(format!("AgentBoard — {body}")));
    }
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// 恢复托盘默认 tooltip（退出流程被取消或提示过期时用）。
fn reset_tray_tooltip(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some("AgentBoard"));
    }
}


/// 壳全局状态：启动结果、server 句柄、退出标记。
struct ShellState {
    boot: BootState,
    server: Mutex<Option<ServerHandle>>,
    /// 服务页面加载完成后，通知点击可直接投递；页面切换期间由 Rust 暂存一个目标。
    dashboard_page_ready: AtomicBool,
    pending_decision_target: Mutex<Option<DecisionTarget>>,
    /// G3：待验收通知的卡跳转目标，暂存机制与 pending_decision_target 对称。
    pending_issue_target: Mutex<Option<IssueTarget>>,
    /// 浮窗日历入口：主页面未就绪时暂存跳转意图，ready 后由 dispatch 投递（与 issue 链对称）。
    pending_daily_goal_calendar: Mutex<Option<()>>,
    /// 卡 6338c169：new-issue 独立浮窗建窗串行锁（WebView2 创建须离开窗口消息回调线程）。
    new_issue_creating: Mutex<()>,
    /// 用户点了「退出」后置位：此时正在启动线程若刚拉起 server，必须立刻停掉，不能留下孤儿进程。
    quitting: AtomicBool,
    /// CR-6：启动时解析一次的服务端口（config.json 的 port，非法/缺失退回 8787）；探活与导航都用它。
    port: u16,
    /// `--autostart`（登录自启拉起）：启动完成后不显示窗口，最小化到托盘；服务仍由壳既有逻辑启动。
    autostart: bool,
    task_widget: TaskWidgetStore,
    /// 番茄钟模式镜像：由 web 侧 set_pomodoro_active 写入，只影响浮窗显隐判定。
    pomodoro_active: AtomicBool,
}

struct BootState {
    /// 本地启动页是否已加载完成（未完成前不 eval，避免把错误写进空白文档）。
    page_loaded: AtomicBool,
    /// 启动结果：`Ok(())` = 服务健康；`Err(msg)` = 可读失败原因。`take()` 保证只应用一次
    /// （导航到服务页本身会再触发一次 PageLoad Finished，重复应用会变成反复 location.replace）。
    outcome: Mutex<Option<Result<(), String>>>,
    /// 启动结论留档：窗口被销毁后重建时用它复现同一落地动作（`outcome` 已被 take 消费掉）。
    boot_ok: AtomicBool,
    boot_error: Mutex<Option<String>>,
    /// 启动线程是否已收口（写回结果、竞态分支已执行完）。退出等待只认这个只增不减的标记：
    /// `outcome` 会被 `apply_boot` 用 `take()` 消费掉，拿它当判据会让退出空间恒等满上限（063c0ca5）。
    settled: AtomicBool,
}

fn task_widget_preferences(app: &AppHandle) -> TaskWidgetPreferences {
    app.state::<ShellState>()
        .task_widget
        .preferences
        .lock()
        .unwrap()
        .clone()
}

fn persist_task_widget_preferences(app: &AppHandle) {
    let state = app.state::<ShellState>();
    let preferences = state.task_widget.preferences.lock().unwrap().clone();
    let path = state.task_widget.path.clone();
    let Ok(contents) = serde_json::to_vec_pretty(&preferences) else {
        diagnostics::error("任务浮窗状态序列化失败".to_string());
        return;
    };
    if let Some(parent) = path.parent() {
        if let Err(error) = fs::create_dir_all(parent) {
            diagnostics::error(format!("创建任务浮窗状态目录失败：{error}"));
            return;
        }
    }
    if let Err(error) = fs::write(&path, contents) {
        diagnostics::error(format!("保存任务浮窗状态失败：{error}"));
    }
}

/// 启动结果落地：页面已加载且结果已产生时，导航到服务页或把错误显示在本地页上，然后显示窗口。
fn apply_boot(app: &AppHandle) {
    let state = app.state::<ShellState>();
    if !state.boot.page_loaded.load(Ordering::SeqCst) {
        return;
    }
    let outcome = {
        let mut slot = state.boot.outcome.lock().unwrap();
        slot.take()
    };
    let Some(outcome) = outcome else {
        return;
    };
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    match outcome {
        Ok(()) => {
            state.boot.boot_ok.store(true, Ordering::SeqCst);
            // 导航到既有服务页面（CR-6：端口来自 config.json）：同源、无自定义协议、无请求注入。
            let _ = window.eval(&format!("location.replace('{}')", server_process::base_url(state.port)));
        }
        Err(message) => {
            *state.boot.boot_error.lock().unwrap() = Some(message.clone());
            let json = serde_json::to_string(&message).unwrap_or_else(|_| "\"\"".to_string());
            let _ = window.eval(&format!("window.__setShellError({json});"));
        }
    }
    // `--autostart`：登录拉起后最小化到托盘，用户手动点托盘才显示（设置页可在壳内关掉自启）。
    if !state.autostart {
        let _ = window.show();
        let _ = window.set_focus();
    }
    sync_task_widget_visibility(app);
}

/// 启动线程：探活/拉起 server，结果写回 BootState 并尝试落地。
fn start_server(app: AppHandle) {
    std::thread::spawn(move || {
        let port = app.state::<ShellState>().port;
        let result = match server_process::ensure_server(port) {
            Ok(handle) => {
                let state = app.state::<ShellState>();
                if state.quitting.load(Ordering::SeqCst) {
                    // 退出与启动竞态：用户已点退出，刚拉起的 server 必须立刻停掉。
                    let mut handle = handle;
                    let outcome = handle.stop();
                    eprintln!("停服结果（退出竞态）：{outcome:?}");
                } else {
                    *state.server.lock().unwrap() = Some(handle);
                }
                Ok(())
            }
            Err(message) => Err(message),
        };
        {
            let state = app.state::<ShellState>();
            *state.boot.outcome.lock().unwrap() = Some(result);
            // 竞态分支已执行完、结果已写回：退出等待从此刻起可安全返回（不依赖随后会被 take 的 outcome）。
            state.boot.settled.store(true, Ordering::SeqCst);
        }
        // 启动结果已落地：按「自拉 / 附着外部」刷新「停止服务」的文案与可用性。
        refresh_tray_menu(&app);
        apply_boot(&app);
    });
}

/// 停服收尾（幂等）：先给可见反馈，再隐藏窗口，然后终止壳自己拉起的 server 并确认 `server.lock` 释放。
///
/// **幂等性（D7-4 硬约束，不要「优化」掉）**：`RunEvent::Exit` 会二次调用本函数。
/// 第二次进来时 `server.lock().take()` 已是 `None`，`stop()` 不再执行，无副作用；
/// 托盘「退出」路径先 `shutdown` 再 `app.exit(0)`，后者触发 `RunEvent::Exit`，正是这条二次调用。
/// 去掉这次的兜底会导致「非托盘路径导致的退出（系统关机、进程被要求退出）」不停服。
///
/// **为什么先给反馈**：`window.hide()` 让窗口立刻消失，但后台线程还要等停服
/// （等 child ≤8s + 等端口 ≤5s + 删锁 ≤3s，常态约 1s）。用户以为已关完，
/// 去任务管理器强杀 → 制造孤儿进程与残留锁。所以先告知「正在停止服务…」。
fn shutdown(app: &AppHandle) {
    let state = app.state::<ShellState>();
    state.quitting.store(true, Ordering::SeqCst);
    // 只在真的还有服务要停时才提示，避免二次 shutdown 再弹一次。
    let has_server = state.server.lock().map(|slot| slot.is_some()).unwrap_or(false);
    if has_server {
        notify_user(app, "AgentBoard", "正在停止服务…");
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.hide();
    }
    let handle = {
        let mut slot = state.server.lock().unwrap();
        slot.take()
    };
    if let Some(mut handle) = handle {
        // 外部实例（child=None）不终止；壳只停自己拉起的进程。
        // 返回三种结果：停了自己的子进程 / 停了 restart 后的接管者 / 什么都没停。
        let outcome = handle.stop();
        eprintln!("停服结果：{outcome:?}");
    }
    reset_tray_tooltip(app);
}

/// E2（MAC-TRIAL-E2）：系统通知会话去重状态。首轮取数只建基线（不弹通知，避免应用启动把
/// 存量待验收/宽限全部重弹一遍）；之后只对「新进入」的 id 弹一次。前台聚焦时 web 内提醒
/// 已覆盖，同样并入集合（失焦后不补弹）——去重口径见卡 062f2bbb 评论。
#[derive(Default)]
struct NotifiedSet {
    seeded: AtomicBool,
    review: Mutex<std::collections::HashSet<String>>,
    grace: Mutex<std::collections::HashSet<DecisionTarget>>,
}

/// G3：新进入待验收的卡，携带点击跳转目标。
#[derive(Clone, Debug)]
struct ReviewNotification {
    target: IssueTarget,
    title: String,
}

/// E2：一轮取数发现的新事件，决策事件保留可点击目标。
struct NotificationEvents {
    reviews: Vec<ReviewNotification>,
    graces: Vec<GraceNotification>,
}

struct GraceNotification {
    target: DecisionTarget,
    question: String,
}

/// E2：差分纯函数（单测直接驱动）：本轮全量事件与去重集合比较。
/// 首轮（未建基线）只入集合、返回空事件；决策问题文本截断到 80 字符。
fn diff_notification_events(
    notified: &NotifiedSet,
    reviews: Vec<ReviewNotification>,
    graces: Vec<GraceNotification>,
) -> NotificationEvents {
    let first_round = !notified.seeded.load(Ordering::SeqCst);
    let mut review_set = notified.review.lock().unwrap();
    let mut grace_set = notified.grace.lock().unwrap();
    if first_round {
        review_set.extend(reviews.into_iter().map(|event| event.target.issue_id));
        grace_set.extend(graces.into_iter().map(|event| event.target));
        notified.seeded.store(true, Ordering::SeqCst);
        return NotificationEvents { reviews: Vec::new(), graces: Vec::new() };
    }
    let new_reviews = reviews
        .into_iter()
        .filter(|event| review_set.insert(event.target.issue_id.clone()))
        .collect();
    let new_graces = graces
        .into_iter()
        .filter_map(|mut event| {
            if grace_set.insert(event.target.clone()) {
                event.question = event.question.chars().take(80).collect();
                Some(event)
            } else {
                None
            }
        })
        .collect();
    NotificationEvents { reviews: new_reviews, graces: new_graces }
}

/// E2：拉取全部工作区里「新进入待验收」的卡与「新进入宽限」的决策。
/// 与 E1 同源端点：/api/workspaces、/api/issues?fields=id,title,status、/api/decisions?state=grace。
/// 任一请求失败返回 None（本轮跳过，不动去重集合）。
fn poll_notification_events(
    port: u16,
    notified: &NotifiedSet,
) -> Option<NotificationEvents> {
    let workspaces = server_process::http_get_json(port, "/api/workspaces")?;
    let mut reviews: Vec<ReviewNotification> = Vec::new();
    let mut graces: Vec<GraceNotification> = Vec::new();
    for workspace in workspaces.as_array()? {
        let id = workspace.get("id")?.as_str()?;
        let issues = server_process::http_get_json(
            port,
            &format!("/api/issues?workspace={id}&fields=id,title,status"),
        )?;
        for issue in issues.as_array()? {
            if issue.get("status").and_then(|s| s.as_str()) == Some("待验收") {
                let issue_id = issue.get("id")?.as_str()?.to_string();
                let title = issue
                    .get("title")
                    .and_then(|t| t.as_str())
                    .unwrap_or("（无标题）")
                    .to_string();
                reviews.push(ReviewNotification {
                    target: IssueTarget {
                        workspace_id: id.to_string(),
                        issue_id,
                    },
                    title,
                });
            }
        }
        let decisions = server_process::http_get_json(
            port,
            &format!("/api/decisions?workspace_id={id}&state=grace"),
        )?;
        for decision in decisions.get("decisions")?.as_array()? {
            let decision_id = decision.get("id")?.as_str()?.to_string();
            let question = decision
                .get("question")
                .and_then(|q| q.as_str())
                .unwrap_or("（无问题文本）")
                .to_string();
            graces.push(GraceNotification {
                target: DecisionTarget {
                    workspace_id: id.to_string(),
                    decision_id,
                },
                question,
            });
        }
    }
    Some(diff_notification_events(notified, reviews, graces))
}

/// E2：发一条系统通知（tauri-plugin-notification，mac 落到通知中心 UNNotification）。
/// 权限被拒时 show() 报错：仅打日志不静默吞（降级 = Dock 角标 + web 内提醒仍可用，口径见卡评论）。
/// `target` 随 extra key 携带点击跳转目标（决策 / 卡两种）。
fn send_desktop_notification<T: Serialize>(
    app: &AppHandle,
    title: &str,
    body: &str,
    extra_key: &str,
    target: Option<&T>,
) {
    use tauri_plugin_notification::NotificationExt;
    let mut notification = app.notification().builder().title(title).body(body);
    if let Some(target) = target {
        notification = notification.extra(extra_key, target);
    }
    match notification.show() {
        Ok(()) => diagnostics::info(format!("系统通知已发送：{title}")),
        Err(error) => diagnostics::error(format!(
            "系统通知发送失败（降级为 web 内提醒）：{error}"
        )),
    }
}

fn decision_target_for_action(
    action_id: &str,
    target_extra: Option<&serde_json::Value>,
) -> Option<DecisionTarget> {
    if action_id != "tap" {
        return None;
    }
    let target: DecisionTarget = serde_json::from_value(target_extra?.clone()).ok()?;
    (!target.workspace_id.trim().is_empty() && !target.decision_id.trim().is_empty())
        .then_some(target)
}

/// G3：与 decision 版对称——只认 tap，两个 id 都非空才有效。
fn issue_target_for_action(
    action_id: &str,
    target_extra: Option<&serde_json::Value>,
) -> Option<IssueTarget> {
    if action_id != "tap" {
        return None;
    }
    let target: IssueTarget = serde_json::from_value(target_extra?.clone()).ok()?;
    (!target.workspace_id.trim().is_empty() && !target.issue_id.trim().is_empty())
        .then_some(target)
}

fn decision_target_script(target: &DecisionTarget) -> Result<String, serde_json::Error> {
    let target_json = serde_json::to_string(target)?;
    Ok(format!(
        "(function(target){{window.{PENDING_DECISION_TARGET}=target;window.dispatchEvent(new CustomEvent('{DECISION_TARGET_EVENT}',{{detail:target}}));}})({target_json});"
    ))
}

/// G3：与 decision 版脚本同构（先写 pending 槽再派发，页面未就绪时由挂载侧消费）。
fn issue_target_script(target: &IssueTarget) -> Result<String, serde_json::Error> {
    let target_json = serde_json::to_string(target)?;
    Ok(format!(
        "(function(target){{window.{PENDING_ISSUE_TARGET}=target;window.dispatchEvent(new CustomEvent('{ISSUE_TARGET_EVENT}',{{detail:target}}));}})({target_json});"
    ))
}

/// 浮窗日历入口脚本：无参数目标（只进日历视图），由常量拼接而成——没有可注入面。
/// 先写 pending 槽再派发事件，与 issue 链同构；页面未就绪时由挂载侧消费槽。
fn daily_goal_calendar_script() -> String {
    format!(
        "(function(){{window.{PENDING_DAILY_GOAL_CALENDAR}=true;window.dispatchEvent(new CustomEvent('{DAILY_GOAL_CALENDAR_EVENT}'));}})();"
    )
}

/// 浮窗日历 pending 槽的转换规则（纯函数，单测覆盖三种分支）：
/// - eval 成功 → 消费意图（返回 true，调用方清槽）；
/// - eval 失败 → 保留意图（不清槽，页面就绪后的下一轮 dispatch 重投，不丢跳转）；
/// - 槽为空 → no-op（重复 dispatch 不会重复派发事件）。
fn calendar_pending_take_on_eval_success(pending: bool, eval_ok: bool) -> bool {
    pending && eval_ok
}

fn is_dashboard_url(url: &str, port: u16) -> bool {
    let base = server_process::base_url(port);
    url == base
        || url.strip_prefix(&base).is_some_and(|suffix| {
            suffix.starts_with('/') || suffix.starts_with('?') || suffix.starts_with('#')
        })
}

/// 热键归一化比较：插件回调给的是解析后的 `Shortcut`，Display 形式为 `alt+KeyN`，
/// 而用户保存的是 `alt+n`，直接比字符串会漏判；统一解析后只比 mods/key（id 由插件分配，不参与比较）。
fn same_shortcut(pressed: &Shortcut, saved: &str) -> bool {
    saved
        .trim()
        .parse::<Shortcut>()
        .is_ok_and(|parsed| parsed.mods == pressed.mods && parsed.key == pressed.key)
}

/// 卡 6338c169：new-issue 浮窗的可观察状态（与主窗 WindowPhase 同口径，独立小窗无重建语义）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NewIssueWindowPhase {
    /// webview 不存在：建窗（首按或曾被销毁）。
    Absent,
    /// 已存在但不可见（被隐藏/最小化）：show + unminimize + focus，不重建 → 草稿保留。
    Hidden,
    /// 已存在且可见：只 focus，不触碰页面 → 草稿保留。
    Visible,
}

/// 浮窗动作序列（顺序即执行顺序）。核心不变量：窗口已存在时绝不 Recreate——
/// 重建会重挂载表单丢掉未提交草稿；quitting 一律 Abort。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NewIssueStep {
    Create,
    Show,
    Unminimize,
    SetFocus,
    Abort,
}

fn new_issue_steps(phase: NewIssueWindowPhase, quitting: bool) -> Vec<NewIssueStep> {
    if quitting {
        return vec![NewIssueStep::Abort];
    }
    match phase {
        NewIssueWindowPhase::Absent => vec![NewIssueStep::Create],
        NewIssueWindowPhase::Hidden => {
            vec![NewIssueStep::Show, NewIssueStep::Unminimize, NewIssueStep::SetFocus]
        }
        NewIssueWindowPhase::Visible => vec![NewIssueStep::SetFocus],
    }
}

fn new_issue_window_phase(window: Option<&WebviewWindow>) -> NewIssueWindowPhase {
    match window {
        None => NewIssueWindowPhase::Absent,
        Some(window) => {
            if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
                NewIssueWindowPhase::Visible
            } else {
                NewIssueWindowPhase::Hidden
            }
        }
    }
}

/// 全局新建任务热键（默认 Alt+N）：只开/复用独立小浮窗，不唤醒主窗、不先截图。
/// 主窗前台/后台/最小化/托盘隐藏四态行为一致：本函数不读主窗任何状态。
fn dispatch_new_issue(app: &AppHandle) {
    let state = app.state::<ShellState>();
    let quitting = state.quitting.load(Ordering::SeqCst);
    let window = app.get_webview_window(NEW_ISSUE_WINDOW);
    let steps = new_issue_steps(new_issue_window_phase(window.as_ref()), quitting);
    for step in steps {
        match step {
            NewIssueStep::Abort => diagnostics::info("new-issue 热键忽略：退出流程进行中"),
            NewIssueStep::Create => { let _ = spawn_new_issue_window(app, NewIssueRequest::default()); },
            NewIssueStep::Show => {
                if let Some(window) = &window {
                    let _ = window.show();
                }
            }
            NewIssueStep::Unminimize => {
                if let Some(window) = &window {
                    let _ = window.unminimize();
                }
            }
            NewIssueStep::SetFocus => {
                if let Some(window) = &window {
                    let _ = window.set_focus();
                }
            }
        }
    }
}

/// 建独立建单浮窗：居中 560x720、自绘标题栏、聚焦可输入；建窗线程模式与任务浮窗一致
/// （创建锁串行 + run_on_main_thread，WebView2 不能在窗口消息回调里创建）。
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct NewIssueRequest {
    workspace_id: Option<String>,
    parent_issue_id: Option<String>,
    parent_issue_title: Option<String>,
    mode: Option<String>,
    allow_dispatch: bool,
}

fn new_issue_url(base: &str, request: &NewIssueRequest) -> Result<tauri::Url, String> {
    let mut url = tauri::Url::parse(&format!("{base}/new-issue")).map_err(|error| error.to_string())?;
    {
        let mut query = url.query_pairs_mut();
        if let Some(id) = &request.workspace_id { query.append_pair("workspace", id); }
        if let Some(id) = &request.parent_issue_id { query.append_pair("parent", id); }
        if let Some(title) = &request.parent_issue_title { query.append_pair("parentTitle", title); }
        if request.mode.as_deref() == Some("smart") { query.append_pair("mode", "smart"); }
        if request.allow_dispatch { query.append_pair("dispatch", "true"); }
    }
    Ok(url)
}

/// 所有普通建单入口直达独立窗；创建结果回传页面，失败不会静默掉回内嵌表单。
#[tauri::command]
async fn open_new_issue_window(app: AppHandle, window: WebviewWindow, request: Option<NewIssueRequest>) -> Result<(), String> {
    if window.label() != MAIN_WINDOW { return Err("仅主窗口可打开新建任务窗".into()); }
    let receiver = spawn_new_issue_window(&app, request.unwrap_or_default());
    tauri::async_runtime::spawn_blocking(move || receiver.recv().unwrap_or_else(|_| Err("建窗线程已退出".into())))
        .await.map_err(|error| error.to_string())?
}

fn spawn_new_issue_window(app: &AppHandle, request: NewIssueRequest) -> std::sync::mpsc::Receiver<Result<(), String>> {
    let app = app.clone();
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let state = app.state::<ShellState>();
        let _creating = state.new_issue_creating.lock().expect("new-issue window lock");
        let handle = app.clone();
        let fallback = sender.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            if handle.state::<ShellState>().quitting.load(Ordering::SeqCst) {
                let _ = sender.send(Err("应用正在退出".into()));
                return;
            }
            // 已存在时只聚焦：不覆盖未提交草稿或改变草稿的父任务/工作区。
            let result = if let Some(window) = handle.get_webview_window(NEW_ISSUE_WINDOW) {
                window.show().and_then(|_| window.unminimize()).and_then(|_| window.set_focus()).map_err(|error| error.to_string())
            } else {
                build_new_issue_window(&handle, &request).map(|_| ())
            };
            if let Err(error) = &result { diagnostics::error(error.clone()); }
            let _ = sender.send(result);
        }) { let _ = fallback.send(Err(error.to_string())); }
    });
    receiver
}

fn build_new_issue_window(app: &AppHandle, request: &NewIssueRequest) -> Result<WebviewWindow, String> {
    let state = app.state::<ShellState>();
    let url = new_issue_url(&server_process::base_url(state.port), request)?;
    let window = WebviewWindowBuilder::new(
        app,
        NEW_ISSUE_WINDOW,
        WebviewUrl::External(
            url,
        ),
    )
    .title("AgentBoard 新建任务")
    .inner_size(560.0, 720.0)
    .min_inner_size(420.0, 480.0)
    // 与 capture 表单同观感：无系统边框，页面自绘标题栏（NewIssueWindow.tsx）。
    .decorations(false)
    .resizable(true)
    .maximizable(false)
    .minimizable(true)
    .skip_taskbar(true)
    .always_on_top(true)
    .center()
    .focused(true)
    .visible(true)
    .build()
    .map_err(|error| format!("创建 new-issue 浮窗失败：{error}"))?;
    let _ = window.set_focus();
    Ok(window)
}

/// 浮窗前端提交成功/取消后自关：销毁 webview（下次热键全新表单），不隐藏驻留。
#[tauri::command]
fn close_new_issue_window(window: WebviewWindow) -> Result<(), String> {
    if window.label() != NEW_ISSUE_WINDOW {
        return Err("只能关闭新建任务浮窗".to_string());
    }
    window
        .destroy()
        .map_err(|error| format!("关闭 new-issue 浮窗失败：{error}"))
}

/// 主窗口页面可接收前端事件后，交付尚未消费的最近一个通知目标。
fn dispatch_pending_decision_target(app: &AppHandle) {
    let state = app.state::<ShellState>();
    if !state.dashboard_page_ready.load(Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let Some(target) = state.pending_decision_target.lock().unwrap().clone() else {
        return;
    };
    let script = match decision_target_script(&target) {
        Ok(script) => script,
        Err(error) => {
            diagnostics::error(format!("待决策通知目标序列化失败：{error}"));
            return;
        }
    };
    match window.eval(&script) {
        Ok(()) => {
            let mut pending = state.pending_decision_target.lock().unwrap();
            if pending.as_ref() == Some(&target) {
                pending.take();
            }
        }
        Err(error) => diagnostics::error(format!("待决策通知目标派发失败：{error}")),
    }
}

/// G3：待验收卡目标投递，机制与 decision 版对称（独立 pending 槽，互不覆盖）。
fn dispatch_pending_issue_target(app: &AppHandle) {
    let state = app.state::<ShellState>();
    if !state.dashboard_page_ready.load(Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let Some(target) = state.pending_issue_target.lock().unwrap().clone() else {
        return;
    };
    let script = match issue_target_script(&target) {
        Ok(script) => script,
        Err(error) => {
            diagnostics::error(format!("待验收通知目标序列化失败：{error}"));
            return;
        }
    };
    match window.eval(&script) {
        Ok(()) => {
            let mut pending = state.pending_issue_target.lock().unwrap();
            if pending.as_ref() == Some(&target) {
                pending.take();
            }
        }
        Err(error) => diagnostics::error(format!("待验收通知目标派发失败：{error}")),
    }
}

fn open_decision_notification_target(app: &AppHandle, target: DecisionTarget) {
    if app.state::<ShellState>().quitting.load(Ordering::SeqCst) {
        return;
    }
    *app.state::<ShellState>().pending_decision_target.lock().unwrap() = Some(target);
    wake_main_window(app);
    dispatch_pending_decision_target(app);
}

fn open_issue_notification_target(app: &AppHandle, target: IssueTarget) {
    if app.state::<ShellState>().quitting.load(Ordering::SeqCst) {
        return;
    }
    *app.state::<ShellState>().pending_issue_target.lock().unwrap() = Some(target);
    wake_main_window(app);
    dispatch_pending_issue_target(app);
}

/// 浮窗日历入口投递：页面未就绪时意图留在 pending 槽（不清），ready 后由
/// PageLoad Finished 路径再投；唤醒/解除最小化/聚焦与 issue 链共用 wake_main_window。
fn dispatch_pending_daily_goal_calendar(app: &AppHandle) {
    let state = app.state::<ShellState>();
    if !state.dashboard_page_ready.load(Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let pending = *state.pending_daily_goal_calendar.lock().unwrap();
    if pending.is_none() {
        return;
    }
    match window.eval(&daily_goal_calendar_script()) {
        Ok(()) => {
            if calendar_pending_take_on_eval_success(pending.is_some(), true) {
                state.pending_daily_goal_calendar.lock().unwrap().take();
            }
        }
        Err(error) => diagnostics::error(format!(
            "目标日历派发失败（意图保留待重投）：{error}"
        )),
    }
}

/// 浮窗日历入口：退出中 no-op；重复请求幂等（槽只保留一个意图，事件重复派发由消费端去重导航）。
fn open_daily_goal_calendar_target(app: &AppHandle) {
    if app.state::<ShellState>().quitting.load(Ordering::SeqCst) {
        return;
    }
    *app.state::<ShellState>().pending_daily_goal_calendar.lock().unwrap() = Some(());
    wake_main_window(app);
    dispatch_pending_daily_goal_calendar(app);
}

fn register_decision_notification_actions(app: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;

    let callback_app = app.clone();
    if let Err(error) = app.notification().on_action(move |action| {
        let notification = action.notification();
        let target_extra = notification
            .as_ref()
            .and_then(|notification| notification.extra().get(DECISION_TARGET_EXTRA));
        if let Some(target) = decision_target_for_action(action.action_id(), target_extra) {
            let app_for_main_thread = callback_app.clone();
            if let Err(error) = callback_app.run_on_main_thread(move || {
                open_decision_notification_target(&app_for_main_thread, target);
            }) {
                diagnostics::error(format!("待决策通知唤醒主线程失败：{error}"));
            }
            return;
        }
        // G3：待验收通知带 IssueTarget extra，点击走卡跳转链；两条链互不影响。
        let issue_extra = notification
            .as_ref()
            .and_then(|notification| notification.extra().get(ISSUE_TARGET_EXTRA));
        let Some(target) = issue_target_for_action(action.action_id(), issue_extra) else {
            return;
        };
        let app_for_main_thread = callback_app.clone();
        if let Err(error) = callback_app.run_on_main_thread(move || {
            open_issue_notification_target(&app_for_main_thread, target);
        }) {
            diagnostics::error(format!("待验收通知唤醒主线程失败：{error}"));
        }
    }) {
        diagnostics::error(format!("待决策通知点击回调注册失败：{error}"));
    }
}

/// G3：多条 review 合并成一条通知时，点击目标取第一条（其余仍在看板可见）。
fn first_review_target(events: &NotificationEvents) -> Option<&IssueTarget> {
    events.reviews.first().map(|event| &event.target)
}

/// E2：系统通知轮询线程（Windows/macOS）。30s 一轮；失败 5s 退避；主窗口前台聚焦时不弹
/// （web 内提醒已覆盖，且仍计入去重集合）。
fn notification_poller_supported() -> bool {
    cfg!(any(target_os = "windows", target_os = "macos"))
}

fn spawn_notification_poller(app: AppHandle) {
    if !notification_poller_supported() {
        let _ = app;
        return;
    }
    use std::time::{Duration, Instant};
    let port = app.state::<ShellState>().port;
    std::thread::spawn(move || {
        loop {
            let quit = || app.state::<ShellState>().quitting.load(Ordering::SeqCst);
            let notified = app.state::<NotifiedSet>();
            let next_wait = match poll_notification_events(port, notified.inner()) {
                Some(events) => {
                    let focused = app
                        .get_webview_window(MAIN_WINDOW)
                        .map(|window| window.is_focused().unwrap_or(false))
                        .unwrap_or(false);
                    // 前台聚焦：web 内提醒负责，系统通知跳过（事件已在 poll 中并入去重集合）。
                    if !focused {
                        for event in &events.graces {
                            send_desktop_notification(
                                &app,
                                "AgentBoard 待决策进入宽限",
                                &event.question,
                                DECISION_TARGET_EXTRA,
                                Some(&event.target),
                            );
                        }
                        if !events.reviews.is_empty() {
                            // G3：多条合并成一条通知，携带第一条 review 的 target；其余仍在看板可见。
                            let titles: Vec<String> =
                                events.reviews.iter().map(|event| event.title.clone()).collect();
                            send_desktop_notification(
                                &app,
                                "AgentBoard 卡进入待验收",
                                &summarize_titles(&titles),
                                ISSUE_TARGET_EXTRA,
                                first_review_target(&events),
                            );
                        }
                    }
                    Duration::from_secs(30)
                }
                None => Duration::from_secs(5),
            };
            let deadline = Instant::now() + next_wait;
            while Instant::now() < deadline {
                if quit() {
                    return;
                }
                std::thread::sleep(Duration::from_secs(1));
            }
            if quit() {
                return;
            }
        }
    });
}

/// E2：多条事件合成一条通知正文（首条全文 + 其余计数，避免轮询窗口内连发多条）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn summarize_titles(titles: &[String]) -> String {
    let mut summary = String::new();
    if let Some(first) = titles.first() {
        summary.push_str(first);
    }
    if titles.len() > 1 {
        summary.push_str(&format!("（等 {} 条）", titles.len()));
    }
    summary
}

/// E1（MAC-TRIAL-E1）：Dock 角标数 = 所有工作区的「待验收」issue 数 + 「open」待决策数之和。
/// 取数端点（全部只读 GET，与 kb stats / kb decisions 同源）：
/// - `GET /api/workspaces`：全部工作区 id；
/// - `GET /api/issues?workspace=<id>&fields=status`：逐区数 `status == "待验收"`；
/// - `GET /api/decisions?workspace_id=<id>&state=open&limit=1`：取 `counts.open`。
/// 任一请求失败返回 None（本轮不更新角标，不清零、不报错）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn dock_badge_count(port: u16) -> Option<i64> {
    let workspaces = server_process::http_get_json(port, "/api/workspaces")?;
    let mut total: i64 = 0;
    for workspace in workspaces.as_array()? {
        let id = workspace.get("id")?.as_str()?;
        let issues = server_process::http_get_json(
            port,
            &format!("/api/issues?workspace={id}&fields=status"),
        )?;
        total += review_issue_count(&issues)?;
        let decisions = server_process::http_get_json(
            port,
            &format!("/api/decisions?workspace_id={id}&state=open&limit=1"),
        )?;
        total += open_decision_count(&decisions)?;
    }
    Some(total)
}

/// `GET /api/issues?…&fields=status` 的数组 → 「待验收」条数（非数组返回 None）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn review_issue_count(issues: &serde_json::Value) -> Option<i64> {
    Some(
        issues
            .as_array()?
            .iter()
            .filter(|issue| issue.get("status").and_then(|s| s.as_str()) == Some("待验收"))
            .count() as i64,
    )
}

/// `GET /api/decisions?…&state=open` 的响应 → `counts.open`（缺失返回 None）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn open_decision_count(decisions: &serde_json::Value) -> Option<i64> {
    decisions.pointer("/counts/open")?.as_i64()
}

/// E1：把角标数挂到 mac Dock（`set_badge_count`：0/None 都会移除角标，归零即消失）。
/// 仅 mac 实装（tao 只在 mac 实现 Dock badge；Windows 任务栏对应的是 overlay icon，不在本卡范围）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn apply_dock_badge(app: &AppHandle, count: i64) {
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.set_badge_count(Some(count));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, count);
    }
}

/// E1：Dock 角标轮询线程。成功取数后 30s 一轮；服务未就绪/瞬时失败 5s 退避重试（不清角标）。
/// 轮询期间每秒检查 `quitting`，退出即时收线。非 mac 平台不起线程（无 Dock 可挂）。
fn spawn_dock_badge_poller(app: AppHandle) {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
    #[cfg(target_os = "macos")]
    {
        use std::time::{Duration, Instant};
        let port = app.state::<ShellState>().port;
        std::thread::spawn(move || {
            let poll_every = Duration::from_secs(30);
            let retry_every = Duration::from_secs(5);
            let mut next_wait = retry_every;
            loop {
                let quit = || app.state::<ShellState>().quitting.load(Ordering::SeqCst);
                match dock_badge_count(port) {
                    Some(count) => {
                        apply_dock_badge(&app, count);
                        next_wait = poll_every;
                    }
                    None => {
                        next_wait = retry_every;
                    }
                }
                let deadline = Instant::now() + next_wait;
                while Instant::now() < deadline {
                    if quit() {
                        return;
                    }
                    std::thread::sleep(Duration::from_secs(1));
                }
                if quit() {
                    return;
                }
            }
        });
    }
}

/// 退出前等启动线程收口（B11）：壳刚启动、server 还没健康就点退出时，`shutdown` 抢不到句柄
/// （还在 `ensure_server` 的健康等待里），靠 `start_server` 线程的竞态分支停掉刚拉起的 server；
/// 若不等它出结果就 `exit`，后台线程随进程死亡，刚 spawn 的 server 成孤儿（端口/`server.lock`
/// 不释放；LaunchAgent KeepAlive 场景还会与 launchd 再拉起的实例争端口形成拉锯）。
/// `boot.settled` 置位时竞态分支已执行完毕，此时退出是安全的。上限 70s 覆盖 `ensure_server`
/// 自身的 60s 健康超时；只在退出线程里调用，不进 `RunEvent::Exit`（事件线程不可阻塞）。
fn wait_boot_settled(app: &AppHandle) {
    let state = app.state::<ShellState>();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(70);
    poll_until(deadline, || state.boot.settled.load(Ordering::SeqCst));
}

/// 轮询到条件成立或超时，返回是否在超时前成立。
/// 独立成纯函数便于单测（真实 `AppHandle` 无法在单测里构造）；
/// 判定条件必须是**只增不减的持久状态**，不能用被 `take()` 消费的槽位（063c0ca5 修复点）。
fn poll_until(deadline: std::time::Instant, mut ready: impl FnMut() -> bool) -> bool {
    while std::time::Instant::now() < deadline {
        if ready() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    false
}

/// 窗口当前所处的可观察状态。托盘点击/菜单「显示」/第二实例启动都先判这一态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowPhase {
    /// 隐藏到托盘（关窗后）：`show` + `unminimize` + `set_focus`。
    Hidden,
    /// 最小化（还在任务栏）：`unminimize` + `set_focus`，不要多余的 `show`。
    Minimized,
    /// 正常可见：只补 `set_focus`。
    Visible,
    /// 已销毁（webview 不存在）：只 `show` 会空操作，必须重建窗口。
    Destroyed,
}

/// 唤醒动作。顺序即执行顺序，单测直接断言这张表。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WakeStep {
    Show,
    Unminimize,
    SetFocus,
    Recreate,
    Abort,
}

/// 由可观察状态推导动作序列。
///
/// - `quitting`：退出流程进行中，显示窗口没有意义（服务正在停），一律 Abort；
/// - `Destroyed`：走**本进程内重建窗口**，不是「第二个实例的单例重建」——单例只拦第二个进程，
///   对本进程内被销毁的 webview 无效，`show` 也只会静默失败；
/// - 其余按 Hidden / Minimized / Visible 三态给最小动作集。
fn wake_steps(phase: WindowPhase, quitting: bool) -> Vec<WakeStep> {
    if quitting {
        return vec![WakeStep::Abort];
    }
    match phase {
        WindowPhase::Destroyed => vec![WakeStep::Recreate],
        WindowPhase::Hidden => vec![WakeStep::Show, WakeStep::Unminimize, WakeStep::SetFocus],
        WindowPhase::Minimized => vec![WakeStep::Unminimize, WakeStep::SetFocus],
        WindowPhase::Visible => vec![WakeStep::SetFocus],
    }
}

fn window_phase(window: &WebviewWindow) -> WindowPhase {
    if window.is_minimized().unwrap_or(false) {
        WindowPhase::Minimized
    } else if window.is_visible().unwrap_or(false) {
        WindowPhase::Visible
    } else {
        WindowPhase::Hidden
    }
}

/// 唯一的唤醒入口：托盘左键、托盘菜单「显示」、第二实例启动三处都调它，
/// 避免「菜单一套逻辑、图标另一套逻辑」走偏。
fn wake_main_window(app: &AppHandle) {
    let quitting = app.state::<ShellState>().quitting.load(Ordering::SeqCst);
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        for step in wake_steps(WindowPhase::Destroyed, quitting) {
            if let WakeStep::Recreate = step {
                if let Err(error) = recreate_main_window(app) {
                    eprintln!("重建主窗口失败：{error}");
                }
            }
        }
        return;
    };
    for step in wake_steps(window_phase(&window), quitting) {
        match step {
            WakeStep::Show => {
                let _ = window.show();
            }
            WakeStep::Unminimize => {
                let _ = window.unminimize();
            }
            WakeStep::SetFocus => {
                let _ = window.set_focus();
            }
            WakeStep::Recreate | WakeStep::Abort => {}
        }
    }
    sync_task_widget_visibility(app);
}

/// 托盘「打开看板」：先复用唯一唤醒入口把窗口捞到前台，再把页面切回看板视图。
fn open_board(app: &AppHandle) {
    wake_main_window(app);
    ensure_board_view(app);
}

/// 把页面切回看板视图：复用 web 端 navStore 的持久化键（`agentboard.nav`，`{state:{view},version}`），
/// 只在当前视图不是 board 时改写并重载；已是 board 就不打扰（避免每次点菜单都打断页面状态）。
/// 只读/写 localStorage，不改 apps/web 代码、不加新的前后端契约；本地启动页没有该键，直接跳过。
const BOARD_VIEW_JS: &str = r#"(function(){try{var k='agentboard.nav';var raw=localStorage.getItem(k);if(!raw)return;var s=JSON.parse(raw);if(!s||typeof s!=='object')return;var st=s.state||{};if(st.view==='board')return;st.view='board';s.state=st;if(typeof s.version!=='number')s.version=0;localStorage.setItem(k,JSON.stringify(s));location.reload();}catch(e){}})()"#;

fn ensure_board_view(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.eval(BOARD_VIEW_JS);
    }
}

/// 「停止服务」菜单项文案与可用性：附着外部服务时置灰并写明原因（B11 口径：壳不停外部实例）。
fn service_menu_label(self_launched: Option<bool>) -> (&'static str, bool) {
    match self_launched {
        Some(true) => ("停止服务", true),
        Some(false) => ("停止服务（当前连接外部服务）", false),
        None => ("停止服务（服务未启动）", false),
    }
}

fn build_tray_menu(app: &AppHandle, self_launched: Option<bool>) -> tauri::Result<Menu<tauri::Wry>> {
    let open_item = MenuItem::with_id(app, "open-board", "打开看板", true, None::<&str>)?;
    let show_item = MenuItem::with_id(app, "show", "显示", true, None::<&str>)?;
    let (stop_text, stop_enabled) = service_menu_label(self_launched);
    let stop_item = MenuItem::with_id(app, "stop-service", stop_text, stop_enabled, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    Menu::with_items(app, &[&open_item, &show_item, &stop_item, &quit_item])
}

/// 当前服务归属：Some(true)=壳自拉，Some(false)=附着外部实例，None=服务未起来。
fn current_launch_state(app: &AppHandle) -> Option<bool> {
    let state = app.state::<ShellState>();
    let slot = state.server.lock().unwrap();
    slot.as_ref().map(|handle| handle.is_self_launched())
}

/// 启动结果 / 停服后刷新托盘菜单（「停止服务」的文案与可用性随归属变化）。
/// 菜单对象的创建/挂载统一回主线程做（启动线程与停服线程都会调用）。
fn refresh_tray_menu(app: &AppHandle) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let Some(tray) = handle.tray_by_id(TRAY_ID) else {
            return;
        };
        match build_tray_menu(&handle, current_launch_state(&handle)) {
            Ok(menu) => {
                let _ = tray.set_menu(Some(menu));
            }
            Err(error) => eprintln!("托盘菜单刷新失败：{error}"),
        }
    }) {
        eprintln!("托盘菜单刷新排队失败：{error}");
    }
}

/// 托盘「停止服务」：只停壳自己拉起的 server（附着态菜单已置灰，这里再兜底放回句柄、不动外部服务）。
/// 停完把窗口切回本地状态页并刷新菜单 —— 不白屏，也不出现「点了没反应」。
fn stop_service(app: &AppHandle) {
    let state = app.state::<ShellState>();
    let taken = {
        let mut slot = state.server.lock().unwrap();
        slot.take()
    };
    let Some(mut handle) = taken else {
        return;
    };
    if !handle.is_self_launched() {
        // 兜底：附着态本应被菜单置灰挡住；句柄放回，外部服务与它的锁都不碰。
        *state.server.lock().unwrap() = Some(handle);
        return;
    }
    let port = state.port;
    let app = app.clone();
    std::thread::spawn(move || {
        let outcome = handle.stop();
        diagnostics::info(format!("停服结果（托盘「停止服务」）：{outcome:?}"));
        // StopOutcome（D7）：停了子进程/接管者都算「停干净」；NothingToStop 走未完成文案（理论上到不了这里）。
        let stopped = !matches!(outcome, server_process::StopOutcome::NothingToStop);
        let message = if stopped {
            format!(
                "服务已停止（端口 {port}）：壳已终止自己拉起的 server，端口与 server.lock 已释放。\n重新启动：托盘「退出」后重新打开 AgentBoard。"
            )
        } else {
            format!(
                "服务已停止（端口 {port}）：子进程已退出，但收尾存在未完成项（详见日志）。\n重新启动：托盘「退出」后重新打开 AgentBoard。"
            )
        };
        {
            let state = app.state::<ShellState>();
            state.boot.boot_ok.store(false, Ordering::SeqCst);
            *state.boot.boot_error.lock().unwrap() = Some(message);
        }
        refresh_tray_menu(&app);
        // 切回本地状态页：销毁后重建（destroy 绕过「关窗=隐藏到托盘」的 CloseRequested）。
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let _ = window.destroy();
        }
        let mut last_error = String::new();
        for _ in 0..5 {
            match recreate_main_window(&app) {
                Ok(()) => return,
                Err(error) => {
                    last_error = error;
                    std::thread::sleep(std::time::Duration::from_millis(120));
                }
            }
        }
        eprintln!("停止服务后重建窗口失败：{last_error}");
    });
}

/// 窗口被销毁后的重建路径：同一进程内重新建 `main` 窗口。
/// 启动已成功则直接加载服务页（端口取 ShellState.port）；启动失败则回到本地页并复现同一错误文案；启动未完成则等启动线程落地。
fn recreate_main_window(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<ShellState>();
    state.boot.page_loaded.store(false, Ordering::SeqCst);
    state.dashboard_page_ready.store(false, Ordering::SeqCst);
    let url = if state.boot.boot_ok.load(Ordering::SeqCst) {
        WebviewUrl::External(
            server_process::base_url(state.port)
                .parse()
                .map_err(|error| format!("服务地址解析失败：{error}"))?,
        )
    } else {
        WebviewUrl::App("index.html".into())
    };
    let window = build_main_window(app, url, true).map_err(|error| error.to_string())?;
    if let Some(message) = state.boot.boot_error.lock().unwrap().clone() {
        let json = serde_json::to_string(&message).unwrap_or_else(|_| "\"\"".to_string());
        let _ = window.eval(&format!("window.__setShellError({json});"));
    }
    sync_task_widget_visibility(app);
    Ok(())
}

/// 窗口外观分叉（B06）：Windows 全自绘，macOS 原生红绿灯 overlay。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WindowChrome {
    /// 是否保留系统原生窗口装饰（标题栏 + 边框）。
    decorations: bool,
    /// 是否把标题栏设为 overlay（红绿灯浮在内容上、标题隐藏）；仅 macOS 生效。
    overlay_titlebar: bool,
}

/// 由目标平台推导窗口外观。抽成纯函数便于在 Windows 上断言 mac 分支的取值。
fn window_chrome(target_os: &str) -> WindowChrome {
    match target_os {
        // macOS：保留原生装饰，红绿灯悬浮左上角；页面自绘三键由注入的 nativeTitleBar 关闭。
        "macos" => WindowChrome {
            decorations: true,
            overlay_titlebar: true,
        },
        // Windows（及其它平台）：无边框 + 页面自绘 ─□×（WINTITLE-01 既有行为）。
        _ => WindowChrome {
            decorations: false,
            overlay_titlebar: false,
        },
    }
}

/// 页面侧读取的壳信息（`window.__AGENTBOARD_SHELL__`）。抽函数便于断言两平台取值。
fn shell_init_script(platform: &str, chrome: WindowChrome) -> String {
    format!(
        "window.__AGENTBOARD_SHELL__ = {{ platform: \"{platform}\", nativeTitleBar: {} }};",
        chrome.overlay_titlebar
    )
}

/// E4：菜单文案集中定义（本地化收尾）。抽成纯数据便于在 Windows 上单测，
/// 防止后续改菜单时把文案回退成英文或漏掉「服务」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MenuLabels {
    services: &'static str,
    hide_template: &'static str,
    hide_others: &'static str,
    show_all: &'static str,
    quit_template: &'static str,
    close_window: &'static str,
    undo: &'static str,
    redo: &'static str,
    cut: &'static str,
    copy: &'static str,
    paste: &'static str,
    select_all: &'static str,
    fullscreen: &'static str,
    minimize: &'static str,
    maximize: &'static str,
}

/// 菜单文案（简体中文，与页面 UI 语言一致；`{app}` 为应用名占位）。
fn menu_labels() -> MenuLabels {
    MenuLabels {
        services: "服务",
        hide_template: "隐藏 {app}",
        hide_others: "隐藏其他",
        show_all: "全部显示",
        quit_template: "退出 {app}",
        close_window: "关闭窗口",
        undo: "撤销",
        redo: "重做",
        cut: "剪切",
        copy: "复制",
        paste: "粘贴",
        select_all: "全选",
        fullscreen: "进入全屏",
        minimize: "最小化",
        maximize: "缩放",
    }
}

/// 把 `{app}` 占位替换为应用名。
fn fill_app(template: &str, app_name: &str) -> String {
    template.replace("{app}", app_name)
}

/// B05：macOS 应用菜单中文化（默认菜单 File/Edit/View/Window/Help 全英文）。
/// 结构对齐 Tauri `Menu::default` 的 mac 段（App/文件/编辑/显示/窗口/帮助），全部用 PredefinedMenuItem
/// 保留系统默认行为与快捷键，只改文案；「帮助」与官方默认同为空子菜单。
/// E4：「服务」子菜单只在 macOS 构造（系统服务是 App 菜单的 mac 惯例位置；Windows 无菜单栏、不构造该项），
/// 文案统一走 `menu_labels()`。
/// 菜单在所有平台构造（Windows 编译期即校验本函数），仅 macOS 挂为菜单栏应用菜单。
fn localized_app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let app_name = app.package_info().name.clone();
    let version = app.package_info().version.to_string();
    let labels = menu_labels();

    let about_item = PredefinedMenuItem::about(
        app,
        None,
        Some(AboutMetadata {
            name: Some(app_name.clone()),
            version: Some(version),
            ..Default::default()
        }),
    )?;
    let sep_about = PredefinedMenuItem::separator(app)?;
    // 服务子菜单由 AppKit 提供（mac 才有），Windows 上不构造。
    #[cfg(target_os = "macos")]
    let services_item = PredefinedMenuItem::services(app, Some(labels.services))?;
    #[cfg(target_os = "macos")]
    let sep_services = PredefinedMenuItem::separator(app)?;
    let hide_template = fill_app(labels.hide_template, &app_name);
    let hide_item = PredefinedMenuItem::hide(app, Some(&hide_template))?;
    let hide_others_item = PredefinedMenuItem::hide_others(app, Some(labels.hide_others))?;
    let show_all_item = PredefinedMenuItem::show_all(app, Some(labels.show_all))?;
    let sep_hide = PredefinedMenuItem::separator(app)?;
    let quit_template = fill_app(labels.quit_template, &app_name);
    let quit_item = PredefinedMenuItem::quit(app, Some(&quit_template))?;

    let mut app_items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&about_item, &sep_about];
    #[cfg(target_os = "macos")]
    {
        app_items.push(&services_item);
        app_items.push(&sep_services);
    }
    app_items.push(&hide_item);
    app_items.push(&hide_others_item);
    app_items.push(&show_all_item);
    app_items.push(&sep_hide);
    app_items.push(&quit_item);
    let app_submenu = Submenu::with_items(app, app_name.clone(), true, &app_items)?;
    let file_submenu = Submenu::with_items(
        app,
        "文件",
        true,
        &[&PredefinedMenuItem::close_window(app, Some(labels.close_window))?],
    )?;
    let edit_submenu = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(labels.undo))?,
            &PredefinedMenuItem::redo(app, Some(labels.redo))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(labels.cut))?,
            &PredefinedMenuItem::copy(app, Some(labels.copy))?,
            &PredefinedMenuItem::paste(app, Some(labels.paste))?,
            &PredefinedMenuItem::select_all(app, Some(labels.select_all))?,
        ],
    )?;
    let view_submenu = Submenu::with_items(
        app,
        "显示",
        true,
        &[&PredefinedMenuItem::fullscreen(app, Some(labels.fullscreen))?],
    )?;
    // 窗口/帮助子菜单必须用官方同款 id（WINDOW_SUBMENU_ID / HELP_SUBMENU_ID）：
    // macOS 挂菜单时 Tauri 按这两个 id 调 set_as_windows_menu_for_nsapp / set_as_help_menu_for_nsapp，
    // 换成自动 id 会导致「窗口」菜单失去系统自动窗口列表、「帮助」失去 NSApp 关联（丢系统默认项）。
    let window_submenu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "窗口",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(labels.minimize))?,
            &PredefinedMenuItem::maximize(app, Some(labels.maximize))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some(labels.close_window))?,
        ],
    )?;
    // 「帮助」与官方默认菜单一致：mac 上为空子菜单（占位保持五项齐全）。
    let help_submenu = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "帮助", true, &[])?;
    Menu::with_items(
        app,
        &[
            &app_submenu,
            &file_submenu,
            &edit_submenu,
            &view_submenu,
            &window_submenu,
            &help_submenu,
        ],
    )
}

/// B07：托盘图标字节按平台分流。Windows 沿用 tray.ico（HICON 多帧，按 DPI 缩放）；
/// macOS 用单色 Template PNG（黑 + alpha，icon_as_template 由系统按菜单栏深浅色自动反色），
/// 按 ScaleFactor 选 1x/@2x 贴物理像素。两侧签名一致，调用点在所有平台编译。
#[cfg(target_os = "macos")]
fn tray_icon_bytes(app: &AppHandle) -> &'static [u8] {
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    if scale >= 2.0 {
        include_bytes!("../icons/tray@2x.png")
    } else {
        include_bytes!("../icons/tray.png")
    }
}

#[cfg(not(target_os = "macos"))]
fn tray_icon_bytes(_app: &AppHandle) -> &'static [u8] {
    include_bytes!("../icons/tray.ico")
}

/// 编译期平台标识：前端顶栏据此决定形态（Windows 右侧三键 / macOS 左侧三圆点）。
///
/// 为什么由壳注入、不靠 UA 嗅探：
/// - wry 只在**显式** `with_user_agent` 时改 UA（Windows `SetUserAgent`、macOS `setCustomUserAgent`），
///   本项目没有设置，所以两边 UA 都是系统 WebView 默认值，**由系统版本决定**；
/// - macOS WKWebView 的 UA 虽通常含 `Macintosh; Intel Mac OS X`，但该串受系统与
///   `applicationNameForUserAgent` 影响，不是稳定契约；
/// - `cfg!(target_os)` 是编译期事实，零猜测。
///
/// 前端读取优先级：`window.__AB_PLATFORM_OVERRIDE__` → `userAgentData.platform` → UA 正则 → 兜底 windows。
/// 注入的就是第一优先级的那个值。
fn platform_id() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else {
        "windows"
    }
}

/// 注入脚本：在任何页面脚本执行前设置 `window.__AB_PLATFORM_OVERRIDE__`。
///
/// 用 initialization script 而不是 `eval`：后者要等页面加载完才能跑，前端首屏渲染时
/// 读到的仍是 `undefined`，会先按 UA 兜底渲染一次再跳变。初始化脚本在文档解析前执行，
/// 首屏即正确。
fn platform_init_script() -> String {
    format!(
        "Object.defineProperty(window, '__AB_PLATFORM_OVERRIDE__', {{ value: '{}', writable: false, configurable: false }});",
        platform_id()
    )
}

/// 建主窗口并挂关窗隐藏/页面加载回调；首次启动与重建共用，保证两条路径窗口行为一致。
fn build_main_window(
    app: &AppHandle,
    url: WebviewUrl,
    visible: bool,
) -> tauri::Result<WebviewWindow> {
    let chrome = window_chrome(std::env::consts::OS);
    // mut 只在 macOS 目标用到（下面 overlay 分支重绑 builder）；Windows 编译时该分支不编译。
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut builder = WebviewWindowBuilder::new(app, MAIN_WINDOW, url)
        .title("AgentBoard")
        .inner_size(1280.0, 860.0)
        .min_inner_size(900.0, 600.0)
        // B06：窗口外观按平台分叉——
        // Windows：去掉系统原生标题栏（`decorations(false)`，Borderless 不含 `Titled`，原生按钮不渲染），
        //          改由页面自绘（WindowTitleBar / 启动页 winbar），三键行为保持一致；
        // macOS：保留原生装饰并把标题栏设为 overlay（红绿灯浮在内容左上角、标题隐藏），
        //        页面侧据初始化脚本注入的 `nativeTitleBar` 隐藏自绘 ─□×，避免双份控件。
        .decorations(chrome.decorations)
        // 页面侧判断依据：由壳注入，不靠 UA 嗅探（WKWebView/WebView2 的 UA 会随系统版本漂移）。
        .initialization_script(shell_init_script(std::env::consts::OS, chrome))
        // D16：平台标识注入（`window.__AB_PLATFORM_OVERRIDE__`，页面 D15 平台分支的第一优先级）；
        // 首次创建与销毁后重建都走这里，两条路径一致。与 B06 的 `__AGENTBOARD_SHELL__` 并存：
        // `nativeTitleBar=true` 优先于平台分支（见 WindowTitleBar 两级判定）。
        .initialization_script(platform_init_script())
        .center()
        .visible(visible)
        .on_page_load(|webview, payload| {
            let handle = webview.app_handle().clone();
            let state = handle.state::<ShellState>();
            match payload.event() {
                tauri::webview::PageLoadEvent::Started => {
                    state.dashboard_page_ready.store(false, Ordering::SeqCst);
                }
                tauri::webview::PageLoadEvent::Finished => {
                    state.boot.page_loaded.store(true, Ordering::SeqCst);
                    apply_boot(&handle);
                    let dashboard_ready = is_dashboard_url(payload.url().as_str(), state.port);
                    state
                        .dashboard_page_ready
                        .store(dashboard_ready, Ordering::SeqCst);
                    if dashboard_ready {
                        dispatch_pending_decision_target(&handle);
                        dispatch_pending_issue_target(&handle);
                        dispatch_pending_daily_goal_calendar(&handle);
                    }
                }
            }
        });
    // overlay 标题栏 API 只在 macOS 目标上存在（tauri 源码用 cfg 门禁），其它平台不编译这段。
    #[cfg(target_os = "macos")]
    if chrome.overlay_titlebar {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }
    let window = builder.build()?;

    // 关窗 = 隐藏到托盘；服务继续跑（不触发退出）。
    let window_for_close = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = window_for_close.hide();
            sync_task_widget_visibility(window_for_close.app_handle());
        }
        WindowEvent::Resized(_) | WindowEvent::Focused(_) => {
            sync_task_widget_visibility(window_for_close.app_handle());
        }
        _ => {}
    });

    Ok(window)
}

fn task_widget_work_area(monitor: &Monitor) -> TaskWidgetWorkArea {
    let area = monitor.work_area();
    TaskWidgetWorkArea {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
        scale_factor: monitor.scale_factor(),
    }
}

fn task_widget_fit_area(
    area: TaskWidgetWorkArea,
    outer_size: PhysicalSize<u32>,
    inner_size: PhysicalSize<u32>,
) -> TaskWidgetWorkArea {
    TaskWidgetWorkArea {
        width: area
            .width
            .saturating_sub(outer_size.width.saturating_sub(inner_size.width)),
        height: area
            .height
            .saturating_sub(outer_size.height.saturating_sub(inner_size.height)),
        ..area
    }
}

fn capture_task_widget_geometry(window: &WebviewWindow) -> Option<TaskWidgetGeometry> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let area = task_widget_work_area(&monitor);
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let scale_factor = area.scale_factor.max(0.1);
    Some(TaskWidgetGeometry {
        monitor_name: monitor.name().cloned(),
        x: (position.x - area.x) as f64 / scale_factor,
        y: (position.y - area.y) as f64 / scale_factor,
        width: size.width as f64 / scale_factor,
        height: size.height as f64 / scale_factor,
    })
}

fn save_task_widget_geometry(app: &AppHandle, window: &WebviewWindow) {
    let state = app.state::<ShellState>();
    let Some(geometry) = capture_task_widget_geometry(window) else {
        return;
    };
    state
        .task_widget
        .preferences
        .lock()
        .unwrap()
        .geometry = Some(geometry);
    persist_task_widget_preferences(app);
}

fn restore_task_widget_geometry(
    window: &WebviewWindow,
    preferences: &TaskWidgetPreferences,
) -> Result<(), String> {
    let Some(saved) = preferences.geometry.as_ref() else {
        return Ok(());
    };
    let monitors = window
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let matching = saved.monitor_name.as_ref().and_then(|saved_name| {
        monitors
            .iter()
            .find(|monitor| monitor.name() == Some(saved_name))
            .cloned()
    });
    let primary = window
        .primary_monitor()
        .map_err(|error| error.to_string())?;
    let monitor = matching
        .or(primary)
        .or_else(|| monitors.into_iter().next())
        .ok_or_else(|| "没有可用显示器".to_string())?;
    let area = task_widget_fit_area(
        task_widget_work_area(&monitor),
        window.outer_size().map_err(|error| error.to_string())?,
        window.inner_size().map_err(|error| error.to_string())?,
    );
    let geometry = TaskWidgetGeometry {
        width: TASK_WIDGET_RING_SIZE,
        height: TASK_WIDGET_RING_SIZE,
        ..saved.clone()
    };
    let (position, size) = fit_task_widget_geometry(&geometry, area);
    window
        .set_size(size)
        .map_err(|error| error.to_string())?;
    window
        .set_position(position)
        .map_err(|error| error.to_string())
}

fn set_task_widget_geometry(
    window: &WebviewWindow,
    geometry: &TaskWidgetGeometry,
) -> Result<(), String> {
    let monitor = window
        .current_monitor()
        .map_err(|error| error.to_string())?
        .or(window
            .primary_monitor()
            .map_err(|error| error.to_string())?)
        .ok_or_else(|| "没有可用显示器".to_string())?;
    let area = task_widget_fit_area(
        task_widget_work_area(&monitor),
        window.outer_size().map_err(|error| error.to_string())?,
        window.inner_size().map_err(|error| error.to_string())?,
    );
    let (position, size) = fit_task_widget_geometry(geometry, area);
    if window.outer_position().map_err(|error| error.to_string())? != position {
        window.set_position(position).map_err(|error| error.to_string())?;
    }
    if window.inner_size().map_err(|error| error.to_string())? != size {
        window.set_size(size).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn build_task_widget_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let state = app.state::<ShellState>();
    let preferences = task_widget_preferences(app);
    let url = format!("{}/task-widget", server_process::base_url(state.port));
    let window = WebviewWindowBuilder::new(
        app,
        TASK_WIDGET_WINDOW,
        WebviewUrl::External(
            tauri::Url::parse(&url).map_err(|error| format!("任务浮窗 URL 无效：{error}"))?,
        ),
    )
    .title("AgentBoard 任务浮窗")
    .inner_size(TASK_WIDGET_RING_SIZE, TASK_WIDGET_RING_SIZE)
    .initialization_script("window.__AB_TASK_WIDGET_COMPACT__ = true;")
    .transparent(true)
    .decorations(false)
    // 收起态是 28px 圆环：保留系统阴影会露出外层圆角矩形
    .shadow(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(true)
    .focused(false)
    .always_on_top(true)
    .center()
    .visible(false)
    .build()
    .map_err(|error| format!("创建任务浮窗失败：{error}"))?;
    restore_task_widget_geometry(&window, &preferences)?;

    let app_for_events = app.clone();
    let window_for_events = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) => {
            save_task_widget_geometry(&app_for_events, &window_for_events);
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
        }
        _ => {}
    });
    Ok(window)
}

/// 浮窗显隐判定（纯函数，便于单测）。
/// 番茄钟模式：无视主窗状态一律显示；非番茄钟模式：沿用原规则，仅主窗不可见或最小化时显示。
fn task_widget_visible(
    boot_ok: bool,
    quitting: bool,
    pomodoro_active: bool,
    main_visible: bool,
    main_minimized: bool,
) -> bool {
    boot_ok && !quitting && (pomodoro_active || !main_visible || main_minimized)
}

fn should_show_task_widget(app: &AppHandle) -> bool {
    let state = app.state::<ShellState>();
    let (visible, minimized) = match app.get_webview_window(MAIN_WINDOW) {
        Some(main) => (
            main.is_visible().unwrap_or(false),
            main.is_minimized().unwrap_or(false),
        ),
        // 主窗不存在（重建中）：映射为「可见」，非番茄钟模式因此不显示浮窗，与旧行为一致。
        None => (true, false),
    };
    task_widget_visible(
        state.boot.boot_ok.load(Ordering::SeqCst),
        state.quitting.load(Ordering::SeqCst),
        state.pomodoro_active.load(Ordering::SeqCst),
        visible,
        minimized,
    )
}

fn sync_task_widget_visibility(app: &AppHandle) {
    if !cfg!(target_os = "windows") {
        return;
    }
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        let show = should_show_task_widget(&app);
        if let Some(window) = app.get_webview_window(TASK_WIDGET_WINDOW) {
            if show && !window.is_visible().unwrap_or(false) {
                let _ = window.set_focusable(false);
                let _ = window.show();
                let _ = window.set_focusable(true);
            } else if !show && window.is_visible().unwrap_or(false) {
                let _ = window.hide();
                let _ = window.eval("window.dispatchEvent(new Event('agentboard:task-widget-hidden'));");
            }
        } else if show {
            // WebView2 creation must run outside the window event callback.
            std::thread::spawn(move || {
                let state = app.state::<ShellState>();
                let _creation = state.task_widget.creation.lock().expect("task widget creation lock");
                if app.get_webview_window(TASK_WIDGET_WINDOW).is_none() && should_show_task_widget(&app) {
                    match build_task_widget_window(&app) {
                        Ok(_) => sync_task_widget_visibility(&app),
                        Err(error) => diagnostics::error(error),
                    }
                }
            });
        }
    });
}

#[tauri::command]
fn set_pomodoro_active(app: AppHandle, active: bool) -> Result<(), String> {
    app.state::<ShellState>()
        .pomodoro_active
        .store(active, Ordering::SeqCst);
    sync_task_widget_visibility(&app);
    Ok(())
}

#[tauri::command]
fn set_widget_compact(
    app: AppHandle,
    window: WebviewWindow,
    compact: bool,
    height: Option<u32>,
    pill_width: Option<u32>,
) -> Result<(), String> {
    if window.label() != TASK_WIDGET_WINDOW || !cfg!(target_os = "windows") {
        return Err("只能调整 Windows 任务浮窗的尺寸".to_string());
    }
    let mut geometry = capture_task_widget_geometry(&window)
        .ok_or_else(|| "任务浮窗当前位置不可用".to_string())?;
    let store = &app.state::<ShellState>().task_widget;
    if compact {
        // 卡 254d1479：展开时贴边会被夹紧移位，收起必须按展开前的位置还原，否则圆环会漂走。
        if let Some(anchor) = store.compact_anchor.lock().unwrap().take() {
            restore_ring_geometry(&mut geometry, &anchor);
        }
        geometry.width = clamp_pill_width(pill_width).unwrap_or(TASK_WIDGET_RING_SIZE);
        geometry.height = TASK_WIDGET_PILL_HEIGHT;
    } else {
        let mut anchor = store.compact_anchor.lock().unwrap();
        if anchor.is_none() {
            *anchor = Some(TaskWidgetAnchor {
                monitor_name: geometry.monitor_name.clone(),
                x: geometry.x,
                y: geometry.y,
                width: geometry.width,
            });
        }
        geometry.width = TASK_WIDGET_EXPANDED_WIDTH;
        geometry.height = f64::from(height.unwrap_or(420)).clamp(1.0, TASK_WIDGET_MAX_HEIGHT);
    }
    set_task_widget_geometry(&window, &geometry)
}

/// 胶囊宽度夹紧到 [132, 240]；未传宽度返回 None，由调用方回落到圆环尺寸。
fn clamp_pill_width(width: Option<u32>) -> Option<f64> {
    width.map(|w| f64::from(w).clamp(TASK_WIDGET_PILL_MIN_WIDTH, TASK_WIDGET_PILL_MAX_WIDTH))
}

/// 卡 254d1479：把展开态几何还原成展开前的位置与宽度（圆环或胶囊）。
fn restore_ring_geometry(geometry: &mut TaskWidgetGeometry, anchor: &TaskWidgetAnchor) {
    geometry.x = anchor.x;
    geometry.y = anchor.y;
    geometry.width = anchor.width.max(TASK_WIDGET_RING_SIZE).min(TASK_WIDGET_PILL_MAX_WIDTH);
    geometry.height = TASK_WIDGET_RING_SIZE;
    if anchor.monitor_name.is_some() {
        geometry.monitor_name = anchor.monitor_name.clone();
    }
}

#[tauri::command]
fn open_widget_issue(
    app: AppHandle,
    workspace_id: String,
    issue_id: String,
) -> Result<(), String> {
    if workspace_id.trim().is_empty() || issue_id.trim().is_empty() {
        return Err("workspaceId 和 issueId 不能为空".to_string());
    }
    open_issue_notification_target(
        &app,
        IssueTarget {
            workspace_id,
            issue_id,
        },
    );
    Ok(())
}

/// 浮窗共享面板日历入口：唤醒主窗口并进入 `/daily-goal/calendar`（不 reload、不丢未提交输入）。
/// 无参数目标；页面未就绪时意图留在 pending 槽，ready 后消费（幂等）。
#[tauri::command]
fn open_widget_daily_goal_calendar(app: AppHandle) -> Result<(), String> {
    open_daily_goal_calendar_target(&app);
    Ok(())
}

/// 验收辅助参数：`--quit-after-ms <n>` 或 `--quit-after-ms=<n>`；默认不启用。
fn auto_quit_after_ms() -> Option<u64> {
    arg_value("--quit-after-ms").and_then(|value| value.parse::<u64>().ok())
}

/// 验收辅助参数：`--probe-tray-ms <n>`（隐藏后走托盘唤醒路径并记录窗口状态）、`--probe-out <path>`。
/// 不启用时完全不参与运行；启用时只影响验证流程，不改变托盘/窗口语义。
fn auto_probe_tray_ms() -> Option<u64> {
    arg_value("--probe-tray-ms").and_then(|value| value.parse::<u64>().ok())
}

/// 验收辅助参数：`--probe-capture-ms <n>`（启动 n 毫秒后直接调 capture::start，与 alt+t 回调同一入口）。
/// 用于无 GUI 输入注入权限的环境验证冻结层全链路；不启用时完全不参与运行。
fn auto_probe_capture_ms() -> Option<u64> {
    arg_value("--probe-capture-ms")
        .and_then(|value| value.parse::<u64>().ok())
}

/// `--flag` 形式的开关参数是否存在（不带值）。
fn has_flag(name: &str) -> bool {
    std::env::args().skip(1).any(|arg| arg == name)
}

/// 读取 `--name value` 或 `--name=value` 形式的参数值。
fn arg_value(name: &str) -> Option<String> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == name {
            return args.next();
        }
        if let Some(value) = arg.strip_prefix(&format!("{name}=")) {
            return Some(value.to_string());
        }
    }
    None
}

/// 记录主窗口的可观察状态；`exists=false` 表示 webview 已被销毁。
fn window_snapshot(app: &AppHandle) -> serde_json::Value {
    match app.get_webview_window(MAIN_WINDOW) {
        Some(window) => serde_json::json!({
            "exists": true,
            "visible": window.is_visible().unwrap_or(false),
            "minimized": window.is_minimized().unwrap_or(false),
            "focused": window.is_focused().unwrap_or(false),
        }),
        None => serde_json::json!({
            "exists": false,
            "visible": false,
            "minimized": false,
            "focused": false,
        }),
    }
}

/// 验收探针：等窗口就绪 → 隐藏 → 走与托盘左键完全相同的 `wake_main_window` → 落盘三段状态后退出。
fn run_tray_probe(app: AppHandle, delay_ms: u64, out_path: std::path::PathBuf) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        let before = window_snapshot(&app);
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let _ = window.hide();
            sync_task_widget_visibility(&app);
        }
        std::thread::sleep(std::time::Duration::from_millis(400));
        let hidden = window_snapshot(&app);
        wake_main_window(&app);
        std::thread::sleep(std::time::Duration::from_millis(800));
        let after = window_snapshot(&app);
        let report = serde_json::json!({
            "before": before,
            "hidden": hidden,
            "after_wake": after,
        });
        match std::fs::write(&out_path, serde_json::to_string_pretty(&report).unwrap_or_default()) {
            Ok(()) => eprintln!("托盘探针结果已写入 {}", out_path.display()),
            Err(error) => eprintln!("托盘探针结果写入失败：{error}"),
        }
        shutdown(&app);
        wait_boot_settled(&app);
        app.exit(0);
    });
}

/// 探针辅助：执行脚本（eval 不返回 JS 值），探针脚本自行把结果写进 URL 查询串。
fn eval_probe_script(window: &WebviewWindow, script: &str) {
    let _ = window.eval(script);
}

/// 探针辅助：读 webview 里探针脚本经 `history.replaceState` 写进 URL 的键值对。
/// WebView2 不把 document.title 同步到窗口标题（HWND），故不用 title 通道；
/// replaceState 不重载文档，读到注入标记本身即证明「文档未 reload」。
fn read_probe_query(window: &WebviewWindow) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    if let Ok(url) = window.url() {
        if let Some(query) = url.query() {
            for pair in query.split('&') {
                if let Some((key, value)) = pair.split_once('=') {
                    out.insert(key.to_string(), value.to_string());
                }
            }
        }
    }
    out
}

/// 浮窗日历入口的真实桌面探针（RULE-3 验收证据）。
/// 四场景依次走真实 IPC：invoke 由 task-widget 浮窗 webview 的 `__TAURI_INTERNALS__`
/// 发起（真实 command 注册 + ACL 白名单路径），投递目标是主窗 webview 的 eval 脚本：
///  1) 主窗隐藏 → 唤醒/聚焦 + URL /daily-goal/calendar + 未提交输入标记保留；
///  2) 主窗最小化 → 解除最小化/聚焦 + 同上；
///  3) 主页面未就绪 → pending 意图保留在 Rust 槽，恢复 ready 后走生产 dispatch 消费；
///  4) 重复 invoke → URL 稳定、输入保留（不 reload、不重复导航）。
/// 每个场景断言结果写入 out_path JSON；全部通过 exit 0，任一失败 exit 1。
fn run_daily_goal_calendar_probe(app: AppHandle, delay_ms: u64, out_path: std::path::PathBuf) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        let report = daily_goal_calendar_probe_scenarios(&app);
        let passed = report
            .get("scenarios")
            .and_then(|scenarios| scenarios.as_object())
            .is_some_and(|scenarios| {
                scenarios.values().all(|result| result.get("passed").is_some_and(|p| p.as_bool().unwrap_or(false)))
            });
        match std::fs::write(&out_path, serde_json::to_string_pretty(&report).unwrap_or_default()) {
            Ok(()) => eprintln!("日历入口探针结果已写入 {}", out_path.display()),
            Err(error) => eprintln!("日历入口探针结果写入失败：{error}"),
        }
        if !passed {
            eprintln!("日历入口探针存在失败场景，详见 {}", out_path.display());
        }
        shutdown(&app);
        wait_boot_settled(&app);
        app.exit(if passed { 0 } else { 1 });
    });
}

/// 探针场景集合（同进程内顺序执行；AppHandle 在线程间安全共享）。
fn daily_goal_calendar_probe_scenarios(app: &AppHandle) -> serde_json::Value {
    let mut scenarios = serde_json::Map::new();
    let Some(main) = app.get_webview_window(MAIN_WINDOW) else {
        return serde_json::json!({ "scenarios": { "fatal": { "passed": false, "error": "main window missing" } } });
    };

    // 读主窗探针状态：URL（Rust 侧 url()，replaceState 之前读）+ 输入标记 + pending 槽。
    fn read_state(main: &WebviewWindow) -> serde_json::Value {
        let url = main.url().map(|u| u.path().to_string()).unwrap_or_default();
        eval_probe_script(
            main,
            "history.replaceState({},'',location.pathname+'?probe='+(window.__PROBE_INPUT__||'__NONE__')+'&pending='+(window.__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__?'true':'false'));",
        );
        std::thread::sleep(std::time::Duration::from_millis(100));
        let query = read_probe_query(main);
        serde_json::json!({
            "url": url,
            "input": query.get("probe").cloned().unwrap_or_else(|| "__NONE__".to_string()),
            "pending": query.get("pending").cloned().unwrap_or_else(|| "false".to_string()),
        })
    }

    // 注入「未提交输入」标记（跨场景验证文档未 reload：reload 会丢 window 属性）。
    let _ = main.eval("window.__PROBE_INPUT__='draft-1';");

    // 场景 1：主窗隐藏。
    let hidden = {
        let _ = main.hide();
        std::thread::sleep(std::time::Duration::from_millis(400));
        window_snapshot(app)
    };
    let invoke1 = invoke_calendar_and_settle(app);
    let state1 = read_state(&main);
    let passed1 = state1["url"].as_str().is_some_and(|u| u == DAILY_GOAL_CALENDAR_PATH)
        && state1["input"].as_str().is_some_and(|i| i == "draft-1")
        && state1["pending"].as_str() == Some("false")
        && hidden["visible"] == serde_json::json!(false)
        && invoke1["visible"] == serde_json::json!(true)
        && invoke1["focused"] == serde_json::json!(true);
    scenarios.insert(
        "hidden".into(),
        serde_json::json!({ "passed": passed1, "before": hidden, "after": invoke1, "state": state1 }),
    );

    // 场景 2：主窗最小化。
    let minimized = {
        let _ = main.minimize();
        std::thread::sleep(std::time::Duration::from_millis(400));
        window_snapshot(app)
    };
    let invoke2 = invoke_calendar_and_settle(app);
    let state2 = read_state(&main);
    let passed2 = state2["url"].as_str().is_some_and(|u| u == DAILY_GOAL_CALENDAR_PATH)
        && state2["input"].as_str().is_some_and(|i| i == "draft-1")
        && state2["pending"].as_str() == Some("false")
        && minimized["minimized"] == serde_json::json!(true)
        && invoke2["minimized"] == serde_json::json!(false)
        && invoke2["focused"] == serde_json::json!(true);
    scenarios.insert(
        "minimized".into(),
        serde_json::json!({ "passed": passed2, "before": minimized, "after": invoke2, "state": state2 }),
    );

    // 场景 3：主页面未就绪 → 意图保留 → ready 后消费。
    let page_not_ready = {
        app.state::<ShellState>()
            .dashboard_page_ready
            .store(false, Ordering::SeqCst);
        let widget = match wait_widget_window(app) {
            Some(widget) => widget,
            None => {
                scenarios.insert(
                    "page_not_ready".into(),
                    serde_json::json!({ "passed": false, "error": "task-widget window missing" }),
                );
                return serde_json::json!({ "scenarios": scenarios });
            }
        };
        let invoke_result = eval_invoke_widget_command(&widget);
        std::thread::sleep(std::time::Duration::from_millis(400));
        let preserved = *app
            .state::<ShellState>()
            .pending_daily_goal_calendar
            .lock()
            .unwrap();
        // 恢复 ready，走 PageLoad Finished 使用的同一生产入口。
        app.state::<ShellState>()
            .dashboard_page_ready
            .store(true, Ordering::SeqCst);
        dispatch_pending_daily_goal_calendar(app);
        std::thread::sleep(std::time::Duration::from_millis(600));
        let consumed = *app
            .state::<ShellState>()
            .pending_daily_goal_calendar
            .lock()
            .unwrap();
        let state = read_state(&main);
        serde_json::json!({
            "passed": preserved.is_some() && consumed.is_none() && invoke_result
                && state["url"].as_str().is_some_and(|u| u == DAILY_GOAL_CALENDAR_PATH)
                && state["input"].as_str().is_some_and(|i| i == "draft-1")
                && state["pending"].as_str() == Some("false"),
            "pending_preserved": preserved.is_some(),
            "pending_consumed_after_ready": consumed.is_none(),
            "invoke_ok": invoke_result,
            "state": state,
        })
    };
    scenarios.insert("page_not_ready".into(), page_not_ready);

    // 场景 4：重复 invoke 幂等（URL 稳定、不 reload）。
    invoke_calendar_and_settle(app);
    let state4 = read_state(&main);
    let passed4 = state4["url"].as_str().is_some_and(|u| u == DAILY_GOAL_CALENDAR_PATH)
        && state4["input"].as_str().is_some_and(|i| i == "draft-1")
        && state4["pending"].as_str() == Some("false");
    scenarios.insert(
        "repeated".into(),
        serde_json::json!({ "passed": passed4, "state": state4 }),
    );

    serde_json::json!({ "scenarios": scenarios })
}

/// 探针辅助：从浮窗 webview 走真实 IPC 发起 command，等待页面消费后返回主窗快照。
fn invoke_calendar_and_settle(app: &AppHandle) -> serde_json::Value {
    let widget = match wait_widget_window(app) {
        Some(widget) => widget,
        None => return window_snapshot(app),
    };
    eval_invoke_widget_command(&widget);
    std::thread::sleep(std::time::Duration::from_millis(900));
    window_snapshot(app)
}

/// 探针辅助：轮询 task-widget 浮窗窗口出现（主窗隐藏/最小化后由壳创建）。
fn wait_widget_window(app: &AppHandle) -> Option<WebviewWindow> {
    for _ in 0..50 {
        if let Some(widget) = app.get_webview_window(TASK_WIDGET_WINDOW) {
            return Some(widget);
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    None
}

/// 探针辅助：在浮窗 webview 里发起真实 IPC command（`__TAURI_INTERNALS__` 通道，
/// 覆盖 command 注册 + task-widget capability ACL），返回 invoke 是否成功。
/// 结果经 replaceState 写进 URL 查询串供轮询（成功 resolve 值为空串，ACL 拒绝带 ERR: 前缀）。
fn eval_invoke_widget_command(widget: &WebviewWindow) -> bool {
    eval_probe_script(
        widget,
        "window.__PROBE_INVOKE__=undefined;history.replaceState({},'',location.pathname+'?inv=wait');(async()=>{try{await window.__TAURI_INTERNALS__.invoke('open_widget_daily_goal_calendar');history.replaceState({},'',location.pathname+'?inv=ok');}catch(error){window.__PROBE_INVOKE__='ERR:'+error;history.replaceState({},'',location.pathname+'?inv=err:'+encodeURIComponent(String(error)));}})();",
    );
    for _ in 0..100 {
        if let Some(inv) = read_probe_query(widget).get("inv") {
            return inv == "ok";
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    false
}

fn main() {
    let builder = tauri::Builder::default()
        // 单例必须最先注册：第二个实例在插件初始化阶段就退出，不会进入 setup（也就不会拉起第二个 server）。
        // macOS 预留（DESKTOP-3）：同一插件在 mac 上同样可用，无需平台私有实现。
        //
        // 【硬约束·禁止启用 semver feature（D7-4）】
        // 插件在 Windows 上用命名互斥体实现，当前名字是 `{identifier}-sim`
        // （见 tauri-plugin-single-instance 的 platform_impl/windows.rs:90）。
        //
        // 一旦为此插件启用 `semver` feature，名字会插入 semver 兼容串（windows.rs:82-86）：
        //   `{identifier}_{semver_compat_string}-sim`
        // 其中 semver_compat_string 只保留主/次版本（semver_compat.rs）：
        //   1.x.y → "1_x_x"，0.2.x → "0_2_x"，0.0.z → "0_0_z"（含预发布则整串替换下划线）。
        // 后果：**次版本不同即互斥失效** —— 例如 0.1.0 与 0.2.0 会各自成功创建一个实例，
        // 绕过「共用 %APPDATA%\AgentBoard 与 server.lock」的保护 → 同库双写 + 端口冲突。
        // 数据损坏风险，绝不可开。
        // 若将来确实需要多版本并存，必须同时隔离 APPDATA（或 AGENTBOARD_DB）、端口与互斥体名，
        // 那是产品决策而非改一行 feature。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // 第二实例：不新建窗口，只把已有窗口唤到前台（与托盘/菜单同一函数）。
            // 再给一句说明：便携包与安装版共用 identifier 与数据目录，用户可能以为自己点开了另一份。
            wake_main_window(app);
            notify_user(
                app,
                "AgentBoard 已在运行",
                "已切换到正在运行的窗口（便携包与安装版共用同一份数据）",
            );
        }))
        // DEC-7：系统通知插件。Tauri v2 的插件必须在 builder 上注册，仅给 capabilities 权限不够；
        // 权限范围见 capabilities/decision-notifications.json（只覆盖 main 窗口与 127.0.0.1:8787）。
        .plugin(tauri_plugin_notification::init())
        // capture-1/2 / 57b5f320 / d14ac627 / 58d053db：全局热键插件。截图（alt+t）、新建任务
        // （alt+n）与唤起看板（alt+b）都在 setup 里注册，回调按归一化比较分流；其余按键走截屏覆盖层。
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        if same_shortcut(shortcut, &new_issue_shortcut::load()) {
                            diagnostics::info(format!("new-issue 热键触发：{shortcut}"));
                            dispatch_new_issue(app);
                        } else if same_shortcut(shortcut, &board_shortcut::load()) {
                            diagnostics::info(format!("board 热键触发：{shortcut}"));
                            open_board(app);
                        } else if let Some(action) = app_shortcut::match_action(shortcut) {
                            // 3cbba66f：带修饰键的应用组合键（窗口非前置时也走这里）
                            diagnostics::info(format!("应用组合键触发：{shortcut} → {action}"));
                            app_shortcut::dispatch(app, &action);
                        } else {
                            diagnostics::info(format!("capture 热键触发：{shortcut}"));
                            capture::start(app);
                        }
                    }
                })
                .build(),
        )
        // DESKTOP-AUTOSTART：自启状态读写命令（设置页调用）。
        // 这里只负责把命令挂进 handler；本应用定义了 capability（ACL manifest），应用自定义命令
        // 默认被拒（实测「autostart_status not allowed. Plugin not found」），放行靠
        // permissions/autostart.toml 生成 allow-* 并在 capabilities 里引用。
        // 不引入 tauri-plugin-autostart：它另建注册入口，与 CLI 不是同一入口。
        .invoke_handler(tauri::generate_handler![
            autostart::autostart_status,
            autostart::autostart_set,
            open_widget_issue,
            open_widget_daily_goal_calendar,
            set_widget_compact,
            set_pomodoro_active,
            open_new_issue_window,
            close_new_issue_window,
            capture::capture_start,
            capture::capture_selection,
            capture::capture_region,
            capture::capture_set_region,
            capture::capture_show_form,
            capture::capture_close,
            capture_shortcut::capture_get_shortcut,
            capture_shortcut::capture_set_shortcut,
            new_issue_shortcut::new_issue_get_shortcut,
            new_issue_shortcut::new_issue_set_shortcut,
            board_shortcut::board_get_shortcut,
            board_shortcut::board_set_shortcut,
            // 3cbba66f：带修饰键的应用组合键同步为壳侧全局热键（窗口非前置也能唤起）。
            app_shortcut::app_shortcuts_sync,
            // capture-5：浮窗探活 OCR 引擎，available=false 时禁用识别入口。
            ocr::ocr_available,
            // e05c2e90：浮窗挂载后取走建窗竞态期间缓存的 OCR 结果。
            ocr::capture_ocr_replay
        ])
        .setup(|app| {
            // D14：先初始化日志，后面的启动序列才有地方落盘。
            let config_dir = server_process::config_dir_for_logs();
            diagnostics::init(&config_dir);
            let task_widget =
                TaskWidgetStore::load(config_dir.join(TASK_WIDGET_STATE_FILE));

            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .map(|d| d.display().to_string())
                .unwrap_or_else(|| "(unknown)".to_string());
            let layout = server_process::describe_layout();
            diagnostics::info(format!(
                "==== 启动 mode={} platform={} version={} ====",
                if cfg!(debug_assertions) { "dev" } else { "packaged" },
                platform_id(),
                app.package_info().version
            ));
            diagnostics::info(format!("exe_dir={exe_dir}"));
            diagnostics::info(format!("config_dir={}", config_dir.display()));
            diagnostics::info(format!("日志={}", diagnostics::log_path(&config_dir).display()));
            diagnostics::info(format!("layout={layout}"));
            // 前端平台判定应与壳一致：记下注入值，验收可直接比对。
            diagnostics::info(format!(
                "platform_override={}（initialization_script 注入 window.__AB_PLATFORM_OVERRIDE__）",
                platform_id()
            ));

            app.manage(ShellState {
                boot: BootState {
                    page_loaded: AtomicBool::new(false),
                    outcome: Mutex::new(None),
                    boot_ok: AtomicBool::new(false),
                    boot_error: Mutex::new(None),
                    settled: AtomicBool::new(false),
                },
                server: Mutex::new(None),
                dashboard_page_ready: AtomicBool::new(false),
                pending_decision_target: Mutex::new(None),
                pending_issue_target: Mutex::new(None),
                pending_daily_goal_calendar: Mutex::new(None),
                new_issue_creating: Mutex::new(()),
                quitting: AtomicBool::new(false),
                // CR-6：启动时解析一次端口；探活/导航/重建窗口统一取这里，不再硬编码 8787。
                port: server_process::resolve_port(),
                // DESKTOP-AUTOSTART：登录自启拉起的实例只驻留托盘，不抢前台。
                autostart: has_flag("--autostart"),
                pomodoro_active: AtomicBool::new(false),
                task_widget,
            });
            register_decision_notification_actions(app.handle());
            let port = app.state::<ShellState>().port;
            diagnostics::info(format!(
                "port={port}（来源 {}）",
                if server_process::port_from_config() { "config.json" } else { "默认 8787（config.json 缺失/非法）" }
            ));

            // B05：macOS 应用菜单中文化。所有平台都构造（Windows 编译期校验），
            // 仅 mac 挂为菜单栏应用菜单；Windows 无菜单栏，构造后丢弃不挂（行为不变）。
            let app_menu = localized_app_menu(app.handle())?;
            #[cfg(target_os = "macos")]
            app.set_menu(app_menu)?;
            #[cfg(not(target_os = "macos"))]
            drop(app_menu);

            // 托盘菜单：「打开看板 / 显示 / 停止服务 / 退出」。开机自启不进托盘（自启由设置页 UI 卡负责）。
            // 「停止服务」的文案与可用性随服务归属变化：启动结果落地后由 refresh_tray_menu 重建一次菜单。
            let menu = build_tray_menu(app.handle(), None)?;
            // 托盘图标按平台分流（B07）：
            // - Windows 沿用 icons/tray.ico（16/20/24/32/40/48/64 多帧，专为小尺寸重绘的看板剪影；HICON 按位深+面积取帧），
            //   不再拿 1024×1024 的应用图标当托盘图（那在小尺寸缩放后细节全糊）。
            // - macOS 菜单栏惯例是单色 Template Image（黑 + alpha）：配合 icon_as_template 由系统按菜单栏深浅色自动反色，
            //   彩色 ico 在 mac 菜单栏会被压到极小且与菜单栏前景色无关，几乎不可见（本卡现象）。
            //   按 ScaleFactor 选 tray.png（1x=16px）/ tray@2x.png（2x=32px）；tray-icon 恒把托盘高度归一到 18pt，
            //   两档贴物理像素（18/36px）避免 1x 资产在 retina 上放大发糊。
            let tray_icon = tauri::image::Image::from_bytes(tray_icon_bytes(app.handle()))?;
            let tray = TrayIconBuilder::with_id(TRAY_ID)
                .icon(tray_icon)
                // B07：mac 上作为 Template Image 渲染（自动适配深浅色菜单栏）；其它平台该开关无效。
                .icon_as_template(cfg!(target_os = "macos"))
                // 中文 tooltip：Windows 溢出区里 UIA 的 Name 直接取它（此前为空，读屏/自动化都认不出这个图标）。
                .tooltip("AgentBoard 任务看板")
                .menu(&menu)
                // 左键不再弹菜单：左键 = 显示并聚焦窗口；右键仍是菜单。
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open-board" => open_board(app),
                    "show" => wake_main_window(app),
                    "stop-service" => stop_service(app),
                    "quit" => {
                        let handle = app.clone();
                        // 停服可能等待数秒：放到后台线程，避免冻结托盘/窗口事件循环。
                        std::thread::spawn(move || {
                            shutdown(&handle);
                            wait_boot_settled(&handle);
                            handle.exit(0);
                        });
                    }
                    _ => {}
                })
                // 左键单击（Windows 会同时发 Down/Up，只取 Up，避免一次点击触发两遍）。
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        wake_main_window(tray.app_handle());
                    }
                })
                .build(app)?;
            // 托盘句柄必须活到进程结束（TrayIcon 被 drop 会移除托盘），故意不释放。
            std::mem::forget(tray);

            // 窗口：先本地启动页（隐藏显示），健康检查通过后再导航到服务页（CR-6：端口读 config.json）。
            build_main_window(app.handle(), WebviewUrl::App("index.html".into()), false)?;

            start_server(app.handle().clone());

            // capture-2：截屏会话状态（冻结位图 + 建窗锁）。
            app.manage(capture::CaptureState::default());

            // capture-1：OCR 基础设施可用性日志（只记录，不识别）。
            diagnostics::info(format!(
                "capture OCR available={} max_dim={}",
                native_ocr::is_available(),
                native_ocr::max_image_dimension()
            ));
            // capture-1 / 57b5f320：注册用户配置的截图热键（默认 alt+t）。失败不致命，
            // 热键被其他进程占用时壳其余功能照常；设置页可重新绑定。
            {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                let shortcut = capture_shortcut::load();
                if let Err(error) = app.global_shortcut().register(shortcut.as_str()) {
                    diagnostics::warn(format!("capture 注册快捷键 {shortcut} 失败：{error}"));
                }
            }
            {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                let shortcut = new_issue_shortcut::load();
                if let Err(error) = app.global_shortcut().register(shortcut.as_str()) {
                    diagnostics::warn(format!("new-issue 注册快捷键 {shortcut} 失败：{error}"));
                }
            }
            // 卡 58d053db：唤起看板热键（默认 alt+b）。失败不致命，设置页可重新绑定。
            {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                let shortcut = board_shortcut::load();
                if let Err(error) = app.global_shortcut().register(shortcut.as_str()) {
                    diagnostics::warn(format!("board 注册快捷键 {shortcut} 失败：{error}"));
                }
            }

            // E1：Dock 角标轮询（仅 mac 起线程）：服务未就绪时线程内部自行退避重试。
            spawn_dock_badge_poller(app.handle().clone());

            // E2：系统通知（Windows 通知中心 / macOS 通知中心）：卡进入待验收 /
            // 待决策进入宽限时弹系统通知。
            app.manage(NotifiedSet::default());
            spawn_notification_poller(app.handle().clone());

            // 验收辅助（默认不启用）：无 GUI 抓屏权限时，用 `--quit-after-ms <n>` 定时触发
            // 与托盘「退出」完全相同的 shutdown + exit 路径，便于自动化验证「退出后进程消失、锁释放、端口关闭」。
            // 该参数只影响触发时机，不改变停服语义；不带参数时行为与正常托盘退出一致。
            if let Some(delay_ms) = auto_quit_after_ms() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                    shutdown(&handle);
                    wait_boot_settled(&handle);
                    handle.exit(0);
                });
            }

            // 验收辅助（默认不启用）：无 GUI 抓屏权限时，用它把「隐藏 → 托盘唤醒」走一遍并落盘窗口状态。
            if let Some(delay_ms) = auto_probe_tray_ms() {
                let out_path = arg_value("--probe-out")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| std::path::PathBuf::from("tray-probe.json"));
                run_tray_probe(app.handle().clone(), delay_ms, out_path);
            }

            // 验收辅助（默认不启用）：浮窗日历入口真实桌面探针（IPC 发起 + 四场景断言落盘后退出）。
            if let Some(delay_ms) = arg_value("--probe-daily-goal-calendar-ms")
                .and_then(|value| value.parse::<u64>().ok())
            {
                let out_path = arg_value("--probe-out")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| std::path::PathBuf::from("daily-goal-calendar-probe.json"));
                run_daily_goal_calendar_probe(app.handle().clone(), delay_ms, out_path);
            }

            // 验收辅助（默认不启用）：无 GUI 输入注入权限时，定时直接调 capture::start
            // （与 alt+t 回调同一入口），验证冻结层全链路。不带参数时行为与正常热键触发一致。
            if let Some(delay_ms) = auto_probe_capture_ms() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                    diagnostics::info("capture 探针触发（--probe-capture-ms，与热键同一入口）");
                    capture::start(&handle);
                });
            }

            // 验收辅助（默认不启用）：`--probe-capture-pick <WxH[@x,y]>` 在截屏覆盖层就绪后
            // 模拟一次选区确认（走与鼠标拖框相同的 finish），验证裁切 → PNG → 浮窗显示。
            // 坐标默认 (100,100)；OCR 对照用例需要把选区对准已知文本区域。
            if let Some(size) = arg_value("--probe-capture-pick") {
                let (size, origin) = match size.split_once('@') {
                    Some((size, origin)) => (size, Some(origin)),
                    None => (size.as_str(), None),
                };
                let parsed = size
                    .split_once('x')
                    .and_then(|(w, h)| Some((w.parse::<i32>().ok()?, h.parse::<i32>().ok()?)));
                let origin = origin
                    .and_then(|o| o.split_once(','))
                    .and_then(|(x, y)| Some((x.trim().parse::<i32>().ok()?, y.trim().parse::<i32>().ok()?)))
                    .unwrap_or((100, 100));
                match parsed {
                    Some((w, h)) => {
                        if let Some(delay_ms) = auto_probe_capture_ms() {
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_millis(delay_ms + 1500));
                                capture::probe_pick(origin.0, origin.1, w, h);
                            });
                        }
                    }
                    None => diagnostics::warn("--probe-capture-pick 需要 WxH 或 WxH@x,y 形式，例如 400x300@100,100"),
                }
            }

            // 验收辅助（默认不启用）：`--probe-cancel-ms <n>` 启动 n ms 后调 capture_cancel
            // （与 Esc 同一入口），验证清理路径。本环境 SendInput/SendKeys 被拒，无法注入 GUI 按键。
            if let Some(delay_ms) = arg_value("--probe-cancel-ms").and_then(|v| v.parse::<u64>().ok())
            {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                    diagnostics::info("capture 探针取消（--probe-cancel-ms，与 Esc 同一入口）");
                    capture::teardown();
                });
            }

            // 验收辅助（默认不启用）：`--probe-repeat-capture <n>` 在 12s 后连按 n 次
            // capture::start（间隔 300ms），验证 creating 锁 + teardown 不叠加窗口。
            if let Some(count) =
                arg_value("--probe-repeat-capture").and_then(|v| v.parse::<u32>().ok())
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(12000));
                    for i in 0..count {
                        diagnostics::info(format!("capture 探针连按 {}/{}", i + 1, count));
                        capture::start(&handle);
                        std::thread::sleep(std::time::Duration::from_millis(300));
                    }
                });
            }

            Ok(())
        });

    builder
        .build(tauri::generate_context!())
        .expect("构建 AgentBoard 桌面壳失败")
        .run(|app, event| {
            // 兜底：任何非托盘路径导致的退出，也先停服再走。
            //
            // 【硬约束·不要删这次调用（D7-4）】托盘「退出」路径是先 `shutdown` 再 `app.exit(0)`，
            // 后者会在这里再触发一次 `shutdown`。看着像重复，实际必须保留：
            //   - 托盘路径：第一次已经 `server.take()` 拿走句柄并停服，第二次 `take()` 得到 None，
            //     不会重复 kill，也不会重复弹「正在停止服务…」（有 `has_server` 判据）；
            //   - 非托盘路径（系统关机、会话结束、外部要求退出）：只有这一次调用能停服，
            //     删掉就会留下孤儿 node 进程与陈旧 server.lock。
            if let RunEvent::Exit = event {
                if let Some(window) = app.get_webview_window(TASK_WIDGET_WINDOW) {
                    save_task_widget_geometry(app, &window);
                }
                shutdown(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{
        fit_task_widget_geometry, new_issue_steps, open_decision_count, platform_id,
        platform_init_script, poll_until, review_issue_count, same_shortcut, service_menu_label,
        shell_init_script, task_widget_fit_area, wake_steps, window_chrome, NewIssueStep,
        NewIssueWindowPhase, NewIssueRequest, new_issue_url, restore_ring_geometry, TaskWidgetAnchor,
        TaskWidgetGeometry, TaskWidgetWorkArea, WakeStep, WindowPhase,
        BOARD_VIEW_JS, TASK_WIDGET_EXPANDED_WIDTH, TASK_WIDGET_RING_SIZE,
        clamp_pill_width, task_widget_visible, TASK_WIDGET_PILL_MAX_WIDTH, TASK_WIDGET_PILL_MIN_WIDTH,
    };

    /// 卡 6338c169 属性回归：new-issue 浮窗动作表的三条不变量，对全部
    /// phase × quitting 组合穷举（2×3=6 域全覆盖，等价属性测试的穷举域）：
    /// 1) quitting ⇒ 只有 Abort（退出中不开窗不聚焦）；
    /// 2) 窗口已存在（Hidden/Visible）⇒ 序列绝不含 Create（保未提交草稿）；
    /// 3) 非 quitting ⇒ 序列必以 SetFocus 或 Create 收尾（热键必有可感知结果）。
    #[test]
    fn new_issue_steps_properties_hold_for_all_phases() {
        for quitting in [false, true] {
            for phase in [
                NewIssueWindowPhase::Absent,
                NewIssueWindowPhase::Hidden,
                NewIssueWindowPhase::Visible,
            ] {
                let steps = new_issue_steps(phase, quitting);
                if quitting {
                    assert_eq!(steps, vec![NewIssueStep::Abort], "quitting must abort: {phase:?}");
                    continue;
                }
                if phase != NewIssueWindowPhase::Absent {
                    assert!(
                        !steps.contains(&NewIssueStep::Create),
                        "existing window must never be recreated (draft loss): {phase:?}"
                    );
                }
                assert!(
                    matches!(steps.last(), Some(NewIssueStep::SetFocus) | Some(NewIssueStep::Create)),
                    "hotkey must end with a perceivable result: {phase:?} -> {steps:?}"
                );
            }
        }
    }

    #[test]
    fn new_issue_context_roundtrips_special_characters() {
        for text in ["", "plain", "父任务 + 空格 /?&=#%", "emoji🧭\nline"] {
            for mode in [None, Some("manual"), Some("smart")] {
                let request = NewIssueRequest {
                    workspace_id: Some(text.into()), parent_issue_id: Some(text.into()),
                    parent_issue_title: Some(text.into()), mode: mode.map(str::to_string), allow_dispatch: true,
                };
                let url = new_issue_url("http://127.0.0.1:8787", &request).unwrap();
                assert_eq!(url.path(), "/new-issue");
                let pairs: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
                for field in ["workspace", "parent", "parentTitle"] { assert_eq!(pairs.get(field).map(String::as_str), Some(text)); }
                assert_eq!(pairs.get("mode").map(String::as_str), if mode == Some("smart") { Some("smart") } else { None });
                assert_eq!(pairs.get("dispatch").map(String::as_str), Some("true"));
            }
        }
    }

    /// 卡 6338c169 回归锚点：可见态只聚焦（连按热键不重建、不清空、不重复 show）。
    #[test]
    fn new_issue_visible_window_only_focuses() {
        assert_eq!(
            new_issue_steps(NewIssueWindowPhase::Visible, false),
            vec![NewIssueStep::SetFocus]
        );
        assert_eq!(
            new_issue_steps(NewIssueWindowPhase::Hidden, false),
            vec![NewIssueStep::Show, NewIssueStep::Unminimize, NewIssueStep::SetFocus]
        );
        assert_eq!(
            new_issue_steps(NewIssueWindowPhase::Absent, false),
            vec![NewIssueStep::Create]
        );
    }

    #[test]
    fn same_shortcut_matches_saved_and_display_forms() {
        let alt_n: super::Shortcut = "alt+n".parse().unwrap();
        assert!(same_shortcut(&alt_n, "alt+n"));
        assert!(same_shortcut(&alt_n, " Alt + N "));
        assert!(same_shortcut(&alt_n, "alt+KeyN"));
        assert!(!same_shortcut(&alt_n, "alt+t"));
        assert!(!same_shortcut(&alt_n, "alt+shift+n"));
        assert!(!same_shortcut(&alt_n, "not-a-hotkey"));

        let ctrl_shift_k: super::Shortcut = "control+shift+k".parse().unwrap();
        assert!(same_shortcut(&ctrl_shift_k, "Ctrl + Shift + K"));
        assert!(!same_shortcut(&ctrl_shift_k, "shift+k"));
    }

    #[test]
    fn stop_service_item_is_enabled_only_for_self_launched_server() {
        // 托盘「停止服务」：自拉可停；附着外部实例置灰并写明原因；服务未起来也置灰。
        assert_eq!(service_menu_label(Some(true)), ("停止服务", true));
        assert_eq!(
            service_menu_label(Some(false)),
            ("停止服务（当前连接外部服务）", false)
        );
        assert_eq!(
            service_menu_label(None),
            ("停止服务（服务未启动）", false)
        );
    }

    #[test]
    fn board_view_script_targets_persisted_nav_key() {
        // 「打开看板」只改 navStore 持久化键（apps/web 源码里的 NAV_STORAGE_KEY）并重载，不引入新契约。
        assert!(BOARD_VIEW_JS.contains("agentboard.nav"));
        assert!(BOARD_VIEW_JS.contains("st.view='board'"));
        assert!(BOARD_VIEW_JS.contains("location.reload()"));
    }

    #[test]
    fn task_widget_geometry_scales_and_stays_inside_monitor_work_area() {
        let geometry = TaskWidgetGeometry {
            monitor_name: Some("secondary".to_string()),
            x: 10_000.0,
            y: -20.0,
            width: 400.0,
            height: 500.0,
        };
        let (position, size) = fit_task_widget_geometry(
            &geometry,
            TaskWidgetWorkArea {
                x: -1920,
                y: 0,
                width: 1920,
                height: 1080,
                scale_factor: 1.5,
            },
        );

        assert_eq!((position.x, position.y), (-600, 0));
        assert_eq!((size.width, size.height), (600, 750));
    }

    #[test]
    fn task_widget_geometry_keeps_outer_frame_inside_work_area() {
        let work_area = TaskWidgetWorkArea {
            x: 0,
            y: 0,
            width: 2560,
            height: 1504,
            scale_factor: 2.0,
        };
        let fit_area = task_widget_fit_area(
            work_area,
            tauri::PhysicalSize::new(786, 855),
            tauri::PhysicalSize::new(760, 840),
        );
        let geometry = TaskWidgetGeometry {
            monitor_name: None,
            x: 10_000.0,
            y: 10_000.0,
            width: 380.0,
            height: 420.0,
        };
        let (position, size) = fit_task_widget_geometry(&geometry, fit_area);

        assert_eq!((position.x, position.y), (1774, 649));
        assert_eq!((size.width, size.height), (760, 840));
        assert_eq!(position.x as u32 + 786, work_area.width);
        assert_eq!(position.y as u32 + 855, work_area.height);
    }

    #[test]
    fn task_widget_ring_returns_to_its_place_after_edge_expansion() {
        // 卡 254d1479：圆环贴右下角时展开会被夹紧左移，收起必须回到原位置。
        let area = TaskWidgetWorkArea {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            scale_factor: 1.0,
        };
        let ring = TaskWidgetGeometry {
            monitor_name: Some("primary".to_string()),
            x: 1880.0,
            y: 1040.0,
            width: TASK_WIDGET_RING_SIZE,
            height: TASK_WIDGET_RING_SIZE,
        };
        let (ring_position, ring_size) = fit_task_widget_geometry(&ring, area);
        assert_eq!((ring_position.x, ring_position.y), (1880, 1040));
        assert_eq!((ring_size.width, ring_size.height), (28, 28));

        let mut expanded = ring.clone();
        expanded.width = TASK_WIDGET_EXPANDED_WIDTH;
        expanded.height = 420.0;
        let (expanded_position, _) = fit_task_widget_geometry(&expanded, area);
        assert!(
            expanded_position.x < ring_position.x,
            "贴边展开应先被夹紧移入工作区"
        );

        let anchor = TaskWidgetAnchor {
            monitor_name: ring.monitor_name.clone(),
            x: ring.x,
            y: ring.y,
            width: ring.width,
        };
        restore_ring_geometry(&mut expanded, &anchor);
        let (restored_position, restored_size) = fit_task_widget_geometry(&expanded, area);
        assert_eq!(
            (restored_position.x, restored_position.y),
            (ring_position.x, ring_position.y)
        );
        assert_eq!((restored_size.width, restored_size.height), (28, 28));
        assert_eq!(expanded.monitor_name.as_deref(), Some("primary"));
    }

    /// 卡 7645a45d R1：显隐判定真值表（全 32 组合），含「主窗不存在」映射 (visible=true, minimized=false)。
    #[test]
    fn pomodoro_r1_task_widget_visible_truth_table() {
        for boot_ok in [false, true] {
            for quitting in [false, true] {
                for pomodoro_active in [false, true] {
                    for main_visible in [false, true] {
                        for main_minimized in [false, true] {
                            let expected =
                                boot_ok && !quitting && (pomodoro_active || !main_visible || main_minimized);
                            assert_eq!(
                                task_widget_visible(
                                    boot_ok,
                                    quitting,
                                    pomodoro_active,
                                    main_visible,
                                    main_minimized
                                ),
                                expected,
                                "boot_ok={boot_ok} quitting={quitting} pomodoro={pomodoro_active} visible={main_visible} minimized={main_minimized}"
                            );
                        }
                    }
                }
            }
        }
        // 主窗不存在（重建中）映射为「可见」：非番茄钟模式因此不显示浮窗，与旧规则一致。
        assert!(!task_widget_visible(true, false, false, true, false));
        // 非番茄钟模式旧行为保留：主窗隐藏或最小化时显示。
        assert!(task_widget_visible(true, false, false, false, false));
        assert!(task_widget_visible(true, false, false, true, true));
    }

    /// R2：番茄钟模式且主窗可见 → 显示（旧逻辑为不显示）。
    #[test]
    fn pomodoro_r2_active_shows_widget_while_main_visible() {
        assert!(task_widget_visible(true, false, true, true, false));
        assert!(!task_widget_visible(true, false, false, true, false));
    }

    /// R3：番茄钟模式但启动未完成 → 不显示。
    #[test]
    fn pomodoro_r3_active_never_shows_before_boot_ok() {
        assert!(!task_widget_visible(false, false, true, true, false));
        assert!(!task_widget_visible(false, false, true, false, true));
    }

    /// R4：番茄钟模式但退出中 → 不显示。
    #[test]
    fn pomodoro_r4_active_never_shows_while_quitting() {
        assert!(!task_widget_visible(true, true, true, true, false));
        assert!(!task_widget_visible(true, true, true, false, true));
    }

    /// R5：胶囊宽度夹紧到 [132, 240]；未传宽度返回 None，由调用方回落到圆环尺寸。
    #[test]
    fn pomodoro_r5_clamp_pill_width() {
        assert_eq!(clamp_pill_width(Some(100)), Some(TASK_WIDGET_PILL_MIN_WIDTH));
        assert_eq!(clamp_pill_width(Some(180)), Some(180.0));
        assert_eq!(clamp_pill_width(Some(400)), Some(TASK_WIDGET_PILL_MAX_WIDTH));
        assert_eq!(clamp_pill_width(Some(132)), Some(132.0));
        assert_eq!(clamp_pill_width(Some(240)), Some(240.0));
        assert_eq!(clamp_pill_width(None), None);
    }

    /// R6：收起还原按展开前宽度：胶囊 200 → 200x28，圆环 28 → 28x28。
    #[test]
    fn pomodoro_r6_restore_ring_geometry_keeps_anchor_width() {
        let anchor = |width: f64| TaskWidgetAnchor {
            monitor_name: Some("primary".to_string()),
            x: 100.0,
            y: 200.0,
            width,
        };
        let mut geometry = TaskWidgetGeometry {
            monitor_name: None,
            x: 0.0,
            y: 0.0,
            width: TASK_WIDGET_EXPANDED_WIDTH,
            height: 420.0,
        };
        restore_ring_geometry(&mut geometry, &anchor(200.0));
        assert_eq!((geometry.width, geometry.height), (200.0, 28.0));
        assert_eq!((geometry.x, geometry.y), (100.0, 200.0));

        let mut ring_geometry = geometry.clone();
        restore_ring_geometry(&mut ring_geometry, &anchor(TASK_WIDGET_RING_SIZE));
        assert_eq!((ring_geometry.width, ring_geometry.height), (28.0, 28.0));
    }

    #[test]
    fn poll_until_returns_immediately_when_already_settled() {
        // 063c0ca5：启动已落地时必须立刻返回，不能等满上限（旧实现恒等 70s 的回归防线）。
        let started = std::time::Instant::now();
        let deadline = started + std::time::Duration::from_secs(10);
        assert!(poll_until(deadline, || true));
        assert!(started.elapsed() < std::time::Duration::from_millis(500));
    }

    #[test]
    fn poll_until_times_out_when_never_settled() {
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(50);
        assert!(!poll_until(deadline, || false));
    }

    // ---- D16：平台标识注入 ----

    #[test]
    fn platform_id_matches_target_os() {
        // 编译期事实：Windows 构建必须是 "windows"，macOS 构建必须是 "macos"。
        // 同一份断言在两种目标上都成立（条件断言）。
        #[cfg(target_os = "windows")]
        assert_eq!(platform_id(), "windows");
        #[cfg(target_os = "macos")]
        assert_eq!(platform_id(), "macos");
        // 值域受限：前端只认这两个字符串
        assert!(matches!(platform_id(), "windows" | "macos"));
    }

    #[test]
    fn init_script_sets_override_with_platform_value() {
        let script = platform_init_script();
        // 必须设置前端读的那个键，且值等于 platform_id()
        assert!(
            script.contains("__AB_PLATFORM_OVERRIDE__"),
            "脚本应设置 __AB_PLATFORM_OVERRIDE__，实际 {script}"
        );
        assert!(
            script.contains(&format!("'{}'", platform_id())),
            "脚本值应与 platform_id() 一致，实际 {script}"
        );
        // 只读 + 不可配置：防止页面脚本改掉壳注入的事实
        assert!(script.contains("writable: false"), "实际 {script}");
        assert!(script.contains("configurable: false"), "实际 {script}");
    }

    #[test]
    fn init_script_is_valid_js_shape() {
        // 只做形态断言：单行、以分号结尾、无换行（避免 Tauri 注入时被截断）
        let script = platform_init_script();
        assert!(!script.contains('\n'), "注入脚本不应含换行");
        assert!(script.trim_end().ends_with(';'), "应以分号结尾，实际 {script}");
        assert!(script.starts_with("Object.defineProperty("), "实际 {script}");
    }

    #[test]
    fn hidden_window_shows_unminimizes_and_focuses() {
        assert_eq!(
            wake_steps(WindowPhase::Hidden, false),
            vec![WakeStep::Show, WakeStep::Unminimize, WakeStep::SetFocus]
        );
    }

    #[test]
    fn minimized_window_does_not_call_show() {
        assert_eq!(
            wake_steps(WindowPhase::Minimized, false),
            vec![WakeStep::Unminimize, WakeStep::SetFocus]
        );
    }

    #[test]
    fn visible_window_only_refocuses() {
        assert_eq!(
            wake_steps(WindowPhase::Visible, false),
            vec![WakeStep::SetFocus]
        );
    }

    #[test]
    fn destroyed_window_recreates_instead_of_show() {
        let steps = wake_steps(WindowPhase::Destroyed, false);
        assert_eq!(steps, vec![WakeStep::Recreate]);
        assert!(!steps.contains(&WakeStep::Show));
    }

    #[test]
    fn quitting_aborts_for_every_phase() {
        for phase in [
            WindowPhase::Hidden,
            WindowPhase::Minimized,
            WindowPhase::Visible,
            WindowPhase::Destroyed,
        ] {
            assert_eq!(wake_steps(phase, true), vec![WakeStep::Abort]);
        }
    }

    /// 卡 58d053db 属性回归：唤起看板热键复用 wake_steps + ensure_board_view，
    /// 对全部 phase 穷举断言「非 quitting 必有可感知结果（Recreate 或 SetFocus 收尾）」——
    /// 热键按下后主窗必然到前台（四态全覆盖），且 Destroyed 走重建而非空 show。
    #[test]
    fn board_hotkey_wake_reaches_foreground_for_all_phases() {
        for phase in [
            WindowPhase::Hidden,
            WindowPhase::Minimized,
            WindowPhase::Visible,
            WindowPhase::Destroyed,
        ] {
            let steps = wake_steps(phase, false);
            assert!(
                matches!(steps.last(), Some(WakeStep::SetFocus) | Some(WakeStep::Recreate)),
                "board hotkey must bring window to foreground: {phase:?} -> {steps:?}"
            );
            if phase == WindowPhase::Destroyed {
                assert!(!steps.contains(&WakeStep::Show), "destroyed must recreate, not show");
            }
        }
    }

    /// 卡 58d053db：三个全局热键默认值互不冲突（分流按 same_shortcut 精确比较）。
    #[test]
    fn global_hotkey_defaults_are_distinct() {
        let defaults = [
            super::capture_shortcut::DEFAULT_SHORTCUT,
            super::new_issue_shortcut::DEFAULT_SHORTCUT,
            super::board_shortcut::DEFAULT_SHORTCUT,
        ];
        for (i, a) in defaults.iter().enumerate() {
            for b in &defaults[i + 1..] {
                let pa: super::Shortcut = a.parse().unwrap();
                assert!(!super::same_shortcut(&pa, b), "{a} conflicts with {b}");
            }
        }
    }

    #[test]
    fn macos_keeps_native_traffic_lights() {
        let chrome = window_chrome("macos");
        assert!(chrome.decorations, "macOS 必须保留原生装饰才有红绿灯");
        assert!(chrome.overlay_titlebar, "macOS 标题栏应为 overlay");
    }

    #[test]
    fn windows_keeps_self_drawn_titlebar() {
        let chrome = window_chrome("windows");
        assert!(!chrome.decorations, "Windows 保持无边框自绘标题栏");
        assert!(!chrome.overlay_titlebar);
    }

    #[test]
    fn init_script_exposes_native_titlebar_flag() {
        let mac = shell_init_script("macos", window_chrome("macos"));
        assert!(mac.contains("platform: \"macos\""), "{mac}");
        assert!(mac.contains("nativeTitleBar: true"), "{mac}");
        let win = shell_init_script("windows", window_chrome("windows"));
        assert!(win.contains("nativeTitleBar: false"), "{win}");
    }

    /// E4：菜单文案必须保持中文且包含「服务」；`{app}` 占位要能替换成应用名。
    #[test]
    fn menu_labels_stay_localized_and_include_services() {
        let labels = super::menu_labels();
        assert_eq!(labels.services, "服务");
        assert_eq!(super::fill_app(labels.hide_template, "AgentBoard"), "隐藏 AgentBoard");
        assert_eq!(super::fill_app(labels.quit_template, "AgentBoard"), "退出 AgentBoard");
        let all = [
            ("services", labels.services),
            ("hide_others", labels.hide_others),
            ("show_all", labels.show_all),
            ("close_window", labels.close_window),
            ("undo", labels.undo),
            ("redo", labels.redo),
            ("cut", labels.cut),
            ("copy", labels.copy),
            ("paste", labels.paste),
            ("select_all", labels.select_all),
            ("fullscreen", labels.fullscreen),
            ("minimize", labels.minimize),
            ("maximize", labels.maximize),
        ];
        for (name, value) in all {
            assert!(!value.is_empty(), "{name} 不能为空");
            assert!(
                value.chars().any(|c| c as u32 > 0x2E80),
                "{name} 必须是中文：{value}"
            );
        }
    }

    #[test]
    fn dock_badge_counts_review_issues_from_fields_status_array() {
        let issues = serde_json::json!([
            { "status": "待验收" },
            { "status": "已关闭" },
            { "status": "待验收" },
            { "status": "进行中" },
            { "status": "待规划" }
        ]);
        assert_eq!(review_issue_count(&issues), Some(2));
        assert_eq!(review_issue_count(&serde_json::json!([])), Some(0));
        // 非 JSON 数组（接口形态变化）→ None：本轮不更新角标
        assert_eq!(review_issue_count(&serde_json::json!({ "items": [] })), None);
    }

    #[test]
    fn dock_badge_reads_open_decisions_from_counts() {
        let decisions = serde_json::json!({
            "decisions": [],
            "counts": { "grace": 1, "open": 3, "stale_open": 0, "answered_recent": 0 }
        });
        assert_eq!(open_decision_count(&decisions), Some(3));
        assert_eq!(
            open_decision_count(&serde_json::json!({ "decisions": [] })),
            None
        );
    }

    /// E1 取数链路对账（只读 GET，依赖本机 8787 看板服务在跑；CI/无服务环境跳过：
    /// `cargo test -- --ignored` 显式执行）。与 `kb stats --workspace <id>` 的待验收 +
    /// `kb decisions --state open` 条数同源，数字一致（角标为全部工作区之和）。
    #[test]
    #[ignore = "依赖本机 8787 看板服务（只读 GET）"]
    fn dock_badge_count_against_live_server() {
        let count = super::dock_badge_count(8787);
        assert!(count.is_some(), "取数失败：workspaces/issues/decisions 任一请求未通过");
        assert!(count.unwrap() >= 0);
    }

    #[test]
    fn notification_first_round_seeds_baseline_without_events() {
        let notified = super::NotifiedSet::default();
        let target = super::DecisionTarget {
            workspace_id: "workspace-1".into(),
            decision_id: "dec-1".into(),
        };
        let events = super::diff_notification_events(
            &notified,
            vec![super::ReviewNotification {
                target: super::IssueTarget {
                    workspace_id: "workspace-1".into(),
                    issue_id: "card-1".into(),
                },
                title: "存量卡".into(),
            }],
            vec![super::GraceNotification {
                target: target.clone(),
                question: "存量决策？".into(),
            }],
        );
        assert!(events.reviews.is_empty() && events.graces.is_empty());
        assert!(notified.seeded.load(std::sync::atomic::Ordering::SeqCst));
        // 同一批再次差分：已入基线，不重复弹
        let again = super::diff_notification_events(
            &notified,
            vec![super::ReviewNotification {
                target: super::IssueTarget {
                    workspace_id: "workspace-1".into(),
                    issue_id: "card-1".into(),
                },
                title: "存量卡".into(),
            }],
            vec![super::GraceNotification {
                target,
                question: "存量决策？".into(),
            }],
        );
        assert!(again.reviews.is_empty() && again.graces.is_empty());
    }

    #[test]
    fn notification_new_ids_appear_once_and_grace_question_truncates() {
        let notified = super::NotifiedSet::default();
        super::diff_notification_events(&notified, vec![], vec![]); // 建基线
        let long_question = "问".repeat(120);
        let new_review = super::ReviewNotification {
            target: super::IssueTarget {
                workspace_id: "workspace-1".into(),
                issue_id: "card-2".into(),
            },
            title: "新完成的卡".into(),
        };
        let events = super::diff_notification_events(
            &notified,
            vec![new_review.clone()],
            vec![
                super::GraceNotification {
                    target: super::DecisionTarget {
                        workspace_id: "workspace-1".into(),
                        decision_id: "dec-2".into(),
                    },
                    question: long_question.clone(),
                },
                super::GraceNotification {
                    target: super::DecisionTarget {
                        workspace_id: "workspace-1".into(),
                        decision_id: "dec-3".into(),
                    },
                    question: "另一条待决策".into(),
                },
            ],
        );
        // G3：review 事件携带可跳转的 IssueTarget，而不只是标题。
        assert_eq!(events.reviews.len(), 1);
        assert_eq!(events.reviews[0].title, "新完成的卡");
        assert_eq!(events.reviews[0].target.issue_id, "card-2");
        assert_eq!(events.reviews[0].target.workspace_id, "workspace-1");
        assert_eq!(events.graces.len(), 2);
        assert_eq!(events.graces[0].question.chars().count(), 80);
        assert_eq!(events.graces[0].target.decision_id, "dec-2");
        assert_eq!(events.graces[1].question, "另一条待决策");
        assert_eq!(events.graces[1].target.decision_id, "dec-3");
        // 重复出现同一 id：不再弹
        let repeat = super::diff_notification_events(
            &notified,
            vec![new_review],
            vec![super::GraceNotification {
                target: super::DecisionTarget {
                    workspace_id: "workspace-1".into(),
                    decision_id: "dec-2".into(),
                },
                question: long_question.clone(),
            }],
        );
        assert!(repeat.reviews.is_empty() && repeat.graces.is_empty());

        // 同一决策 ID 在不同工作区仍是两个独立通知目标。
        let other_workspace = super::diff_notification_events(
            &notified,
            vec![],
            vec![super::GraceNotification {
                target: super::DecisionTarget {
                    workspace_id: "workspace-2".into(),
                    decision_id: "dec-2".into(),
                },
                question: long_question,
            }],
        );
        assert_eq!(other_workspace.graces.len(), 1);
        assert_eq!(other_workspace.graces[0].target.workspace_id, "workspace-2");
    }

    #[test]
    fn decision_notification_action_requires_tap_and_valid_target() {
        let target = super::DecisionTarget {
            workspace_id: "workspace-1".into(),
            decision_id: "decision-1".into(),
        };
        let notification_extra = serde_json::json!({
            super::DECISION_TARGET_EXTRA: target,
            "other": "ignored"
        });
        let target_extra = notification_extra.get(super::DECISION_TARGET_EXTRA);
        assert_eq!(
            super::decision_target_for_action("tap", target_extra),
            Some(super::DecisionTarget {
                workspace_id: "workspace-1".into(),
                decision_id: "decision-1".into(),
            })
        );
        assert_eq!(super::decision_target_for_action("dismiss", target_extra), None);
        assert_eq!(super::decision_target_for_action("tap", None), None);
        assert_eq!(
            super::decision_target_for_action("tap", Some(&serde_json::json!({
                "workspaceId": "workspace-1"
            }))),
            None
        );
        assert_eq!(
            super::decision_target_for_action("tap", Some(&serde_json::json!({
                "workspaceId": " ", "decisionId": "decision-1"
            }))),
            None
        );
    }

    #[test]
    fn decision_notification_script_serializes_target_as_data() {
        let target = super::DecisionTarget {
            workspace_id: "ws');window.alert(1);//".into(),
            decision_id: "decision-\"quoted\"".into(),
        };
        let script = super::decision_target_script(&target).unwrap();
        let payload = serde_json::to_string(&target).unwrap();
        let payload_start = script.len() - payload.len() - 3;
        assert_eq!(&script[payload_start..], format!("({payload});"));
        assert!(script.contains(super::PENDING_DECISION_TARGET));
        assert!(script.contains(super::DECISION_TARGET_EVENT));
        assert!(!script[..payload_start].contains("window.alert(1)"));
        assert_eq!(serde_json::from_str::<super::DecisionTarget>(&payload).unwrap(), target);
    }

    #[test]
    fn issue_target_serializes_camel_case_and_parses_tap_only() {        let target = super::IssueTarget {
            workspace_id: "workspace-1".into(),
            issue_id: "issue-1".into(),
        };
        let payload = serde_json::to_string(&target).unwrap();
        assert_eq!(payload, r#"{"workspaceId":"workspace-1","issueId":"issue-1"}"#);

        let notification_extra = serde_json::json!({ super::ISSUE_TARGET_EXTRA: target });
        let target_extra = notification_extra.get(super::ISSUE_TARGET_EXTRA);
        assert_eq!(
            super::issue_target_for_action("tap", target_extra),
            Some(super::IssueTarget {
                workspace_id: "workspace-1".into(),
                issue_id: "issue-1".into(),
            })
        );
        assert_eq!(super::issue_target_for_action("dismiss", target_extra), None);
        assert_eq!(super::issue_target_for_action("tap", None), None);
        assert_eq!(
            super::issue_target_for_action("tap", Some(&serde_json::json!({ "workspaceId": " ", "issueId": "i" }))),
            None
        );
        // decision 的 extra 不会被 issue 分支误吃（字段名不同源）。
        assert_eq!(
            super::issue_target_for_action(
                "tap",
                Some(&serde_json::json!({ "workspaceId": "w", "decisionId": "d" }))
            ),
            None
        );
    }

    #[test]
    fn issue_target_script_uses_issue_pending_slot_and_event() {
        let target = super::IssueTarget {
            workspace_id: "ws');window.alert(1);//".into(),
            issue_id: "issue-\"quoted\"".into(),
        };
        let script = super::issue_target_script(&target).unwrap();
        let payload = serde_json::to_string(&target).unwrap();
        let payload_start = script.len() - payload.len() - 3;
        assert_eq!(&script[payload_start..], format!("({payload});"));
        assert!(script.contains(super::PENDING_ISSUE_TARGET));
        assert!(script.contains(super::ISSUE_TARGET_EVENT));
        assert!(!script[..payload_start].contains("window.alert(1)"));
        assert_eq!(serde_json::from_str::<super::IssueTarget>(&payload).unwrap(), target);
    }

    /// 浮窗日历入口：脚本是常量拼接（无参数目标），边界 = 只写 pending 槽 + 派发固定事件。
    #[test]
    fn daily_goal_calendar_script_is_static_and_only_uses_fixed_slot_and_event() {
        let script = super::daily_goal_calendar_script();
        assert_eq!(script, super::daily_goal_calendar_script(), "重复生成必须完全一致（无动态内容）");
        assert!(script.starts_with("(function(){"));
        assert!(script.ends_with("})();"));
        assert!(script.contains(super::PENDING_DAILY_GOAL_CALENDAR));
        assert!(script.contains(super::DAILY_GOAL_CALENDAR_EVENT));
        // 槽写在事件派发之前（页面未就绪时挂载侧才消费得到）。
        assert!(
            script
                .find(super::PENDING_DAILY_GOAL_CALENDAR)
                .is_some_and(|slot| script[slot..].contains(super::DAILY_GOAL_CALENDAR_EVENT))
        );
        // 无参数目标：脚本里不得夹带任何调用面（eval/路径/任意脚本注入面）。
        assert!(!script.contains("eval("));
        assert!(!script.contains("location"));
        assert!(!script.contains("document.cookie"));
    }

    /// pending 转换规则三分支：eval 成功消费、失败保留、空槽 no-op。
    #[test]
    fn calendar_pending_take_rules_cover_consume_preserve_and_noop() {
        assert!(super::calendar_pending_take_on_eval_success(true, true), "eval 成功应消费");
        assert!(
            !super::calendar_pending_take_on_eval_success(true, false),
            "eval 失败必须保留意图（不清槽）"
        );
        assert!(
            !super::calendar_pending_take_on_eval_success(false, true),
            "空槽重复 dispatch 不重复派发"
        );
        assert!(!super::calendar_pending_take_on_eval_success(false, false));
    }

    /// 重复请求幂等：两个意图 mark 后仍是单个待投意图；消费一次即清空；
    /// eval 失败的那一轮不清槽（下一轮 dispatch 重投）。
    #[test]
    fn calendar_pending_repeat_marks_stay_single_and_survive_failed_eval() {
        let pending: std::sync::Mutex<Option<()>> = std::sync::Mutex::new(None);
        *pending.lock().unwrap() = Some(());
        *pending.lock().unwrap() = Some(());
        assert_eq!(*pending.lock().unwrap(), Some(()), "重复 mark 只保留一个意图");

        assert!(
            !super::calendar_pending_take_on_eval_success(true, false),
            "失败轮保留（返回 false = 不清槽）"
        );
        assert_eq!(*pending.lock().unwrap(), Some(()), "失败不清槽");

        assert!(super::calendar_pending_take_on_eval_success(true, true), "成功轮消费");
        pending.lock().unwrap().take();
        assert_eq!(*pending.lock().unwrap(), None, "消费后槽清空");
    }

    #[test]
    fn review_notification_carries_first_issue_target() {
        let event = |id: &str| super::ReviewNotification {
            target: super::IssueTarget {
                workspace_id: "workspace-1".into(),
                issue_id: id.into(),
            },
            title: format!("卡 {id}"),
        };
        let notified = super::NotifiedSet::default();
        super::diff_notification_events(&notified, vec![], vec![]); // 建基线
        let events = super::diff_notification_events(
            &notified,
            vec![event("card-a"), event("card-b")],
            vec![],
        );
        // 多条 review 合并成一条通知：点击目标取第一条。
        assert_eq!(
            super::first_review_target(&events),
            Some(&super::IssueTarget {
                workspace_id: "workspace-1".into(),
                issue_id: "card-a".into(),
            })
        );
        let empty = super::diff_notification_events(&notified, vec![], vec![]);
        assert_eq!(super::first_review_target(&empty), None);
    }

    #[test]
    fn dashboard_page_ready_checks_configured_origin_boundary() {
        assert!(super::is_dashboard_url("http://127.0.0.1:8787/", 8787));
        assert!(super::is_dashboard_url("http://127.0.0.1:8787/?view=decisions", 8787));
        assert!(!super::is_dashboard_url("http://127.0.0.1:87870/", 8787));
        assert!(!super::is_dashboard_url("http://127.0.0.1:8787.evil/", 8787));
        assert!(!super::is_dashboard_url("http://localhost:8787/", 8787));
    }

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    #[test]
    fn notification_poller_is_enabled_on_desktop_platforms() {
        assert!(super::notification_poller_supported());
    }

    // capture-1：native-ocr 可用性冒烟。只验证引擎探测与固定 RGBA 输入不 panic；
    // 中文识别质量与 CJK 后处理属 capture-5，不在这里断言文本内容。
    #[test]
    fn native_ocr_probe_and_fixed_rgba_do_not_panic() {
        let available = native_ocr::is_available();
        let max_dim = native_ocr::max_image_dimension();
        if available {
            assert!(max_dim > 0);
        } else {
            assert_eq!(max_dim, 0);
        }
        // 240x60 白底 + 一条黑横线（无文字）：调用链必须走通，Ok/Err 都合法，panic 不合法。
        let (w, h) = (240u32, 60u32);
        let mut px = vec![255u8; (w * h * 4) as usize];
        for y in 25..35 {
            for x in 20..220 {
                let i = ((y * w + x) * 4) as usize;
                px[i] = 0;
                px[i + 1] = 0;
                px[i + 2] = 0;
            }
        }
        let _ = native_ocr::recognize_rgba(&px, w, h);
        // 尺寸不匹配必须报 InvalidImage 而不是 panic（信任边界：外部传入的位图）。
        assert!(native_ocr::recognize_rgba(&px[..16], w, h).is_err());
    }
}
