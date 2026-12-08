# Antigravity 页面 UI 区域方位指引

本参考按 Antigravity 2.0 桌面端常见 UI 区域分类，汇总**官方扩展入口**与**已核实的宿主 DOM 方位锚点**，帮助开发者快速确定交互控件应挂在何处。

> **版本漂移防护**：宿主 DOM 结构与 `data-testid` 随 Antigravity 更新可能调整。编码时不要假设选择器永不失效：先探测首选锚点，必要时提供语义回退，锚点缺失时优雅隐藏而非挂到错误位置。

---

## 1. 左侧导航栏（Left Sidebar）

适合放**全局功能入口、独立视图切换、全局状态指示**。

- **官方入口**：MCP App 在入口工具 `_meta['com.google.antigravity/ui'].entrypoints` 中声明 `{ type: "global", title: "..." }`。注意：官方 `global` 视图打开后会切离当前对话主画布。
- **宿主 DOM 锚点**：
  - 首选参考节点：`a[href="/customizations"]`（即左侧栏“插件 / Customizations”导航项）。
  - 挂载方式：从该锚点向上找到所属导航行容器（避免停留在横向子元素内），把自定义全宽导航项（`block w-full`）插在其 `nextSibling` 位置，与「新建会话 / 自动化 / 插件」对齐。
  - 交互注意：如果点击目标是弹出浮窗而不是跳转路由，点击事件需 `stopPropagation()` 且不要触发侧栏路由导航。

---

## 2. 会话顶部栏（Conversation Titlebar）

适合放**轻量全局工具按钮、顶部下拉浮窗触发器、会话级快捷操作**（不占主对话与输入框空间）。

- **官方入口**：无官方插件插槽。
- **宿主 DOM 锚点**：
  - 首选参考节点：`[data-testid="titlebar-more-actions"]`（会话顶栏右上角三点菜单 `⋮` 按钮，紧邻右侧辅助面板开关）。
  - 挂载方式：插入在锚点左侧（`anchor.before(mount)`），外层容器必须设 `display: inline-flex; align-self: center; flex: none; -webkit-app-region: no-drag;`。
  - **关键避坑**：Electron 顶部栏默认属于窗口拖拽区（`-webkit-app-region: drag`），若注入按钮未显式声明 `no-drag`，点击会被窗口拖拽吞掉。
  - 浮窗展开方向：向下右对齐展开（`top = triggerRect.bottom + gap`，`left` 贴齐按钮右侧并夹紧在视口内），`max-height` 受限于视口底部余量。

---

## 3. 聊天输入框底栏（Composer Footer）

适合放**与当前对话/输入紧密相关的紧凑胶囊按钮、状态指示器、向上弹出的快捷面板**（`agy-powertools` 的上下文环、速率与额度胶囊即位于此）。

- **官方入口**：无官方插件插槽。
- **宿主 DOM 锚点**：
  - 输入框卡片容器：`.surface-composer-card`（内部含 `[data-testid="agent-input-box"]` / `[data-lexical-editor="true"]`），底栏为 `.agy-composer-footer`。
  - **主会话输入框锚点**：查询 `.surface-composer-card` 内的 `[data-testid="model-selector-trigger"]`（模型选择器按钮），向上回溯到直接父级 `getComputedStyle(el).display === 'flex'` 的节点，将 `<span class="inline-flex items-center shrink-0">` 插在 `anchor.nextSibling` 处。
  - **子代理输入框锚点**：页面可能同时存在多个 `.surface-composer-card`；不含 `[data-testid="model-selector-trigger"]` 的通常为子代理输入框，其左侧工具行对应 `.agy-composer-footer > div:first-child > div:last-child`（回退 `.agy-composer-footer > div:first-child`）。
  - **窄屏容器查询配合**：宿主输入底栏定义了 CSS 容器 `input-footer`，可按需响应：
    ```css
    @container input-footer (max-width: 500px) {
      .my-trigger { width: 28px; min-width: 28px; padding-inline: 0; gap: 0; justify-content: center; }
      .my-trigger .my-label { display: none; }
    }
    ```
  - 浮窗展开方向：优先向上展开（`placement: 'top-end'` 或 `top-start`），避免遮挡输入文字与发送按钮。

---

## 4. 对话内容与消息操作区（Conversation View & Turn Actions）

适合放**单轮回复元信息、消息级快捷操作（导出/复制/分支等）**。

- **官方入口**：MCP App 工具返回结果可渲染为对话内联卡片（Inline，高度自动伸缩上限 800px）。
- **宿主 DOM 锚点**：
  - 主会话容器：`[data-testid="conversation-view"]`
  - 用户输入与模型回复步骤：`[data-testid="user-input-step"]`、`[data-testid="agent-response"]`
  - **隔离边界**：查找操作行时务必排除 `[data-markdown-root]`（消息正文内部）、`.surface-composer-card` 以及自身注入容器（自定义 `data-*-root` 属性），避免误挂进代码块或用户引文中。

---

## 5. 右侧辅助面板与概览区（Auxiliary Pane & Overview）

适合放**需要较大空间、多列表检索/筛选/编辑、与主对话并排常驻的工具工作台**。

- **官方入口（推荐优先使用）**：
  - Sidecar：在 `sidecar.json` 的 `ui_config.views` 中声明 `entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE"`，自动进入右侧辅助面板 `+` 下拉菜单与标签栏，并可用 `[标题](sidecar://<plugin>/<sidecar>/)` 胶囊唤起。
  - MCP App：在工具 `_meta['com.google.antigravity/ui'].entrypoints` 中声明 `{ type: "aux_pane", title: "..." }`。
- **宿主 DOM 锚点（仅在深度定制辅助栏布局时参考）**：
  - 主画布与右侧辅助面板分栏容器：`[data-testid="aux-pane-split"]`
  - 概览面板停靠与浮层容器：`[data-testid="overview-panel-host"]`、`[data-testid="overview-panel-host-overlay"]`

---

## 快速定位核查流程（换版本时必做）

1. 先按目标区域测试首选 `data-testid` / 语义属性是否唯一且可见（`getBoundingClientRect().width > 0 && height > 0`）。
2. 确认目标容器的排版模型（`display: flex`、`gap`、`align-items`、`overflow`）与拖拽属性（`-webkit-app-region`）。
3. 检查多实例场景（如同时打开主会话输入框和子代理输入框），按容器作用域（`closest('.surface-composer-card')` 等）分别绑定独立挂载点与状态，避免互相覆盖。
