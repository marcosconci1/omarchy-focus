import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
function component(name, next) {
  const from = panel.indexOf('    component ' + name + ':');
  const until = panel.indexOf('    component ' + next + ':', from);
  assert.ok(from >= 0 && until > from, name);
  return panel.slice(from, until).replaceAll('Commons.Color.', 'theme.');
}
test('the inactivity threshold shows the duration only in its stepper, with an aligned static label', () => {
  const value = panel.indexOf('value: root.settings.nudgeGapMinutes');
  const start = panel.lastIndexOf('                SettingRow {', value);
  const row = panel.slice(start, value);
  assert.match(row, /label: "Remind after"/);
  assert.match(row, /helper: "Without a focus session\."/);
  assert.doesNotMatch(row, /label:.*nudgeGapMinutes|Layout.leftMargin/);
});

const components = component('StepperButton', 'ToggleSwitch') + component('ToggleSwitch', 'SettingRow')
  + component('SettingRow', 'GroupHeader') + component('Stepper', 'Chip') + component('Chip', 'Divider');

function runQml(body) {
  const scratch = process.env.TMPDIR || join(homedir(), '.hermes/cache/scratch');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'focus-setting-layout-'));
  try {
    copyFileSync(new URL('../Model.js', import.meta.url), join(dir, 'Model.js'));
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import QtQuick.Window
import QtTest
import Quickshell
import "Model.js" as Model
ShellRoot {
 Window {
  id:root; visible:true; width:testWidth+32; height:600; color:"#111111"
  property int testWidth:324
  property var activeEditor:null
  QtObject {id:theme; property color foreground:"#eeeeee"; property color muted:"#888888"; property color accent:"#88aaaa"; property color background:"#111111"}
  TestEvent { id:events }
  ${components}
  function findText(item, value) {
   if(typeof item.text === "string" && item.text === value) return item
   for(var i=0;i<item.children.length;i++){var hit=root.findText(item.children[i],value);if(hit)return hit}
   return null
  }
  ${body}
 }
}`);
    const r = spawnSync('qs', ['--no-color', '-p', dir], { encoding: 'utf8', timeout: 10000,
      env: { ...process.env, QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic', QT_QUICK_BACKEND: 'software' } });
    const output = (r.stdout || '') + (r.stderr || '');
    assert.ok(!r.error, String(r.error || '') + '\n' + output);
    assert.equal(r.status, 0, output);
    assert.doesNotMatch(output, /ReferenceError|TypeError|SyntaxError|binding loop|Cannot assign|Failed to load configuration/i);
    const marker = 'SETTING_FRAME ';
    const frames = output.split('\n').filter(l => l.includes(marker)).map(l => JSON.parse(l.slice(l.indexOf(marker) + marker.length)));
    assert.ok(frames.length, output);
    return frames;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('aligned setting rows give helpers full width, centre controls on labels, and separate adjacent rows', () => {
  const frames = runQml(`
  ColumnLayout {
   id:rows; x:16; y:16; width:root.testWidth; spacing:0
   SettingRow {
    id:reminder; label:"Remind me during overtime"
    helper:"Chime + notification every 5 min of overtime, getting louder."
    Rectangle {id:control; implicitWidth:124; implicitHeight:32}
   }
   SettingRow {
    id:glow; label:"Glow and pulse in overtime"
    helper:"The bar chip breathes faster as overtime grows, then the screen edges glow."
    Rectangle {implicitWidth:40; implicitHeight:22}
   }
  }
  property int step:0
  Timer {interval:90; running:true; repeat:true; onTriggered:{
   var label=root.findText(reminder,reminder.label), helper=root.findText(reminder,reminder.helper), next=root.findText(glow,glow.label)
   var l=label.mapToItem(reminder,0,0), h=helper.mapToItem(reminder,0,0), c=control.mapToItem(reminder,0,0)
   console.log("SETTING_FRAME "+JSON.stringify({width:reminder.width,helperWidth:helper.width,labelCentre:l.y+label.height/2,controlCentre:c.y+control.height/2,top:c.y,bottom:reminder.height-(h.y+helper.height),rowGap:next.mapToItem(rows,0,0).y-(helper.mapToItem(rows,0,0).y+helper.height),controlRight:c.x+control.width}))
   root.step++
   if(root.step===1)root.testWidth=280;else if(root.step===2)root.testWidth=350;else Qt.quit()
  }}
  `);
  assert.equal(frames.length, 3);
  for (const frame of frames) {
    const info = JSON.stringify(frame);
    assert.ok(Math.abs(frame.helperWidth - frame.width) < 0.5, 'helper must span the row: ' + info);
    assert.ok(Math.abs(frame.labelCentre - frame.controlCentre) <= 0.5, 'control must align with the label: ' + info);
    assert.ok(frame.top >= 8 && frame.bottom >= 8 && frame.rowGap >= 16, 'consistent vertical breathing room: ' + info);
    assert.ok(frame.controlRight <= frame.width + 0.5, 'control stays within the row: ' + info);
  }
});

test('real steppers and toggles remain clickable and inline Enter editing still commits', () => {
  const frames = runQml(`
  property int minutes:45
  property bool nudges:true
  ColumnLayout {
   id:rows; x:16; y:16; width:root.testWidth; spacing:0
   SettingRow {label:"Remind me to focus"; helper:"Get a nudge when you have not started a session in a while."
    ToggleSwitch {id:toggle; checked:root.nudges; onToggled: (state) => root.nudges=state}
   }
   SettingRow {id:threshold; label:"Remind after"; helper:"Without a focus session."; visible:root.nudges
    Stepper {id:stepper; minimum:15; suffix:"min"; value:root.minutes
     onPlus:root.minutes+=15; onMinus:root.minutes=Math.max(15,root.minutes-15); onEdited:(n)=>root.minutes=n
    }
   }
  }
  function input(item) {
   if(typeof item.selectAll==="function")return item
   for(var i=0;i<item.children.length;i++){var hit=root.input(item.children[i]);if(hit)return hit}
   return null
  }
  property int step:0
  Timer {interval:90; running:true; repeat:true; onTriggered:{
   console.log("SETTING_FRAME "+JSON.stringify({step:root.step,minutes:root.minutes,enabled:root.nudges,rowVisible:threshold.visible,height:rows.implicitHeight,editing:root.activeEditor!==null}))
   if(root.step===0)events.mouseClick(stepper.children[2],16,16,Qt.LeftButton,Qt.NoModifier,1)
   else if(root.step===1)events.mouseClick(stepper.children[0],16,16,Qt.LeftButton,Qt.NoModifier,1)
   else if(root.step===2){events.mouseClick(stepper.children[1],stepper.children[1].width/2,16,Qt.LeftButton,Qt.NoModifier,1);root.input(root.activeEditor).text="75";events.keyClick(Qt.Key_Return,Qt.NoModifier,1)}
   else if(root.step===3)events.mouseClick(toggle,20,11,Qt.LeftButton,Qt.NoModifier,1)
   else if(root.step===4)events.mouseClick(toggle,20,11,Qt.LeftButton,Qt.NoModifier,1)
   else Qt.quit()
   root.step++
  }}
  `);
  assert.deepEqual(frames.map(f => f.minutes), [45, 60, 45, 75, 75, 75]);
  assert.deepEqual(frames.map(f => f.enabled), [true, true, true, true, false, true]);
  assert.deepEqual(frames.map(f => f.rowVisible), [true, true, true, true, false, true]);
  assert.equal(frames[3].editing, false, 'Enter commits and closes the editor');
  assert.ok(frames[4].height < frames[3].height, 'disabled child rows take no layout space');
  assert.equal(frames[5].height, frames[3].height, 're-enabling restores the original layout');
});

test('the reminder Spotify switch saves through the shell, survives reload, and hides without resetting its choice', () => {
  const label = panel.indexOf('label: "Pause Spotify with reminder"');
  assert.ok(label > 0);
  const start = panel.lastIndexOf('SettingRow {', label);
  const closing = '\n                }';
  const row = panel.slice(start, panel.indexOf(closing, label) + closing.length)
    .replace('SettingRow {', 'SettingRow { id:spotifyReminder;')
    .replace('ToggleSwitch {', 'ToggleSwitch { id:reminderSwitch;');
  const functions = ['persistSettings', 'updateSetting', 'applyLiveDuration'].map(name => {
    const from = panel.indexOf('    function ' + name + '(');
    assert.ok(from >= 0, name);
    return panel.slice(from, panel.indexOf('\n    }', from) + 6);
  }).join('\n');
  const frames = runQml(`
  property var settings:Model.normalizeSettings({pauseSpotifyOnNudge:false,pauseSpotifyOnFocusEnd:true})
  property var timerState:({phase:"focus",endsAt:3600})
  property string saved:""
  property string entryId:""
  property int saves:0
  property var hostWidget:({bar:{shell:{updateEntryInline:function(id,settings){root.saved=JSON.stringify(settings);root.entryId=id;root.saves++}}}})
  ${functions}
  ColumnLayout {id:rows;x:16;y:16;width:root.testWidth;spacing:0
   ${row}
  }
  property int step:0
  Timer {interval:90;running:true;repeat:true;onTriggered:{
   var helper=root.findText(spotifyReminder,spotifyReminder.helper), p=reminderSwitch.mapToItem(spotifyReminder,0,0)
   console.log("SETTING_FRAME "+JSON.stringify({checked:reminderSwitch.checked,visible:spotifyReminder.visible,saves:root.saves,entryId:root.entryId,breakPause:root.settings.pauseSpotifyOnFocusEnd,endsAt:root.timerState.endsAt,width:spotifyReminder.width,helperWidth:helper.width,controlRight:p.x+reminderSwitch.width}))
   if(root.step===0||root.step===1)events.mouseClick(reminderSwitch,20,11,Qt.LeftButton,Qt.NoModifier,1)
   else if(root.step===2)root.settings=Model.normalizeSettings(JSON.parse(root.saved))
   else if(root.step===3){root.settings=Model.normalizeSettings(Object.assign({},root.settings,{nudge:false}));root.testWidth=280}
   else if(root.step===4)root.settings=Model.normalizeSettings(Object.assign({},root.settings,{nudge:true}))
   else Qt.quit()
   root.step++
  }}
  `);
  assert.equal(frames.length, 6);
  assert.deepEqual(frames.map(f => f.checked), [false, true, false, false, false, false]);
  assert.deepEqual(frames.map(f => f.visible), [true, true, true, true, false, true]);
  assert.deepEqual(frames.map(f => f.saves), [0, 1, 2, 2, 2, 2]);
  for (const frame of frames) {
    assert.equal(frame.breakPause, true, 'does not change break/overtime playback');
    assert.equal(frame.endsAt, 3600, 'does not retime a running focus');
    if (frame.saves) assert.equal(frame.entryId, 'io.github.marcosconci1.omarchy-focus');
    assert.ok(Math.abs(frame.helperWidth - frame.width) < 0.5, JSON.stringify(frame));
    assert.ok(frame.controlRight <= frame.width + 0.5, JSON.stringify(frame));
  }
});

test('empty helpers and sessions-mode steppers size correctly beside Preview plus toggle controls', () => {
  const frames = runQml(`
  property bool celebrate:false
  property int previews:0
  ColumnLayout {
   id:rows; x:16; y:16; width:root.testWidth; spacing:0
   SettingRow {id:empty; label:"Focus"; helper:""
    Stepper {id:duration; suffix:"min"; value:30}
   }
   SettingRow {id:sessions; label:"Long break every"; helper:""
    Stepper {id:sessionCount; suffix:"sessions"; value:4}
   }
   SettingRow {id:confetti; label:"Show confetti"; helper:"A small celebration each time you finish a session."
    Row {id:compound; spacing:8
     Chip {id:preview; label:"Preview"; enabled:root.celebrate; onPicked:root.previews++}
     ToggleSwitch {id:sw; checked:root.celebrate; onToggled:(state)=>root.celebrate=state}
    }
   }
  }
  property int step:0
  Timer {interval:90;running:true;repeat:true;onTriggered:{
   var label=root.findText(sessions,sessions.label), p=sessionCount.mapToItem(sessions,0,0), l=label.mapToItem(sessions,0,0), c=compound.mapToItem(confetti,0,0)
   console.log("SETTING_FRAME "+JSON.stringify({step:root.step,width:root.testWidth,emptyHeight:empty.height,durationHeight:duration.height,sessionHeight:sessions.height,labelHeight:label.height,controlHeight:sessionCount.height,labelRight:l.x+label.width,controlLeft:p.x,controlRight:p.x+sessionCount.width,compoundRight:c.x+compound.width,previews:root.previews,enabled:preview.enabled}))
   if(root.step===0){events.mouseClick(preview,preview.width/2,13,Qt.LeftButton,Qt.NoModifier,1);root.testWidth=280}
   else if(root.step===1){events.mouseClick(sw,20,11,Qt.LeftButton,Qt.NoModifier,1);root.testWidth=350}
   else if(root.step===2)events.mouseClick(preview,preview.width/2,13,Qt.LeftButton,Qt.NoModifier,1)
   else if(root.step===3){events.mouseClick(sw,20,11,Qt.LeftButton,Qt.NoModifier,1);events.mouseClick(preview,preview.width/2,13,Qt.LeftButton,Qt.NoModifier,1)}
   else Qt.quit()
   root.step++
  }}
  `);
  assert.equal(frames.length, 5);
  assert.deepEqual(frames.map(f => f.previews), [0, 0, 0, 1, 1], 'disabled Preview never fires');
  assert.deepEqual(frames.map(f => f.enabled), [false, false, true, true, false]);
  for (const f of frames) {
    const info = JSON.stringify(f);
    assert.equal(f.emptyHeight, Math.max(46, f.durationHeight + 20), 'empty helper adds no phantom space: ' + info);
    assert.ok(f.sessionHeight >= Math.max(f.labelHeight, f.controlHeight) + 20, info);
    assert.ok(f.labelRight + 11.5 <= f.controlLeft, info);
    assert.ok(f.controlRight <= f.width + 0.5 && f.compoundRight <= f.width + 0.5, info);
  }
});
