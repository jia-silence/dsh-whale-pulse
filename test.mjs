// 本地回归：全部跑在临时目录里，不碰真实 profile、账本或心跳会话
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-pulse-test-'));
process.env.DSH_PROFILE_DIR = tmp;
process.env.WHALE_PULSE_INTENTS = path.join(tmp, 'intents.json');
delete process.env.WHALE_PULSE_NOW; // 测试用真实时钟；没有这条也确保隔离
const { __test: T } = await import(`./index.js?test=${Date.now()}`);
const STATE = path.join(tmp, 'dsh-whale-pulse.state.json');
const NOTES = path.join(tmp, 'dsh-whale-pulse.notes.jsonl');
const SELF = 'hb-1';
const OLD = 1_000_000_000_000;

function disk() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; }
}
function reset(extra = {}) {
  fs.writeFileSync(NOTES, '');
  T.saveState({ heartbeatSessionId: SELF, pwIdeaAt: Date.now(), ...extra });
}
function writeLedger(intents) {
  fs.writeFileSync(process.env.WHALE_PULSE_INTENTS, JSON.stringify({ version: 1, intents }), 'utf8');
}
function wish(id, dueAt, overrides = {}) {
  return {
    id, owner: 'xiaojing', title: `测试心愿 ${id}`, why: '本地测试', dueAt: new Date(dueAt).toISOString(),
    status: 'pending', createdAt: new Date(OLD).toISOString(), updatedAt: new Date(OLD).toISOString(), ...overrides,
  };
}
function lastNote() {
  const lines = fs.readFileSync(NOTES, 'utf8').trim().split('\n').filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}
function noteCount() {
  return fs.readFileSync(NOTES, 'utf8').trim().split('\n').filter(Boolean).length;
}
function makeHarness() {
  const other = [];
  const prompts = [];
  const controller = {
    selfUpdatedAt: Date.now(),
    async list() { return { items: [{ sessionId: SELF, running: false, updatedAt: controller.selfUpdatedAt }, ...other] }; },
    async state() { return { running: false, queue: [] }; },
    async prompt(args) {
      prompts.push(args);
      if (controller.promptImpl) return controller.promptImpl(args);
      return {};
    },
    async create() { throw new Error('测试里不应新建会话'); },
    async rename() {},
  };
  const ctx = {
    get(name) { return name === 'sessionController' ? controller : undefined; },
    tools: { register() {} },
  };
  return { ctx, controller, other, prompts };
}
const tick = (ctx, runtime, signal = AbortSignal.timeout(8000)) => T.tickHeartbeat(ctx, runtime, signal);

test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('otherActivityState：自己不算别人；running/刚发过消息/刚忙完/过冷静期', () => {
  const now = 1_800_000_000_000;
  const rt = { lastOtherActiveAt: 0 };
  let s = T.otherActivityState([{ sessionId: 'self', running: true, updatedAt: now }], 'self', now, rt);
  assert.deepEqual({ running: s.running, recent: s.recent, cooling: s.cooling }, { running: false, recent: false, cooling: false });
  assert.equal(rt.lastOtherActiveAt, 0);

  s = T.otherActivityState([{ sessionId: 'main', running: true, updatedAt: OLD }], 'self', now, rt);
  assert.equal(s.running, true);
  assert.equal(rt.lastOtherActiveAt, now);

  s = T.otherActivityState([{ sessionId: 'main', running: false, updatedAt: OLD }], 'self', now + 60_000, rt);
  assert.equal(s.running, false);
  assert.equal(s.recent, false);
  assert.equal(s.cooling, true);

  s = T.otherActivityState([{ sessionId: 'main', running: false, updatedAt: OLD }], 'self', now + T.OTHER_SESSION_QUIET_MS + 1, rt);
  assert.equal(s.cooling, false);

  const rt2 = { lastOtherActiveAt: 0 };
  s = T.otherActivityState([{ sessionId: 'main', running: false, updatedAt: now - 60_000 }], 'self', now, rt2);
  assert.equal(s.recent, true);
  assert.equal(rt2.lastOtherActiveAt, now);
});

