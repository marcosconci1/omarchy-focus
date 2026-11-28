import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import * as Model from '../Model.js';
import * as Effects from '../Effects.js';
import * as Copy from '../copy.js';
import { loadCoordinator } from './support/coordinator.js';

// The bar loads one Panel per monitor. Both tick every second against the
// same state file, so a due reminder or phase end used to be acted on twice
// in the same second (two notifications, two chimes, two Spotify pauses).
const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
const coordinatorUrl = new URL('../Coordinator.js', import.meta.url);

function qmlFunction(name) {
  const start = panel.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  return panel.slice(start, panel.indexOf('\n    }', start) + 6);
}


function monitor(name, clock, coordinator, events, initialState, settings) {
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE, JSON.parse(JSON.stringify(initialState))),
    settings: Model.normalizeSettings(settings),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: [], stateLoaded: true, atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, bootSeeded: true,
    persistState() {},
    pauseSpotify() { events.push(name + ':pause'); },
    celebrationRequested() { events.push(name + ':confetti'); }
  };
  const context = vm.createContext({
    root, Model, Effects, Copy, console, Coordinator: coordinator,
    Date: { now: () => clock.now * 1000 },
    persistState() {},
    recordLoggedSession(entry) { events.push(name + ':logged'); root.pendingSavedSession = entry; },
    executeEffects(effRes) { events.push(name + ':effects:' + effRes.wanted.length); },
    sendNotification() { events.push(name + ':notification'); },
    playChime() { events.push(name + ':chime'); },
    playChimeTimes() { events.push(name + ':chime'); },
    confettiOverlay: { trigger() { events.push(name + ':confetti'); } }
  });
  for (const fn of ['sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification', 'transitionToState', 'updateClock']) {
    vm.runInContext(qmlFunction(fn), context);
    root[fn] = context[fn];
  }
  return root;
}

function pair(state, settings) {
  const clock = { now: state.now };
  const coordinator = loadCoordinator();
  const events = [];
  delete state.now;
  return {
    clock, events,
    a: monitor('A', clock, coordinator, events, state, settings),
    b: monitor('B', clock, coordinator, events, state, settings),
    tick(t) { clock.now = t; this.a.updateClock(); this.b.updateClock(); }
  };
}

const kinds = events => events.map(e => e.split(':').slice(1).join(':'));

test('a due work reminder notifies, chimes and pauses music once across monitors', () => {
  const p = pair({ now: 20000, phase: 'idle', lastNudgedAt: 18000 }, { nudgeGapMinutes: 45 });
  p.tick(20699);
  assert.deepEqual(p.events, []);
  p.tick(20700);
  assert.deepEqual(kinds(p.events), ['notification', 'chime', 'pause']);
  // The follower must not fire a second later before the file watch arrives.
  p.events.length = 0;
  p.tick(20701);
  p.tick(20760);
  assert.deepEqual(p.events, []);
  // Both instances agree on the next deadline: one full interval later.
  p.tick(23400);
  assert.deepEqual(kinds(p.events), ['notification', 'chime', 'pause']);
});

test('a Spotify opt-out leaves reminder cards and chimes deduplicated across monitors', () => {
  const p = pair({ now: 20000, phase: 'idle', lastNudgedAt: 18000 },
    { nudgeGapMinutes: 45, pauseSpotifyOnNudge: false, pauseSpotifyOnFocusEnd: true });
  p.tick(20700);
  assert.deepEqual(kinds(p.events), ['notification', 'chime']);
  p.events.length = 0;
  p.tick(20701);
  p.tick(20760);
  assert.deepEqual(p.events, []);
  p.tick(23400);
  assert.deepEqual(kinds(p.events), ['notification', 'chime']);
});

test('a focus that reaches zero runs its shared effects and phase-end notification once', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', confetti: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const p = pair(Object.assign({ now: 1000 }, start), settings);
  p.tick(2800);
  const effects = p.events.filter(e => e.includes(':effects:'));
  const notifications = p.events.filter(e => e.endsWith(':notification'));
  assert.equal(effects.length, 1, p.events.join(', '));
  assert.equal(notifications.length, 1, p.events.join(', '));
  // Both monitors still show the new phase.
  assert.equal(p.a.timerState.phase, 'overtime');
  assert.equal(p.b.timerState.phase, 'overtime');
});

test('each overtime reminder level fires once across monitors', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5, pauseSpotifyOnNudge: false };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const overtime = Model.tick(start, settings, 2800).state;
  const p = pair(Object.assign({ now: 2800 }, overtime), settings);
  p.tick(2800 + 5 * 60);
  assert.deepEqual(kinds(p.events), ['pause', 'notification', 'chime']);
  p.events.length = 0;
  p.tick(2800 + 5 * 60 + 1);
  assert.deepEqual(p.events, []);
  p.tick(2800 + 10 * 60);
  assert.deepEqual(kinds(p.events), ['pause', 'notification', 'chime']);
});

