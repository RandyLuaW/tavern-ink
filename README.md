# 译笺 · Tavern Ink

在浏览器里对照原文翻译 SillyTavern 角色卡、世界书和聊天补全预设。可以先手工改一条，再用术语库批量翻译，最后导出可回读的副本。

[![版本](https://img.shields.io/github/v/release/RandyLuaW/tavern-ink?label=Release)](https://github.com/RandyLuaW/tavern-ink/releases/latest)
[![自动化检查](https://github.com/RandyLuaW/tavern-ink/actions/workflows/check.yml/badge.svg)](https://github.com/RandyLuaW/tavern-ink/actions/workflows/check.yml)
[![Node.js](https://img.shields.io/badge/Node.js-24-31724c)](https://nodejs.org/)
[![许可](https://img.shields.io/badge/Source%20available-Noncommercial-8b4d31)](LICENSE)

**[下载最新版](https://github.com/RandyLuaW/tavern-ink/releases/latest) · [图解使用指南](docs/guide.md) · [示例世界书](examples/lantern-harbor.json) · [更新记录](CHANGELOG.md)**

![译笺工作台，左侧选择词条，右侧对照原文与译文](docs/workbench.png)

## 第一次使用

1. 安装 [Node.js 24](https://nodejs.org/)。在 Windows 终端运行 `node --version` 可以查看已安装的版本。
2. 在[发布页](https://github.com/RandyLuaW/tavern-ink/releases/latest)下载名称以 `tavern-ink-` 开头的 ZIP 文件，将整个压缩包解压到可写目录。无需运行 `npm install`。
3. 双击 `start.cmd`，保持启动窗口打开。浏览器没有自动打开时，访问 [本机工作台](http://127.0.0.1:17642/)。
4. 阅读免费使用声明，导入 `examples/lantern-harbor.json`。手工翻译无需配置模型。用完后在启动窗口按 `Ctrl+C` 停止服务。

### 试着翻译一条世界书

选择 **The Lighthouse Keeper**，把下列译文填入正文并保存。花括号里的 `{{user}}` 是酒馆在运行时替换的宏，请原样保留。

> 灯塔看守人在绿灯笼下给 {{user}} 留了一只折纸海鸥，里面写着明天的潮汐时间。

导出世界书副本，用新项目重新打开它。检查译文中的宏、两条词条的先后顺序和英文触发词。想体验术语整理和批量翻译，可以继续使用 [潮汐观测站示例](examples/demo-worldbook.json)，跟随[使用指南](docs/guide.md)操作。指南中的模型回复为模拟示例。

## 适用场景

| 文件或任务 | 可以做什么 | 导出前检查 |
| --- | --- | --- |
| 角色卡 PNG / JSON | 对照翻译角色描述、开场白和内嵌世界书 | 保留宏、格式及原卡图片，确认开场白显示正常 |
| 世界书 JSON | 分别翻译条目名和正文，按需追加中文触发词 | 检查短词和跨条目重名，避免误触发 |
| 聊天补全预设 JSON | 翻译提示内容，检查顺序和占位符 | 在测试会话中核对启用状态、顺序与实际效果 |
| 长项目和新版原文 | 整理专属术语、选择批次、编辑工具提示词，复用已有译稿 | 备份项目，复核改动条目和异常提示后再导出 |

## 批量翻译和隐私

- **先试一条。** 配置模型服务并选择任务使用的模型。上下文窗口与最大输出默认留空，由渠道决定。只有明确知道模型限制时再手动填写。
- **再选批次。** 先核对人名、地名和宏，再增加批量与并发。遇到限流先降低并发，在运行日志里定位失败批次。重试可能产生额外费用。
- **保护原件。** 保留原始文件和项目备份。项目备份供继续编辑，导出的副本供酒馆导入。先在独立会话里试用副本。
- **控制外发内容。** 手工编辑在本机完成。启用模型翻译、整卡分析或联网查证时，相关文本会发给选定的服务。确认你有权发送这些内容。日志、项目备份与导出预设可能含有私人文本，分享前请检查。
- **仅在本机使用。** 请勿将工作台转发到公网。浏览器联网查证是可选功能，另需 Python 和 Playwright，详见[使用指南](docs/guide.md)。

## 许可、免费与免责

译笺由 [RandyLuaW/tavern-ink](https://github.com/RandyLuaW/tavern-ink) 免费提供，**源码公开，仅限非商业使用**。采用[译笺非商业许可协议 1.0](LICENSE)，不属于 OSI 开源许可。

- 允许非商业使用、修改，以及免费分享原版和修改版。分发时须保留版权、许可、声明与官方链接，修改版须注明修改者和主要变更。
- 禁止任何形式的商业使用，包括收费服务、商业软件捆绑、商业项目复用代码及将软件用于商业项目生产。免费附送或不单独计价同样受限。
- 软件本身完全免费。若有人收取购买或下载费用，可保留凭证并向销售方或平台申请退款。独立模型服务商可能另行计费。
- 软件按现状提供。模型可能误译，请在导入酒馆前复核译文和触发条件。请只处理有权使用的内容。

[完整许可](LICENSE) · [免费声明](NOTICE.txt) · [第三方说明](THIRD-PARTY-NOTICES.txt) · [参与改进](CONTRIBUTING.md)
