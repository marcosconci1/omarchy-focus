import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import * as Model from '../Model.js';
import * as Effects from '../Effects.js';
import * as Copy from '../copy.js';
import { loadCoordinator } from './support/coordinator.js';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
const script = new URL('../bin/focus-command.sh', import.meta.url).pathname;
const SCRIPT_PATH = '/plugin/bin/focus-command.sh';

function qmlFunction(name) {
  const start = panel.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  return panel.slice(start, panel.indexOf('\n    }', start) + 6);
}

// ---- the command script used by notification buttons and keybindings ----

test('focus-command.sh writes one atomic request per call and rejects unknown actions', () => {
  const home = mkdtempSync(join(tmpdir(), 'focus-command-'));
  try {
    const run = (...args) => spawnSync('sh', [script, ...args], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } });
    const file = join(home, '.local/state/omarchy/omarchy-focus-command.json');
    assert.equal(run('finish').status, 0);
    const first = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(first.action, 'finish');
    assert.ok(Math.abs(first.t - Date.now() / 1000) < 5);
    assert.equal(run('snooze').status, 0);
    const second = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(second.action, 'snooze');
    assert.notEqual(second.id, first.id);
    const bad = run('rm -rf');
    assert.equal(bad.status, 2);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).id, second.id, 'rejected call leaves the last request alone');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- model: snoozing overtime reminders ----

function overtimeState(settings) {
  const start = Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  return Model.tick(start, settings, 2800).state;
}

test('snoozing pauses overtime reminders for 10 min, twice per session', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5 };
  let st = overtimeState(settings);
  st = Object.assign({}, st, { overtimeReminderLevel: 1 });
  const once = Model.snoozeOvertime(st, 2800 + 300);
  assert.equal(once.overtimeSnoozeUntil, 2800 + 300 + 600);
  assert.equal(once.overtimeSnoozes, 1);
  assert.equal(Model.overtimeReminder(once, settings, 2800 + 899), null, 'silent while snoozed');
  assert.ok(Model.overtimeReminder(once, settings, 2800 + 900), 'resumes when the snooze ends');
  const twice = Model.snoozeOvertime(once, 2800 + 900);
  assert.equal(twice.overtimeSnoozes, 2);
  assert.equal(Model.snoozeOvertime(twice, 2800 + 1500), null, 'no third snooze');
  assert.equal(Model.snoozesLeft(twice), 0);
  assert.equal(Model.snoozeOvertime(Model.normalizeState({ phase: 'idle' }), 5000), null);
  // Persisted, and a new focus starts with a fresh allowance.
  assert.equal(Model.normalizeState(JSON.parse(JSON.stringify(twice))).overtimeSnoozes, 2);
  const next = Model.startFocus(twice, settings, 9000);
  assert.equal(next.overtimeSnoozes, 0);
  assert.equal(next.overtimeSnoozeUntil, null);
});

// ---- panel: the real command and notification handlers ----

function monitor(name, clock, coordinator, out, state, settings) {
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE, state),
    settings: Model.normalizeSettings(settings),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: [], stateLoaded: true, atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, bootSeeded: true, lastCommandId: '',
    commandScriptPath: SCRIPT_PATH,
    chimeFilePath: '/plugin/assets/sounds/soft-focus-cue.wav',
    remainingSeconds: 0,
    pauseSpotify() {},
    celebrationRequested() {}
  };
  const context = vm.createContext({
    root, Model, Effects, Copy, Coordinator: coordinator, console: { warn() {}, log() {} },
    Date: { now: () => clock.now * 1000 },
    Mpris: { players: { values: [{ identity: 'Spotify', canPlay: true, play() { out.push(name + ':spotify-play'); } }] } },
    persistState() { out.push(name + ':persist'); },
    recordLoggedSession(entry) { out.push(name + ':logged:' + entry.minutes); root.pendingSavedSession = entry; },
    executeEffects() {},
    confettiOverlay: { trigger() {} },
    runShellCommand(command) { out.push(name + ':shell:' + command); }
  });
  context.toastProc = { command: [], get running() { return false }, set running(v) { if (v) context.runShellCommand(this.command[2]); } };
  for (const fn of ['resumeSpotify', 'shellQuote', 'notificationActionArgs', 'sendNotification', 'sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId', 'chimePlaybackCommand', 'playChime',
    'playChimeTimes', 'phaseEndNotification', 'transitionToState', 'updateClock', 'handleCommand', 'applyCommandText']) {
    vm.runInContext(qmlFunction(fn), context);
  }
  return Object.assign(context, { root });
}

