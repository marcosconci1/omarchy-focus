import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import * as Model from '../Model.js';
import * as Effects from '../Effects.js';
import * as Copy from '../copy.js';
import { loadCoordinator } from './support/coordinator.js';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function qmlFunction(name, source = panel) {
  const start = source.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n    }', start) + 6);
}
function runtime(settingsIn, state, now) {
  const events = [];
  const clock = { now };
  let diskText = '';
  const root = {
    timerState: Object.assign({}, Model.DEFAULT_STATE, state),
    settings: Model.normalizeSettings(settingsIn),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logEntries: [], logRecords: [], stateLoaded: true, bootSeeded: true, lastCommandId: '',
    atBreakpoint: true, away: false, nudgeDueSince: 0, overtimeDueSince: 0, awayAfterSeconds: 300,
    commandScriptPath: '/plugin/bin/focus-command.sh', chimeFilePath: '/plugin/cue.wav',
    remainingSeconds: 0, overtimeStage: 0, pendingSavedSession: null, heatmapCounts: [], logText: '', logTxReadResult: null, logTxWriteResult: null,
    pauseSpotify() {},
    celebrationRequested(key) { events.push(key); }
  };
  const logTxFile = {
    reload() {},
    text() { root.logTxReadResult = { ok: true, text: diskText, error: null }; return diskText; },
    setText(text) { diskText = text; root.logTxWriteResult = { ok: true, error: null }; }
  };
  const context = vm.createContext({ root, Model, Effects, Copy, Coordinator: loadCoordinator(),
    console: { warn() {}, log() {} }, Date: { now: () => clock.now * 1000 },
    persistState() {}, executeEffects() {}, logFile: { setText() {} }, logTxFile, runShellCommand() {}
  });
  context.toastProc = { command: [], running: false };
  for (const name of ['shellQuote', 'notificationActionArgs', 'sendNotification', 'sendNotificationSpec',
    'sendOvertimeCard', 'recordReminderToastId', 'phaseEndNotification', 'chimePlaybackCommand', 'playChime',
    'playChimeTimes', 'isFileNotFoundError', 'publishLogText', 'runLogTransaction', 'recordLoggedSession', 'transitionToState', 'updateClock', 'handleCommand']) {
    vm.runInContext(qmlFunction(name), context);
  }
  root.transitionToState = context.transitionToState;
  return { root, events, context, at(t) { clock.now = t; context.updateClock(); } };
}

const focusAt = (settings, t) => Model.startFocus(Model.DEFAULT_STATE, settings, t);

test('a session that ends on its own requests one celebration, popup closed or not', () => {
  for (const endOfFocus of ['ready', 'auto']) {
    const settings = { focusMinutes: 30, endOfFocus, confetti: true };
    const r = runtime(settings, focusAt(settings, 1000), 1000);
    r.at(2800);
    assert.deepEqual(r.events, ['1000'], endOfFocus);
  }
});

test('overtime celebrates when Finish saves the session, not at 0:00', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', confetti: true };
  const r = runtime(settings, focusAt(settings, 1000), 1000);
  r.at(2800);
  assert.deepEqual(r.events, [], 'nothing saved yet at 0:00');
  r.context.handleCommand('finish', 3400);
  assert.deepEqual(r.events, ['1000']);
});

test('a partial session (ended before 0:00) is never celebrated', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'overtime', confetti: true, minLoggedMinutes: 5 };
  const r = runtime(settings, focusAt(settings, 1000), 2200);
  r.context.handleCommand('finish', 2200);
  assert.equal(r.root.timerState.phase, 'shortBreak');
  assert.deepEqual(r.events, []);
});

test('the confetti toggle suppresses the celebration', () => {
  const settings = { focusMinutes: 30, endOfFocus: 'auto', confetti: false };
  const r = runtime(settings, focusAt(settings, 1000), 1000);
  r.at(2800);
  assert.deepEqual(r.events, []);
});

