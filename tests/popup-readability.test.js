import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
const bar = readFileSync(new URL('../BarWidget.qml', import.meta.url), 'utf8');
function fn(source,name) {
  const start=source.indexOf('    function '+name+'(');
  assert.ok(start>=0);
  return source.slice(start,source.indexOf('\n    }',start)+6);
}
const colors={foreground:'#eeeeee',muted:'#555555',accent:'#777777',urgent:'#ff5544'};

test('popup stays readable during focus, breaks and pause while toolbar retains its subdued palette',()=>{
  const p=vm.createContext({root:{timerState:{}},Commons:{Color:colors}});
  const b=vm.createContext({root:{timerState:{}},Commons:{Color:colors}});
  vm.runInContext(fn(panel,'getPhaseColor'),p);
  vm.runInContext(fn(bar,'getPhaseColor'),b);
  for(const phase of ['focus','shortBreak','longBreak','ready','idle']) {
    p.root.timerState={phase,pausedAt:null};
    assert.equal(p.getPhaseColor(),colors.foreground,phase);
    p.root.timerState.pausedAt=1000;
    assert.equal(p.getPhaseColor(),colors.foreground,phase+' paused');
  }
  p.root.timerState={phase:'overtime',pausedAt:null};
  assert.equal(p.getPhaseColor(),colors.urgent,'keep the bright overtime urgency cue');
  b.root.timerState={phase:'focus',pausedAt:null};
  assert.equal(b.getPhaseColor(),colors.accent);
  b.root.timerState={phase:'shortBreak',pausedAt:null};
  assert.equal(b.getPhaseColor(),colors.muted);
});

function textBlock(after) {
  const from=panel.indexOf('            Text {',panel.indexOf(after));
  let depth=0,end=from;
  for(let i=panel.indexOf('{',from);i<panel.length;i++) {
    if(panel[i]==='{')depth++;
    if(panel[i]==='}'&&--depth===0){end=i+1;break;}
  }
  return panel.slice(from,end);
}

test('real popup phase/countdown Text objects render at full opacity, including paused focus',()=>{
  const label=textBlock('// Phase label').replace('Text {','Text { id: phaseLabel;');
  const clock=textBlock('// Countdown dominates').replace('Text {','Text { id: countdown;');
  const scratch=process.env.TMPDIR || join(homedir(),'.hermes/cache/scratch');
  mkdirSync(scratch,{recursive:true});
  const dir=mkdtempSync(join(scratch,'popup-readability-'));
  try {
    writeFileSync(join(dir,'shell.qml'),`import QtQuick
import QtQuick.Layouts
import QtQuick.Window
import Quickshell
ShellRoot {
 Window {
  id:root; width:350; height:180; visible:true
  property var timerState: ({phase:"focus",pausedAt:null})
  property string displayTime:"29:47"
  QtObject {id:theme; property color foreground:"#eeeeee"; property color muted:"#555555"; property color accent:"#777777"; property color urgent:"#ff5544"}
  ${fn(panel,'getPhaseColor').replaceAll('Commons.Color.','theme.')}
  ${fn(panel,'getPhaseLabel')}
  ColumnLayout { anchors.fill:parent
   ${label.replaceAll('Commons.Color.','theme.')}
   ${clock.replaceAll('Commons.Color.','theme.')}
  }
  property int step:0
  Timer {interval:100; repeat:true; running:true; onTriggered:{
   console.log('POPUP_FRAME '+JSON.stringify({paused:root.timerState.pausedAt,clock:countdown.opacity,label:phaseLabel.opacity,color:countdown.color.toString()}))
   if(root.step===0){root.timerState=({phase:"focus",pausedAt:1000});root.step++}else Qt.quit()
  }}
 }
}`);
    const r=spawnSync('qs',['--no-color','-p',dir],{encoding:'utf8',timeout:10000,env:{...process.env,QT_QPA_PLATFORM:'offscreen',QT_QPA_PLATFORMTHEME:'generic',QT_QUICK_BACKEND:'software'}});
    const out=(r.stdout||'')+(r.stderr||'');
    assert.ifError(r.error);assert.equal(r.status,0,out);
    assert.doesNotMatch(out,/ReferenceError|TypeError|binding loop|Cannot assign/i);
    const frames=out.split('\n').filter(l=>l.includes('POPUP_FRAME ')).map(l=>JSON.parse(l.slice(l.indexOf('POPUP_FRAME ')+12)));
    assert.equal(frames.length,2,out);
    assert.deepEqual(frames.map(frame=>frame.paused),[null,1000],'the real Text objects must be checked before and after pausing');
    for(const frame of frames) {assert.equal(frame.clock,1,JSON.stringify(frame));assert.equal(frame.label,1,JSON.stringify(frame));assert.equal(frame.color,'#eeeeee');}
  } finally {rmSync(dir,{recursive:true,force:true});}
});
