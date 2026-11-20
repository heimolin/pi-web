#!/usr/bin/env bash
# 安装 pi-web 为 systemd 服务（开机自启 + 崩溃自动重启）。
#
#   sudo scripts/install-service.sh
#
# 可配置的环境变量（都有合理默认值，不需要改就能跑）：
#   PI_WEB_NODE          node 绝对路径（默认自动在 PATH / pi-node / nvm / fnm 里找）
#   PI_WEB_SERVICE_USER  服务运行用户（默认 root）
#   PI_WEB_PI_BIN        pi 可执行文件（默认 pi，用于推导 PATH）
#   PI_WEB_PI_DIR        pi 所在目录，直接写进 unit 的 PATH（默认取 command -v pi 的目录）
#   PI_WEB_UNIT          unit 路径（默认 /etc/systemd/system/pi-web.service）
#
# 之后要改部署参数：编辑 __WORKDIR__/config.env（或 systemctl edit pi-web 覆盖 Environment），
# 然后 systemctl restart pi-web。
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

expand() {
  local p="$1"
  case "$p" in
    "~") echo "$HOME" ;;
    "~/"*) echo "$HOME/${p#~/}" ;;
    *) echo "$p" ;;
  esac
}

# --- node ---
NODE="${PI_WEB_NODE:-}"
if [ -n "$NODE" ] && ! command -v "$NODE" >/dev/null 2>&1; then
  echo "PI_WEB_NODE=$NODE 找不到或不可执行" >&2; exit 1
fi
if [ -z "$NODE" ]; then
  NODE="$(command -v node || true)"
fi
if [ -z "$NODE" ]; then
  for c in "$HOME"/.local/share/pi-node/current/bin/node /usr/local/bin/node /usr/bin/node; do
    if [ -x "$c" ]; then NODE="$c"; break; fi
  done
fi
[ -n "$NODE" ] || { echo "找不到 node：请先安装 Node.js >=22，或用 PI_WEB_NODE 指定绝对路径" >&2; exit 1; }
NODE="$(command -v "$NODE" 2>/dev/null || echo "$NODE")"
NODE="$(expand "$NODE")"

# --- 运行用户与它的 HOME ---
SERVICE_USER="${PI_WEB_SERVICE_USER:-root}"
SVC_HOME="$(getent passwd "$SERVICE_USER" 2>/dev/null | cut -d: -f6 || true)"
[ -n "$SVC_HOME" ] || SVC_HOME="${HOME:-/}"

# --- pi 所在目录（写进 unit 的 PATH）---
PI_BIN="${PI_WEB_PI_BIN:-pi}"
if [ -n "${PI_WEB_PI_DIR:-}" ]; then
  PI_DIR="$(expand "$PI_WEB_PI_DIR")"
else
  PI_DIR="$(dirname "$(command -v "$PI_BIN" 2>/dev/null || echo "$SVC_HOME/.pi/agent/bin/pi")")"
fi

UNIT="${PI_WEB_UNIT:-/etc/systemd/system/pi-web.service}"

# --- 提醒缺依赖 ---
if [ ! -d "$HERE/node_modules" ]; then
  echo "提示：$HERE/node_modules 不存在。终端面板需要 node-pty；先跑 npm install（编译不了可用 npm install --omit=optional，终端会回退到 script 命令）" >&2
fi
if [ ! -f "$HERE/config.env" ] && [ ! -f "$HERE/config.json" ]; then
  echo "提示：没有 config.env / config.json。服务会用默认值监听 127.0.0.1:8787；要对外提供服务请先：" >&2
  echo "  cp $HERE/config.env.example $HERE/config.env   # 然后填 PI_WEB_HOST / PI_WEB_PASSWORD" >&2
fi

SUDO=""
[ "$(id -u)" != "0" ] && SUDO="sudo"

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
sed -e "s|__WORKDIR__|$HERE|g" \
    -e "s|__NODE__|$NODE|g" \
    -e "s|__BINDIR__|$(dirname "$NODE")|g" \
    -e "s|__PI_DIR__|$PI_DIR|g" \
    -e "s|__USER__|$SERVICE_USER|g" \
    -e "s|__HOME__|$SVC_HOME|g" \
  "$HERE/scripts/pi-web.service.template" > "$TMP"

$SUDO tee "$UNIT" >/dev/null < "$TMP"
$SUDO systemctl daemon-reload
$SUDO systemctl enable pi-web
$SUDO systemctl restart pi-web
sleep 1
$SUDO systemctl --no-pager --full status pi-web | head -12

cat <<EOF

已安装：
  unit              $UNIT
  运行目录          $HERE
  node              $NODE
  运行用户 / HOME   $SERVICE_USER / $SVC_HOME
  PATH 里的 pi 目录 $PI_DIR
  部署参数文件      $HERE/config.env（不存在则用默认值；示例见 config.env.example）

常用命令：
  journalctl -u pi-web -f
  systemctl restart|stop|status pi-web
  systemctl edit pi-web        # 临时覆盖 Environment，改完 restart

注意：config.env 和 config.json 内含密码，已在 .gitignore 里，不要提交。
EOF
