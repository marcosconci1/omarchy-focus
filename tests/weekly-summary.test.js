import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { weeklySummary } from '../Model.js';

const modelPath = fileURLToPath(new URL('../Model.js', import.meta.url));

// Isolate local-calendar fixtures from the runner's timezone.
function inTimezone(timezone, probe, data = null) {
  const source = `
    const assert = require('node:assert/strict');
    const Model = require(${JSON.stringify(modelPath)});
    const at = (year, month, day, hour = 0, minute = 0, second = 0) =>
      new Date(year, month - 1, day, hour, minute, second).getTime() / 1000;
    (${probe.toString()})(${JSON.stringify(data)});
  `;
  const result = spawnSync(process.execPath, ['--input-type=commonjs', '-e', source], {
    env: { ...process.env, TZ: timezone },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${timezone}:\n${result.stderr || result.stdout}`);
}

test('exact uncapped counts sum actual minutes, including qualifying partial sessions', () => {
  inTimezone('America/New_York', () => {
    const counts = [0, 1, 8, 12, 20, 100, 1];
    const entries = [];
    const minutes = counts.map((count, day) => {
      let sum = 0;
      for (let n = 0; n < count; n++) {
        const value = 5 + n * 0.5;
        entries.push(Object.freeze({ t: at(2026, 11, 2 + day, 12, n % 60), minutes: value, partial: n % 2 === 0 }));
        sum += value;
      }
      entries.push(Object.freeze({ t: at(2026, 11, 2 + day, 12), minutes: 4.999, partial: true }));
      return sum;
    });
    Object.freeze(entries);
    const before = JSON.stringify(entries);
    const result = Model.weeklySummary(entries, 5, at(2026, 11, 8, 23, 59, 59));
    assert.deepEqual(result.days.map(day => day.count), counts);
    assert.deepEqual(result.days.map(day => day.minutes), minutes);
    assert.equal(result.totalSessions, counts.reduce((sum, count) => sum + count, 0));
    assert.equal(result.totalMinutes, minutes.reduce((sum, value) => sum + value, 0));
    assert.equal(result.maxCount, 100);
    assert.deepEqual(Model.weeklySummary(entries.slice().reverse(), 5, at(2026, 11, 8, 23, 59, 59)), result);
    assert.equal(JSON.stringify(entries), before);
  });
});

test('zero threshold accepts zero minutes but rejects malformed, nonfinite and negative records', () => {
  inTimezone('UTC', () => {
    const t = at(2026, 11, 2, 12);
    const entries = [
      { t, minutes: 0, partial: true }, { t, minutes: 5 },
      null, undefined, false, 42, 'entry', {}, [],
      { t }, { minutes: 30 }, { t: String(t), minutes: 30 },
      { t, minutes: '30' }, { t, minutes: null },
      ...[NaN, Infinity, -Infinity, -1].map(minutes => ({ t, minutes })),
      ...[NaN, Infinity, -Infinity, -1, 1e20].map(t => ({ t, minutes: 30 }))
    ];
    const result = Model.weeklySummary(entries, 0, t);
    assert.equal(result.totalSessions, 2);
    assert.equal(result.totalMinutes, 5);
    assert.equal(result.days[0].count, 2);
    assert.equal(result.maxCount, 2);
    assert.deepEqual(Model.weeklySummary(entries, undefined, t), result);

    // At the epoch, negative timestamps still fall inside the calendar week.
    const epoch = Model.weeklySummary([{ t: -1, minutes: 30 }, { t: 0, minutes: 0 }], 0, 0);
    assert.equal(epoch.weekStart, at(1969, 12, 29));
    assert.equal(epoch.todayIndex, 3);
    assert.equal(epoch.totalSessions, 1);
    assert.equal(epoch.totalMinutes, 0);
  });
});

test('fractional minute thresholds are inclusive for full and partial records', () => {
  inTimezone('UTC', () => {
    const t = at(2026, 11, 2, 12);
    const entries = [
      { t, minutes: 7.499, partial: true },
      { t, minutes: 7.5, partial: true },
      { t, minutes: 7.5 },
      { t, minutes: 10.25 }
    ];
    const result = Model.weeklySummary(entries, 7.5, t);
    assert.equal(result.totalSessions, 3);
    assert.equal(result.totalMinutes, 25.25);
    assert.equal(result.days[0].minutes, 25.25);
  });
});

for (const fixture of [
  { name: 'spring-forward', monday: [2026, 3, 2], sundayHours: 23 },
  { name: 'fall-back', monday: [2026, 10, 26], sundayHours: 25 }
]) {
  test(`New York ${fixture.name}: local midnights and late Sunday survive DST`, () => {
    inTimezone('America/New_York', ({ monday, sundayHours }) => {
      const local = (day, hour = 0, minute = 0, second = 0) =>
        at(monday[0], monday[1], monday[2] + day, hour, minute, second);
      assert.equal((local(7) - local(6)) / 3600, sundayHours, 'fixture crosses DST');
      const late = Model.weeklySummary([
        { t: local(-1, 23, 59, 59), minutes: 99 },
        { t: local(6, 23, 30), minutes: 12, partial: true },
        { t: local(7), minutes: 99 },
        { t: local(7, 0, 30), minutes: 99 }
      ], 5, local(6));
      assert.equal(late.weekStart, local(0));
      assert.equal(late.todayIndex, 6);
      assert.equal(late.totalSessions, 1);
      assert.equal(late.totalMinutes, 12);
      assert.deepEqual(late.days.map(day => day.count), [0, 0, 0, 0, 0, 0, 1]);
      for (let index = 0; index < 7; index++) {
        const date = new Date(local(index) * 1000);
        assert.equal(late.days[index].startAt, local(index));
        assert.equal(late.days[index].dayOfMonth, date.getDate());
        assert.equal(late.days[index].monthIndex, date.getMonth());
        assert.equal(late.days[index].dateKey,
          `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
      }
      for (let boundary = 0; boundary <= 7; boundary++) {
        for (const delta of [-1, 0, 1]) {
          const expected = Array(7).fill(0);
          const index = delta < 0 ? boundary - 1 : boundary;
          if (index >= 0 && index < 7) expected[index] = 1;
          const result = Model.weeklySummary([{ t: local(boundary) + delta, minutes: 5 }], 5, local(6));
          assert.deepEqual(result.days.map(day => day.count), expected,
            `midnight ${boundary}, delta ${delta}`);
          assert.equal(result.totalMinutes, expected.reduce((sum, count) => sum + count * 5, 0));
        }
      }
    }, fixture);
  });
}

