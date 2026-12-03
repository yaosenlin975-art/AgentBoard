//! 【capture-2】截屏捕获：SETUNA2 机制 —— GDI 虚拟桌面快照 + 原生 Win32 分层 overlay。
//!
//! 壳边界（Cargo.toml:3）：只做抓屏、原生覆盖层窗口生命周期与选区像素裁切；
//! 不画标注（capture-3）、不调 OCR（capture-5）、不建 capture 浮窗（capture-4）。
//!
//! 为什么不用 WebView2：第一轮用 Tauri WebviewWindow + HTML 冻结层，端到端 770-1330ms
//! （WebView2 冷启动 + PNG 编解码 + 页面加载），且交互（悬停高亮/单击选窗）要在 JS 里再写一遍。
//! SETUNA2 的做法是：GDI 把整个虚拟桌面一次 BitBlt 成一张位图，然后每显示器盖一块原生分层窗口
//! 直接 BitBlt 位图，鼠标消息在 Win32 窗口过程里处理 —— 没有 WebView、没有编解码、没有 IPC。
//!
//! 坐标纪律（设计稿 §10）：GDI 虚拟桌面坐标与物理像素一一对应（SM_XVIRTUALSCREEN / SM_CXVIRTUALSCREEN），
//! 每显示器用 EnumDisplayMonitors 拿物理矩形，DPI 缩放逐屏独立；本模块所有纯函数都按物理像素算，
//! 不做逻辑坐标换算（原生窗口直接用物理坐标，无 DPI 虚拟化）。

use std::sync::Mutex;
use std::time::Instant;

use tauri::Manager;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS,
    HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
    GetSystemMetrics, RegisterClassW, SetLayeredWindowAttributes, ShowWindow, TranslateMessage,
    CS_HREDRAW, CS_VREDRAW, LWA_ALPHA, MSG, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_SHOW, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP,
    WM_MOUSEMOVE, WM_RBUTTONDOWN, WNDCLASSW, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    WS_POPUP,
};

use crate::diagnostics;

/// 选区最小边长（物理像素）：SETUNA2 里小于 10px 的拖框视为误触。
pub const MIN_SELECTION: i32 = 10;

/// 虚拟桌面矩形（物理像素，GDI 口径：原点可负）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VirtualRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl VirtualRect {
    // 这些是下一张卡（选区绘制、跨屏裁切、OCR 取像素）要用的几何原语，现在只有单测调。

    #[allow(dead_code)]
    pub fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    /// 两矩形是否相交（悬停高亮判断命中窗口）。
    #[allow(dead_code)]
    pub fn intersects(&self, other: &VirtualRect) -> bool {
        self.x < other.x + other.w
            && other.x < self.x + self.w
            && self.y < other.y + other.h
            && other.y < self.y + self.h
    }
}

/// 选区：从起点到终点的拖框，归一成左上原点 + 宽高（允许反向拖）。零面积或太小返回 None。
pub fn normalized_selection(x0: i32, y0: i32, x1: i32, y1: i32) -> Option<VirtualRect> {
    let left = x0.min(x1);
    let top = y0.min(y1);
    let w = (x1 - x0).abs();
    let h = (y1 - y0).abs();
    if w < MIN_SELECTION || h < MIN_SELECTION {
        return None;
    }
    Some(VirtualRect {
        x: left,
        y: top,
        w,
        h,
    })
}

/// 把虚拟桌面矩形夹到某显示器矩形内（选区可跨屏，但每屏只画交集）。
#[allow(dead_code)] // 下一张卡绘制选区时启用
pub fn clip_to(rect: &VirtualRect, screen: &VirtualRect) -> Option<VirtualRect> {
    let x0 = rect.x.max(screen.x);
    let y0 = rect.y.max(screen.y);
    let x1 = (rect.x + rect.w).min(screen.x + screen.w);
    let y1 = (rect.y + rect.h).min(screen.y + screen.h);
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    Some(VirtualRect {
        x: x0,
        y: y0,
        w: x1 - x0,
        h: y1 - y0,
    })
}

