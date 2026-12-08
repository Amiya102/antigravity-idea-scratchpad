---
name: antigravity-plugin-development
description: 开发或排查 Antigravity 2.0 桌面端 UI 插件。适用于选择页面挂载方位（输入框、左侧栏、顶栏、消息区、右侧辅助面板）、接入宿主 DOM 做出原生风格按钮与浮窗、主题融合、防切页失焦、随软件自启动，以及官方 Sidecar / MCP App 契约与跨进程状态持久化。
---

# Antigravity UI 插件开发指南

本技能用于指导开发高融合度的 Antigravity 2.0 桌面端 UI 插件，不限定具体业务功能或按钮位置。动工前先完成两步确认：**目标交互要放在哪个界面区域**，以及**采用官方沙箱视图还是宿主 DOM 原生集成**。

## 1. 先选集成层级

| 集成层级 | 适用场景 | 能力与边界 | 延伸参考 |
|---|---|---|---|
| **官方 Sidecar 辅助面板** | 需要完整工作区、与对话并排、调用宿主对话/工作区 API | 官方支持 `SIDECAR_UI_ENTRYPOINT_AUX_PANE`；运行在隔离 iframe 中，不能越界绘制宿主主页面控件 | [official-surfaces.md](references/official-surfaces.md) |
| **官方 MCP App** | 需要独立左栏全页入口、对话内联卡片，或与模型工具联动 | 官方支持 `aux_pane` / `global` 入口与 `ui://` 资源；点击左栏 `global` 入口会切换当前主视图 | [official-surfaces.md](references/official-surfaces.md) |
| **宿主 DOM 原生嵌入** | 按钮必须直接参与宿主主界面排版（如输入框底栏、顶栏、左栏项）并就地弹出原生浮窗 | 社区工程路线（需本机 Electron 调试端口与用户明确授权，非官方公开 API）；宿主版本更新可能改变选择器或组件签名，必须做运行时探测与优雅降级 | [host-dom-integration.md](references/host-dom-integration.md) |

**选型避坑（动工前先对齐）：**
- **区分“位置可灵活”与“集成层不可偷换”**：用户放宽按钮具体方位，不等于接受外部系统浮窗替代宿主 DOM 排版。只要核心体验要求“嵌入页面、与原生控件一起排版”，就不要用外部贴皮窗（坐标追踪/像素采样）凑数，避免陷入反复调坐标和配色的返工。
- **先核验环境与边界，再定技术路线**：不要仅因“官方没有公开该位置插槽”就跳过可行性核验。若用户明确要求宿主 DOM 嵌入，先确认目标环境是否具备本地调试端口及用户授权，核清能否由 Sidecar 托管完整链路（`Sidecar 自启 → 本机 CDP 连接 → 宿主 DOM 挂载 → 切会话自动重挂`），再如实说明兼容性限制。
- **把“核心挂载链路”与“组件层实现”分开讲清**：首次方案对比时明确区分——核心链路决定“自启 + 原生排版 + 失焦常驻”，而组件层可在“轻量抗升级（Shadow DOM + 原生 Popover + 宿主语义变量）”与“深度复用宿主 React 私有组件”之间独立取舍。

## 2. 快速定位页面 UI 区域

Antigravity 2.0 主界面分为 5 个主要交互区域：**左侧导航栏**、**会话顶部栏**、**聊天输入框底栏**、**对话消息操作区**、**右侧辅助面板 / 概览区**。

- 根据目标位置查阅 [layout-map.md](references/layout-map.md)，获取各区域对应的官方入口声明方式、已验证的宿主 DOM 方位锚点、插入规则与避坑点。
- **不要硬编码绝对坐标或截屏像素匹配**；优先挂载到稳定的语义锚点与 Flex 容器流中，在目标机器上实际核验节点存在后再渲染。

## 3. 让控件融入宿主界面（不突兀原则）

1. **按抗升级成本选择组件层，再对齐语义变量**：
   - **轻量抗升级组件层（宿主 DOM 嵌入首选）**：挂入真实 DOM 锚点后，使用 `Shadow DOM + 宿主语义 CSS 变量 + 浏览器原生 popover="manual"`。既能真正参与原生 Flex 排版、样式隔离，又避开随宿主构建变化的 React 私有组件符号。
   - **深度原生组件层（需复用宿主复杂交互时选用）**：运行期按特征匹配宿主 React 组件并沿 `__reactFiber$` 继承 Context，视觉动效与宿主一致，但需承担宿主升级后的签名维护成本。
   - **视觉对齐底线**：无论哪种组件层，都须匹配相邻原生控件的尺寸、圆角、`currentColor` 图标笔画与间距，严禁硬编码单一明暗色值。
