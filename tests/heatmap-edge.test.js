import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as Model from '../Model.js';

const cases = [0, 1, 6, 7, 8, 12, 20, 100];
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// A non-DST November week: civil-day behavior across DST is probed separately.
const at = (day, hour = 0, minute = 0, second = 0) =>
  new Date(2026, 10, day, hour, minute, second).getTime() / 1000;
const anchor = Model.getWeekStartAnchor(new Date(2026, 10, 12, 12));
const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function panelFunction(name) {
  const start = panel.indexOf(`    function ${name}(`);
  assert.notEqual(start, -1);
  return panel.slice(start, panel.indexOf('\n    }', start) + 6);
}

for (const count of cases) {
  test(`heatmap retains ${count} sessions/day without capping or leaking into any of seven days`, () => {
    for (let day = 0; day < 7; day++) {
      const entries = Array.from({ length: count }, (_, n) =>
        ({ t: at(9 + day, 8) + n * 60, minutes: 5 }));
      const expected = Array(7).fill(0);
      expected[day] = count;
      const result = Model.bucketHeatmap(entries, 5, anchor);
      assert.deepEqual(result.days, days);
      assert.deepEqual(result.counts, expected, `day ${day}`);
      assert.equal(result.counts.reduce((a, b) => a + b, 0), count);
    }
  });
}

test('seven simultaneous columns preserve independent high counts and input records', () => {
  const counts = [1, 6, 7, 8, 12, 20, 100];
  const entries = counts.flatMap((count, day) => Array.from({ length: count }, (_, n) =>
    Object.freeze({ t: at(9 + day, 8) + n * 60, minutes: 5 })));
  Object.freeze(entries);
  assert.deepEqual(Model.bucketHeatmap(entries, 5, anchor).counts, counts);
  assert.deepEqual(Model.bucketHeatmap(entries.slice().reverse(), 5, anchor * 1000).counts, counts);
});

test('day boundaries are half-open and Sunday-to-Monday moves into the next week', () => {
  const entries = [
    { t: at(9) - 1, minutes: 5 },
    { t: at(9), minutes: 5 },
    { t: at(9, 23, 59, 59), minutes: 5 },
    { t: at(10), minutes: 5 },
    { t: at(15, 23, 59, 59), minutes: 5 },
    { t: at(16), minutes: 5 }
  ];
  assert.deepEqual(Model.bucketHeatmap(entries, 5, anchor).counts, [2, 1, 0, 0, 0, 0, 1]);
  const next = Model.getWeekStartAnchor(new Date(2026, 10, 16));
  assert.equal(next, at(16));
  assert.equal(Model.getWeekStartAnchor(new Date(2026, 10, 15, 23, 59, 59)), anchor);
  assert.deepEqual(Model.bucketHeatmap(entries, 5, next).counts, [1, 0, 0, 0, 0, 0, 0]);
});

for (const seconds of [299, 300, 301]) {
  test(`finish -> log -> bucket applies inclusive minLoggedMinutes at ${seconds} seconds`, () => {
    const settings = Model.normalizeSettings({ focusMinutes: 30, minLoggedMinutes: 5 });
    const state = Model.startFocus(Model.DEFAULT_STATE, settings, at(9, 8));
    const result = Model.finish(state, settings, state.startedAt + seconds);
    const entries = result.loggedSession ? [result.loggedSession] : [];
    assert.equal(entries.length, seconds < 300 ? 0 : 1);
    if (result.loggedSession) {
      assert.equal(result.loggedSession.minutes, 5);
      assert.equal(result.loggedSession.partial, true);
    }
    assert.deepEqual(Model.bucketHeatmap(entries, 5, anchor).counts,
      [seconds < 300 ? 0 : 1, 0, 0, 0, 0, 0, 0]);
  });
}

