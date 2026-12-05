//! capture-5：选区 PNG 的 OCR 识别与中文空格后处理。
//! 引擎特性修正放壳层（设计稿 §4）：Windows OCR 按单字切 CJK，`截 图 后` 必须还原成「截图后」，
//! Web 侧拿到的是干净文本。识别是阻塞调用，只能在独立工作线程里跑。

use std::sync::Mutex;

use tauri::{Emitter, Manager};

use crate::diagnostics;

/// OCR 结果通过该事件回给 capture 浮窗（契约见设计稿 §5）。
pub const OCR_EVENT: &str = "capture://ocr-ready";

/// 空识别结果：不是错误，浮窗显示「可手动输入」。
pub fn empty_notice() -> &'static str {
    "未识别到文字，可手动输入"
}

/// 引擎不可用 / 无语言包 / 图片无效的可读文案；Web 侧 `capture-error` 直接展示。
pub fn error_message(error: &native_ocr::Error) -> String {
    use native_ocr::Error;
    match error {
        Error::NoLanguage => {
            "系统没有安装 OCR 语言包；请在「设置 → 时间和语言 → 语言」里添加中文后重试".to_string()
        }
        Error::Unavailable => "当前平台没有可用的 OCR 引擎".to_string(),
        Error::NotInstalled => "系统未安装 OCR 引擎（Tesseract），请安装后重试".to_string(),
        Error::InvalidImage(detail) => format!("截图数据无效，无法识别：{detail}"),
        Error::Failed(detail) => format!("OCR 识别失败：{detail}"),
    }
}

/// 去 CJK 字符之间由逐字切分产生的空格；CJK 与拉丁/数字之间的空格保留。
/// 只处理半角空格：Windows OCR 不会在汉字之间插全角空格，而换行与缩进必须原样留下。
pub fn strip_cjk_spaces(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == ' ' && i > 0 && is_cjk(chars[i - 1]) {
            // 跨过连续空格，看其后的第一个字符；两侧都是 CJK 才整段删掉。
            let mut j = i;
            while j < chars.len() && chars[j] == ' ' {
                j += 1;
            }
            if chars.get(j).copied().is_some_and(is_cjk) {
                i = j;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

/// CJK 汉字与中日韩标点：Windows OCR 会在这类字符之间插空格。
fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x3000..=0x303F     // CJK 标点：、。「」【】
        | 0x3400..=0x4DBF   // 扩展 A
        | 0x4E00..=0x9FFF   // 基本区
        | 0xF900..=0xFAFF   // 兼容表意
        | 0xFF00..=0xFFEF   // 全角标点与字母
        | 0x20000..=0x2FA1F // 扩展 B 及以后
    )
}

/// 解码 `data:image/png;base64,...` 为 RGBA8 与尺寸。
fn decode_png_data_url(url: &str) -> Result<(Vec<u8>, u32, u32), String> {
    let encoded = url
        .strip_prefix("data:image/png;base64,")
        .ok_or("截图前缀不是 data:image/png;base64,")?;
    let bytes = base64_decode(encoded).ok_or("截图 base64 解码失败")?;
    let decoder = png::Decoder::new(std::io::Cursor::new(&bytes));
    let mut reader = decoder
        .read_info()
        .map_err(|e| format!("PNG 头无效：{e}"))?;
    let mut buf = vec![0; reader.output_buffer_size().unwrap_or(0)];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| format!("PNG 解码失败：{e}"))?;
    let rgba = match info.color_type {
        png::ColorType::Rgba => buf[..info.buffer_size()].to_vec(),
        png::ColorType::Rgb => buf[..info.buffer_size()]
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|px| [px[0], px[1], px[2], 255])
            .collect(),
        png::ColorType::Grayscale => buf[..info.buffer_size()]
            .iter()
            .flat_map(|&g| [g, g, g, 255])
            .collect(),
        other => return Err(format!("不支持的 PNG 颜色格式：{other:?}")),
    };
    Ok((rgba, info.width, info.height))
}

