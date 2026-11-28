import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as Model from '../Model.js';
import * as Effects from '../Effects.js';
import * as Copy from '../copy.js';
import { loadCoordinator } from './support/coordinator.js';
const { shouldNudge } = Model;

// Exercise the actual QML scheduling functions, not a second implementation.
const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function qmlFunction(name) {
  const start = panel.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  const end = panel.indexOf('\n    }', start);
  return panel.slice(start, end + 6);
}
function runtime(overrides = {}) {
  const events = [];
  let now = 20000;
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE),
    settings: Model.normalizeSettings(Object.assign({ nudgeGapMinutes: 45 }, overrides)),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: [], stateLoaded: true, atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, bootSeeded: false,
    persistState() { events.push('persist'); },
    pauseSpotify() { events.push('pause'); }
  };
  const context = vm.createContext({
    root, Coordinator: loadCoordinator(), Model, Effects, Copy, console,
    Date: { now: () => now * 1000 },
    persistState: root.persistState,
    recordLoggedSession() { throw new Error('unexpected session'); },
    executeEffects() { throw new Error('unexpected transition'); },
    sendNotification() { events.push('notification'); },
    playChime() { events.push('chime'); }
  });
  for (const name of ['sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification', 'seedNudgeOnBoot', 'transitionToState', 'updateClock']) {
    vm.runInContext(qmlFunction(name), context);
    root[name] = context[name];
  }
  return { root, events, at(t) { now = t; root.updateClock(); } };
}

test('the reminder still appears with Spotify pause disabled, independently of break playback', () => {
  for (const pauseSpotifyOnNudge of [false, true]) {
    for (const pauseSpotifyOnFocusEnd of [false, true]) {
      const r = runtime({ pauseSpotifyOnNudge, pauseSpotifyOnFocusEnd, chime: false });
      r.root.seedNudgeOnBoot();
      // Exercise normalization after a save/reload, not just the raw gate.
      r.root.settings = Model.normalizeSettings(JSON.parse(JSON.stringify(r.root.settings)));
      r.events.length = 0;
      r.at(22700);
      assert.deepEqual(r.events, pauseSpotifyOnNudge ? ['persist', 'notification', 'pause'] : ['persist', 'notification'],
        JSON.stringify({ pauseSpotifyOnNudge, pauseSpotifyOnFocusEnd }));
    }
  }
});

test('a deferred focus suggestion uses the current Spotify preference at delivery', () => {
  const r = runtime();
  r.root.seedNudgeOnBoot();
  r.root.atBreakpoint = false;
  r.events.length = 0;
  r.at(22700);
  assert.deepEqual(r.events, []);
  r.root.settings = Model.normalizeSettings(Object.assign({}, r.root.settings, { pauseSpotifyOnNudge: false }));
  r.root.atBreakpoint = true;
  r.at(22701);
  assert.deepEqual(r.events, ['persist', 'notification', 'chime']);
});

test('restarting the shell preserves an existing reminder deadline', () => {
  const r = runtime();
  r.root.timerState.lastNudgedAt = 18000;
  r.root.seedNudgeOnBoot();
  assert.equal(r.root.timerState.lastNudgedAt, 18000);
  r.events.length = 0;
  r.at(20699);
  assert.deepEqual(r.events, []);
  r.at(20700);
  assert.deepEqual(r.events, ['persist', 'notification', 'chime', 'pause']);
});

test('restart guard postpones the work reminder by one gap, not forever', () => {
  const state = { phase: 'idle', lastNudgedAt: 20000 };
  const settings = { nudge: true, nudgeGapMinutes: 45 };
  assert.equal(shouldNudge(state, settings, 22699, 1000, state.lastNudgedAt), false);
  assert.equal(shouldNudge(state, settings, 22700, 1000, state.lastNudgedAt), true);
});

test('fresh install emits notification and sound after the boot cooldown', () => {
  const r = runtime();
  r.root.seedNudgeOnBoot();
  r.events.length = 0;
  r.at(22699);
  assert.deepEqual(r.events, []);
  r.at(22700);
  assert.deepEqual(r.events, ['persist', 'notification', 'chime', 'pause']);
  r.events.length = 0;
  r.at(22701);
  assert.deepEqual(r.events, []);
});

test('idle reminder repeats only after another complete interval', () => {
  const r = runtime();
  r.root.seedNudgeOnBoot();
  r.at(22700);
  r.events.length = 0;
  r.at(25399);
  assert.deepEqual(r.events, []);
  r.at(25400);
  assert.deepEqual(r.events, ['persist', 'notification', 'chime', 'pause']);
});

test('disabled reminders and active sessions stay silent', () => {
  const r = runtime();
  r.root.seedNudgeOnBoot();
  r.events.length = 0;
  r.root.settings.nudge = false;
  r.at(23000);
  assert.deepEqual(r.events, []);
  r.root.settings.nudge = true;
  r.root.timerState = Object.assign({}, r.root.timerState, {
    phase: 'focus', startedAt: 22000, endsAt: 30000
  });
  r.at(23000);
  assert.deepEqual(r.events, []);
});

