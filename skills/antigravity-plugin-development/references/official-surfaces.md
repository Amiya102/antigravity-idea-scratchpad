# 官方 UI 扩展契约与工程实践（Sidecar & MCP App）

本参考沉淀 Antigravity 2.0 官方插件体系（Sidecar 辅助面板 + MCP App）在实战中最易踩坑的契约细节、安全边界、跨进程存储与部署验证规范。

---

## 1. 插件清单与 Sidecar 启动契约

### 1.1 `plugin.json` 与目录边界
- `plugin.json` 仅保留官方允许的顶层字段（`name`、`displayName`、`version`、`description`、`logo`、`suggestedPrompts`、`author`、`homepage`、`repository`、`disabled`）；未知顶层字段会被加载器静默丢弃。
- 全局插件安装目录位于 `~/.gemini/config/plugins/<dir>/`；跳转管理页的 `customization://<dir>` 链接必须使用**目录名**而非 `name` 字段。
- 插件目录只存放可覆盖更新的代码与构建产物；用户持久数据单独存放在插件目录之外（并支持环境变量覆盖以隔离测试）。

### 1.2 Sidecar 配置与监听规则
- 视图声明放在 `sidecars/<id>/sidecar.json`：`has_web_ui: true`、`restart_policy: "always"`、`ui_config.views` 中声明 `entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE"`、`path: "/"` 与标题。
- HTTP 服务**只绑定 `127.0.0.1`**；端口按 `--port` > `ANTIGRAVITY_SIDECAR_WEB_PORT` > `PORT` > `0`（临时端口）顺序解析，启动后向 stdout 打印实际监听地址。
- **Windows Junction / Symlink 主模块守卫**：Windows 上 `~/.gemini` 可能是目录联接，Node 解析 `import.meta.url` 会落到真实路径，而 `process.argv[1]` 保留联接路径。主模块判断必须比较 `realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))`（异常时回退 `path.resolve`），否则宿主拉起进程后会直接 `exit 0`。

### 1.3 `SafeContentFrame` 自包含 HTML 与 `preload.js`
- Antigravity 可能在 `SafeContentFrame` 的 `blob:` 文档中渲染 Sidecar 页面，相对路径 `<link>` / `<script src>` 会失效。**服务端应返回自包含 HTML**，将 CSS、按依赖排好序的 JS 与 `preload.js` 直接内联，并转义其中的 `</style` 和 `</script`；同时保留 `GET /preload.js` 路由。
- 加载 `preload.js` 按顺序查找：`import.meta.resolve('sidecar_sdk/preload.js')` → 相对安装布局向上查找 `node_modules/sidecar_sdk/preload.js` → 独立浏览器最小同源与主题回退脚本。
- 开发期按源文件 `mtimeMs:size` 做内存缓存键，实现免重启热更新；同时输出诊断错误横幅捕获 `error` / `unhandledrejection`，防止白屏无提示。

---

## 2. 主题同步与两套 CSS 变量体系

| 宿主表面 | 主题注入机制 | 宿主 CSS 变量名 | 关键避坑 |
|---|---|---|---|
| **Sidecar (`AUX_PANE`)** | `theme-change` 消息（优先读 `event.data.payload?.cssVariables`）+ 根节点 `MutationObserver` + `prefers-color-scheme` | `--background`、`--foreground`、`--card`、`--border`、`--muted-foreground`、`--secondary`、`--primary` | 官方 `preload.js` 会在 `DOMContentLoaded` 给 `body` 写浅色内联背景（`var(--background, #fafafa)`），需同时给 `html` 设底色并在 `body` 上用 `!important` 覆盖为自定义主题变量，防止暗色闪白 |
| **MCP App (`ui://`)** | `@modelcontextprotocol/ext-apps` 的 `applyDocumentTheme` / `applyHostStyleVariables`（先注册 `onhostcontextchanged` 再 `connect()`） | `--color-background-{primary,secondary,tertiary}`、`--color-text-{primary,secondary,tertiary}`、`--color-border-{primary,secondary}`、`--font-sans` | 必须为所有变量声明完整的浅色/深色 fallback；默认 CSP 为 `default-src 'none'`，禁止外链脚本和样式 |

---

## 3. 宿主 SDK 与桥接接口契约

