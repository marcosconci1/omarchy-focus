import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function qmlFunction(name) {
  const start = panel.indexOf('    function ' + name + '(');
  assert.ok(start >= 0, name);
  // Inject only the wall-clock seam; execute the actual routing in Qt.
  return panel.slice(start, panel.indexOf('\n    }', start) + 6)
    .replace('Math.floor(Date.now() / 1000)', 'root.testNow');
}

test('real Qt repeats pause-prompt-resume while enforcing snooze request guards', () => {
  const scratch = process.env.TMPDIR || join(homedir(), '.hermes/cache/scratch');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'snooze-spotify-'));
  try {
    for (const file of ['Model.js', 'Effects.js', 'Coordinator.js', 'copy.js']) {
      copyFileSync(new URL('../' + file, import.meta.url), join(dir, file));
    }
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
import "Model.js" as Model
import "Effects.js" as Effects
import "Coordinator.js" as Coordinator
import "copy.js" as Copy
ShellRoot {
    id: root
    property var timerState: ({})
    property var settings: ({})
    property var effectsState: ({})
    property bool stateLoaded: true
    property string lastCommandId: ""
    property var commands: []
    property int writes: 0
    property double testNow: 0
    property bool atBreakpoint: true
    property bool away: false
    property int nudgeDueSince: 0
    property int overtimeDueSince: 0
    property int remainingSeconds: 0
    property int overtimeStage: 0
    property int prompts: 0
    function persistState() { root.writes++ }
    function sendNotificationSpec(spec) {}
    function sendOvertimeCard(spec) { root.prompts++ }
    function transitionToState(state, now) { root.timerState = state }
    function runShellCommand(command) { root.commands.push(command) }
    ${['pauseSpotify', 'resumeSpotify', 'handleCommand', 'applyCommandText', 'updateClock'].map(qmlFunction).join('\n')}
    function request(id, now, session) {
        applyCommandText(JSON.stringify({action:"snooze",id:id,t:now,session:session}))
    }
    Component.onCompleted: {
        var now = Math.floor(Date.now() / 1000)
        root.testNow = now
        root.settings = Model.normalizeSettings({focusMinutes:30,endOfFocus:"overtime",pauseSpotifyOnFocusEnd:true,chime:false})
        var overtime = Model.tick(Model.startFocus(Model.DEFAULT_STATE, root.settings, now - 1800), root.settings, now).state
        root.timerState = overtime
        request("accepted", now, overtime.startedAt)
        request("accepted", now, overtime.startedAt)
        var accepted = root.commands.length === 1 && root.commands[0].indexOf("playerctl -p") >= 0
            && root.commands[0].indexOf(" play ") >= 0 && root.writes === 1
            && root.timerState.phase === "overtime" && root.timerState.overtimeSnoozes === 1
            && root.timerState.overtimeSnoozeUntil === now + 600
            && root.effectsState.spotifyPausedByUs === false
        root.timerState = overtime
        request("wrong-session", now, overtime.startedAt - 1)
        request("stale", now - 121, overtime.startedAt)
        root.timerState = Object.assign({}, overtime, {overtimeSnoozes:2})
        request("exhausted", now, overtime.startedAt)
        root.timerState = Object.assign({}, overtime, {phase:"shortBreak"})
        request("break", now, overtime.startedAt)
        var rejected = root.commands.length === 1 && root.writes === 1
        root.timerState = overtime
        root.settings = Object.assign({}, root.settings, {pauseSpotifyOnFocusEnd:false})
        request("disabled", now, overtime.startedAt)
        var disabled = root.commands.length === 1 && root.writes === 2 && root.timerState.overtimeSnoozes === 1
        root.settings = Object.assign({}, root.settings, {pauseSpotifyOnFocusEnd:true,nudge:false,overtimeReminderMinutes:5})
        root.timerState = overtime
        root.commands = []
        root.testNow = now
        request("cycle-first", now, overtime.startedAt)
        root.testNow = now + 599
        updateClock()
        var held = root.commands.length === 1 && root.prompts === 0
        root.testNow = now + 600
        updateClock()
        updateClock()
        request("cycle-second", root.testNow, overtime.startedAt)
        root.testNow = now + 1200
        updateClock()
        var kinds = root.commands.map(function(cmd) { return cmd.indexOf(" pause ") >= 0 ? "pause" : cmd.indexOf(" play ") >= 0 ? "play" : "other" })
        var cycle = held && JSON.stringify(kinds) === JSON.stringify(["play","pause","play","pause"])
            && root.prompts === 2 && root.timerState.phase === "overtime" && root.timerState.overtimeSnoozes === 2
        console.log("SNOOZE_SPOTIFY_RESULT " + JSON.stringify({accepted:accepted,rejected:rejected,disabled:disabled,cycle:cycle}))
        Qt.callLater(Qt.quit)
    }
}`);
    const r = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8', timeout: 10000,
      env: { ...process.env, QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic', QT_QUICK_BACKEND: 'software' }
    });
    const output = (r.stdout || '') + (r.stderr || '');
    assert.ifError(r.error);
    assert.equal(r.status, 0, output);
    assert.doesNotMatch(output, /ReferenceError|TypeError|SyntaxError|Failed to load configuration|Cannot assign/i);
    const line = output.split('\n').find(line => line.includes('SNOOZE_SPOTIFY_RESULT '));
    assert.ok(line, output);
    const result = JSON.parse(line.slice(line.indexOf('SNOOZE_SPOTIFY_RESULT ') + 'SNOOZE_SPOTIFY_RESULT '.length));
    assert.deepEqual(result, { accepted: true, rejected: true, disabled: true, cycle: true }, output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
