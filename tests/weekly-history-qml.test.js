import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';

const at = (d, h = 12) => new Date(2026, 10, d, h).getTime() / 1000;
const fixture = count => [
  { t: at(9), minutes: 25 }, { t: at(9) + 60, minutes: 5, partial: true },
  ...Array.from({ length: count }, (_, i) => ({ t: at(11) + i * 60, minutes: 5 + i })),
  { t: at(12), minutes: 17 },
  { t: at(12) + 60, minutes: 4 }, // below the saved-history threshold
  { t: at(13), minutes: 80 } // future day, not part of this week's progress yet
];

test('timer popup hosts the compact weekly view instead of the session grid', () => {
  const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
  assert.match(panel, /WeeklyHistory\s*\{/);
  assert.match(panel, /logEntries:\s*root\.logEntries/);
  assert.doesNotMatch(panel, /id:\s*heatGrid\b/);
});

test('compact weekly view renders real totals, high counts, selection, empty and live states in Qt', () => {
  const component = readFileSync(new URL('../WeeklyHistory.qml', import.meta.url), 'utf8');
  assert.ok(component.includes('This week'));
  const scratch = process.env.TMPDIR || join(homedir(), '.hermes/cache/scratch');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'weekly-history-qt-'));
  const snapshots = [];
  try {
    for (const file of ['WeeklyHistory.qml', 'Model.js', 'copy.js']) copyFileSync(new URL('../' + file, import.meta.url), join(dir, file));
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import QtQuick.Window
import Quickshell
ShellRoot {
 Window {
  id: window
  width: 350; height: weekly.implicitHeight; visible: true; color: "#111111"
  WeeklyHistory {
   id: weekly; width: parent.width
   clockEnabled: false
   calendarNow: ${at(12)}
   logEntries: ${JSON.stringify(fixture(20))}
   timerState: ({phase:"idle",pausedAt:null})
  }
  function find(item, name) {
   if (item.objectName === name) return item
   for (var i = 0; i < item.children.length; i++) { var f = find(item.children[i], name); if (f) return f }
   return null
  }
  property int step: 0
  property bool settled: false
  function change() {
   if (step === 1) weekly.selectDay(2)
   if (step === 2) weekly.selectDay(6)
   if (step === 3) weekly.logEntries = ${JSON.stringify(fixture(100))}
   if (step === 4) weekly.calendarNow = ${at(16)}
   if (step === 5) { weekly.calendarNow = ${at(12)}; weekly.logEntries = []; weekly.timerState = ({phase:"focus",pausedAt:null}) }
   if (step === 6) weekly.timerState = ({phase:"focus",pausedAt:1000})
   if (step === 7) { weekly.logEntries = ${JSON.stringify(fixture(8))}; weekly.selectDay(2); window.width = 300 }
   if (step === 8) weekly.timerState = ({phase:"overtime",pausedAt:null})
   if (step === 9) weekly.timerState = ({phase:"overtime",pausedAt:1000})
   // Port the old high-count grid indicator regression to the current view.
   if (step === 10) { weekly.calendarNow = ${at(11)}; weekly.logEntries = ${JSON.stringify(fixture(100))}; weekly.selectDay(2); weekly.timerState = ({phase:"focus",pausedAt:null}) }
   if (step === 11) weekly.timerState = ({phase:"focus",pausedAt:1000})
   if (step === 12) weekly.timerState = ({phase:"overtime",pausedAt:null})
   if (step === 13) weekly.timerState = ({phase:"overtime",pausedAt:1000})
  }
  function snapshot() {
   var bars = []
   for (var i = 0; i < 7; i++) {
    var col = find(weekly,"weeklyDay" + i), bar = find(col,"weeklyBar"), count = find(col,"weeklyCount")
    var pos = col.mapToItem(window.contentItem,0,0)
    bars.push({count:count.text,countWidth:count.contentWidth,width:col.width,x:pos.x,barHeight:bar.height,future:col.future,active:col.active})
   }
   console.log("WEEKLY_FRAME " + JSON.stringify({step:step,width:window.width,height:window.height,componentHeight:weekly.implicitHeight,
    totalMinutes:find(weekly,"weeklyTotalMinutes").text,totalSessions:find(weekly,"weeklyTotalSessions").text,
    period:find(weekly,"weeklyPeriod").text,detail:find(weekly,"weeklyDetail").text,
    selected:weekly.selectedDay,today:weekly.summary.todayIndex,bars:bars}))
  }
  Timer { interval:100; repeat:true; running:true; onTriggered:{
   if (!window.settled) { window.change(); window.settled=true }
   else {
    window.snapshot(); window.step++; window.settled=false
    if (window.step === 14) Qt.quit()
   }
  } }
 }
}
`);
    const run = spawnSync('qs', ['--no-color', '-p', dir], { encoding:'utf8', timeout:15000,
      env:{...process.env,QT_QPA_PLATFORM:'offscreen',QT_QPA_PLATFORMTHEME:'generic',QT_QUICK_BACKEND:'software'} });
    const output = (run.stdout || '') + (run.stderr || '');
    assert.ifError(run.error);
    assert.equal(run.status,0,output);
    assert.doesNotMatch(output,/ReferenceError|TypeError|binding loop|failed to load|Cannot assign/i);
    for (const line of output.split('\n').filter(l=>l.includes('WEEKLY_FRAME '))) snapshots.push(JSON.parse(line.slice(line.indexOf('WEEKLY_FRAME ')+13)));
    assert.equal(snapshots.length,14,output);
    const sum = n => 25 + 5 + 17 + Array.from({length:n},(_,i)=>5+i).reduce((a,b)=>a+b,0);
    const duration = minutes => minutes < 60 ? minutes+'m' : Math.floor(minutes/60)+'h '+String(minutes%60).padStart(2,'0')+'m';
    assert.equal(snapshots[0].totalMinutes,duration(sum(20)));
    assert.equal(snapshots[0].totalSessions,'23');
    assert.match(snapshots[0].period,/Nov 9.*15/);
    assert.equal(snapshots[0].selected,3);
    assert.equal(snapshots[1].selected,2);
    assert.match(snapshots[1].detail,/Wed, Nov 11 · 20 sessions/);
    assert.ok(snapshots[1].detail.includes(duration(sum(20)-47)));
    assert.equal(snapshots[2].selected,3,'future selection clamps to today');
    assert.equal(snapshots[3].bars[2].count,'100');
    assert.equal(snapshots[3].totalSessions,'103');
    assert.equal(snapshots[3].totalMinutes,duration(sum(100)));
    assert.equal(snapshots[4].totalSessions,'0','week rollover refreshes without touching the log');
    assert.equal(snapshots[4].selected,0);
    assert.equal(snapshots[5].totalMinutes,'0m');
    assert.equal(snapshots[5].bars[3].active,true,'first active focus has an indicator even without saved history');
    assert.equal(snapshots[6].bars[3].active,false,'pause switches off active indicator');
    assert.equal(snapshots[7].bars[2].count,'8');
    assert.equal(snapshots[8].bars[3].active,true,'unpaused overtime is still active focus work');
    assert.equal(snapshots[9].bars[3].active,false,'paused overtime is not active');
    for (const [index, active] of [[10,true],[11,false],[12,true],[13,false]]) {
      assert.equal(snapshots[index].today,2);
      assert.equal(snapshots[index].bars[2].count,'100','high saved counts remain exact');
      assert.equal(snapshots[index].bars[2].active,active,'activity does not disappear or leak through pause at high counts');
      assert.match(snapshots[index].detail,/Wed, Nov 11 · 100 sessions/);
    }
    for (const frame of snapshots) {
      assert.ok(frame.height > 0 && frame.height < 330,JSON.stringify(frame));
      assert.equal(frame.bars.length,7);
      for (const bar of frame.bars) {
        assert.ok(bar.countWidth <= bar.width,JSON.stringify(bar));
        assert.ok(bar.x >= -0.01 && bar.x + bar.width <= frame.width + .01,JSON.stringify(bar));
        assert.ok(bar.barHeight >= 0 && bar.barHeight <= 108);
        if (bar.future) { assert.equal(bar.count,'—'); assert.equal(bar.barHeight,0); }
      }
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
