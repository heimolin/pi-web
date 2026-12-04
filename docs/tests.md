# 测试怎么跑

两套：`npm test` 是纯服务端逻辑（快、离线、不起浏览器）；`npm run test:ui` 起真的
pi-web + 真的 pi，再用 jsdom 或 Headless Chrome 驱动界面。都不发模型请求，
所以跑完不会产生 token 费用。

```bash
npm run check      # 每个 js/mjs 过一遍 node --check
npm test           # 服务端逻辑测试
npm run test:ui    # 界面测试（缺依赖会自动跳过而不是失败）
npm run test:all   # 两套都跑
```

## 依赖

- `jsdom`：模拟 DOM，够覆盖"点了某个按钮之后列表/弹窗变成什么样"这类结构断言。
- `puppeteer`：真 Chrome，用来**量几何**（宽度、行数、每行多少字符），CSS 的事不能靠猜。
  首次 `npm i -D puppeteer` 会下载 chrome-headless-shell；本机跑不动通常少这几个库：
  `apt-get install -y libnspr4 libnss3 libdrm2 libgbm1 libxkbcommon0 libxcomposite1
  libxdamage1 libxfixes3 libxrandr2 libasound2 libatk1.0-0 libatk-bridge2.0-0
  libpango-1.0-0 libcairo2 libatspi2.0-0 libxshmfence1`
  （缺 `libnspr4` 时报 "error while loading shared libraries"。）
- 界面测试要本机 `pi` 可执行（会真的 fork pi 起会话，但不发消息）。

## 每个测试在守什么

| 文件 | 守的东西 |
| --- | --- |
| `test/liveness-test.mjs` | 空闲回收判定：有活跃子代理时不回收、跑完恢复回收、runner 死了且 marker 过期就回收、待送达结果也算活跃、超过 hold 上限照样回收 |
| `test/cwds-test.mjs` | `/api/sessions/cwds`：按目录聚合会话数量与最近时间、排序、limit、目录不存在返空 |
| `test/history-paging-test.mjs` | 历史翻页必须能追溯到第一句：压缩点**不**剪断历史、`context_edit` 删掉的不出现、分支外条目不混进来、游标失效返 409 |
| `test/ui-switch-test.mjs` | 「换会话（工作目录不变）」：默认只列同目录、两步确认、切完目录不变、原进程按选择关掉 |
| `test/ui-dirs-test.mjs` | 侧栏「目录…」：列目录+数量、筛会话列表、在某目录新建会话（预填）、`+ 加工作区` |
| `test/ui-bash-card-test.mjs` | 工具卡片摘要行带出命令全文、展开不重复、`!命令` 实时卡片同样、CSS 不再单行 nowrap、窄屏不隐藏上下文统计 |
| `test/ui-layout-test.mjs` | 量出来的布局：参数行从最左铺到最右、收起折 `--cmd-lines` 行、展开后 `clientHeight == scrollHeight`、每行字符数（宽屏 ≥60、手机 ≥30）、edit 的旧/新原样可见 |
| `test/ui-history-test.mjs` | 只滚动（不点芯片）就能一路加载到第一句；加载时正在看的那条不被顶走；**DOM 顺序必须按时间递增**（`prependBatch` 里多一个 `reverse` 就会整批倒序） |
| `test/ui-stats-test.mjs` | 改动统计徽章：write 行数、edit 实际 `+A −D`（来自 `details.diff`）、执行中的估算 `≈+A −B · N 处`、参数还在流的时候也要有东西（`partialArgs`） |

当前一共 3 个服务端测试 + 6 个界面测试；`npm run test:ui` 跑完约一两分钟（起 5 个临时 pi-web + 真的 pi，但不发消息、不花 token）。

## 写新界面测试的套路

1. 起临时服务：`node server.js --host 127.0.0.1 --port <随机> --workspace <tmp> --sessions-dir <tmp> --data-dir <tmp> --no-auth`。
2. 造会话文件：`<时间戳>_<会话id>.jsonl`，头一行 `{type:"session",...}`，后面 `{type:"message",id,parentId,...}` 串成链；`mtime` 设成不同值，列表排序才稳定。
3. jsdom：`JSDOM.fromURL(url, { runScripts: "outside-only" })` → 补 `Terminal`/`FitAddon`/`ResizeObserver`/`matchMedia` 桩 → `window.eval(app.js 全文)` → 点侧栏条目进会话。
   - 别在同一个 window 上 `eval` 第二遍 app.js：会多一套 websocket 重连与定时器把进程挂住。
   - 只想测纯函数就切一段源码 `new Function(...)` 执行，把 `h` / `fmtStamp` 之类当参数喂进去。
   - 收尾要么 `window.close()`，要么显式 `process.exit()`，否则 `startClock` 的定时器让测试挂住。
4. puppeteer：`puppeteer.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] })`，
   `setViewport` 出桌面/手机两种宽度，断言写 `getBoundingClientRect()` 的数字，而不是"有没有某个 class"。

## 踩过的坑（别再犯）

- 无 `g` 标志的 `re.exec(s)` 循环不会前进 `lastIndex` → 死循环。取"最后一处"用 `s.matchAll(new RegExp(src, "g"))`。
- `prepend(frag)` 会保留 fragment 内部顺序，前面多一次 `.reverse()` 就是整批倒序。
- `overflow-wrap: anywhere` 会把 min-content 压成 1 个字符；配合 `flex: 1` + `min-width: 0` 会让文本列塌成一竖条。
- jsdom 不做布局，CSS 回归必须用真 Chrome 量。
- 工具统计的数据源不对等：pi 只在 `edit` 的结果里给 `details.diff`（`write` 是 `details: undefined`），
  所以 `write` 只能给写入行数；要精确的改动行数得服务端读旧文件做 diff。
- 只有 `bash` 会发 `tool_execution_update`；write/edit 执行中没有中间态，
  但参数是用 `toolcall_delta` 逐段推过来的，得从未闭合 JSON 里抢出已收到的部分。

## 改完怎么确认没弄坏

1. `npm run check` —— 语法。
2. `npm test` —— 回收判定、目录聚合、历史翻页（这三块最容易改坏）。
3. `npm run test:ui` —— 界面结构与几何；改 CSS 必跑 `ui-layout-test.mjs`。
4. 真机看一眼：长会话往上滚（能到第一句、不乱序）、跑一次 `edit`/`write`（右上角有统计）、
   起一个 `async: true` 子代理后关掉浏览器页面（会话不被空闲回收，日志里有「不回收」那一行）。
