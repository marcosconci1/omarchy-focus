import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  DEFAULT_STATE,
  DAY_LABELS,
  normalizeSettings,
  normalizeState,
  startFocus,
  startBreak,
  pause,
  resume,
  tick,
  finish,
  overtimeReminder,
  skip,
  getRemainingSeconds,
  formatTime,
  computeLoggedSession,
  getBucketLevel,
  getWeekStartAnchor,
  bucketHeatmap,
  shouldNudge
} from '../Model.js';

describe('Model.js unit tests', () => {
  test('normalize defaults when given empty or partial settings', () => {
    const s = normalizeSettings({});
    assert.deepEqual(s, DEFAULT_SETTINGS);
    assert.equal(s.focusMinutes, 30);
    assert.equal(s.shortBreakMinutes, 5);
    assert.equal(s.longBreakMinutes, 15);
    assert.equal(s.longBreakAfterMinutes, 90);
    assert.equal(s.endOfFocus, 'overtime');
    assert.equal(s.allowPause, true);
    assert.equal(s.autoDnd, true);
    assert.equal(s.pauseSpotifyOnFocusEnd, true);
    assert.equal(s.chime, true);
    assert.equal(s.confetti, true);
    assert.equal(s.nudge, true);
    assert.equal(s.nudgeGapMinutes, 90);
    assert.equal(s.minLoggedMinutes, 5);

    // Overrides
    const custom = normalizeSettings({ focusMinutes: 25, endOfFocus: 'auto', chime: false, allowPause: false });
    assert.equal(custom.focusMinutes, 25);
    assert.equal(custom.endOfFocus, 'auto');
    assert.equal(custom.chime, false);
    assert.equal(custom.allowPause, false);
    assert.equal(custom.shortBreakMinutes, 5);
  });

  test('focus->overtime at 0:00 with endOfFocus=overtime', () => {
    const settings = normalizeSettings({ focusMinutes: 30, endOfFocus: 'overtime' });
    const now = 1000;
    const s1 = startFocus(DEFAULT_STATE, settings, now);
    assert.equal(s1.phase, 'focus');
    assert.equal(s1.startedAt, 1000);
    assert.equal(s1.endsAt, 1000 + 30 * 60);

    // Before end
    const tickMid = tick(s1, settings, 2000);
    assert.equal(tickMid.state.phase, 'focus');
    assert.equal(tickMid.loggedSession, null);

    // At 0:00 (endsAt)
    const tickEnd = tick(s1, settings, 1000 + 30 * 60);
    assert.equal(tickEnd.state.phase, 'overtime');
    assert.equal(tickEnd.state.overtimeSince, 1000 + 30 * 60);
    assert.equal(tickEnd.loggedSession, null);

    // Remaining seconds in overtime counts up
    const rem = getRemainingSeconds(tickEnd.state, 1000 + 30 * 60 + 45);
    assert.equal(rem, 45);
    assert.equal(formatTime(rem, true), '+00:45');
  });

  test('focus->ready with endOfFocus=ready', () => {
    const settings = normalizeSettings({ focusMinutes: 30, endOfFocus: 'ready', minLoggedMinutes: 5 });
    const now = 1000;
    const s1 = startFocus(DEFAULT_STATE, settings, now);

    const endT = 1000 + 30 * 60;
    const tickEnd = tick(s1, settings, endT);
    assert.equal(tickEnd.state.phase, 'ready');
    assert.equal(tickEnd.state.focusMinutesSinceLongBreak, 30);
    assert.deepEqual(tickEnd.loggedSession, { t: endT, minutes: 30 });
  });

  test('focus->shortBreak with endOfFocus=auto', () => {
    const settings = normalizeSettings({
      focusMinutes: 30,
      shortBreakMinutes: 5,
      endOfFocus: 'auto',
      longBreakAfterMinutes: 90
    });
    const now = 1000;
    const s1 = startFocus(DEFAULT_STATE, settings, now);

    const endT = 1000 + 30 * 60;
    const tickEnd = tick(s1, settings, endT);
    assert.equal(tickEnd.state.phase, 'shortBreak');
    assert.equal(tickEnd.state.endsAt, endT + 5 * 60);
    assert.equal(tickEnd.state.focusMinutesSinceLongBreak, 30);
    assert.deepEqual(tickEnd.loggedSession, { t: endT, minutes: 30 });
  });

  test('long break after accumulating >= longBreakAfterMinutes (short focuses summing past 90)', () => {
    const settings = normalizeSettings({
      focusMinutes: 30,
      shortBreakMinutes: 5,
      longBreakMinutes: 15,
      longBreakAfterMinutes: 90,
      endOfFocus: 'auto'
    });

    let state = DEFAULT_STATE;
    let t = 1000;

    // Session 1: 30 min focus -> short break (accum = 30)
    state = startFocus(state, settings, t);
    t += 30 * 60;
    let res = tick(state, settings, t);
    state = res.state;
    assert.equal(state.phase, 'shortBreak');
    assert.equal(state.focusMinutesSinceLongBreak, 30);

    // End break 1 (5 min)
    t += 5 * 60;
    state = tick(state, settings, t).state;
    assert.equal(state.phase, 'idle');

    // Session 2: 30 min focus -> short break (accum = 60)
    state = startFocus(state, settings, t);
    t += 30 * 60;
    res = tick(state, settings, t);
    state = res.state;
    assert.equal(state.phase, 'shortBreak');
    assert.equal(state.focusMinutesSinceLongBreak, 60);

    // End break 2
    t += 5 * 60;
    state = tick(state, settings, t).state;

    // Session 3: 35 min custom focus to exceed 90 min (accum was 60, +35 = 95 >= 90)
    const customSettings = { ...settings, focusMinutes: 35 };
    state = startFocus(state, customSettings, t);
    t += 35 * 60;
    res = tick(state, customSettings, t);
    state = res.state;
    // Should transition to longBreak!
    assert.equal(state.phase, 'longBreak');
    assert.equal(state.endsAt, t + 15 * 60);
    // Accumulated focus minutes reset after entering long break
    assert.equal(state.focusMinutesSinceLongBreak, 0);
  });

  test('pause stores pausedRemaining and resume rewrites endsAt (paused time does not eat countdown)', () => {
    const settings = normalizeSettings({ focusMinutes: 20 });
    let t = 1000;
    let state = startFocus(DEFAULT_STATE, settings, t);
    assert.equal(state.endsAt, 1000 + 20 * 60); // 2200

    // Advance 5 minutes (300 sec)
    t = 1300;
    assert.equal(getRemainingSeconds(state, t), 900); // 15 min left

    // Pause at t = 1300
    state = pause(state, t);
    assert.equal(state.pausedAt, 1300);
    assert.equal(state.pausedRemaining, 900);
    assert.equal(getRemainingSeconds(state, 1300), 900);

    // Wait 10 minutes while paused
    t = 1900;
    // Remaining seconds must still be 900!
    assert.equal(getRemainingSeconds(state, t), 900);

    // Resume at t = 1900
    state = resume(state, t);
    assert.equal(state.pausedAt, null);
    assert.equal(state.pausedRemaining, null);
    // endsAt must have moved forward by the 600 paused seconds (1900 + 900 = 2800)
    assert.equal(state.endsAt, 2800);
    assert.equal(getRemainingSeconds(state, t), 900);
  });

  test('overtime minutes included in logged total', () => {
    const settings = normalizeSettings({ focusMinutes: 30, minLoggedMinutes: 5, endOfFocus: 'overtime' });
    let t = 1000;
    let state = startFocus(DEFAULT_STATE, settings, t);

    // Hit 0:00 -> switch to overtime
    t = 1000 + 30 * 60; // 2800
    state = tick(state, settings, t).state;
    assert.equal(state.phase, 'overtime');

    // Run overtime for 12 minutes (720s)
    t = 2800 + 12 * 60; // 3520

    // Stop / finish session
    const res = finish(state, settings, t);
    assert.equal(res.state.phase, 'shortBreak');
    // Total logged minutes should be 30 (planned) + 12 (overtime) = 42
    assert.deepEqual(res.loggedSession, { t: 3520, minutes: 42 });
    assert.equal(res.state.focusMinutesSinceLongBreak, 42);
  });

  for (const action of [finish, skip]) {
    for (const overtimePauseMinutes of [0, 10]) {
      test(`${action.name} uses settings for legacy overtime after a focus pause and ${overtimePauseMinutes} minutes paused in overtime`, () => {
        const settings = normalizeSettings({ focusMinutes: 30 });
        // Legacy timestamps include a ten-minute focus pause; overtime
        // resumes can shift overtimeSince further without changing endsAt.
        const legacy = {
          phase: 'overtime',
          startedAt: 1000,
          endsAt: 1000 + (30 + 10) * 60,
          overtimeSince: 1000 + (30 + 10 + overtimePauseMinutes) * 60,
          focusMinutesSinceLongBreak: 12,
          sessionsSinceLongBreak: 2
        };
        const now = legacy.overtimeSince + 2 * 60;
        const result = action(legacy, settings, now);
        assert.deepEqual(result.loggedSession, { t: now, minutes: 30 + 2 });
        assert.equal(result.state.focusMinutesSinceLongBreak, 12 + 30 + 2);
        assert.equal(result.state.sessionsSinceLongBreak, 3);
        assert.equal(result.state.phase, 'shortBreak');
        assert.equal(normalizeState(legacy).completedFocusMinutes, null);
      });
    }

    test(`${action.name} retains an explicit overtime snapshot after pauses and a settings edit`, () => {
      const settings = normalizeSettings({ focusMinutes: 30 });
      let state = startFocus(DEFAULT_STATE, settings, 1000);
      state = pause(state, 1000 + 10 * 60, settings);
      state = resume(state, state.pausedAt + 10 * 60);
      state = tick(state, settings, state.endsAt).state;
      assert.equal(state.completedFocusMinutes, 30);
      state = pause(state, state.overtimeSince + 60, settings);
      state = resume(state, state.pausedAt + 10 * 60);
      const persisted = JSON.parse(JSON.stringify(state));
      assert.equal(normalizeState(persisted).completedFocusMinutes, 30);
      const editedSettings = { ...settings, focusMinutes: 60 };
      const now = persisted.overtimeSince + 2 * 60;
      const result = action(persisted, editedSettings, now);
      assert.deepEqual(result.loggedSession, { t: now, minutes: 30 + 2 });
      assert.equal(result.state.focusMinutesSinceLongBreak, 30 + 2);
      assert.equal(result.state.sessionsSinceLongBreak, 1);
      assert.equal(result.state.phase, 'shortBreak');
    });
  }

  test('sessions < 5 min not logged', () => {
    const settings = normalizeSettings({ focusMinutes: 30, minLoggedMinutes: 5 });
    let t = 1000;
    let state = startFocus(DEFAULT_STATE, settings, t);

    // Finish early after 4 minutes (240s)
    t = 1240;
    const res = finish(state, settings, t);
    assert.equal(res.state.phase, 'shortBreak');
    assert.equal(res.loggedSession, null);
    assert.equal(res.state.focusMinutesSinceLongBreak, 4);

    // Test computeLoggedSession directly
    assert.equal(computeLoggedSession(4, 5, 2000), null);
    assert.deepEqual(computeLoggedSession(5, 5, 2000), { t: 2000, minutes: 5 });
  });

  test('formatTime including overtime "+" format', () => {
    assert.equal(formatTime(0, false), '00:00');
    assert.equal(formatTime(65, false), '01:05');
    assert.equal(formatTime(30 * 60, false), '30:00');
    assert.equal(formatTime(0, true), '+00:00');
    assert.equal(formatTime(5, true), '+00:05');
    assert.equal(formatTime(125, true), '+02:05');
    assert.equal(formatTime(3600, true), '+60:00');
  });

  test('when allowPause is false, pause() is a no-op (state unchanged)', () => {
    const settings = normalizeSettings({ focusMinutes: 25, allowPause: false });
    let t = 1000;
    let state = startFocus(DEFAULT_STATE, settings, t);
    assert.equal(state.phase, 'focus');
    assert.equal(state.pausedAt, null);
    assert.equal(state.pausedRemaining, null);

    // Call pause with allowPause=false settings
    const afterPause1 = pause(state, t + 300, settings);
    assert.deepEqual(afterPause1, state);
    assert.equal(afterPause1.pausedAt, null);

    // Also test passing settings as 2nd arg
    const afterPause2 = pause(state, settings, t + 300);
    assert.deepEqual(afterPause2, state);
  });

  test('when allowPause is true explicitly, pause stores pausedRemaining and resume rewrites endsAt', () => {
    const settings = normalizeSettings({ focusMinutes: 20, allowPause: true });
    let t = 1000;
    let state = startFocus(DEFAULT_STATE, settings, t);
    assert.equal(state.endsAt, 2200);

    state = pause(state, t + 300, settings);
    assert.equal(state.pausedAt, 1300);
    assert.equal(state.pausedRemaining, 900);

    // Resume after 5 minutes paused (t = 1600)
    state = resume(state, 1600);
    assert.equal(state.pausedAt, null);
    assert.equal(state.pausedRemaining, null);
    assert.equal(state.endsAt, 1600 + 900); // 2500
  });

  test('finish() for an early-stopped focus session (before 0:00): logs elapsed minutes as a PARTIAL session when >= minLoggedMinutes', () => {
    const settings = normalizeSettings({ focusMinutes: 30, minLoggedMinutes: 5 });
    let t = 1000;
    let state = startFocus(DEFAULT_STATE, settings, t);

    // User stops 12 minutes into the 30-minute session (at 1000 + 720 = 1720)
    t = 1720;
    const res = finish(state, settings, t);
    assert.equal(res.state.phase, 'shortBreak');
    assert.ok(res.loggedSession);
    assert.equal(res.loggedSession.minutes, 12);
    assert.equal(res.loggedSession.t, 1720);
    assert.equal(res.loggedSession.partial, true);
    assert.equal(res.state.focusMinutesSinceLongBreak, 12);

    // Paused early session finished: elapsed should be based on pausedAt
    let state2 = startFocus(DEFAULT_STATE, settings, 2000);
    // Pause at 2000 + 10 * 60 = 2600 (10 min in)
    state2 = pause(state2, 2600);
    assert.equal(state2.pausedAt, 2600);
    // User clicks reset/finish at t = 3500 (still paused)
    const res2 = finish(state2, settings, 3500);
    assert.equal(res2.state.phase, 'shortBreak');
    assert.ok(res2.loggedSession);
    assert.equal(res2.loggedSession.minutes, 10);
    assert.equal(res2.loggedSession.partial, true);
    assert.equal(res2.state.focusMinutesSinceLongBreak, 10);
  });

  test('getBucketLevel maps minutes to 1-14/15-29/30-59/60+ correctly', () => {
    assert.equal(getBucketLevel(0), 0);
    assert.equal(getBucketLevel(-5), 0);
    assert.equal(getBucketLevel(1), 1);
    assert.equal(getBucketLevel(14), 1);
    assert.equal(getBucketLevel(15), 2);
    assert.equal(getBucketLevel(29), 2);
    assert.equal(getBucketLevel(30), 3);
    assert.equal(getBucketLevel(59), 3);
    assert.equal(getBucketLevel(60), 4);
    assert.equal(getBucketLevel(120), 4);
  });

  test('getWeekStartAnchor calculates Monday 00:00:00 anchor', () => {
    // 2026-11-04 12:00:00 is a Wednesday
    const anchor = getWeekStartAnchor(new Date(2026, 10, 4, 12, 0, 0));
    const monday = new Date(anchor * 1000);
    assert.equal(monday.getDay(), 1); // 1 = Monday
    assert.equal(monday.getDate(), 2); // 2026-11-02
    assert.equal(monday.getHours(), 0);
    assert.equal(monday.getMinutes(), 0);
  });

  test('bucketHeatmap returns Mon-based counts across multiple days', () => {
    const weekStart = 1000000;
    const daySec = 86400;
    const entries = [
      { t: weekStart + 3600, minutes: 25 },
      { t: weekStart + daySec + 3600, minutes: 25 },
      { t: weekStart + 2 * daySec + 3600, minutes: 50 },
      { t: weekStart + 6 * daySec + 3600, minutes: 90 },
      { t: weekStart - 3600, minutes: 25 },
      { t: weekStart + 7 * daySec, minutes: 25 }
    ];
    const res = bucketHeatmap(entries, 0, weekStart);
    assert.deepEqual(res.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    assert.deepEqual(res.counts, [1, 1, 1, 0, 0, 0, 1]);
  });

  test('bucketHeatmap counts several sessions on the same day, including more than 6', () => {
    const weekStart = 1000000;
    const entries = [];
    for (let i = 0; i < 9; i++) entries.push({ t: weekStart + 3600 * (i + 1), minutes: 25 });
    entries.push({ t: weekStart + 4 * 86400 + 60, minutes: 25 });
    entries.push({ t: weekStart + 4 * 86400 + 120, minutes: 25 });
    const res = bucketHeatmap(entries, 0, weekStart);
    assert.equal(res.counts[0], 9);
    assert.equal(res.counts[4], 2);
    assert.equal(res.counts.length, 7);
  });

  test('bucketHeatmap ignores entries below the minLoggedMinutes threshold', () => {
    const weekStart = 1000000;
    const entries = [
      { t: weekStart + 10, minutes: 4 },
      { t: weekStart + 20, minutes: 5 },
      { t: weekStart + 30, minutes: 30 }
    ];
    assert.equal(bucketHeatmap(entries, 5, weekStart).counts[0], 2);
    assert.equal(bucketHeatmap(entries, 0, weekStart).counts[0], 3);
  });

  test('bucketHeatmap handles empty or missing logs', () => {
    assert.deepEqual(bucketHeatmap([], 5, 1000000).counts, [0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(bucketHeatmap(undefined, 5, 1000000).counts, [0, 0, 0, 0, 0, 0, 0]);
    assert.equal(bucketHeatmap([], 5, 1000000).days.length, 7);
  });

  describe('shouldNudge unit tests', () => {
    test('not due when idle time < nudgeGapMinutes', () => {
      const lastFocus = 1000;
      const gapMin = 90; // 5400s
      // 60 minutes idle (3600s)
      const now = 1000 + 3600;
      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, lastNudgedAt: null }), false);
      assert.equal(shouldNudge(now, lastFocus, gapMin, null, 'idle', true), false);
    });

    test('due when idle time >= nudgeGapMinutes', () => {
      const lastFocus = 1000;
      const gapMin = 90; // 5400s
      // 90 minutes idle (5400s)
      const now = 1000 + 5400;
      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, lastNudgedAt: null }), true);
      // 120 minutes idle (7200s)
      assert.equal(shouldNudge(1000 + 7200, lastFocus, gapMin, null, 'idle', true), true);
    });

    test('suppresses repeat reminders until another full interval has elapsed', () => {
      const lastFocus = 1000;
      const gapMin = 90; // 5400s
      const firstNudgeTime = 1000 + 5400; // 6400

      // Due at 6400
      assert.equal(shouldNudge({ now: firstNudgeTime, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, lastNudgedAt: null }), true);

      // Suppose nudge was sent at 6400. Later at 8000 (still in the same idle gap):
      const laterTime = 8000;
      assert.equal(shouldNudge({ now: laterTime, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, lastNudgedAt: firstNudgeTime }), false);
      assert.equal(shouldNudge(laterTime, lastFocus, gapMin, firstNudgeTime, 'idle', true), false);
    });

    test('any focus session resets the idle gap', () => {
      const lastFocus1 = 1000;
      const gapMin = 90; // 5400s
      const nudgedTime = 6400;

      // User conducts a focus session ending at t = 10000
      const lastFocus2 = 10000;

      // At t = 12000 (2000s into new idle period < 5400s)
      assert.equal(shouldNudge({ now: 12000, lastFocusAt: lastFocus2, nudgeGapMinutes: gapMin, lastNudgedAt: nudgedTime }), false);

      // At t = 15400 (5400s into new idle period): due again!
      assert.equal(shouldNudge({ now: 15400, lastFocusAt: lastFocus2, nudgeGapMinutes: gapMin, lastNudgedAt: nudgedTime }), true);
    });

    test('never fires during an active session or a break or ready', () => {
      const lastFocus = 1000;
      const now = 10000; // ample time has passed
      const gapMin = 90;

      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, phase: 'focus' }), false);
      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, phase: 'overtime' }), false);
      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, phase: 'shortBreak' }), false);
      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, phase: 'longBreak' }), false);
      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, phase: 'ready' }), false);
    });

    test('never fires when nudge setting is disabled', () => {
      const lastFocus = 1000;
      const now = 10000;
      const gapMin = 90;

      assert.equal(shouldNudge({ now, lastFocusAt: lastFocus, nudgeGapMinutes: gapMin, nudge: false }), false);
      assert.equal(shouldNudge(now, lastFocus, gapMin, null, 'idle', false), false);
      assert.equal(shouldNudge({ phase: 'idle' }, { nudge: false }, now, lastFocus, null), false);
    });
  });
  describe('long break trigger mode', () => {
    const sess = { focusMinutes: 5, minLoggedMinutes: 1, endOfFocus: 'auto', longBreakTriggerMode: 'sessions', longBreakAfterSessions: 2 };
    const runFocus = (st, s, t0) => tick(startFocus(st, s, t0), s, t0 + s.focusMinutes * 60).state;

    test('defaults include new fields', () => {
      assert.equal(DEFAULT_SETTINGS.longBreakTriggerMode, 'minutes');
      assert.equal(DEFAULT_SETTINGS.longBreakAfterSessions, 4);
      assert.equal(DEFAULT_STATE.sessionsSinceLongBreak, 0);
    });

    test('invalid mode falls back to minutes', () => {
      assert.equal(normalizeSettings({ longBreakTriggerMode: 'bogus' }).longBreakTriggerMode, 'minutes');
      assert.equal(normalizeSettings({ longBreakAfterSessions: 0 }).longBreakAfterSessions, 4);
    });

    test('sessions mode triggers long break after N sessions', () => {
      const s = normalizeSettings(sess);
      const a = runFocus(DEFAULT_STATE, s, 1000);
      assert.equal(a.phase, 'shortBreak');
      assert.equal(a.sessionsSinceLongBreak, 1);
      const b = runFocus(a, s, 5000);
      assert.equal(b.phase, 'longBreak');
      assert.equal(b.sessionsSinceLongBreak, 0);
      assert.equal(b.focusMinutesSinceLongBreak, 0);
    });

    test('minutes mode unchanged', () => {
      const s = normalizeSettings(Object.assign({}, sess, { longBreakTriggerMode: 'minutes', longBreakAfterMinutes: 90 }));
      const b = runFocus(runFocus(DEFAULT_STATE, s, 1000), s, 5000);
      assert.equal(b.phase, 'shortBreak');
      assert.equal(b.sessionsSinceLongBreak, 2);
      assert.equal(b.focusMinutesSinceLongBreak, 10);
    });

    test('sessionsSinceLongBreak persists through normalize', () => {
      assert.equal(normalizeState({ sessionsSinceLongBreak: 3 }).sessionsSinceLongBreak, 3);
      assert.equal(normalizeState({}).sessionsSinceLongBreak, 0);
    });
  });
});

