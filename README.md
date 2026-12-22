# @kikyouovo/dsh-session-steward

队长调度插件：把 DSH 里已有的项目会话收编到「队长」名下，带租约和回执派活，并支持两个会话之间带回来回的传话。

## 功能

- `steward_list_sessions` / `steward_read_session`：按项目列出、查看会话摘要。
- `steward_claim` / `steward_release` / `steward_members` / `steward_integrate`：认领旧会话到队长名下（可批量按项目收编），查看名册。
- `steward_assign` / `steward_reply` / `steward_say`：给成员派活（带排他租约），或直接和另一个会话对话并等它的回复。
- `steward_new_captain` / `steward_new_session` / `steward_transcript` / `steward_archive` / `steward_delete_session`：新建队长/会话、读对话、归档与删除。
- 本地 HTTP 接口（默认 127.0.0.1:8778）：`/state`、`/transcript`、`/send`、`/admin`、`/archive`，供页面或脚本使用。

## 安装

从 GitHub 安装：

```sh
dsh plugin --profile <profile> add git+https://github.com/kikyouovo/@kikyouovo/dsh-session-steward.git
```

或把仓库克隆到本地后用路径安装：

```sh
dsh plugin --profile <profile> add ./dsh-session-steward
```

然后在 profile 的 bundles 里启用 `@kikyouovo/dsh-session-steward`。

## 队长规则（其它电脑同步）

这个插件只提供队长调度工具，**不包含队长提示词，也不会自动注入开发规则**。队长模式由 DSH 的 `team-lead` 预设启动，其工作规则由用户级 `~/.dsh/AGENTS.md` 和项目级 `AGENTS.md` 叠加提供。

`rules/团队开发规则.md` 是本机已确认规则的版本化副本，用于安装插件时一并带到其它电脑。每台目标电脑安装并启用插件后：

1. 打开用户级全局指令文件：Windows 为 `C:\Users\<Windows用户名>\.dsh\AGENTS.md`，macOS / Linux 为 `~/.dsh/AGENTS.md`；没有就新建。
2. 把 `rules/团队开发规则.md` 整节追加进去；如果对方已有同名“团队开发规则（队长模式重点适用）”小节，只替换该小节，不覆盖对方原有的个人全局习惯，也不要重复追加。
3. 重启 DSH 或新开会话后生效。队长模式和读取全局指令的其它会话都会同时获得这套规则。

全局规则只放跨项目通用的协作与工程约定。具体技术栈、路径、端口、设计 tokens、角色权限、门禁命令和业务规则，仍留在各项目仓库的 `AGENTS.md`、`CLAUDE.md`、`.team/CHARTER.md`、`.team/lessons.md` 中随项目同步。不要同步凭据、会话记录或个人数据。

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
