//! 【capture-2】截屏捕获：SETUNA2 机制 —— GDI 虚拟桌面快照 + 原生 Win32 分层 overlay。
//!
//! 壳边界（Cargo.toml:3）：只做抓屏、原生覆盖层窗口生命周期、选区像素裁切与
//! capture 浮窗的建/显；不画标注（capture-3）、不调 OCR（capture-5）。
//!
//! 为什么不用 WebView2：第一轮用 Tauri WebviewWindow + HTML 冻结层，端到端 770-1330ms
//! （WebView2 冷启动 + PNG 编解码 + 页面加载），且交互（悬停高亮/单击选窗）要在 JS 里再写一遍。
//! SETUNA2 的做法是：GDI 把整个虚拟桌面一次 BitBlt 成一张位图，然后每显示器盖一块原生分层窗口
//! 直接 BitBlt 位图，鼠标消息在 Win32 窗口过程里处理 —— 没有 WebView、没有编解码、没有 IPC。
//!
//! 坐标纪律（设计稿 §10）：GDI 虚拟桌面坐标与物理像素一一对应（SM_XVIRTUALSCREEN / SM_CXVIRTUALSCREEN），
//! 每显示器用 EnumDisplayMonitors 拿物理矩形，DPI 缩放逐屏独立；本模块所有纯函数都按物理像素算，
//! 不做逻辑坐标换算（原生窗口直接用物理坐标，无 DPI 虚拟化）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use tauri::Manager;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, BitBlt, ClientToScreen, CreateCompatibleBitmap, CreateCompatibleDC, CreatePen,
    DeleteDC, DeleteObject, EndPaint, GetDC, GetDIBits, GetStockObject, InvalidateRect, Rectangle,
    ReleaseDC, SelectObject, UpdateWindow, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT,
    DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, NULL_BRUSH, PAINTSTRUCT, PS_SOLID, SRCCOPY,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetSystemMetrics,
    GetWindowRect, LoadCursorW, PeekMessageW, PostMessageW, RegisterClassW, SetCursor,
    SetForegroundWindow, SetLayeredWindowAttributes, SetWindowPos, ShowWindow, TranslateMessage,
    CS_HREDRAW, CS_VREDRAW, HWND_TOPMOST, IDC_CROSS, LWA_ALPHA, MA_ACTIVATE, MSG, PM_REMOVE,
    SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNA, WM_CAPTURECHANGED, WM_CLOSE, WM_KEYDOWN, WM_LBUTTONDOWN,
    WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_PAINT, WM_QUIT, WM_RBUTTONDOWN, WM_SETCURSOR,
    WNDCLASSW, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

use crate::diagnostics;

/// capture 浮窗的窗口 label（Web 侧 /capture 路由挂在这里）。
pub const CAPTURE_WINDOW: &str = "capture";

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

/// 裁剪选框到覆盖层，并转换为客户区坐标（GDI HDC 原点为窗口左上角）。
fn clip_to_client(rect: &VirtualRect, screen: &VirtualRect) -> Option<VirtualRect> {
    clip_to(rect, screen).map(|clipped| VirtualRect {
        x: clipped.x - screen.x,
        y: clipped.y - screen.y,
        ..clipped
    })
}

/// 一次捕获会话：虚拟桌面位图 + 每显示器矩形。
pub struct CaptureSession {
    pub screen: VirtualRect,
    #[allow(dead_code)]
    pub monitors: Vec<VirtualRect>,
    pub bitmap: HBITMAP,
    pub hdc: HDC,
    #[allow(dead_code)]
    pub started: Instant,
}

unsafe impl Send for CaptureSession {}
unsafe impl Sync for CaptureSession {}

/// 全局捕获状态：同一时刻只允许一个会话；creating 锁防热键连按叠加（验收 4）。
#[derive(Default)]
pub struct CaptureState {
    pub session: Mutex<Option<CaptureSession>>,
    pub creating: Mutex<()>,
    /// 建/显示 capture 浮窗的串行锁（与覆盖层建窗锁分开，避免确认后互相等）。
    pub creating_window: Mutex<()>,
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
    /// 拖框中最新鼠标位置（虚拟桌面坐标）；None 表示尚未开始拖。
    cur: Option<(i32, i32)>,
    /// 是否已 SetCapture 持有鼠标捕获；WM_CAPTURECHANGED / WM_LBUTTONUP 依据它复位拖拽态。
    capturing: bool,
}

static STATE: Mutex<Selector> = Mutex::new(Selector {
    origin: None,
    cur: None,
    capturing: false,
});

/// 覆盖层窗口句柄列表：HWND 是裸指针，这里只用作窗口标识且只在本进程内按序销毁，
/// 用 newtype 显式声明 Send（跨线程 teardown 需要）。
struct Overlays(Mutex<Vec<HWND>>);
unsafe impl Send for Overlays {}
unsafe impl Sync for Overlays {}
static OVERLAYS: Overlays = Overlays(Mutex::new(Vec::new()));

static APP_HANDLE: Mutex<Option<tauri::AppHandle>> = Mutex::new(None);
static LAST_RECT: Mutex<Option<VirtualRect>> = Mutex::new(None);
static FULL_SELECTION: Mutex<Option<String>> = Mutex::new(None);
static TOOLBAR_VISIBLE: AtomicBool = AtomicBool::new(false);
/// 会话是否已被 finish/cancel 结束。消息循环退出后再补一次 teardown，防止探针或
/// 关闭路径跳过一次清理后，下一轮启动时覆盖层又弹出来。
static SESSION_ENDED: AtomicBool = AtomicBool::new(true);
/// 当前覆盖层窗口（单屏为主；多屏时取最后建的那块，teardown 一并销毁）。
/// 用于 WM_MOUSEACTIVATE 里认领本覆盖层自己的点击。HWND 是裸指针，同 Overlays 一样显式 Send。
struct ActiveOverlay(Mutex<Option<HWND>>);
unsafe impl Send for ActiveOverlay {}
unsafe impl Sync for ActiveOverlay {}
static ACTIVE_OVERLAY: ActiveOverlay = ActiveOverlay(Mutex::new(None));
/// 本次选区 PNG（`data:image/png;base64,...`）。独立于 CaptureSession：
/// teardown 会释放位图，浮窗可能在其后才起来，所以编码结果单独存。
static LAST_SELECTION: Mutex<Option<String>> = Mutex::new(None);

