#!/usr/bin/env bash
# pi-web 启动脚本：自动定位 node（不依赖 PATH），前台运行，其余参数透传给 server.js。
#   用法: scripts/run.sh [--host 0.0.0.0 --port 8787 ...]
#   指定 node: PI_WEB_NODE=/path/to/node scripts/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."

MIN_NODE=22   # 见 package.json engines

find_node() {
  if [ -n "${PI_WEB_NODE:-}" ]; then
    if command -v "$PI_WEB_NODE" >/dev/null 2>&1; then command -v "$PI_WEB_NODE"; return; fi
    echo "PI_WEB_NODE=$PI_WEB_NODE 找不到或不可执行" >&2
    return 1
  fi
  if command -v node >/dev/null 2>&1; then command -v node; return; fi
  # 常见安装位置（含 pi 自带的 Node、nvm、fnm）
  local c
  for c in \
    "$HOME"/.local/share/pi-node/current/bin/node \
    /usr/local/bin/node /usr/bin/node \
    "$HOME"/.nvm/versions/node/*/bin/node \
    "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node; do
    if [ -x "$c" ]; then echo "$c"; return; fi
  done
  return 1
}

if ! NODE="$(find_node)"; then
  echo "找不到 node。请安装 Node.js $(MIN_NODE) 或更高版本，或把它加入 PATH，或用 PI_WEB_NODE 指定绝对路径：" >&2
  echo "  PI_WEB_NODE=/usr/local/bin/node scripts/run.sh --host 0.0.0.0" >&2
  exit 127
fi

NODE_BIN_DIR="$(cd "$(dirname "$NODE")" && pwd)"
# 让服务内部调用 pi / npm 时也能找到同目录的可执行文件
export PATH="$NODE_BIN_DIR:$PATH"

NODE_MAJOR="$("$NODE" -e 'console.log(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt "$MIN_NODE" ]; then
  echo "警告：node $("$NODE" -v 2>/dev/null) 低于所需版本（>= $MIN_NODE），可能无法运行 pi-web" >&2
fi

exec "$NODE" server.js "$@"
