import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import * as Model from '../Model.js';

const settings = { focusMinutes: 30, endOfFocus: 'overtime', overtimeReminderMinutes: 5 };
const overtime = () => Model.tick(Model.startFocus(Model.DEFAULT_STATE, settings, 1000), settings, 2800).state;

test('overtime stage escalates from calm to urgent with the reminder gap', () => {
  const st = overtime();
  assert.equal(Model.overtimeStage(Model.normalizeState({ phase: 'focus' }), settings, 2800), 0);
  assert.equal(Model.overtimeStage(st, settings, 2800), 1);
  assert.equal(Model.overtimeStage(st, settings, 2800 + 299), 1);
  assert.equal(Model.overtimeStage(st, settings, 2800 + 300), 2);
  assert.equal(Model.overtimeStage(st, settings, 2800 + 899), 2);
  assert.equal(Model.overtimeStage(st, settings, 2800 + 900), 3);
});

test('snoozing, pausing or disabling the cues calms the stage', () => {
  const st = overtime();
  const snoozed = Model.snoozeOvertime(st, 2800 + 900);
  assert.equal(Model.overtimeStage(snoozed, settings, 2800 + 901), 1);
  assert.equal(Model.overtimeStage(snoozed, settings, 2800 + 1500), 3, 'back once the snooze ends');
  assert.equal(Model.overtimeStage(Object.assign({}, st, { pausedAt: 2900 }), settings, 4000), 1);
  assert.equal(Model.overtimeStage(st, Object.assign({}, settings, { ambientCues: false }), 4000), 0);
  // With overtime reminders off, the stages still escalate on a 5 min rhythm.
  assert.equal(Model.overtimeStage(st, Object.assign({}, settings, { overtimeReminderMinutes: 0 }), 2800 + 900), 3);
});

test('the setting is a real, persisted toggle', () => {
  assert.equal(Model.normalizeSettings({}).ambientCues, true);
  assert.equal(Model.normalizeSettings({ ambientCues: false }).ambientCues, false);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.barWidget.defaults.ambientCues, true);
  const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
  assert.match(panel, /updateSetting\("ambientCues", st\)/);
});

const hasQs = !spawnSync('qs', ['--version']).error;
const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error;
test('the edge glow paints only the screen edges, breathes, and fades away', {
  skip: hasQs && hasFfmpeg ? false : 'needs qs and ffmpeg'
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'focus-edge-glow-'));
  try {
    // Offscreen Qt has no layer shell: keep the real content and animation,
    // host it in a plain Window (as in the confetti test).
    const source = readFileSync(new URL('../EdgeGlowOverlay.qml', import.meta.url), 'utf8')
      .replace('PanelWindow {', 'Window {\n    width: 400\n    height: 300')
      .replace('import Quickshell.Wayland', 'import QtQuick.Window')
      .replace(/^    (exclusionMode|anchors \{|mask|WlrLayershell\.).*\n/gm, '');
    writeFileSync(join(dir, 'EdgeGlowOverlay.qml'), source);
    const shots = ['on-a', 'on-b'].map(n => join(dir, n + '.png'));
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
ShellRoot {
  id: harness
  EdgeGlowOverlay { id: glow; glowColor: "#ff3355"; active: true }
  function shot(path) { glow.contentItem.grabToImage(function (r) { r.saveToFile(path) }) }
  Timer { interval: 700; running: true; onTriggered: harness.shot("${shots[0]}") }
  Timer { interval: 1500; running: true; onTriggered: { harness.shot("${shots[1]}"); glow.active = false } }
  Timer { interval: 3200; running: true; onTriggered: console.log("GLOW_VISIBLE", glow.visible) }
  Timer { interval: 3600; running: true; onTriggered: Qt.quit() }
}
`);
    const run = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8', timeout: 10000,
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: 'offscreen', QT_QUICK_BACKEND: 'software', QT_QPA_PLATFORMTHEME: 'generic' })
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const alpha = (file, x, y) => {
      const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 20 });
      assert.equal(raw.status, 0, String(raw.stderr));
      return raw.stdout[3];
    };
    const samples = shots.map(f => ({ top: alpha(f, 200, 1), left: alpha(f, 1, 150), corner: alpha(f, 399, 299), center: alpha(f, 200, 150) }));
    t.diagnostic(JSON.stringify(samples));
    const [a, b] = samples;
    for (const s of [a, b]) {
      assert.ok(s.top > 40 && s.left > 40 && s.corner > 40, 'edges glow: ' + JSON.stringify(s));
      assert.equal(s.center, 0, 'the middle of the screen stays untouched');
    }
    assert.notEqual(a.top, b.top, 'the glow breathes');
    // After fading out the surface unmaps entirely: nothing left on screen.
    assert.match(run.stdout + run.stderr, /GLOW_VISIBLE false/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the bar chip and edge glow are wired to the overtime stage', () => {
  const bar = readFileSync(new URL('../BarWidget.qml', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
  assert.match(panel, /root\.overtimeStage = Model\.overtimeStage\(/);
  assert.match(bar, /EdgeGlowOverlay \{[\s\S]*active: root\.stage >= 3/);
  assert.match(bar, /SequentialAnimation on glow/);
});
