# MagpieClip

MagpieClip 是一款适用于 Windows 和 macOS 的桌面摘录工具。选中文字后按 **Alt + Q**（Mac 上为 **Option + Q**），补上来源、标签和想法，保存成独立的 Markdown 文件。遇到扫描件或截图，也可以先用 OCR 提取文字。

两个系统共用 Tauri 客户端。只用本地文件夹即可开始，也可以从应用直接读写 NAS 上的 WebDAV 文件夹。

## 从第一条摘录开始

1. 从 [GitHub Releases](https://github.com/addsubmuldiv/MagpieClip/releases) 查看可用版本。尚无适用安装包时，按[开发指南](CONTRIBUTING.md)从源码运行。
2. 选中文字并打开摘录窗口。每按一次快捷键都会新开一份草稿，已有窗口不会被覆盖。读不到选区时可以直接粘贴。
3. 按 **Ctrl + Enter** 或 **⌘ + Enter** 保存。从托盘或菜单栏选择「打开知识库」，即可阅读全文、查看来源、编辑标签。按 **Ctrl + F** 或 **⌘ + F** 搜索。
4. 打开知识库中的「存储设置」，选择本地目录或连接 NAS。已有 Markdown 文件可直接读取。

| 操作 | Windows | macOS |
| --- | --- | --- |
| 新建摘录 | Alt + Q | Option + Q |
| 框选屏幕识别文字 | Alt + S | Option + S |
| 从图片文件取字 | Alt + F | Option + F |

快捷键可以在设置中调整。macOS 读取选区和截屏分别需要辅助功能和屏幕录制权限。

## 存储与隐私

默认只写本地。选用「NAS 优先」时，首选位置写入失败会改存本地并提示结果。「本地优先」按相反顺序尝试。两种优先模式都会读取两个位置，方便查找离线保存的摘录。切换位置不会迁移笔记，也不会定时同步或补传。

保存摘录不需要模型服务。启用 AI 标题和标签生成后，正文会发往配置的默认模型。自动发送需在摘录窗口主动勾选。

参阅[摘录与存储指南](docs/quick-clip.md)，了解绿联云接入、旧版目录、凭据和冲突处理。问题和建议请提交到 [MagpieClip Issues](https://github.com/addsubmuldiv/MagpieClip/issues)。

## 致谢与许可证

MagpieClip 基于 [demo007x 的 Magpie（拾趣）](https://github.com/demo007x/Magpie) 独立开发。保留原作署名 **Copyright (c) 2026 Magpie (拾趣)** 和 [MIT 许可证](LICENSE)。

知识库使用 [Marked](https://github.com/markedjs/marked) 渲染 Markdown。版权归 MarkedJS 和 Christopher Jeffrey 所有，详见 [Marked 许可证](src/library/vendor/marked-LICENSE.md)。本地补丁版 [wry](vendor/wry) 保留原有许可证。
