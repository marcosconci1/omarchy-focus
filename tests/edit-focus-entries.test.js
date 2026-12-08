import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import * as Model from '../Model.js';
import * as Effects from '../Effects.js';
import * as Copy from '../copy.js';
import { loadCoordinator } from './support/coordinator.js';

const panelSource = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
const hasQs = !spawnSync('qs', ['--version'], { encoding: 'utf8' }).error;
const at = (day, hour = 12, minute = 0) => Math.floor(new Date(2026, 10, day, hour, minute).getTime() / 1000);

function panelFunction(name) {
  const start = panelSource.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, `missing Panel.qml function ${name}`);
  return panelSource.slice(start, panelSource.indexOf('\n    }', start) + 6);
}

// Boundary harness that models Quickshell v0.2.1+ FileView semantics:
// - reload() + text() reads disk and emits onLoaded/onLoadFailed synchronously
// - setText() omits onSaved when candidate equals the FileView's cached data
function createPanelTxHarness(sharedDisk, settingsIn = {}) {
  const settings = Model.normalizeSettings({ minLoggedMinutes: 5, ...settingsIn });
  const root = {
    settings,
    timerState: Object.assign({}, Model.DEFAULT_STATE),
    effectsState: Effects.DEFAULT_EFFECTS_STATE,
    logText: '',
    logEntries: [],
    logRecords: [],
    heatmapCounts: [0, 0, 0, 0, 0, 0, 0],
    pendingSavedSession: null,
    logTxReadResult: null,
    logTxWriteResult: null,
    stateLoaded: true,
    atBreakpoint: true,
    away: false,
    nudgeDueSince: 0,
    overtimeDueSince: 0,
    bootSeeded: true,
    lastCommandId: '',
    commandScriptPath: '/plugin/bin/focus-command.sh',
    chimeFilePath: '/plugin/cue.wav',
    completionChimeFilePath: '/plugin/arcade-clear.wav',
    expiryChimeFilePath: '/plugin/quiet-breath.wav',
    remainingSeconds: 0,
    pauseSpotify() {},
    celebrationRequested() {}
  };

  let cachedText = null;
  const logTxFile = {
    writeCalls: 0,
    reload() {
      if (sharedDisk.readMode === 'unset') {
        cachedText = null;
        return;
      }
      if (sharedDisk.readMode === 'notfound' || sharedDisk.text === null) {
        cachedText = null;
        root.logTxReadResult = { ok: false, text: '', error: 2 };
        return;
      }
      if (sharedDisk.readMode === 'error') {
        cachedText = null;
        root.logTxReadResult = { ok: false, text: '', error: 3 };
        return;
      }
      cachedText = sharedDisk.text;
      root.logTxReadResult = { ok: true, text: cachedText, error: null };
    },
    text() {
      return cachedText || '';
    },
    setText(candidate) {
      this.writeCalls += 1;
      if (sharedDisk.writeMode === 'unset') return;
      if (sharedDisk.writeMode === 'error') {
        root.logTxWriteResult = { ok: false, error: 3 };
        return;
      }
      // Quickshell FileView.setText() returns without emitting saved() when
      // candidate equals this FileView's cached data.
      if (candidate === cachedText) return;
      sharedDisk.text = candidate;
      cachedText = candidate;
      root.logTxWriteResult = { ok: true, error: null };
    }
  };

  const out = [];
  const context = vm.createContext({
    root, Model, Effects, Copy, Coordinator: loadCoordinator(),
    console: { warn() {}, log() {} },
    Date: Object.assign(function () {}, { now: () => at(12, 16) * 1000 }),
    persistState() {}, setSystemDnd() {}, pauseSpotify() {}, resumeSpotify() {},
    logFile: { reload() {}, setText() {} },
    logTxFile,
    runShellCommand(cmd) { out.push(cmd); }
  });
  context.toastProc = { command: [], get running() { return false; }, set running(v) { if (v) context.runShellCommand(this.command[2]); } };

  for (const fn of [
    'isFileNotFoundError', 'publishLogText', 'runLogTransaction',
    'recordLoggedSession', 'editLoggedSession',
    'executeEffects', 'shellQuote', 'notificationActionArgs', 'sendNotification',
    'sendNotificationSpec', 'sendOvertimeCard', 'recordReminderToastId',
    'phaseEndNotification', 'chimePlaybackCommand', 'playChime', 'playChimeTimes',
    'transitionToState', 'updateClock', 'handleCommand'
  ]) {
    vm.runInContext(panelFunction(fn), context);
  }
  root.transitionToState = context.transitionToState;
  context.publishLogText(sharedDisk.text || '');
  return { root, context, logTxFile, out };
}

