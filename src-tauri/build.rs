fn main() {
    // Windows 的 EXE 图标由构建脚本写入资源库；仅替换 ICO 也要重新链接。
    println!("cargo:rerun-if-changed=icons/icon.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_speech();
    }
    tauri_build::build()
}

// 随应用链接系统 Speech 框架，授权归属于应用本身。通用包的两种架构分别编译。
fn build_speech() {
    use std::{env, path::PathBuf, process::Command};
    let source = "src/quick_clip/Transcribe.swift";
    println!("cargo:rerun-if-changed={source}");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let arch = if env::var("CARGO_CFG_TARGET_ARCH").unwrap() == "aarch64" {
        "arm64"
    } else {
        "x86_64"
    };
    let status = Command::new("xcrun")
        .args([
            "--sdk",
            "macosx",
            "swiftc",
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-swift-version",
            "5",
            "-target",
            &format!("{arch}-apple-macosx11.0"),
            source,
            "-o",
        ])
        .arg(out.join("libmagpie_voice.a"))
        .status()
        .expect("无法启动 Swift 编译器");
    assert!(status.success(), "语音转写模块编译失败");
    let swift = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .unwrap();
    let swift = PathBuf::from(String::from_utf8(swift.stdout).unwrap().trim());
    let lib = swift
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("lib/swift/macosx");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={}", lib.display());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-lib=static=magpie_voice");
    println!("cargo:rustc-link-lib=framework=Speech");
    println!("cargo:rustc-link-lib=framework=Foundation");
}