describe('breakEndMode', () => {
  const brk = (phase) => ({ phase, startedAt: 1000, endsAt: 1300, focusMinutesSinceLongBreak: 12, sessionsSinceLongBreak: 2 });
  test('default and invalid fallback', () => {
    assert.equal(DEFAULT_SETTINGS.breakEndMode, 'wait');
    assert.equal(normalizeSettings({}).breakEndMode, 'wait');
    assert.equal(normalizeSettings({ breakEndMode: 'bogus' }).breakEndMode, 'wait');
    assert.equal(normalizeSettings({ breakEndMode: 'auto' }).breakEndMode, 'auto');
  });
  for (const phase of ['shortBreak', 'longBreak']) {
    test(`auto from ${phase} starts focus`, () => {
      const r = tick(brk(phase), { breakEndMode: 'auto', focusMinutes: 25 }, 1300);
      assert.equal(r.state.phase, 'focus');
      assert.equal(r.state.startedAt, 1300);
      assert.equal(r.state.endsAt, 1300 + 25 * 60);
      assert.equal(r.state.focusMinutesSinceLongBreak, 12);
      assert.equal(r.state.sessionsSinceLongBreak, 2);
      assert.equal(r.loggedSession, null);
    });
    test(`wait from ${phase} goes idle`, () => {
      const r = tick(brk(phase), { breakEndMode: 'wait' }, 1300);
      assert.equal(r.state.phase, 'idle');
      assert.equal(r.state.endsAt, null);
      assert.equal(r.state.sessionsSinceLongBreak, 2);
    });
  }
  test('auto does not fire before break ends', () => {
    assert.equal(tick(brk('shortBreak'), { breakEndMode: 'auto' }, 1299).state.phase, 'shortBreak');
  });
});

  test('overtimeReminder fires per gap, escalates, dedupes via level, 0 disables', () => {
    const settings = normalizeSettings({ overtimeReminderMinutes: 5 });
    const st = Object.assign({}, DEFAULT_STATE, {
      phase: 'overtime',
      overtimeSince: 1000,
      overtimeReminderLevel: 0
    });

    // 4 minutes in: below the gap
    assert.equal(overtimeReminder(st, settings, 1000 + 4 * 60), null);
    // 5 minutes: level 1
    let r = overtimeReminder(st, settings, 1000 + 5 * 60);
    assert.deepEqual(r, { level: 1, minutes: 5 });
    // handled level 1: silent until the next gap
    const handled1 = Object.assign({}, st, { overtimeReminderLevel: 1 });
    assert.equal(overtimeReminder(handled1, settings, 1000 + 6 * 60), null);
    // 10 minutes: level 2
    r = overtimeReminder(handled1, settings, 1000 + 10 * 60);
    assert.deepEqual(r, { level: 2, minutes: 10 });
    // long overtime: level keeps growing
    const handled3 = Object.assign({}, st, { overtimeReminderLevel: 3 });
    r = overtimeReminder(handled3, settings, 1000 + 21 * 60);
    assert.deepEqual(r, { level: 4, minutes: 21 });
    // gap 0 disables
    const off = normalizeSettings({ overtimeReminderMinutes: 0 });
    assert.equal(overtimeReminder(st, off, 1000 + 60 * 60), null);
    // only overtime phase
    const focus = Object.assign({}, DEFAULT_STATE, { phase: 'focus', endsAt: 2000, startedAt: 1000 });
    assert.equal(overtimeReminder(focus, settings, 5000), null);
  });
