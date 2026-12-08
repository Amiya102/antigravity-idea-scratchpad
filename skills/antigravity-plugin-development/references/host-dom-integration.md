# 宿主 DOM 原生接入模式（社区工程参考）

当控件必须直接嵌入 Antigravity 主界面布局（例如聊天输入框底栏胶囊按钮、会话顶栏按钮、左侧栏自定义入口）且官方 Sidecar / MCP App 未开放对应插槽时，可参考 `agy-powertools` 等社区插件验证过的**Sidecar 常驻 + 宿主渲染进程原生集成**架构。

> **前提与安全边界**：该路线依赖 Electron 本机 CDP 调试端口（仅绑定 `127.0.0.1`），属于非官方集成方式。使用前必须征得用户明确知情与授权，不要静默修改用户系统快捷方式或把调试端口暴露到非回环网卡；所有宿主探测与注入均须支持版本失配时优雅降级和完整卸载清理。

---

## 1. 核心链路：Sidecar 托管生命周期

宿主 DOM 嵌入体验的核心链路是：**`Sidecar 自启 → 本机 CDP 连接 → 宿主 DOM 挂载 → 切会话/重绘自动重挂`**。不要因为缺少官方工具栏插槽就退回外部系统贴皮窗（反复修坐标和截屏配色），也不要把连接逻辑留在单独的手动启动器里——应把连接、注入、重挂、状态持久化与卸载回收全部收拢在插件自带的 Sidecar 进程内：

1. 在 `sidecars/<id>/sidecar.json` 中配置 `restart_policy: "always"`，随 Antigravity 启动自动拉起 Node 进程。
2. Sidecar 启动后立即执行一次探测，并启动低频健康轮询（例如每 **4 秒** 一次）：
   - 读取 Antigravity 配置目录下的 `DevToolsActivePort`（校验端口号 `1..65535` 与本地回环路径 `/devtools/browser/...`）。
   - 请求 `http://127.0.0.1:<port>/json/list` 过滤出 Antigravity 主渲染页面（校验本地 `https://127.0.0.1:<port>` origin 与 `/devtools/page/<id>` WebSocket 路径，拒绝重定向与无关页面）。
3. 对每个新发现的目标页面执行**双重注入**：
   - `Page.enable` + `Page.addScriptToEvaluateOnNewDocument({ source })`：确保页面刷新、热重载或导航后自动生效。
   - `Runtime.evaluate({ expression: source })`：确保对当前已打开的页面立即生效。
4. 后续轮询对已连接页面做轻量健康检查（比对插件 `version`、`bundleHash` 与 `healthy` 标志），发现渲染进程重启或插件热更新时自动重新注入；插件停用或 Sidecar 退出时调用 `Page.removeScriptToEvaluateOnNewDocument` 并执行页面内 `dispose()` 清理全部 DOM、定时器和事件监听。

---

## 2. 组件层选型：轻量抗升级 vs 深度复用宿主组件

完成上面的核心挂载链路后，按钮与浮窗的**组件层实现**有两条独立路线，方案讨论阶段就应向开发者/用户讲清取舍：

| 组件层路线 | 实现方式 | 优势 | 代价与适用场景 |
|---|---|---|---|
| **轻量抗升级（默认推荐）** | 真实 DOM 锚点 + `Shadow DOM` + 宿主 `:root` 语义 CSS 变量 + 浏览器原生 `popover="manual"` | 真正参与原生 Flex 排版；样式彻底隔离；**不依赖随宿主每次构建变化的 React 私有符号**，抗升级极强 | 复杂交互（如多级菜单/高级动效）需自行用轻量原生组件实现；适合绝大多数按钮与轻浮窗 |
| **深度复用宿主 React 组件** | 运行期按源码特征提取宿主 Button/Popover + 沿 `__reactFiber$` 继承 Context + `ReactDOM.createRoot` | 视觉、动效、主题与碰撞避让 100% 复用宿主原生组件 | 强依赖宿主打包特征与 Fiber 结构，Antigravity 大版本重构时需同步适配；适合深度集成型插件 |