function setup(state, settings, now) {
  const clock = { now };
  const out = [];
  const coordinator = loadCoordinator();
  return { clock, out, a: monitor('A', clock, coordinator, out, state, settings), b: monitor('B', clock, coordinator, out, state, settings) };
}

const request = (action, t, id) => JSON.stringify({ action, t, id: id || action + '-' + t });

test('a Finish request ends overtime once, even with two monitors receiving it', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime' };
  const s = setup(overtimeState(settings), settings, 2800 + 600);
  s.a.applyCommandText(request('finish', 2800 + 599));
  s.b.applyCommandText(request('finish', 2800 + 599));
  assert.deepEqual(s.out.filter(e => e.includes(':logged:')), ['A:logged:40']);
  assert.equal(s.a.root.timerState.phase, 'shortBreak');
});

test('requests are ignored when stale, repeated or not valid for the current phase', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime' };
  const s = setup(overtimeState(settings), settings, 5000);
  s.a.applyCommandText(request('finish', 5000 - 121));            // left over from before a restart
  s.a.applyCommandText('not json');
  s.a.applyCommandText(request('start-break', 5000));             // not in ready
  s.a.applyCommandText(JSON.stringify({ action: 'reboot', t: 5000, id: 'x' }));
  assert.equal(s.a.root.timerState.phase, 'overtime');
  assert.deepEqual(s.out.filter(e => !e.includes(':shell:')), []);
  s.a.applyCommandText(request('finish', 5000, 'same'));
  s.a.applyCommandText(request('finish', 5000, 'same'));
  assert.equal(s.out.filter(e => e.includes(':logged:')).length, 1);
});

test('Start break and Start focus requests follow the timer rules', () => {
  const settings = { focusMinutes: 30, shortBreakMinutes: 10, endOfFocus: 'ready' };
  const ready = Model.tick(Model.startFocus(Model.DEFAULT_STATE, settings, 1000), settings, 2800).state;
  const s = setup(ready, settings, 2900);
  s.a.applyCommandText(request('start-break', 2900));
  assert.equal(s.a.root.timerState.phase, 'shortBreak');
  const idle = setup({ phase: 'idle' }, settings, 7000);
  idle.a.applyCommandText(request('start-focus', 7000));
  assert.equal(idle.a.root.timerState.phase, 'focus');
  assert.equal(idle.a.root.timerState.startedAt, 7000);
});

test('a Snooze request silences overtime reminders, confirms quietly and is limited', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5, chime: true };
  const s = setup(Object.assign(overtimeState(settings), { overtimeReminderLevel: 1 }), settings, 2800 + 300);
  s.a.applyCommandText(request('snooze', 2800 + 300));
  assert.equal(s.a.root.timerState.overtimeSnoozes, 1);
  assert.ok(s.out.includes('A:persist'));
  const confirmation = s.out.find(e => e.includes('omarchy-notification-send'));
  assert.match(confirmation, /-u low '😴 /);
  s.out.length = 0;
  for (let t = 2800 + 301; t < 2800 + 900; t += 60) { s.clock.now = t; s.a.updateClock(); }
  assert.deepEqual(s.out.filter(e => e.includes('omarchy-notification-send')), [], 'no reminders while snoozed');
  s.clock.now = 2800 + 900; s.a.updateClock();
  const reminder = s.out.find(e => e.includes('omarchy-notification-send'));
  assert.ok(reminder, 'reminder resumes after the snooze');
  assert.match(reminder, /--action '😴 10 more min' sh '\/plugin\/bin\/focus-command\.sh' snooze/);
  s.a.applyCommandText(request('snooze', 2800 + 901));
  s.a.applyCommandText(request('snooze', 2800 + 902));
  assert.equal(s.a.root.timerState.overtimeSnoozes, 2);
  s.out.length = 0;
  s.clock.now = 2800 + 902 + 600; s.a.updateClock();
  const last = s.out.find(e => e.includes('omarchy-notification-send'));
  assert.match(last, /--action '✅ Finish' sh '\/plugin\/bin\/focus-command\.sh' finish/);
  assert.doesNotMatch(last, /snooze/, 'no snooze button once the allowance is used');
});