### 3.1 Sidecar 前端能力（`window.sidecar`）
- **请求鉴权**：优先使用 `window.sidecar.fetch`（自动携带 `X-Sidecar-Token`）。
- **发送与新建对话**：优先调用 `window.sidecar.agent.sendMessage(message, conversationId)` 和 `window.sidecar.agent.startConversation(message, title)`——`preload.js` 会在内部自动解析并附带 `projectId`，页面不要假设存在 `window.sidecar.projectId`。
- **工作区感知**：同时调用 `getWorkspaceUris()` 并订阅 `onWorkspaceChange(callback)`；注意避免晚返回的初始 `getWorkspaceUris()` 覆盖已经推送的新工作区。
- **动态标签标题**：可用时调用 `window.sidecar.ui.setTabTitle(title)`。

### 3.2 `/_sidecar/*` 后端桥接路由契约
若不使用 `SidecarApp` 而自建 HTTP 服务，需要精确对齐 `preload.js` 期望的 HTTP 边界：
- 使用 `execFile`（禁用 `shell: true`）调用 `process.env.ANTIGRAVITY_AGENTAPI_EXE`，参数数组为：
  ```js
  ['agentapi', 'send-message', ...(title ? ['--title', title] : []), conversationId, message]
  ['agentapi', 'new-conversation', '--model', model || 'flash', message]
  ['agentapi', 'get-conversation-metadata', conversationId]
  ```
- **成功响应原样透传 JSON**：`/_sidecar/get-conversation-metadata` 调用方直接读取 `response.conversationMetadata.metadata.projectId`，不要在外面再包 `{ ok: true, data: ... }`；空 stdout 返回 `{}`。CLI 不可用返回 `503`，执行失败返回 `502`。

### 3.3 MCP App 契约
- `mcp_config.json` 用 `${PLUGIN_ROOT}` 定位打包后的零依赖 stdio 服务（Antigravity 自动命名为 `<plugin>_<server>`）。
- 服务端必须同时声明 `resources` 与 `tools` 能力，且 **stdout 仅供 JSON-RPC 协议输出**（日志走 stderr）。
- UI 资源 URI 以 `ui://` 开头，MIME 为 `text/html;profile=mcp-app`，体积须小于 10 MiB。
- 入口工具必须能用空对象 `{}` 调用，同时返回 `content`（简短文本）与 `structuredContent`（前端初始状态）；仅给前端调用的 CRUD 工具声明 `_meta: { ui: { visibility: ['app'] } }` 避免污染模型工具列表。
- 前端严格遵循顺序：先注册 `ontoolinput` / `ontoolresult` / `onhostcontextchanged`，再 `await app.connect()`，连接后根据 `app.getHostCapabilities()` 显式裁剪不支持的按钮（例如 `global` 视图没有 `message` 能力）。

---

## 4. 跨进程共享存储与本地安全边界

1. **多进程读写同步**：
   - 当 Sidecar 与 MCP Server（或其他伴随进程）共用同一份数据文件时，进程内用 Promise 串行队列，跨进程用排他锁文件（`open(lockPath, 'wx')` + 抖动重试 + 超时回收陈旧锁）。
   - 每次读写前检查文件签名（`mtimeMs:size`），磁盘变化即重新加载；写操作在持锁期间重新校验签名、写入同目录临时文件、`sync` + `close` 后原子 `rename`（Windows 上对 `EPERM`/`EBUSY` 做有限重试）。
   - 解析或结构校验失败时先备份 `.corrupt.<timestamp>.json` 再初始化，绝不静默丢数据。
2. **本地 HTTP 安全**：
   - 配置 `ANTIGRAVITY_SIDECAR_UI_TOKEN` 时用常量时间比对校验受保护接口；无 Token 本地调试模式对写请求强制校验回环 `Host`、匹配 `Origin` 和 `sec-fetch-site: same-origin`。
   - 限制请求体上限（如 256 KB，超限返回 `413`），API 响应加 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`。
3. **原子部署与热更新**：
   - 安装脚本先创建 `.update-in-progress` 标记再同步文件，在 `finally` 中删除；Sidecar 文件监视器看到该标记时延后退出，避免复制到一半半热重载。
   - 如仅更新了插件 MCP 服务，可通过 Antigravity Language Server `RefreshMcpServers` 触发重连并用 `GetAllPlugins` / `GetMcpServerStates` 核验实际状态。
4. **面板外外部系统窗口（仅限特殊边界）**：
   - 仅当明确禁止任何宿主调试连接**且**用户接受外部独立窗口（非页内 DOM 排版）时才考虑；若在 Windows 上实现，应使用 Win32 `Owned Window`（将宿主 HWND 设为 `Owner`）配合 `ShowWithoutActivation` 而非全局 `TopMost`。不要用外部贴皮窗口冒充页内原生排版按钮。
