# dsh-whale-pulse

[中文](README.md) · Version 0.9.1 · [Changelog](CHANGELOG.md)

## 1. Plugin features

`dsh-whale-pulse` gives an agent inside DSH a "wish beat + idea beat": instead of waking the agent on a fixed clock schedule, it lets the agent spend idle moments pursuing wishes it wrote down, or occasionally think of something new it wants to try. In this README, `（xxxx）` stands for a value you must replace with your own path, timezone, or identifier.

- **Wish beat**: every 60 seconds the plugin reads the wish ledger (the JSON shape written by the `pet_intent` tool/plugin). Only due `pending` / `snoozed` entries with `owner=xiaojing` are delivered into the dedicated session (default title "小鲸心跳"); the same wish is not repeated within 3 hours, and there are at most 6 automatic wake-ups per day.
- **Idea beat**: when no wish is due, once every 3 days during daytime 09:00–21:00 in the timezone from the `DEFAULT_TZ` constant in the source (the author's location is replaced with `（xxxx）`), it invites the agent to think of something new and record it in the ledger; nothing is forced. **The default timezone is the author's; if you are in another timezone the idea window still follows it — change `DEFAULT_TZ` in the source (`（xxxx）`) if you need local daytime.**
- **Quiet and token-free by default**: when neither beat is due, nothing is sent, nothing wakes up, and no session is created. It does not take screenshots, inspect the screen, or invoke Python.
- **Yields to active sessions**: if the owner is chatting in another session or another session is running, this beat steps aside. It also waits when another session got a message within the last 3 minutes, or just finished and is inside a 3-minute quiet period. If the session list cannot be read, it skips this beat and checks again next minute. Yielding costs no budget and marks no wish as notified; due wishes are still delivered once things are quiet.
- **`whale_pulse` tool**: `status` shows the dedicated session, open wishes, next beat, and recent records; `preview` shows what would be sent right now without sending (no wake-up, no quota); `test` sends a real test message to verify the path (it wakes the session and consumes one daily budget slot).
- **Failed delivery costs no budget**: on a failed or cancelled delivery, the reserved daily slot, notified timestamp, and idea-beat start are refunded. A failed attempt retries after a 5-minute backoff; cancellation has no backoff. The dedicated session is forgotten only when it is really missing from the session list and is recreated automatically next time.
- **Dedicated session**: uses DSH's `sessionController` service to list/create/rename/prompt. On first use it creates a session titled "小鲸心跳" and stores its id in state for reuse.
- **State file**: `<profile>/dsh-whale-pulse.state.json` stores heartbeat counters, budget, notified wishes, idea-beat start, and the dedicated session id.

## 2. How to install

### Prerequisites

1. DSH Desktop supporting `dsh` engine `>= 0.2.2-rc.1` (verified on 0.3.x and later) with the `sessionController` service available (`list` / `create` / `prompt`, optional `rename`). Node.js `>= 20.18` (no third-party npm dependencies).
2. A wish ledger file (a JSON array shaped for `pet_intent`). The current default is `<DSH_WORKSPACE>/大肥鱼/intents.json`; **other users must point the plugin at their own ledger explicitly and must not rely on the built-in default**:
   - `WHALE_PULSE_INTENTS`: path directly to the ledger file, for example `D:/（xxxx）/intents.json` (highest priority);
   - if unset, `DSH_WORKSPACE` is joined with `大肥鱼/intents.json`;
   - if neither is set, the built-in fallback only fits the original author's workspace.
3. An entry can be delivered only when: `owner` is `xiaojing` (fixed in the current source), `status` is `pending` or `snoozed`, `dueAt` is a valid past-or-now timestamp, and the record exists. Whoever writes the ledger (`wish_ledger` / `pet_intent`) is responsible for this shape.
4. Know your DSH profile directory (on Windows usually `%USERPROFILE%\.dsh\profiles\desktop`, your `（xxxx）`). If DSH does not pass the profile directory, the plugin tries to infer it from its install location; setting `DSH_PROFILE_DIR` in the launch environment is recommended.

### Download and install

1. Download the current source archive from [GitHub Releases](https://github.com/jia-silence/dsh-whale-pulse/releases) and extract it, for example to `D:/（xxxx）/dsh-whale-pulse`; or run:
   ```powershell
   git clone https://github.com/jia-silence/dsh-whale-pulse.git
   ```
   No third-party npm dependencies are needed; `npm install` is not required.
2. Install this local folder as a bundle in DSH plugin management and enable it. Manual setup: add `"dsh-whale-pulse": "file:D:/（xxxx）/dsh-whale-pulse"` to `dependencies` in the profile `package.json`, make sure the bundle is enabled, and resolve dependencies again.
3. Before starting DSH, set the ledger path and optional variables (environment variables must be visible to the process that launches DSH):
   ```powershell
   $env:WHALE_PULSE_INTENTS = "D:/（xxxx）/intents.json"
   $env:DSH_WORKSPACE = "D:/（xxxx）"          # optional: cwd for a newly created heartbeat session
   $env:DSH_PROFILE_DIR = "$env:USERPROFILE\.dsh\profiles\desktop"   # optional but recommended
   ```
4. Fully quit and reopen DSH Desktop (do not only refresh or toggle the plugin). The first check runs about 3 seconds after startup and then every 60 seconds; the tool `whale_pulse` should appear.
5. Verify:
   - `whale_pulse {action:"status"}`: dedicated session, open wishes, next beat, recent records;
   - `whale_pulse {action:"preview"}`: preview only, no delivery, no budget spent;
   - `whale_pulse {action:"test"}`: manually deliver a test message (it really wakes the session and consumes one daily budget slot).
6. **About fixed identifiers**: the current version fixes the agent owner key to `xiaojing`, the default dedicated session title to "小鲸心跳", and takes the default timezone from the source constant `DEFAULT_TZ` (the author's location is replaced with `（xxxx）`). Other users can work directly by setting `owner: "xiaojing"` on their own entries (or changing the `owner !== 'xiaojing'` check in the source); to change the default title/timezone/directory, edit the constants near the top of `index.js` (`DEFAULT_TZ`, `HEARTBEAT_SESSION_TITLE`, and the path constants, `（xxxx）`) and reinstall/restart.

### Let another AI install and uninstall it for you

Send this prompt to the other user's AI assistant (it needs local file/terminal access and this README):

```text
Please install dsh-whale-pulse (https://github.com/jia-silence/dsh-whale-pulse) into my DeepSeek Harness. Start read-only and list any missing prerequisites before changing files; ask me about paths you cannot determine instead of guessing.

My environment:
- DSH profile directory: %USERPROFILE%\.dsh\profiles\desktop (or （xxxx）)
- Install directory: D:/（xxxx）/dsh-whale-pulse
- Wish ledger file: D:/（xxxx）/intents.json (WHALE_PULSE_INTENTS)
- Heartbeat session workspace: D:/（xxxx） (DSH_WORKSPACE, optional)
- Keep the default owner=xiaojing and default session title? yes / no (if no, source constants must change; ask me for the new values first)

Prerequisites:
1. DSH Desktop with dsh engine >= 0.2.2-rc.1, Node.js >= 20.18; no third-party npm dependencies.
2. DSH session service sessionController available (list/create/prompt, optional rename).
3. A JSON ledger in pet_intent shape; you must set WHALE_PULSE_INTENTS to it. Entry fields: owner (the current source recognizes xiaojing), status (pending/snoozed), dueAt (valid due time), title/why, and so on.
4. Back up files before changing them, do not overwrite other plugin settings, and never delete my wish ledger.

Install steps:
- Download the source archive from GitHub Releases or git clone into the install directory (no npm install needed).
- Install that folder as a bundle in DSH plugin management and enable it; for manual setup add dsh-whale-pulse to the profile dependencies (file: path) and bundle list, then resolve dependencies again.
- Configure WHALE_PULSE_INTENTS (required), DSH_WORKSPACE (optional), and DSH_PROFILE_DIR (recommended) in the launch environment and confirm they are visible to the DSH process.
- Fully quit and reopen DSH; confirm the whale_pulse tool appears and run whale_pulse {action:"status"} and {action:"preview"} to verify. Run {action:"test"} only if I explicitly agree (it wakes the session and consumes one budget slot).
- If plugin management reports package-moved/restart-required, fully restart DSH. If the dedicated session uses a fixed default title/owner that I cannot find in settings, tell me.

Uninstall steps:
- Disable and remove dsh-whale-pulse in DSH plugin management (or remove dependencies, bundle list, and config for manual installs), fully restart DSH, and confirm the whale_pulse tool is gone.
- Ask me before deleting the cloned directory.
- Ask me whether to delete dsh-whale-pulse.state.json under the profile (heartbeat stats and dedicated session id); never delete my intents.json ledger.
```

### Complete uninstall

1. Disable and remove `dsh-whale-pulse` in DSH plugin management (or remove it from the profile `dependencies`, bundle list, and related config), then resolve dependencies again.
2. Fully quit and reopen DSH; confirm the `whale_pulse` tool is gone.
3. Delete the cloned or extracted plugin folder (for example `D:/（xxxx）/dsh-whale-pulse`).
4. Optional state cleanup: delete `<profile>/dsh-whale-pulse.state.json` to clear heartbeat stats, budget, and session id. **The wish ledger `intents.json` is your data and is never deleted by the plugin; decide yourself whether to keep it.**
5. Remove any environment variables you added for it (`WHALE_PULSE_INTENTS`, etc.) if no longer used.

### Local tests

Run `npm test` (that is, `node --test test.mjs`) in the plugin directory. Tests only read and write under the system temp directory and never touch the real profile, ledger, or heartbeat session.

## 3. Troubleshooting guide

### 1. Installed, but `whale_pulse` is missing or updates/enabling seem to have no effect

- **Cause**: package not installed/enabled, profile dependencies unresolved, DSH not fully restarted, or plugin management reports `package-moved` / restart required.
- **Fix**: check `dependencies` (`file:` path correct) and the bundle list in the profile `package.json`; resolve dependencies again; **fully quit and reopen DSH Desktop** (page refresh or toggle is not enough). On Windows inspect `%APPDATA%\@deepseek-ai\dsh-desktop\plugin-operations\operations.jsonl`; if it shows `restart-required` / `package-moved`, a full restart is mandatory. If it is still missing, check the plugin's error in DSH plugin management — a common cause is a DSH version without the `sessionController` service.

### 2. Tool exists but the agent is never woken

Check in order:

1. **Ledger path**: `whale_pulse {action:"status"}` or `preview` reports open wishes and ledger read status. Confirm `WHALE_PULSE_INTENTS` points at a real file (Windows absolute paths with forward or back slashes both work, but the variable must be visible to the DSH process). If unset, it falls back to the original author's path and other users read an empty/missing ledger.
2. **Entry eligibility**: `owner` must be `xiaojing` as fixed in the current source (not your display name); `status` must be `pending` or `snoozed` (`done` / `abandoned` are never called); `dueAt` must be parseable and not in the future.
3. **Yielding to other sessions**: if the owner or another session is running, or another session got a message or just finished within 3 minutes, the beat skips; recent records in `status` show why. Due wishes are still delivered once it is quiet.
4. **Budget**: automatic wake-ups are capped at 6 per day; the same wish is not repeated within 3 hours unless the wish was updated. `status` shows today's usage.
5. **Idea beat**: fires only during 09:00–21:00 in the timezone from `DEFAULT_TZ` in the source; users elsewhere who want local daytime should change `DEFAULT_TZ` in the source (for example to `Asia/Shanghai`) and reinstall/restart. If the idea beat has not started yet (fresh install), its start is set when the first delivery/state advance happens; see `status` for the next beat.

### 3. Delivery fails, budget seems consumed, or wake-ups repeat

- On a failed or cancelled delivery, the reserved budget, notified timestamp, and idea-beat start are refunded automatically; a failure retries after 5 minutes, cancellation has no backoff. If `lastFailureAt` persists, check that DSH's session service works (`sessionController` `list/create/prompt`) and whether the dedicated session was deleted manually (it is recreated once the plugin sees it missing from the list). Inspect recent records and errors in `status`.
- If the saved session id points to a deleted session, the plugin only clears it after confirming it is missing, then recreates it automatically; no need to hand-edit the state file.
- If the state file is corrupted: back up `<profile>/dsh-whale-pulse.state.json`, delete it (budget and notified records reset, the wish ledger is untouched), and restart DSH to rebuild it.

### 4. Dedicated session name/owner does not match your environment (most common for other users)

- The current version fixes `owner` to `xiaojing`, the dedicated session title to "小鲸心跳", takes the default timezone from the source constant `DEFAULT_TZ` (the author's location is replaced with `（xxxx）`), and the default ledger directory includes the original author's workspace name. **Other users using it unchanged will see "no entries for me" or an unexpected session name.**
- Minimal fix: set `owner` to `xiaojing` on your own ledger entries and set `WHALE_PULSE_INTENTS` to your ledger. Fully generic fix: change `DEFAULT_TZ`, `HEARTBEAT_SESSION_TITLE`, the `owner !== 'xiaojing'` check, and the default path constants in `index.js` (`（xxxx）`), then fully restart DSH. Back up the source before editing.

### 5. Prompt/path leaks or accidental changes after handing off to another AI

- The tool description and prompts contain default dedicated session names and the author's wording; remove personal paths and identifiers (replace with `（xxxx）`) before sharing logs, screenshots, or state files. The state file has no account secrets, but contains session/wish IDs and counters — treat it as personal data and never commit it to Git.
- During uninstall or troubleshooting, tell the AI not to delete `intents.json`; back up the state file before cleanup.

## License

MIT License.
