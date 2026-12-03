fn main() {
    // tauri-build：生成 Windows 资源（含 icons/icon.ico）、权限 schema 与上下文。
    tauri_build::build();

    // capture-6：`screen_access.rs` 直接 extern 声明了 CGPreflight/CGRequestScreenCaptureAccess，
    // 这两个符号在 CoreGraphics.framework 里，必须显式链接（Windows 侧不受影响）。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
    }
}
