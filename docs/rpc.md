# pi RPC 能力对应表与已知限制

pi-web 不实现 agent 逻辑，只把 pi 的 RPC 模式（`pi --mode rpc`，JSONL 请求/事件流）映射成 REST + WebSocket 给前端。

## RPC → 界面

| RPC | 界面位置 |
|---|---|
| `prompt` / `steer` / `follow_up` / `abort` / `clear_queue` | 输入框按钮、停止、清队列 |
| `get_state` / `get_messages` / `get_session_stats` | 打开会话时自动加载（历史默认走服务端直读 JSONL，`get_messages` 只当退回路径）、状态栏 |
| `set_model` / `get_available_models` | 顶栏模型下拉 |
| `set_thinking_level` / `get_available_thinking_levels` | 顶栏思考等级 |
| `set_steering_mode` / `set_follow_up_mode` | 顶栏「引导：全部/逐条」 |
| `compact` / `get_session_stats` | 压缩按钮 + 状态栏 |
| `set_auto_compaction` / `set_auto_retry` / `abort_retry` | 「自动压缩」「自动重试」开关；重试进行中出现「停止自动重试」 |
| `get_last_assistant_text` | 「复制回复」 |
| `agent_settled` / `auto_retry_*` / `compaction_*` / `queue_update` | 状态灯、toast、待执行队列面板（`queue_update` 同时存进会话，`hello` 与 `/api/running` 会带回） |
| `bash` / `abort_bash` | 输入框 `!cmd` |
| `new_session` / `switch_session` | 新建会话 / 打开磁盘会话（各起一个 pi 进程） |
| `fork` / `clone` / `get_fork_messages` / `get_tree` / `get_entries` | Fork、克隆、分支树 |
| `export_html` | 导出（默认导出到会话所在目录，路径由服务端报告的 `sessionsDir` 推导） |
| `set_session_name` / `session_info_changed` | 重命名 |
| `get_commands` | `/` 命令补全 |
| `extension_ui_request` / `extension_ui_response` | 弹窗与状态条 |

## pi-web 自己的端点（不走 RPC）

| 端点 | 作用 |
|---|---|
| `GET /api/sessions/messages?path=\|id=&limit=&before=` | 从会话 JSONL 重建可显示消息（**当前分支的全部条目** + `context_edit`，注意：历史**不**在压缩处剪断，压缩点之前的照样能翻到；压缩条目自身以 `compactionSummary` 返回），返 `{ messages, olderCount, newerCount, oldestEntryId, newestEntryId, leafId, totalMessages }`；图片块换成 `ref`。往上翻页传 `before=<上一页的 oldestEntryId>`；游标不在当前分支上（会话被 fork/分支变了）返 409 |
| `GET /api/sessions/image?path=\|id=&entry=&index=` | 按 entry + 内容块序号取一个 image 块的字节（历史里的图片不进 JSON，缩略图按需拉） |
| `GET /api/fs/dirs?path=&limit=` | 只列目录（末段当前缀），给路径输入框的下拉用；返 `{ path, parent, prefix, entries, truncated, workspaces }` |
| `GET /api/sessions/cwds?limit=` | 哪些目录里有会话：`[{ cwd, count, latest }]`（按最近排序），给侧栏「目录…」用 |
| `GET /api/sessions/liveness` | 空闲回收的现场：`{ idleShutdownMs, keepSubagentSessions, roots, sessions[], liveRuns[], orphans[], recent[] }`——`sessions[].held` 是被后台子代理挡住的 run，`orphans` 是找不到唤醒对象的活跃 run，`recent` 是回收/退出决策的环形日志（journald 为 volatile 时特别好用） |

三者都受会话目录 / 工作区约束（`path` 必须在 `sessionsDir` 里，否则 `400 非法会话路径`）；`id=` 则取运行中 pi 进程当前的 `sessionFile`，避免 fork/clone 后用错文件。

## 已知限制

- **分支导航（`/tree` 里的选择跳转）** 没有对应 RPC，界面只能只读展示分支树；要跳转请用 Fork，或在终端标签里直接用 `pi`。
- 一个浏览器会话对应一个 `pi --mode rpc` 子进程；打开磁盘会话会新起进程（已存在则复用）。空闲超过 `idleShutdownMs` 自动回收（会话文件保留）；`agent_start`…`agent_settled` 之间（任务在跑）不会被空闲回收；**有后台子代理在跑（或结果待送达）也不会被回收**（`src/pi/liveness.js`，开关 `keepSubagentSessions`）——不然异步子代理跑完的唤醒就没人接了。`POST /api/launch` 带 `sessionPath` + `cwd` 时以 `cwd` 为准（界面上的「换会话」靠它把工作目录钉住）。
- 事件环形缓冲默认 400 条（`eventBuffer`）：长时间断线后重连，早期事件会被丢弃；已提交消息由服务端直读会话文件补齐（`/api/sessions/messages`），只有正在流式输出的那条靠服务端重建（`src/pi/partial.js`，单次输出超过 200k 字符后会截断，提交后仍完整显示）。
- 历史重建自己照搬了 pi 的 `buildContextEntries` + `context_edit` 规则（已与会话的 `get_messages` 结果逐项比对）；pi 若改了 context 规则，两边的展示可能短暂不一致，此时 `get_messages` 仍是权威结果。
- RPC 模式不支持 TUI 专属能力（主题切换、`custom()` 组件、内联图片协议等），详见 pi 文档 `rpc-extension-ui.md`。
- 浏览器剪贴板 API 只在 HTTPS 或 localhost 下可用；用局域网 IP + HTTP 访问时「复制回复」会退回 `execCommand`，仍失败会给出提示。
- 打开磁盘会话时会直接使用会话里记录的工作目录（即使它在 `workspaces` 之外 —— pi 本身不是沙箱）；新建会话、终端、文件浏览仍受工作区限制。
- 手机端（≤880px）侧栏改为抽屉：切换标签时自动开合，点条目里的操作按钮不会误收起。
