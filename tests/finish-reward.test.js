import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as Model from '../Model.js';
import * as Effects from '../Effects.js';
import * as Copy from '../copy.js';
import { loadCoordinator } from './support/coordinator.js';

const at = (day, hour, minute = 0) => Math.floor(new Date(2026, 10, day, hour, minute).getTime() / 1000);
const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function qmlFunction(name) {
  const start = panel.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  return panel.slice(start, panel.indexOf('\n    }', start) + 6);
}

test('daily totals count only today and know whether today is the best day this week', () => {
  const log = [
    { t: at(9, 10), minutes: 50 }, { t: at(9, 15), minutes: 40 },      // Monday: 90
    { t: at(10, 9), minutes: 30 }, { t: at(10, 11), minutes: 45 }      // Tuesday so far: 75
  ];
  assert.deepEqual(Model.dayTotals(log, at(10, 12)), { minutes: 75, sessions: 2, bestThisWeek: false, firstToday: false });
  log.push({ t: at(10, 12), minutes: 30 });
  assert.deepEqual(Model.dayTotals(log, at(10, 12)), { minutes: 105, sessions: 3, bestThisWeek: true, firstToday: false });
  assert.deepEqual(Model.dayTotals([{ t: at(11, 8), minutes: 25 }], at(11, 8)), { minutes: 25, sessions: 1, bestThisWeek: false, firstToday: true });
  assert.deepEqual(Model.dayTotals([], at(11, 8)), { minutes: 0, sessions: 0, bestThisWeek: false, firstToday: false });
});

test('the saved notification celebrates with today\'s progress and varied milestones', () => {
  for (let pick = 0; pick < 4; pick++) {
    const n = Copy.getSavedNotification(45, { minutes: 125, sessions: 3, bestThisWeek: false, firstToday: false }, pick);
    assert.equal(n.title, '🎉 Saved 45 min');
    assert.match(n.body, /Today: 2h 05m · 3 sessions/);
    assert.match(n.body, /\p{Extended_Pictographic}/u);
    assert.equal(n.urgency, 'normal');
  }
  assert.match(Copy.getSavedNotification(30, { minutes: 30, sessions: 1, bestThisWeek: false, firstToday: true }, 0).body, /First session today 🌅/);
  assert.match(Copy.getSavedNotification(30, { minutes: 200, sessions: 5, bestThisWeek: true, firstToday: false }, 0).body, /Best day this week 📈/);
  assert.match(Copy.getSavedNotification(20, { minutes: 20, sessions: 1, bestThisWeek: false, firstToday: true }, 0).body, /Today: 20m · 1 session/);
  // Never shaming: no streak loss, no "only".
  for (let pick = 0; pick < 6; pick++) {
    const n = Copy.getSavedNotification(5, { minutes: 5, sessions: 1, bestThisWeek: false, firstToday: true }, pick);
    assert.doesNotMatch(n.title + n.body, /only|streak|lost|failed/i);
  }
});

function harness(state, settings, now, log) {
  const out = [];
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE, state),
    settings: Model.normalizeSettings(settings),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: (log || []).slice(), stateLoaded: true, atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, bootSeeded: true, lastCommandId: '',
    commandScriptPath: '/plugin/bin/focus-command.sh', chimeFilePath: '/plugin/cue.wav',
    remainingSeconds: 0, pendingSavedSession: null, heatmapCounts: [], logText: '',
    pauseSpotify() {},
    celebrationRequested() { out.push('confetti'); }
  };
  const context = vm.createContext({
    root, Model, Effects, Copy, Coordinator: loadCoordinator(), console: { warn() {}, log() {} },
    Date: Object.assign(function () {}, { now: () => now * 1000 }),
    persistState() {}, executeEffects() {},
    logFile: { setText() {} },
    confettiOverlay: { trigger() { out.push('confetti'); } },
    runShellCommand(command) { out.push(command); }
  });
  context.toastProc = { command: [], get running() { return false }, set running(v) { if (v) context.runShellCommand(this.command[2]); } };
  for (const fn of ['shellQuote', 'notificationActionArgs', 'sendNotification', 'sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification',
    'chimePlaybackCommand', 'playChime', 'playChimeTimes', 'recordLoggedSession', 'transitionToState', 'updateClock',
    'handleCommand', 'applyCommandText']) {
    vm.runInContext(qmlFunction(fn), context);
  }
  Object.assign(root, { transitionToState: context.transitionToState });
  return { root, out, context };
}

