#!/usr/bin/env bash
# Assemble fnOS FPK from fnos/ + current app sources. Does not mutate source tree app payload permanently.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FNPACK="${FNPACK:-}"
if [[ -z "$FNPACK" ]]; then
  if command -v fnpack >/dev/null 2>&1; then FNPACK="$(command -v fnpack)"
  elif [[ -x "$HOME/.local/bin/fnpack" ]]; then FNPACK="$HOME/.local/bin/fnpack"
  else echo "错误: 未找到 fnpack" >&2; exit 1; fi
fi

# 本机 fnpack 若没有 cert 子命令（<1.3.3），打出来的包不带开发者签名：
# 侧载照常能装，但提交应用中心审核会被拒（「安装文件缺少可信签名信息」）。
# 上架包一律由 CI 产出（release.yml 固定 fnpack 1.3.3 并导入证书）。
if ! "$FNPACK" --help 2>&1 | grep -q 'cert'; then
  echo "提示: 本机 fnpack 不支持签名（无 cert 子命令），本次产物未签名；上架包请用 CI 构建。" >&2
fi

VERSION="$(node -p "require('$ROOT/package.json').version")"
MANIFEST_VER="$(sed -n 's/^version[[:space:]]*=[[:space:]]*//p' "$ROOT/fnos/manifest" | head -1 | tr -d '[:space:]')"
UI_VER="$(sed -n "s/^const APP_VERSION = '\([0-9.]*\)';.*/\1/p" "$ROOT/jiadi-ui.html" | head -1)"
[[ -n "$UI_VER" ]] || { echo "错误: jiadi-ui.html 里找不到 const APP_VERSION（关于面板版本号）" >&2; exit 1; }
[[ "$VERSION" == "$MANIFEST_VER" ]] || { echo "错误: package.json($VERSION) 与 fnos/manifest($MANIFEST_VER) 版本不一致" >&2; exit 1; }
[[ "$VERSION" == "$UI_VER" ]] || { echo "错误: package.json($VERSION) 与 jiadi-ui.html APP_VERSION($UI_VER) 不一致" >&2; exit 1; }

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/jiadi-fpk.XXXXXX")"
cleanup() { rm -rf -- "$STAGE"; }
trap cleanup EXIT

PAYLOAD="$STAGE/payload"
mkdir -p "$PAYLOAD"
rsync -a --exclude '.DS_Store' --exclude '*.fpk' --exclude 'app/server.mjs' --exclude 'app/ledger-domain.mjs' \
  --exclude 'app/shared-client.js' --exclude 'app/jiadi-ui.html' --exclude 'app/package.json' \
  "$ROOT/fnos/" "$PAYLOAD/"

# Runtime files live at TRIM_APPDEST root (fnpack extracts app/).
cp "$ROOT/server.mjs" "$ROOT/ledger-domain.mjs" "$ROOT/shared-client.js" "$ROOT/jiadi-ui.html" "$ROOT/package.json" \
  "$PAYLOAD/app/"
# 忘记密码时的离线恢复工具要随包走：装到 /vol1/@appcenter/jiadi/ 之后管理员才能就地运行
cp "$ROOT/notify.mjs" "$PAYLOAD/app/notify.mjs"
cp "$ROOT/scripts/reset-vault.mjs" "$PAYLOAD/app/reset-vault.mjs"
chmod +x "$PAYLOAD/app/reset-vault.mjs"

chmod +x "$PAYLOAD"/cmd/*

(cd "$STAGE" && "$FNPACK" build --directory "$PAYLOAD")
PKG="$STAGE/jiadi.fpk"
[[ -s "$PKG" ]] || { echo "错误: fnpack 未生成 jiadi.fpk" >&2; exit 1; }

mkdir -p "$ROOT/dist"
OUT="$ROOT/dist/jiadi-${VERSION}-fnos-all.fpk"
mv -f "$PKG" "$OUT"
node -e "
const {createHash}=require('crypto'),fs=require('fs');
const p=process.argv[1];
const d=createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.writeFileSync(p+'.sha256', d+'  '+require('path').basename(p)+'\n');
console.log(p, d);
" "$OUT"
echo "已生成: $OUT ($(du -h "$OUT" | cut -f1))"