2. **区分三套主题 CSS 变量**：
   - **宿主页面内**：直接继承 `--background`、`--foreground`、`--card`、`--border`、`--muted-foreground`、`--secondary`、`--primary`、`--success`、`--warning`、`--error`。
   - **Sidecar iframe**：监听 `theme-change` 并优先读取 `event.data.payload?.cssVariables`，回退用解析后的 `--background` 亮度判定深浅色；注意覆盖 `preload.js` 写入 `body` 的浅色内联默认背景，避免暗色闪白。
   - **MCP App iframe**：使用 `@modelcontextprotocol/ext-apps` 的 `applyDocumentTheme` / `applyHostStyleVariables`，映射 `--color-background-{primary,secondary,tertiary}`、`--color-text-*`、`--color-border-*` 与 `--font-sans`。
3. **窄屏自适应**：嵌入聊天输入框底栏等空间受限区域时，配合容器查询（如 `@container input-footer`）在宽度收缩时自动隐藏文字标签、保留图标与 `aria-label`。
4. **弹层与键盘体验**：
   - 弹层优先使用宿主原生 Popover 或浏览器 Top-Layer `popover="manual"`，自带避障且不被父容器 `overflow: hidden` 裁切。
   - 显式关闭条件统一为：`Esc`、再次点击触发按钮、点击浮窗外部或提交完成；输入法组词（`event.isComposing`）期间放行 `Enter` 和 `Esc`。
   - 用户文本与标签始终使用 `textContent` 或受控表单控件渲染，避免 `innerHTML` 注入风险。

## 4. 随 Antigravity 自启动与失焦常驻

- **随软件自动生效**：
  - 所有需要常驻的后台能力统一放入插件的 Sidecar（`sidecars/<id>/sidecar.json` 配置 `restart_policy: "always"`），由 Antigravity 宿主自动拉起与回收，避免要求用户每次另点外部启动器。
  - Windows 用户目录可能是 junction/symlink：Sidecar 主模块入口判断必须用 `realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))`（带异常回退），否则会静默退出。
  - 宿主 DOM 注入型插件在 Sidecar 内维护低频轮询（如每 4 秒）+ `Page.addScriptToEvaluateOnNewDocument` + 首次 `Runtime.evaluate` + 页面内 `MutationObserver`，同时覆盖冷启动、页面重载和切换会话导致的 DOM 重建。
- **切窗口/分屏失焦依然存在**：
  - **宿主 DOM 节点天然满足失焦常驻**：作为 Antigravity 渲染进程内部元素，窗口失去焦点、分屏移去别的软件时它依然稳稳留在页面上，被其他应用遮挡时也自然按系统窗口层级退居其后，无需也不要依赖 `GetForegroundWindow()` 做显隐切换。
  - **面板内浮层不绑死 `blur` 销毁**：使用 `popover="manual"` 或受控 Popover 状态，避免仅因 `window.blur` 或 `visibilitychange` 就清空未保存输入；如果用户需要分屏去别处复制内容再回来，应保留编辑态与草稿。
  - **多视图/多进程共享数据**：将持久状态放在插件安装目录之外的数据目录；跨进程读写必须使用排他锁文件 + 重读磁盘校验 + 临时文件原子 `rename`（详见 [official-surfaces.md](references/official-surfaces.md)）。

## 5. 按需查阅专项文档

- **找页面位置与 DOM 锚点** → 读取 [references/layout-map.md](references/layout-map.md)
- **做类似 `agy-powertools` 的宿主 DOM 原生按钮与浮窗** → 读取 [references/host-dom-integration.md](references/host-dom-integration.md)
- **做官方 Sidecar / MCP App、安全边界、热更新与跨进程存储** → 读取 [references/official-surfaces.md](references/official-surfaces.md)

## 6. 通用验收门禁

交付前逐项核实可观察结果，并明确说明实际验证到哪一层：

1. **随宿主启动**：以用户日常方式启动 Antigravity，启用插件后入口自动出现，无静默退出或端口报错。
2. **视觉与响应式**：切换深/浅色主题、拖动窗口与右侧辅助面板宽度、不同系统 DPI 下，按钮对齐相邻控件、文字图标清晰、无暗色闪白、浮窗不溢出或被裁切。
3. **失焦与切会话**：点击分屏另一侧其他应用、切换会话、刷新视图后，入口依然保持在目标方位且不遮挡外部软件；弹层内未提交输入不会因临时切窗丢失。
4. **交互与输入法**：按钮可点击无拖拽吞事件；中文输入法组词按 `Enter`/`Esc` 不误触发提交或关闭；卸载/禁用插件时 DOM 与监听器完整清理。
5. **安全与热更新**：本地服务仅监听 `127.0.0.1` 并做 Token/同源保护；同步安装使用 `.update-in-progress` 标记且不拷贝开发依赖与用户数据；跨进程并发读写无丢数据或残留锁文件。