test('overtime decision cards pass the actual Omarchy DND filter with both actions intact', () => {
  const delivery = vm.createContext({});
  const policy = readFileSync('/usr/share/omarchy/shell/plugins/notifications/Delivery.js', 'utf8')
    .replace(/^\.(pragma|import).*\n/gm, '');
  vm.runInContext(policy, delivery);
  for (const busy of [false, true]) {
    const settings = { focusMinutes: 30, endOfFocus: 'overtime' };
    const state = overtimeState(settings);
    const s = setup(state, settings, 3100);
    if (busy) Object.defineProperty(s.a.toastProc, 'running', { get: () => true });
    s.a.sendOvertimeCard(Copy.getPhaseEndNotification('focus', 'overtime', { focusMinutes: 30 }));
    const command = s.out.find(e => e.includes('omarchy-notification-send'));
    const app = command.match(/--app-name '([^']+)'/)[1];
    assert.equal(delivery.quietReason({ app, urgency: 1 }, true), '', 'DND must not hide a decision card; busy=' + busy);
    assert.ok(command.includes(`--action '✅ Finish' sh '${SCRIPT_PATH}' finish ${state.startedAt}`), command);
    assert.ok(command.includes(`--action '😴 10 more min' sh '${SCRIPT_PATH}' snooze ${state.startedAt}`), command);
    assert.match(command, / -u normal /, 'do not fake critical urgency to get through DND');
  }
});

test('decision replacements pass DND while ordinary Focus messages continue to respect it', () => {
  const delivery = vm.createContext({});
  vm.runInContext(readFileSync('/usr/share/omarchy/shell/plugins/notifications/Delivery.js', 'utf8')
    .replace(/^\.(pragma|import).*\n/gm, ''), delivery);
  const s = setup(overtimeState({ endOfFocus: 'overtime' }), {}, 3100);
  for (const options of [{ replaceId: 53 }, {}, { replaceId: 0 }, { replaceId: -1 }, { replaceId: NaN }, { urgency: 'critical' }]) {
    s.out.length = 0;
    s.a.sendNotification('Focus routing test', 'No live notification', options);
    const command = s.out.find(e => e.includes('omarchy-notification-send'));
    const app = command.match(/--app-name '([^']+)'/)[1];
    const replacing = options.replaceId === 53;
    assert.equal(app, replacing ? 'omarchy-action' : 'Focus');
    assert.equal(delivery.quietReason({ app, urgency: 2 }, true), replacing ? '' : 'silenced');
    assert.equal(delivery.quietReason({ app, urgency: 2 }, false), '');
    assert.doesNotMatch(command, /setDnd/, 'never disable global DND to show a card');
  }
});

test('10 more min resumes Spotify once across monitors, even without a local pause flag', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', pauseSpotifyOnFocusEnd: true };
  const state = overtimeState(settings);
  const s = setup(state, settings, 3100);
  const raw = JSON.stringify({ action: 'snooze', t: 3100, id: 'continue-work', session: state.startedAt });
  // Shared-state reloads can discard the per-instance Spotify pause flag.
  for (const panel of [s.a, s.b]) panel.root.effectsState = { lastHandledKey: 'previous', dndActive: true };
  s.b.applyCommandText(raw);
  s.a.applyCommandText(raw);
  s.b.applyCommandText(raw);
  assert.deepEqual(s.out.filter(e => e.endsWith(':spotify-play')), ['B:spotify-play']);
  assert.equal(s.out.filter(e => e.includes('playerctl -p') && e.includes(' play ')).length, 1);
  assert.equal(s.b.root.timerState.phase, 'overtime');
  assert.equal(s.b.root.timerState.startedAt, state.startedAt);
  assert.equal(s.b.root.timerState.overtimeSnoozeUntil, 3700);
  assert.equal(s.b.root.timerState.overtimeSnoozes, 1);
  assert.equal(s.out.filter(e => e.includes(':logged:')).length, 0);
});

test('disabled Spotify integration leaves playback alone when snoozing', () => {
  const settings = { endOfFocus: 'overtime', pauseSpotifyOnFocusEnd: false };
  const s = setup(overtimeState(settings), settings, 3100);
  s.a.applyCommandText(request('snooze', 3100));
  assert.equal(s.a.root.timerState.overtimeSnoozes, 1);
  assert.ok(!s.out.some(e => e.includes('spotify-play') || e.includes('playerctl -p')));
});

test('stale, wrong-session, invalid-phase and exhausted snoozes never resume Spotify', () => {
  const settings = { endOfFocus: 'overtime', pauseSpotifyOnFocusEnd: true };
  const state = overtimeState(settings);
  const cases = [
    { state, request: { action: 'snooze', t: 2979, id: 'stale' } },
    { state, request: { action: 'snooze', t: 3100, id: 'old-session', session: state.startedAt - 1 } },
    { state: { ...state, overtimeSnoozes: 2 }, request: { action: 'snooze', t: 3100, id: 'exhausted' } },
    ...['idle', 'focus', 'shortBreak', 'longBreak', 'ready'].map(phase => ({
      state: { ...state, phase }, request: { action: 'snooze', t: 3100, id: phase }
    }))
  ];
  for (const c of cases) {
    const s = setup(c.state, settings, 3100);
    s.a.applyCommandText(JSON.stringify(c.request));
    s.b.applyCommandText(JSON.stringify(c.request));
    assert.deepEqual(s.out, [], c.request.id);
  }
});

