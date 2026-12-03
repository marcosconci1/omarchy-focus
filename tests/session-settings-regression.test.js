import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as Model from '../Model.js';
import * as Effects from '../Effects.js';
import * as Copy from '../copy.js';
import { loadCoordinator } from './support/coordinator.js';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function qmlFunction(name) {
  const start = panel.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  const end = panel.indexOf('\n    }', start);
  return panel.slice(start, end + 6);
}
function runtime(state, settings, time = 1600) {
  const logs = [];
  const writes = [];
  const playback = [];
  const pauseSpotify = () => playback.push('pause');
  const resumeSpotify = () => playback.push('resume');
  let now = time;
  const root = {
    timerState: state,
    settings: Model.normalizeSettings(Object.assign({ nudge: false, chime: false, confetti: false }, settings)),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    stateLoaded: true, atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, bootSeeded: true,
    logEntries: [],
    pauseSpotify
  };
  const context = vm.createContext({ root, Coordinator: loadCoordinator(), Model, Effects, Copy, console,
    Date: { now: () => now * 1000 },
    stateFile: { setText(text) { writes.push(JSON.parse(text)); } },
    recordLoggedSession(entry) { logs.push(entry); },
    pauseSpotify, resumeSpotify, sendNotification() {}, setSystemDnd() {},
    persistSettings() {}, playChime() {}, playChimeTimes() {},
    confettiOverlay: { trigger() {} }
  });
  for (const name of ['sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification', 'transitionToState', 'startOrPause', 'updateClock',
    'updateSetting', 'applyLiveDuration', 'applyStateText', 'finalizeExpiredOnBoot', 'seedNudgeOnBoot',
    'persistState', 'executeEffects', 'handleCommand']) {
    vm.runInContext(qmlFunction(name), context);
    root[name] = context[name];
  }
  return { root, logs, writes, playback, at(t) { now = t; } };
}

test('a saved Spotify pause survives reload and is consumed by the next focus', () => {
  const settings = { focusMinutes: 1, shortBreakMinutes: 1, endOfFocus: 'auto', breakEndMode: 'auto' };
  const panel = runtime(Model.startFocus(Model.DEFAULT_STATE, settings, 1000), settings, 1060);
  panel.root.updateClock();
  assert.deepEqual(panel.playback, ['pause']);
  const saved = panel.writes.at(-1);
  assert.equal(saved.phase, 'shortBreak');
  assert.equal(saved.spotifyPausedByUs, true);

  const other = runtime(Model.DEFAULT_STATE, settings, 1060);
  other.root.stateLoaded = false;
  other.root.applyStateText(JSON.stringify(saved));
  assert.equal(other.root.effectsState.spotifyPausedByUs, true);

  panel.root.applyStateText(JSON.stringify(saved));
  panel.at(1120);
  panel.root.updateClock();
  panel.root.updateClock();
  assert.equal(panel.root.timerState.phase, 'focus');
  assert.deepEqual(panel.playback, ['pause', 'resume']);
  assert.equal(panel.writes.at(-1).spotifyPausedByUs, false);
});

test('an overtime reminder saves the Spotify pause and snoozing clears it', () => {
  const settings = { focusMinutes: 1, overtimeReminderMinutes: 1 };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const overtime = Model.tick(start, settings, 1060).state;
  const panel = runtime(overtime, settings, 1120);
  panel.root.updateClock();
  assert.deepEqual(panel.playback, ['pause']);
  const paused = panel.writes.at(-1);
  assert.equal(paused.spotifyPausedByUs, true);
  assert.equal(paused.lastEffectKey, undefined);

  const other = runtime(Model.DEFAULT_STATE, settings, 1120);
  other.root.applyStateText(JSON.stringify(paused));
  assert.equal(other.root.effectsState.spotifyPausedByUs, true);
  other.root.handleCommand('snooze', 1120, start.startedAt);
  assert.deepEqual(other.playback, ['resume']);
  const snoozed = other.writes.at(-1);
  assert.equal(snoozed.spotifyPausedByUs, false);
  assert.equal(snoozed.lastEffectKey, undefined);

  panel.root.applyStateText(JSON.stringify(snoozed));
  assert.equal(panel.root.effectsState.spotifyPausedByUs, false);
});

test('older state files preserve a local Spotify pause and default to false on a fresh panel', () => {
  const saved = JSON.stringify({ phase: 'overtime', lastEffectKey: 'focus->overtime:1060' });
  const local = runtime(Model.DEFAULT_STATE, {});
  local.root.effectsState = { ...Effects.DEFAULT_EFFECTS_STATE, spotifyPausedByUs: true };
  local.root.applyStateText(saved);
  assert.equal(local.root.effectsState.spotifyPausedByUs, true);
  assert.equal(local.root.effectsState.lastHandledKey, 'focus->overtime:1060');
  assert.equal(local.root.effectsState.dndActive, true);

  const fresh = runtime(Model.DEFAULT_STATE, {});
  fresh.root.applyStateText(saved);
  assert.equal(fresh.root.effectsState.spotifyPausedByUs, false);
});

