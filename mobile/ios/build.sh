#!/bin/bash
# Xcode 从 Finder 启动时不读取 zsh 登录配置。使用独立移动 crate，内嵌网页以便断网运行。
set -euo pipefail
cd "$SRCROOT/../.."
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
case "$PLATFORM_NAME" in
  iphonesimulator) target=aarch64-apple-ios-sim ;;
  iphoneos) target=aarch64-apple-ios ;;
  *) exit 1 ;;
esac
# Vite 会先清空输出目录。并行的真机、模拟器构建不能在 Rust 嵌入网页时互相清空。
mkdir -p mobile/src-tauri/target
web=$(mktemp -d "$PWD/mobile/src-tauri/target/web.XXXXXXXX")
trap 'rm -rf "$web"' EXIT
pnpm ios:build --outDir "$web"
test -s "$web/index.html" || { echo "error: 缺少首页 index.html，已停止打包"; exit 1; }
export TAURI_CONFIG="{\"build\":{\"frontendDist\":\"target/${web##*/}\"}}"
cd mobile/src-tauri
profile=debug
if [[ "$CONFIGURATION" == Release ]]; then profile=release; fi
# Xcode 的 SDKROOT 和编译标志会污染 Cargo 的 macOS 构建脚本。
unset SDKROOT CFLAGS CXXFLAGS LDFLAGS
export CARGO_TARGET_DIR="$PWD/target"
cargo build --locked --lib --target "$target" --profile "${profile/debug/dev}"
cp "target/$target/$profile/libmagpieclip_mobile.a" "$BUILT_PRODUCTS_DIR/"
