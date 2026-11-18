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
  return panel.slice(start, panel.indexOf('\n    }', start) + 6);
}
const EMOJI = /\p{Extended_Pictographic}/u;

test('overtime reminders lead with an emoji and say how long overtime has run', () => {
  for (const level of [1, 2, 3, 7]) {
    for (let pick = 0; pick < 4; pick++) {
      const n = Copy.getOvertimeReminder(level, level * 5, 30 + level * 5, pick);
      assert.match(n.title, new RegExp('^\\p{Extended_Pictographic}', 'u'), n.title);
      assert.ok(n.title.includes(`${level * 5} min`), n.title);
      assert.match(n.body, EMOJI, n.body);
      assert.doesNotMatch(n.title + n.body, /[{}]|undefined|NaN/, n.title + n.body);
      // Every variant says what Finish will save, so random picks never differ.
      assert.ok(n.body.includes(`${30 + level * 5} min`), n.body);
    }
  }
});

test('overtime reminders stay on screen; the last level waits to be dismissed', () => {
  for (const level of [1, 2]) {
    const n = Copy.getOvertimeReminder(level, level * 5, 40, 0);
    assert.equal(n.urgency, 'normal');
    assert.equal(n.expireMs, 30000);
  }
  for (const level of [3, 4, 14]) {
    const n = Copy.getOvertimeReminder(level, level * 5, 40, 0);
    assert.equal(n.urgency, 'critical');
    assert.equal(n.expireMs, 0);
  }
});

function harness(settings, state) {
  const commands = [];
  const pauses = [];
  let now = state.overtimeSince;
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE, state),
    settings: Model.normalizeSettings(settings),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: [], stateLoaded: true, atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, bootSeeded: true,
    chimeFilePath: '/plugin/assets/sounds/soft-focus-cue.wav',
    persistState() {},
    pauseSpotify() { pauses.push(now); }
  };
  const context = vm.createContext({
    root, Model, Effects, Copy, console: { warn() {}, log() {} }, Coordinator: loadCoordinator(),
    Date: { now: () => now * 1000 },
    persistState() {}, recordLoggedSession() {}, executeEffects() {},
    runShellCommand: command => commands.push(command)
  });
  context.toastProc = { command: [], get running() { return false }, set running(v) { if (v) context.runShellCommand(this.command[2]); } };
  for (const name of ['shellQuote', 'notificationActionArgs', 'sendNotification', 'sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification', 'chimePlaybackCommand', 'playChime', 'playChimeTimes', 'transitionToState', 'updateClock']) {
    vm.runInContext(qmlFunction(name), context);
  }
  root.transitionToState = context.transitionToState;
  return { commands, pauses, context, at(t) { now = t; context.updateClock(); } };
}

test('the real reminder path sends the rich, longer-lived notification and its cue', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5, chime: true, nudge: false };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const overtime = Model.tick(start, settings, 2800).state;
  const h = harness(settings, overtime);

  h.at(2800 + 5 * 60);
  const [first, firstCue] = h.commands;
  assert.match(first, /omarchy-notification-send -p --app-name 'omarchy-action' -u normal -t 30000 '⏳ 5 min of overtime' '/);
  assert.match(first, /notify-send -a 'omarchy-action' -u normal -t 30000 '⏳ 5 min of overtime'/);
  assert.match(firstCue, /--volume=100 /);

  h.commands.length = 0;
  h.at(2800 + 15 * 60);
  const [last, lastCue] = h.commands;
  assert.match(last, /omarchy-notification-send -p --app-name 'omarchy-action' -u critical '🛑 15 min of overtime' '/);
  assert.doesNotMatch(last, / -t /, 'critical toasts persist; no timeout');
  assert.ok(last.includes('45 min'), 'Finish would save 30 + 15 min: ' + last);
  assert.equal(lastCue.match(/then mpv /g).length, 3);
  assert.deepEqual(h.pauses, [3100, 3700], 'each delivered prompt pauses Spotify');
});

test('other notifications keep their short, low-urgency toasts', () => {
  const h = harness({}, { phase: 'idle', overtimeSince: 1000 });
  h.context.sendNotification('omarchy-focus', "Ready when you're ✨");
  assert.match(h.commands[0], /omarchy-notification-send --app-name 'Focus' -u low 'omarchy-focus' 'Ready when you'\\''re ✨'/);
  assert.doesNotMatch(h.commands[0], / -t /);
});
