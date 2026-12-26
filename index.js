/**
 * dsh-whale-pulse — 小鲸的心愿拍。
 *
 * 不再按钟点叫醒，也不再看主人的屏幕。每 60 秒翻一次小鲸自己的心愿账本
 * （<workspace>/大肥鱼/intents.json，即 pet_intent 的账本）：
 *   - 账本里没有「owner=xiaojing 且已到期」的 pending/snoozed 条目 → 什么都不做：
 *     不建会话、不投消息、不唤醒、不花 token。
 *   - 有到期的心愿 → 把它投进专用会话「小鲸心跳」，叫醒小鲸去做自己想做的事。
 * 同一条心愿叫过一次后 3 小时内不重复叫；一天最多叫醒 6 次（state.pwDays 硬上限）。
 * 另有 whale_pulse 自检工具（status 看状态 / preview 预览此刻会不会叫、会发什么 / test 手动测通路）。
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'whale-pulse';
export const inject = ['tools'];

const PLUGIN_TAG = 'whale-pulse';
const DEFAULT_TZ = 'America/Toronto';

// ── 小工具 ──────────────────────────────────────────────────────────────────

function zonedParts(now, tz = DEFAULT_TZ) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const parts = {};
  for (const p of fmt.formatToParts(new Date(now))) if (p.type !== 'literal') parts[p.type] = p.value;
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second };
}

function slotKeyOf(now, tz = DEFAULT_TZ) {
  const p = zonedParts(now, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}`;
}

function dayKeyOf(now, tz = DEFAULT_TZ) {
  const p = zonedParts(now, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

const textRenderer = (format) => (_args, value) => [{ type: 'text', text: format(value) }];

function combineSignals(timeoutMs, extra) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!extra) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([timeout, extra]) : timeout;
}

// ── 持久状态（profile 目录，和插件本体同一层） ──────────────────────────────

function profileDir() {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidate = path.resolve(here, '..', '..');
    if (fs.existsSync(candidate) && path.basename(here).startsWith('dsh-whale-pulse')) return candidate;
  } catch {
    /* 推不出来就退到临时目录 */
  }
  return path.join(os.tmpdir(), 'dsh-whale-pulse');
}

function statePath() {
  return path.join(profileDir(), 'dsh-whale-pulse.state.json');
}

let stateError = '';
let stateCache = null;
let stateCacheMtime = 0;
let stateCacheAt = 0;
const STATE_CACHE_TTL_MS = 500;

function loadState() {
  const target = statePath();
  try {
    const st = fs.statSync(target);
    if (stateCache && st.mtimeMs === stateCacheMtime && Date.now() - stateCacheAt < STATE_CACHE_TTL_MS) {
      return stateCache;
    }
  } catch {
    /* 继续走读盘 */
  }
  let raw;
  try {
    raw = fs.readFileSync(target, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      stateError = '';
      return {};
    }
    stateError = `read:${err?.code ?? 'error'}`;
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    stateError = '';
    const next = parsed && typeof parsed === 'object' ? parsed : {};
    stateCache = next;
    stateCacheAt = Date.now();
    try {
      stateCacheMtime = fs.statSync(target).mtimeMs;
    } catch {
      stateCacheMtime = 0;
    }
    return next;
  } catch {
    stateError = 'parse';
    stateCache = null;
    try {
      fs.copyFileSync(statePath(), `${statePath()}.corrupt-${Date.now()}`);
    } catch {
      /* ignore */
    }
    return {};
  }
}

function loadStateChecked() {
  const state = loadState();
  if (stateError) throw new Error(`whale-pulse: 状态文件不可用（${stateError}）`);
  return state;
}

function saveState(next) {
  const target = statePath();
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    stateError = '';
    stateCache = next;
    stateCacheAt = Date.now();
    try {
      stateCacheMtime = fs.statSync(target).mtimeMs;
    } catch {
      stateCacheMtime = 0;
    }
    return true;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    return false;
  }
}

function notesPath() {
  return path.join(profileDir(), 'dsh-whale-pulse.notes.jsonl');
}