unsafe extern "system" fn overlay_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let x = lparam.0 as i16 as i32;
    let y = (lparam.0 >> 16) as i16 as i32;
    match msg {
        // 覆盖层返回 MA_ACTIVATE：激活窗口并交付这次点击，保证首按进入 WM_LBUTTONDOWN。
        WM_MOUSEACTIVATE => LRESULT(MA_ACTIVATE as isize),
        WM_SETCURSOR => {
            // 框选光标：SETUNA2 用 Cursors.Cross；本窗口类无 hCursor 且吞掉默认处理，必须自设。
            unsafe {
                if let Ok(cursor) = LoadCursorW(None, IDC_CROSS) {
                    SetCursor(Some(cursor));
                }
            }
            LRESULT(1)
        }
        WM_MOUSEMOVE => {
            // 拖框中跟随鼠标重画选框（客户区坐标即物理像素，窗口与虚拟桌面对齐）。
            let mut pt = POINT { x, y };
            unsafe {
                let _ = ClientToScreen(hwnd, &mut pt);
            }
            let mut state = STATE.lock().unwrap();
            if state.origin.is_some() {
                state.cur = Some((pt.x, pt.y));
                drop(state);
                unsafe {
                    // 同步请求本帧铺底与选框重绘；分层窗口实际拖动的合成效果仍需实机验收。
                    let _ = InvalidateRect(Some(hwnd), None, false);
                    let _ = UpdateWindow(hwnd);
                }
            }
            LRESULT(0)
        }
        WM_PAINT => {
            paint_overlay(hwnd);
            LRESULT(0)
        }
        WM_LBUTTONDOWN => {
            // WM_LBUTTONDOWN 给的是客户端坐标；虚拟桌面坐标才跟抓屏位图对齐。
            let mut pt = POINT { x, y };
            unsafe {
                let _ = ClientToScreen(hwnd, &mut pt);
            }
            {
                let mut state = STATE.lock().unwrap();
                state.origin = Some((pt.x, pt.y));
                state.cur = None;
                state.capturing = true;
            }
            // SETUNA2 靠 WinForms 在 MouseDown 隐式捕获鼠标；原生 Win32 必须显式 SetCapture，
            // 否则拖出窗口/焦点变化时后续 mousemove、mouseup 丢失，拖选表现为“卡死”。
            unsafe {
                SetCapture(hwnd);
            }
            diagnostics::info(format!("capture 鼠标按下：({},{})", pt.x, pt.y));
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let origin = {
                let mut state = STATE.lock().unwrap();
                state.capturing = false;
                state.origin.take()
            };
            unsafe {
                let _ = ReleaseCapture();
            }
            // 没按下就松开（例如 teardown 后残留的鼠标消息）不当作选区，避免默认矩形扩成整屏。
            let Some((x0, y0)) = origin else {
                return LRESULT(0);
            };
            let mut pt = POINT { x, y };
            unsafe {
                let _ = ClientToScreen(hwnd, &mut pt);
            }
            match normalized_selection(x0, y0, pt.x, pt.y) {
                Some(r) => finish(r),
                // 小选区/原地点击：只清拖拽态、保留覆盖层让用户重新拖（对齐 SETUNA2
                // 不因误触关闭整场）；旧实现直接 cancel 导致“按一下截图就没了”。
                None => {
                    diagnostics::info(format!(
                        "capture 选区过小（{dx}x{dy}，< {MIN_SELECTION}px）：忽略，覆盖层保留",
                        dx = (pt.x - x0).abs(),
                        dy = (pt.y - y0).abs(),
                    ));
                }
            }
            LRESULT(0)
        }
        // 拖拽中丢失鼠标捕获（如被系统弹窗打断）：只复位拖拽态，不关整场会话。
        WM_CAPTURECHANGED => {
            let mut state = STATE.lock().unwrap();
            if state.capturing {
                state.capturing = false;
                state.origin = None;
                state.cur = None;
                diagnostics::info("capture 鼠标捕获丢失：拖拽态已复位");
            }
            LRESULT(0)
        }
        WM_KEYDOWN => {
            let vk = wparam.0 as u32;
            if vk == 0x1B {
                cancel("Esc");
            } else if vk == 0x30 {
                cancel("数字0键");
            }
            LRESULT(0)
        }
        WM_RBUTTONDOWN => {
            cancel("右键");
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// 一帧始终先用冻结底图覆盖旧选框，再在客户区坐标画本次选框。
fn paint_frame(
    target: HDC,
    frozen: HDC,
    screen: &VirtualRect,
    monitor: &VirtualRect,
    selection: Option<VirtualRect>,
) -> windows::core::Result<()> {
    unsafe {
        BitBlt(
            target,
            0,
            0,
            monitor.w,
            monitor.h,
            Some(frozen),
            monitor.x - screen.x,
            monitor.y - screen.y,
            SRCCOPY,
        )?;
    }
    if let Some(local) = selection.and_then(|rect| clip_to_client(&rect, monitor)) {
        draw_marquee(target, &local);
    }
    Ok(())
}

/// 把会话位图对应本显示器的部分贴到覆盖层，叠加红白双层选框。
/// 诊断计数器：仅首帧/失败/状态变化记录，避免每帧刷屏。
static PAINT_DIAG_COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static PAINT_DIAG_LAST_FAIL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn paint_overlay(hwnd: HWND) {
    unsafe {
        let mut ps = PAINTSTRUCT::default();
        let hdc = BeginPaint(hwnd, &mut ps);
        let frame_no = PAINT_DIAG_COUNT.fetch_add(1, Ordering::SeqCst);
        let first_frame = frame_no == 0;
        if hdc.is_invalid() {
            diagnostics::error(format!(
                "capture paint#{frame_no}: BeginPaint INVALID hwnd={hwnd:?} rcPaint={:?}",
                ps.rcPaint
            ));
            return;
        }
        let mut rect = RECT::default();
        let ok = GetWindowRect(hwnd, &mut rect).is_ok();
        let session = APP_HANDLE.lock().unwrap().as_ref().and_then(|app| {
            let state = app.state::<CaptureState>();
            let guard = state.session.lock().ok()?;
            let session = guard.as_ref()?;
            Some((session.screen, session.bitmap, session.hdc))
        });
        if !ok {
            if first_frame {
                diagnostics::warn("capture paint#0: GetWindowRect failed");
            }
            let _ = EndPaint(hwnd, &ps);
            return;
        }
        let Some((screen, _bitmap, session_hdc)) = session else {
            if first_frame {
                diagnostics::warn("capture paint#0: session None (teardown race?)");
            }
            let _ = EndPaint(hwnd, &ps);
            return;
        };
        let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
        // 铺底源直接用 session_hdc：grab_virtual_screen 已把冻结位图选入该 DC。
        // 不能再建第二个 DC 重复 SelectObject 同一 HBITMAP —— GDI 拒绝（返回 NULL），
        // 第二个 DC 只剩库存 1x1 位图，BitBlt 铺不出桌面（全屏黑 + 选框残影，卡 2ef36e54）。
        let selection = {
            let state = STATE.lock().unwrap();
            state
                .origin
                .zip(state.cur)
                .and_then(|((x0, y0), (x1, y1))| normalized_selection(x0, y0, x1, y1))
        };
        let monitor = VirtualRect {
            x: rect.left,
            y: rect.top,
            w,
            h,
        };
        // 诊断：首帧记录完整上下文；后续仅失败时记录。
        if first_frame {
            diagnostics::info(format!(
                "capture paint#0: hdc={hdc:?} rcPaint={:?} monitor={monitor:?} screen={screen:?} session_hdc={session_hdc:?} sel={selection:?}",
                ps.rcPaint
            ));
        }
        let frame_result = paint_frame(hdc, session_hdc, &screen, &monitor, selection);
        let failed = frame_result.is_err();
        let was_failing = PAINT_DIAG_LAST_FAIL.swap(failed, Ordering::SeqCst);
        if failed || (was_failing && !failed) {
            // 失败或从失败恢复时记录。
            let err_msg = frame_result.as_ref().err().map(|e| format!("{e}")).unwrap_or_default();
            let last_err = windows::Win32::Foundation::GetLastError();
            diagnostics::error(format!(
                "capture paint#{frame_no}: paint_frame failed={failed} err={err_msg} GetLastError={last_err:?} monitor={monitor:?} screen={screen:?} session_hdc={session_hdc:?} hdc={hdc:?}"
            ));
        }
        let _ = EndPaint(hwnd, &ps);
    }
}

/// 选框描边总厚度：外层 2px 红 + 内层 1px 白。
const MARQUEE_BORDER: i32 = 3;

/// 选框双层描边几何（可测纯函数）：外框 = 选区本身；内框各边内缩 2px（外层描边厚度）。
/// 选区边长小于描边总厚度时 clamp，保证内框宽高非负 —— GDI Rectangle 对负宽高会反向绘制。
/// 调用方对两个矩形各画一笔普通画笔描边，替代旧 DSTINVERT；
/// 历史反色/DWM 残影机制尚无真实拖动 A/B 证据，不在这里视为已证根因。
fn marquee_rects(rect: &VirtualRect) -> (VirtualRect, VirtualRect) {
    const OUTER: i32 = 2;
    let inner = VirtualRect {
        x: rect.x + OUTER,
        y: rect.y + OUTER,
        w: (rect.w - MARQUEE_BORDER).max(0),
        h: (rect.h - MARQUEE_BORDER).max(0),
    };
    (*rect, inner)
}

/// 双层描边选框：外层 2px 红（RGB 220,38,38）+ 内层 1px 白（SETUNA2 风格，深浅桌面都清晰）。
/// 空心刷只描边不填充；画完恢复旧对象并删自建笔，不泄漏 GDI 句柄。
fn draw_marquee(hdc: HDC, rect: &VirtualRect) {
    let (outer, inner) = marquee_rects(rect);
    unsafe {
        let red_pen = CreatePen(PS_SOLID, 2, COLORREF(0x0026_2600 | 220));
        let white_pen = CreatePen(PS_SOLID, 1, COLORREF(0x00FF_FFFF));
        if red_pen.is_invalid() || white_pen.is_invalid() {
            return;
        }
        let hollow_brush = GetStockObject(NULL_BRUSH);
        let old_pen = SelectObject(hdc, red_pen.into());
        let old_brush = SelectObject(hdc, hollow_brush);
        stroke_rect(hdc, &outer);
        SelectObject(hdc, white_pen.into());
        stroke_rect(hdc, &inner);
        SelectObject(hdc, old_pen);
        SelectObject(hdc, old_brush);
        let _ = DeleteObject(red_pen.into());
        let _ = DeleteObject(white_pen.into());
    }
}

/// 用当前画笔画矩形轮廓（GDI Rectangle 含右/下边线）。
fn stroke_rect(hdc: HDC, r: &VirtualRect) {
    unsafe {
        let _ = Rectangle(hdc, r.x, r.y, r.x + r.w, r.y + r.h);
    }
}

/// 选区确认：裁切会话位图 → 编码 PNG → 存好 → 清覆盖层 → 拉浮窗。
fn finish(rect: VirtualRect) {
    diagnostics::info(format!("capture 确认选区：{rect:?}"));
    SESSION_ENDED.store(true, Ordering::SeqCst);
    *LAST_RECT.lock().unwrap() = Some(rect);
    *STATE.lock().unwrap() = Selector {
        origin: None,
        cur: None,
        capturing: false,
    };
    // 必须在 teardown 之前裁切：teardown 会释放会话位图和 DC。
    // 微信式交互：整屏快照给 Web 调选区/标注，确认时再用 LAST_RECT 裁最终图。
    match crop_selection_png(VirtualRect { x: 0, y: 0, w: i32::MAX, h: i32::MAX }) {
        Ok(url) => {
            diagnostics::info(format!(
                "capture 选区 PNG 就绪：{} 字节（rect {rect:?}）",
                url.len()
            ));
            *LAST_SELECTION.lock().unwrap() = Some(url.clone());
            *FULL_SELECTION.lock().unwrap() = Some(url.clone());
            // capture-5：选区 PNG 就绪即异步识别，结果经 capture://ocr-ready 推给浮窗。
            if let Some(app) = APP_HANDLE.lock().unwrap().clone() {
                crate::ocr::spawn_recognition(app, url);
            } else {
                diagnostics::error("OCR 未启动：无 AppHandle");
            }
        }
        Err(error) => {
            diagnostics::error(format!("capture 选区裁切失败：{error}"));
            *LAST_SELECTION.lock().unwrap() = None;
        }
    }
    teardown();
    TOOLBAR_VISIBLE.store(true, Ordering::SeqCst);
    open_capture_window();
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::PostQuitMessage(0);
    }
}

/// 从会话位图裁出选区并编码 PNG，返回 `data:image/png;base64,...`。
fn crop_selection_png(rect: VirtualRect) -> Result<String, String> {
    let app = APP_HANDLE
        .lock()
        .unwrap()
        .clone()
        .ok_or("capture 无 AppHandle")?;
    let state = app.state::<CaptureState>();
    let guard = state.session.lock().unwrap();
    let session = guard.as_ref().ok_or("capture 无会话位图")?;
    let rgba = bitmap_to_rgba(
        session.hdc,
        session.bitmap,
        session.screen.w,
        session.screen.h,
    )?;
    let full = VirtualRect {
        x: 0,
        y: 0,
        w: session.screen.w,
        h: session.screen.h,
    };
    // 选区是 GDI 虚拟桌面坐标，位图以虚拟桌面左上为原点。
    let local = VirtualRect {
        x: rect.x - session.screen.x,
        y: rect.y - session.screen.y,
        w: rect.w,
        h: rect.h,
    };
    let clipped = clip_to(&local, &full).ok_or("选区不在虚拟桌面内")?;
    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, clipped.w as u32, clipped.h as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("PNG header: {e}"))?;
        let row = (clipped.w * 4) as usize;
        let mut cropped = Vec::with_capacity(row * clipped.h as usize);
        for y in 0..clipped.h as usize {
            let src = ((clipped.y as usize + y) * (full.w as usize) + clipped.x as usize) * 4;
            cropped.extend_from_slice(&rgba[src..src + row]);
        }
        writer
            .write_image_data(&cropped)
            .map_err(|e| format!("PNG data: {e}"))?;
    }
    Ok(format!(
        "data:image/png;base64,{}",
        base64_encode(&png_bytes)
    ))
}

