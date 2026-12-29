# dsh-whale-pulse

[English](README.en.md) · 当前版本 0.9.1 · [更新记录](CHANGELOG.md)

## 一、插件功能

`dsh-whale-pulse` 给 DSH 里的 agent 一个「心愿拍 + 想法拍」：不是按固定钟点叫醒 agent，而是让它在空闲时去做自己记下的心愿、或偶尔想想有没有新想做的事。本文中 `（xxxx）` 表示需要替换成你自己的路径、时区或标识。

- **心愿拍**：插件每 60 秒读一次心愿账本（默认 `pet_intent` 写入的 JSON 账本结构）。只有 `owner=xiaojing` 且到期的 `pending` / `snoozed` 条目会被投递进专用会话（默认标题「小鲸心跳」）；同一条心愿 3 小时内不重复叫，一天最多自动叫醒 6 次。
- **想法拍**：账本里没有到期心愿时，每 3 天给自己留一拍（只在白天 09:00–21:00，按源码里的 `DEFAULT_TZ` 常量计算，作者所在地已用 `（xxxx）` 代替），唤 agent 想想有没有新想做的事并记进账本；没有感觉不硬凑。**默认时区是作者所在地；其他用户在别的时区使用时，想法拍窗口仍按默认时区计算，必要时修改源码里的 `DEFAULT_TZ`（xxxx）或保持默认。**
- **安静不烧 token**：两者都没到点时不发消息、不唤醒、不新建会话；不截屏、不读取屏幕、不调用 Python。
- **不抢麦**：主人正在别的会话里聊、或别的会话正在跑时，这一拍让路；其他会话 3 分钟内刚发过消息，或刚结束还在 3 分钟安静期，也先不叫。会话列表暂时读不到时宁可这一拍不叫，下分钟再看。让路不扣预算、不记已通知，安静下来后到期的仍会叫。
- **自检工具 `whale_pulse`**：`status` 查看专用会话、未结心愿、下一拍和最近记录；`preview` 只预览此刻会发什么（不投递、不唤醒、不花额度）；`test` 手动投一条测试消息验证链路（会真实唤醒并消耗一次当日预算）。
- **投递失败不扣预算**：投递失败或被取消时，退回这次占用的当日次数、已通知时间和想法拍起点；失败的那次 5 分钟后再重试，取消不设退避。只有专用会话真的不在会话列表里才清掉它，下次自动重建。
- **专用会话**：通过 DSH 的 `sessionController` 服务列出/创建/改名/投递；首次自动新建标题为「小鲸心跳」的会话并记在状态里，后续复用。
- **状态文件**：`<profile>/dsh-whale-pulse.state.json`，保存心跳统计、预算、已通知心愿、想法拍起点和专用会话 ID。

## 二、如何安装

### 前置条件

1. DSH 桌面端，支持 `dsh` 引擎 `>= 0.2.2-rc.1`（已在 0.3.x 及以上验证），且运行环境提供 `sessionController` 服务（`list` / `create` / `prompt`，可选 `rename`）。Node.js `>= 20.18`（本插件没有第三方 npm 依赖）。
2. 一个心愿账本文件（`pet_intent` 兼容的 JSON 数组结构）。当前版本默认读取 `<DSH_WORKSPACE>/大肥鱼/intents.json`，**其他用户必须用环境变量显式指定自己的账本**，不要依赖内置默认值：
   - `WHALE_PULSE_INTENTS`：直接指向账本文件，例如 `D:/（xxxx）/intents.json`（优先级最高）；
   - 未设置时用 `DSH_WORKSPACE` 拼接 `大肥鱼/intents.json`；
   - 两者都未设置时源码内置默认值只适用于原作者工作区。
3. 账本里要被唤醒的条目必须满足：`owner` 为当前代码固定的 `xiaojing`、`status` 为 `pending` 或 `snoozed`、`dueAt` 是有效时间且已到期。写入方（如 `wish_ledger` / `pet_intent` 工具）负责按这个格式记账。
4. 确认你的 DSH profile 目录（Windows 通常 `%USERPROFILE%\.dsh\profiles\desktop`，即你的 `（xxxx）`）。若 DSH 没有把 profile 目录传给插件，插件会尝试从自身安装位置推断；最好在启动环境里设置 `DSH_PROFILE_DIR`。

### 下载与安装