test('weeklySummary is available as a Node export and a module-free QML-style function', () => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(modelPath, 'utf8'), context, { filename: modelPath });
  assert.equal(typeof weeklySummary, 'function');
  assert.equal(typeof context.weeklySummary, 'function');
  const now = new Date(2026, 10, 12).getTime() / 1000;
  const entries = [{ t: now, minutes: 12, partial: true }];
  assert.deepEqual(JSON.parse(JSON.stringify(context.weeklySummary(entries, 5, now))),
    weeklySummary(entries, 5, now));
});

for (const timezone of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
  test(`${timezone}: cached day-start clock includes all of today but no future calendar days`, () => {
    inTimezone(timezone, () => {
      const entries = [{ t: at(2026, 12, 27, 23, 59, 59), minutes: 99 }];
      for (let day = 0; day <= 7; day++) {
        entries.push({ t: at(2026, 12, 28 + day), minutes: 5 });
        entries.push({ t: at(2026, 12, 28 + day, 23, 59, 59), minutes: 7.5, partial: true });
      }
      for (let today = 0; today < 7; today++) {
        const result = Model.weeklySummary(entries, 5, at(2026, 12, 28 + today));
        assert.equal(result.weekStart, at(2026, 12, 28));
        assert.equal(result.todayIndex, today);
        assert.deepEqual(result.days.map(day => day.isFuture), result.days.map((_, i) => i > today));
        assert.deepEqual(result.days.map(day => day.count), result.days.map((_, i) => i <= today ? 2 : 0));
        assert.equal(result.totalSessions, (today + 1) * 2);
        assert.equal(result.totalMinutes, (today + 1) * 12.5);
      }
      const nextMonday = Model.weeklySummary(entries, 5, at(2027, 1, 4));
      assert.equal(nextMonday.weekStart, at(2027, 1, 4));
      assert.equal(nextMonday.todayIndex, 0);
      assert.deepEqual(nextMonday.days.map(day => day.count), [2, 0, 0, 0, 0, 0, 0]);
      assert.equal(nextMonday.totalMinutes, 12.5);
    });
  });

  test(`${timezone}: empty history has seven local dates across the year boundary`, () => {
    inTimezone(timezone, () => {
      const now = at(2027, 1, 1, 12);
      const expected = {
        weekStart: at(2026, 12, 28),
        todayIndex: 4,
        days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, index) => ({
          index,
          label,
          dateKey: index < 4 ? `2026-12-${28 + index}` : `2027-01-0${index - 3}`,
          dayOfMonth: index < 4 ? 28 + index : index - 3,
          monthIndex: index < 4 ? 11 : 0,
          startAt: at(2026, 12, 28 + index),
          isFuture: index > 4,
          count: 0,
          minutes: 0
        })),
        totalSessions: 0,
        totalMinutes: 0,
        maxCount: 1
      };
      for (const entries of [[], undefined, null, {}, 'not history']) {
        assert.deepEqual(Model.weeklySummary(entries, 5, now), expected);
      }
      assert.deepEqual(Model.weeklySummary([], 5, now * 1000), expected);
    });
  });
}
