import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function fn(name) {
  const start = panel.indexOf('    function ' + name + '(');
  assert.ok(start >= 0, name);
  return panel.slice(start, panel.indexOf('\n    }', start) + 6);
}

test('real Qt sender keeps overtime cards and their replacements visible under DND', () => {
  const scratch = process.env.TMPDIR || join(homedir(), '.hermes/cache/scratch');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'focus-dnd-qml-'));
  try {
    for (const file of ['Effects.js', 'copy.js']) copyFileSync(new URL('../' + file, import.meta.url), join(dir, file));
    const policy = readFileSync('/usr/share/omarchy/shell/plugins/notifications/Delivery.js', 'utf8')
      .replace(/^\.(pragma|import).*\n/gm, '');
    writeFileSync(join(dir, 'Delivery.js'), policy);
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
import "Effects.js" as Effects
import "copy.js" as Copy
import "Delivery.js" as Delivery
ShellRoot {
 id:root
 property var timerState:({phase:"overtime",startedAt:1000,reminderToastId:null})
 property string commandScriptPath:"/plugin/bin/focus-command.sh"
 property var commands:[]
 function runShellCommand(command) { root.commands.push(command) }
 QtObject {
  id:toastProc
  property bool running:false
  property bool autoCapture:true
  property var command:[]
  onRunningChanged: if(running && autoCapture) { root.commands.push(command[2]); running=false }
 }
 ${['shellQuote','notificationActionArgs','sendNotification','sendNotificationSpec','sendOvertimeCard'].map(fn).join('\n')}
 Component.onCompleted: {
  sendOvertimeCard({title:"Focus complete",body:"Choose",urgency:"normal",actions:["finish","snooze"]})
  sendNotification("Saved", "Done", {replaceId:53})
  sendNotification("Quiet progress", "Done", {})
  toastProc.autoCapture=false; toastProc.running=true
  sendOvertimeCard({title:"Next prompt",body:"Choose again",urgency:"normal",actions:["finish","snooze"]})
  var apps=root.commands.map(function(command) { return command.match(/--app-name '([^']+)'/)[1] })
  var visible=apps.map(function(app) {return Delivery.quietReason({app:app,urgency:1},true)===""})
  var buttons=root.commands[0].indexOf("finish 1000")>=0 && root.commands[0].indexOf("snooze 1000")>=0
   && root.commands[3].indexOf("finish 1000")>=0 && root.commands[3].indexOf("snooze 1000")>=0
  console.log("DND_SENDER_RESULT "+JSON.stringify({apps:apps,visible:visible,buttons:buttons}))
  Qt.callLater(Qt.quit)
 }
}`);
    const result = spawnSync('qs', ['--no-color', '-p', dir], { encoding: 'utf8', timeout: 10000,
      env: { ...process.env, QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic', QT_QUICK_BACKEND: 'software' } });
    const output = (result.stdout || '') + (result.stderr || '');
    assert.ifError(result.error);
    assert.equal(result.status, 0, output);
    assert.doesNotMatch(output, /ReferenceError|TypeError|SyntaxError|Failed to load configuration|Cannot assign/i);
    const marker = 'DND_SENDER_RESULT ';
    const line = output.split('\n').find(line => line.includes(marker));
    assert.ok(line, output);
    assert.deepEqual(JSON.parse(line.slice(line.indexOf(marker) + marker.length)), {
      apps: ['omarchy-action', 'omarchy-action', 'Focus', 'omarchy-action'],
      visible: [true, true, false, true], buttons: true
    }, output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