test('turning Allow pause off during focus makes the primary action finish and save it', () => {
  const r = runtime(Model.startFocus(Model.DEFAULT_STATE, { focusMinutes: 30 }, 1000), {});
  r.root.updateSetting('allowPause', false);
  r.root.startOrPause();
  assert.equal(r.root.timerState.phase, 'shortBreak');
  assert.equal(r.logs.length, 1);
  assert.equal(r.logs[0].minutes, 10);
  assert.equal(r.logs[0].partial, true);
});

test('shortening a running focus then reloading shared state enters overtime, not crash recovery', () => {
  const r = runtime(Model.startFocus(Model.DEFAULT_STATE, { focusMinutes: 30 }, 1000), {});
  r.root.updateSetting('focusMinutes', 5);
  const saved = JSON.stringify(r.root.timerState);
  r.root.applyStateText(saved);
  assert.equal(r.root.timerState.phase, 'overtime');
  assert.equal(r.root.timerState.startedAt, 1000);
  assert.equal(r.root.timerState.overtimeSince, 1300);
  r.root.startOrPause();
  assert.equal(r.root.timerState.phase, 'shortBreak');
  assert.equal(r.logs.length, 1);
  assert.equal(r.logs[0].minutes, 10);
});

test('changing focus duration during overtime does not rewrite completed work when finishing', () => {
  const started = Model.startFocus(Model.DEFAULT_STATE, { focusMinutes: 30 }, 1000);
  const overtime = Model.tick(started, { focusMinutes: 30 }, 2800).state;
  const r = runtime(overtime, {}, 2860);
  r.root.updateSetting('focusMinutes', 60);
  r.root.startOrPause();
  assert.equal(r.logs.length, 1);
  assert.equal(r.logs[0].minutes, 31);
  assert.equal(r.root.timerState.phase, 'shortBreak');
});

test('editing a paused focus duration updates and persists remaining time', () => {
  let state = Model.startFocus(Model.DEFAULT_STATE, { focusMinutes: 30 }, 1000);
  state = Model.pause(state, 1600, { allowPause: true });
  const r = runtime(state, {}, 1700);
  r.root.updateSetting('focusMinutes', 35);
  assert.equal(r.root.timerState.pausedRemaining, 1500);
  assert.equal(r.writes.at(-1).pausedRemaining, 1500);
});

test('restoring a paused focus duration after shrinking below elapsed preserves remaining time on resume', () => {
  let state = Model.startFocus(Model.DEFAULT_STATE, { focusMinutes: 30 }, 1000);
  state = Model.pause(state, 1000 + 10 * 60, { allowPause: true });
  const originalRemaining = state.pausedRemaining;
  const originalEndsAt = state.endsAt;
  const r = runtime(state, {}, 1700);

  r.root.updateSetting('focusMinutes', 5);
  assert.equal(r.root.timerState.pausedRemaining, 0);
  assert.equal(r.root.timerState.endsAt, 1000 + 5 * 60);
  r.root.updateSetting('focusMinutes', 30);
  assert.equal(r.root.timerState.endsAt, originalEndsAt);
  assert.equal(r.root.timerState.pausedRemaining, 20 * 60);
  assert.equal(r.root.timerState.pausedRemaining, originalRemaining);
  assert.equal(r.writes.at(-1).pausedRemaining, originalRemaining);

  r.at(2200);
  r.root.startOrPause();
  assert.equal(r.root.timerState.pausedAt, null);
  assert.equal(r.root.timerState.endsAt, 2200 + originalRemaining);
  assert.equal(r.root.remainingSeconds, originalRemaining);
  assert.equal(r.root.timerState.phase, 'focus');
});

test('editing after resume preserves time already spent paused', () => {
  let state = Model.startFocus(Model.DEFAULT_STATE, { focusMinutes: 30 }, 1000);
  state = Model.pause(state, 1600, { allowPause: true });
  state = Model.resume(state, 2200);
  const r = runtime(state, {}, 2300);
  r.root.updateSetting('focusMinutes', 35);
  assert.equal(r.root.timerState.endsAt, 3700);
});

test('finishing a resumed focus excludes paused time from the saved minutes', () => {
  let state = Model.startFocus(Model.DEFAULT_STATE, { focusMinutes: 30 }, 1000);
  state = Model.pause(state, 1600, { allowPause: true });
  state = Model.resume(state, 2200);
  const r = runtime(state, { allowPause: false }, 2800);
  r.root.startOrPause();
  assert.equal(r.logs.length, 1);
  assert.equal(r.logs[0].minutes, 20);
  assert.equal(r.root.timerState.phase, 'shortBreak');
});

