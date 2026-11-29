import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as Model from '../Model.js';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
const pluginId = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).id;

test('break-end behavior immediately follows durations in settings reading order', () => {
  const headings = Array.from(panel.matchAll(/GroupHeader\s*\{\s*text:\s*"([^"]+)"/g), match => match[1]);
  assert.deepEqual(headings, [
    'Durations', 'When a break ends', 'While focusing',
    'When focus time is up', 'History', 'Reminders'
  ]);
  const section = panel.slice(panel.indexOf('// ---- When a break ends ----'),
    panel.indexOf('// ---- While focusing ----'));
  assert.match(section, /updateSetting\("breakEndMode", "wait"\)/);
  assert.match(section, /updateSetting\("breakEndMode", "auto"\)/);
});

test('frequency edits persist through the real QML handler and select the next long break', () => {
  const writes = [];
  const root = {
    settings: Model.normalizeSettings({ endOfFocus: 'auto' }),
    hostWidget: { bar: { shell: { updateEntryInline(id, settings) {
      assert.equal(id, pluginId);
      writes.push(JSON.parse(JSON.stringify(settings)));
    } } } }
  };
  root.timerState = Model.startFocus({ focusMinutesSinceLongBreak: 60, sessionsSinceLongBreak: 2 }, root.settings, 1000);
  const before = JSON.stringify(root.timerState);
  const context = vm.createContext({ root, Model, console, transitionToState() {
    assert.fail('Changing the break frequency must not retime the running focus');
  } });
  for (const name of ['persistSettings', 'applyLiveDuration', 'updateSetting']) {
    const start = panel.indexOf('    function ' + name + '(');
    assert.notEqual(start, -1, name);
    vm.runInContext(panel.slice(start, panel.indexOf('\n    }', start) + 6), context);
  }
  context.updateSetting('longBreakTriggerMode', 'sessions');
  context.updateSetting('longBreakAfterSessions', 3);
  context.updateSetting('longBreakAfterMinutes', 999);
  assert.equal(JSON.stringify(root.timerState), before);
  assert.equal(writes.length, 3);
  const reloaded = Model.normalizeSettings(writes.at(-1));
  assert.equal(reloaded.longBreakTriggerMode, 'sessions');
  assert.equal(reloaded.longBreakAfterSessions, 3);
  assert.equal(reloaded.longBreakAfterMinutes, 999);
  assert.equal(Model.tick(root.timerState, reloaded, 2800).state.phase, 'longBreak');

  context.updateSetting('longBreakTriggerMode', 'minutes');
  context.updateSetting('longBreakAfterMinutes', 90);
  assert.equal(root.settings.longBreakAfterSessions, 3);
  assert.equal(JSON.stringify(root.timerState), before);
  assert.equal(Model.tick(root.timerState, Model.normalizeSettings(writes.at(-1)), 2800).state.phase, 'longBreak');
});
