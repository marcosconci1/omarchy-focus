import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

test('Ready previews the configured focus time and reacts to settings without changing active clocks', {
  skip: spawnSync('qs', ['--version']).error ? 'Quickshell is not installed' : false
}, () => {
  const source = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
  const declaration = source.match(/^    (?:readonly )?property string displayTime:.*$/m);
  assert.ok(declaration);
  const start = declaration.index;
  const binding = declaration[0].trimEnd().endsWith('{')
    ? source.slice(start, source.indexOf('\n    }', start) + 6) : declaration[0];
  const dir = mkdtempSync(join(tmpdir(), 'focus-idle-display-'));
  try {
    copyFileSync(new URL('../Model.js', import.meta.url), join(dir, 'Model.js'));
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
import "Model.js" as Model
ShellRoot {
 Item {
  id: root
  property var settings: Model.normalizeSettings({ focusMinutes: 30 })
  property var timerState: Object.assign({}, Model.DEFAULT_STATE)
  property int remainingSeconds: 0
${binding}
  Component.onCompleted: {
    var errors = []
    function expect(value, label) {
      if (root.displayTime !== value) errors.push(label + ": " + root.displayTime + " != " + value)
    }
    expect("30:00", "initial idle")
    settings = Model.normalizeSettings({ focusMinutes: 25 })
    expect("25:00", "idle settings edit")
    timerState = Object.assign({}, timerState, { phase: "focus" })
    remainingSeconds = 71
    expect("01:11", "active focus")
    timerState = Object.assign({}, timerState, { pausedAt: 100 })
    remainingSeconds = 49
    expect("00:49", "paused focus")
    timerState = Object.assign({}, timerState, { phase: "overtime", pausedAt: null })
    remainingSeconds = 17
    expect("+00:17", "overtime")
    timerState = Object.assign({}, Model.DEFAULT_STATE)
    remainingSeconds = 0
    expect("25:00", "back to idle")
    console.log(errors.length ? "IDLE_DISPLAY_FAIL " + errors.join("; ") : "IDLE_DISPLAY_OK")
    Qt.callLater(Qt.quit)
  }
 }
}
`);
    const result = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8', timeout: 8000,
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: 'offscreen' })
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    assert.match(output, /IDLE_DISPLAY_OK/, output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
