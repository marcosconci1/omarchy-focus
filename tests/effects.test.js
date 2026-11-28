import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EFFECTS_STATE,
  getTransitionKey,
  isPhaseEnd,
  isFocusEnd,
  isFocusEndAtZero,
  decideEffects,
  isSpotifyPlayer,
  spotifyPlayerctlArgs,
  shouldPauseSpotifyOnNudge,
  sanitizeNotifyText,
  shouldResumeSpotify
} from '../Effects.js';

describe('isSpotifyPlayer', () => {
  test('matches Spotify-like players', () => {
    assert.equal(isSpotifyPlayer({ identity: 'Spotify' }), true);
    assert.equal(isSpotifyPlayer({ busName: 'org.mpris.MediaPlayer2.spotify' }), true);
    assert.equal(isSpotifyPlayer({ busName: 'org.mpris.MediaPlayer2.spotifyd' }), true);
    assert.equal(isSpotifyPlayer({ identity: 'spotifyd' }), true);
    assert.equal(isSpotifyPlayer({ identity: 'Spotify Premium' }), true);
    assert.equal(isSpotifyPlayer({ identity: 'spotify_player' }), true);
    assert.equal(isSpotifyPlayer({ desktopEntry: 'spotify' }), true);
  });

  test('rejects other players', () => {
    assert.equal(isSpotifyPlayer({ identity: 'VLC', busName: 'org.mpris.MediaPlayer2.vlc' }), false);
    assert.equal(isSpotifyPlayer({ identity: 'firefox' }), false);
    assert.equal(isSpotifyPlayer({ identity: 'mpv', desktopEntry: 'mpv' }), false);
  });

  test('handles null, undefined and missing fields', () => {
    assert.equal(isSpotifyPlayer(null), false);
    assert.equal(isSpotifyPlayer(undefined), false);
    assert.equal(isSpotifyPlayer({}), false);
    assert.equal(isSpotifyPlayer({ identity: null, busName: undefined }), false);
  });
});

describe('spotifyPlayerctlArgs', () => {
  test('returns the expected player list', () => {
    assert.deepEqual(spotifyPlayerctlArgs(),
      ['spotify', 'spotifyd', 'spotify_player', 'org.mpris.MediaPlayer2.spotify']);
  });

  test('short names are lowercase; every entry mentions spotify', () => {
    // The full D-Bus name keeps its canonical mixed case (bus names are case-sensitive).
    const args = spotifyPlayerctlArgs();
    for (const a of args.filter((n) => !n.includes('.'))) {
      assert.equal(a, a.toLowerCase());
    }
    for (const a of args) {
      assert.ok(a.toLowerCase().includes('spotify'));
      assert.ok(!a.includes(',') && !a.includes(' '));
    }
  });
});