test('bucket filter includes exact threshold, accepts zero when enabled, and can re-filter stored history', () => {
  const entries = [0, 4.999, 5, 5.001, 30].map(minutes => ({ t: at(9, 8), minutes }));
  assert.equal(Model.bucketHeatmap(entries, 5, anchor).counts[0], 3);
  assert.equal(Model.bucketHeatmap(entries, 0, anchor).counts[0], 5);
  assert.equal(Model.bucketHeatmap(entries, 6, anchor).counts[0], 1);
});

test('partial, completed and overtime each count once; a too-short focus and break do not count', () => {
  const settings = Model.normalizeSettings({ focusMinutes: 30, minLoggedMinutes: 5, endOfFocus: 'overtime' });
  const entries = [];
  for (const [hour, duration] of [[6, 4], [7, 5], [8, 30], [9, 42]]) {
    let state = Model.startFocus(Model.DEFAULT_STATE, settings, at(9, hour));
    if (duration > 30) {
      const transition = Model.tick(state, settings, state.endsAt);
      assert.equal(transition.loggedSession, null, 'overtime entry must not log prematurely');
      state = transition.state;
    }
    const result = Model.finish(state, settings, at(9, hour) + duration * 60);
    if (result.loggedSession) entries.push(result.loggedSession);
    assert.equal(Model.finish(result.state, settings, at(9, hour) + duration * 60).loggedSession, null);
  }
  assert.deepEqual(entries.map(e => e.minutes), [5, 30, 42]);
  assert.deepEqual(entries.map(e => !!e.partial), [true, false, false]);
  assert.deepEqual(Model.bucketHeatmap(entries, 5, anchor).counts, [3, 0, 0, 0, 0, 0, 0]);
});

for (const count of [7, 8, 12, 20, 100]) {
  test(`${count} real finishes persist through Panel.recordLoggedSession and reach the same daily bucket`, () => {
    const settings = Model.normalizeSettings({ focusMinutes: 5, minLoggedMinutes: 5 });
    const root = { settings, logEntries: [], logRecords: [], pendingSavedSession: null, logText: '', heatmapCounts: [], logTxReadResult: null, logTxWriteResult: null };
    const writes = [];
    let diskText = '';
    const logTxFile = {
      reload() {},
      text() { root.logTxReadResult = { ok: true, text: diskText, error: null }; return diskText; },
      setText(text) { diskText = text; writes.push(text); root.logTxWriteResult = { ok: true, error: null }; }
    };
    // Fix only the implicit week clock; all bucketing and persistence logic is real.
    const clockModel = { ...Model, bucketHeatmap: (entries, min) => Model.bucketHeatmap(entries, min, anchor) };
    const context = vm.createContext({ root, Model: clockModel, console: { warn() {}, log() {} }, logTxFile });
    for (const fn of ['isFileNotFoundError', 'publishLogText', 'runLogTransaction', 'recordLoggedSession']) {
      vm.runInContext(panelFunction(fn), context);
    }
    let state = Model.DEFAULT_STATE;
    for (let i = 0; i < count; i++) {
      const start = at(9, 1) + i * 6 * 60;
      state = Model.startFocus(state, settings, start);
      const result = Model.finish(state, settings, start + 5 * 60);
      assert.ok(result.loggedSession);
      context.recordLoggedSession(result.loggedSession);
      state = result.state;
      assert.equal(root.heatmapCounts[0], i + 1);
    }
    context.recordLoggedSession(null);
    const persisted = root.logText.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(root.logEntries.length, count);
    assert.equal(writes.length, count);
    assert.equal(persisted.length, count);
    assert.deepEqual(persisted, Array.from(root.logEntries));
    assert.equal(new Set(persisted.map(entry => entry.t)).size, count);
    assert.deepEqual(root.heatmapCounts, [count, 0, 0, 0, 0, 0, 0]);
    assert.equal(root.pendingSavedSession.t, persisted.at(-1).t);
    assert.deepEqual(Model.bucketHeatmap(persisted, 5, anchor).counts, root.heatmapCounts);
  });
}
