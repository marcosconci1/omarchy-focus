import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Model from '../Model.js';

const panel = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

test('the Spotify reminder setting preserves legacy defaults and a saved opt-out', () => {
  assert.equal(Model.DEFAULT_SETTINGS.pauseSpotifyOnNudge, true);
  assert.equal(manifest.barWidget.defaults.pauseSpotifyOnNudge, true);
  for (const value of [true, false]) {
    const settings = Model.normalizeSettings({ pauseSpotifyOnNudge: value, pauseSpotifyOnFocusEnd: !value });
    const reloaded = Model.normalizeSettings(JSON.parse(JSON.stringify(settings)));
    assert.equal(reloaded.pauseSpotifyOnNudge, value);
    assert.equal(reloaded.pauseSpotifyOnFocusEnd, !value);
  }
  for (const value of [undefined, null, 'false', 0, {}]) {
    assert.equal(Model.normalizeSettings({ pauseSpotifyOnNudge: value }).pauseSpotifyOnNudge, true);
  }
});

test('Reminders exposes its own Spotify toggle using the shell-owned settings path', () => {
  const start = panel.indexOf('label: "Pause Spotify with reminder"');
  assert.ok(start > panel.indexOf('// ---- Reminders ----'), 'new toggle belongs in Reminders');
  const row = panel.slice(start, panel.indexOf('\n                }', start));
  assert.match(row, /visible: root\.settings\.nudge/);
  assert.match(row, /checked: root\.settings\.pauseSpotifyOnNudge/);
  assert.match(row, /root\.updateSetting\("pauseSpotifyOnNudge", st\)/);
});
