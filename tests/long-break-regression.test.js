import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import * as Model from '../Model.js';

// No clocks, files or UI: advance the real model through complete focus/break
// cycles, including serialized-state reloads. Also executed by Qt below.
function runCycle(model, settings, count, overtimeMinutes) {
  var state = model.normalizeState({});
  // A weekday morning in local time, so every cycle stays within one day.
  var now = Math.floor(new Date(2026, 10, 10, 8, 0).getTime() / 1000);
  var report = { phases: [], seconds: [], minutes: [], sessions: [], afterBreak: [] };
  for (var i = 0; i < count; i++) {
    if (state.phase !== 'focus') state = model.startFocus(state, settings, now);
    now = state.endsAt;
    state = model.tick(state, settings, now).state;
    if (state.phase === 'overtime') {
      now += (overtimeMinutes || 0) * 60;
      state = model.finish(state, settings, now).state;
    } else if (state.phase === 'ready') {
      state = model.startBreak(state, settings, now);
    }
    report.phases.push(state.phase);
    report.seconds.push(state.endsAt - now);
    report.minutes.push(state.focusMinutesSinceLongBreak);
    report.sessions.push(state.sessionsSinceLongBreak);
    now = state.endsAt;
    state = model.tick(state, settings, now).state;
    report.afterBreak.push(state.phase);
    state = model.normalizeState(JSON.parse(JSON.stringify(state)));
  }
  return report;
}

const cases = [];
for (const mode of ['minutes', 'sessions']) {
  for (const endOfFocus of ['overtime', 'ready', 'auto']) {
    for (const breakEndMode of ['wait', 'auto']) {
      const byMinutes = mode === 'minutes';
      const settings = Model.normalizeSettings({
        focusMinutes: 30, shortBreakMinutes: 10, longBreakMinutes: 15,
        longBreakTriggerMode: mode, longBreakAfterMinutes: 90,
        longBreakAfterSessions: 4, endOfFocus, breakEndMode
      });
      const phases = byMinutes
        ? ['shortBreak', 'shortBreak', 'longBreak', 'shortBreak', 'shortBreak', 'longBreak']
        : ['shortBreak', 'shortBreak', 'shortBreak', 'longBreak', 'shortBreak', 'shortBreak', 'shortBreak', 'longBreak'];
      const expected = {
        phases,
        seconds: phases.map(p => p === 'longBreak' ? 900 : 600),
        minutes: byMinutes ? [30, 60, 0, 30, 60, 0] : [30, 60, 90, 0, 30, 60, 90, 0],
        sessions: byMinutes ? [1, 2, 0, 1, 2, 0] : [1, 2, 3, 0, 1, 2, 3, 0],
        afterBreak: phases.map(() => breakEndMode === 'auto' ? 'focus' : 'idle')
      };
      const name = `${mode}/${endOfFocus}/${breakEndMode}`;
      cases.push({ name, settings, expected });
      test(`long-break cadence survives two full cycles and reloads: ${name}`, () => {
        assert.deepEqual(runCycle(Model, settings, phases.length, 0), expected);
      });
    }
  }
}

test('minutes threshold uses >= and ignores the sessions threshold', () => {
  const settings = { longBreakTriggerMode: 'minutes', longBreakAfterMinutes: 90, longBreakAfterSessions: 4 };
  for (const minutes of [89, 90, 91]) {
    const state = Model.startBreak({ focusMinutesSinceLongBreak: minutes, sessionsSinceLongBreak: 100 }, settings, 1000);
    assert.equal(state.phase, minutes < 90 ? 'shortBreak' : 'longBreak');
  }
});

test('sessions threshold uses >= and ignores the minutes threshold', () => {
  const settings = { longBreakTriggerMode: 'sessions', longBreakAfterMinutes: 90, longBreakAfterSessions: 4 };
  for (const sessions of [3, 4, 5]) {
    const state = Model.startBreak({ focusMinutesSinceLongBreak: 1000, sessionsSinceLongBreak: sessions }, settings, 1000);
    assert.equal(state.phase, sessions < 4 ? 'shortBreak' : 'longBreak');
  }
});

test('completed overtime contributes focus minutes to the long-break threshold', () => {
  const settings = Model.normalizeSettings({ endOfFocus: 'overtime', longBreakAfterMinutes: 90 });
  const report = runCycle(Model, settings, 2, 15);
  assert.deepEqual(report.phases, ['shortBreak', 'longBreak']);
  assert.deepEqual(report.minutes, [45, 0]);
  assert.deepEqual(report.sessions, [1, 0]);
});

test('the same long-break cycles execute in the real Qt JavaScript engine', {
  skip: spawnSync('qs', ['--version']).error ? 'Quickshell is not installed' : false
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'focus-long-break-qt-'));
  try {
    copyFileSync(new URL('../Model.js', import.meta.url), join(dir, 'Model.js'));
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
import "Model.js" as Model
ShellRoot {
  ${runCycle.toString()}
  Component.onCompleted: {
    var cases = ${JSON.stringify(cases)}
    var failures = []
    for (var i = 0; i < cases.length; i++) {
      var c = cases[i]
      var actual = runCycle(Model, c.settings, c.expected.phases.length, 0)
      if (JSON.stringify(actual) !== JSON.stringify(c.expected)) failures.push(c.name)
    }
    console.log(failures.length ? "QT_BREAK_FAIL " + failures.join(",") : "QT_BREAK_OK " + cases.length + " scenarios")
    Qt.callLater(Qt.quit)
  }
}
`);
    const result = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8', timeout: 5000,
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic' })
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    assert.match(output, /QT_BREAK_OK 12 scenarios/, output);
    assert.doesNotMatch(output, /QT_BREAK_FAIL|ReferenceError|TypeError|Failed to load/, output);
    t.diagnostic('Qt engine: 12 long-break scenarios passed without opening a window');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