test('C1: edit a saved overrun preserves fields and raw lines, updates totals immediately and after reload', () => {
  const initialLines = [
    '# raw comment or malformed line preserved verbatim',
    JSON.stringify({ t: at(11, 9, 0), minutes: 25 }),
    JSON.stringify({ t: at(12, 10, 15), minutes: 145, partial: true, note: 'overrun' }),
    '   '
  ];
  const disk = { text: initialLines.join('\n') + '\n', readMode: 'ok', writeMode: 'ok' };
  const h = createPanelTxHarness(disk, { minLoggedMinutes: 5 });

  // Active timer must remain untouched when saving a history edit.
  h.root.timerState = Model.startFocus(Model.DEFAULT_STATE, h.root.settings, at(12, 15, 0));
  const timerBefore = JSON.stringify(h.root.timerState);

  const targetRec = h.root.logRecords.find(r => r.entry.minutes === 145);
  assert.ok(targetRec);
  const outcome = h.context.editLoggedSession(
    { lineIndex: targetRec.lineIndex, rawLine: targetRec.rawLine },
    '35'
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.entry.minutes, 35);
  assert.equal(outcome.entry.t, at(12, 10, 15));
  assert.equal(outcome.entry.partial, true);
  assert.equal(outcome.entry.note, 'overrun');

  // Unrelated lines (comment, other session, blank line) preserved verbatim.
  const persistedLines = Model.splitLogLines(disk.text);
  assert.equal(persistedLines[0], initialLines[0]);
  assert.equal(persistedLines[1], initialLines[1]);
  assert.equal(persistedLines[3], initialLines[3]);
  assert.deepEqual(JSON.parse(persistedLines[2]), { t: at(12, 10, 15), minutes: 35, partial: true, note: 'overrun' });

  // Immediate totals update and reload consistency.
  const summaryNow = Model.weeklySummary(h.root.logEntries, 5, at(12, 16));
  assert.equal(summaryNow.totalMinutes, 60);
  assert.equal(summaryNow.totalSessions, 2);
  assert.equal(JSON.stringify(h.root.timerState), timerBefore);

  const reloaded = Model.parseLogRecords(disk.text);
  assert.deepEqual(Model.weeklySummary(reloaded.entries, 5, at(12, 16)), summaryNow);
});

