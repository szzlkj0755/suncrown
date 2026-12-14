# Suncrown Assistant

一个为 [Suncrown（烈日王城）](https://suncrown.tapegame.org/) 制作的浏览器辅助面板。它在游戏页面右侧添加一个可拖动的小面板，把日常那些重复的点击按规则代劳；每一项功能都是独立开关，随时手动接管。

A small browser panel for [Suncrown (烈日王城)](https://suncrown.tapegame.org/). It adds a draggable panel to the game page and takes care of routine repetitive clicks, with an independent switch for every task and instant manual takeover.

> 游戏名称：Suncrown（官方英文名）／烈日王城（中文名）。本项目与游戏官方无关。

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

## 安装与使用（本地桌面）

整个流程都在浏览器里完成，不会改动任何游戏文件。支持 Chrome 与 Edge（Manifest V3）。

### 环境要求

- Chrome 或 Edge 桌面版（版本支持 Manifest V3，Chrome 88+）。
- 无需 Node.js、无需构建步骤——扩展是纯静态文件，直接加载目录即可。
- 一个 Suncrown（烈日王城）游戏账号，且能访问 `https://suncrown.tapegame.org/`。

### 安装步骤

1. 克隆或下载本仓库到本地，记下 `suncrown-assistant-extension/` 目录的完整路径。
   ```bash
   git clone <仓库地址>
   cd suncrown/suncrown-assistant-extension
   ```
   （Windows 下可用 `cd` 进入该目录后执行 `cd` 打印绝对路径。）
2. 在浏览器地址栏打开 `chrome://extensions`（Edge 为 `edge://extensions`）。
3. 打开右上角的「开发者模式」（Developer mode）开关。
4. 点击「加载已解压的扩展程序」（Load unpacked），选中 `suncrown-assistant-extension/` 目录。
5. 扩展出现在列表中，工具栏固定（pin）后方便随时打开弹窗。

### 首次使用

1. 登录并进入游戏主界面，页面右侧会出现可拖动的「Suncrown 面板」。
2. 通过弹窗或面板勾选需要的功能；可用「全选 / 全清除」一次开关全部。
3. 点击「开始托管」运行；「诊断」里会实时记录每项任务的执行与跳过原因。
4. 手动操作游戏、切走标签页或出现验证时会自动暂停，需回到游戏重新点「开始托管」。

### 快捷键与操作

- `Alt + Shift + S`：显示 / 隐藏面板。
- 面板右上角 `−` 可折叠；折叠后标题栏直接显示开始/停止按钮。
- 面板隐藏后显示可拖动的迷你状态条，标明运行中/已暂停，并带开始/停止与重新显示按钮。
- 弹窗右上角可切换中英界面语言，偏好保存在本地。

### 更新与排查

- 拉取新版本后需要在 `chrome://extensions` 点该扩展的「重新加载」，再到游戏页按 `Ctrl + F5` 强制刷新。内容脚本只在页面加载时注入，只重载扩展时旧页面仍在跑旧代码。
- 面板显示「扩展已重载，请刷新游戏页面」时，按上面的强制刷新即可恢复。
- 版本号以 `suncrown-assistant-extension/manifest.json` 为准，面板从清单读取版本。

## 服务器端部署（可选）

`deploy/` 提供在一台带图形桌面的 Linux 服务器上常驻运行游戏页面并加载扩展的示例，便于远程查看。以下路径与账号需按实际环境调整。

1. 把扩展放到服务器上的目标目录（脚本默认 `/home/ubuntu/suncrown-assistant-extension`）。
2. 编辑 `deploy/start-chrome-suncrown.sh`，按实际修改 `CHROME`、`EXT`、`PROFILE`、`URL` 以及 `DISPLAY` / `XDG_RUNTIME_DIR` / `XAUTHORITY` 等图形会话环境变量。
3. 赋予执行权限并试运行：
   ```bash
   chmod +x /home/ubuntu/start-chrome-suncrown.sh
   /home/ubuntu/start-chrome-suncrown.sh
   ```
   脚本使用独立的用户数据目录启动 Chrome，加载扩展并打开游戏页，同时开启调试端口 `9222`。
4. 作为 systemd 用户服务常驻（脚本默认路径 `/home/ubuntu/...`）：
   ```bash
   mkdir -p ~/.config/systemd/user
   cp deploy/chrome-suncrown.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now chrome-suncrown.service
   systemctl --user status chrome-suncrown.service
   ```
   服务配置了失败自动重启（5 秒）。

### 通过 CDP 检查页面

`deploy/cdp.mjs` 用 Node.js 通过 Chrome DevTools Protocol 连接调试端口 `9222`，在页面上执行一段 JavaScript 并返回结果（需要 Node 18+ 的原生 `fetch` / `WebSocket`）。

```bash
node deploy/cdp.mjs "document.body.innerText"
```

脚本会找到 URL 中含 `suncrown` 的页面并执行表达式；找不到页面时输出 `NO_PAGE`。可用于读取游戏状态、辅助排查，无需人工盯屏。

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

本项目为个人兴趣作品，与 Suncrown（烈日王城）游戏官方无关。使用扩展即表示你理解：账号安全由你自己负责，请勿把任务间隔调得过低。

## 更新日志

详见 [CHANGELOG.md](./CHANGELOG.md)。

## 许可证

MIT License，详见 [LICENSE](./LICENSE)。
