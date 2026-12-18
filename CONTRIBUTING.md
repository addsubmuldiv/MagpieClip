# 开发 MagpieClip

Windows 和 macOS 共用 Tauri 2、Rust、React 与 TypeScript。安装 Node.js 22.18+、仓库指定版本的 pnpm 和 Rust stable。Windows 需要 MSVC 构建工具、Windows SDK 和 WebView2，macOS 需要 Xcode 命令行工具。

从仓库根目录运行以下命令。

```sh
git clone https://github.com/addsubmuldiv/MagpieClip.git
cd MagpieClip
pnpm install --frozen-lockfile
pnpm tauri dev
```

快捷摘录入口在 `src/clip/` 和 `src-tauri/src/quick_clip.rs`。知识库界面在 `src/library/`，存储策略、本地文件和 WebDAV 逻辑位于 `src-tauri/src/quick_clip/`。截图和图片识别由独立的 `ocr_helper` 进程执行。

## 验证

```sh
pnpm check
node --test tests/quick-clip.test.mjs
pnpm build
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo build --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

先构建前端，让 Tauri 在编译时能读取 `dist/`。改动 OCR 后需重建辅助进程。使用临时文件夹测试多窗口交错保存、搜索、标签冲突和保存位置切换。用测试 WebDAV 目录检查断线、权限不足、并发更新与备用位置提示。提交问题时注明系统、版本、复现步骤，并移除日志中的密钥、账号和笔记内容。

## 打包与更新

本地验证可运行 `pnpm tauri build --no-bundle`。正式打包流程见 [release.yml](.github/workflows/release.yml)。macOS 通用包需要同时合并两个架构的主程序和 OCR 辅助程序。

为 MagpieClip 使用独立的更新签名密钥对。构建时通过仓库变量 `TAURI_SIGNING_PUBLIC_KEY` 嵌入公钥，通过 GitHub Actions Secrets 提供 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。macOS 应用签名另需配置 `MACOS_CERTIFICATE_P12` 和 `MACOS_CERTIFICATE_P12_PASSWORD`，并在仓库变量 `APPLE_SIGNING_IDENTITY` 中填写证书身份。不得将私钥或密码提交到仓库。

发布时核对 [Releases](https://github.com/addsubmuldiv/MagpieClip/releases) 中的安装包、签名和 [latest.json](https://github.com/addsubmuldiv/MagpieClip/releases/latest/download/latest.json)。未配置更新公钥时使用手动查看版本入口。私有仓库中的资源需要访问权限，未登录的更新请求可能无法下载清单。