test('C2: entries below the minimum stay editable, are excluded from weekly summary and later completion totals, and validate safe whole minutes', () => {
  // Input validation requires nonnegative safe whole integers.
  for (const bad of ['', '   ', '-1', '3.5', '12m', 'NaN', '9007199254740993', -5, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const res = Model.parseDurationInput(bad);
    assert.equal(res.ok, false, `expected invalid for ${String(bad)}`);
  }
  for (const [raw, expected] of [['0', 0], [' 42 ', 42], [0, 0], [90, 90]]) {
    const res = Model.parseDurationInput(raw);
    assert.equal(res.ok, true);
    assert.equal(res.minutes, expected);
  }

  const disk = {
    text: [
      JSON.stringify({ t: at(12, 9, 0), minutes: 30 }),
      JSON.stringify({ t: at(12, 11, 0), minutes: 45 })
    ].join('\n') + '\n',
    readMode: 'ok',
    writeMode: 'ok'
  };
  const h = createPanelTxHarness(disk, { focusMinutes: 30, minLoggedMinutes: 5, endOfFocus: 'overtime', chime: false });

  // Edit the 45m entry down to 2m (below the minimum of 5m).
  const rec = h.root.logRecords[1];
  const edited = h.context.editLoggedSession({ lineIndex: rec.lineIndex, rawLine: rec.rawLine }, '2');
  assert.equal(edited.ok, true);

  // Weekly summary excludes the 2m entry; weeklyDaySessions keeps it visible & editable with belowMin=true.
  const summary = Model.weeklySummary(h.root.logEntries, 5, at(12, 16));
  assert.equal(summary.totalSessions, 1);
  assert.equal(summary.totalMinutes, 30);

  const dayList = Model.weeklyDaySessions(h.root.logRecords, 5, at(12, 16))[3]; // Thu Nov 12
  assert.equal(dayList.length, 2);
  assert.equal(dayList[0].minutes, 2);
  assert.equal(dayList[0].belowMin, true);
  assert.equal(dayList[1].minutes, 30);
  assert.equal(dayList[1].belowMin, false);

  // Later completion toast aggregates exclude the below-minimum entry (30 + 30 = 60m, 2 sessions).
  const start = Model.startFocus(Model.DEFAULT_STATE, h.root.settings, at(12, 15, 0));
  h.root.timerState = Model.tick(start, h.root.settings, start.endsAt).state;
  h.context.handleCommand('finish', at(12, 15, 30));
  const toast = h.out.find(cmd => cmd.includes('omarchy-notification-send'));
  assert.ok(toast, 'expected completion toast');
  assert.match(toast, /Today: 1h 00m · 2 sessions/, toast);

  // Edit the 2m entry back up to 15m -> counted again.
  const belowRec = h.root.logRecords.find(r => r.entry.minutes === 2);
  assert.ok(belowRec);
  const restored = h.context.editLoggedSession({ lineIndex: belowRec.lineIndex, rawLine: belowRec.rawLine }, '15');
  assert.equal(restored.ok, true);
  const afterRestore = Model.weeklySummary(h.root.logEntries, 5, at(12, 16));
  assert.equal(afterRestore.totalSessions, 3);
  assert.equal(afterRestore.totalMinutes, 75);
});

test('C3: duplicate timestamps, concurrent appends, cross-monitor no-op/restore, and conflict or read/write failure distinction', () => {
  const dupT = at(12, 10, 0);
  const line0 = JSON.stringify({ t: dupT, minutes: 30 });
  const line1 = JSON.stringify({ t: dupT, minutes: 30 });
  const disk = { text: line0 + '\n' + line1 + '\n', readMode: 'ok', writeMode: 'ok' };
  const panelA = createPanelTxHarness(disk);
  const panelB = createPanelTxHarness(disk);

  // 1. Duplicate timestamps: editing line 0 leaves line 1 untouched.
  const firstEdit = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: line0 }, 20);
  assert.equal(firstEdit.ok, true);
  assert.deepEqual(Model.splitLogLines(disk.text), [JSON.stringify({ t: dupT, minutes: 20 }), line1]);

  // 2. Concurrent append survives an edit targeting an earlier line.
  const staleTargetForLine1 = { lineIndex: 1, rawLine: line1 };
  const appendOutcome = panelB.context.recordLoggedSession({ t: at(12, 11, 0), minutes: 40 });
  assert.equal(appendOutcome.ok, true);
  const editAfterAppend = panelA.context.editLoggedSession(staleTargetForLine1, 25);
  assert.equal(editAfterAppend.ok, true);
  assert.equal(Model.splitLogLines(disk.text).length, 3);
  assert.equal(JSON.parse(Model.splitLogLines(disk.text)[1]).minutes, 25);
  assert.equal(JSON.parse(Model.splitLogLines(disk.text)[2]).minutes, 40);

  // 3. No-op save (same minutes) succeeds without calling setText.
  const writesBeforeNoOp = panelA.logTxFile.writeCalls;
  const noOp = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 20 }) }, 20);
  assert.equal(noOp.ok, true);
  assert.equal(noOp.noOp, true);
  assert.equal(panelA.logTxFile.writeCalls, writesBeforeNoOp);

  // 4. Monitor A saves 20 -> Monitor B edits to 50 -> Monitor A restores 20 (reloaded cache avoids silent drop).
  const bEdit = panelB.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 20 }) }, 50);
  assert.equal(bEdit.ok, true);
  const aRestore = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 50 }) }, 20);
  assert.equal(aRestore.ok, true);
  assert.equal(JSON.parse(Model.splitLogLines(disk.text)[0]).minutes, 20);

  // 5. Conflict: stale row fails without overwriting disk and publishes fresh snapshot.
  const beforeConflict = disk.text;
  const conflict = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 999 }) }, 15);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, 'conflict');
  assert.match(conflict.message, /Cancel and reopen the session/);
  assert.equal(disk.text, beforeConflict);
  assert.equal(panelA.root.logRecords[0].entry.minutes, 20);

  // Watcher echo with identical raw text must not rebuild logEntries/logRecords arrays.
  const entriesRef = panelA.root.logEntries;
  const recordsRef = panelA.root.logRecords;
  panelA.context.publishLogText(disk.text);
  assert.equal(panelA.root.logEntries, entriesRef);
  assert.equal(panelA.root.logRecords, recordsRef);

  // 6. Read failure vs write failure distinction + retry after failed atomic write + no phantom append row.
  disk.readMode = 'error';
  const writesBeforeReadFail = panelA.logTxFile.writeCalls;
  const readFail = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 20 }) }, 12);
  assert.equal(readFail.ok, false);
  assert.equal(readFail.error, 'read');
  assert.equal(panelA.logTxFile.writeCalls, writesBeforeReadFail);
  assert.equal(disk.text, beforeConflict);

  disk.readMode = 'unset';
  const unsetReadFail = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 20 }) }, 12);
  assert.equal(unsetReadFail.ok, false);
  assert.equal(unsetReadFail.error, 'read');

  disk.readMode = 'ok';
  disk.writeMode = 'error';
  const writeFail = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 20 }) }, 12);
  assert.equal(writeFail.ok, false);
  assert.equal(writeFail.error, 'write');
  assert.equal(disk.text, beforeConflict);
  assert.equal(panelA.root.logEntries[0].minutes, 20);

  // Failed append avoids a phantom history row.
  const countBeforeFailedAppend = panelA.root.logEntries.length;
  const failedAppend = panelA.context.recordLoggedSession({ t: at(12, 13, 0), minutes: 30 });
  assert.equal(failedAppend.ok, false);
  assert.equal(failedAppend.error, 'write');
  assert.equal(panelA.root.logEntries.length, countBeforeFailedAppend);

  // Retry identical edit after atomic write failure succeeds cleanly.
  disk.writeMode = 'ok';
  const retry = panelA.context.editLoggedSession({ lineIndex: 0, rawLine: JSON.stringify({ t: dupT, minutes: 20 }) }, 12);
  assert.equal(retry.ok, true);
  assert.equal(JSON.parse(Model.splitLogLines(disk.text)[0]).minutes, 12);
});

