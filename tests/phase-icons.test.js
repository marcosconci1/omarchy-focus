import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

const bar = readFileSync(new URL('../BarWidget.qml', import.meta.url), 'utf8');
function qmlFunction(name) {
  const start = bar.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name + ' must be implemented in the toolbar');
  return bar.slice(start, bar.indexOf('\n    }', start) + 6);
}

const glyphs = { play: '󰐊', timer: '󰔛', mug: '', pause: '󰏤', hourglass: '󰔟' };
test('the toolbar uses the approved native glyph for every phase and prioritizes paused state', () => {
  const root = { timerState: null };
  const ctx = vm.createContext({ root });
  vm.runInContext(qmlFunction('getPhaseIcon'), ctx);
  const phases = { idle: glyphs.play, focus: glyphs.timer, shortBreak: glyphs.mug,
    longBreak: glyphs.mug, ready: glyphs.mug, overtime: glyphs.hourglass, unknown: glyphs.play };
  for (const [phase, expected] of Object.entries(phases)) {
    root.timerState = { phase, pausedAt: null };
    assert.equal(ctx.getPhaseIcon(), expected, phase);
  }
  for (const phase of ['focus', 'shortBreak', 'longBreak']) {
    for (const pausedAt of [0, 1000]) {
      root.timerState = { phase, pausedAt };
      assert.equal(ctx.getPhaseIcon(), glyphs.pause, phase + ' paused at ' + pausedAt);
    }
  }
  root.timerState = null;
  assert.equal(ctx.getPhaseIcon(), glyphs.play);
  root.timerState = {};
  assert.equal(ctx.getPhaseIcon(), glyphs.play);
  root.timerState = { phase: 'focus' };
  assert.equal(ctx.getPhaseIcon(), glyphs.timer, 'an absent pause timestamp is not a pause');
});

test('all approved icons exist in the installed Omarchy monospace font', () => {
  const match = spawnSync('fc-match', ['-f', '%{file}', 'monospace'], { encoding: 'utf8' });
  assert.equal(match.status, 0, match.stderr);
  const query = spawnSync('fc-query', ['-f', '%{charset}', match.stdout], { encoding: 'utf8' });
  assert.equal(query.status, 0, query.stderr);
  const ranges = query.stdout.trim().split(/\s+/).map(token => token.split('-').map(s => parseInt(s, 16)));
  for (const [name, glyph] of Object.entries(glyphs)) {
    const codepoint = glyph.codePointAt(0);
    assert.ok(ranges.some(([from, to = from]) => codepoint >= from && codepoint <= to), name);
  }
});

const scenarios = [
  ['idle', null, 0, glyphs.play, '#eeeeee', '30:00'],
  ['focus', null, 0, glyphs.timer, '#7799aa', '24:38'],
  ['shortBreak', null, 0, glyphs.mug, '#777777', '03:05'],
  ['longBreak', null, 0, glyphs.mug, '#777777', '08:00'],
  ['ready', null, 0, glyphs.mug, '#7799aa', '00:00'],
  ['overtime', null, 1, glyphs.hourglass, '#7799aa', '+07:12'],
  ['overtime', null, 3, glyphs.hourglass, '#ff5544', '+1234:56'],
  ['focus', 1000, 0, glyphs.pause, '#7799aa', '18:42'],
  ['shortBreak', 1000, 0, glyphs.pause, '#777777', '02:10'],
  ['longBreak', 1000, 0, glyphs.pause, '#777777', '05:20']
];