test('otherSessionBlocker：列表读不到时保守返回 unknown', async () => {
  const ctx = { get: () => ({ list: async () => { throw new Error('offline'); } }) };
  const blocked = await T.otherSessionBlocker(ctx, SELF, {}, Date.now(), undefined);
  assert.equal(blocked.reason, 'unknown');
});

test('主会话在跑：让路不扣预算；刚停下仍在冷静期；冷静期过后才叫', async () => {
  const h = makeHarness();
  const now = Date.now();
  reset();
  writeLedger([wish('w1', now - 1000)]);
  h.other.push({ sessionId: 'main', running: true, updatedAt: now - 600_000 });
  const runtime = { lastError: '', lastHeartbeat: '' };

  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 0);
  assert.equal(disk().pwDays?.[T.dayKeyOf(Date.now())], undefined);
  assert.equal(disk().lastDeliveryAt, undefined);
  assert.ok(runtime.lastOtherActiveAt > 0);
  assert.equal(lastNote().result, 'skipped');
  assert.match(lastNote().reason, /正在运行/);
  assert.equal(lastNote().budgetDelta, 0);

  // 主会话刚结束：running=false 且 updatedAt 很旧，仍靠内存里的 lastOtherActiveAt 兜底
  h.other[0].running = false;
  const count = noteCount();
  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 0);
  assert.equal(noteCount(), count, '同一段让路期不刷重复日志');
  assert.equal(disk().pwDays?.[T.dayKeyOf(Date.now())], undefined);

  // 模拟安静期已过
  runtime.lastOtherActiveAt = Date.now() - T.OTHER_SESSION_QUIET_MS - 1000;
  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 1);
  const st = disk();
  assert.equal(st.pwDays[T.dayKeyOf(Date.now())], 1);
  assert.ok(st.pwNotified.w1 > 0);
  assert.equal(st.lastFailureAt, 0);
  assert.equal(lastNote().result, 'wake');
  assert.equal(lastNote().budgetDelta, 1);
});

test('别的会话 updatedAt 在 3 分钟内：当作刚有动静，让路', async () => {
  const h = makeHarness();
  reset();
  writeLedger([wish('w2', Date.now() - 1000)]);
  h.other.push({ sessionId: 'main', running: false, updatedAt: Date.now() - 60_000 });
  const runtime = {};
  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 0);
  assert.equal(lastNote().result, 'skipped');
  assert.match(lastNote().reason, /刚有动静/);
});

test('其他会话早已安静、自己的会话 updatedAt 很新：不误伤，正常叫', async () => {
  const h = makeHarness();
  reset();
  T.saveState({ ...T.loadState(), heartbeatSessionId: SELF, pwIdeaAt: Date.now() });
  writeLedger([wish('w3', Date.now() - 1000)]);
  h.controller.selfUpdatedAt = Date.now();
  h.other.push({ sessionId: 'main', running: false, updatedAt: Date.now() - T.OTHER_SESSION_QUIET_MS - 60_000 });
  const runtime = {};
  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 1);
  assert.equal(lastNote().result, 'wake');
});

test('投递失败：退回预算和已通知时间，保留会话，5 分钟内不重试；之后重试成功', async () => {
  const h = makeHarness();
  const now = Date.now();
  const today = T.dayKeyOf(now);
  reset({ pwDays: { [today]: 1 } });
  writeLedger([wish('w4', now - 1000)]);
  h.controller.promptImpl = async () => { throw new Error('boom'); };
  const runtime = { lastError: '', lastHeartbeat: '' };

  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 1);
  let st = disk();
  assert.equal(st.pwDays[today], 1, '失败不增加今日用量');
  assert.equal(st.pwNotified?.w4, undefined, '失败不留下已通知');
  assert.equal(st.lastDeliveryAt, undefined);
  assert.ok(st.lastFailureAt > 0);
  assert.equal(st.heartbeatSessionId, SELF, '会话仍在列表里就保留');
  assert.equal(lastNote().result, 'fail');
  assert.equal(lastNote().budgetDelta, 0);
  assert.equal(runtime.lastHeartbeat, '心愿拍唤醒失败');

  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 1, '退避期内不重试');

  st.pwDays[today] = 1;
  st.lastFailureAt = Date.now() - T.DELIVERY_FAILURE_BACKOFF_MS - 1000;
  T.saveState(st);
  h.controller.promptImpl = null;
  await tick(h.ctx, runtime);
  assert.equal(h.prompts.length, 2, '退避期过后重试');
  st = disk();
  assert.equal(st.pwDays[today], 2);
  assert.ok(st.pwNotified.w4 > 0);
  assert.equal(st.lastFailureAt, 0);
  assert.equal(lastNote().result, 'wake');
  assert.equal(lastNote().budgetDelta, 1);
});

