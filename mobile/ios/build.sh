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
pnpm ios:build
cd mobile/src-tauri
profile=debug
if [[ "$CONFIGURATION" == Release ]]; then profile=release; fi
# Xcode 的 SDKROOT 和编译标志会污染 Cargo 的 macOS 构建脚本。
unset SDKROOT CFLAGS CXXFLAGS LDFLAGS
export CARGO_TARGET_DIR="$PWD/target"
cargo build --locked --lib --target "$target" --profile "${profile/debug/dev}"
cp "target/$target/$profile/libmagpieclip_mobile.a" "$BUILT_PRODUCTS_DIR/"