test('real Qt toolbar icons follow state, fit without clipping, and preserve colours and dimming', () => {
  const scratch = process.env.TMPDIR || join(homedir(), '.hermes/cache/scratch');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'focus-phase-icons-'));
  try {
    // Keep Omarchy's actual optical centering/rendering implementation. Only
    // replace singleton defaults; this isolated shell does not load services.
    const optical = readFileSync('/usr/share/omarchy/shell/Ui/OpticalGlyph.qml', 'utf8')
      .replace(/^import qs\.Commons.*\n/gm, '')
      .replace('Style.font.family', '"monospace"')
      .replace('Style.font.body', '13')
      .replace('Commons.Color.foreground', '"#eeeeee"');
    writeFileSync(join(dir, 'OpticalGlyph.qml'), optical);
    const from = bar.indexOf('    RowLayout {');
    const until = bar.indexOf('    MouseArea {', from);
    assert.ok(from >= 0 && until > from);
    const row = bar.slice(from, until).replaceAll('Commons.Style.', 'style.');
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import QtQuick.Layouts
import QtQuick.Window
import Quickshell
ShellRoot {
 Window {
  width:220; height:44; visible:true; color:"#111111"
  Item {
   id:root; anchors.centerIn:parent
   implicitWidth:chipRow.implicitWidth+16; implicitHeight:28
   width:implicitWidth; height:implicitHeight
   property var bar:null
   property var timerState:({phase:"idle",pausedAt:null})
   property string displayTime:"30:00"
   property int stage:0
   property real glow:1
   property var scenarios:${JSON.stringify(scenarios)}
   property int step:0
   QtObject {id:style; property var bar:({iconCanvas:16,iconFont:13,iconSize:12}); property var font:({family:"monospace"})}
   QtObject {id:palette; property color foreground:"#eeeeee"; property color muted:"#777777"; property color accent:"#7799aa"; property color urgent:"#ff5544"}
   ${qmlFunction('getPhaseIcon')}
   ${qmlFunction('getPhaseColor').replaceAll('Commons.Color.', 'palette.')}
   ${row}
   function selectCase() {
    var s=root.scenarios[root.step]
    root.timerState=({phase:s[0],pausedAt:s[1]}); root.stage=s[2]; root.displayTime=s[5]
   }
   Component.onCompleted: selectCase()
   Timer {interval:70; running:true; repeat:true; onTriggered:{
    var left=chipRow.x+phaseIcon.x+(phaseIcon.width-phaseIcon.paintedWidth*phaseIcon.scale)/2
    var top=chipRow.y+phaseIcon.y+(phaseIcon.height-phaseIcon.paintedHeight*phaseIcon.scale)/2
    console.log("PHASE_ICON_FRAME "+JSON.stringify({glyph:phaseIcon.text,color:phaseIcon.color.toString(),iconOpacity:phaseIcon.opacity,timeOpacity:timeText.opacity,paintedWidth:phaseIcon.paintedWidth,paintedHeight:phaseIcon.paintedHeight,left:left,top:top,right:left+phaseIcon.paintedWidth*phaseIcon.scale,bottom:top+phaseIcon.paintedHeight*phaseIcon.scale,labelLeft:chipRow.x+timeText.x,labelRight:chipRow.x+timeText.x+timeText.width,width:root.width,height:root.height}))
    root.step++
    if(root.step>=root.scenarios.length) Qt.quit(); else root.selectCase()
   }}
  }
 }
}`);
    const run = spawnSync('qs', ['--no-color', '-p', dir], { encoding: 'utf8', timeout: 10000,
      env: { ...process.env, QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic', QT_QUICK_BACKEND: 'software' } });
    const output = (run.stdout || '') + (run.stderr || '');
    assert.ifError(run.error);
    assert.equal(run.status, 0, output);
    assert.doesNotMatch(output, /ReferenceError|TypeError|SyntaxError|binding loop|Cannot assign|is not a type|Failed to load configuration/i);
    const marker = 'PHASE_ICON_FRAME ';
    const frames = output.split('\n').filter(l => l.includes(marker)).map(l => JSON.parse(l.slice(l.indexOf(marker) + marker.length)));
    assert.equal(frames.length, scenarios.length, output);
    frames.forEach((frame, i) => {
      const state = scenarios[i];
      const context = JSON.stringify({ state, frame });
      assert.equal(frame.glyph, state[3], context);
      assert.equal(frame.color, state[4], context);
      assert.equal(frame.iconOpacity, state[1] === null ? 1 : 0.4, context);
      assert.equal(frame.timeOpacity, state[1] === null ? 1 : 0.5, context);
      assert.ok(frame.paintedWidth > 0 && frame.paintedHeight > 0, context);
      assert.ok(frame.left >= -0.1 && frame.top >= -0.1, context);
      assert.ok(frame.right <= frame.labelLeft + 0.1, context);
      assert.ok(frame.bottom <= frame.height + 0.1 && frame.labelRight <= frame.width + 0.1, context);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
