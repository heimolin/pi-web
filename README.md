# pi-web

在浏览器里操作本机 [pi](https://github.com/earendil-works/pi) coding agent：会话管理、模型与思考等级、文件读写/上传下载、本地终端、pi 配置编辑。

- 后端：Node 服务，通过 pi 官方 **RPC 模式**（`pi --mode rpc`，JSONL）驱动 pi 子进程。
- 前端：无构建步骤的原生 HTML/CSS/JS，xterm.js 已随仓库内置（`public/vendor/`），不依赖 CDN。
- 无数据库：状态都在 pi 自己的会话目录和 `data/` 里。

文档：本文（部署运行） · [docs/usage.md](docs/usage.md)（界面功能与交互） · [docs/rpc.md](docs/rpc.md)（pi RPC 对应表与已知限制）

---

## 1. 环境要求

| 项目 | 要求 |
|---|---|
| Node.js | **≥ 22.19**（`node -v` 确认；`scripts/run.sh` 会在版本过低时告警） |
| pi | 已安装且能被服务启动（PATH 里有 `pi`，或用 `piBin` / `--pi-bin` / `PI_WEB_PI_BIN` 指定绝对路径） |
| 编译工具 | 仅 `node-pty`（PTY 支持）需要。装不上不影响启动：终端面板会回退到 `script` 命令 |
| 平台 | Linux / macOS。ARM（aarch64，例如各类开发板）没有 node-pty 预编译包，必须本机编译 |
| 内存/磁盘 | 每个会话对应一个 pi 子进程；按 `maxSessions` 估算即可 |

Debian/Ubuntu 上准备编译工具（仅当 `npm install` 报 `node-gyp` / `python not found`）：

```bash
sudo apt-get update && sudo apt-get install -y build-essential python3 make g++
```

## 2. 安装

```bash
cd pi-web

# 1) 依赖
npm install                      # 编译不了 node-pty 时：npm install --omit=optional

# 2) 配置（二选一或都用；两个文件都已被 .gitignore 排除）
cp config.env.example config.env    # 环境变量形式，systemd 会自动加载（推荐做部署参数）
cp config.example.json config.json  # JSON 形式（内含密码，别提交）

# 3) 启动
npm start                        # 默认 http://127.0.0.1:8787
scripts/run.sh --host 0.0.0.0    # node 不在 PATH 时用启动脚本（可 PI_WEB_NODE 指定 node）
```

浏览器打开 `http://127.0.0.1:8787/`。

**node 不在 PATH 里**是最常见的启动失败原因（pi 自带的 Node 只写进 pi 自己的运行环境，不一定在你的登录 shell 里）：

```bash
node -v || ls ~/.local/share/pi-node/current/bin      # 看看 node 在哪
PI_WEB_NODE=~/.local/share/pi-node/current/bin/node scripts/run.sh --host 0.0.0.0
```

## 3. 首次访问

默认只监听 `127.0.0.1`，本机浏览器免登录直接可用。要从别的机器访问，两种方式：

```bash
# A) 推荐：不开端口，走 SSH 端口转发（无需密码，零暴露）
ssh -L 8787:127.0.0.1:8787 user@server   # 然后本机打开 http://127.0.0.1:8787

# B) 监听局域网地址：必须设密码，并收窄受信网段
node server.js --host 0.0.0.0 --port 8787 \
  --password "$(openssl rand -hex 16)" \
  --trusted-networks 127.0.0.0/8,192.168.1.0/24
```

鉴权按**来源 IP**判定，不看监听地址：

| 模式 | 行为 |
|---|---|
| `auto`（默认） | 来源 IP 属于回环或 `trustedNetworks` → 免登录；其它来源要求登录。配了 `password` 用它，没配则启动时在日志里打印一次性随机密码 |
| `always` | 所有来源（含 127.0.0.1）都必须登录 |
| `off` | 完全不鉴权，只应在可信网络里用 |

- `trustedNetworks` 内置默认：`127.0.0.0/8, ::1/128, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7, fe80::/10`；`--trusted-networks` / `PI_WEB_TRUSTED_NETWORKS` 会整体覆盖。
- 登录后写 HttpOnly Cookie（7 天），WebSocket 复用同一 Cookie；所有写操作做同源校验（防 DNS rebinding）。
- 实时确认当前鉴权状态：`curl -s localhost:8787/api/auth`（返回 `mode / required / authorized / clientIp / trustedNetworks`）。

## 4. 配置

优先级：**命令行参数 > 环境变量 > config.json > 内置默认值**。

```bash
node server.js --help     # 完整参数
```

| 配置项 | CLI | 环境变量 | config.json | 默认 |
|---|---|---|---|---|
| 监听地址 | `-H, --host` | `PI_WEB_HOST` | `host` | `127.0.0.1` |
| 端口 | `-p, --port` | `PI_WEB_PORT` | `port` | `8787` |
| 工作目录 | `-w, --workspace`（可重复） | `PI_WEB_WORKSPACES`（`:` 分隔） | `workspaces` | 家目录 |
| pi 可执行文件 | `--pi-bin` | `PI_WEB_PI_BIN` | `piBin` | `pi` |
| 会话目录 | `--sessions-dir` | `PI_WEB_SESSIONS_DIR` | `sessionsDir` | `~/.pi/agent/sessions` |
| 自身数据目录 | `--data-dir` | `PI_WEB_DATA_DIR` | `dataDir` | `./data` |
| 访问密码 | `--password` | `PI_WEB_PASSWORD` | `password` | 无（`auto` 下生成一次性密码） |
| 鉴权模式 | `--auth` / `--no-auth` | `PI_WEB_AUTH` | `auth` | `auto` |
| 受信网段 | `--trusted-networks` | `PI_WEB_TRUSTED_NETWORKS` | `trustedNetworks` | 见上 |
| 反代取真实 IP | `--trust-proxy` | `PI_WEB_TRUST_PROXY=1` | `trustProxy` | `false` |
| 最大并发 pi 进程 | `--max-sessions` | `PI_WEB_MAX_SESSIONS` | `maxSessions` | `6` |
| 空闲回收（分钟） | `--idle-minutes` | `PI_WEB_IDLE_MINUTES` | `idleShutdownMs`(ms) | `30` |
| 有后台子代理时不回收 | `--no-keep-subagent-sessions` 关掉 | `PI_WEB_KEEP_SUBAGENT_SESSIONS=0` 关掉 | `keepSubagentSessions` | `true` |
| 后台子代理最长挡回收（小时） | `--subagent-hold-hours <n>` | `PI_WEB_SUBAGENT_HOLD_MAX_HOURS` | `subagentHoldMaxMs`(ms) | `24` |
| 只读模式 | `--read-only` | `PI_WEB_READ_ONLY=1` | `readOnly` | `false` |
| 配置文件路径 | `--config` | `PI_WEB_CONFIG` | – | `./config.json` |
| 事件缓冲 | – | – | `eventBuffer` | `400` |
| 上传上限（字节） | – | – | `uploadMaxBytes` | `209715200`（200MB） |
| pi 附加参数 / 环境 | – | – | `piExtraArgs` / `piEnv` | `[]` / `{}` |

要点：

- 路径都支持 `~` 与 `~/x` 展开；相对路径按服务进程的 cwd 解析。
- `config.json` 与 `config.env` 内含密码，已在 `.gitignore` 里 —— **不要提交**。仓库里只放 `config.example.json` / `config.env.example`。
- 界面里也能加工作区（写进 `<data-dir>/workspaces.json`，重启后仍生效）；来自配置的条目只能在配置里改。详见 [docs/usage.md](docs/usage.md)。

## 5. 常驻运行

### systemd（推荐）

```bash
scripts/install-service.sh      # 生成 unit、daemon-reload、enable、restart
journalctl -u pi-web -f
```

脚本会自动把 node 绝对路径、node 目录、pi 目录、运行用户的 HOME 写进 unit（模板：`scripts/pi-web.service.template`）。需要调整时给它这些环境变量，不改脚本内容：

| 变量 | 作用 | 默认 |
|---|---|---|
| `PI_WEB_NODE` | node 绝对路径 | 自动在 PATH、`~/.local/share/pi-node`、nvm、fnm 里找 |
| `PI_WEB_SERVICE_USER` | 服务运行用户 | `root` |
| `PI_WEB_PI_BIN` | pi 可执行文件（用于推导 PATH） | `pi` |
| `PI_WEB_PI_DIR` | 直接指定 pi 所在目录 | `command -v pi` 的目录 |
| `PI_WEB_UNIT` | unit 写入路径 | `/etc/systemd/system/pi-web.service` |

之后改部署参数：编辑 `<安装目录>/config.env` 后 `systemctl restart pi-web`，或 `systemctl edit pi-web` 覆盖 `Environment`。

手工写 unit 时两条铁律：`ExecStart` 必须是 node 的**绝对路径**；`Environment=PATH=` 必须同时包含 **node 目录和 pi 目录**（pi-web 要 fork pi 子进程）。

```ini
[Service]
Type=simple
User=<用户>
WorkingDirectory=<安装目录>
Environment=PATH=<node目录>:<pi目录>:/usr/local/bin:/usr/bin:/bin
Environment=HOME=<该用户的家目录>
EnvironmentFile=<安装目录>/config.env
ExecStart=<node绝对路径> <安装目录>/server.js
Restart=always
RestartSec=3
LimitNOFILE=65535
```

> 不要加 `NoNewPrivileges=` / `ProtectSystem=strict`：node-pty 创建终端会失败。

非 systemd 环境（容器等）：

```bash
setsid nohup scripts/run.sh --host 0.0.0.0 >>/var/log/pi-web.log 2>&1 &
```

（普通 `nohup ... &` 容易被会话清理带走。）

### 升级 / 回滚

```bash
systemctl stop pi-web
cp -a data data.bak                              # data/ 里是 secret.key 与 workspaces.json
git pull && npm install && npm run copy-vendor   # 非 git 部署则解压覆盖，保留 config.* 与 data/
systemctl start pi-web && journalctl -u pi-web -n 50
```

回滚：换回旧代码 + `systemctl restart pi-web`；`data/` 与 `config.*` 与版本无关，可直接复用。

## 6. 反向代理 / HTTPS

nginx 需要转发 WebSocket 并把真实来源 IP 交出去，否则 `auto` 模式下所有请求都会变成 `127.0.0.1`（等于免鉴权）：

```nginx
location / {
  proxy_pass http://127.0.0.1:8787;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;      # /ws/* 必需
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_read_timeout 3600s;
}
```

同时给 pi-web 加 `--trust-proxy`（或 `PI_WEB_TRUST_PROXY=1`），并把 `trustedNetworks` 设成你真正信任的网段。

HTTPS 额外好处：浏览器剪贴板 API 只在 HTTPS 或 localhost 下可用，局域网 HTTP 访问时「复制回复」会退回 `execCommand`（可能失败）。

## 7. 安全清单

- [ ] `password` 用长随机串（`openssl rand -hex 16`），不要用弱口令：终端面板等同给一个 shell。
- [ ] 不需要对外时只监听 `127.0.0.1`，用 SSH 端口转发访问。
- [ ] 对外时 `trustedNetworks` 收窄到具体网段，或直接用 `--auth always`。
- [ ] 多人/低信任场景加 `--read-only`：禁写文件、删除、终端、装扩展。
- [ ] 文件访问被限制在 `workspaces` + 会话目录内，`..` 穿越返回 403；只把需要的目录加进 `workspaces`。
- [ ] `data/secret.key`（权限 600）是登录 Cookie 的签名密钥：备份它，泄露它等于能伪造登录态；删掉则所有已登录浏览器需重新登录。
- [ ] 确认 `config.json`、`config.env`、`data/`、`*.key` 都在 `.gitignore` 里，仓库里没有它们。
- [ ] 防火墙只放行必要端口，必要时反代上加 TLS + 认证。

## 8. 故障排查

| 现象 | 原因 / 处理 |
|---|---|
| `node: command not found` / `npm: command not found` | node 不在 PATH：用 `scripts/run.sh`（可配 `PI_WEB_NODE`），或把 node 目录加入 PATH |
| `npm install` 报 `node-gyp` / `python not found` | node-pty 需编译：装 `build-essential python3 make g++`；或 `npm install --omit=optional`（终端回退 `script`） |
| ARM 上 `Cannot find module ... pty.node` | aarch64 无预编译包，需 `npm rebuild node-pty`（要有编译器）；x86-64 拷来的 `node_modules` 不能复用，换机器要重装 |
| `Cannot find package 'ws'` | 没在 `pi-web` 目录执行过 `npm install` |
| `EADDRINUSE` | 端口被占：`ss -ltnp \| grep 8787` 看是谁，换 `--port` 或停掉旧进程 |
| 页面能开、发消息报「pi 不存在」 | PATH 里没有 `pi`：用 `PI_WEB_PI_BIN` / `--pi-bin <绝对路径>`，或把 pi 目录写进 PATH（systemd 安装脚本会自动做） |
| 非本机访问一直 401 / 反复要登录 | `--auth always` 或来源 IP 不在 `trustedNetworks`：`curl -s <地址>/api/auth` 看 `clientIp`；反代后要加 `--trust-proxy` |
| WebSocket 连不上（`/ws/*` 失败） | 反代没转发 `Upgrade`/`Connection`，或超时报文被切断（见第 6 节） |
| 启动后过一会儿连不上 | 进程被会话清理带走：用 systemd 或 `setsid nohup ... &` |
| 向上翻长会话，翻到一半就“到底”了、看不到第一句 | 历史用当前分支的全部条目，**不在压缩处剪断**（`readSessionMessages`）；滚到顶会自动加载下一页。若还是翻不到，`curl '…/api/sessions/messages?path=…&limit=100&before=<oldestEntryId>'` 看 `olderCount` 是不是提前变 0，以及 `totalMessages` 与文件里 `grep -c '"type":"message"'` 是否呰得上 |
| 界面能开但刷新后消息不全 | 历史由服务端直接读会话文件（`GET /api/sessions/messages`，按 entry 游标分页），不依赖事件缓冲；事件缓冲 `eventBuffer` 只影响断线期间的**增量事件**重放，太小只会丢掉正在流式输出的那几条的中间过程，可增大 `eventBuffer` |
| 打开长会话要等很久 / 历史看着像丢了 | 已经不走 `get_messages`（几十秒、几十 MB），而是直接读 JSONL；若仍失败会显示「会话历史没加载出来」与重试按钮（不是“还没有消息”），同时看 `journalctl -u pi-web` |
| 服务重启后全部要重新登录 | `data/secret.key` 被删/换了（预期行为） |
| 异步子代理跑了几十分钟，跑完却没唤醒主会话 | 先看 `curl -s <地址>/api/sessions/liveness`：`sessions[].held` 空、`recent` 里有 `reap` 条目，就是主会话进程被空闲回收了（唤醒只能投给启动它的那个 pi 进程，进程没了通知就没人收）。已修：有后台子代理在跑就跳过空闲回收（`keepSubagentSessions`，默认开）。子代理的活没丢，结果在 `async-subagent-results/result-pending/` 里等下一次打开该会话时补送 |
| 分不清是自己关的还是被内存杀掉 | `journalctl -u pi-web \| grep -E "回收空闲\|pi 进程退出"`：有「回收空闲 pi 进程」= pi-web 按空闲关的；只有「pi 进程退出 code=null signal=SIGKILL」且没有回收行 = 被外部杀（常见 OOM，再查 `journalctl -k \| grep -i oom`）；日志里「还有 N 个后台子代理在跑」= 掉唤醒的那次 |
| `systemctl restart pi-web` 后正在跑的 pi 全没了 | 预期：pi 是 pi-web 的子进程，服务重启会带走它们（会话文件保留，列表里可重开）。要重启先确认没有会话挂着后台子代理 |

## 9. 目录结构

```
server.js                      HTTP + WebSocket 服务
src/config.js                  配置解析（CLI / 环境变量 / config.json）
src/auth.js                    密码登录、Cookie、同源校验
src/pi/rpc.js                  pi --mode rpc 子进程与 JSONL 协议
src/pi/manager.js              多个 pi 进程生命周期、事件缓冲、扩展 UI 状态
src/pi/partial.js              流式消息的服务端重建（断线续看）
src/pi/sessionfiles.js         会话 JSONL：扫描/统计/历史重建（活动分支+压缩）/图片块取用/重命名/删除
src/api/                       文件、pi 配置、会话的 REST 接口
src/ws/                        会话 / 本地终端的 WebSocket 桥
public/                        前端（index.html / app.js / app.css / vendor/）
scripts/run.sh                 启动脚本（自动定位 node）
scripts/install-service.sh     安装 systemd 服务
scripts/pi-web.service.template systemd unit 模板
scripts/copy-vendor.mjs        从 node_modules 重新生成 public/vendor
config.example.json            配置样例（提交进仓库）
config.env.example             环境变量样例（systemd EnvironmentFile）
data/                          运行时生成：secret.key、workspaces.json（不提交）
```

## 10. 开发与维护

```bash
npm run check          # 语法检查（server.js + public/app.js + src/ + test/）
npm test               # 回收判断 + 目录统计的回归测试（不联网、不花钱）
npm run test:ui        # 界面回归测试：换会话（目录不变）、侧栏「目录…」（需要 devDep jsdom）
npm run test:all       # 上面两个
npm run copy-vendor    # 升级 @xterm/* 后重新生成 public/vendor（前端不走 CDN，这份产物要提交）
```

- `test/liveness-test.mjs`：喂假的后台子代理状态文件，验证「有子代理在跑就不回收 / runner 死了照样回收 / 结果待送达也不回收」；`test/ui-*.mjs` 会真起 pi-web + pi 进程再用 jsdom 点界面（要 `npm i -D jsdom`，不发消息所以不花 token）。
- 界面功能与交互细节：[docs/usage.md](docs/usage.md)
- RPC 能力对应表、已知限制：[docs/rpc.md](docs/rpc.md)
- 提交前确认没有把本机信息写进代码：内网地址、绝对路径、账号信息都属于部署配置，应走 `config.json` / `config.env` / 环境变量，而不是写死在仓库里。
- 提交作者信息建议用可公开的别名邮箱（GitHub 上永久可查）：
  ```bash
  git config user.name  "<你的名字>"
  git config user.email "<你的GitHub用户名>@users.noreply.github.com"
  ```