const notifications = out => out.filter(e => typeof e === 'string' && e.includes('omarchy-notification-send'));

test('Finish from overtime rewards once: saved toast, success cue and confetti', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: true, confetti: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const overtime = Model.tick(start, settings, start.endsAt).state;
  const h = harness(overtime, settings, at(10, 9, 42), [{ t: at(10, 8), minutes: 25 }]);
  h.context.handleCommand('finish', at(10, 9, 42));
  const sent = notifications(h.out);
  assert.equal(sent.length, 1, sent.join('\n'));
  assert.ok(sent[0].includes("'🎉 Saved 42 min'"), sent[0]);
  assert.match(sent[0], /Today: 1h 07m · 2 sessions/);
  assert.ok(h.out.some(e => e.includes('mpv ')), 'success cue');
  assert.ok(h.out.includes('confetti'));
  assert.equal(h.root.pendingSavedSession, null);
});

test('a natural end that saves the session adds today\'s progress to its own toast', () => {
  const settings = { focusMinutes: 30, shortBreakMinutes: 10, endOfFocus: 'auto', chime: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const h = harness(start, settings, start.endsAt, []);
  h.context.updateClock();
  const sent = notifications(h.out);
  assert.equal(sent.length, 1, 'one toast, not a phase end plus a saved toast: ' + sent.join('\n'));
  assert.ok(sent[0].includes("'☕ Break time · 10 min'"), sent[0]);
  assert.match(sent[0], /Today: 30m · 1 session/);
});

test('resetting or ending a too-short focus does not celebrate', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', minLoggedMinutes: 5 };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const h = harness(start, settings, at(10, 9, 2), []);
  h.context.handleCommand('finish', at(10, 9, 2));
  assert.ok(!notifications(h.out).some(n => n.includes('🎉')), notifications(h.out).join('\n'));
  assert.ok(!h.out.includes('confetti'));
});

test('finishing early saves the session quietly: no confetti, no party emoji', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: true, confetti: true, minLoggedMinutes: 5 };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const h = harness(start, settings, at(10, 9, 20), []);
  h.context.handleCommand('finish', at(10, 9, 20));
  const sent = notifications(h.out);
  assert.ok(sent.some(n => n.includes("'✅ Saved 20 min'")), sent.join('\n'));
  assert.ok(!sent.some(n => n.includes('🎉')), sent.join('\n'));
  assert.ok(!h.out.includes('confetti'), 'a partial session is not celebrated');
});

test('skipping a focus early is partial too: no confetti', () => {
  const settings = { focusMinutes: 30, shortBreakMinutes: 10, endOfFocus: 'overtime', confetti: true, minLoggedMinutes: 5 };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const h = harness(start, settings, at(10, 9, 12), []);
  const res = Model.skip(h.root.timerState, settings, at(10, 9, 12));
  assert.equal(res.loggedSession.partial, true);
  h.context.recordLoggedSession(res.loggedSession);
  h.root.transitionToState(res.state, at(10, 9, 12));
  assert.ok(!h.out.includes('confetti'));
});

test('Copy marks partial saves without celebrating', () => {
  const totals = { minutes: 20, sessions: 1, bestThisWeek: false, firstToday: true };
  assert.equal(Copy.getSavedNotification(20, totals, 0, true).title, '✅ Saved 20 min');
  assert.equal(Copy.getSavedNotification(20, totals, 0).title, '🎉 Saved 20 min');
});
