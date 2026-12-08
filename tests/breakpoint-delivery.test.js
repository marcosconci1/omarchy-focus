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

test('a due reminder waits for a pause in typing, but never more than 90 s', () => {
  assert.equal(Model.shouldDeliverNow(1000, 1000, true), true, 'at a breakpoint: now');
  assert.equal(Model.shouldDeliverNow(1000, 1000, false), false, 'mid-typing: wait');
  assert.equal(Model.shouldDeliverNow(1000, 1089, false), false);
  assert.equal(Model.shouldDeliverNow(1000, 1090, false), true, 'deferral is capped');
});

test('Finish can count only up to when you left', () => {
  const settings = { focusMinutes: 30, shortBreakMinutes: 10, endOfFocus: 'overtime' };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const overtime = Model.tick(start, settings, 2800).state;
  const res = Model.finish(overtime, settings, 2800 + 1800, 2800 + 600);
  assert.equal(res.loggedSession.minutes, 40, '30 planned + 10 before leaving, not +30');
  assert.equal(res.state.phase, 'shortBreak');
  assert.equal(res.state.startedAt, 2800 + 1800, 'the break starts now, not in the past');
  // Leaving during focus counts the focus time up to then.
  const early = Model.finish(start, settings, 3000, 1000 + 20 * 60);
  assert.equal(early.loggedSession.minutes, 20);
  // A countUntil in the future or missing changes nothing.
  assert.equal(Model.finish(overtime, settings, 3400, 9999).loggedSession.minutes, 40);
  assert.equal(Model.finish(overtime, settings, 3400).loggedSession.minutes, 40);
});

function harness(state, settings, now) {
  const out = [];
  const clock = { now };
  let diskText = '';
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE, state),
    settings: Model.normalizeSettings(settings),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: [], logRecords: [], stateLoaded: true, bootSeeded: true, lastCommandId: '',
    commandScriptPath: '/plugin/bin/focus-command.sh', chimeFilePath: '/plugin/cue.wav',
    remainingSeconds: 0, overtimeStage: 0, pendingSavedSession: null, heatmapCounts: [], logText: '', logTxReadResult: null, logTxWriteResult: null,
    atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, awayAfterSeconds: 300,
    pauseSpotify() { out.push('pause'); },
    celebrationRequested() {}
  };
  const logTxFile = {
    reload() {},
    text() { root.logTxReadResult = { ok: true, text: diskText, error: null }; return diskText; },
    setText(text) { diskText = text; root.logTxWriteResult = { ok: true, error: null }; }
  };
  const context = vm.createContext({
    root, Model, Effects, Copy, Coordinator: loadCoordinator(), console: { warn() {}, log() {} },
    Date: { now: () => clock.now * 1000 },
    persistState() {}, executeEffects() {}, logFile: { setText() {} }, logTxFile,
    confettiOverlay: { trigger() {} },
    runShellCommand(command) { out.push(command); }
  });
  context.toastProc = { command: [], get running() { return false }, set running(v) { if (v) context.runShellCommand(this.command[2]); } };
  for (const fn of ['shellQuote', 'notificationActionArgs', 'sendNotification', 'sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification',
    'chimePlaybackCommand', 'playChime', 'playChimeTimes', 'isFileNotFoundError', 'publishLogText', 'runLogTransaction', 'recordLoggedSession', 'transitionToState', 'updateClock',
    'handleCommand', 'applyCommandText', 'handleAwayChange']) {
    vm.runInContext(qmlFunction(fn), context);
  }
  root.transitionToState = context.transitionToState;
  return { root, out, context, at(t) { clock.now = t; context.updateClock(); } };
}
const toasts = out => out.filter(e => typeof e === 'string' && e.includes('omarchy-notification-send'));

test('an overtime reminder is held while you type and lands at the next pause', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5, nudge: false };
  const overtime = Model.tick(Model.startFocus(Model.DEFAULT_STATE, settings, 1000), settings, 2800).state;
  const h = harness(overtime, settings, 2800);
  h.root.atBreakpoint = false;
  h.at(3100); h.at(3130); h.at(3160);
  assert.deepEqual(toasts(h.out), [], 'held while typing');
  assert.ok(!h.out.includes('pause'), 'do not pause Spotify before delivering the prompt');
  h.root.atBreakpoint = true;
  h.at(3161);
  assert.equal(toasts(h.out).length, 1);
  assert.equal(h.out.filter(e => e === 'pause').length, 1, 'pause with the delivered prompt');
  assert.ok(toasts(h.out)[0].includes('6 min of overtime'), toasts(h.out)[0]);
  // If you never pause, it still arrives after 90 s.
  h.out.length = 0;
  h.root.atBreakpoint = false;
  h.at(3400); h.at(3489);
  assert.deepEqual(toasts(h.out), []);
  h.at(3490);
  assert.equal(toasts(h.out).length, 1);
});

