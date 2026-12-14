#!/bin/sh
# 家底 · 升级后应用密码提示错误 一键修复
# ---------------------------------------------------------------------------
# 用法（在 NAS 的终端里，用 root 或加 sudo）：
#     curl -fsSL https://www.jiadi.lndo.top/repair.sh | sudo sh
#
# 它做什么：
#   1. 自动找到家底的账本目录（任意 /volN 卷，不写死 /vol1）；
#   2. 若家底服务正在运行，先安全停掉（避免运行中的进程把旧密码写回）；
#   3. 调用安装包里自带的 reset-vault.mjs 清掉「应用密码」这一项
#      （账本数据、账户、快照、历史一个字都不动；脚本会先自动备份到 .jiadi-keep/）；
#   4. 把 ledger.json 的属主/权限改回应用用户，避免服务读不到而启动失败。
#
# 它不会做什么：不联网上传任何数据、不改账本内容、不删账本、不碰其它应用。
# 想先审阅再运行，可以：
#     curl -fsSLO https://www.jiadi.lndo.top/repair.sh && less repair.sh && sudo sh repair.sh
# ---------------------------------------------------------------------------
set -eu

log(){ printf '%s\n' "$*" >&2; }
die(){ printf '\n✗ %s\n' "$*" >&2; exit 1; }

# 必须以 root 运行（要停进程、改属主）
[ "$(id -u)" -eq 0 ] || die "请用 root 运行：curl -fsSL https://www.jiadi.lndo.top/repair.sh | sudo sh"

# 1) 找账本数据目录（任意卷）
LEDGER=""
for f in /vol*/@appdata/jiadi/data/ledger.json; do
  if [ -f "$f" ]; then LEDGER="$f"; break; fi
done
[ -n "$LEDGER" ] || die "没找到家底账本（/volN/@appdata/jiadi/data/ledger.json），请确认已安装家底"
DATA=$(dirname "$LEDGER")
case "$DATA" in
  /vol*/@appdata/jiadi/data) : ;;
  *) die "数据目录路径异常：$DATA，已中止（未改动任何文件）" ;;
esac

# 2) 找 reset 脚本与 node（应用中心须已装 Node.js v22）
SCRIPT=""
for f in /vol*/@appcenter/jiadi/reset-vault.mjs; do
  if [ -f "$f" ]; then SCRIPT="$f"; break; fi
done
[ -n "$SCRIPT" ] || die "没找到 reset-vault.mjs，家底安装不完整，请重装后再试"
NODE=$(command -v node || true)
if [ -z "$NODE" ]; then
  NODE=$(ls /var/apps/nodejs_v2*/target/bin/node 2>/dev/null | head -n1 || true)
fi
[ -n "$NODE" ] || die "没找到 node（应用中心需已安装 Node.js v22）"

# 应用用户 = data 目录自身的属主
OWNER=$(stat -c '%u:%g' "$DATA")
APP_VAR=$(dirname "$DATA")                 # /volN/@appdata/jiadi
PIDFILE="$APP_VAR/runtime/server.pid"

log "数据目录：$DATA"
log "reset 脚本：$SCRIPT"
log "应用属主：$OWNER"

# 3) 若服务在跑，先停（等价于 stop.sh），否则运行中的进程会用内存里的旧密码把文件写回
if [ -f "$PIDFILE" ]; then
  pid=$(tr -d '[:space:]' < "$PIDFILE" 2>/dev/null || true)
  if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
    log "停止家底服务 pid=$pid ..."
    kill -TERM "$pid" 2>/dev/null || true
    i=0
    while [ "$i" -lt 25 ]; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.2
      i=$((i+1))
    done
    kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$PIDFILE" 2>/dev/null || true
fi
rm -f "$APP_VAR/data/server.lock" 2>/dev/null || true

# 4) 清掉应用密码（脚本自带备份 + 写入后回读校验，数据不动）
"$NODE" "$SCRIPT" --data-dir "$DATA" --yes

# 5) 属主/权限兜底：改回应用用户（root 下 reset 通常已还原，这里再确保一次）
chown "$OWNER" "$DATA/ledger.json" 2>/dev/null || true
chmod 600 "$DATA/ledger.json" 2>/dev/null || true
REAL=$(stat -c '%u:%g' "$DATA/ledger.json")
[ "$REAL" = "$OWNER" ] || die "属主修正失败：ledger.json=$REAL，应为 $OWNER。请手动执行：chown $OWNER $DATA/ledger.json"

log ""
log "✓ 完成：应用密码已清除、属主已修正，账本数据与自动备份都在。"
log "  下一步：打开「应用中心」把家底【启用】→ 打开家底 → 设置一个新的应用密码（≥6 位，含字母和数字）。"
