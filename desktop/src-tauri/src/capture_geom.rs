//! 【capture-6】跨平台坐标纯函数：多显示器 + Retina 缩放下逻辑坐标 ↔ 物理像素换算。
//!
//! 为什么单独一个模块：Windows 侧捕获模块直接吃 GDI 物理像素，没有逻辑坐标这一层；
//! macOS 侧从 `NSScreen.frame`（逻辑点）到 `CGDisplayBounds` / 截图缓冲（物理像素）必须换算，
//! 而换算错误只有在双屏 + 不同缩放时才显形。这里只放不依赖任何平台 crate 的纯函数，
//! Windows 与 macOS 都能编译、都能单测 —— 换算公式在 Windows 上就先验一遍。
//!
//! 约定：
//! - 逻辑坐标（`Point`）是 AppKit / 事件系统给的点（point），原点在主屏左上，y 向下（已由调用方翻转）；
//! - 物理像素（`PixelRect`）是截图缓冲与 CGDisplayBounds 的像素，逐屏独立缩放；
//! - 每个显示器带自己的 `scale`（Retina 屏 2.0，外接 1080p 通常 1.0）。
//!
//! Windows 侧走 GDI 物理像素，本轮只有单测在用这些函数（`cfg(not(windows))` 压掉 dead_code），
//! mac 侧的调用方见设计稿 §6；公式先在 Windows 上被单测验一遍，不占 mac 真机。
#![cfg_attr(windows, allow(dead_code))]

/// 逻辑点。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// 物理像素矩形（与 capture.rs 的 `VirtualRect` 同为「xy 左上 + wh 尺寸」，但用有符号浮点，
/// 因为 Retina 换算会在半像素上出现 0.5）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PixelRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// 一个显示器的逻辑矩形与其缩放因子（1.0 = 非 Retina，2.0 = Retina @2x）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Display {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub scale: f64,
}

impl Display {
    fn contains(&self, p: Point) -> bool {
        p.x >= self.x && p.x < self.x + self.w && p.y >= self.y && p.y < self.y + self.h
    }
}

/// 找到逻辑点落在哪个显示器上；都不落在时退回第一个（主屏），保证调用方拿到确定结果。
pub fn display_at(displays: &[Display], p: Point) -> Option<Display> {
    displays
        .iter()
        .find(|d| d.contains(p))
        .copied()
        .or_else(|| displays.first().copied())
}

/// 逻辑点 → 像素矩形（宽高为 1 像素的选区）。按所在显示器的 scale 换算。
///
/// 注意：这里换算的是**该显示器自身**的缩放，跨屏拖出的选区由调用方对每屏分别调用
/// （`clip_logical_to_display`），与 Windows 侧 `clip_to` 逐屏裁切同构。
pub fn point_to_pixel(displays: &[Display], p: Point) -> Option<PixelRect> {
    let d = display_at(displays, p)?;
    Some(PixelRect {
        x: (p.x - d.x) * d.scale,
        y: (p.y - d.y) * d.scale,
        w: d.scale,
        h: d.scale,
    })
}

/// 把一块逻辑选区裁到某个显示器内，并换成该屏的物理像素坐标。
/// 不相交返回 `None`（对应 Windows 侧 `clip_to` 的 `None`）。
pub fn clip_logical_to_display(rect: (f64, f64, f64, f64), display: &Display) -> Option<PixelRect> {
    let (rx, ry, rw, rh) = rect;
    let x0 = rx.max(display.x);
    let y0 = ry.max(display.y);
    let x1 = (rx + rw).min(display.x + display.w);
    let y1 = (ry + rh).min(display.y + display.h);
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    Some(PixelRect {
        x: (x0 - display.x) * display.scale,
        y: (y0 - display.y) * display.scale,
        w: (x1 - x0) * display.scale,
        h: (y1 - y0) * display.scale,
    })
}