/// 标准 base64 解码（与 capture 的编码器配对）；非法输入返回 None。
fn base64_decode(text: &str) -> Option<Vec<u8>> {
    fn value(b: u8) -> Option<u32> {
        Some(match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    }
    let bytes: Vec<u8> = text.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        if chunk.len() < 2 {
            return None;
        }
        let pad = chunk.iter().filter(|&&b| b == b'=').count();
        let mut n = 0u32;
        for (i, &b) in chunk.iter().enumerate() {
            let v = if b == b'=' { 0 } else { value(b)? };
            n |= v << (18 - 6 * i);
        }
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    Some(out)
}

/// 识别一次并返回后处理过的文本；空结果返回空串（不是错误）。
pub fn recognize_data_url(url: &str) -> Result<String, String> {
    let (rgba, width, height) = decode_png_data_url(url)?;
    let max = native_ocr::max_image_dimension();
    if max > 0 && (width > max || height > max) {
        return Err(format!(
            "选区 {width}×{height} 超过 OCR 上限 {max}，请缩小选区后重试"
        ));
    }
    let raw = native_ocr::recognize_rgba(&rgba, width, height).map_err(|e| error_message(&e))?;
    // 原文与后处理对照留在日志里，验收要用实际引擎输出核对空格规则。
    diagnostics::info(format!("OCR 原文：{}", raw.replace('\n', " ⏎ ")));
    let cleaned = strip_cjk_spaces(&raw);
    Ok(cleaned.trim().to_string())
}

/// 在独立线程识别上次选区，结果经 `capture://ocr-ready` 广播。
/// payload：成功 `{ text }`、空识别 `{ text: "", notice }`、失败 `{ error }`。
/// 阻塞调用不进窗口消息循环；同一时刻只跑一个（`running` 锁被占时不重复 spawn）。
/// 最近一次 OCR 结果缓存：浮窗缺席时事件没地方送，先存起来，浮窗挂载后拉取重放。
static LAST_OCR: Mutex<Option<serde_json::Value>> = Mutex::new(None);

pub fn spawn_recognition(app: tauri::AppHandle, selection: String) {
    let app_for_thread = app.clone();
    let outcome = std::sync::Arc::new(std::sync::Mutex::new(()));
    let guard = match outcome.try_lock() {
        Ok(guard) => guard,
        Err(_) => {
            diagnostics::info("OCR 已在进行中，本次不重复识别");
            return;
        }
    };
    drop(guard);
    std::thread::spawn(move || {
        let _guard = outcome.lock();
        let payload = match std::panic::catch_unwind(|| recognize_data_url(&selection)) {
            Ok(Ok(text)) if text.is_empty() => {
                diagnostics::info(format!("OCR 空识别：{}", empty_notice()));
                serde_json::json!({ "text": "", "notice": empty_notice() })
            }
            Ok(Ok(text)) => {
                diagnostics::info(format!("OCR 识别完成：{} 字", text.chars().count()));
                diagnostics::info(format!("OCR 后处理文本：{text}"));
                serde_json::json!({ "text": text })
            }
            Ok(Err(error)) => {
                diagnostics::warn(format!("OCR 识别失败：{error}"));
                serde_json::json!({ "error": error })
            }
            Err(_) => {
                diagnostics::error("OCR 工作线程 panic");
                serde_json::json!({ "error": "OCR 异常中止，请重试" })
            }
        };
        // 先落缓存再尝试广播：浮窗缺席（建窗竞态）时结果不丢，挂载后由 capture_ocr_replay 取走。
        *LAST_OCR.lock().unwrap() = Some(payload.clone());
        if let Some(window) = app_for_thread.get_webview_window(crate::capture::CAPTURE_WINDOW) {
            if let Err(error) = window.emit(OCR_EVENT, payload) {
                diagnostics::error(format!("OCR 事件发送失败：{error}"));
            }
        } else {
            diagnostics::info("OCR 结果已缓存：capture 浮窗未就绪，挂载后重放");
        }
    });
}

/// 浮窗挂载后取走并清空最近一次 OCR 结果（None 表示没有待重放的结果）。
#[tauri::command]
pub fn capture_ocr_replay() -> Option<serde_json::Value> {
    LAST_OCR.lock().unwrap().take()
}

/// 浮窗可显式拉取最近一次 OCR（调试与自动化探针用）；识别仍走事件推送。
#[tauri::command]
pub fn ocr_available() -> serde_json::Value {
    let available = native_ocr::is_available();
    serde_json::json!({
        "available": available,
        "maxImageDimension": native_ocr::max_image_dimension(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cjk_between_cjk_spaces_are_dropped() {
        assert_eq!(
            strip_cjk_spaces("截 图 后 浮 窗 要 显 示 工 作 区 选 择"),
            "截图后浮窗要显示工作区选择"
        );
    }

    #[test]
    fn cjk_punctuation_join_like_chars() {
        assert_eq!(
            strip_cjk_spaces("识 别 失 败 ， 请 重 试 。"),
            "识别失败，请重试。"
        );
    }

    #[test]
    fn cjk_latin_and_digits_keep_space() {
        assert_eq!(
            strip_cjk_spaces("用 OCR 识 别 PNG 2560 像 素"),
            "用 OCR 识别 PNG 2560 像素"
        );
        assert_eq!(strip_cjk_spaces("端 到 端 78.7 ms"), "端到端 78.7 ms");
    }

    #[test]
    fn pure_latin_text_untouched() {
        let latin = "AgentBoard capture window 2026-12-03";
        assert_eq!(strip_cjk_spaces(latin), latin);
    }

    #[test]
    fn newlines_and_indent_survive() {
        assert_eq!(strip_cjk_spaces("第 一 行\n  第 二 行"), "第一行\n  第二行");
    }

    #[test]
    fn latin_punctuation_boundary_kept() {
        // 汉字与半角逗号之间不归并：只删 CJK-CJK 的空格。
        assert_eq!(strip_cjk_spaces("截 图 , 保 存"), "截图 , 保存");
    }

    #[test]
    fn base64_round_trips() {
        for case in [&b""[..], b"f", b"fo", b"foo", &[0x89, b'P', b'N', b'G']] {
            assert_eq!(
                base64_decode(&crate::capture::base64_encode(case)),
                Some(case.to_vec())
            );
        }
        assert_eq!(base64_decode("!!!!"), None);
    }

    #[test]
    fn error_messages_are_readable() {
        use native_ocr::Error;
        assert!(error_message(&Error::NoLanguage).contains("语言包"));
        assert!(error_message(&Error::Unavailable).contains("OCR 引擎"));
        assert!(error_message(&Error::InvalidImage("x".into())).contains("无法识别"));
        assert!(error_message(&Error::Failed("timeout".into())).contains("timeout"));
    }

    /// 真实 PNG 往返：编码 → data URL → 解码回同尺寸 RGBA。
    #[test]
    fn png_data_url_decodes_back() {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 3, 2);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[255u8; 3 * 2 * 4]).unwrap();
        }
        let url = format!(
            "data:image/png;base64,{}",
            crate::capture::base64_encode(&bytes)
        );
        let (rgba, w, h) = decode_png_data_url(&url).unwrap();
        assert_eq!((w, h), (3, 2));
        assert_eq!(rgba.len(), 3 * 2 * 4);
    }
}