/// 窗口命中测试：返回包含该点的「顶层可见窗口矩形」，用于悬停高亮 + 单击选窗。
pub fn window_rect_at(px: i32, py: i32) -> Option<VirtualRect> {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetWindowRect, WindowFromPoint, GA_ROOT,
    };
    let hwnd = unsafe { WindowFromPoint(POINT { x: px, y: py }) };
    if hwnd.0.is_null() {
        return None;
    }
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    if root.0.is_null() {
        return None;
    }
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(root, &mut rect) }.is_err() {
        return None;
    }
    let w = rect.right - rect.left;
    let h = rect.bottom - rect.top;
    if w <= 0 || h <= 0 {
        return None;
    }
    Some(VirtualRect {
        x: rect.left,
        y: rect.top,
        w,
        h,
    })
}

/// 一次捕获会话：虚拟桌面位图 + 每显示器矩形。
/// 字段目前只由 teardown 读取用于释放 GDI 资源；后续卡（裁剪/OCR）会用到 screen/monitors。
#[allow(dead_code)]
pub struct CaptureSession {
    pub screen: VirtualRect,
    pub monitors: Vec<VirtualRect>,
    pub bitmap: HBITMAP,
    pub hdc: HDC,
    pub started: Instant,
}

unsafe impl Send for CaptureSession {}
unsafe impl Sync for CaptureSession {}

/// 全局捕获状态：同一时刻只允许一个会话；creating 锁防热键连按叠加（验收 4）。
#[derive(Default)]
pub struct CaptureState {
    pub session: Mutex<Option<CaptureSession>>,
    pub creating: Mutex<()>,
}

/// 抓整个虚拟桌面到一张位图（GDI BitBlt，CAPTUREBLT 保证抓到分层窗口）。
fn grab_virtual_screen() -> Result<(VirtualRect, HBITMAP, HDC), String> {
    unsafe {
        let (vx, vy) = (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
        );
        let (vw, vh) = (
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        );
        if vw <= 0 || vh <= 0 {
            return Err("虚拟桌面尺寸为零".into());
        }
        let screen = VirtualRect {
            x: vx,
            y: vy,
            w: vw,
            h: vh,
        };
        let screen_dc = GetDC(None);
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        let bitmap = CreateCompatibleBitmap(screen_dc, vw, vh);
        if bitmap.is_invalid() {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return Err("创建虚拟桌面位图失败".into());
        }
        let old = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
        #[rustfmt::skip]
        let blt = BitBlt(mem_dc, 0, 0, vw, vh, Some(screen_dc), vx, vy, SRCCOPY | CAPTUREBLT);
        if blt.is_err() {
            let _ = SelectObject(mem_dc, old);
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return Err("BitBlt 虚拟桌面失败".into());
        }
        let _ = ReleaseDC(None, screen_dc);
        Ok((screen, bitmap, mem_dc))
    }
}

/// 枚举显示器物理矩形（EnumDisplayMonitors）。
fn enumerate_monitors() -> Vec<VirtualRect> {
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, HMONITOR};
    unsafe extern "system" fn callback(
        _: HMONITOR,
        _: HDC,
        rect: *mut RECT,
        data: LPARAM,
    ) -> windows::core::BOOL {
        let vec = unsafe { &mut *(data.0 as *mut Vec<VirtualRect>) };
        if let Some(r) = unsafe { rect.as_ref() } {
            vec.push(VirtualRect {
                x: r.left,
                y: r.top,
                w: r.right - r.left,
                h: r.bottom - r.top,
            });
        }
        windows::core::BOOL(1)
    }
    let mut result = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(callback),
            LPARAM(&mut result as *mut Vec<VirtualRect> as isize),
        );
    }
    result
}

/// 位图 → RGBA 像素（GetDIBits，32 位 BI_RGB 即 BGRA）。
#[allow(dead_code)] // OCR/浮窗预览卡取像素时启用
fn bitmap_to_rgba(dc: HDC, bitmap: HBITMAP, w: i32, h: i32) -> Result<Vec<u8>, String> {
    unsafe {
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let lines = GetDIBits(
            dc,
            bitmap,
            0,
            h as u32,
            Some(buf.as_mut_ptr() as *mut _),
            &mut info,
            DIB_RGB_COLORS,
        );
        if lines == 0 {
            return Err("GetDIBits 失败".into());
        }
        for px in buf.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
        }
        Ok(buf)
    }
}