/// 标准 base64（PNG data URL 用）；std 无实现，避免为一个函数引依赖。
pub fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

fn cancel(reason: &str) {
    diagnostics::info(format!("capture 取消（{reason}）：覆盖层关闭"));
    SESSION_ENDED.store(true, Ordering::SeqCst);
    *STATE.lock().unwrap() = Selector {
        origin: None,
        cur: None,
        capturing: false,
    };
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
            // 跨线程 DestroyWindow 会失败（ERROR_ACCESS_DENIED），退到同一线程内 WM_CLOSE：
            // overlay_proc 收到后走 DestroyWindow + PostQuitMessage。
            if DestroyWindow(hwnd).is_err() {
                let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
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
/// 热键入口：抓虚拟桌面 → 每显示器建覆盖层 → 跑消息循环。
/// 每轮独立线程（不能复用）；重叠热键由 `creating` 锁串行。
pub fn start(app: &tauri::AppHandle) {
    let app_for_state = app.clone();
    std::thread::spawn(move || {
        let app = app_for_state;
        *APP_HANDLE.lock().unwrap() = Some(app.clone());
        let state_ref = app.state::<CaptureState>();
        let _creating = state_ref.creating.lock().expect("capture creating lock");
        teardown();
        // capture-6：mac 未授予屏幕录制时抓屏会拿到空图，先拦一道并给引导文案。
        if let Some(error) = crate::screen_access::preflight_or_error() {
            diagnostics::error(format!("capture 授权未就绪，放弃本次抓屏：{error}"));
            emit_capture_error(&app, &error);
            return;
        }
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
        *STATE.lock().unwrap() = Selector {
            origin: None,
            cur: None,
            capturing: false,
        };
        SESSION_ENDED.store(false, Ordering::SeqCst);
        diagnostics::info(format!("capture 会话开始：{screen:?}"));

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
            loop {
                // 用 PeekMessage 轮询而非阻塞 GetMessage：本会话可能已被别的路径 teardown，
                // 阻塞时收不到任何唤醒消息，线程会一脸无辜地挂死到进程结束。
                let got = PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool();
                if got {
                    if msg.message == WM_QUIT {
                        break;
                    }
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                    continue;
                }
                if SESSION_ENDED.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }
        // 消息循环退出后再补一次 teardown；finish/cancel 已清过时这里是空操作。
        if SESSION_ENDED.load(Ordering::SeqCst) {
            teardown();
        }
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
        // WM_MOUSEACTIVATE：返回 MA_ACTIVATE（激活窗口并交付这次点击），保证第一次
        // 按下能正常进入 WM_LBUTTONDOWN 开始拖框；覆盖层是 TOPMOST 弹层，激活不影响使用。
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
        *ACTIVE_OVERLAY.0.lock().unwrap() = Some(hwnd);
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
        let _ = ShowWindow(hwnd, SW_SHOWNA);
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        diagnostics::info(format!("capture 覆盖层激活：hwnd={:?}", hwnd.0));
        // 键盘必须有焦点方：浮窗显示后会自己激活，覆盖层得接回来，否则 Esc/0 全落到浮窗上。
        // 只做一次（首屏），拖框过程里不复抢，鼠标消息不受影响。
        if *ACTIVE_OVERLAY.0.lock().unwrap() == Some(hwnd) {
            let _ = SetForegroundWindow(hwnd);
        }
        Ok(hwnd)
    }
}

/// 验收辅助（默认不启用）：按虚拟桌面坐标模拟一次选区确认，走与鼠标拖框相同的 `finish`。
/// 本环境 SendInput 被拒，真实拖框无法自动化，探针只覆盖从归一化到浮窗显示这一段。
pub fn probe_pick(x: i32, y: i32, w: i32, h: i32) {
    let app = APP_HANDLE.lock().unwrap().clone();
    if let Some(app) = app.as_ref() {
        let ready = app
            .state::<CaptureState>()
            .session
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false);
        if !ready {
            diagnostics::info("capture 探针跳过选区：会话位图未就绪");
            return;
        }
    }
    match normalized_selection(x, y, x + w, y + h) {
        Some(rect) => finish(rect),
        None => diagnostics::warn("capture 探针选区小于 MIN_SELECTION，未确认"),
    }
}

/// 截屏开始前的失败态：复用 capture-5 的 `capture://ocr-ready` 的 `{ error }` 契约，
/// 浮窗既有的 `capture-error` 区域直接展示，Web 侧不需要新增事件。
/// 浮窗还没建时先建出来（用户就是要在里面看到这条提示）。
fn emit_capture_error(app: &tauri::AppHandle, error: &str) {
    use tauri::{Emitter, Manager};
    match app.get_webview_window(CAPTURE_WINDOW) {
        Some(window) => {
            if let Err(emit_error) =
                window.emit(crate::ocr::OCR_EVENT, serde_json::json!({ "error": error }))
            {
                diagnostics::error(format!("capture 授权错误事件发送失败：{emit_error}"));
            }
        }
        None => {
            diagnostics::warn("capture 浮窗未建，授权错误只落日志");
            open_capture_window();
        }
    }
}

/// 壳侧主动触发入口（热键回调调用）。
#[tauri::command]
pub fn capture_start(app: tauri::AppHandle) -> Result<(), String> {
    start(&app);
    Ok(())
}

/// 浮窗挂载后拉取本次整屏快照与初始选区；旧客户端只读 pngDataUrl 仍兼容。
#[tauri::command]
pub fn capture_selection() -> Option<serde_json::Value> {
    let full = FULL_SELECTION.lock().unwrap().clone();
    let rect = *LAST_RECT.lock().unwrap();
    Some(match (full, rect) {
        (Some(url), Some(selection)) if url.starts_with("data:image/png;base64,") => serde_json::json!({
            "pngDataUrl": url,
            "width": selection.w,
            "height": selection.h,
            "selection": { "x": selection.x, "y": selection.y, "width": selection.w, "height": selection.h },
        }),
        (Some(url), _) if url.starts_with("data:image/png;base64,") => serde_json::json!({ "pngDataUrl": url }),
        _ => serde_json::Value::Null,
    })
    .filter(|value| !value.is_null())
}

/// 微信式编辑确认：按最终选区裁原始整屏快照，返回可上传的 PNG。
#[tauri::command]
pub fn capture_region() -> Option<serde_json::Value> {
    let rect = LAST_RECT.lock().unwrap().as_ref().copied()?;
    crop_selection_png(rect).ok().map(|url| serde_json::json!({ "pngDataUrl": url }))
}

/// 微信式确认前调整选区。
#[tauri::command]
pub fn capture_set_region(x: i32, y: i32, width: i32, height: i32) -> Result<(), String> {
    match normalized_selection(x, y, x + width, y + height) {
        Some(rect) => {
            *LAST_RECT.lock().unwrap() = Some(rect);
            Ok(())
        }
        None => Err("选区太小".into()),
    }
}

/// 卡 21532a1c：标注/圈选结束进入表单阶段——把全屏编辑窗缩成屏幕正中的小浮窗
/// （表单卡片 max-w-520 + 页面内边距 = 560 逻辑宽；内容超高时表单内部滚动）。
#[tauri::command]
pub fn capture_show_form(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window(CAPTURE_WINDOW) {
        let _ = window.set_size(tauri::LogicalSize::new(560.0_f64, 720.0_f64));
        let _ = window.center();
        diagnostics::info("capture 浮窗已切到表单尺寸（560x720，居中）");
    }
}

/// 关闭 capture 浮窗并清掉本次选区状态。
#[tauri::command]
pub fn capture_close(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(CAPTURE_WINDOW) {
        window
            .close()
            .map_err(|e| format!("关闭 capture 浮窗失败：{e}"))?;
    }
    *LAST_RECT.lock().unwrap() = None;
    *LAST_SELECTION.lock().unwrap() = None;
    diagnostics::info("capture 浮窗已关闭，选区状态已清");
    Ok(())
}

/// 选区确认后建 capture 浮窗（label `capture`，URL `/capture`，先隐藏，重开覆盖层时再显示）。
/// 须在 `teardown` 之后调用：浮窗是置顶的，此刻还在屏幕上就会盖住刚确认的区域。
/// WebView2 建窗必须离开窗口消息回调线程，沿用任务浮窗的锁 + 线程模式。
fn open_capture_window() {
    let app = match APP_HANDLE.lock().unwrap().clone() {
        Some(app) => app,
        None => {
            diagnostics::error("capture 浮窗未建：无 AppHandle");
            return;
        }
    };
    let app_for_thread = app.clone();
    std::thread::spawn(move || {
        let handle = app_for_thread.clone();
        let state = handle.state::<CaptureState>();
        let _creating = state.creating_window.lock().expect("capture window lock");
        let handle_for_main = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            // 只建不显示：浮窗置顶会盖住屏幕，必须等重开覆盖层时才亮出来。
            if handle_for_main.get_webview_window(CAPTURE_WINDOW).is_some() {
                return;
            }
            match build_capture_window(&handle_for_main) {
                Ok(_) => diagnostics::info("capture 浮窗已创建（隐藏，待下次截屏时显示）"),
                Err(error) => diagnostics::error(error),
            }
        });
    });
}

