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
  let diskText = (log || []).map(e => JSON.stringify(e)).join('\n') + ((log && log.length) ? '\n' : '');
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE, state),
    settings: Model.normalizeSettings(settings),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: (log || []).slice(), logRecords: [], stateLoaded: true, atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, bootSeeded: true, lastCommandId: '',
    commandScriptPath: '/plugin/bin/focus-command.sh', chimeFilePath: '/plugin/cue.wav',
    completionChimeFilePath: '/plugin/arcade-clear.wav', expiryChimeFilePath: '/plugin/quiet-breath.wav',
    remainingSeconds: 0, pendingSavedSession: null, heatmapCounts: [], logText: diskText, logTxReadResult: null, logTxWriteResult: null,
    pauseSpotify() { out.push('spotify-pause'); },
    celebrationRequested() { out.push('confetti'); }
  };
  const logTxFile = {
    reload() {},
    text() { root.logTxReadResult = { ok: true, text: diskText, error: null }; return diskText; },
    setText(text) { diskText = text; root.logTxWriteResult = { ok: true, error: null }; }
  };
  const context = vm.createContext({
    root, Model, Effects, Copy, Coordinator: loadCoordinator(), console: { warn() {}, log() {} },
    Date: Object.assign(function () {}, { now: () => now * 1000 }),
    persistState() {}, setSystemDnd() {}, pauseSpotify() { out.push('spotify-pause'); }, resumeSpotify() { out.push('spotify-play'); },
    logFile: { setText() {} }, logTxFile,
    confettiOverlay: { trigger() { out.push('confetti'); } },
    runShellCommand(command) { out.push(command); }
  });
  context.toastProc = { command: [], get running() { return false }, set running(v) { if (v) context.runShellCommand(this.command[2]); } };
  for (const fn of ['executeEffects', 'shellQuote', 'notificationActionArgs', 'sendNotification', 'sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification',
    'chimePlaybackCommand', 'playChime', 'playChimeTimes', 'isFileNotFoundError', 'publishLogText', 'runLogTransaction', 'recordLoggedSession', 'transitionToState', 'updateClock',
    'handleCommand', 'applyCommandText', 'startOrPause']) {
    vm.runInContext(qmlFunction(fn), context);
  }
  Object.assign(root, { transitionToState: context.transitionToState });
  return { root, out, context, at(t) { now = t; context.updateClock(); } };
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

const audio = out => out.filter(e => typeof e === 'string' && e.includes('then mpv '));

test('Quiet breath plays once when focus reaches zero in every end mode', () => {
  for (const endOfFocus of ['auto', 'ready', 'overtime']) {
    const settings = { focusMinutes: 30, endOfFocus, chime: true };
    const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
    const h = harness(start, settings, start.endsAt, []);
    h.context.updateClock();
    assert.equal(audio(h.out).length, 1, endOfFocus);
    assert.ok(audio(h.out)[0].includes("'/plugin/quiet-breath.wav'"), endOfFocus);
    assert.ok(!audio(h.out)[0].includes("'/plugin/arcade-clear.wav'"), 'automatic expiry is not a victory fanfare');
    assert.ok(!audio(h.out)[0].includes("'/plugin/cue.wav'"), 'no second soft cue');
    assert.equal(h.out.filter(e=>e==='spotify-pause').length,1,'Spotify pause remains on the timer-end event');
  }
});

test('Spotify pauses at expiry and each new prompt, and resumes for each accepted continuation', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5,
    pauseSpotifyOnFocusEnd: true, chime: false, nudge: false };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const h = harness(start, settings, start.endsAt, []);
  const playback = () => h.out.filter(e => e === 'spotify-pause' || e === 'spotify-play');
  h.context.updateClock();
  assert.deepEqual(playback(), ['spotify-pause'], 'the initial focus-end prompt pauses Spotify');
  h.context.handleCommand('snooze', 2801, start.startedAt);
  assert.deepEqual(playback(), ['spotify-pause', 'spotify-play']);
  h.at(3400);
  assert.equal(playback().length, 2, 'no pause before the extension expires');
  h.at(3401);
  assert.deepEqual(playback(), ['spotify-pause', 'spotify-play', 'spotify-pause'], 'the next prompt pauses it again');
  h.context.updateClock();
  assert.equal(playback().length, 3, 'no duplicate pause on the next tick');
  h.context.handleCommand('snooze', 3402, start.startedAt);
  assert.deepEqual(playback(), ['spotify-pause', 'spotify-play', 'spotify-pause', 'spotify-play']);
  h.at(4002);
  assert.deepEqual(playback(), ['spotify-pause', 'spotify-play', 'spotify-pause', 'spotify-play', 'spotify-pause']);
  assert.equal(h.root.timerState.phase, 'overtime');
  assert.equal(h.root.timerState.startedAt, start.startedAt);
  assert.equal(h.root.timerState.overtimeSnoozes, 2);
  assert.equal(h.root.logEntries.length, 0, 'continuing never banks or restarts the session');
});

