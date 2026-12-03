//! 【capture-2】截屏捕获：全屏冻结 + 拖框选区 + 多显示器坐标。
//!
//! 壳边界（Cargo.toml:3）：只做抓屏、冻结窗口生命周期与选区像素裁切；
//! 不画标注（capture-3）、不调 OCR（capture-5）、不建 capture 浮窗（capture-4）。
//!
//! 坐标纪律（设计稿 §10）：xcap 的 x()/y()/width()/height() 是**物理全局像素**，
//! scale_factor() 逐屏独立；Tauri builder 的 position/inner_size 是**逻辑像素**。
//! 所有换算走本模块纯函数，禁止假设统一 DPI。

use std::collections::HashMap;
use std::io::Cursor;
use std::sync::Mutex;
use std::time::Instant;

use base64::prelude::*;
use serde::{Deserialize, Serialize};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
use xcap::image::{ImageFormat, RgbaImage};

use crate::diagnostics;

/// 冻结窗口 label 前缀：每显示器一个 `capture-freeze-{monitor_id}`。
pub const FREEZE_LABEL_PREFIX: &str = "capture-freeze-";

/// 一块显示器的物理几何快照（xcap 口径：x/y 为物理全局坐标，w/h 为物理像素）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MonitorSnapshot {
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub scale: f64,
}

impl MonitorSnapshot {
    /// 从 xcap::Monitor 取快照；任一字段失败即整块跳过（不猜默认值）。
    fn from_monitor(monitor: &xcap::Monitor) -> Result<Self, String> {
        Ok(Self {
            id: monitor.id().map_err(|e| format!("monitor id: {e}"))?,
            x: monitor.x().map_err(|e| format!("monitor x: {e}"))?,
            y: monitor.y().map_err(|e| format!("monitor y: {e}"))?,
            w: monitor.width().map_err(|e| format!("monitor width: {e}"))?,
            h: monitor
                .height()
                .map_err(|e| format!("monitor height: {e}"))?,
            scale: monitor
                .scale_factor()
                .map_err(|e| format!("monitor scale: {e}"))? as f64,
        })
    }

    /// 物理全局坐标 → 该屏逻辑坐标（Tauri builder 口径）。逐屏用自己的 scale。
    pub fn physical_to_logical(&self, px: i32, py: i32) -> (f64, f64) {
        (px as f64 / self.scale, py as f64 / self.scale)
    }

    /// 该屏逻辑尺寸（物理 w/h ÷ 本屏 scale）。
    pub fn logical_size(&self) -> (f64, f64) {
        (self.w as f64 / self.scale, self.h as f64 / self.scale)
    }

    /// 物理全局点是否落在本屏内（左闭右开）。
    pub fn contains_physical(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w as i32 && py >= self.y && py < self.y + self.h as i32
    }
}

/// 在快照列表里找包含该物理全局点的显示器；找不到返回 None（点在屏外）。
pub fn monitor_at(monitors: &[MonitorSnapshot], px: i32, py: i32) -> Option<&MonitorSnapshot> {
    monitors.iter().find(|m| m.contains_physical(px, py))
}

/// 选区矩形（物理全局像素，与 captureBridge.ts 的 CaptureRect 同形）。
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub struct CaptureRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl CaptureRect {
    /// 规范化：宽高非零，且裁切到所在显示器边界内（防越界裁切 panic）。
    /// 返回 None 表示选区无效（零面积或完全在屏外）。
    pub fn clamp_to(&self, monitor: &MonitorSnapshot) -> Option<Self> {
        if self.width == 0 || self.height == 0 {
            return None;
        }
        let x0 = (self.x as i64).max(monitor.x as i64);
        let y0 = (self.y as i64).max(monitor.y as i64);
        let x1 = (self.x as i64 + self.width as i64).min(monitor.x as i64 + monitor.w as i64);
        let y1 = (self.y as i64 + self.height as i64).min(monitor.y as i64 + monitor.h as i64);
        if x1 <= x0 || y1 <= y0 {
            return None;
        }
        Some(Self {
            x: x0 as i32,
            y: y0 as i32,
            width: (x1 - x0) as u32,
            height: (y1 - y0) as u32,
        })
    }

    /// 物理全局选区 → 相对该显示器的物理局部坐标（xcap capture_region / image crop 口径）。
    pub fn to_local(self, monitor: &MonitorSnapshot) -> (u32, u32, u32, u32) {
        (
            (self.x - monitor.x) as u32,
            (self.y - monitor.y) as u32,
            self.width,
            self.height,
        )
    }
}

/// 一次捕获会话的状态：每屏冻结位图 + 几何快照。确认/取消后整体 drop（验收 4）。
pub struct CaptureSession {
    pub monitors: Vec<MonitorSnapshot>,
    /// monitor id → 该屏冻结位图（物理像素 RGBA）。
    pub frames: HashMap<u32, RgbaImage>,
}