test('被取消：退回预算和通知时间，但不设失败退避', async () => {
  const ctrl = new AbortController();
  const h = makeHarness();
  const today = T.dayKeyOf(Date.now());
  reset({ pwDays: { [today]: 1 } });
  writeLedger([wish('w5', Date.now() - 1000)]);
  h.controller.promptImpl = async () => {
    ctrl.abort();
    throw Object.assign(new Error('取消'), { code: 'cancelled' });
  };
  const runtime = {};
  await tick(h.ctx, runtime, ctrl.signal);
  assert.equal(h.prompts.length, 1);
  const st = disk();
  assert.equal(st.pwDays[today], 1);
  assert.equal(st.pwNotified?.w5, undefined);
  assert.equal(st.lastDeliveryAt, undefined);
  assert.equal(st.lastFailureAt ?? 0, 0);
  assert.equal(lastNote().result, 'cancelled');
  assert.equal(lastNote().budgetDelta, 0);
});

test('手动测试投递失败：同样退预算、退测试槽位、不扣额度', async () => {
  const h = makeHarness();
  const today = T.dayKeyOf(Date.now());
  reset({ pwSlots: { 'older-slot': Date.now() - 1000 } });
  h.controller.promptImpl = async () => { throw new Error('test boom'); };
  const runtime = {};
  const res = await T.testHeartbeat(h.ctx, runtime, new AbortController().signal);
  assert.equal(res.ok, false);
  const st = disk();
  assert.equal(st.pwDays?.[today], undefined);
  assert.deepEqual(st.pwSlots, { 'older-slot': st.pwSlots['older-slot'] });
  assert.equal(Object.keys(st.pwSlots).length, 1);
  assert.equal(st.lastDeliveryAt, undefined);
  assert.ok(st.lastFailureAt > 0);
  assert.equal(lastNote().kind, 'heartbeat-test');
  assert.equal(lastNote().result, 'fail');
  assert.equal(lastNote().budgetDelta, 0);
});

test('refundWakeReservation：恢复原有通知时间、想法拍起点、旧预算计数，并清测试槽', () => {
  const now = Date.now();
  const today = T.dayKeyOf(now);
  const before = {
    pwDays: { [today]: 2 }, pwNotified: { w9: 111 }, pwIdeaAt: 1000, lastDeliveryAt: 500,
    pwSlots: { keep: now - 1000 },
  };
  T.saveState(structuredClone(before));
  const reserved = structuredClone(before);
  assert.ok(T.reserveWakeBudget(reserved, { today, slotKey: 'slot-test' }));
  reserved.lastDeliveryAt = now;
  reserved.pwIdeaAt = now;
  reserved.pwNotified.w9 = now;
  reserved.pwNotified.w1 = now;
  reserved.lastFailureAt = 0;
  T.saveState(reserved);
  const ok = T.refundWakeReservation({
    before, attemptedAt: now, today, dueIds: ['w9', 'w1'], ideaAdjusted: true, testSlotKey: 'slot-test', backoff: true,
  });
  assert.equal(ok, true);
  const got = disk();
  assert.equal(got.pwDays[today], 2);
  assert.equal(got.pwNotified.w9, 111);
  assert.equal('w1' in got.pwNotified, false);
  assert.equal(got.pwIdeaAt, 1000);
  assert.equal(got.lastDeliveryAt, 500);
  assert.equal('slot-test' in got.pwSlots, false);
  assert.ok(got.pwSlots.keep > 0);
  assert.ok(got.lastFailureAt > 0);
});
