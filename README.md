# 灵感草稿本

打开草稿本辅助面板，点击工具栏的「随手记」即可在列表上方写草稿。弹层使用面板收到的宿主主题，切到分屏的其他应用复制文字时可以保持展开。按 `Ctrl+Enter` 存入灵感，按 `Esc` 收起并回到入口。

浮窗、辅助面板和 MCP 编辑器共用 `~/.gemini/scratchpad/notes.json`。重新打开浮窗或聚焦辅助面板即可看到另一视图保存的内容。可通过 `IDEA_SCRATCHPAD_DATA_DIR` 指定共享数据目录。

## 安装

从源码构建需要 Node.js 24。构建后可预览安装路径与文件，再同步插件至 Antigravity 配置目录。安装包已包含 MCP App 和服务器的构建产物。

```sh
npm ci
node scripts/build-mcp.mjs
node scripts/install.mjs --dry-run
node scripts/install.mjs
```

默认安装目录为 `~/.gemini/config/plugins/idea-scratchpad`。可通过 `--target <dir>` 或 `ANTIGRAVITY_PLUGIN_TARGET` 指定其他目录。更新后重新构建并运行安装命令，然后在 Antigravity 中启用插件。

## 会话里的常驻按钮

打开会话后，纸笔按钮在顶栏三点菜单左边；会话布局只提供输入框时，入口在模型选择器旁。按钮属于 Antigravity 页面，随工具栏移动和更新。编辑弹层继承宿主主题颜色，分屏切换焦点时继续保留。按 `Esc` 或点击窗内其他控件可收起。

Sidecar 自动复用现有的本机 Electron 调试端口。使用已经启用调试端口的快捷方式（如 Powertools 的 Windows 快捷方式）即可，无需另开启动器。默认使用 `%APPDATA%/Antigravity/DevToolsActivePort`；自定义资料目录可用 `IDEA_SCRATCHPAD_HOST_PROFILE` 指定。有调试端口但还没打开会话时，入口会等待可用的工具栏。没有调试端口时仍可使用辅助面板和 MCP 编辑器。可用 Sidecar 的 `/api/health` 查看 `toolbarStatus`。

## 使用

- 在「随手记」输入正文或添加 `#标签`，按 `Ctrl+Enter` 存入列表。卡片内编辑时，同一快捷键保存，`Esc` 取消。
- 浮窗内的草稿也会自动保存。再次点图标、点击浮窗外部，或从浮窗内按 `Esc` 都能收起浮窗。聊天区可继续操作。
- 按 `/` 聚焦搜索框，按 `Esc` 清除搜索。点击卡片上的标签即可筛选。
- 在更多操作菜单中导出当前视图。导出的 Markdown 也会包含当前随手记。
- 删除单条灵感后，可以在 6 秒内撤销。显示对话操作时，可将草稿或卡片正文发送到 Antigravity。

## 本地开发

```sh
node sidecars/idea_scratchpad/server.mjs --port 0
node scripts/build-mcp.mjs
node --test --test-isolation=none sidecars/idea_scratchpad/test/*.test.mjs mcp-src/test/*.test.mjs test/*.test.mjs
```

在浏览器中打开终端输出的 `http://127.0.0.1:<port>` 可调试右侧面板。若需实时替换 MCP HTML，可将 `IDEA_SCRATCHPAD_MCP_HTML` 指向本地构建产物。

## 附带开发 Skill

仓库内的 [`skills/antigravity-plugin-development/`](skills/antigravity-plugin-development/SKILL.md) 提供了一套通用 Antigravity 2.0 UI 插件开发指南（含页面方位索引、宿主 DOM 原生接入模式与官方 Sidecar / MCP App 契约）。如需全局启用，将该目录复制到 `~/.gemini/config/skills/antigravity-plugin-development/` 即可。