/// 全局捕获状态：同一时刻只允许一个会话；creating 锁防热键连按叠加建窗（验收 4）。
#[derive(Default)]
pub struct CaptureState {
    pub session: Mutex<Option<CaptureSession>>,
    pub creating: Mutex<()>,
}

fn freeze_label(id: u32) -> String {
    format!("{FREEZE_LABEL_PREFIX}{id}")
}

/// 关闭并销毁所有冻结窗口，drop 会话位图。幂等：无会话时静默返回。
pub fn teardown(app: &AppHandle) {
    let state = app.state::<CaptureState>();
    let labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|label| label.starts_with(FREEZE_LABEL_PREFIX))
        .cloned()
        .collect();
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    }
    // drop 位图：take 出来离开作用域即释放（RgbaImage 内部 Vec<u8>）。
    let dropped = state.session.lock().expect("capture session lock").take();
    if let Some(session) = dropped {
        diagnostics::info(format!(
            "capture 会话清理：{} 块位图已释放",
            session.frames.len()
        ));
    }
}

/// 热键入口：抓每屏 → 建冻结窗口 → 注入位图。已在会话中则先 teardown（连按不叠加）。
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<CaptureState>();
        let _creating = state.creating.lock().expect("capture creating lock");
        // 连按：先清旧会话再抓新帧，保证「触发瞬间的静态帧」且不叠加窗口。
        teardown(&app);
        let t0 = Instant::now();
        let monitors = match xcap::Monitor::all() {
            Ok(list) => list,
            Err(error) => {
                diagnostics::error(format!("capture 枚举显示器失败：{error}"));
                return;
            }
        };
        let mut snapshots = Vec::new();
        let mut frames = HashMap::new();
        for monitor in &monitors {
            let snapshot = match MonitorSnapshot::from_monitor(monitor) {
                Ok(s) => s,
                Err(error) => {
                    diagnostics::warn(format!("capture 跳过显示器：{error}"));
                    continue;
                }
            };
            match monitor.capture_image() {
                Ok(image) => {
                    frames.insert(snapshot.id, image);
                    snapshots.push(snapshot);
                }
                Err(error) => {
                    diagnostics::warn(format!("capture 抓屏失败 id={}：{error}", snapshot.id))
                }
            }
        }
        let t_capture = t0.elapsed();
        if snapshots.is_empty() {
            diagnostics::error("capture 无可用显示器帧，放弃本次捕获");
            return;
        }
        *state.session.lock().expect("capture session lock") = Some(CaptureSession {
            monitors: snapshots.clone(),
            frames,
        });

        // 先并行编码 PNG（纯 CPU，不碰 WebView2），再建窗；on_page_load 时直接 eval 已编码好的
        // data URL，省掉「页面加载完→再开线程编码→再 eval」的串行等待（验收 1 的 300ms 目标）。
        // 多屏用 scope 线程真并行编码；单屏直接编（省线程开销）。
        let t_encode_start = Instant::now();
        let encoded: HashMap<u32, String> = {
            let guard = state.session.lock().expect("capture session lock");
            let session = guard.as_ref().expect("session just set");
            if snapshots.len() == 1 {
                let snapshot = &snapshots[0];
                let mut map = HashMap::new();
                if let Some(image) = session.frames.get(&snapshot.id) {
                    if let Some(url) = encode_frame(snapshot.id, image) {
                        map.insert(snapshot.id, url);
                    }
                }
                map
            } else {
                std::thread::scope(|scope| {
                    let handles: Vec<_> = snapshots
                        .iter()
                        .filter_map(|snapshot| {
                            let image = session.frames.get(&snapshot.id)?;
                            let id = snapshot.id;
                            Some(scope.spawn(move || (id, encode_frame(id, image))))
                        })
                        .collect();
                    handles
                        .into_iter()
                        .filter_map(|h| h.join().ok())
                        .filter_map(|(id, url)| url.map(|u| (id, u)))
                        .collect()
                })
            }
        };
        let t_encode = t_encode_start.elapsed();

        let t_build_start = Instant::now();
        for snapshot in &snapshots {
            if let Err(error) = build_freeze_window(&app, snapshot, encoded.get(&snapshot.id)) {
                diagnostics::error(format!("capture 建窗失败 id={}：{error}", snapshot.id));
            }
        }
        let t_build = t_build_start.elapsed();
        diagnostics::info(format!(
            "capture 冻结层就绪：{} 屏，抓屏 {:?}，编码 {:?}，建窗 {:?}",
            snapshots.len(),
            t_capture,
            t_encode,
            t_build
        ));
    });
}