describe('Effects.js unit tests', () => {
  const fullSettings = {
    autoDnd: true,
    pauseSpotifyOnFocusEnd: true,
    chime: true
  };

  test('wanted effects when entering focus: DND on, no chime, no pause Spotify', () => {
    const fromState = { phase: 'idle' };
    const toState = { phase: 'focus', startedAt: 1000, endsAt: 2800 };

    const res = decideEffects(fromState, toState, fullSettings, DEFAULT_EFFECTS_STATE);

    assert.deepEqual(res.wanted, ['dnd_on']);
    assert.deepEqual(res.restore, []);
    assert.equal(res.effects.dnd, true);
    assert.equal(res.effects.chime, false);
    assert.equal(res.effects.pauseSpotify, false);
    assert.equal(res.nextEffectsState.dndActive, true);
    assert.ok(res.nextEffectsState.lastHandledKey.includes('idle->focus'));
  });

  test('wanted effects when focus hits 0:00 with overtime: chime and pause Spotify, DND stays on', () => {
    const fromState = { phase: 'focus', startedAt: 1000, endsAt: 2800 };
    const toState = { phase: 'overtime', overtimeSince: 2800 };
    const currentEffectsState = { lastHandledKey: 'idle->focus:1000', dndActive: true };

    const res = decideEffects(fromState, toState, fullSettings, currentEffectsState);

    // Chime and Spotify pause wanted
    assert.ok(res.wanted.includes('chime'));
    assert.ok(res.wanted.includes('pause_spotify'));
    assert.equal(res.effects.chime, true);
    assert.equal(res.effects.pauseSpotify, true);

    // DND is NOT restored yet because overtime is ongoing focus work
    assert.deepEqual(res.restore, []);
    assert.equal(res.effects.dnd, null);
    assert.equal(res.nextEffectsState.dndActive, true);
  });

  test('restore set when leaving overtime: DND restored to off', () => {
    const fromState = { phase: 'overtime', overtimeSince: 2800 };
    const toState = { phase: 'shortBreak', startedAt: 3500, endsAt: 3800 };
    const currentEffectsState = { lastHandledKey: 'focus->overtime:2800', dndActive: true };

    const res = decideEffects(fromState, toState, fullSettings, currentEffectsState);

    assert.ok(res.restore.includes('dnd_off'));
    assert.equal(res.effects.dnd, false);
    assert.equal(res.nextEffectsState.dndActive, false);
    assert.equal(res.effects.chime, false);
  });

  test('wanted effects and restore set when focus ends with ready (0:00 reached)', () => {
    const fromState = { phase: 'focus', startedAt: 1000, endsAt: 2800 };
    const toState = { phase: 'ready', startedAt: null, endsAt: null };
    const currentEffectsState = { lastHandledKey: 'idle->focus:1000', dndActive: true };

    const res = decideEffects(fromState, toState, fullSettings, currentEffectsState);

    assert.ok(res.wanted.includes('chime'));
    assert.ok(res.wanted.includes('pause_spotify'));
    assert.ok(res.restore.includes('dnd_off'));
    assert.equal(res.effects.chime, true);
    assert.equal(res.effects.pauseSpotify, true);
    assert.equal(res.effects.dnd, false);
    assert.equal(res.nextEffectsState.dndActive, false);
  });

  test('wanted effects and restore set when focus ends with auto break (0:00 reached)', () => {
    const fromState = { phase: 'focus', startedAt: 1000, endsAt: 2800 };
    const toState = { phase: 'shortBreak', startedAt: 2800, endsAt: 3100 };
    const currentEffectsState = { lastHandledKey: 'idle->focus:1000', dndActive: true };

    const res = decideEffects(fromState, toState, fullSettings, currentEffectsState);

    assert.ok(res.wanted.includes('chime'));
    assert.ok(res.wanted.includes('pause_spotify'));
    assert.ok(res.restore.includes('dnd_off'));
    assert.equal(res.effects.chime, true);
    assert.equal(res.effects.pauseSpotify, true);
    assert.equal(res.effects.dnd, false);
    assert.equal(res.nextEffectsState.dndActive, false);
  });

  test('wanted effects when short or long break ends: chime on phase end, no DND or Spotify changes', () => {
    const fromState = { phase: 'shortBreak', startedAt: 2800, endsAt: 3100 };
    const toState = { phase: 'idle', startedAt: null, endsAt: null };
    const currentEffectsState = { lastHandledKey: 'focus->shortBreak:2800', dndActive: false };

    const res = decideEffects(fromState, toState, fullSettings, currentEffectsState);

    assert.deepEqual(res.wanted, ['chime']);
    assert.deepEqual(res.restore, []);
    assert.equal(res.effects.chime, true);
    assert.equal(res.effects.dnd, null);
    assert.equal(res.effects.pauseSpotify, false);

    // Same for long break
    const longFrom = { phase: 'longBreak', startedAt: 5000, endsAt: 5900 };
    const resLong = decideEffects(longFrom, toState, fullSettings, currentEffectsState);
    assert.deepEqual(resLong.wanted, ['chime']);
    assert.equal(resLong.effects.chime, true);
  });

  test('restore set on early focus cancellation / reset: DND off, no chime', () => {
    const fromState = { phase: 'focus', startedAt: 1000, endsAt: 2800 };
    const toState = { phase: 'idle', startedAt: null, endsAt: null };
    const currentEffectsState = { lastHandledKey: 'idle->focus:1000', dndActive: true };

    const res = decideEffects(fromState, toState, fullSettings, currentEffectsState);

    assert.ok(res.restore.includes('dnd_off'));
    assert.equal(res.effects.dnd, false);
    assert.equal(res.effects.chime, false);
    assert.equal(res.nextEffectsState.dndActive, false);
    // Spotify pause triggers on focus end
    assert.equal(res.effects.pauseSpotify, true);
  });

  test('idempotency — applying twice changes nothing', () => {
    const fromState = { phase: 'idle' };
    const toState = { phase: 'focus', startedAt: 1000, endsAt: 2800 };

    // 1st application
    const firstRes = decideEffects(fromState, toState, fullSettings, DEFAULT_EFFECTS_STATE);
    assert.equal(firstRes.wanted.length, 1);
    assert.equal(firstRes.effects.dnd, true);

    // 2nd application with the resulting nextEffectsState
    const secondRes = decideEffects(fromState, toState, fullSettings, firstRes.nextEffectsState);
    assert.deepEqual(secondRes.wanted, []);
    assert.deepEqual(secondRes.restore, []);
    assert.equal(secondRes.effects.dnd, null);
    assert.equal(secondRes.effects.chime, false);
    assert.equal(secondRes.effects.pauseSpotify, false);
    assert.deepEqual(secondRes.nextEffectsState, firstRes.nextEffectsState);
  });

  test('idempotency across instances (multi-monitor state synchronization via state file)', () => {
    const fromState = { phase: 'focus', startedAt: 1000, endsAt: 2800 };
    const toState = {
      phase: 'overtime',
      overtimeSince: 2800,
      // Monitor 1 already executed this transition and recorded it in the state file
      lastEffectKey: 'focus->overtime:2800'
    };

    // Monitor 2 reads the state file with clean local state
    const monitor2State = { lastHandledKey: 'idle->focus:1000', dndActive: true };
    const res = decideEffects(fromState, toState, fullSettings, monitor2State);

    // Must not re-apply!
    assert.deepEqual(res.wanted, []);
    assert.deepEqual(res.restore, []);
    assert.equal(res.effects.chime, false);
    assert.equal(res.effects.pauseSpotify, false);
  });

  test('effects not wanted when toggles are off', () => {
    const offSettings = {
      autoDnd: false,
      pauseSpotifyOnFocusEnd: false,
      chime: false
    };

    // 1. Entering focus with autoDnd = false
    const enterFocus = decideEffects(
      { phase: 'idle' },
      { phase: 'focus', startedAt: 1000, endsAt: 2800 },
      offSettings,
      DEFAULT_EFFECTS_STATE
    );
    assert.deepEqual(enterFocus.wanted, []);
    assert.deepEqual(enterFocus.restore, []);
    assert.equal(enterFocus.effects.dnd, null);
    assert.equal(enterFocus.nextEffectsState.dndActive, false);

    // 2. Focus ending with chime = false, pauseSpotify = false
    const focusEnd = decideEffects(
      { phase: 'focus', startedAt: 1000, endsAt: 2800 },
      { phase: 'ready', startedAt: null },
      offSettings,
      { lastHandledKey: 'none', dndActive: false }
    );
    assert.deepEqual(focusEnd.wanted, []);
    assert.deepEqual(focusEnd.restore, []);
    assert.equal(focusEnd.effects.chime, false);
    assert.equal(focusEnd.effects.pauseSpotify, false);
    assert.equal(focusEnd.effects.dnd, null);

    // 3. Break ending with chime = false
    const breakEnd = decideEffects(
      { phase: 'shortBreak', startedAt: 2800, endsAt: 3100 },
      { phase: 'idle' },
      offSettings,
      { lastHandledKey: 'none', dndActive: false }
    );
    assert.deepEqual(breakEnd.wanted, []);
    assert.equal(breakEnd.effects.chime, false);
  });

  test('helper functions: isPhaseEnd, isFocusEnd, isFocusEndAtZero', () => {
    assert.equal(isPhaseEnd('focus', 'overtime'), true);
    assert.equal(isPhaseEnd('focus', 'ready'), true);
    assert.equal(isPhaseEnd('focus', 'shortBreak'), true);
    assert.equal(isPhaseEnd('focus', 'longBreak'), true);
    assert.equal(isPhaseEnd('shortBreak', 'idle'), true);
    assert.equal(isPhaseEnd('longBreak', 'idle'), true);
    assert.equal(isPhaseEnd('focus', 'idle'), false); // early cancel
    assert.equal(isPhaseEnd('idle', 'focus'), false);

    assert.equal(isFocusEnd('focus', 'overtime'), true);
    assert.equal(isFocusEnd('focus', 'ready'), true);
    assert.equal(isFocusEnd('focus', 'idle'), true);
    assert.equal(isFocusEnd('overtime', 'idle'), true);
    assert.equal(isFocusEnd('shortBreak', 'idle'), false);

    assert.equal(isFocusEndAtZero({ phase: 'focus' }, { phase: 'overtime' }), true);
    assert.equal(isFocusEndAtZero({ phase: 'focus' }, { phase: 'ready' }), true);
    assert.equal(isFocusEndAtZero({ phase: 'focus' }, { phase: 'idle' }), false);
  });
});