test('nothing reminds an empty room; the idle reminder waits for your return', () => {
  const settings = { nudgeGapMinutes: 45, chime: false };
  const h = harness({ phase: 'idle', lastNudgedAt: 1000 }, settings, 1000);
  h.root.away = true;
  h.at(1000 + 45 * 60); h.at(1000 + 60 * 60);
  assert.deepEqual(toasts(h.out), []);
  assert.equal(h.root.timerState.lastNudgedAt, 1000, 'the deadline is not consumed while away');
  h.root.away = false;
  h.at(1000 + 61 * 60);
  assert.equal(toasts(h.out).length, 1);
  assert.match(toasts(h.out)[0], /🎯 Time for a focus block/);
});

test('coming back to overtime offers Finish or saving only until you left', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5, chime: false };
  const overtime = Model.tick(Model.startFocus(Model.DEFAULT_STATE, settings, 1000), settings, 2800).state;
  const h = harness(overtime, settings, 2800 + 900);
  h.root.away = true;                           // idle for the 5 min threshold
  h.context.handleAwayChange(true);
  assert.equal(h.root.timerState.awaySince, 2800 + 900 - 300);
  h.at(2800 + 1500);
  assert.deepEqual(toasts(h.out), [], 'no reminders while away');
  h.root.away = false;
  h.out.length = 0;
  h.at(2800 + 1800);
  h.context.handleAwayChange(false);
  const welcome = toasts(h.out).find(e => e.includes('👋'));
  assert.ok(welcome, toasts(h.out).join('\n'));
  assert.match(welcome, /'👋 Welcome back · away 20 min'/);
  assert.match(welcome, /--action '✅ Finish' sh '\/plugin\/bin\/focus-command\.sh' finish/);
  assert.match(welcome, /--action '⏪ Save until I left' sh '\/plugin\/bin\/focus-command\.sh' finish-away/);
  h.out.length = 0;
  h.context.handleCommand('finish-away', 2800 + 1810);
  assert.ok(toasts(h.out).some(e => e.includes("'🎉 Saved 40 min'")), toasts(h.out).join('\n'));
  assert.equal(h.root.timerState.phase, 'shortBreak');
  assert.equal(h.root.timerState.awaySince, null);
});

test('a short absence or one outside overtime does not trigger a welcome', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime' };
  const focus = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const h = harness(focus, settings, 1600);
  h.context.handleAwayChange(true);
  h.context.handleAwayChange(false);
  assert.deepEqual(toasts(h.out), []);
  assert.equal(h.root.timerState.awaySince, null);
});

// ---- review fixes: absence belongs to one session; one prompt on return ----

function welcomedBack() {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5, chime: false, minLoggedMinutes: 5 };
  const overtime = Model.tick(Model.startFocus(Model.DEFAULT_STATE, settings, 1000), settings, 2800).state;
  const h = harness(overtime, settings, 2800 + 900);
  h.root.away = true;
  h.context.handleAwayChange(true);
  h.root.away = false;
  h.at(2800 + 1800);
  h.context.handleAwayChange(false);
  return { h, settings };
}

test('ending a session any other way drops its absence; the next session starts clean', () => {
  const { h, settings } = welcomedBack();
  assert.equal(h.root.timerState.awaySince, 2800 + 600);
  // The panel's own Finish (startOrPause): Model.finish + transition.
  const res = Model.finish(h.root.timerState, settings, 2800 + 1810);
  h.context.recordLoggedSession(res.loggedSession);
  h.root.transitionToState(res.state, 2800 + 1810);
  assert.equal(h.root.timerState.awaySince, null);
  const next = Model.startFocus(h.root.timerState, settings, 9000);
  h.root.transitionToState(next, 9000);
  assert.equal(h.root.timerState.awaySince, null);
  // "Save until I left" on the new session no longer throws it away.
  const full = Model.tick(h.root.timerState, settings, 9000 + 1800).state;
  h.root.transitionToState(full, 9000 + 1800);
  h.out.length = 0;
  h.context.handleCommand('finish-away', 9000 + 1900);
  assert.ok(toasts(h.out).some(e => e.includes("'🎉 Saved 31 min'")), toasts(h.out).join('\n'));
});

test('the welcome back is the only prompt on return', () => {
  const { h } = welcomedBack();
  assert.equal(toasts(h.out).filter(e => e.includes('👋')).length, 1);
  h.out.length = 0;
  for (let t = 2800 + 1801; t <= 2800 + 1800 + 120; t += 10) h.at(t);
  assert.deepEqual(toasts(h.out), [], 'no catch-up critical reminder right after the welcome');
  h.at(2800 + 2100);                              // next gap: 35 min of overtime
  assert.equal(toasts(h.out).length, 1);
});

test('a session that starts while you are away is marked away from its start', () => {
  const settings = { focusMinutes: 30 };
  const h = harness({ phase: 'idle' }, settings, 5000);
  h.root.away = true;
  h.root.transitionToState(Model.startFocus(h.root.timerState, settings, 5000), 5000);
  assert.equal(h.root.timerState.awaySince, 5000);
});