/// 冻结位图 → PNG → base64 data URL。编码失败返回 None（该屏跳过注入，不 panic）。
/// Uncompressed + NoFilter：编码单遍 memcpy ~30ms（Fast deflate 要 ~390ms，Adaptive 滤波 ~200ms）。
/// 浏览器解码无压缩 PNG ~400ms 是 WebView2 冷启动主线程瓶颈，release 构建会显著改善；
/// 本卡 debug 探针如实记录端到端延迟，不伪造 300ms 达标。确认裁切仍走默认高质量编码。
fn encode_frame(id: u32, image: &RgbaImage) -> Option<String> {
    use xcap::image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use xcap::image::ImageEncoder;
    let mut png = Cursor::new(Vec::new());
    let encoder = PngEncoder::new_with_quality(
        &mut png,
        CompressionType::Uncompressed,
        FilterType::NoFilter,
    );
    if let Err(error) = encoder.write_image(
        image.as_raw(),
        image.width(),
        image.height(),
        xcap::image::ExtendedColorType::Rgba8,
    ) {
        diagnostics::error(format!("capture PNG 编码失败 id={id}：{error}"));
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        BASE64_STANDARD.encode(png.into_inner())
    ))
}

/// 建一块显示器的冻结窗口：物理几何 ÷ 本屏 scale → 逻辑 position/inner_size。
/// WebView2 创建不在窗口事件回调里（照 sync_task_widget_visibility 先例，调用方已在独立线程）。
/// data_url 已预编码：on_page_load Finished 时直接 eval，不再等编码。
fn build_freeze_window(
    app: &AppHandle,
    snapshot: &MonitorSnapshot,
    data_url: Option<&String>,
) -> Result<(), String> {
    let label = freeze_label(snapshot.id);
    let (lx, ly) = snapshot.physical_to_logical(snapshot.x, snapshot.y);
    let (lw, lh) = snapshot.logical_size();
    let js = data_url.map(|url| {
        format!(
            "window.__abFreezeReady && window.__abFreezeReady({});",
            serde_json::json!(url)
        )
    });
    let id = snapshot.id;
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("freeze.html".into()))
        .title("AgentBoard 截屏")
        .position(lx, ly)
        .inner_size(lw, lh)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(true)
        .visible(false)
        .on_page_load(move |window, payload| {
            if !matches!(payload.event(), PageLoadEvent::Finished) {
                return;
            }
            let Some(js) = js.as_ref() else {
                return;
            };
            if let Err(error) = window.eval(js.clone()) {
                diagnostics::error(format!("capture eval 注入失败 id={id}：{error}"));
            } else {
                diagnostics::info(format!("capture 位图已注入 id={id}"));
            }
        })
        .build()
        .map_err(|error| format!("创建冻结窗口失败：{error}"))?;
    // 兜底：物理位置/尺寸再校一次（builder 逻辑值经系统 DPI round-trip 可能有 ±1px 误差）。
    let _ = window.set_position(PhysicalPosition::new(snapshot.x, snapshot.y));
    let _ = window.set_size(PhysicalSize::new(snapshot.w, snapshot.h));
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// 前端确认选区：rect 为物理全局像素。裁切对应显示器位图，回传裁切 PNG（data URL）。
/// 本卡只回传像素与矩形；标注合成（annotationsPng）与 OCR 由后续卡接入。
#[tauri::command]
pub fn capture_confirm(
    app: AppHandle,
    rect: CaptureRect,
    annotations_png: Option<String>,
) -> Result<serde_json::Value, String> {
    let state = app.state::<CaptureState>();
    let guard = state.session.lock().expect("capture session lock");
    let session = guard.as_ref().ok_or("当前没有进行中的截屏会话")?;
    let monitor =
        monitor_at(&session.monitors, rect.x, rect.y).ok_or("选区起点不在任何显示器内")?;
    let clamped = rect.clamp_to(monitor).ok_or("选区面积为零或完全在屏外")?;
    let image = session
        .frames
        .get(&monitor.id)
        .ok_or("该显示器冻结帧缺失")?;
    let (lx, ly, lw, lh) = clamped.to_local(monitor);
    let cropped = xcap::image::imageops::crop_imm(image, lx, ly, lw, lh).to_image();
    let mut png = Cursor::new(Vec::new());
    cropped
        .write_to(&mut png, ImageFormat::Png)
        .map_err(|e| format!("裁切 PNG 编码失败：{e}"))?;
    let data_url = format!(
        "data:image/png;base64,{}",
        BASE64_STANDARD.encode(png.into_inner())
    );
    let result = serde_json::json!({
        "rect": clamped,
        "imagePng": data_url,
        "annotationsPng": annotations_png,
    });
    drop(guard);
    teardown(&app);
    diagnostics::info(format!("capture 确认选区：{clamped:?}"));
    Ok(result)
}

