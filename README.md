# dsh-session-steward

队长调度插件：把 DSH 里已有的项目会话收编到「队长」名下，带租约和回执派活，并支持两个会话之间带回来回的传话。

## 功能

- `steward_list_sessions` / `steward_read_session`：按项目列出、查看会话摘要。
- `steward_claim` / `steward_release` / `steward_members` / `steward_integrate`：认领旧会话到队长名下（可批量按项目收编），查看名册。
- `steward_assign` / `steward_reply` / `steward_say`：给成员派活（带排他租约），或直接和另一个会话对话并等它的回复。
- `steward_new_captain` / `steward_new_session` / `steward_transcript` / `steward_archive` / `steward_delete_session`：新建队长/会话、读对话、归档与删除。
- 本地 HTTP 接口（默认 127.0.0.1:8778）：`/state`、`/transcript`、`/send`、`/admin`、`/archive`，供页面或脚本使用。

## 安装

从 GitHub：

```sh
dsh plugin --profile <profile> add git+https://github.com/USER/dsh-session-steward.git
```

或把仓库克隆到本地后用路径安装：

```sh
dsh plugin --profile <profile> add ./dsh-session-steward
```

然后在 profile 的 bundles 里启用 `dsh-session-steward`。

## 配置

插件配置（均可省略）：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `python` | 自动探测（环境变量 `STEWARD_PYTHON` 优先） | 运行随包 Python 脚本的解释器 |
| `dir` | 包内 `python/` | 脚本目录 |
| `dataDir` | `~/.dsh/session-steward` | 名册（registry.json）与传话记录（bridges.json） |
| `uiPort` | `8778` | 本地 HTTP 接口端口 |

需要 Python 3（脚本只用标准库）。

## 数据

- `registry.json`：队长名册、成员认领、租约、最近回执。
- `bridges.json`：`steward_say` 的来回记录（等待回复、已完成、失败）。

## 说明

认领只做登记，不改动被认领会话本身的历史和配置；用户直接进入会话发言视为接管，可释放租约。
