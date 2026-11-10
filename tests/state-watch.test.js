import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

test('state FileView reloads another monitor instance after an atomic state write', {
  skip: spawnSync('qs', ['--version']).error ? 'Quickshell is not installed' : false
}, () => {
  const source = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
  const start = source.indexOf('    FileView {\n        id: stateFile');
  assert.notEqual(start, -1);
  const block = source.slice(start, source.indexOf('\n    }', start) + 6);
  const dir = mkdtempSync(join(tmpdir(), 'focus-state-watch-'));
  try {
    writeFileSync(join(dir, 'state.json'), '{"phase":"focus"}\n');
    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import Quickshell
import Quickshell.Io
ShellRoot {
 Item {
  id: root
  property string stateFilePath: Qt.resolvedUrl("state.json").toString().replace("file://", "")
  property bool stateLoaded: false
  property string phase: "unloaded"
  function seedNudgeOnBoot() {}
  function applyStateText(text) { phase = JSON.parse(text).phase }
${block}
  FileView { id: writer; path: root.stateFilePath; atomicWrites: true }
  Timer { interval: 400; running: true; onTriggered: writer.setText('{"phase":"overtime"}') }
  // Poll instead of checking once: a loaded machine can deliver the
  // inotify change late, which made a fixed deadline flaky.
  property int waited: 0
  Timer {
   interval: 100; running: true; repeat: true
   onTriggered: {
    root.waited += interval
    if (root.phase === "overtime" || root.waited >= 6000) {
     running = false
     console.log("WATCH_RESULT", root.phase)
     Qt.callLater(Qt.quit)
    }
   }
  }
 }
}
`);
    const result = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8', timeout: 12000,
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: 'offscreen' })
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    assert.match(output, /WATCH_RESULT overtime/, output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
