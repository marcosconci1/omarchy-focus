import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const modelPath = fileURLToPath(new URL('../Model.js', import.meta.url));

// Each probe gets its own TZ before Node starts; never change the runner's TZ.
function inTimezone(timezone, probe, data = null) {
  const source = `
    const assert = require('node:assert/strict');
    const Model = require(${JSON.stringify(modelPath)});
    const at = (parts, hour = 0, minute = 0, second = 0) =>
      new Date(parts[0], parts[1] - 1, parts[2], hour, minute, second).getTime() / 1000;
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

test('New York retains late Sunday November 1, 2026 after the fall-back', () => {
  inTimezone('America/New_York', () => {
    const t = at([2026, 11, 1], 23, 30);
    assert.equal(new Date(t * 1000).getTimezoneOffset(), 300);
    const anchor = Model.getWeekStartAnchor(t);
    assert.equal(anchor, at([2026, 10, 26]));
    assert.deepEqual(Model.bucketHeatmap([{ t, minutes: 5 }], 5, anchor).counts,
      [0, 0, 0, 0, 0, 0, 1]);
  });
});

test('New York excludes early Monday March 9, 2026 from the spring-forward week', () => {
  inTimezone('America/New_York', () => {
    const t = at([2026, 3, 9], 0, 30);
    assert.equal(new Date(t * 1000).getTimezoneOffset(), 240);
    const anchor = Model.getWeekStartAnchor(at([2026, 3, 8], 12));
    assert.equal(anchor, at([2026, 3, 2]));
    assert.deepEqual(Model.bucketHeatmap([{ t, minutes: 5 }], 5, anchor).counts,
      [0, 0, 0, 0, 0, 0, 0]);
  });
});

const weeks = [
  { timezone: 'America/New_York', season: 'spring', monday: [2026, 3, 2], offsetChange: -60 },
  { timezone: 'America/New_York', season: 'fall', monday: [2026, 10, 26], offsetChange: 60 },
  { timezone: 'Europe/Berlin', season: 'spring', monday: [2026, 3, 23], offsetChange: -60 },
  { timezone: 'Europe/Berlin', season: 'fall', monday: [2026, 10, 19], offsetChange: 60 },
  { timezone: 'Australia/Lord_Howe', season: 'fall (30 minutes)', monday: [2026, 3, 30], offsetChange: 30 },
  { timezone: 'Australia/Lord_Howe', season: 'spring (30 minutes)', monday: [2026, 9, 28], offsetChange: -30 },
  { timezone: 'America/Sao_Paulo', season: 'March without DST', monday: [2026, 3, 2], offsetChange: 0 },
  { timezone: 'America/Sao_Paulo', season: 'November without DST', monday: [2026, 10, 26], offsetChange: 0 },
  { timezone: 'UTC', season: 'March without DST', monday: [2026, 3, 2], offsetChange: 0 },
  { timezone: 'UTC', season: 'November without DST', monday: [2026, 10, 26], offsetChange: 0 }
];

for (const week of weeks) {
  test(`${week.timezone} ${week.season}: adjacent local midnights stay half-open`, () => {
    inTimezone(week.timezone, ({ monday, offsetChange }) => {
      const local = (day, hour = 0, minute = 0, second = 0) =>
        at([monday[0], monday[1], monday[2] + day], hour, minute, second);
      const anchor = Model.getWeekStartAnchor(local(6, 12));
      assert.equal(anchor, local(0));
      assert.equal(new Date(local(7) * 1000).getTimezoneOffset() -
        new Date(anchor * 1000).getTimezoneOffset(), offsetChange, 'fixture crosses the expected DST change');
      for (let boundary = 0; boundary <= 7; boundary++) {
        for (const delta of [-1, 0, 1]) {
          const expected = Array(7).fill(0);
          const day = delta < 0 ? boundary - 1 : boundary;
          if (day >= 0 && day < 7) expected[day] = 1;
          const t = local(boundary) + delta;
          assert.deepEqual(Model.bucketHeatmap([{ t, minutes: 5 }], 5, anchor).counts,
            expected, `midnight ${boundary}, offset ${delta} second(s)`);
        }
      }
    }, week);
  });

  test(`${week.timezone} ${week.season}: seven independent counts, millisecond anchor, immutable logs`, () => {
    inTimezone(week.timezone, ({ monday }) => {
      const local = (day, hour = 0, minute = 0, second = 0) =>
        at([monday[0], monday[1], monday[2] + day], hour, minute, second);
      const anchor = Model.getWeekStartAnchor(local(3, 12));
      const expected = [1, 2, 3, 4, 5, 6, 7];
      const entries = [];
      for (let day = 0; day < 7; day++) {
        assert.equal(Model.getWeekStartAnchor(local(day, 23, 59, 59)), anchor);
        for (let n = 0; n < expected[day]; n++) {
          entries.push(Object.freeze({ t: local(day, 0, n), minutes: 5, partial: n === 0 }));
        }
        entries.push(Object.freeze({ t: local(day, 12), minutes: 4.999 }));
      }
      for (const t of [local(-1, 23, 59, 59), local(7), local(7, 0, 30), local(8, 12)]) {
        entries.push(Object.freeze({ t, minutes: 30 }));
      }
      Object.freeze(entries);
      const before = JSON.stringify(entries);
      const result = Model.bucketHeatmap(entries, 5, anchor);
      assert.deepEqual(result.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
      assert.deepEqual(result.counts, expected);
      assert.equal(result.counts.length, 7);
      assert.deepEqual(Model.bucketHeatmap(entries, 5, anchor * 1000).counts, expected);
      assert.deepEqual(Model.bucketHeatmap(entries.slice().reverse(), 5, anchor).counts, expected);
      assert.equal(JSON.stringify(entries), before);
      const next = Model.getWeekStartAnchor(local(7));
      assert.equal(next, local(7));
      assert.deepEqual(Model.bucketHeatmap(entries, 5, next).counts, [2, 1, 0, 0, 0, 0, 0]);
    }, week);
  });
}

for (const timezone of ['UTC', 'America/Sao_Paulo', 'America/New_York']) {
  test(`${timezone}: existing synthetic explicit anchor remains supported`, () => {
    inTimezone(timezone, () => {
      const anchor = 1000000;
      const entries = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(hour =>
        ({ t: anchor + hour * 3600, minutes: 25 }));
      entries.push({ t: anchor - 1, minutes: 25 });
      entries.push({ t: anchor + 4 * 86400 + 60, minutes: 25 });
      entries.push({ t: anchor + 7 * 86400, minutes: 25 });
      assert.deepEqual(Model.bucketHeatmap(entries, 5, anchor).counts, [9, 0, 0, 0, 1, 0, 0]);
    });
  });
}
