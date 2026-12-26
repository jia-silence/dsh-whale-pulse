# dsh-whale-pulse

[English](README.en.md) · 当前版本 0.9.0

## 功能简介

给小鲸自己的「心愿拍 + 想法拍」：让 agent 在空闲时有机会去做自己真正想做的事，而不是被闹钟按点吵醒。

- **心愿拍**：每 60 秒读一次心愿账本 `<workspace>/大肥鱼/intents.json`（`pet_intent` 的账本）。只有 `owner=xiaojing` 且到期的 `pending` / `snoozed` 条目才会被投进专用会话「小鲸心跳」；同一心愿 3 小时内不重复叫，一天最多自动叫醒 6 次。
- **想法拍**：账本里没有到期心愿时，每 3 天给自己留一拍（只在白天 09:00–21:00，America/Toronto），想想有没有新想做的事，有就记进账本；没感觉不硬凑。
- **安静不烧 token**：两者都没到点时不发消息、不唤醒；不截屏、不读取主人屏幕，也不调用 Python。
- **不抢麦**：主人正在别的会话里聊、或别的会话正在跑时，这一拍让路；其他会话 3 分钟内刚发过消息，或刚结束还在 3 分钟安静期，也先不叫。会话列表暂时读不到时宁可这一拍不叫，下分钟再看。让路不扣预算、不记已通知，安静下来后到期的仍会叫。
- **自检工具 `whale_pulse`**：`status` 看专用会话、未结心愿、下一拍和最近记录；`preview` 只预览会发什么；`test` 手动投一条测试消息验证链路（会真实唤醒并占一次预算）。
- **投递失败不扣预算**：投递失败或被取消时，退回这次占用的当日次数、已通知时间和想法拍起点；失败的那次 5 分钟后再试，取消不设退避。只有专用会话真的不在列表里才清掉它，下次自动重建。

## 如何安装和卸载

**安装**

1. 准备 DSH 桌面端（支持 0.3.x，需有 session 服务）。本插件没有第三方 npm 依赖。
2. 克隆到本地：

   ```powershell
   git clone https://github.com/jia-silence/dsh-whale-pulse.git
   ```

3. 在 DSH 插件管理里把这个本地目录作为 bundle 安装并启用；手工方式是在 profile 的 `package.json` 的 `dependencies` 里加入 `"dsh-whale-pulse": "file:D:/你的路径/dsh-whale-pulse"` 并启用该 bundle。
4. 确认工作区路径：插件优先用环境变量 `WHALE_PULSE_INTENTS` 指向账本文件，否则用 `DSH_WORKSPACE` 拼接 `大肥鱼/intents.json`，两者都没有时退回 `D:\DSH_DATA`。账本需要是 `pet_intent` 使用的 JSON 结构。
5. 重启 DSH，工具列表里应出现 `whale_pulse`。运行状态保存在 `<profile>/dsh-whale-pulse.state.json`。

**卸载**

1. 在 DSH 插件管理里停用并移除 `dsh-whale-pulse`（手工安装则从 profile 的依赖与 bundle 列表里去掉），重启 DSH。
2. 删除克隆下来的插件目录。
3. 可选：删除 `<profile>/dsh-whale-pulse.state.json` 清掉心跳统计与专用会话 ID；`大肥鱼/intents.json` 是你的心愿账本，插件不会删除它。

**本地测试**

在插件目录运行 `npm test`（即 `node --test test.mjs`）。测试只读写系统临时目录，不会碰真实 profile、账本或心跳会话。