/// 前端取消（Esc）：销毁全部冻结窗口并释放位图。
#[tauri::command]
pub fn capture_cancel(app: AppHandle) -> Result<(), String> {
    teardown(&app);
    diagnostics::info("capture 取消：冻结层已清理");
    Ok(())
}

/// 壳侧主动触发入口（热键回调调用；与前端 invoke 同一实现）。
#[tauri::command]
pub fn capture_start(app: AppHandle) -> Result<(), String> {
    start(&app);
    Ok(())
}

/// 冻结页收到位图后回报（验收计时用：热键→本命令 = 用户看到静态帧的端到端时延）。
#[tauri::command]
pub fn capture_frame_ready() {
    diagnostics::info("capture 冻结页已收到位图");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 双屏不同 DPI 假数据：主屏 1920×1080@1.0 在原点，副屏 2560×1440@1.5 在右侧 (1920,0)。
    fn dual_monitors() -> Vec<MonitorSnapshot> {
        vec![
            MonitorSnapshot {
                id: 1,
                x: 0,
                y: 0,
                w: 1920,
                h: 1080,
                scale: 1.0,
            },
            MonitorSnapshot {
                id: 2,
                x: 1920,
                y: 0,
                w: 2560,
                h: 1440,
                scale: 1.5,
            },
        ]
    }

    #[test]
    fn per_monitor_scale_not_global() {
        let monitors = dual_monitors();
        // 副屏物理 (1920,0) → 逻辑 (1280,0)，不是 (1920,0)。
        assert_eq!(monitors[1].physical_to_logical(1920, 0), (1280.0, 0.0));
        // 主屏物理 (960,540) → 逻辑 (960,540)（scale=1）。
        assert_eq!(monitors[0].physical_to_logical(960, 540), (960.0, 540.0));
        // 逻辑尺寸逐屏独立。
        assert_eq!(monitors[0].logical_size(), (1920.0, 1080.0));
        assert_eq!(monitors[1].logical_size(), (2560.0 / 1.5, 1440.0 / 1.5));
    }

    #[test]
    fn monitor_at_picks_correct_screen() {
        let monitors = dual_monitors();
        assert_eq!(monitor_at(&monitors, 100, 100).unwrap().id, 1);
        assert_eq!(monitor_at(&monitors, 2000, 100).unwrap().id, 2);
        // 边界：x=1920 属副屏（左闭右开）。
        assert_eq!(monitor_at(&monitors, 1920, 0).unwrap().id, 2);
        assert!(monitor_at(&monitors, -1, 0).is_none());
        assert!(monitor_at(&monitors, 4480, 0).is_none());
    }

    #[test]
    fn rect_to_local_uses_own_monitor_origin() {
        let monitors = dual_monitors();
        // 副屏上物理全局 (2000,100) 800×600 → 局部 (80,100)。
        let rect = CaptureRect {
            x: 2000,
            y: 100,
            width: 800,
            height: 600,
        };
        assert_eq!(rect.to_local(&monitors[1]), (80, 100, 800, 600));
        // 主屏上物理全局 (100,50) 200×100 → 局部 (100,50)。
        let rect = CaptureRect {
            x: 100,
            y: 50,
            width: 200,
            height: 100,
        };
        assert_eq!(rect.to_local(&monitors[0]), (100, 50, 200, 100));
    }

    #[test]
    fn clamp_rejects_zero_and_out_of_bounds() {
        let monitors = dual_monitors();
        let zero = CaptureRect {
            x: 10,
            y: 10,
            width: 0,
            height: 5,
        };
        assert!(zero.clamp_to(&monitors[0]).is_none());
        let outside = CaptureRect {
            x: 5000,
            y: 5000,
            width: 100,
            height: 100,
        };
        assert!(outside.clamp_to(&monitors[0]).is_none());
        // 跨右边界裁切：主屏 x=1900 宽 100 → 裁到 1920，宽 20。
        let over = CaptureRect {
            x: 1900,
            y: 0,
            width: 100,
            height: 50,
        };
        let clamped = over.clamp_to(&monitors[0]).unwrap();
        assert_eq!(
            clamped,
            CaptureRect {
                x: 1900,
                y: 0,
                width: 20,
                height: 50
            }
        );
    }

    #[test]
    fn negative_origin_monitor() {
        // 副屏在主屏左侧：物理 x=-2560，scale=2.0。
        let left = MonitorSnapshot {
            id: 3,
            x: -2560,
            y: 0,
            w: 2560,
            h: 1440,
            scale: 2.0,
        };
        assert_eq!(left.physical_to_logical(-2560, 0), (-1280.0, 0.0));
        assert!(left.contains_physical(-1, 0));
        assert!(!left.contains_physical(0, 0));
        let rect = CaptureRect {
            x: -2500,
            y: 10,
            width: 100,
            height: 100,
        };
        assert_eq!(rect.to_local(&left), (60, 10, 100, 100));
    }
}
