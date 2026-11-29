import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import * as Model from '../Model.js';

// Local wall-clock seconds, independent of the machine's timezone.
const at = (day, hour, minute = 0) => Math.floor(new Date(2026, 10, day, hour, minute).getTime() / 1000);
const settings = Model.normalizeSettings({
  focusMinutes: 30, shortBreakMinutes: 10, longBreakMinutes: 15,
  longBreakTriggerMode: 'minutes', longBreakAfterMinutes: 90, endOfFocus: 'auto'
});

// Start a focus at `start`, let it reach zero and return the break it begins.
function session(state, start) {
  const focus = Model.startFocus(state, settings, start);
  return Model.tick(focus, settings, focus.endsAt).state;
}

test('the long-break count starts over on a new day', () => {
  let state = Model.normalizeState({});
  state = session(state, at(9, 20));
  state = session(state, at(9, 21));
  assert.equal(state.phase, 'shortBreak');
  assert.equal(state.focusMinutesSinceLongBreak, 60);
  assert.equal(state.sessionsSinceLongBreak, 2);

  // Yesterday's 60 minutes must not turn today's first session into a long break.
  state = Model.normalizeState(JSON.parse(JSON.stringify(state)));
  state = session(state, at(10, 9));
  assert.equal(state.phase, 'shortBreak');
  assert.equal(state.focusMinutesSinceLongBreak, 30);
  assert.equal(state.sessionsSinceLongBreak, 1);
});

test('sessions on the same day keep counting toward the long break', () => {
  let state = Model.normalizeState({});
  state = session(state, at(10, 9));
  state = session(state, at(10, 13));
  state = session(state, at(10, 18));
  assert.equal(state.phase, 'longBreak');
});

test('the sessions trigger mode also starts over each day', () => {
  const bySessions = Object.assign({}, settings, { longBreakTriggerMode: 'sessions', longBreakAfterSessions: 2 });
  let state = Model.startFocus(Model.normalizeState({}), bySessions, at(9, 22));
  state = Model.tick(state, bySessions, state.endsAt).state;
  assert.equal(state.sessionsSinceLongBreak, 1);
  state = Model.startFocus(state, bySessions, at(10, 9));
  state = Model.tick(state, bySessions, state.endsAt).state;
  assert.equal(state.phase, 'shortBreak');
  assert.equal(state.sessionsSinceLongBreak, 1);
});

test('a focus that crosses midnight still counts once, then the new day starts over', () => {
  let state = session(Model.normalizeState({}), at(9, 23, 50));
  assert.equal(state.focusMinutesSinceLongBreak, 30);
  state = session(state, at(10, 0, 30));
  assert.equal(state.focusMinutesSinceLongBreak, 30);
  assert.equal(state.sessionsSinceLongBreak, 1);
});

test('counters saved by older versions are dated from the last focus', () => {
  const legacy = { phase: 'idle', focusMinutesSinceLongBreak: 60, sessionsSinceLongBreak: 2, lastFocusAt: at(6, 18) };
  const today = Model.tick(Model.startFocus(legacy, settings, at(10, 9)), settings, at(10, 9, 30)).state;
  assert.equal(today.phase, 'shortBreak');
  assert.equal(today.focusMinutesSinceLongBreak, 30);

  const sameDay = Object.assign({}, legacy, { lastFocusAt: at(10, 8) });
  const later = Model.tick(Model.startFocus(sameDay, settings, at(10, 9)), settings, at(10, 9, 30)).state;
  assert.equal(later.phase, 'longBreak');
});

test('legacy counters reset when an automatic break completion starts focus on a new day', () => {
  const s = Object.assign({}, settings, { breakEndMode: 'auto' });
  const legacy = { phase: 'shortBreak', startedAt: at(9, 23, 50), endsAt: at(10, 9),
    focusMinutesSinceLongBreak: 60, sessionsSinceLongBreak: 2, lastFocusAt: at(9, 23, 20) };
  const focus = Model.tick(legacy, s, legacy.endsAt).state;
  assert.equal(focus.phase, 'focus');
  assert.equal(focus.focusMinutesSinceLongBreak, 0);
  assert.equal(focus.sessionsSinceLongBreak, 0);
  assert.equal(focus.longBreakCycleDay, Model.localDayKey(legacy.endsAt));
  const completed = Model.tick(focus, s, focus.endsAt).state;
  assert.equal(completed.phase, 'shortBreak');
  assert.equal(completed.focusMinutesSinceLongBreak, 30);
});