describe('nudge/notify helpers', () => {
  test('shouldPauseSpotifyOnNudge gate', () => {
    assert.equal(shouldPauseSpotifyOnNudge({ nudge: true }), true);
    assert.equal(shouldPauseSpotifyOnNudge({ nudge: false }), false);
    assert.equal(shouldPauseSpotifyOnNudge(undefined), false);
    assert.equal(shouldPauseSpotifyOnNudge(null), false);
  });
  test('focus-suggestion Spotify choice is independent from the break Spotify setting', () => {
    for (const nudge of [false, true]) {
      for (const pauseSpotifyOnNudge of [false, true]) {
        for (const pauseSpotifyOnFocusEnd of [false, true]) {
          assert.equal(shouldPauseSpotifyOnNudge({ nudge, pauseSpotifyOnNudge, pauseSpotifyOnFocusEnd }),
            nudge && pauseSpotifyOnNudge, JSON.stringify({ nudge, pauseSpotifyOnNudge, pauseSpotifyOnFocusEnd }));
        }
      }
    }
  });
  test('sanitizeNotifyText', () => {
    assert.equal(sanitizeNotifyText('hello world'), 'hello world');
    assert.equal(sanitizeNotifyText('a\nb\r\nc'), 'a b c');
    assert.equal(sanitizeNotifyText(''), '');
    const long = 'x'.repeat(300);
    assert.equal(sanitizeNotifyText(long), long);
  });
});

