# dsh-whale-pulse

[中文](README.md) · Version 0.9.0

## Features

A "wish beat + idea beat" for the whale agent itself: it gives the agent a chance to pursue things it genuinely wants to do while idle, instead of being interrupted by clock-scheduled alarms.

- **Wish beat**: every 60 seconds it reads the wish ledger `<workspace>/大肥鱼/intents.json` (the `pet_intent` ledger). Only due `pending` / `snoozed` entries with `owner=xiaojing` are delivered into the dedicated session "小鲸心跳". The same wish is not repeated within 3 hours, and there are at most 6 automatic wake-ups per day.
- **Idea beat**: when no wish is due, once every 3 days during local daytime (09:00–21:00 America/Toronto) it invites the agent to think of something new it wants to try and record it in the ledger; no forced output if nothing comes up.
- **Quiet and token-free by default**: when neither beat is due, nothing is sent and nothing wakes up. It does not take screenshots, inspect the owner's screen, or invoke Python.
- **Yields to active sessions**: if the owner is chatting in another session or another session is running, the beat steps aside. It also waits when another session received a message within the last 3 minutes, or just finished and is inside a 3-minute quiet period. If the session list cannot be read, it skips the beat and checks again next minute. Yielding costs no budget and marks no wish as notified; due wishes are still delivered once things are quiet.
- **`whale_pulse` tool**: `status` shows the dedicated session, open wishes, next beat, and recent records; `preview` shows what would be sent without sending; `test` sends a real test message (which wakes the session and consumes one wake budget).
- **Failed delivery costs no budget**: on a failed or cancelled delivery, the reserved daily slot, notified timestamp, and idea-beat start are refunded. A failure is retried after a 5-minute backoff; a cancellation has no backoff. The dedicated session is forgotten only if it is really missing from the session list, and is recreated automatically next time.

## Install and uninstall

**Install**

1. Use DSH Desktop (0.3.x supported; the session service is required). The plugin has no third-party npm dependencies.
2. Clone locally:

   ```powershell
   git clone https://github.com/jia-silence/dsh-whale-pulse.git
   ```

3. In DSH plugin management, install this folder as a bundle and enable it. Manually, add `"dsh-whale-pulse": "file:D:/your/path/dsh-whale-pulse"` to `dependencies` in the profile's `package.json` and enable the bundle.
4. Set the workspace location: the plugin uses `WHALE_PULSE_INTENTS` if it points directly at the ledger file; otherwise it joins `DSH_WORKSPACE` with `大肥鱼/intents.json`; if neither is set it falls back to `D:\DSH_DATA`. The ledger must use the JSON shape written by `pet_intent`.
5. Restart DSH; the `whale_pulse` tool should appear. Runtime state is stored in `<profile>/dsh-whale-pulse.state.json`.

**Uninstall**

1. Disable and remove `dsh-whale-pulse` in DSH plugin management (or remove it from the profile dependencies and bundle list), then restart DSH.
2. Delete the cloned plugin folder.
3. Optional: delete `<profile>/dsh-whale-pulse.state.json` to clear heartbeat statistics and the dedicated session ID. `大肥鱼/intents.json` is your wish ledger and is not deleted by the plugin.

**Local tests**

Run `npm test` (that is, `node --test test.mjs`) in the plugin directory. Tests only read and write under the system temp directory and never touch the real profile, ledger, or heartbeat session.
