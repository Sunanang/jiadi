# 家底 FPK 签名说明

家底的安装包分两种：**侧载包**（应用中心「手动安装」）与**上架包**（提交应用中心审核）。
侧载**不校验签名**，自己用不必签；只有提交审核才必须签，否则平台报「安装文件缺少可信签名信息」。

## 现状

| 项 | 值 |
| --- | --- |
| 签名方式 | GitHub Actions（`ubuntu-24.04`，签名只能在 Linux 上做） |
| fnpack | **1.3.3**，下载后校验 sha256 `1464d6aa9b995ebecb263c5ec60f0f4a7cbf45e0ce887836755fd65abd647d1e` |
| 证书私钥 | `~/.fnos/developer.key`（权限 600，**永不入 Git、不打印、不贴聊天**） |
| 开发者证书 | `~/.fnos/developer.crt`，主体 `CN=fnOS Development: dev_bffbf9b1c8`，签发者 `fnOS App Center CA`，有效期 2026-12-03 → **2027-12-03** |
| 仓库 Secrets | `FNOS_DEV_KEY` / `FNOS_DEV_CRT` |
| 本地 fnpack | 1.2.3（无 `cert` 子命令）→ **本地打不出签名包，上架包只能由 CI 产出** |

证书是**开发者级**的，与 `appname` 无关：同一张证书既能签家底，也能签别的应用，不需要为每个应用单独申请。

## 只有三样东西必须一字不差

| 对齐点 | 两边来自 | 对不上的表现 |
| --- | --- | --- |
| 签名证书 | 平台签发 → 导入 CI | 安装文件缺少可信签名信息 |
| 包名 `appname` | 平台建应用时填的 × `fnos/manifest` | 安装文件不属于当前应用 |
| 桌面入口 ID | `fnos/manifest` 的 `desktop_applaunchname` × `fnos/app/ui/config` 的键 | 打包失败，或装上点图标没反应 |

家底当前：`appname = jiadi`，入口 ID `jiadi.main`（10 字符，远小于 32 上限），与 `app/ui/config` 的 `.url` 键一致。

## CI 里怎么签的

`.github/workflows/release.yml` 的 `build` job：

1. 下载 **fnpack 1.3.3** 并校验 sha256，`--help` 里必须有 `cert`（没有就报错退出，防止悄悄退回未签名）；
2. 若存在 `FNOS_DEV_KEY`：把两个 Secret 写成 `$RUNNER_TEMP/developer.key` / `.crt`（600 权限），跑 `fnpack cert import`，再 `cert status` 打印证书信息；
3. 证书 45 天内到期就打 `::warning::` 提醒续期；
4. 没有 Secret 时**不失败**，只打一条 warning 产出未签名包（侧载照常可用）；
5. `fnpack build` —— 导入证书后**默认就签名**，不需要额外参数（`--nosign` 只给本地调试用）；
6. `scripts/verify-fpk-signature.py`：有 Secret 时加 `--require-signed`（没签上就退出 1），没有则只报告。

## 本地准备（只做一次）

```bash
# 1) 生成私钥与 CSR（私钥终身不换，放仓库之外）
bash scripts/fnos-signing-setup.sh keygen

# 2) 把 ~/.fnos/developer.csr 上传到开发者平台换 developer.crt

# 3) 导回证书，并写入仓库 Secrets（不打印内容）
bash scripts/fnos-signing-setup.sh import /path/to/developer.crt
```

`import` 会校验证书与私钥是否配对（公钥指纹比对），不配对直接退出——配错的证书签出来的包平台不认。

## 签名自检

```bash
python3 scripts/verify-fpk-signature.py dist/*.fpk                 # 只报告
python3 scripts/verify-fpk-signature.py --require-signed dist/*.fpk  # 未签名即失败
```

检查项：

1. `META-INF` 三件套齐全：`checksums.json` / `developer.crt` / `signature.json`；
2. `checksums.json` 里每个文件的 SHA-256 与包内实际一致；
3. manifest 的 `appname` / `version`（纯数字 `主.次.修订`）/ `desktop_applaunchname`（≤32 且与 `app/ui/config` 的键一致）；
4. manifest 行尾必须是 **LF**（CRLF 会被 fnOS 的 shell 解析错）。

家底把应用打成 `app.tgz`，所以脚本会钻进 `app.tgz` 读 `ui/config` 做入口 ID 交叉核对。

**签名值本身验不了**：飞牛对 `checksums.json` 做了未公开的规范化，用证书公钥去验必然不过——这不代表包坏了。能验的只有结构与校验和一致性，签名链交给平台 CA。

## 三个必须记住的坑

1. **签名后不要再动包**。任何二次修改（改 manifest、重打 tar.gz、补执行位）都会让签名失效，必须重新 `fnpack build`。构建脚本里「打包后修行尾/补权限」的收尾动作要挪到打包之前。
2. **证书过期后打包仍会「成功」**，只是平台不认，报错完全不像证书问题。所以 CI 里有 45 天预警；续期用**同一把私钥**重新生成 CSR 换新证书即可。
3. **Windows 版 fnpack 1.3.3 有写盘 bug**（`Compress ... sync ...: Access is denied`），签名的包必须在 Linux 上打（CI / NAS / WSL / Docker）。

## 报错速查

| 报错片段 | 原因 | 处理 |
| --- | --- | --- |
| 安装文件缺少可信签名信息 | 包未签名 | 用 CI 的 1.3.3 + 证书重打 |
| 安装文件不属于当前应用 | `appname` ≠ 平台登记 | 改 manifest；改名无效 |
| exceeds the 32-character limit | 入口 ID 太长 | 缩短 `desktop_applaunchname` 与 `ui/config` 键 |
| Required file manifest is missing | 不在含 manifest 的目录 | `cd` 进包根目录 |
| `sync ...: Access is denied` | Windows 版 fnpack 1.3.3 | 换 Linux 打包 |
| 装上后点图标没反应 | 入口 ID 与 `ui/config` 键不一致 | 两边改成一字不差 |

## 与上架相关的版本规则

- `version` 必须是纯数字 `主.次.修订`，不要 `v` 前缀、不要 `-beta`；
- 提交审核的版本必须**大于**线上版本，不能靠重提交覆盖已发布版本；
- 平台**不支持降级上传**：有 bug 只能发更高版本；
- 每次发版只改 `version`，`appname` 一个字符都别动（改了等于换应用，数据目录也跟着换）。