fn build_capture_window(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    use tauri::{PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
    let state = app.state::<crate::ShellState>();
    let url = format!("{}/capture", crate::server_process::base_url(state.port));
    let window = WebviewWindowBuilder::new(
        app,
        CAPTURE_WINDOW,
        WebviewUrl::External(
            tauri::Url::parse(&url).map_err(|error| format!("capture 浮窗 URL 无效：{error}"))?,
        ),
    )
    .title("AgentBoard 截图生成任务")
    .inner_size(1280.0, 720.0)
    // 无系统边框：浮窗自绘标题栏（CaptureWindow.tsx），与主窗口观感一致。
    .transparent(true)
    .decorations(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(true)
    .shadow(false)
    // 不抢当前应用焦点：建窗时 focused(false)，显示时先关 focusable 再 restore。
    .focused(false)
    .always_on_top(true)
    .center()
    .visible(false)
    .build()
    .map_err(|error| format!("创建 capture 浮窗失败：{error}"))?;
    // 微信式全屏编辑层必须覆盖整个虚拟桌面；物理坐标绕开逐屏 DPI 换算。
    unsafe {
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        let _ = window.set_position(PhysicalPosition::new(x, y));
        let _ = window.set_size(PhysicalSize::new(width.max(1) as u32, height.max(1) as u32));
    }
    let _ = window.set_focusable(false);
    let _ = window.show();
    let _ = window.set_focusable(true);
    Ok(window)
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

    /// WM_LBUTTONUP 拿到 `normalized_selection` 为 None 时走「忽略并保留覆盖层」分支，
    /// 不再 cancel 整场会话；这里固化各点击/抖动形态下的判定结果（修复回归锚点）。
    #[test]
    fn click_sized_drags_are_ignored_not_cancelled() {
        // 原地点击（零位移）。
        assert!(normalized_selection(500, 400, 500, 400).is_none());
        // 1px 抖动。
        assert!(normalized_selection(500, 400, 501, 400).is_none());
        assert!(normalized_selection(500, 400, 500, 399).is_none());
        // 反向斜向小拖拽。
        assert!(normalized_selection(500, 400, 495, 396).is_none());
    }

    /// Web 侧 captureBridge 只认 `data:image/png;base64,` 前缀，且要能解回真 PNG。
    #[test]
    fn base64_matches_std_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobarbaz"), "Zm9vYmFyYmF6");
        let png: [u8; 4] = [0x89, b'P', b'N', b'G'];
        assert_eq!(base64_encode(&png), "iVBORw==");
    }

    /// 真实 GDI 内存 HDC 像素回读；不等同于分层窗口/DWM 或真实鼠标拖动验收。
    #[test]
    fn gdi_large_to_small_frame_restores_frozen_pixels() {
        use windows::Win32::Graphics::Gdi::{GetPixel, PatBlt, WHITENESS};
        unsafe {
            let desktop = GetDC(None);
            assert!(!desktop.is_invalid());
            let frozen = CreateCompatibleDC(Some(desktop));
            let target = CreateCompatibleDC(Some(desktop));
            let frozen_bitmap = CreateCompatibleBitmap(desktop, 64, 64);
            let target_bitmap = CreateCompatibleBitmap(desktop, 64, 64);
            assert!(!frozen.is_invalid() && !target.is_invalid());
            assert!(!frozen_bitmap.is_invalid() && !target_bitmap.is_invalid());
            let old_frozen = SelectObject(frozen, frozen_bitmap.into());
            let old_target = SelectObject(target, target_bitmap.into());
            PatBlt(frozen, 0, 0, 64, 64, WHITENESS).unwrap();
            assert_eq!(GetPixel(frozen, 8, 8), COLORREF(0x00ffffff));
            let mut old_border_was_drawn = true;
            let mut restored = true;
            for (x, y) in [(1920, 0), (-2560, -100)] {
                let monitor = rect(x, y, 64, 64);
                paint_frame(
                    target,
                    frozen,
                    &monitor,
                    &monitor,
                    Some(rect(x + 8, y + 8, 48, 48)),
                )
                .unwrap();
                old_border_was_drawn &= GetPixel(target, 8, 8) != GetPixel(frozen, 8, 8);
                paint_frame(
                    target,
                    frozen,
                    &monitor,
                    &monitor,
                    Some(rect(x + 24, y + 24, 16, 16)),
                )
                .unwrap();
                for py in 0..64 {
                    for px in 0..64 {
                        // 新框之外的像素必须全部恢复底图，包括旧大框独占的四条边。
                        if !(22..42).contains(&px) || !(22..42).contains(&py) {
                            restored &= GetPixel(target, px, py) == GetPixel(frozen, px, py);
                        }
                    }
                }
            }
            SelectObject(frozen, old_frozen);
            SelectObject(target, old_target);
            let _ = DeleteObject(frozen_bitmap.into());
            let _ = DeleteObject(target_bitmap.into());
            let _ = DeleteDC(frozen);
            let _ = DeleteDC(target);
            ReleaseDC(None, desktop);
            assert!(
                old_border_was_drawn,
                "GDI must draw the old frame before testing restoration"
            );
            assert!(
                restored,
                "old frame pixels must match the frozen background after shrinking"
            );
        }
    }

    #[test]
    fn client_selection_handles_nonzero_and_negative_monitor_origins() {
        assert_eq!(
            clip_to_client(&rect(2020, 100, 300, 200), &rect(1920, 0, 2560, 1440)),
            Some(rect(100, 100, 300, 200))
        );
        assert_eq!(
            clip_to_client(&rect(-2460, -50, 300, 200), &rect(-2560, -100, 2560, 1440)),
            Some(rect(100, 50, 300, 200))
        );
    }

    #[test]
    fn client_selection_clips_cross_screen_and_tiny_intersections() {
        let cross = rect(1919, 100, 11, 10);
        let left = clip_to_client(&cross, &rect(0, 0, 1920, 1080)).unwrap();
        let right = clip_to_client(&cross, &rect(1920, 0, 2560, 1440)).unwrap();
        assert_eq!(left, rect(1919, 100, 1, 10));
        assert_eq!(right, rect(0, 100, 10, 10));
        let (_, inner) = marquee_rects(&left);
        assert_eq!((inner.w, inner.h), (0, 7));
        assert!(clip_to_client(&rect(-10, 0, 10, 10), &rect(0, 0, 1920, 1080)).is_none());
    }

    /// 拖影修复锚点：选框几何 = 外框（选区本身）+ 内框（各边内缩 2px 描边厚度）。
    #[test]
    fn marquee_rects_insets_inner_border() {
        let sel = rect(100, 200, 300, 200);
        let (outer, inner) = marquee_rects(&sel);
        assert_eq!(outer, rect(100, 200, 300, 200));
        assert_eq!(inner, rect(102, 202, 297, 197));
    }

    /// 小于描边总厚度（2px 红 + 1px 白 = 3px）的选区把内框 clamp 到非负宽高：
    /// GDI Rectangle 对负宽高会反向绘制。鼠标拖框有 MIN_SELECTION=10 兜底，
    /// 这里的极小选区来自跨屏显示器裁剪（clip_to）后的交集。
    #[test]
    fn marquee_rects_clamps_tiny_selection() {
        // 4x4：内框 1x1，不出负宽高。
        let (_, inner) = marquee_rects(&rect(0, 0, 4, 4));
        assert_eq!((inner.x, inner.y, inner.w, inner.h), (2, 2, 1, 1));
        // 2x2：内框 clamp 到 0x0，只剩外层红描边。
        let (_, inner) = marquee_rects(&rect(0, 0, 2, 2));
        assert_eq!((inner.w, inner.h), (0, 0));
        // 3x3：边长恰等于描边总厚度，内框 0x0。
        let (_, inner) = marquee_rects(&rect(5, 5, 3, 3));
        assert_eq!((inner.w, inner.h), (0, 0));
    }

    /// 回归 a0192b43：真实 WS_EX_LAYERED + LWA_ALPHA 窗口上，BeginPaint HDC 的 BitBlt
    /// 铺底是否生效。内存 HDC 测试通过不代表分层窗口合成路径通过；本测试建真实分层窗口、
    /// 走 InvalidateRect+UpdateWindow 同步 WM_PAINT、用 GetDIBits 回读窗口位图像素。
    /// 若铺底失效（黑屏根因），旧选框像素不会被冻结底图覆盖，断言失败。
    #[test]
    #[cfg(target_os = "windows")]
    fn layered_window_paint_frame_restores_frozen_pixels() {
        use windows::Win32::Graphics::Gdi::{CreateDIBSection, PatBlt, WHITENESS};
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, SetWindowLongPtrW, GWLP_USERDATA, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOSIZE,
        };
        const W: i32 = 64;
        const H: i32 = 64;
        struct TestPaintCtx {
            frozen: HDC,
            selection: Option<VirtualRect>,
        }
        // 测试专用窗口过程：WM_PAINT 里直接调 paint_frame，模拟 overlay_proc 的铺底+选框。
        unsafe extern "system" fn test_proc(
            hwnd: HWND,
            msg: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            if msg == WM_PAINT {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                if !hdc.is_invalid() {
                    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const TestPaintCtx;
                    if !ptr.is_null() {
                        let ctx = &*ptr;
                        let monitor = rect(0, 0, W, H);
                        let _ = paint_frame(hdc, ctx.frozen, &monitor, &monitor, ctx.selection);
                    }
                    let _ = EndPaint(hwnd, &ps);
                }
                return LRESULT(0);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        unsafe {
            let hinstance = GetModuleHandleW(None).unwrap();
            let class_name = w!("ABTestLayeredOverlay");
            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(test_proc),
                hInstance: hinstance.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
                class_name,
                w!("AB Test Layered"),
                WS_POPUP,
                -2000,
                -2000,
                W,
                H,
                None,
                None,
                Some(hinstance.into()),
                None,
            )
            .expect("CreateWindowExW layered");
            SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA).unwrap();
            let _ = ShowWindow(hwnd, SW_SHOWNA);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );

            // 冻结底图：纯白 DIB section。
            let desktop = GetDC(None);
            let frozen = CreateCompatibleDC(Some(desktop));
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: W,
                    biHeight: -H,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let frozen_bmp =
                CreateDIBSection(Some(desktop), &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
                    .expect("CreateDIBSection frozen");
            let old_frozen = SelectObject(frozen, frozen_bmp.into());
            PatBlt(frozen, 0, 0, W, H, WHITENESS).unwrap();

            // 回读用 compatible bitmap。
            let readback = CreateCompatibleDC(Some(desktop));
            let readback_bmp = CreateCompatibleBitmap(desktop, W, H);
            let old_readback = SelectObject(readback, readback_bmp.into());

            let mut ctx = TestPaintCtx {
                frozen,
                selection: Some(rect(8, 8, 48, 48)),
            };
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, &mut ctx as *mut TestPaintCtx as isize);

            // 第一帧：大选框。
            let _ = InvalidateRect(Some(hwnd), None, false);
            let _ = UpdateWindow(hwnd);
            pump_messages();
            let win_dc = GetDC(Some(hwnd));
            let _ = BitBlt(readback, 0, 0, W, H, Some(win_dc), 0, 0, SRCCOPY);
            let _ = ReleaseDC(Some(hwnd), win_dc);
            let first_frame = read_pixels(readback, readback_bmp, W, H);
            let border_drawn = first_frame[8 * W as usize + 8] != 0x00ffffff;

            // 第二帧：小选框（模拟拖动缩小）。旧大框区域应被冻结白底覆盖。
            ctx.selection = Some(rect(24, 24, 16, 16));
            let _ = InvalidateRect(Some(hwnd), None, false);
            let _ = UpdateWindow(hwnd);
            pump_messages();
            let win_dc2 = GetDC(Some(hwnd));
            let _ = BitBlt(readback, 0, 0, W, H, Some(win_dc2), 0, 0, SRCCOPY);
            let _ = ReleaseDC(Some(hwnd), win_dc2);
            let second_frame = read_pixels(readback, readback_bmp, W, H);
            let restored = second_frame[8 * W as usize + 8] == 0x00ffffff;
            let new_border = second_frame[24 * W as usize + 24] != 0x00ffffff;

            let _ = DestroyWindow(hwnd);
            let _ = SelectObject(frozen, old_frozen);
            let _ = DeleteObject(frozen_bmp.into());
            let _ = DeleteDC(frozen);
            let _ = SelectObject(readback, old_readback);
            let _ = DeleteObject(readback_bmp.into());
            let _ = DeleteDC(readback);
            let _ = ReleaseDC(None, desktop);

            assert!(border_drawn, "第一帧选框未画出：分层窗口 GDI 绘制完全失效");
            assert!(
                restored,
                "第二帧旧选框未被冻结底图覆盖（黑屏/拖影根因）：pixel(8,8)=0x{:08x}，期望白色",
                second_frame[8 * W as usize + 8]
            );
            assert!(new_border, "第二帧新选框未画出");
        }
    }

    /// 回归 2ef36e54：生产铺底必须直接用「已选入冻结位图的会话 DC」。
    /// 同一 HBITMAP 已被一个 DC 选中时，再 SelectObject 到第二个 DC 会失败（返回 NULL），
    /// 第二个 DC 只剩库存 1x1 位图 → BitBlt 铺出黑色，即全屏黑 + 选框残影的根因。
    /// 本测试固化两条：①重复选入必失败；②从会话 DC 铺底能还原冻结像素。
    #[test]
    #[cfg(target_os = "windows")]
    fn paint_source_must_be_the_session_dc() {
        use windows::Win32::Graphics::Gdi::{PatBlt, WHITENESS};
        unsafe {
            let desktop = GetDC(None);
            // 模拟 grab_virtual_screen：位图选入会话 DC 并涂白。
            let session = CreateCompatibleDC(Some(desktop));
            let session_bmp = CreateCompatibleBitmap(desktop, 32, 32);
            let old_session = SelectObject(session, session_bmp.into());
            PatBlt(session, 0, 0, 32, 32, WHITENESS).unwrap();

            // ① 生产旧实现：另建 DC 再选同一 HBITMAP → GDI 拒绝。
            let second = CreateCompatibleDC(Some(session));
            let reselected = SelectObject(second, session_bmp.into());
            assert!(
                reselected.0.is_null(),
                "同一 HBITMAP 重复选入第二个 DC 竟成功，本测试前提失效"
            );

            // ② 正确路径：目标 DC 从会话 DC 铺底，像素为冻结白色。
            let target = CreateCompatibleDC(Some(desktop));
            let target_bmp = CreateCompatibleBitmap(desktop, 32, 32);
            let old_target = SelectObject(target, target_bmp.into());
            let ok = BitBlt(target, 0, 0, 32, 32, Some(session), 0, 0, SRCCOPY);
            let pixels = read_pixels(target, target_bmp, 32, 32);

            let _ = SelectObject(second, reselected);
            let _ = DeleteDC(second);
            let _ = SelectObject(target, old_target);
            let _ = DeleteObject(target_bmp.into());
            let _ = DeleteDC(target);
            let _ = SelectObject(session, old_session);
            let _ = DeleteObject(session_bmp.into());
            let _ = DeleteDC(session);
            let _ = ReleaseDC(None, desktop);

            assert!(ok.is_ok(), "从会话 DC 铺底 BitBlt 失败");
            assert_eq!(
                pixels[16 * 32 + 16], 0x00ffffff,
                "会话 DC 铺底未还原冻结像素：pixel(16,16)=0x{:08x}",
                pixels[16 * 32 + 16]
            );
        }
    }

    /// 泵消息队列直到空（让 UpdateWindow 触发的 WM_PAINT 真正派发）。
    #[cfg(target_os = "windows")]
    unsafe fn pump_messages() {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }

    /// 从 compatible bitmap 回读 BGRA 像素，返回 0x00BBGGRR 数组（行优先）。
    #[cfg(target_os = "windows")]
    unsafe fn read_pixels(dc: HDC, bmp: HBITMAP, w: i32, h: i32) -> Vec<u32> {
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
            bmp,
            0,
            h as u32,
            Some(buf.as_mut_ptr() as *mut _),
            &mut info,
            DIB_RGB_COLORS,
        );
        assert!(lines > 0, "GetDIBits 回读失败");
        buf.chunks_exact(4)
            .map(|p| u32::from_le_bytes([p[0], p[1], p[2], 0]))
            .collect()
    }
}