describe('settings panel wiring', () => {
  test('Panel.qml wires every settings key including longBreakTriggerMode', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
    for (const key of ['focusMinutes', 'shortBreakMinutes', 'longBreakMinutes', 'longBreakTriggerMode',
      'longBreakAfterSessions', 'longBreakAfterMinutes', 'endOfFocus', 'allowPause', 'autoDnd',
      'pauseSpotifyOnFocusEnd', 'chime', 'confetti', 'nudge', 'nudgeGapMinutes', 'minLoggedMinutes']) {
      assert.ok(src.includes('"' + key + '"') || src.includes('settings.' + key), key);
    }
    assert.ok(!src.includes('applyPreset'));
  });
});

describe('spotify resume', () => {
  const focusEnd = { phase: 'focus', startedAt: 1, endsAt: 100 };
  const ready = { phase: 'ready', startedAt: null, endsAt: null };
  const idle = { phase: 'idle', startedAt: null, endsAt: null };
  const focus2 = { phase: 'focus', startedAt: 500, endsAt: 900 };
  const s = { pauseSpotifyOnFocusEnd: true };

  test('resume once on next focus after pause', () => {
    const a = decideEffects(focusEnd, ready, s, DEFAULT_EFFECTS_STATE);
    assert.equal(a.effects.pauseSpotify, true);
    assert.equal(a.effects.resumeSpotify, false);
    assert.equal(a.nextEffectsState.spotifyPausedByUs, true);
    const b = decideEffects(ready, focus2, s, a.nextEffectsState);
    assert.equal(b.effects.resumeSpotify, true);
    assert.equal(b.nextEffectsState.spotifyPausedByUs, false);
    const c = decideEffects(idle, { phase: 'focus', startedAt: 1500, endsAt: 1900 }, s, b.nextEffectsState);
    assert.equal(c.effects.resumeSpotify, false);
  });
  test('no resume when no pause happened', () => {
    assert.equal(decideEffects(idle, focus2, s, DEFAULT_EFFECTS_STATE).effects.resumeSpotify, false);
  });
  test('no resume on non-focus transitions', () => {
    const st = { lastHandledKey: null, dndActive: false, spotifyPausedByUs: true };
    const r = decideEffects(ready, { phase: 'shortBreak', startedAt: 5, endsAt: 305 }, s, st);
    assert.equal(r.effects.resumeSpotify, false);
    assert.equal(r.nextEffectsState.spotifyPausedByUs, true);
  });
  test('resume after break auto-start into focus', () => {
    const st = { lastHandledKey: null, dndActive: false, spotifyPausedByUs: true };
    const r = decideEffects({ phase: 'shortBreak', startedAt: 5, endsAt: 305 }, { phase: 'focus', startedAt: 305, endsAt: 900 }, s, st);
    assert.equal(r.effects.resumeSpotify, true);
  });
  test('shouldResumeSpotify helper', () => {
    assert.equal(shouldResumeSpotify({ spotifyPausedByUs: true }, {}), true);
    assert.equal(shouldResumeSpotify({ spotifyPausedByUs: false }, {}), false);
    assert.equal(shouldResumeSpotify({ spotifyPausedByUs: true }, { pauseSpotifyOnFocusEnd: false }), false);
    assert.equal(shouldResumeSpotify(null, {}), false);
  });
});