test('C4: session editor interaction in actual Panel popup (keyboard, mouse, focus, cancellation, day switch, 350x470 bounds, two-panel FileView)', {
  skip: hasQs ? false : 'Quickshell (qs) is not installed in PATH'
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 'edit-focus-popup-'));
  try {
    for (const file of ['Panel.qml', 'WeeklyHistory.qml', 'Model.js', 'Effects.js', 'copy.js', 'Coordinator.js']) {
      copyFileSync(new URL('../' + file, import.meta.url), join(dir, file));
    }
    // Minimal qs.Commons stub so the actual Panel.qml runs in offscreen Quickshell.
    const commonsDir = join(dir, 'Commons');
    mkdirSync(commonsDir, { recursive: true });
    writeFileSync(join(commonsDir, 'qmldir'), 'singleton Color 1.0 Color.qml\n');
    writeFileSync(join(commonsDir, 'Color.qml'), `pragma Singleton
import QtQuick
QtObject {
  readonly property color background: "#111111"
  readonly property color foreground: "#dedede"
  readonly property color muted: "#888888"
  readonly property color accent: "#7aa2f7"
  readonly property color urgent: "#f7768e"
}
`);

    const fakeHome = join(dir, 'home');
    const stateDir = join(fakeHome, '.local', 'state', 'omarchy');
    mkdirSync(stateDir, { recursive: true });
    const logPath = join(stateDir, 'omarchy-focus-log.jsonl');
    // Fixed Thursday Nov 12 2026 so day-switch to Wednesday works on every weekday.
    const fixedNow = at(12, 16, 0);
    const prevDayT = at(11, 10, 0);
    const baseT = at(12, 8, 0);
    // Line 0: Wednesday below-minimum-only day (2m).
    // Lines 1..8: 8 sessions on Thursday (including one below-minimum 3m row) to exercise scrolling and 350x470 bounds.
    const seedLines = [
      { t: prevDayT, minutes: 2 },
      { t: baseT + 0 * 600, minutes: 20 },
      { t: baseT + 1 * 600, minutes: 25 },
      { t: baseT + 2 * 600, minutes: 3 },
      { t: baseT + 3 * 600, minutes: 30 },
      { t: baseT + 4 * 600, minutes: 35 },
      { t: baseT + 5 * 600, minutes: 40 },
      { t: baseT + 6 * 600, minutes: 45 },
      { t: baseT + 7 * 600, minutes: 120, partial: true }
    ];
    writeFileSync(logPath, seedLines.map(e => JSON.stringify(e)).join('\n') + '\n');

    writeFileSync(join(dir, 'shell.qml'), `import QtQuick
import QtQuick.Window
import QtTest
import Quickshell
import "Model.js" as Model
ShellRoot {
  Window {
    id: win
    width: 350
    height: 700
    visible: true
    color: "#111111"

    QtObject {
      id: fakeHost
      property bool popupOpen: true
    }

    Panel {
      id: panel
      width: win.width
      height: win.height
      hostWidget: fakeHost
      settings: Object.assign({}, Model.DEFAULT_SETTINGS, { nudge: false })
    }

    Panel {
      id: panel2
      visible: false
      width: 350
      height: 470
      settings: Object.assign({}, Model.DEFAULT_SETTINGS, { nudge: false })
    }

    TestEvent { id: events }

    // Visibility-scoped finder: never matches hidden delegates or inactive editors.
    function find(item, name) {
      if (!item || !item.visible) return null
      if (item.objectName === name) return item
      for (var i = 0; i < item.children.length; i++) {
        var f = find(item.children[i], name)
        if (f) return f
      }
      if (item.contentItem) {
        var c = find(item.contentItem, name)
        if (c) return c
      }
      return null
    }

    function within(item, viewport) {
      if (!item || !viewport) return false
      var top = item.mapToItem(viewport, 0, 0).y
      var bottom = top + item.height
      return top >= -0.5 && bottom <= viewport.height + 0.5
    }

    function clickItem(item) {
      if (!item || !win.within(item, panel)) {
        console.log("CLIP_FAIL " + (item ? item.objectName : "null") + " panelH=" + panel.height)
      }
      events.mouseClick(item, item.width / 2, item.height / 2, Qt.LeftButton, Qt.NoModifier, 1)
    }

    function findSubtitleText(wh) {
      var toggle = win.find(wh, "sessionsToggle")
      if (!toggle || !toggle.parent) return ""
      for (var i = 0; i < toggle.parent.children.length; i++) {
        var ch = toggle.parent.children[i]
        if (ch !== toggle && ch.visible && typeof ch.text === "string" && ch.text.length > 0) return ch.text
      }
      return ""
    }

    property var weeklyHistory: null
    property var twoPanelResult: null
    property int step: 0
    property bool settled: false
    property bool busy: false

    Component.onCompleted: {
      var day0 = win.find(panel, "weeklyDay0")
      if (day0 && day0.parent && day0.parent.parent && day0.parent.parent.parent) {
        win.weeklyHistory = day0.parent.parent.parent
        win.weeklyHistory.clockEnabled = false
        win.weeklyHistory.calendarNow = ${fixedNow}
        win.weeklyHistory.selectedDay = 3
      }
    }

    Timer {
      interval: 120
      repeat: true
      running: true
      onTriggered: {
        if (win.busy) return
        win.busy = true
        try {
        win.requestActivate()
        var toggle = win.find(panel, "sessionsToggle")
        var list = win.find(panel, "sessionsList")

        if (!win.settled) {
          win.settled = true
          if (win.step === 0) {
            // 0: expand Sessions with mouse click
            win.clickItem(toggle)
          } else if (win.step === 1) {
            // 1: click Edit on newest row (120m overrun)
            win.clickItem(win.find(panel, "sessionEditButton0"))
          } else if (win.step === 2) {
            // 2: type draft "3" and let a concurrent append land; draft text and input focus must survive
            var input = win.find(panel, "sessionMinutesInput")
            input.text = "3"
            input.textEdited()
            panel.recordLoggedSession({ t: ${baseT + 8 * 600}, minutes: 15 })
          } else if (win.step === 3) {
            // 3: finish typing "35" and press Enter to save; both edit and concurrent append survive
            var inputFinish = win.find(panel, "sessionMinutesInput")
            inputFinish.text = "35"
            inputFinish.textEdited()
            events.keyClick(Qt.Key_Return, Qt.NoModifier, 1)
          } else if (win.step === 4) {
            // 4: open Edit on row 2 (45m), type draft, click mouse Cancel
            win.clickItem(win.find(panel, "sessionEditButton2"))
          } else if (win.step === 5) {
            var inputCancel = win.find(panel, "sessionMinutesInput")
            inputCancel.text = "999"
            inputCancel.textEdited()
            win.clickItem(win.find(panel, "sessionCancelButton"))
          } else if (win.step === 6) {
            // 6: open Edit on row 2 (45m), type "44", click mouse Save
            win.clickItem(win.find(panel, "sessionEditButton2"))
          } else if (win.step === 7) {
            var inputSave = win.find(panel, "sessionMinutesInput")
            inputSave.text = "44"
            inputSave.textEdited()
            win.clickItem(win.find(panel, "sessionSaveButton"))
          } else if (win.step === 8) {
            // 8: open Edit on row 2, type "888", then switch day to Wednesday (below-min-only day)
            win.clickItem(win.find(panel, "sessionEditButton2"))
          } else if (win.step === 9) {
            var inputDay = win.find(panel, "sessionMinutesInput")
            inputDay.text = "888"
            inputDay.textEdited()
            win.clickItem(win.find(panel, "weeklyDay2"))
          } else if (win.step === 10) {
            // 10: switch back to Thursday, open Edit on row 1, press Escape to cancel
            win.clickItem(win.find(panel, "weeklyDay3"))
          } else if (win.step === 11) {
            win.clickItem(win.find(panel, "sessionEditButton1"))
          } else if (win.step === 12) {
            events.keyClick(Qt.Key_Escape, Qt.NoModifier, 1)
          } else if (win.step === 13) {
            // 13: open Edit, then close popup to verify draft discard
            win.clickItem(win.find(panel, "sessionEditButton1"))
          } else if (win.step === 14) {
            fakeHost.popupOpen = false
            fakeHost.popupOpen = true
          } else if (win.step === 15) {
            // 15: clamped 350x470 popup -> focusing toggle brings it in bounds
            win.height = 470
            toggle.forceActiveFocus()
          } else if (win.step === 16) {
            // 16: at 350x470, focus bottom row (row 8) and press Space to edit
            var lowEdit = win.find(panel, "sessionEditButton8")
            lowEdit.forceActiveFocus()
            events.keyClick(Qt.Key_Space, Qt.NoModifier, 1)
          } else if (win.step === 17) {
            // 17: type -5 and press Enter -> error must stay visible inside both list and 470px panel
            events.keyClick(Qt.Key_Minus, Qt.NoModifier, 1)
            events.keyClick(Qt.Key_5, Qt.NoModifier, 1)
            events.keyClick(Qt.Key_Return, Qt.NoModifier, 1)
          } else if (win.step === 18) {
            // 18: replace with 0 and click mouse Save -> bottom row Edit button regains visible focus without scroll reset
            var lowRow = win.find(panel, "sessionRow8")
            var lowInput = win.find(lowRow, "sessionMinutesInput")
            lowInput.selectAll()
            events.keyClick(Qt.Key_0, Qt.NoModifier, 1)
            win.clickItem(win.find(lowRow, "sessionSaveButton"))
          } else if (win.step === 19) {
            // 19: two-panel real FileView stale conflict, edit, and restore
            var staleRes = panel2.editLoggedSession({ lineIndex: 1, rawLine: JSON.stringify({ t: ${baseT}, minutes: 999 }) }, 12)
            var rec1 = panel2.logRecords[1]
            var p2Edit = panel2.editLoggedSession({ lineIndex: rec1.lineIndex, rawLine: rec1.rawLine }, 50)
            var p1Restore = panel.editLoggedSession({ lineIndex: p2Edit.lineIndex, rawLine: p2Edit.rawLine }, 0)
            win.twoPanelResult = {
              staleError: staleRes.error || "",
              staleMessage: staleRes.message || "",
              p2Ok: p2Edit.ok === true,
              p1RestoreOk: p1Restore.ok === true
            }
          }
        } else {
          var row0Dur = win.find(panel, "sessionDuration0")
          var row1Dur = win.find(panel, "sessionDuration1")
          var row2Dur = win.find(panel, "sessionDuration2")
          var belowMin = win.find(panel, "sessionBelowMin5")
          var activeInput = win.find(panel, "sessionMinutesInput")
          var lowRowNow = win.find(panel, "sessionRow8")
          var lowErr = lowRowNow ? win.find(lowRowNow, "sessionEditError") : null
          var lowEditNow = lowRowNow ? win.find(lowRowNow, "sessionEditButton8") : null
          console.log("POPUP_FRAME " + JSON.stringify({
            step: win.step,
            panelHeight: panel.height,
            focus: win.activeFocusItem ? win.activeFocusItem.objectName : "",
            hasVisibleInput: !!activeInput,
            inputText: activeInput ? activeInput.text : "",
            expanded: !!list,
            listHeight: list ? list.height : 0,
            listContentHeight: list ? list.contentHeight : 0,
            listContentY: list ? list.contentY : 0,
            row0Duration: row0Dur ? row0Dur.text : "",
            row1Duration: row1Dur ? row1Dur.text : "",
            row2Duration: row2Dur ? row2Dur.text : "",
            belowMinText: belowMin ? belowMin.text : "",
            subtitle: win.weeklyHistory ? win.findSubtitleText(win.weeklyHistory) : "",
            toggleInBounds: win.within(toggle, panel),
            lowInputInBounds: activeInput && list ? (win.within(activeInput, list) && win.within(activeInput, panel)) : false,
            lowErrorText: lowErr ? lowErr.text : "",
            lowErrorInBounds: lowErr && list ? (win.within(lowErr, list) && win.within(lowErr, panel)) : false,
            lowEditInBounds: lowEditNow && list ? (win.within(lowEditNow, list) && win.within(lowEditNow, panel)) : false,
            twoPanel: win.twoPanelResult
          }))
          win.step++
          win.settled = false
          if (win.step === 20) Qt.quit()
        }
        } finally {
          win.busy = false
        }
      }
    }
  }
}
`);

    const run = spawnSync('qs', ['--no-color', '-p', dir], {
      encoding: 'utf8',
      timeout: 25000,
      env: {
        ...process.env,
        HOME: fakeHome,
        QT_QPA_PLATFORM: 'offscreen',
        QT_QPA_PLATFORMTHEME: 'generic',
        QT_QUICK_BACKEND: 'software'
      }
    });
    const output = (run.stdout || '') + (run.stderr || '');
    assert.ifError(run.error);
    assert.equal(run.status, 0, output);
    assert.doesNotMatch(output, /ReferenceError|TypeError|binding loop|failed to load|Cannot assign|CLIP_FAIL/i, output);

    const frames = output
      .split('\n')
      .filter(l => l.includes('POPUP_FRAME '))
      .map(l => JSON.parse(l.slice(l.indexOf('POPUP_FRAME ') + 12)));
    assert.equal(frames.length, 20, output);

    // Step 0: expanded bounded scrollable list, newest first (120m = 2h 00m), below-minimum row explained
    assert.equal(frames[0].expanded, true);
    assert.ok(frames[0].listHeight > 0 && frames[0].listHeight <= 180, JSON.stringify(frames[0]));
    assert.ok(frames[0].listContentHeight > frames[0].listHeight, 'list is scrollable');
    assert.equal(frames[0].row0Duration, '2h 00m');
    assert.match(frames[0].belowMinText, /Excluded/);

    // Step 1: Edit opened & focused visible input
    assert.equal(frames[1].focus, 'sessionMinutesInput');
    assert.equal(frames[1].hasVisibleInput, true);

    // Step 2: Concurrent append while editing keeps the visible input draft and keyboard focus intact
    assert.equal(frames[2].focus, 'sessionMinutesInput');
    assert.equal(frames[2].inputText, '3');

    // Step 3: Enter saved 35m, released snapshot (newest is 15m concurrent append, edited row is now row 1 = 35m),
    // and restored focus to the edited row's Edit button
    assert.equal(frames[3].row0Duration, '15m');
    assert.equal(frames[3].row1Duration, '35m');
    assert.equal(frames[3].focus, 'sessionEditButton1');

    // Step 5: Mouse Cancel discarded draft and restored focus to row 2 Edit button
    assert.equal(frames[5].hasVisibleInput, false);
    assert.equal(frames[5].row2Duration, '45m');
    assert.equal(frames[5].focus, 'sessionEditButton2');

    // Step 7: Mouse Save persisted 44m and restored focus to row 2 Edit button
    assert.equal(frames[7].hasVisibleInput, false);
    assert.equal(frames[7].row2Duration, '44m');
    assert.equal(frames[7].focus, 'sessionEditButton2');

    // Step 9: Switching day discarded draft and showed accurate below-minimum-only subtitle
    assert.equal(frames[9].hasVisibleInput, false);
    assert.match(frames[9].subtitle, /No counted sessions.*under 5m min/);

    // Step 12: Escape cancelled draft and restored focus to row 1 Edit button
    assert.equal(frames[12].hasVisibleInput, false);
    assert.equal(frames[12].focus, 'sessionEditButton1');

    // Step 14: Popup close discarded unsaved edit
    assert.equal(frames[14].hasVisibleInput, false);

    // Step 15: 350x470 clamped popup keeps focused toggle in bounds
    assert.equal(frames[15].panelHeight, 470);
    assert.equal(frames[15].toggleInBounds, true, JSON.stringify(frames[15]));

    // Step 16: Editing bottom row at 350x470 focuses input inside both list and panel bounds
    assert.equal(frames[16].focus, 'sessionMinutesInput');
    assert.equal(frames[16].lowInputInBounds, true, JSON.stringify(frames[16]));

    // Step 17: Invalid bottom-row entry (-5 + Enter) keeps sessionEditError within both list and panel bounds
    assert.match(frames[17].lowErrorText, /whole minutes/i);
    assert.equal(frames[17].lowErrorInBounds, true, JSON.stringify(frames[17]));

    // Step 18: Saving bottom row to 0 via mouse Save keeps list scrolled and restores visible focus to Edit button
    assert.equal(frames[18].hasVisibleInput, false);
    assert.equal(frames[18].focus, 'sessionEditButton8');
    assert.ok(frames[18].listContentY > 0, JSON.stringify(frames[18]));
    assert.equal(frames[18].lowEditInBounds, true, JSON.stringify(frames[18]));

    // Step 19: Two-panel real FileView stale conflict (with updated copy), edit, and restore + fresh disk assertions
    assert.deepEqual(frames[19].twoPanel, {
      staleError: 'conflict',
      staleMessage: 'This session changed on disk. Cancel and reopen the session.',
      p2Ok: true,
      p1RestoreOk: true
    });
    const finalLines = readFileSync(logPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(finalLines.length, 10);
    assert.equal(finalLines[0].minutes, 2);
    assert.equal(finalLines[1].minutes, 0);
    assert.equal(finalLines[7].minutes, 44);
    assert.equal(finalLines[8].minutes, 35);
    assert.equal(finalLines[8].partial, true);
    assert.equal(finalLines[9].minutes, 15);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