1. 从 [GitHub Releases](https://github.com/jia-silence/dsh-whale-pulse/releases) 下载当前版本源码压缩包并解压，例如到 `D:/（xxxx）/dsh-whale-pulse`；或执行：
   ```powershell
   git clone https://github.com/jia-silence/dsh-whale-pulse.git
   ```
   本插件无第三方 npm 依赖，不需要 `npm install`。
2. 在 DSH 插件管理里把这个本地目录作为 bundle 安装并启用；手工方式：在 profile 的 `package.json` 的 `dependencies` 加入 `"dsh-whale-pulse": "file:D:/（xxxx）/dsh-whale-pulse"` 并确保 bundle 启用，再重新解析依赖。
3. 在启动 DSH 前设置账本路径和可选配置（环境变量必须在启动 DSH 的进程里可见）：
   ```powershell
   $env:WHALE_PULSE_INTENTS = "D:/（xxxx）/intents.json"
   $env:DSH_WORKSPACE = "D:/（xxxx）"          # 可选：新建心跳专用会话时的工作区目录
   $env:DSH_PROFILE_DIR = "$env:USERPROFILE\.dsh\profiles\desktop"   # 可选但推荐
   ```
4. 完全退出并重新打开 DSH 桌面端（不要只刷新或停用再启用插件）。启动约 3 秒后开始第一次检查，之后每 60 秒检查一次；工具列表应出现 `whale_pulse`。
5. 验证：
   - `whale_pulse {action:"status"}`：看专用会话、未结心愿、下一拍和最近记录；
   - `whale_pulse {action:"preview"}`：只预览，不投递、不花预算；
   - `whale_pulse {action:"test"}`：手动投一条测试消息到专用会话（会真实唤醒并占一次当日预算）。
6. **关于固定标识**：当前版本把 agent 的 owner 标识固定为 `xiaojing`，把专用会话默认标题固定为「小鲸心跳」，默认时区由源码常量 `DEFAULT_TZ` 决定（作者所在地已用 `（xxxx）` 代替）。其他用户想直接用，就让账本里属于自己的条目写成 `owner: "xiaojing"`（或按源码里 `owner !== 'xiaojing'` 的位置改成自己的标识）；想改默认标题/时区/目录，请修改 `index.js` 顶部对应常量（`DEFAULT_TZ`、`HEARTBEAT_SESSION_TITLE` 等，`（xxxx）`）后重新安装/重启。

### 让其他 AI 帮你安装和卸载

把下面这段发给别人的 AI 助手（需要本地文件和终端权限，并让它先读本 README）：

```text
请帮我安装 dsh-whale-pulse（https://github.com/jia-silence/dsh-whale-pulse）到本机的 DeepSeek Harness。先只读检查并列出缺的前置条件，再动手；不确定的路径问我，不要猜。

我的环境信息：
- DSH profile 目录：%USERPROFILE%\.dsh\profiles\desktop（或（xxxx））
- 安装目录：D:/（xxxx）/dsh-whale-pulse
- 心愿账本文件：D:/（xxxx）/intents.json（WHALE_PULSE_INTENTS）
- 心跳专用会话工作区：D:/（xxxx）（DSH_WORKSPACE，可选）
- 我是否要沿用默认 owner=xiaojing 和默认会话标题：是 / 否（否的话需要改源码常量，请先问我新值）

前置条件：
1. DSH 桌面端，dsh 引擎 >= 0.2.2-rc.1，Node.js >= 20.18；插件无第三方 npm 依赖。
2. DSH 会话服务 sessionController 可用（提供 list/create/prompt，可选 rename）。
3. 一个 pet_intent 结构的 JSON 账本文件；必须设置 WHALE_PULSE_INTENTS 指向它。账本条目字段：owner（当前源码固定识别 xiaojing）、status（pending/snoozed）、dueAt（有效到期时间）、title/why 等。
4. 修改前备份将要改的文件，不要覆盖其他插件配置，不要删除我的心愿账本。

安装步骤：
- 从 GitHub Releases 下载源码包或 git clone 到安装目录（无需 npm install）。
- 在 DSH 插件管理里把该目录作为 bundle 安装并启用；手工方式把 dsh-whale-pulse 加入 profile 的 dependencies（file: 路径）和 bundle 列表并重新解析依赖。
- 在启动环境里配置 WHALE_PULSE_INTENTS（必填）、DSH_WORKSPACE（可选）和 DSH_PROFILE_DIR（推荐），并确认这些变量对 DSH 进程可见。
- 完全退出并重新打开 DSH；确认 whale_pulse 工具出现，运行 whale_pulse {action:"status"} 和 {action:"preview"} 验证。只有我明确同意时才运行 {action:"test"}（会真实唤醒并消耗一次预算）。
- 如果插件管理提示 package-moved/restart-required，请完全重启 DSH；若专用会话名为默认值而在设置里找不到，告诉我固定标题/owner 约定。

卸载步骤：
- 在 DSH 插件管理停用并移除 dsh-whale-pulse（手工安装则去掉 dependencies、bundle 列表和配置），完全重启 DSH，确认 whale_pulse 工具不再出现。
- 删除克隆目录前先问我。
- 询问我是否删除 profile 下的 dsh-whale-pulse.state.json（心跳统计与专用会话 ID）；不要删除我的心愿账本 intents.json。
```

### 完全卸载

1. 在 DSH 插件管理停用并移除 `dsh-whale-pulse`（手工安装则从 profile 的 `dependencies`、bundle 列表及相关配置中移除），重新解析依赖。
2. 完全退出并重新打开 DSH，确认 `whale_pulse` 工具不再出现。
3. 删除克隆或解压的插件目录（例如 `D:/（xxxx）/dsh-whale-pulse`）。
4. 可选清理运行状态：删除 `<profile>/dsh-whale-pulse.state.json`，清掉心跳统计、预算与专用会话 ID。**心愿账本 `intents.json` 属于你的数据，插件不会删除它；请自行决定是否保留。**
5. 清理你为它设置的环境变量（`WHALE_PULSE_INTENTS` 等）如不再使用。

### 本地测试

在插件目录运行 `npm test`（即 `node --test test.mjs`）。测试只读写系统临时目录，不会碰真实 profile、账本或心跳会话。

## 三、问题修复指南

### 1. 装了但工具列表没有 `whale_pulse`，或更新/启用后没变化

- **原因**：包未安装/启用、profile 依赖未解析、DSH 未完整重启，或插件管理器提示 `package-moved` 需要重启。
- **修复**：检查 profile `package.json` 的 `dependencies`（`file:` 路径是否正确）与 bundle 列表；重新解析依赖；**完全退出并重新打开 DSH 桌面端**（刷新页面或停用再启用不够）。Windows 可查看 `%APPDATA%\@deepseek-ai\dsh-desktop\plugin-operations\operations.jsonl`，如显示 `restart-required` / `package-moved` 必须完整重启。若仍缺失，查看 DSH 插件管理里该插件的报错，常见原因是当前 DSH 版本没有 `sessionController` 服务。

### 2. 工具在了但从来不叫醒 agent

按顺序检查：

1. **账本路径对不对**：`whale_pulse {action:"status"}` 或 `preview` 会报告未结心愿数和账本读取情况。确认 `WHALE_PULSE_INTENTS` 指向真实文件（注意 Windows 路径和反斜杠/正斜杠均可，但环境变量必须在启动 DSH 的进程里设置）；没设置时会落到原作者默认路径，其他用户会读到空/不存在的账本。
2. **条目是否满足唤醒条件**：`owner` 必须是当前源码固定的 `xiaojing`（不是你的显示名）；`status` 必须是 `pending` 或 `snoozed`（`done` / `abandoned` 不会叫）；`dueAt` 必须是可解析时间且不晚于现在。
3. **是不是在让路**：主人或别的会话正在跑、或 3 分钟内刚有消息/刚结束，这一拍会跳过；`status` 的最近记录会显示让路原因，安静下来后到期的仍会叫。
4. **预算是否用完**：每小时/每分钟检查不受影响，但一天最多自动叫醒 6 次；同一心愿 3 小时内不重复叫（除非心愿被更新）。`status` 可看当日预算。
5. **想法拍时间**：只在源码 `DEFAULT_TZ` 默认时区的 09:00–21:00 触发；其他时区的用户如果希望本地白天触发，需把源码 `DEFAULT_TZ` 改为自己的 IANA 时区（如 `Asia/Shanghai`）后重装/重启。若想法拍还没起算（新安装），第一次想法拍起点在首次投递/状态推进后计算，具体看 `status` 的下一拍。

### 3. 投递失败、预算被扣或重复叫醒

- 投递失败或被取消会自动退回这次预算、已通知时间和想法拍起点；失败后 5 分钟退避再试，取消不设退避。若你看到 `lastFailureAt` 且没有恢复，先看 DSH 会话服务是否正常（`sessionController` 的 `list/create/prompt`）、专用会话是否被手动删除（插件会在下次发现不在列表时重建）。检查 `status` 的最近记录与错误。
- 若专用会话 ID 还指向一个已删除会话：`status` 报告后插件仅在确认会话不存在时清掉 ID 并自动重建，不需要手工改状态文件。
- 若状态文件损坏：先备份 `<profile>/dsh-whale-pulse.state.json` 再删除（预算与已通知记录会重置，但不会删心愿账本），重启 DSH 后会重建。

### 4. 专用会话名/owner 与你的环境不匹配（其他用户最常见）

- 当前版本把 `owner` 固定为 `xiaojing`、专用会话标题固定为「小鲸心跳」、默认时区取自源码常量 `DEFAULT_TZ`（作者所在地为 `（xxxx）`）、默认账本目录含有原作者的工作区名。**其他用户直接照搬会出现“账本里没有我的条目”或“会话名字不对”**。
- 最小修复：在账本里把属于你的条目 `owner` 写成 `xiaojing`，并设置 `WHALE_PULSE_INTENTS` 指向你的账本。彻底通用：改 `index.js` 中 `DEFAULT_TZ`、`HEARTBEAT_SESSION_TITLE`、`owner !== 'xiaojing'` 和 `WHALE_PULSE_INTENTS` 默认路径相关常量（`（xxxx）`），然后完全重启 DSH。修改源码前先备份原文件。

### 5. 交接给其他 AI 后出现提示词/路径泄露或误操作

- 本插件的工具描述与提示词里含有默认的专用会话名和原作者习惯用语；分享日志、截图或状态文件前先删掉个人路径与标识（统一替换成 `（xxxx）`）。状态文件不包含账号密钥，但包含钉住/会话 ID、心愿 ID、统计信息，属于个人数据，不要提交到 Git。
- 卸载或排障时不要让 AI 删除 `intents.json` 账本；先备份状态文件再做清理。

## 许可证

MIT License。
