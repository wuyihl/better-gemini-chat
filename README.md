# Better Gemini Chat

为 [Gemini](https://gemini.google.com/) 添加位于页面右侧的**问题快速定位导航**浏览器扩展（Manifest V3）：

- **UX 交互**：仿照 DeepSeek 右侧刻度式滚动导航——常态收起为极简刻度条不遮挡正文，鼠标悬停原地无缝展开问题列表（零垂直跳动），支持平滑/瞬间定位与滚动高亮同步。
- **UI 风格**：遵循 Gemini 原生 Material 3 / Luminous 视觉语言，通过 Shadow DOM 隔离样式并继承 Gemini 主题变量，自动适配深浅色模式与 Canvas / 侧栏布局。

## 功能特性

- **双形态二选一**：支持在 **「刻度导航栏」**（DeepSeek 风格极简刻度条，悬停原地展开）与 **「类 VS Code 缩略图滚动条」**（替换原生细滚动条，悬停缩略图唤起问题导航）之间自由切换。
- **类 VS Code 缩略图滚动条**：高分屏 Canvas 按真实高度比例绘制每轮提问与回答（含代码块高亮），相邻回答双色交替区分，支持点击直达、拖动滑块定位、滚轮透传，并可在设置中自由调节拖动时问题导航的不透明度（`0%–100%`，默认 `0%`）。
- **智能滚轮透传**：导航列表未溢出或滚到首尾时自动将滚轮事件透传给 Gemini 主对话容器，展开态不阻断页面浏览。
- **自动 / 一键加载完整历史**：自动识别 Gemini 长对话的骨架占位（`.turn-navigation-skeleton-turn`），静默拉取超过 10 条的全部历史提问并恢复原阅读位置；亦可在弹窗中关闭自动加载或手动点击刷新。
- **闭环目标锁定跳转**：针对 Gemini `disable-browser-scroll-anchoring` 与 `turn-content-visibility` 高度动态变化做了闭环落点纠偏，支持目标提问气泡底色柔和闪烁提示，可按需开启「瞬间跳转」取消平滑滚动动画。
- **滚动条提示管理**：刻度模式下与 Gemini 原生 `.turn-navigation-pill` 自动互斥且右侧导航优先；开启「隐藏滚动条提示」可同时隐藏原生滚动气泡与缩略图拖动提示。
- **窄屏自适应与自动隐藏**：实测提问气泡右侧真实留白并引入滞回防抖，窗口变窄时自动缩放避让、过窄时自动隐藏（可在弹窗中关闭）。
- **实时配置同步**：点击工具栏扩展图标即可调整各项开关，配置通过 `chrome.storage.sync` 自动同步并实时生效。

## 安装方法（Chrome / Edge）

1. 克隆或下载本仓库到本地：
   ```bash
   git clone https://github.com/wuyihl/better-gemini-chat.git
   ```
2. 打开浏览器扩展程序管理页：
   - Chrome：`chrome://extensions/`
   - Edge：`edge://extensions/`
3. 开启右上角 **开发者模式**。
4. 点击 **加载已解压的扩展程序**，选择本仓库根目录 `better-gemini-chat`。
5. 打开或刷新 `https://gemini.google.com/` 即可使用。

## 目录结构

```text
better-gemini-chat/
├── manifest.json        # Manifest V3 扩展清单
├── icons/               # 16 / 32 / 48 / 128px 扩展图标
└── src/
    ├── content.js       # 注入 Gemini 页面的右侧导航与 Shadow DOM 样式
    ├── popup.html       # 扩展设置弹窗页面
    ├── popup.css        # Material 3 深浅色自适应弹窗样式
    └── popup.js         # 设置读取与实时同步逻辑
```