/// 像素矩形 → 该显示器的逻辑矩形（用于把 CGDisplayBounds 换成 NSScreen 坐标做窗口定位）。
pub fn pixel_to_logical(display: &Display, rect: PixelRect) -> (f64, f64, f64, f64) {
    (
        display.x + rect.x / display.scale,
        display.y + rect.y / display.scale,
        rect.w / display.scale,
        rect.h / display.scale,
    )
}

/// 反向拖拽归一（与 Windows 侧 `normalized_selection` 同语义），下限同样取 10 逻辑点。
pub fn normalized_logical(
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    min_size: f64,
) -> Option<(f64, f64, f64, f64)> {
    let x = x0.min(x1);
    let y = y0.min(y1);
    let w = (x1 - x0).abs();
    let h = (y1 - y0).abs();
    (w >= min_size && h >= min_size).then_some((x, y, w, h))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 主屏 Retina @2x（1512x982 点 = 3024x1964 像素）+ 右侧外接 1080p @1x（1920x1080 点）。
    fn mixed() -> Vec<Display> {
        vec![
            Display {
                x: 0.0,
                y: 0.0,
                w: 1512.0,
                h: 982.0,
                scale: 2.0,
            },
            Display {
                x: 1512.0,
                y: 0.0,
                w: 1920.0,
                h: 1080.0,
                scale: 1.0,
            },
        ]
    }

    #[test]
    fn retina_point_uses_own_scale() {
        let p = point_to_pixel(&mixed(), Point { x: 100.0, y: 50.0 }).unwrap();
        assert_eq!(
            p,
            PixelRect {
                x: 200.0,
                y: 100.0,
                w: 2.0,
                h: 2.0
            }
        );
    }

    #[test]
    fn external_display_origin_is_its_own_pixel_space() {
        // 外接屏起于 1512 逻辑点；像素坐标从该屏自身原点算起（0），不是全局累加。
        let p = point_to_pixel(&mixed(), Point { x: 1600.0, y: 10.0 }).unwrap();
        assert_eq!(p.x, 88.0);
        assert_eq!(p.y, 10.0);
    }

    #[test]
    fn selection_spanning_two_displays_splits_into_two_pixel_rects() {
        let d = mixed();
        let sel = (1400.0, 100.0, 400.0, 200.0);
        let left = clip_logical_to_display(sel, &d[0]).unwrap();
        let right = clip_logical_to_display(sel, &d[1]).unwrap();
        assert_eq!(
            left,
            PixelRect {
                x: 2800.0,
                y: 200.0,
                w: 224.0,
                h: 400.0
            }
        );
        assert_eq!(
            right,
            PixelRect {
                x: 0.0,
                y: 100.0,
                w: 288.0,
                h: 200.0
            }
        );
    }

    #[test]
    fn display_outside_selection_returns_none() {
        let d = mixed();
        assert!(clip_logical_to_display((0.0, 0.0, 100.0, 100.0), &d[1]).is_none());
    }

    #[test]
    fn pixel_to_logical_round_trips() {
        let d = mixed()[0];
        let px = PixelRect {
            x: 200.0,
            y: 100.0,
            w: 40.0,
            h: 20.0,
        };
        assert_eq!(pixel_to_logical(&d, px), (100.0, 50.0, 20.0, 10.0));
    }

    #[test]
    fn unknown_point_falls_back_to_primary() {
        let d = mixed();
        let p = point_to_pixel(
            &d,
            Point {
                x: -500.0,
                y: -500.0,
            },
        )
        .unwrap();
        assert_eq!(p.x, -1000.0);
    }

    #[test]
    fn normalized_logical_handles_reverse_drag_and_min_size() {
        assert_eq!(
            normalized_logical(210.0, 120.0, 10.0, 20.0, 10.0),
            Some((10.0, 20.0, 200.0, 100.0))
        );
        assert_eq!(normalized_logical(0.0, 0.0, 9.0, 100.0, 10.0), None);
    }
}