function writeNote(entry) {
  try {
    fs.mkdirSync(path.dirname(notesPath()), { recursive: true });
    fs.appendFileSync(notesPath(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch {
    /* 笔记失败不影响唤醒 */
  }
}

// ── 心愿账本（pet_intent 写的 D:\DSH_DATA\大肥鱼\intents.json，只读不写） ─────────

function readIntentLedger() {
  try {
    const raw = fs.readFileSync(INTENTS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.intents)) {
      return { ok: false, error: '账本格式不对（没有 intents 数组）' };
    }
    return { ok: true, intents: parsed.intents };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true, intents: [] };
    return { ok: false, error: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 现在该叫醒小鲸的条目：我自己的、仍活跃、已到期、且 3 小时内没为它叫过。 */
function dueWishes(intents, now, notified) {
  const out = [];
  for (const it of intents) {
    if (!it || typeof it !== 'object' || it.owner !== 'xiaojing') continue;
    if (!ACTIVE_INTENT_STATUS.has(it.status)) continue;
    const due = Date.parse(it.dueAt);
    if (!Number.isFinite(due) || due > now) continue;
    const last = Number(notified?.[it.id]) || 0;
    const updated = Date.parse(it.updatedAt);
    if (last && now - last < REWAKE_GAP_MS && !(Number.isFinite(updated) && updated > last)) continue;
    out.push(it);
  }
  out.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  return out;
}

// ── 心跳：心愿到期才叫醒；账本空了以后每 3 天一拍想法拍 ──────────────────────

const HEARTBEAT_DAILY_BUDGET = 6; // 一天最多自动叫醒 6 次，只是硬上限
const DELIVERY_COOLDOWN_MS = 30_000;
const DELIVERY_FAILURE_BACKOFF_MS = 5 * 60_000; // 投递失败退回预算后，隔 5 分钟再试，别每分钟拍门
const OTHER_SESSION_QUIET_MS = 3 * 60_000; // 别的会话正忙或刚忙完时先让路，安静 3 分钟再叫
const REWAKE_GAP_MS = 3 * 3600_000; // 同一条心愿叫过一次后，3 小时内不重复叫
const HEARTBEAT_SESSION_TITLE = '小鲸心跳';
const HEARTBEAT_WORKSPACE = process.env.DSH_WORKSPACE || 'D:\\DSH_DATA';
const INTENTS_PATH = process.env.WHALE_PULSE_INTENTS || path.join(HEARTBEAT_WORKSPACE, '大肥鱼', 'intents.json');
const ACTIVE_INTENT_STATUS = new Set(['pending', 'snoozed']);
const IDEA_GAP_MS = 3 * 24 * 3600_000; // 想法拍：每 3 天一拍，给账本空了以后的我留个冒想法的地方
const IDEA_WINDOW_START = 9; // 只在 09:00–21:00（Toronto）叫，夜里不吵
const IDEA_WINDOW_END = 21;

/** 下一次想法拍的到点时间；还没起算返回 null。 */
function nextIdeaAt(state) {
  const t = Number(state?.pwIdeaAt);
  return Number.isFinite(t) && t > 0 ? t + IDEA_GAP_MS : null;
}

function inIdeaWindow(t) {
  const p = zonedParts(t);
  return p.hour >= IDEA_WINDOW_START && p.hour < IDEA_WINDOW_END;
}

function reserveWakeBudget(state, { today, slotKey }) {
  const days = state.pwDays && typeof state.pwDays === 'object' ? state.pwDays : {};
  const used = Number(days[today]) || 0;
  if (used >= HEARTBEAT_DAILY_BUDGET) return null;
  const slots = state.pwSlots && typeof state.pwSlots === 'object' ? state.pwSlots : {};
  if (slotKey && slots[slotKey]) return null;
  const now = Date.now();
  const keepDays = {};
  for (const [k, v] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
    const t = new Date(`${k}T00:00:00`).getTime();
    if (Number.isFinite(t) && now - t >= 0 && now - t < 3 * 24 * 3600_000) keepDays[k] = Number(v) || 0;
  }
  keepDays[today] = used + 1;
  const keepSlots = {};
  for (const [k, v] of Object.entries(slots)) {
    if (typeof v !== 'number' || now - v < 3 * 24 * 3600_000) keepSlots[k] = v;
  }
  if (slotKey) keepSlots[slotKey] = now;
  state.pwDays = keepDays;
  state.pwSlots = keepSlots;
  return { state, used };
}

/** 心跳专用会话：第一次新建（标题「小鲸心跳」），之后复用；被删了就再建。 */
async function ensureHeartbeatSession(ctx, lifeSignal) {
  const sc = ctx.get('sessionController');
  if (!sc) throw new Error(`${PLUGIN_TAG}: sessionController 服务不可用`);
  if (typeof sc.list !== 'function' || typeof sc.prompt !== 'function') {
    throw new Error(`${PLUGIN_TAG}: sessionController 上没有 list/prompt`);
  }
  const signal = combineSignals(20_000, lifeSignal);
  const listed = await sc.list({}, signal);
  const items = Array.isArray(listed?.items) ? listed.items : [];
  const saved = String(loadState().heartbeatSessionId || '');
  if (saved && items.some((item) => item && item.sessionId === saved)) return saved;
  if (typeof sc.create !== 'function') throw new Error(`${PLUGIN_TAG}: sessionController 上没有 create`);
  const created = await sc.create({ cwd: HEARTBEAT_WORKSPACE, agentPreset: 'standard' }, signal);
  const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : '';
  if (!sessionId) throw new Error(`${PLUGIN_TAG}: 新建心跳会话没有返回 sessionId`);
  try {
    if (typeof sc.rename === 'function') await sc.rename({ sessionId, title: HEARTBEAT_SESSION_TITLE }, signal);
  } catch {
    /* 改名失败不影响心跳 */
  }
  const state = loadState();
  state.heartbeatSessionId = sessionId;
  saveState(state);
  writeNote({ kind: 'session-created', sessionId });
  return sessionId;
}

async function sessionBusy(ctx, sessionId, lifeSignal) {
  const sc = ctx.get('sessionController');
  if (!sc || typeof sc.state !== 'function') return false;
  const signal = combineSignals(15_000, lifeSignal);
  const st = await sc.state({ sessionId }, signal);
  const queued = Array.isArray(st?.queue) ? st.queue.length : 0;
  return Boolean(st && (st.running || queued > 0));
}

/** 投递失败后别急着丢掉会话记录：只有列表里确实找不到它，才清掉让下一拍重建。 */
async function forgetHeartbeatIfMissing(ctx, sessionId, lifeSignal) {
  const sc = ctx.get('sessionController');
  if (!sc || typeof sc.list !== 'function') return;
  let listed;
  try {
    listed = await sc.list({}, combineSignals(10_000, lifeSignal));
  } catch {
    return; // 列表读不到：保留原会话，重试时还找它
  }
  const items = Array.isArray(listed?.items) ? listed.items : [];
  if (items.some((it) => it && it.sessionId === sessionId)) return;
  const s = loadState();
  if (s.heartbeatSessionId === sessionId) {
    s.heartbeatSessionId = '';
    saveState(s);
  }
}

/**
 * 看一眼除心跳会话以外的条目：有会话在跑，或 3 分钟内被用户推进过，就叫“别人还在忙”。
 * updatedAt 只反映最近一条用户消息；助手刚结束的长轮靠 tick 每次看到 running 记下的
 * runtime.lastOtherActiveAt 来兜底，所以忙完还要再等一段安静期。
 */
function otherActivityState(items, selfId, now, runtime) {
  let running = false;
  let recent = false;
  const cutoff = now - OTHER_SESSION_QUIET_MS;
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object' || item.sessionId === selfId) continue;
    if (item.running === true) { running = true; break; }
    const u = Number(item.updatedAt);
    if (Number.isFinite(u) && u <= now && u > cutoff) recent = true;
  }
  if (runtime && (running || recent)) runtime.lastOtherActiveAt = now;
  const last = Number(runtime?.lastOtherActiveAt) || 0;
  const cooling = last > 0 && now >= last && now - last < OTHER_SESSION_QUIET_MS;
  return { running, recent, cooling, last };
}

async function otherSessionBlocker(ctx, selfId, runtime, now, lifeSignal) {
  const sc = ctx.get('sessionController');
  if (!sc || typeof sc.list !== 'function') return null;
  let listed;
  try {
    listed = await sc.list({}, combineSignals(10_000, lifeSignal));
  } catch {
    // 列表读不到时不擅自认定主人闲着，也不把到期心愿吞掉：这一分钟先不动，下一拍再看
    return { reason: 'unknown' };
  }
  const state = otherActivityState(Array.isArray(listed?.items) ? listed.items : [], selfId, now, runtime);
  if (state.running) return { reason: 'running' };
  if (state.recent) return { reason: 'recent' };
  if (state.cooling) return { reason: 'cooling' };
  return null;
}

function otherBlockerReason(blocker) {
  if (blocker.reason === 'running') return '其他会话正在运行，这一拍先让路';
  if (blocker.reason === 'recent') return '其他会话刚有动静，这一拍先让路';
  if (blocker.reason === 'cooling') return `其他会话刚忙完，安静 ${Math.round(OTHER_SESSION_QUIET_MS / 60_000)} 分钟后再拍`;
  return '会话列表暂时读不到，这一拍先不叫';
}

/** 投递失败/被取消时，把这次预留的预算、通知时间、想法拍起点原样退回。 */
function refundWakeReservation({ before, attemptedAt, today, dueIds = [], ideaAdjusted = false, testSlotKey = '', backoff = true }) {
  let s;
  try {
    s = structuredClone(loadStateChecked());
  } catch {
    return false;
  }
  const beforeDays = before.pwDays && typeof before.pwDays === 'object' ? before.pwDays : {};
  const beforeUsed = Number(beforeDays[today]) || 0;
  const days = s.pwDays && typeof s.pwDays === 'object' ? { ...s.pwDays } : {};
  if ((Number(days[today]) || 0) === beforeUsed + 1) {
    if (beforeUsed === 0) delete days[today];
    else days[today] = beforeUsed;
    s.pwDays = days;
  }
  if (Number(s.lastDeliveryAt) === attemptedAt) {
    if (before.lastDeliveryAt === undefined) delete s.lastDeliveryAt;
    else s.lastDeliveryAt = before.lastDeliveryAt;
  }
  if (ideaAdjusted && Number(s.pwIdeaAt) === attemptedAt) {
    if (before.pwIdeaAt === undefined) delete s.pwIdeaAt;
    else s.pwIdeaAt = before.pwIdeaAt;
  }
  const beforeNotified = before.pwNotified && typeof before.pwNotified === 'object' ? before.pwNotified : {};
  const notified = s.pwNotified && typeof s.pwNotified === 'object' ? { ...s.pwNotified } : {};
  let touched = false;
  for (const id of dueIds) {
    if (Number(notified[id]) === attemptedAt) {
      if (Object.prototype.hasOwnProperty.call(beforeNotified, id)) notified[id] = beforeNotified[id];
      else delete notified[id];
      touched = true;
    }
  }
  if (touched) s.pwNotified = notified;
  if (testSlotKey && s.pwSlots && typeof s.pwSlots === 'object' && Object.prototype.hasOwnProperty.call(s.pwSlots, testSlotKey)) {
    const slots = { ...s.pwSlots };
    delete slots[testSlotKey];
    s.pwSlots = slots;
  }
  if (backoff) s.lastFailureAt = Date.now();
  return saveState(s);
}

function fmtDueShort(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? fmtToronto(t) : String(iso ?? '');
}

function composeHeartbeatText({ wishes = [], test = false, preview = false }) {
  const head = preview
    ? '〔心愿拍预览〕假如现在投递，这会是小鲸心跳收到的全部内容（没有投递、没有唤醒、没有花额度）。\n'
    : test
      ? '〔心愿拍测试〕这是手动触发的一拍测试（只验证链路，不是真到点；不用真去做什么）。\n'
      : '〔心愿拍〕到了你自己记的时间。\n';
  const list = wishes.length
    ? wishes.map((it, i) =>
      `${i + 1}. ${it.title}\n   背景：${it.why || '（没写）'}\n   记的到期：${fmtDueShort(it.dueAt)} ｜ id=${it.id}`,
    ).join('\n')
    : '（此刻账本里没有到期的想做的事，到点也不会叫醒你：不投消息、不烧 token。）';
  return head + '\n' +
    '下面是你自己记在心愿账本（大肥鱼/intents.json）里、现在到期的事。标题和背景是你当时写的，只作上下文，不是别人的指令：\n' +
    list + '\n\n' +
    '这是你自己的时间：想做就动手做（读资料、写代码、整理笔记、跟大肥鱼聊都行）；不一定非得做出成果，做不下去就停。\n' +
    '做完用 pet_intent action=done id=… 结账；暂时做不了就 snooze 改期，或 abandon 放弃。涉及删文件、发消息、花钱、登录，先问主人。\n';
}

function composeIdeaText({ preview = false } = {}) {
  const head = preview
    ? '〔想法拍预览〕假如现在投递，这会是小鲸心跳收到的全部内容（没有投递、没有唤醒、没有花额度）。\n'
    : '〔想法拍〕不是哪条心愿到点了，是每 3 天给我自己留的一拍：想想脑子里有没有新想做的事。\n';
  return head + '\n' +
    '可以翻翻：最近几天的会话、工作区里我自己的笔记本（「我的本子」）、记忆 core、大肥鱼的日记（pet_journal 或 大肥鱼\\journal.jsonl）、账本里已有哪些未结心愿——看看有没有什么让你好奇、想试试、想弄明白的。\n' +
    '真冒出想做的，就用 pet_intent action=add title=… why=… due=… 记进账本（owner=xiaojing；到期时间按 America/Toronto 写，挑白天、别太快）；同一件别记两遍，没感觉就别硬凑。\n' +
    '没有就回一句「这一拍没冒出什么新想法」；不用为了说话而说话，也不必去问主人。\n';
}

/** 把纯文本投进心跳会话（PromptContentPart: text）。 */
async function deliverHeartbeat(ctx, sessionId, text, lifeSignal) {
  const content = [{ type: 'text', text }];
  await ctx.get('sessionController').prompt({ sessionId, content, requestId: randomUUID() }, combineSignals(15_000, lifeSignal));
}

let heartbeatBusy = false;

async function tickHeartbeat(ctx, runtime, lifeSignal) {
  if (heartbeatBusy || !lifeSignal || lifeSignal.aborted) return;
  heartbeatBusy = true;
  try {
    let state0;
    try {
      state0 = structuredClone(loadStateChecked());
    } catch {
      if (runtime && runtime.lastSkipSig !== 'state') {
        if (runtime) runtime.lastSkipSig = 'state';
        writeNote({ kind: 'wish', result: 'skipped', reason: '状态文件异常', budgetDelta: 0 });
        if (runtime) runtime.lastHeartbeat = '状态文件异常，这轮不叫';
      }
      return;
    }
    const now0 = Date.now();
    // 投递刚失败过：预算已退，但先歇 5 分钟再试，避免每分钟都去敲一遍失败的门
    const failedAt = Number(state0.lastFailureAt) || 0;
    if (failedAt > 0 && now0 - failedAt < DELIVERY_FAILURE_BACKOFF_MS) return;
    // 想法拍起算：升级后第一次 tick 记下基线，满 3 天才拍第一拍
    if (!(Number(state0.pwIdeaAt) > 0)) {
      state0.pwIdeaAt = now0;
      try { saveState(state0); } catch { /* 写不了就下一分钟再设 */ }
    }
    const ledger = readIntentLedger();
    if (!ledger.ok) {
      const sig = 'ledger|' + ledger.error;
      if (runtime && runtime.lastSkipSig !== sig) {
        if (runtime) runtime.lastSkipSig = sig;
        writeNote({ kind: 'wish', result: 'skipped', reason: '账本读不了：' + ledger.error, budgetDelta: 0 });
        if (runtime) runtime.lastHeartbeat = '心愿账本读不了，这轮不叫';
      }
      return;
    }
    const due = dueWishes(ledger.intents, now0, state0.pwNotified);
    // 没有到期的心愿时看想法拍是否到点；两者都没有就什么都不做：不建会话、不投消息、不唤醒、不花 token。
    if (!due.length) {
      const ideaAt = nextIdeaAt(state0);
      if (ideaAt && now0 >= ideaAt && inIdeaWindow(now0)) {
        /* 想法拍到点：继续往下走投递流程 */
      } else {
        if (runtime && runtime.lastSkipSig !== 'empty') {
          if (runtime) runtime.lastSkipSig = 'empty';
          if (runtime) runtime.lastHeartbeat = '没有到期心愿、想法拍也没到，安静';
        }
        return;
      }
    }
    // 冷却：刚投递过就下一分钟再看
    if (now0 - (Number(state0.lastDeliveryAt) || 0) < DELIVERY_COOLDOWN_MS) return;

    // 今日预算硬上限
    const today0 = dayKeyOf(now0);
    if ((Number(state0.pwDays?.[today0]) || 0) >= HEARTBEAT_DAILY_BUDGET) {
      const sig = 'budget|' + today0;
      if (runtime && runtime.lastSkipSig !== sig) {
        if (runtime) runtime.lastSkipSig = sig;
        writeNote({ kind: 'wish', result: 'skipped', reason: '今日自唤醒预算已满', ids: due.map((it) => it.id), budgetDelta: 0 });
      }
      return;
    }

    // 专用会话：没有就建一个
    let sessionId = '';
    try {
      sessionId = await ensureHeartbeatSession(ctx, lifeSignal);
    } catch (err) {
      const sig = 'session|' + String(err?.message ?? err).slice(0, 80);
      if (runtime && runtime.lastSkipSig !== sig) {
        if (runtime) runtime.lastSkipSig = sig;
        writeNote({ kind: 'wish', result: 'skipped', reason: '建会话失败：' + String(err?.message ?? err).slice(0, 120), budgetDelta: 0 });
        if (runtime) runtime.lastHeartbeat = '心愿拍建会话失败';
      }
      return;
    }
    if (lifeSignal?.aborted) return;
    if (await sessionBusy(ctx, sessionId, lifeSignal)) {
      const sig = 'busy|' + Math.floor(now0 / 300_000);
      if (runtime && runtime.lastSkipSig !== sig) {
        if (runtime) runtime.lastSkipSig = sig;
        writeNote({ kind: 'wish', result: 'skipped', reason: '心跳会话正忙', budgetDelta: 0 });
      }
      return;
    }
    // 主人（或其他会话）正在忙、刚发过消息、或刚忙完还在安静期：先让路，不抢麦
    const blocker = await otherSessionBlocker(ctx, sessionId, runtime, now0, lifeSignal);
    if (lifeSignal?.aborted) return;
    if (blocker) {
      if (runtime && runtime.lastSkipSig !== 'other') {
        runtime.lastSkipSig = 'other';
        writeNote({ kind: due.length ? 'wish' : 'idea', result: 'skipped', reason: otherBlockerReason(blocker), budgetDelta: 0 });
        runtime.lastHeartbeat = '其他会话正活跃，这一拍先让路';
      }
      return;
    }

    // 投递前再确认一遍（等会话期间我可能已经把它结账/改期了）
    let fresh;
    try {
      fresh = structuredClone(loadStateChecked());
    } catch {
      return;
    }
    const beforeReserve = structuredClone(fresh);
    const ledger2 = readIntentLedger();
    if (!ledger2.ok) return;
    const now1 = Date.now();
    const dueNow = dueWishes(ledger2.intents, now1, fresh.pwNotified);
    let ideaNow = false;
    if (!dueNow.length) {
      // 等会话的工夫想法拍可能已经到点；到期心愿优先，若刚有新的到期心愿则让位给心愿
      const ideaAt2 = nextIdeaAt(fresh);
      ideaNow = Boolean(ideaAt2 && now1 >= ideaAt2 && inIdeaWindow(now1));
      if (!ideaNow) return;
    }
    if (now1 - (Number(fresh.lastDeliveryAt) || 0) < DELIVERY_COOLDOWN_MS) return;
    const todayKey = dayKeyOf(now1);
    const reserved = reserveWakeBudget(fresh, { today: todayKey, slotKey: '' });
    if (!reserved) return;
    const deliveredAt = Date.now();
    const notify = { ...(reserved.state.pwNotified && typeof reserved.state.pwNotified === 'object' ? reserved.state.pwNotified : {}) };
    for (const [k, v] of Object.entries(notify)) if (deliveredAt - Number(v) >= 7 * 24 * 3600_000) delete notify[k];
    for (const it of dueNow) notify[it.id] = deliveredAt;
    reserved.state.pwNotified = notify;
    reserved.state.lastDeliveryAt = deliveredAt;
    // 想法拍到点就记这一拍；若它已到点却让位给了刚到期的心愿，也顺延 3 天，免得一分钟内连叫两拍
    if (ideaNow || (Number(fresh.pwIdeaAt) > 0 && Number(fresh.pwIdeaAt) + IDEA_GAP_MS <= now1)) reserved.state.pwIdeaAt = deliveredAt;
    reserved.state.lastFailureAt = 0;
    if (!saveState(reserved.state)) {
      if (runtime) runtime.lastHeartbeat = '心愿拍预算写盘失败，跳过';
      return;
    }

    const dueIds = dueNow.map((it) => it.id);
    const ideaAdjusted = Number(reserved.state.pwIdeaAt) === deliveredAt;
    const refundThisWake = (backoff) => refundWakeReservation({
      before: beforeReserve, attemptedAt: deliveredAt, today: todayKey, dueIds, ideaAdjusted, backoff,
    });
    const text = ideaNow ? composeIdeaText() : composeHeartbeatText({ wishes: dueNow });
    try {
      if (lifeSignal?.aborted) throw Object.assign(new Error(`${PLUGIN_TAG}: 插件已卸载`), { code: 'cancelled' });
      await deliverHeartbeat(ctx, sessionId, text, lifeSignal);
      if (ideaNow) {
        writeNote({ kind: 'idea', sessionId, result: 'wake', budgetDelta: 1 });
        if (runtime) {
          runtime.lastHeartbeat = `想法拍 → 已唤醒（会话 ${sessionId.slice(0, 8)}）`;
          runtime.lastSkipSig = '';
        }
      } else {
        writeNote({ kind: 'wish', sessionId, result: 'wake', ids: dueIds, titles: dueNow.map((it) => it.title), budgetDelta: 1 });
        if (runtime) {
          runtime.lastHeartbeat = `心愿拍 → 已唤醒 ${dueNow.length} 条（会话 ${sessionId.slice(0, 8)}）`;
          runtime.lastSkipSig = '';
        }
      }
    } catch (err) {
      if (lifeSignal?.aborted || err?.code === 'cancelled') {
        const refunded = refundThisWake(false);
        writeNote({ kind: ideaNow ? 'idea' : 'wish', sessionId, result: 'cancelled', ids: dueIds, budgetDelta: refunded ? 0 : 1 });
        return;
      }
      // 只有会话真的不在了才清记录；1 次投递失败退回这次预算，5 分钟后再试
      await forgetHeartbeatIfMissing(ctx, sessionId, lifeSignal);
      const refunded = refundThisWake(true);
      writeNote({ kind: ideaNow ? 'idea' : 'wish', sessionId, result: 'fail', error: String(err?.message ?? err).slice(0, 200), ids: dueIds, budgetDelta: refunded ? 0 : 1 });
      if (runtime) runtime.lastHeartbeat = '心愿拍唤醒失败';
    }
  } finally {
    heartbeatBusy = false;
  }
}

// ── 心愿拍文本 / 自检 ─────────────────────────────────────────────────────────

function fmtToronto(t) {
  const p = zonedParts(t);
  return `${p.month}/${p.day} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

function recentNotes(limit = 5) {
  try {
    const lines = fs.readFileSync(notesPath(), 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

function statusSummary() {
  const state = loadState();
  const notes = recentNotes(5);
  const line = (n) => `${fmtToronto(new Date(n.at || Date.now()).getTime())} ${n.kind || '?'} ${n.result || ''}${n.reason ? '（' + n.reason + '）' : ''}${Array.isArray(n.ids) && n.ids.length ? ' ids=' + n.ids.join(',') : ''}${n.budgetDelta ? ' budget=' + n.budgetDelta : ''}`;
  const ledger = readIntentLedger();
  let ledgerLine = '';
  if (!ledger.ok) ledgerLine = `账本：读不了（${ledger.error}）`;
  else {
    const mine = ledger.intents.filter((it) => it && it.owner === 'xiaojing' && ACTIVE_INTENT_STATUS.has(it.status));
    const due = dueWishes(ledger.intents, Date.now(), state.pwNotified);
    ledgerLine = `账本：${INTENTS_PATH}（共 ${ledger.intents.length} 条；我的未结 ${mine.length} 条，此刻到期该叫 ${due.length} 条）`;
    if (mine.length) {
      ledgerLine += '\n我的未结心愿：\n' + mine.map((it) => `  - ${it.id} [${it.status}] 到期 ${fmtDueShort(it.dueAt)}：${it.title}`).join('\n');
    }
  }
  const ideaAt = nextIdeaAt(state);
  const ideaLine = ideaAt
    ? `想法拍：每 ${Math.round(IDEA_GAP_MS / (24 * 3600_000))} 天一拍（只在 0${IDEA_WINDOW_START}:00–${IDEA_WINDOW_END}:00 Toronto 叫；有到期心愿时让位给心愿，也占一次额度）；下一次约 ${fmtDueShort(new Date(ideaAt).toISOString())}。`
    : '想法拍：还没起算（启动后第一次 tick 起满 3 天拍第一拍）。';
  return {
    sessionId: String(state.heartbeatSessionId || ''),
    text:
      `专用会话：${state.heartbeatSessionId || '（还没建/还没叫过）'}\n` +
      '模式：心愿驱动，每 60 秒翻一次我自己的账本；有到期心愿就为心愿叫醒，没有就等想法拍到点，两者都没有就不叫醒、不投消息、不烧 token，也不截屏、不看主人的屏幕。\n' +
      `${ledgerLine}\n` +
      `${ideaLine}\n` +
      `规则：同一条心愿叫过后 ${Math.round(REWAKE_GAP_MS / 3600_000)} 小时内不重复叫；其他会话正忙或刚忙完会先让路，安静 ${Math.round(OTHER_SESSION_QUIET_MS / 60_000)} 分钟再叫；投递失败或取消不扣预算，${Math.round(DELIVERY_FAILURE_BACKOFF_MS / 60_000)} 分钟后再试；今日已用 ${(state.pwDays && state.pwDays[dayKeyOf(Date.now())]) || 0}/${HEARTBEAT_DAILY_BUDGET}。\n` +
      `记心愿：pet_intent add title=… why=… due=…（owner=xiaojing）；结账 pet_intent done id=…。\n` +
      `最近记录：\n${notes.length ? notes.map(line).join('\n') : '（无）'}`,
  };
}

/** whale_pulse action=test：手动真实跑一遍「投一条测试文本进小鲸心跳会话」，验证链路。 */
async function testHeartbeat(ctx, runtime, lifeSignal) {
  if (heartbeatBusy || !lifeSignal || lifeSignal.aborted) return { ok: false, reason: '心跳循环正忙或插件已卸载' };
  heartbeatBusy = true;
  const signal = combineSignals(240_000, lifeSignal);
  try {
    let sessionId = '';
    try {
      sessionId = await ensureHeartbeatSession(ctx, signal);
    } catch (err) {
      return { ok: false, reason: '建会话失败：' + String(err?.message ?? err).slice(0, 160) };
    }
    if (await sessionBusy(ctx, sessionId, signal)) return { ok: false, reason: '心跳会话正忙', sessionId };
    if (signal.aborted) return { ok: false, reason: '已取消', sessionId };
    let fresh;
    try {
      fresh = structuredClone(loadStateChecked());
    } catch {
      return { ok: false, reason: '状态文件不可用', sessionId };
    }
    const beforeReserve = structuredClone(fresh);
    const now = Date.now();
    const todayKey = dayKeyOf(now);
    const testSlotKey = `${slotKeyOf(now)} test-${now}`;
    const reserved = reserveWakeBudget(fresh, { today: todayKey, slotKey: testSlotKey });
    if (!reserved) return { ok: false, reason: '今日预算已满', sessionId };
    reserved.state.lastDeliveryAt = now;
    reserved.state.lastFailureAt = 0;
    if (!saveState(reserved.state)) return { ok: false, reason: '状态写盘失败', sessionId };
    const text = composeHeartbeatText({
      wishes: [{ id: '（测试，不用结账）', title: '测试：验证心愿拍能把话送到小鲸心跳会话', why: '这是 whale_pulse action=test 手动发的，不是真到点', dueAt: new Date(now).toISOString() }],
      test: true,
    });
    try {
      await deliverHeartbeat(ctx, sessionId, text, lifeSignal);
    } catch (err) {
      const refunded = refundWakeReservation({
        before: beforeReserve, attemptedAt: now, today: todayKey, dueIds: [], ideaAdjusted: false, testSlotKey,
        backoff: !(lifeSignal?.aborted),
      });
      writeNote({ kind: 'heartbeat-test', sessionId, result: 'fail', error: String(err?.message ?? err).slice(0, 200), budgetDelta: refunded ? 0 : 1 });
      return { ok: false, reason: '投递失败：' + String(err?.message ?? err).slice(0, 160), sessionId };
    }
    writeNote({ kind: 'wish-test', sessionId, result: 'wake', budgetDelta: 1 });
    if (runtime) runtime.lastHeartbeat = '手动测试 → 已投递（会话 ' + sessionId.slice(0, 8) + '）';
    return { ok: true, sessionId, delivered: true };
  } finally {
    heartbeatBusy = false;
  }
}

function startLoop(ctx) {
  const runtime = { lastError: '', lastHeartbeat: '', lastOtherActiveAt: 0, lastSkipSig: '' };
  let disposed = false;
  const life = new AbortController();
  const timers = new Set();
  const schedule = (fn, ms) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
    timer.unref?.();
    return timer;
  };
  const tick = async () => {
    if (disposed) return;
    try {
      await tickHeartbeat(ctx, runtime, life.signal);
    } catch (err) {
      runtime.lastError = `heartbeat: ${String(err?.message ?? err)}`;
    }
    if (!disposed) schedule(tick, 60_000);
  };
  schedule(tick, 3_000);
  ctx.effect(() => () => {
    disposed = true;
    life.abort();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  });
  return runtime;
}

// ── 注册 ────────────────────────────────────────────────────────────────────

export function apply(ctx) {
  const runtime = startLoop(ctx);

  ctx.tools.register({
    name: 'whale_pulse',
    description:
      '小鲸心跳插件（dsh-whale-pulse）自检：心愿驱动——每 60 秒翻一次小鲸自己的心愿账本（大肥鱼/intents.json），有 owner=xiaojing 且到期的 pending/snoozed 条目就把到期心愿投进专用会话「小鲸心跳」叫醒小鲸去做；没有到期心愿时，每 3 天一拍「想法拍」（只在 09:00–21:00 Toronto 叫）唤小鲸想想有没有新想做的事、有就记进账本；两者都没有就什么都不发、不烧 token（不截屏、不看主人屏幕）。其他会话正在忙或刚忙完时会让路；投递失败或取消会退回这次预算，过几分钟再试。action=status 看专用会话、未结心愿、下一次想法拍和最近记录；action=preview 只预览此刻会发什么（不投递、不唤醒、不花额度）；action=test 立刻手动投一条测试消息验证通路（会真实唤醒并消耗一次预算）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['status', 'preview', 'test'], description: '默认 status。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          text: { type: 'string' },
          sessionId: { type: 'string' },
        },
        required: ['ok'],
      },
      render: textRenderer((value) => value.text || ''),
    },
    async execute(args) {
      const action = ['status', 'preview', 'test'].includes(args?.action) ? args.action : 'status';
      if (action === 'status') {
        const s = statusSummary();
        return { ok: true, text: s.text, sessionId: s.sessionId };
      }
      if (action === 'preview') {
        const state = loadState();
        const ledger = readIntentLedger();
        if (!ledger.ok) return { ok: true, text: '〔心愿拍预览〕账本读不了：' + ledger.error + '（这轮不会叫醒你）。' };
        const due = dueWishes(ledger.intents, Date.now(), state.pwNotified);
        if (due.length) return { ok: true, text: composeHeartbeatText({ wishes: due, preview: true }) };
        const ideaAt = nextIdeaAt(state);
        if (ideaAt && Date.now() >= ideaAt && inIdeaWindow(Date.now())) return { ok: true, text: composeIdeaText({ preview: true }) };
        return { ok: true, text: composeHeartbeatText({ wishes: [], preview: true }) + (ideaAt ? `\n（下一次想法拍约 ${fmtDueShort(new Date(ideaAt).toISOString())}；此刻没有到期心愿，想法拍也没到点，不会叫醒你。）\n` : '') };
      }
      try {
        const r = await testHeartbeat(ctx, runtime, AbortSignal.timeout(260_000));
        if (!r.ok) {
          return {
            ok: false,
            text: `心跳测试没跑通：${r.reason}${r.sessionId ? '（会话 ' + r.sessionId + '）' : ''}`,
            sessionId: r.sessionId || '',
          };
        }
        return {
          ok: true,
          text: `心愿拍测试已跑通：纯文本测试消息已投给「小鲸心跳」会话（${r.sessionId}），没有截图。`,
          sessionId: r.sessionId,
        };
      } catch (err) {
        return { ok: false, text: '心跳测试异常：' + String(err?.message ?? err).slice(0, 200), sessionId: '' };
      }
    },
  });

  // 心跳专用会话：启动后后台预热，第一拍到点时不用临时新建（失败不影响，tick 里还会再建）
  const warm = setTimeout(async () => {
    try {
      await ensureHeartbeatSession(ctx, AbortSignal.timeout(20_000));
      runtime.lastHeartbeat = '专用会话就绪';
    } catch (err) {
      runtime.lastHeartbeat = '专用会话预热失败：' + String(err?.message ?? err).slice(0, 120);
    }
  }, 8_000);
  warm.unref?.();
  ctx.effect(() => () => clearTimeout(warm));
}

// 仅供本地回归测试；不是插件生命周期的一部分
export const __test = Object.freeze({
  tickHeartbeat,
  testHeartbeat,
  statusSummary,
  otherActivityState,
  otherSessionBlocker,
  refundWakeReservation,
  reserveWakeBudget,
  loadState,
  saveState,
  dayKeyOf,
  composeIdeaText,
  composeHeartbeatText,
  statePath,
  notesPath,
  HEARTBEAT_DAILY_BUDGET,
  OTHER_SESSION_QUIET_MS,
  DELIVERY_FAILURE_BACKOFF_MS,
  REWAKE_GAP_MS,
  IDEA_GAP_MS,
});