test('each accepted snooze resumes through playerctl even when MPRIS is unavailable and chime is off', () => {
  const settings = { endOfFocus: 'overtime', pauseSpotifyOnFocusEnd: true, chime: false };
  const s = setup(overtimeState(settings), settings, 3100);
  s.a.Mpris = undefined;
  s.a.root.effectsState = { spotifyPausedByUs: true };
  for (const [i, time] of [3100, 3700].entries()) {
    s.clock.now = time;
    s.a.applyCommandText(request('snooze', time, 'snooze-' + i));
    assert.equal(s.a.root.timerState.overtimeSnoozes, i + 1);
    assert.equal(s.a.root.effectsState.spotifyPausedByUs, false);
    assert.equal(s.out.filter(e => e.includes('playerctl -p') && e.includes(' play ')).length, i + 1);
  }
  s.clock.now = 4300;
  s.a.applyCommandText(request('snooze', 4300, 'third'));
  assert.equal(s.out.filter(e => e.includes('playerctl -p')).length, 2);
  assert.ok(!s.out.some(e => e.includes('mpv ')));
});

test('phase-end notifications are emoji-led and carry the next step as a button', () => {
  const advance = (st, settings) => Model.tick(st, settings, st.endsAt).state;
  const focusFor = settings => Model.startFocus(Model.DEFAULT_STATE, settings, 1000);
  const cases = [
    { settings: { focusMinutes: 30, endOfFocus: 'overtime' }, from: focusFor,
      title: '🎯 Focus complete · 30 min', buttons: [['✅ Finish', 'finish'], ['😴 10 more min', 'snooze']] },
    { settings: { focusMinutes: 30, endOfFocus: 'ready' }, from: focusFor,
      title: '🎯 Focus complete · 30 min', buttons: [['☕ Start break', 'start-break']] },
    { settings: { focusMinutes: 30, shortBreakMinutes: 10, endOfFocus: 'auto' }, from: focusFor,
      title: '☕ Break time · 10 min', buttons: [] },
    { settings: { focusMinutes: 30, shortBreakMinutes: 10, endOfFocus: 'auto', breakEndMode: 'wait' },
      from: settings => advance(focusFor(settings), settings),
      title: "⚡ Break's over", buttons: [['🎯 Start focus', 'start-focus']] }
  ];
  for (const c of cases) {
    const before = c.from(c.settings);
    const after = advance(before, c.settings);
    const s = setup(before, c.settings, before.endsAt);
    s.a.transitionToState(after, before.endsAt);
    const sent = s.out.find(e => e.includes('omarchy-notification-send'));
    assert.ok(sent, JSON.stringify(c.settings));
    assert.ok(sent.includes(s.a.shellQuote(c.title)), sent);
    for (const [label, action] of c.buttons) {
      assert.ok(sent.includes(`--action '${label}' sh '${SCRIPT_PATH}' ${action}`), sent);
    }
    if (!c.buttons.length) assert.doesNotMatch(sent, /--action/);
  }
});

