# 工具卡片上的改动统计

摘要行右上角的徽章，不用展开就能看见改了多少。

- `edit` 跑完：`+A −D`（绿/红），来自 pi 存进会话的 `toolResult.details.diff`，是实际行数。
- `edit` 执行中：`+A −D · N 处`（淡色），按参数估算；`toolcall_end` 时参数已齐，一进“运行中”就能看到，
  跑完会被实际值替换（tooltip 会写明“按参数估算”）。
- `write`：`N 行`，来自工具参数里的 content；tooltip 里带字节数。
- 统计在右上角 `.tmeta` 里，参数行本身仍占满整行（从最左铺到最右）。

pi 只在 `edit` 的结果里给 diff（`write` 是覆盖写，`details` 为空），所以 `write` 显示的是写入行数而不是与旧文件的差异。
只有 `bash` 会发执行中的增量输出（`tool_execution_update`）；write/edit 不发中间态。

相关代码：`argsStats()` / `diffStats()` / `statEl()`（`public/app.js`），
测试：`test/ui-stats-test.mjs`。