test('notification and popup Finish use Arcade clear at the deadline even before the automatic tick', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: true, allowPause: false };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  for (const source of ['notification', 'popup']) {
    const h = harness(start, settings, start.endsAt, []);
    if (source === 'notification') h.context.handleCommand('finish',start.endsAt);
    else h.context.startOrPause();
    assert.equal(audio(h.out).length,1,source);
    assert.ok(audio(h.out)[0].includes("'/plugin/arcade-clear.wav'"),source);
    assert.ok(!audio(h.out)[0].includes('quiet-breath.wav'),source);
  }
});

test('saving completed overtime uses Arcade clear; a partial save does not', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const overtime = Model.tick(start, settings, start.endsAt).state;
  const full = harness(overtime, settings, at(10, 9, 42), []);
  full.context.handleCommand('finish', at(10, 9, 42));
  assert.equal(audio(full.out).length, 1);
  assert.ok(audio(full.out)[0].includes("'/plugin/arcade-clear.wav'"));
  const partial = harness(start, settings, at(10, 9, 20), []);
  partial.context.handleCommand('finish', at(10, 9, 20));
  assert.ok(!audio(partial.out).some(c => c.includes('arcade-clear.wav')));
});

test('a paused partial save after the original deadline never plays the fanfare', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: true, allowPause: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const paused = Model.pause(start, settings, at(10, 9, 20));
  assert.equal(paused.pausedRemaining, 600);
  const h = harness(paused, settings, at(10, 9, 50), []);
  h.context.handleCommand('finish', at(10, 9, 50));
  assert.equal(h.root.logEntries[0].partial, true);
  assert.equal(h.root.logEntries[0].minutes, 20);
  assert.ok(!audio(h.out).some(c => c.includes('arcade-clear.wav')));
});

test('save until I left at the deadline does not celebrate a partial record', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const h = harness({ ...start, awaySince: at(10, 9, 20) }, settings, start.endsAt, []);
  h.context.handleCommand('finish-away', start.endsAt);
  assert.equal(h.root.logEntries[0].partial, true);
  assert.equal(h.root.logEntries[0].minutes, 20);
  assert.ok(!audio(h.out).some(c => c.includes('arcade-clear.wav')));
});

test('finish-away uses its cutoff even when the session is too short to log', () => {
  for (const minLoggedMinutes of [5, 60]) {
    for (const cutoffMinutes of [2, 20, 30, 40]) {
      for (const pauseMinutes of [null, 10, 20]) {
        const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: true, allowPause: true, minLoggedMinutes };
        const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
        const state = pauseMinutes === null ? start : Model.pause(start, settings, at(10, 9, pauseMinutes));
        const h = harness({ ...state, awaySince: at(10, 9, cutoffMinutes) }, settings, at(10, 9, 50), []);
        h.context.handleCommand('finish-away', at(10, 9, 50));
        const shouldCelebrate = cutoffMinutes >= 30 && pauseMinutes === null;
        assert.equal(audio(h.out).some(c => c.includes('arcade-clear.wav')), shouldCelebrate,
          JSON.stringify({ minLoggedMinutes, cutoffMinutes, pauseMinutes }));
      }
    }
  }
});

test('chime off also silences a completed overtime save', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', chime: false };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const overtime = Model.tick(start, settings, start.endsAt).state;
  const h = harness(overtime, settings, at(10, 9, 42), []);
  h.context.handleCommand('finish', at(10, 9, 42));
  assert.equal(audio(h.out).length, 0);
});

test('reminders and break-end keep their existing cue; chime off silences completion', () => {
  const settings = { focusMinutes: 30, chime: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, at(10, 9));
  const h = harness(start, settings, start.endsAt, []);
  h.context.playChimeTimes(3);
  assert.ok(audio(h.out).every(c => c.includes("'/plugin/cue.wav'") && !c.includes('arcade-clear.wav')));
  h.out.length = 0;
  const br = Model.startBreak(Model.DEFAULT_STATE, settings, at(10, 9));
  h.root.timerState = br;
  h.root.transitionToState(Model.tick(br, settings, br.endsAt).state, br.endsAt);
  assert.equal(audio(h.out).length, 1);
  assert.ok(audio(h.out)[0].includes("'/plugin/cue.wav'"));
  const silent = harness(start, { ...settings, chime: false }, start.endsAt, []);
  silent.context.updateClock();
  assert.equal(audio(silent.out).length, 0);
});
