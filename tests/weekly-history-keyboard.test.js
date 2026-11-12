import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';

const at = day => new Date(2026,10,day,12).getTime()/1000;
function run(actions, now) {
  const scratch=process.env.TMPDIR || join(homedir(),'.hermes/cache/scratch');
  mkdirSync(scratch,{recursive:true});
  const dir=mkdtempSync(join(scratch,'weekly-keyboard-'));
  try {
    for (const f of ['WeeklyHistory.qml','Model.js','copy.js']) copyFileSync(new URL('../'+f,import.meta.url),join(dir,f));
    writeFileSync(join(dir,'shell.qml'),`import QtQuick
import QtQuick.Window
import QtTest
import Quickshell
ShellRoot {
 Window {
  id:window; width:350; height:weekly.implicitHeight+50; visible:true
  WeeklyHistory {id:weekly; width:parent.width; clockEnabled:false; calendarNow:${now}}
  TextInput { id:outside; objectName:"outsideField"; y:weekly.height+8; width:100; height:25; text:"outside"; activeFocusOnTab:true }
  TestEvent { id:events }
  function find(item,name) {
   if(item.objectName===name)return item
   for(var i=0;i<item.children.length;i++){var f=find(item.children[i],name);if(f)return f}
   return null
  }
  function clickDay(n){var d=find(weekly,"weeklyDay"+n);events.mouseClick(d,d.width/2,50,Qt.LeftButton,Qt.NoModifier,1)}
  property int step:0
  property bool settled:false
  function action(){${actions.map((a,i)=>`if(step===${i}){${a}}`).join('\n')}}
  Timer {interval:80; running:true; repeat:true; onTriggered:{
   if(!window.settled){window.requestActivate();window.action();window.settled=true}
   else {console.log("WEEKLY_KEYS "+JSON.stringify({step:window.step,selected:weekly.selectedDay,focus:window.activeFocusItem ? window.activeFocusItem.objectName : "",chartFocus:weekly.activeFocus}));window.step++;window.settled=false;if(window.step===${actions.length})Qt.quit()}
  }}
 }
}`);
    const r=spawnSync('qs',['--no-color','-p',dir],{encoding:'utf8',timeout:15000,env:{...process.env,QT_QPA_PLATFORM:'offscreen',QT_QPA_PLATFORMTHEME:'generic',QT_QUICK_BACKEND:'software'}});
    const output=(r.stdout||'')+(r.stderr||'');
    assert.ifError(r.error);assert.equal(r.status,0,output);
    assert.doesNotMatch(output,/ReferenceError|TypeError|binding loop|failed to load|Cannot assign/i);
    const frames=output.split('\n').filter(l=>l.includes('WEEKLY_KEYS ')).map(l=>JSON.parse(l.slice(l.indexOf('WEEKLY_KEYS ')+12)));
    assert.equal(frames.length,actions.length,output);
    return frames;
  } finally {rmSync(dir,{recursive:true,force:true});}
}

test('real mouse, Tab, Shift+Tab, h/l and arrows keep weekly selection synchronized with focus',()=>{
  const frames=run([
    'window.clickDay(0)',
    'events.keyClick(Qt.Key_Tab,Qt.NoModifier,1)',
    'events.keyClick(Qt.Key_Tab,Qt.ShiftModifier,1)',
    'events.keyClick(Qt.Key_Right,Qt.NoModifier,1)',
    'events.keyClick(Qt.Key_L,Qt.NoModifier,1)',
    'events.keyClick(Qt.Key_H,Qt.NoModifier,1)',
    'events.keyClick(Qt.Key_End,Qt.NoModifier,1)',
    'events.keyClick(Qt.Key_Tab,Qt.NoModifier,1)',
    'events.keyClick(Qt.Key_Tab,Qt.ShiftModifier,1)'
  ],at(12));
  const indices=[0,1,0,1,2,1,3,3,3];
  frames.forEach((f,i)=>{
    assert.equal(f.selected,indices[i],JSON.stringify(f));
    assert.equal(f.focus,i===7?'outsideField':'weeklyDay'+indices[i],JSON.stringify(f));
  });
});

test('week rollover restores chart-owned focus but never steals focus from another field',()=>{
  const frames=run([
    'window.clickDay(6)',
    `weekly.calendarNow=${at(16)}`,
    'events.keyClick(Qt.Key_L,Qt.NoModifier,1)',
    `outside.forceActiveFocus();weekly.calendarNow=${at(23)}`
  ],at(15));
  assert.equal(frames[0].focus,'weeklyDay6');
  assert.equal(frames[1].selected,0);
  assert.equal(frames[1].focus,'weeklyDay0',JSON.stringify(frames[1]));
  assert.equal(frames[2].focus,'weeklyDay0','h/l still reaches the chart after rollover');
  assert.equal(frames[3].focus,'outsideField','no focus theft on a background rollover');
});