test('legacy paused-break counters retain their date through reload and next-day resume', () => {
  const s = Object.assign({}, settings, { breakEndMode: 'auto' });
  const legacy = { phase: 'shortBreak', startedAt: at(9, 23, 50), endsAt: at(10, 0),
    focusMinutesSinceLongBreak: 60, sessionsSinceLongBreak: 2, lastFocusAt: at(9, 23, 20) };
  const paused = Model.pause(legacy, s, at(9, 23, 55));
  const reloaded = Model.normalizeState(JSON.parse(JSON.stringify(paused)));
  const resumed = Model.resume(reloaded, at(10, 9));
  assert.equal(resumed.phase, 'shortBreak');
  assert.equal(resumed.focusMinutesSinceLongBreak, 60, 'resuming a break is not a new focus');
  const focus = Model.tick(resumed, s, resumed.endsAt).state;
  assert.equal(focus.focusMinutesSinceLongBreak, 0);
  assert.equal(focus.sessionsSinceLongBreak, 0);
  assert.equal(Model.tick(focus, s, focus.endsAt).state.phase, 'shortBreak');
});

test('the cycle day survives a state reload', () => {
  const state = Model.startFocus(Model.normalizeState({}), settings, at(10, 9));
  assert.equal(Model.normalizeState(JSON.parse(JSON.stringify(state))).longBreakCycleDay, state.longBreakCycleDay);
  assert.equal(typeof state.longBreakCycleDay, 'string');
});

test('the daily reset runs in the real Qt JavaScript engine', {
  skip: spawnSync('qs', ['--version']).error ? 'Quickshell is not installed' : false
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 'focus-daily-reset-qt-'));
  try {
    copyFileSync(new URL('../Model.js', import.meta.url), join(dir, 'Model.js'));
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
import "Model.js" as Model
ShellRoot {
  Component.onCompleted: {
    var s = ${JSON.stringify(settings)}
    var yesterday = Math.floor(new Date(2026, 10, 9, 21, 0).getTime() / 1000)
    var today = Math.floor(new Date(2026, 10, 10, 9, 0).getTime() / 1000)
    var st = { phase: "idle", focusMinutesSinceLongBreak: 30, sessionsSinceLongBreak: 1 }
    st = Model.startFocus(st, s, yesterday)
    st = Model.tick(st, s, st.endsAt).state
    var stale = st.phase
    st = Model.startFocus(st, s, today)
    st = Model.tick(st, s, st.endsAt).state
    console.log("QT_DAILY", stale, st.phase, st.focusMinutesSinceLongBreak)
    var autoSettings = Object.assign({}, s, {breakEndMode:"auto"})
    var legacy = {phase:"shortBreak",startedAt:yesterday,endsAt:today,
      focusMinutesSinceLongBreak:60,sessionsSinceLongBreak:2,lastFocusAt:yesterday}
    var fresh = Model.tick(legacy,autoSettings,today).state
    console.log("QT_LEGACY_AUTO",fresh.focusMinutesSinceLongBreak,Model.tick(fresh,autoSettings,fresh.endsAt).state.phase)
    legacy.endsAt = yesterday + 600
    var paused = Model.pause(legacy,autoSettings,yesterday+300)
    var resumed = Model.resume(Model.normalizeState(JSON.parse(JSON.stringify(paused))),today)
    fresh = Model.tick(resumed,autoSettings,resumed.endsAt).state
    console.log("QT_LEGACY_RESUME",resumed.focusMinutesSinceLongBreak,fresh.focusMinutesSinceLongBreak,Model.tick(fresh,autoSettings,fresh.endsAt).state.phase)
    Qt.callLater(Qt.quit)
  }
}
`);
    const result = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8', timeout: 8000,
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic' })
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    // 30 + 30 yesterday is a short break; today starts at 30, not 90.
    assert.match(output, /QT_DAILY shortBreak shortBreak 30/, output);
    assert.match(output, /QT_LEGACY_AUTO 0 shortBreak/, output);
    assert.match(output, /QT_LEGACY_RESUME 60 0 shortBreak/, output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