test('the idle reminder offers a Start focus button', () => {
  const s = setup({ phase: 'idle', lastNudgedAt: 1000 }, { nudgeGapMinutes: 45, chime: false }, 1000);
  s.clock.now = 1000 + 45 * 60;
  s.a.updateClock();
  const sent = s.out.find(e => e.includes('omarchy-notification-send'));
  assert.match(sent, /^A:shell:.*'🎯 /);
  assert.ok(sent.includes(`--action '🎯 Start focus' sh '${SCRIPT_PATH}' start-focus`), sent);
});

// ---- the real omarchy-notification-send receives the buttons intact ----

const sender = spawnSync('sh', ['-c', 'command -v omarchy-notification-send'], { encoding: 'utf8' }).stdout.trim();
test('omarchy-notification-send turns the generated command into D-Bus actions', {
  skip: sender ? false : 'omarchy-notification-send is not installed'
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 'focus-notify-'));
  try {
    // Stand in for busctl so nothing is shown on screen; record its argv.
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'busctl'), '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done > "$CAPTURE"\necho "u 7"\n');
    chmodSync(join(bin, 'busctl'), 0o755);
    const s = setup(overtimeState({ focusMinutes: 30, endOfFocus: 'overtime' }), {}, 3100);
    s.a.sendNotification("⏳ 5 min of overtime", "It's fine ✨", {
      urgency: 'normal', expireMs: 30000, actions: ['finish', 'snooze'], track: true
    });
    const command = s.out.at(-1).replace(/^A:shell:/, '');
    const capture = join(dir, 'argv.txt');
    const run = spawnSync('/bin/sh', ['-c', command], {
      encoding: 'utf8', env: Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH, CAPTURE: capture })
    });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(existsSync(capture), 'busctl was called: ' + run.stderr);
    const argv = readFileSync(capture, 'utf8');
    assert.ok(argv.includes('omarchy-action'), 'native action sender bypasses DND: ' + argv);
    assert.ok(argv.includes('⏳ 5 min of overtime'), argv);
    assert.ok(argv.includes("It's fine ✨"), argv);
    assert.match(argv, /✅ Finish/);
    assert.match(argv, /😴 10 more min/);
    assert.ok(argv.includes(SCRIPT_PATH), argv);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- review fixes: requests are scoped to their session; one overtime card ----

test('focus-command.sh carries an optional session and rejects malformed ones', () => {
  const home = mkdtempSync(join(tmpdir(), 'focus-command-session-'));
  try {
    const run = (...args) => spawnSync('sh', [script, ...args], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } });
    const file = join(home, '.local/state/omarchy/omarchy-focus-command.json');
    assert.equal(run('finish', '1794333193').status, 0);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).session, 1794333193);
    assert.equal(run('snooze').status, 0);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).session, null);
    for (const bad of ['12x', '0123', '', '1;rm']) assert.equal(run('finish', bad).status, 2, bad);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a button from an earlier session never finishes the current one', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime' };
  const st = overtimeState(settings);
  const s = setup(st, settings, 2800 + 600);
  s.a.applyCommandText(JSON.stringify({ action: 'finish', session: st.startedAt - 1, t: 2800 + 600, id: 'old-card' }));
  assert.equal(s.a.root.timerState.phase, 'overtime', 'stale card ignored');
  s.a.applyCommandText(JSON.stringify({ action: 'finish', session: st.startedAt, t: 2800 + 600, id: 'this-card' }));
  assert.equal(s.a.root.timerState.phase, 'shortBreak');
  // A keybinding has no session and always means "this one".
  const k = setup(st, settings, 2800 + 600);
  k.a.applyCommandText(JSON.stringify({ action: 'finish', session: null, t: 2800 + 600, id: 'key' }));
  assert.equal(k.a.root.timerState.phase, 'shortBreak');
});

test('buttons that act on a session carry its start; start buttons do not', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5 };
  const st = overtimeState(settings);
  const s = setup(st, settings, 2800 + 300);
  s.a.updateClock();
  const reminder = s.out.find(e => e.includes('omarchy-notification-send'));
  assert.ok(reminder.includes(`focus-command.sh' finish ${st.startedAt}`), reminder);
  assert.ok(reminder.includes(`focus-command.sh' snooze ${st.startedAt}`), reminder);
  const idle = setup({ phase: 'idle', lastNudgedAt: 1000 }, { nudgeGapMinutes: 45, chime: false }, 1000 + 45 * 60);
  idle.a.updateClock();
  assert.match(idle.out.find(e => e.includes('omarchy-notification-send')), /focus-command\.sh' start-focus(;| --action|$)/);
});

test('overtime keeps one card: reminders replace it and Finish turns it into the reward', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5, chime: false };
  const s = setup(overtimeState(settings), settings, 2800 + 300);
  s.a.updateClock();
  const first = s.out.find(e => e.includes('omarchy-notification-send'));
  assert.match(first, /omarchy-notification-send -p --app-name/);
  s.a.recordReminderToastId('53\n');
  assert.equal(s.a.root.timerState.reminderToastId, 53);
  s.out.length = 0;
  s.clock.now = 2800 + 600;
  s.a.updateClock();
  assert.match(s.out.find(e => e.includes('omarchy-notification-send')), /omarchy-notification-send -p -r 53 --app-name/);
  s.out.length = 0;
  s.a.handleCommand('finish', 2800 + 610);
  const reward = s.out.find(e => e.includes('🎉 Saved'));
  assert.match(reward, /omarchy-notification-send -r 53 --app-name 'omarchy-action' -u normal/);
  assert.equal(s.a.root.timerState.reminderToastId, null, 'the card id ends with overtime');
});