### 2.1 轻量抗升级实现要点（推荐默认）
- 锚定宿主真实 DOM 节点后挂载 `<span data-myplugin-root>`，开启 `attachShadow({ mode: 'open' })` 并通过 `adoptedStyleSheets` 注入样式，避免污染宿主全局 CSS。
- 颜色直接继承宿主 `:root` CSS 变量（`var(--background)`、`var(--foreground)`、`var(--card)`、`var(--border)`、`var(--muted-foreground)`、`var(--secondary)`、`var(--primary)`），并在暗色/浅色下提供中性回退。
- 图标采用 `currentColor` 描边 SVG，尺寸、圆角和悬停底色（如 `color-mix(in srgb, currentColor 12%, transparent)`）对齐相邻原生按钮。
- 浮窗使用原生 `popover="manual"` 进入浏览器 Top Layer，彻底避开 `z-index` 层叠上下文和父容器 `overflow: hidden` 裁切。

### 2.2 深度复用宿主 React 组件要点（按需选用）
1. **运行期组件特征发现（不要硬编码混淆短名）**：解包 `react.forward_ref` / `react.memo` 读取函数源码文本，按唯一特征组合定位原生组件（如 Ghost Button、Popover 套件、Toast）。要求匹配结果严格唯一（`unique.length === 1`）；失配时记录诊断并降级到 2.1 的 Shadow DOM 模式，绝不拖垮宿主页面。
2. **沿 `__reactFiber$` 继承宿主 Context**：从挂载点附近宿主 DOM 元素读取 `__reactFiber$...`，沿 `node.return` 向上收集所有 `node.tag === 10`（Context Provider）及其 `memoizedProps.value`，用它们包裹自定义 React 子树后再 `ReactDOM.createRoot(mount).render(...)`，并加一层 ErrorBoundary 隔离运行时异常。

---

## 3. 挂载保活与防失焦消失

### 3.1 为什么 DOM 内部按钮在失焦/分屏时天然常驻
- 挂载在宿主 DOM 内的元素与 Antigravity 渲染进程同生共死：当你切到浏览器、终端或分屏另一侧时，它只是 Antigravity 窗口画面的一部分，**永远不会因失焦而消失**，被其他应用覆盖时也自然按系统窗口层级退居其后。
- 仅在浮窗内容本身上管理开关状态：**不要监听 `window.blur` 强制关闭正在编辑的弹层**，仅在显式动作（`Esc`、再次点击按钮、点击同文档外部区域、提交完成）时收起。

### 3.2 对抗 SPA 切会话与 React 重绘
Antigravity 切换会话或重排面板时，原有 DOM 节点可能被销毁重建：
- 给每个注入容器打上唯一标记属性（如 `data-myplugin-root="<kind>"`）并缓存 `{ root, mount, parent, source, sig }`。
- 用 `MutationObserver`（通过 `requestAnimationFrame` 节流合并）+ 低频周期校验监听容器变化：
  - 若 `mount.isConnected === false` 或锚点变更，先安全 `unmount()` 旧 root 再重新插入到新锚点。
  - 若签名 `sig` 未变化则跳过重渲染，避免引起输入抖动或 CPU 升高。
  - 更新或重排锚点时，确保只移动或替换自身 `data-myplugin-root` 节点，绝不修改宿主 React 管理的兄弟节点属性或文本结构。

---

## 4. 前端与 Sidecar 双向通信

避免在宿主页面里直连未鉴权的本地 HTTP 端口，优先走 CDP 绑定桥接：
- 连接目标时调用 `Runtime.addBinding({ name: '__myPluginHost' })`（建议带随机后缀或仅限已验证的 `origin` 与 `window.top === window`）。
- 前端将 `{ id, method, params }` 序列化后调用 `globalThis[binding](payload)`，等待带超时的 Promise 返回。
- Sidecar 监听 `Runtime.bindingCalled`，严格校验 `method` 白名单与参数结构后执行文件读写或本地逻辑，再通过 `Runtime.evaluate` 把结果回调给对应的 `executionContextId`。
- 暴露给页面的能力坚持**最小权限**：只开放该 UI 需要的明确业务操作，不暴露任意文件读写或任意命令执行。