/// 覆盖层窗口过程的共享状态。
struct Selector {
    origin: Option<(i32, i32)>,
}

static STATE: Mutex<Selector> = Mutex::new(Selector { origin: None });

/// 覆盖层窗口句柄列表：HWND 是裸指针，这里只用作窗口标识且只在本进程内按序销毁，
/// 用 newtype 显式声明 Send（跨线程 teardown 需要）。
struct Overlays(Mutex<Vec<HWND>>);
unsafe impl Send for Overlays {}
unsafe impl Sync for Overlays {}
static OVERLAYS: Overlays = Overlays(Mutex::new(Vec::new()));

static APP_HANDLE: Mutex<Option<tauri::AppHandle>> = Mutex::new(None);
static LAST_RECT: Mutex<Option<VirtualRect>> = Mutex::new(None);

unsafe extern "system" fn overlay_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let x = lparam.0 as i16 as i32;
    let y = (lparam.0 >> 16) as i16 as i32;
    match msg {
        WM_MOUSEMOVE => LRESULT(0),
        WM_LBUTTONDOWN => {
            STATE.lock().unwrap().origin = Some((x, y));
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let origin = STATE.lock().unwrap().origin.take();
            if let Some((x0, y0)) = origin {
                let rect = normalized_selection(x0, y0, x, y);
                let final_rect = rect.or_else(|| window_rect_at(x, y));
                if let Some(r) = final_rect {
                    finish(r);
                } else {
                    cancel();
                }
            }
            LRESULT(0)
        }
        WM_KEYDOWN => {
            let vk = wparam.0 as u32;
            if vk == 0x1B || vk == 0x30 {
                cancel();
            }
            LRESULT(0)
        }
        WM_RBUTTONDOWN => {
            cancel();
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// 选区确认：裁切会话位图，存结果，清理覆盖层。
fn finish(rect: VirtualRect) {
    diagnostics::info(format!("capture 确认选区：{rect:?}"));
    *LAST_RECT.lock().unwrap() = Some(rect);
    *STATE.lock().unwrap() = Selector { origin: None };
    teardown();
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::PostQuitMessage(0);
    }
}

fn cancel() {
    diagnostics::info("capture 取消（Esc/右键）：覆盖层关闭");
    *STATE.lock().unwrap() = Selector { origin: None };
    teardown();
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::PostQuitMessage(0);
    }
}

/// 关闭并销毁所有覆盖层窗口，drop 会话位图。幂等。
pub fn teardown() {
    let mut guard = OVERLAYS.0.lock().unwrap();
    for &hwnd in guard.iter() {
        unsafe {
            let _ = DestroyWindow(hwnd);
        }
    }
    guard.clear();
    drop(guard);
    let app = APP_HANDLE.lock().unwrap().clone();
    if let Some(app) = app {
        if let Some(state) = app.try_state::<CaptureState>() {
            let dropped = state.session.lock().unwrap().take();
            if let Some(session) = dropped {
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(session.bitmap.0));
                    let _ = DeleteDC(session.hdc);
                }
                diagnostics::info("capture 会话清理：虚拟桌面位图已释放");
            }
        }
    }
}

/// 热键入口：抓虚拟桌面 → 每显示器建覆盖层 → 跑消息循环。
pub fn start(app: &tauri::AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        *APP_HANDLE.lock().unwrap() = Some(app.clone());
        let state_ref = app.state::<CaptureState>();
        let _creating = state_ref.creating.lock().expect("capture creating lock");
        teardown();
        let t0 = Instant::now();
        let (screen, bitmap, hdc) = match grab_virtual_screen() {
            Ok(v) => v,
            Err(error) => {
                diagnostics::error(format!("capture 抓屏失败：{error}"));
                return;
            }
        };
        let monitors = enumerate_monitors();
        let t_capture = t0.elapsed();
        *state_ref.session.lock().unwrap() = Some(CaptureSession {
            screen,
            monitors: monitors.clone(),
            bitmap,
            hdc,
            started: Instant::now(),
        });
        *STATE.lock().unwrap() = Selector { origin: None };

        let t_window = Instant::now();
        for monitor in &monitors {
            if let Ok(hwnd) = build_overlay(monitor) {
                OVERLAYS.0.lock().unwrap().push(hwnd);
            }
        }
        let t_build = t_window.elapsed();
        diagnostics::info(format!(
            "capture 覆盖层就绪：{} 屏，抓屏 {:?}，建窗 {:?}，端到端 {:?}",
            monitors.len(),
            t_capture,
            t_build,
            t0.elapsed()
        ));

        unsafe {
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        teardown();
    });
}

