# dsh-whale-pulse

[English](README.en.md) · 当前版本 0.8.0

## 功能简介

给小鲸自己的「心愿拍 + 想法拍」：让 agent 在空闲时有机会去做自己真正想做的事，而不是被闹钟按点吵醒。

- **心愿拍**：每 60 秒读一次心愿账本 `<workspace>/大肥鱼/intents.json`（`pet_intent` 的账本）。只有 `owner=xiaojing` 且到期的 `pending` / `snoozed` 条目才会被投进专用会话「小鲸心跳」；同一心愿 3 小时内不重复叫，一天最多自动叫醒 6 次。
- **想法拍**：账本里没有到期心愿时，每 3 天给自己留一拍（只在白天 09:00–21:00，America/Toronto），想想有没有新想做的事，有就记进账本；没感觉不硬凑。
- **安静不烧 token**：两者都没到点时不发消息、不唤醒；不截屏、不读取主人屏幕，也不调用 Python。
- **自检工具 `whale_pulse`**：`status` 看专用会话、未结心愿、下一拍和最近记录；`preview` 只预览会发什么；`test` 手动投一条测试消息验证链路（会真实唤醒并占一次预算）。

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