test('preview preserves real-session deduplication through Finish and emits each request key', () => {
  const source = readFileSync(new URL('../ConfettiOverlay.qml', import.meta.url), 'utf8');
  const events = [];
  const deferred = [];
  const root = {
    lastSessionKey: '', pendingBurst: false, celebrating: false,
    celebrationStarted(key) { events.push(key); }
  };
  const context = vm.createContext({ root,
    canvas: { available: true, width: 800, height: 600, fire() {} },
    watchdog: { restart() {}, stop() {} },
    Qt: { callLater(fn) { deferred.push(fn); }, point(x, y) { return { x, y }; } }
  });
  for (const name of ['celebrate', 'launch', 'finish']) {
    vm.runInContext(qmlFunction(name, source), context);
    root[name] = context[name];
  }
  const flush = () => { while (deferred.length) deferred.shift()(); };

  root.celebrate('1000'); // Overtime completion.
  flush();
  root.finish();
  root.celebrate('preview-123');
  const keyAfterPreviewRequest = root.lastSessionKey;
  flush();
  const keyAfterPreviewLaunch = root.lastSessionKey;
  root.finish();
  root.celebrate('1000'); // Finish requests the already-celebrated session.
  flush();

  assert.deepEqual(events, ['1000', 'preview-123']);
  assert.equal(keyAfterPreviewRequest, '1000');
  assert.equal(keyAfterPreviewLaunch, '1000');
  assert.equal(root.lastSessionKey, '1000');

  root.celebrate('2000');
  flush();
  assert.deepEqual(events, ['1000', 'preview-123', '2000']);
  assert.equal(root.lastSessionKey, '2000');
});

test('vendored effect paints visible particles without opening the focus popup and deduplicates session keys', {
  skip: spawnSync('qs', ['--version']).error ? 'Quickshell is not installed' : false
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'focus-confetti-render-'));
  try {
    mkdirSync(join(dir, 'vendor'), { recursive: true });
    const native = process.env.FOCUS_NATIVE_EFFECT_TEST === '1';
    let overlaySource = readFileSync(new URL('../ConfettiOverlay.qml', import.meta.url), 'utf8');
    if (!native) {
      // Offscreen Qt has no layer-shell backend. Keep the real animation and
      // lifecycle code, using a standard window only for the pixel test.
      // Run FOCUS_NATIVE_EFFECT_TEST=1 to exercise the unmodified layer surface.
      overlaySource = overlaySource.replace('PanelWindow {', 'Window {\n    width: 800\n    height: 600')
        .replace('import Quickshell.Wayland', 'import QtQuick.Window')
        .replace(/^    exclusionMode:.*\n/gm, '')
        .replace(/^    anchors \{.*\n/gm, '')
        .replace(/^    mask:.*\n/gm, '')
        .replace(/^    WlrLayershell\..*\n/gm, '');
    }
    writeFileSync(join(dir, 'ConfettiOverlay.qml'), overlaySource);
    copyFileSync(new URL('../vendor/ConfettiCanvas.qml', import.meta.url), join(dir, 'vendor/ConfettiCanvas.qml'));
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
ShellRoot {
  id: harness
  property int starts: 0
  property int painted: 0
  ConfettiOverlay {
   id: overlay
   ${native ? 'screen: Quickshell.screens[0]' : ''}
   onCelebrationStarted: harness.starts++
  }
  function findCanvas(item) {
   if (item.objectName === "focusConfettiCanvas") return item
   for (var i = 0; i < item.children.length; i++) {
    var found = findCanvas(item.children[i]); if (found) return found
   }
   return null
  }
  Timer { interval: 150; running: true; onTriggered: {
    overlay.celebrate("session-one"); overlay.celebrate("session-one")
  } }
  Timer {
   interval: 550; running: true
   onTriggered: {
    var canvas = harness.findCanvas(overlay.contentItem)
    if (canvas && overlay.visible && canvas.available) {
     var data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
     for (var i = 3; i < data.length; i += 4) if (data[i] > 0) harness.painted++
    }
    console.log("CONFETTI_DIAG", "size", overlay.width, overlay.height, "pending", overlay.pendingBurst,
      "canvas", !!canvas, canvas ? canvas.available : false, canvas ? canvas.width : 0, canvas ? canvas.height : 0)
    console.log("CONFETTI_FRAME", harness.painted, "STARTS", harness.starts, "VISIBLE", overlay.visible)
   }
  }
  Timer {
   interval: 5200; running: true
   onTriggered: {
    console.log(harness.painted > 20 && harness.starts === 1 && !overlay.visible ? "CONFETTI_RENDER_OK" : "CONFETTI_RENDER_FAIL")
    Qt.quit()
   }
  }
}
`);
    const env = Object.assign({}, process.env, {
      QT_QPA_PLATFORM: native ? 'wayland' : 'offscreen', QT_QPA_PLATFORMTHEME: 'generic'
    });
    if (!native) env.QT_QUICK_BACKEND = 'software';
    const result = spawnSync('qs', ['--no-color', '-p', dir], { encoding: 'utf8', timeout: 10000, env });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    assert.match(output, /CONFETTI_RENDER_OK/, output);
    t.diagnostic(output.match(/CONFETTI_FRAME[^\n]*/)[0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