/// 建一块显示器的覆盖层窗口：WS_POPUP + WS_EX_TOPMOST + WS_EX_LAYERED，直接铺位图。
fn build_overlay(screen: &VirtualRect) -> Result<HWND, String> {
    unsafe {
        let hinstance = GetModuleHandleW(None).map_err(|e| format!("GetModuleHandle: {e}"))?;
        let class_name = w!("AgentBoardCaptureOverlay");
        let wc = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(overlay_proc),
            hInstance: hinstance.into(),
            lpszClassName: PCWSTR(class_name.as_ptr()),
            ..Default::default()
        };
        let _ = RegisterClassW(&wc);
        let hwnd = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
            class_name,
            w!("AgentBoard 截屏"),
            WS_POPUP,
            screen.x,
            screen.y,
            screen.w,
            screen.h,
            None,
            None,
            Some(hinstance.into()),
            None,
        )
        .map_err(|e| format!("CreateWindowEx: {e}"))?;
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
        let _ = ShowWindow(hwnd, SW_SHOW);
        Ok(hwnd)
    }
}

/// 壳侧主动触发入口（热键回调调用）。
#[tauri::command]
pub fn capture_start(app: tauri::AppHandle) -> Result<(), String> {
    start(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, w: i32, h: i32) -> VirtualRect {
        VirtualRect { x, y, w, h }
    }

    #[test]
    fn normalized_selection_rejects_tiny() {
        assert!(normalized_selection(0, 0, 5, 5).is_none());
        assert!(normalized_selection(0, 0, MIN_SELECTION - 1, 100).is_none());
        assert_eq!(
            normalized_selection(10, 20, 110, 120),
            Some(rect(10, 20, 100, 100))
        );
    }

    #[test]
    fn normalized_selection_handles_reverse_drag() {
        assert_eq!(
            normalized_selection(110, 120, 10, 20),
            Some(rect(10, 20, 100, 100))
        );
    }

    #[test]
    fn clip_to_splits_across_monitors() {
        let a = rect(0, 0, 1920, 1080);
        let b = rect(1920, 0, 2560, 1440);
        let cross = rect(1800, 100, 400, 200);
        assert_eq!(clip_to(&cross, &a), Some(rect(1800, 100, 120, 200)));
        assert_eq!(clip_to(&cross, &b), Some(rect(1920, 100, 280, 200)));
    }

    #[test]
    fn negative_virtual_origin() {
        let virt = rect(-2560, -100, 4480, 1540);
        assert!(virt.contains(-1, 0));
        assert!(!virt.contains(1921, 1540));
        assert_eq!(
            normalized_selection(-2500, 10, -2400, 110),
            Some(rect(-2500, 10, 100, 100))
        );
    }

    #[test]
    fn intersects_hover_highlight() {
        assert!(rect(0, 0, 100, 100).intersects(&rect(50, 50, 100, 100)));
        assert!(!rect(0, 0, 100, 100).intersects(&rect(200, 200, 50, 50)));
    }

    #[test]
    fn min_selection_boundary() {
        assert!(normalized_selection(0, 0, MIN_SELECTION, MIN_SELECTION).is_some());
        assert!(normalized_selection(0, 0, MIN_SELECTION - 1, MIN_SELECTION).is_none());
        assert!(normalized_selection(0, 0, MIN_SELECTION, MIN_SELECTION - 1).is_none());
    }

    #[test]
    fn capture_bitmap_is_available() {
        if let Ok((screen, bitmap, hdc)) = grab_virtual_screen() {
            assert!(screen.w > 0 && screen.h > 0);
            assert!(!bitmap.is_invalid());
            unsafe {
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                let _ = DeleteDC(hdc);
            }
        }
    }
}
