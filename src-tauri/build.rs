fn main() {
    // Windows 的 EXE 图标由构建脚本写入资源库；仅替换 ICO 也要重新链接。
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