test('disabled Spotify integration does not pause at overtime prompts on either monitor', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5,
    pauseSpotifyOnFocusEnd: false };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const overtime = Model.tick(start, settings, 2800).state;
  const p = pair(Object.assign({ now: 2800 }, overtime), settings);
  p.tick(3100);
  p.tick(3400);
  assert.deepEqual(kinds(p.events), ['notification', 'chime', 'notification', 'chime']);
});

test('Coordinator.js is one shared instance for every Panel in a Quickshell process', {
  skip: spawnSync('qs', ['--version']).error ? 'Quickshell is not installed' : false
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'focus-coordinator-'));
  try {
    copyFileSync(coordinatorUrl, join(dir, 'Coordinator.js'));
    writeFileSync(join(dir, 'Instance.qml'), `import QtQuick
import "Coordinator.js" as Coordinator
Item {
  property string name
  Timer { interval: 150; running: true; onTriggered: console.log("CLAIM", name, Coordinator.claim("nudge", 1000, 30)) }
}
`);
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
ShellRoot {
  Instance { name: "left" }
  Loader { source: "Instance.qml"; onLoaded: item.name = "right" }
  Timer { interval: 500; running: true; onTriggered: Qt.quit() }
}
`);
    const result = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8', timeout: 8000,
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic' })
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    const claims = Array.from(output.matchAll(/CLAIM (\w+) (true|false)/g), m => m[2]);
    assert.deepEqual(claims.sort(), ['false', 'true'], output);
    t.diagnostic('Qt engine: second monitor instance was refused the same claim');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('claims expire after their window and tolerate clock changes', () => {
  const c = loadCoordinator();
  assert.equal(c.claim('nudge', 1000, 30), true);
  assert.equal(c.claim('nudge', 1029, 30), false);
  assert.equal(c.claim('nudge', 1030, 30), true);
  assert.equal(c.claim('nudge', 1010, 30), false, 'a clock stepping back stays inside the window');
  assert.equal(c.claim('other', 1000, 30), true);
});

// Review regressions: transitions into idle/ready carry no anchor of their
// own, so a coarse claim key collided for every later session of the day.
function single(state, settings) {
  const clock = { now: state.now };
  const events = [];
  delete state.now;
  const a = monitor('A', clock, loadCoordinator(), events, state, settings);
  return { clock, events, a, tick(t) { clock.now = t; a.updateClock(); } };
}

for (const endOfFocus of ['ready', 'auto', 'overtime']) {
  test(`every session of the day gets its effects on one monitor: ${endOfFocus}`, () => {
    const settings = { focusMinutes: 30, shortBreakMinutes: 10, endOfFocus, breakEndMode: 'wait', confetti: true };
    const s = single({ now: 1000, phase: 'idle' }, settings);
    for (const start of [1000, 10000]) {
      s.a.transitionToState(Model.startFocus(s.a.timerState, settings, start), start);
      s.events.length = 0;
      s.tick(start + 1800);                       // focus reaches zero
      assert.equal(s.events.filter(e => e.endsWith(':notification')).length, 1, `focus end at ${start}: ${s.events}`);
      assert.equal(s.events.filter(e => e.includes(':effects:')).length, 1, `focus end at ${start}: ${s.events}`);
      if (endOfFocus === 'ready') s.a.transitionToState(Model.startBreak(s.a.timerState, settings, start + 1801), start + 1801);
      if (endOfFocus === 'overtime') {
        const res = Model.finish(s.a.timerState, settings, start + 1802);
        s.a.transitionToState(res.state, start + 1802);
      }
      s.events.length = 0;
      s.tick(s.a.timerState.endsAt);              // break reaches zero
      assert.equal(s.a.timerState.phase, 'idle');
      assert.equal(s.events.filter(e => e.endsWith(':notification')).length, 1, `break end at ${start}: ${s.events}`);
    }
  });
}

test('confetti is a local visual: every monitor shows it', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'auto', confetti: true };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const p = pair(Object.assign({ now: 1000 }, start), settings);
  p.tick(2800);
  assert.deepEqual(p.events.filter(e => e.endsWith(':confetti')).sort(), ['A:confetti', 'B:confetti']);
});

test('short reminder gaps are not swallowed by the duplicate window', () => {
  const s = single({ now: 1000, phase: 'idle', lastNudgedAt: 1000 }, { nudgeGapMinutes: 0.5 });
  const fired = [];
  for (let t = 1001; t <= 1100; t++) {
    s.events.length = 0;
    s.tick(t);
    if (s.events.some(e => e.endsWith(':notification'))) fired.push(t);
  }
  assert.deepEqual(fired, [1030, 1060, 1090]);
});

test('a completed session is written to history once across monitors', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'auto' };
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const p = pair(Object.assign({ now: 1000 }, start), settings);
  p.tick(2800);
  assert.equal(p.events.filter(e => e.endsWith(':logged')).length, 1, p.events.join(', '));
});
