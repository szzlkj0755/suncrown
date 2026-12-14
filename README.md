# Suncrown Assistant

一个为 [Suncrown](https://suncrown.tapegame.org/) 制作的浏览器辅助面板。它在游戏页面右侧添加一个可拖动的小面板，把日常那些重复的点击按规则代劳；每一项功能都是独立开关，随时手动接管。

A small browser panel for [Suncrown](https://suncrown.tapegame.org/). It adds a draggable panel to the game page and takes care of routine repetitive clicks, with an independent switch for every task and instant manual takeover.

支持 Chrome / Edge（Manifest V3），中英双语，无需修改任何游戏文件。

## 功能特性

六项任务，各自独立开关，可一键全选 / 全清除。

| 功能 | 说明 | 默认 |
| --- | --- | --- |
| 智能修墙 | 读取 Repair 按钮上的当前/上限血量，低于阈值才修，满血不浪费操作 | 开启，阈值 60%，间隔 2000ms |
| 黑夜驻守 | 看到游戏的黄昏提示就从南门回城，到城内北侧驻守，入夜后按住空格攻击，天亮松开 | 开启 |
| 矿工采集 | 托管开始和每天开始时先在城内核验矿工，确认游戏按钮变化后才计数 | 开启 |
| 白天自动采集 | 优先宝石和木箱/金宝箱，木石可按比例或库存下限补充，黄昏提示时回城 | 关闭 |
| 自动升级城堡 | 在城内用游戏显示的材料逐级升级，以 HUD 等级确认结果，同一级只提交一次 | 关闭 |
| 关闭普通通知 | 自动关闭教程、欢迎、更新和王城公告；需要玩家选择的弹窗留给玩家处理 | 开启 |

面板还包含：

- **诊断（Diagnostics）**：写明每项任务执行或跳过的具体原因（按钮未亮、文本未匹配、数值未达标等）。
- **黄昏后延迟回城**：可设置黄昏提示出现后等待多少秒再回城，0 表示立即回城。
- **迷你状态条**：面板隐藏后显示可拖动的状态条，标明运行中/已暂停，并提供开始/停止与重新显示面板的按钮。
- **中英切换**：一键切换界面语言，偏好保存在本地。

## 安装与使用

整个流程都在浏览器里完成，不会改动游戏文件。

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择本仓库的 `suncrown-assistant-extension/` 目录。
3. 登录游戏并进入主界面，右侧会出现可拖动的「Suncrown 面板」。
4. 勾选需要的功能，点击「开始托管」即可运行。

快捷键与操作：

- `Alt + Shift + S`：显示 / 隐藏面板。
- 面板右上角可折叠；折叠后标题栏直接显示开始/停止按钮。

改了代码后不生效？需要两步：在扩展页点击「重新加载」，再到游戏页按 `Ctrl + F5` 强制刷新。内容脚本只在页面加载时注入，只重载扩展时旧页面仍在跑旧代码。

## 稳定性与安全

- 只在正式的 HTTPS 游戏域名 `https://suncrown.tapegame.org/*` 注入，面板使用封闭的 Shadow DOM。
- 扩展权限仅需 `activeTab` 与 `storage`。
- 以下情况会自动暂停并释放按键，需玩家手动恢复：切换标签页或浏览器窗口失焦、真人验证、账号在另一设备使用、需要处理的游戏弹窗、浏览器离线、离开游戏页面或手动接管游戏。
- 设置操作只接受可信的浏览器输入。

## 目录结构

```
suncrown/
├── suncrown-assistant-extension/   # Chrome / Edge 扩展（Manifest V3）
│   ├── manifest.json                # 扩展清单与版本号（版本以此为准）
│   ├── content.js                   # 注入游戏页面的主要逻辑
│   ├── i18n.js                      # 中英双语文案
│   ├── panel-style.js               # 面板样式
│   └── popup.html / popup.js        # 工具栏弹窗
├── suncrown-manual/                 # 使用手册与发布配图
│   ├── 手册.html                    # 可视化说明书
│   ├── cards/                       # 手册卡片源文件（含 en/ 英文版）
│   └── images/                      # 卡片渲染图与配图（含 en/ 英文版）
├── suncrown-assets/                 # 游戏页面静态资源留档（音频、模型、脚本）
├── deploy/                          # 服务器端浏览器部署脚本与截图
└── CHANGELOG.md                     # 版本记录
```

扩展版本以 `suncrown-assistant-extension/manifest.json` 为准，Git 使用对应的 `v<版本号>` 标签。

## 免责声明

本项目为个人兴趣作品，与 Suncrown 游戏官方无关。使用扩展即表示你理解：账号安全由你自己负责，请勿把任务间隔调得过低。

## 更新日志

详见 [CHANGELOG.md](./CHANGELOG.md)。

## 许可证

MIT License，详见 [LICENSE](./LICENSE)。
