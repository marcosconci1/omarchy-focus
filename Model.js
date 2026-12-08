// Model.js - Pure JavaScript timer logic and state management for omarchy-focus
// Compatible with both QML JS engine and Node.js (no Qt imports, .pragma-free)

const DEFAULT_SETTINGS = Object.freeze({
  focusMinutes: 30,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  longBreakAfterMinutes: 90,
  longBreakTriggerMode: "minutes",
  longBreakAfterSessions: 4,
  endOfFocus: "overtime",
  breakEndMode: "wait",
  overtimeReminderMinutes: 5,
  allowPause: true,
  autoDnd: true,
  pauseSpotifyOnFocusEnd: true,
  chime: true,
  confetti: true,
  ambientCues: true,
  nudge: true,
  pauseSpotifyOnNudge: true,
  nudgeGapMinutes: 90,
  minLoggedMinutes: 5
});

const DEFAULT_STATE = Object.freeze({
  phase: "idle",
  endsAt: null,
  startedAt: null,
  pausedAt: null,
  pausedRemaining: null,
  pausedSeconds: 0,
  overtimeSince: null,
  focusMinutesSinceLongBreak: 0,
  sessionsSinceLongBreak: 0,
  longBreakCycleDay: null
});

function normalizeSettings(raw) {
  const src = (raw && typeof raw === "object") ? raw : {};
  return {
    focusMinutes: typeof src.focusMinutes === "number" && src.focusMinutes > 0 ? src.focusMinutes : DEFAULT_SETTINGS.focusMinutes,
    shortBreakMinutes: typeof src.shortBreakMinutes === "number" && src.shortBreakMinutes > 0 ? src.shortBreakMinutes : DEFAULT_SETTINGS.shortBreakMinutes,
    longBreakMinutes: typeof src.longBreakMinutes === "number" && src.longBreakMinutes > 0 ? src.longBreakMinutes : DEFAULT_SETTINGS.longBreakMinutes,
    longBreakAfterMinutes: typeof src.longBreakAfterMinutes === "number" && src.longBreakAfterMinutes > 0 ? src.longBreakAfterMinutes : DEFAULT_SETTINGS.longBreakAfterMinutes,
    longBreakTriggerMode: src.longBreakTriggerMode === "sessions" || src.longBreakTriggerMode === "minutes" ? src.longBreakTriggerMode : DEFAULT_SETTINGS.longBreakTriggerMode,
  overtimeReminderMinutes: typeof src.overtimeReminderMinutes === "number" && src.overtimeReminderMinutes >= 0 ? src.overtimeReminderMinutes : DEFAULT_SETTINGS.overtimeReminderMinutes,
    longBreakAfterSessions: typeof src.longBreakAfterSessions === "number" && src.longBreakAfterSessions > 0 ? src.longBreakAfterSessions : DEFAULT_SETTINGS.longBreakAfterSessions,
    endOfFocus: (src.endOfFocus === "overtime" || src.endOfFocus === "ready" || src.endOfFocus === "auto") ? src.endOfFocus : DEFAULT_SETTINGS.endOfFocus,
    breakEndMode: (src.breakEndMode === "wait" || src.breakEndMode === "auto") ? src.breakEndMode : DEFAULT_SETTINGS.breakEndMode,
    allowPause: typeof src.allowPause === "boolean" ? src.allowPause : DEFAULT_SETTINGS.allowPause,
    autoDnd: typeof src.autoDnd === "boolean" ? src.autoDnd : DEFAULT_SETTINGS.autoDnd,
    pauseSpotifyOnFocusEnd: typeof src.pauseSpotifyOnFocusEnd === "boolean" ? src.pauseSpotifyOnFocusEnd : DEFAULT_SETTINGS.pauseSpotifyOnFocusEnd,
    chime: typeof src.chime === "boolean" ? src.chime : DEFAULT_SETTINGS.chime,
    confetti: typeof src.confetti === "boolean" ? src.confetti : DEFAULT_SETTINGS.confetti,
    ambientCues: typeof src.ambientCues === "boolean" ? src.ambientCues : DEFAULT_SETTINGS.ambientCues,
    nudge: typeof src.nudge === "boolean" ? src.nudge : DEFAULT_SETTINGS.nudge,
    pauseSpotifyOnNudge: typeof src.pauseSpotifyOnNudge === "boolean" ? src.pauseSpotifyOnNudge : DEFAULT_SETTINGS.pauseSpotifyOnNudge,
    nudgeGapMinutes: typeof src.nudgeGapMinutes === "number" && src.nudgeGapMinutes > 0 ? src.nudgeGapMinutes : DEFAULT_SETTINGS.nudgeGapMinutes,
    minLoggedMinutes: typeof src.minLoggedMinutes === "number" && src.minLoggedMinutes >= 0 ? src.minLoggedMinutes : DEFAULT_SETTINGS.minLoggedMinutes
  };
}

function normalizeState(raw) {
  const src = (raw && typeof raw === "object") ? raw : {};
  return {
    phase: typeof src.phase === "string" ? src.phase : DEFAULT_STATE.phase,
    endsAt: typeof src.endsAt === "number" ? src.endsAt : null,
    startedAt: typeof src.startedAt === "number" ? src.startedAt : null,
    pausedAt: typeof src.pausedAt === "number" ? src.pausedAt : null,
    pausedRemaining: typeof src.pausedRemaining === "number" ? src.pausedRemaining : null,
    pausedSeconds: typeof src.pausedSeconds === "number" && src.pausedSeconds >= 0 ? src.pausedSeconds : 0,
    overtimeSince: typeof src.overtimeSince === "number" ? src.overtimeSince : null,
    overtimeReminderLevel: typeof src.overtimeReminderLevel === "number" ? src.overtimeReminderLevel : 0,
    // Freeze the completed block at overtime entry. Later settings edits
    // must not retroactively change how many focus minutes are logged.
    completedFocusMinutes: typeof src.completedFocusMinutes === "number" ? src.completedFocusMinutes : null,
    overtimeSnoozeUntil: typeof src.overtimeSnoozeUntil === "number" ? src.overtimeSnoozeUntil : null,
    overtimeSnoozes: typeof src.overtimeSnoozes === "number" && src.overtimeSnoozes >= 0 ? src.overtimeSnoozes : 0,
    awaySince: typeof src.awaySince === "number" ? src.awaySince : null,
    reminderToastId: typeof src.reminderToastId === "number" ? src.reminderToastId : null,
    focusMinutesSinceLongBreak: typeof src.focusMinutesSinceLongBreak === "number" ? src.focusMinutesSinceLongBreak : 0,
    sessionsSinceLongBreak: typeof src.sessionsSinceLongBreak === "number" ? src.sessionsSinceLongBreak : 0,
    // Migrate the legacy date before tick/pause/resume discard lastFocusAt.
    // Counters themselves reset only when a new focus starts.
    longBreakCycleDay: typeof src.longBreakCycleDay === "string" ? src.longBreakCycleDay
      : typeof src.lastFocusAt === "number" && src.lastFocusAt > 0 ? localDayKey(src.lastFocusAt) : null
  };
}

// Local calendar day of a Unix timestamp, e.g. "2026-11-10".
function localDayKey(epochSeconds) {
  const d = new Date(epochSeconds * 1000);
  const pad = n => (n < 10 ? "0" : "") + n;
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

// The long-break count belongs to one day: the first focus of a new day
// starts it over, so yesterday's minutes never trigger today's long break.
// State saved before the cycle day existed is dated from its last focus.
function longBreakCounters(currentState, st, t) {
  const today = localDayKey(t);
  let cycleDay = st.longBreakCycleDay;
  if (cycleDay === null && currentState && typeof currentState.lastFocusAt === "number" && currentState.lastFocusAt > 0) {
    cycleDay = localDayKey(currentState.lastFocusAt);
  }
  const sameDay = cycleDay === null || cycleDay === today;
  return {
    focusMinutesSinceLongBreak: sameDay ? st.focusMinutesSinceLongBreak : 0,
    sessionsSinceLongBreak: sameDay ? st.sessionsSinceLongBreak : 0,
    longBreakCycleDay: today
  };
}

function startFocus(currentState, settings, now) {
  const s = normalizeSettings(settings);
  const st = normalizeState(currentState);
  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);
  const durationSec = s.focusMinutes * 60;

  return Object.assign({}, st, longBreakCounters(currentState, st, t), {
    phase: "focus",
    startedAt: t,
    endsAt: t + durationSec,
    pausedAt: null,
    pausedRemaining: null,
    pausedSeconds: 0,
    overtimeSince: null,
    completedFocusMinutes: null,
    overtimeSnoozeUntil: null,
    overtimeSnoozes: 0,
    reminderToastId: null});
}

function startBreak(currentState, settings, now) {
  const s = normalizeSettings(settings);
  const st = normalizeState(currentState);
  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);

  const isLong = s.longBreakTriggerMode === "sessions"
    ? st.sessionsSinceLongBreak >= s.longBreakAfterSessions
    : st.focusMinutesSinceLongBreak >= s.longBreakAfterMinutes;
  const phase = isLong ? "longBreak" : "shortBreak";
  const durationMinutes = isLong ? s.longBreakMinutes : s.shortBreakMinutes;
  const durationSec = durationMinutes * 60;

  return Object.assign({}, st, {
    phase: phase,
    startedAt: t,
    endsAt: t + durationSec,
    pausedAt: null,
    pausedRemaining: null,
    overtimeSince: null,
    pausedSeconds: 0,
    // Reset accumulated minutes if starting long break
    focusMinutesSinceLongBreak: isLong ? 0 : st.focusMinutesSinceLongBreak,
    sessionsSinceLongBreak: isLong ? 0 : st.sessionsSinceLongBreak});
}

function pause(currentState, arg2, arg3) {
  const st = normalizeState(currentState);
  let now = undefined;
  let settings = undefined;

  if (typeof arg2 === "object" && arg2 !== null) {
    settings = arg2;
    now = arg3;
  } else if (typeof arg3 === "object" && arg3 !== null) {
    settings = arg3;
    now = arg2;
  } else {
    now = arg2;
  }

  const s = normalizeSettings(settings);
  if (!s.allowPause) {
    return Object.assign({}, st);
  }

  if (st.phase === "idle" || st.phase === "ready" || st.pausedAt !== null) {
    return Object.assign({}, st);
  }

  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);
  let remaining = 0;
  if (st.phase === "overtime") {
    // For overtime, remaining doesn't count down, but pausedRemaining can store elapsed overtime seconds
    remaining = st.overtimeSince ? (t - st.overtimeSince) : 0;
  } else if (st.endsAt !== null) {
    remaining = Math.max(0, st.endsAt - t);
  }

  return Object.assign({}, st, {
    pausedAt: t,
    pausedRemaining: remaining});
}

function resume(currentState, now) {
  const st = normalizeState(currentState);
  if (st.pausedAt === null) {
    return Object.assign({}, st);
  }

  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);
  const remaining = typeof st.pausedRemaining === "number" ? st.pausedRemaining : 0;

  if (st.phase === "overtime") {
    return Object.assign({}, st, {
      pausedAt: null,
      pausedRemaining: null,
      overtimeSince: t - remaining});
  }

  return Object.assign({}, st, {
    endsAt: t + remaining,
    pausedSeconds: st.pausedSeconds + Math.max(0, t - st.pausedAt),
    pausedAt: null,
    pausedRemaining: null});
}

function tick(currentState, settings, now) {
  const st = normalizeState(currentState);
  const s = normalizeSettings(settings);
  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);

  // If paused or idle or ready, no auto phase transition
  if (st.pausedAt !== null || st.phase === "idle" || st.phase === "ready") {
    return { state: Object.assign({}, st), loggedSession: null };
  }

  if (st.phase === "focus") {
    if (st.endsAt !== null && t >= st.endsAt) {
      if (s.endOfFocus === "overtime") {
        return {
          state: Object.assign({}, st, {
            phase: "overtime",
            overtimeSince: st.endsAt,
            completedFocusMinutes: s.focusMinutes,
            overtimeReminderLevel: 0}),
          loggedSession: null
        };
      } else if (s.endOfFocus === "ready") {
        // Focus complete: log session and switch to ready
        const plannedMinutes = s.focusMinutes;
        const logged = computeLoggedSession(plannedMinutes, s.minLoggedMinutes, t);
        const newAccum = st.focusMinutesSinceLongBreak + plannedMinutes;
        return {
          state: Object.assign({}, st, {
            phase: "ready",
            endsAt: null,
            startedAt: null,
            overtimeSince: null,
            focusMinutesSinceLongBreak: newAccum,
            sessionsSinceLongBreak: st.sessionsSinceLongBreak + 1}),
          loggedSession: logged
        };
      } else if (s.endOfFocus === "auto") {
        // Focus complete: log session and transition automatically to break
        const plannedMinutes = s.focusMinutes;
        const logged = computeLoggedSession(plannedMinutes, s.minLoggedMinutes, t);
        const newAccum = st.focusMinutesSinceLongBreak + plannedMinutes;
        const nextBreakState = startBreak(Object.assign({}, st, { focusMinutesSinceLongBreak: newAccum, sessionsSinceLongBreak: st.sessionsSinceLongBreak + 1 }), s, t);
        return {
          state: nextBreakState,
          loggedSession: logged
        };
      }
    }
  } else if (st.phase === "shortBreak" || st.phase === "longBreak") {
    if (st.endsAt !== null && t >= st.endsAt) {
      if (s.breakEndMode === "auto") {
        return { state: startFocus(st, s, t), loggedSession: null };
      }
      return {
        state: Object.assign({}, st, {
          phase: "idle",
          endsAt: null,
          startedAt: null,
          overtimeSince: null}),
        loggedSession: null
      };
    }
  }

  return { state: Object.assign({}, st), loggedSession: null };
}

function computeLoggedSession(totalMinutes, minLoggedMinutes, epoch, isPartial = false) {
  if (totalMinutes >= minLoggedMinutes) {
    const entry = { t: epoch, minutes: totalMinutes };
    if (isPartial) {
      entry.partial = true;
    }
    return entry;
  }
  return null;
}

// countUntil (optional): count focus only up to this moment, e.g. when the
// user walked away. The break still starts at `now`.
function finish(currentState, settings, now, countUntil) {
  const st = normalizeState(currentState);
  const s = normalizeSettings(settings);
  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);
  const until = typeof countUntil === "number" && countUntil < t ? countUntil : t;

  let loggedSession = null;
  let accumFocus = st.focusMinutesSinceLongBreak;
  let accumSessions = st.sessionsSinceLongBreak;

  if (st.phase === "focus") {
    // Session interrupted or finished early/on-time
    const effectiveNow = st.pausedAt !== null ? Math.min(st.pausedAt, until) : until;
    const elapsedSec = st.startedAt !== null ? Math.max(0, effectiveNow - st.startedAt - st.pausedSeconds) : 0;
    const elapsedMinutes = Math.floor(elapsedSec / 60);
    const isEarly = st.endsAt !== null && effectiveNow < st.endsAt;
    loggedSession = computeLoggedSession(elapsedMinutes, s.minLoggedMinutes, t, isEarly);
    accumFocus += elapsedMinutes;
    accumSessions += 1;
  } else if (st.phase === "overtime") {
    // Focus was completed + overtime elapsed
    const plannedMinutes = st.completedFocusMinutes !== null ? st.completedFocusMinutes : s.focusMinutes;
    const effectiveNow = st.pausedAt !== null ? (st.overtimeSince + (st.pausedRemaining || 0)) : until;
    const overtimeSec = st.overtimeSince !== null ? Math.max(0, effectiveNow - st.overtimeSince) : 0;
    const overtimeMinutes = Math.floor(overtimeSec / 60);
    const totalMinutes = plannedMinutes + overtimeMinutes;
    loggedSession = computeLoggedSession(totalMinutes, s.minLoggedMinutes, t, false);
    accumFocus += totalMinutes;
    accumSessions += 1;
  }

  // Finishing a focus block (on time, in overtime or early) rolls straight
  // into the break — the same policy as skip(). Without this the break
  // phase is unreachable from the Finish path and "When a break ends" never
  // applies.
  if (st.phase === "focus" || st.phase === "overtime") {
    const nextState = startBreak(Object.assign({}, st, {
      focusMinutesSinceLongBreak: accumFocus,
      sessionsSinceLongBreak: accumSessions}), s, t);
    return { state: nextState, loggedSession: loggedSession };
  }

  return {
    state: Object.assign({}, st, {
      phase: "idle",
      endsAt: null,
      startedAt: null,
      pausedAt: null,
      pausedRemaining: null,
      overtimeSince: null,
      focusMinutesSinceLongBreak: accumFocus,
      sessionsSinceLongBreak: accumSessions}),
    loggedSession: loggedSession
  };
}

function skip(currentState, settings, now) {
  const st = normalizeState(currentState);
  const s = normalizeSettings(settings);
  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);

  // If currently in focus or overtime, skip finishes and logs if >= minLoggedMinutes
  // then starts break per policy
  let loggedSession = null;
  let accumFocus = st.focusMinutesSinceLongBreak;
  let accumSessions = st.sessionsSinceLongBreak;

  if (st.phase === "focus") {
    const effectiveNow = st.pausedAt !== null ? st.pausedAt : t;
    const elapsedSec = st.startedAt !== null ? Math.max(0, effectiveNow - st.startedAt - st.pausedSeconds) : 0;
    const elapsedMinutes = Math.floor(elapsedSec / 60);
    const isEarly = st.endsAt !== null && effectiveNow < st.endsAt;
    loggedSession = computeLoggedSession(elapsedMinutes, s.minLoggedMinutes, t, isEarly);
    accumFocus += elapsedMinutes;
    accumSessions += 1;
    const nextState = startBreak(Object.assign({}, st, { focusMinutesSinceLongBreak: accumFocus, sessionsSinceLongBreak: accumSessions }), s, t);
    return { state: nextState, loggedSession: loggedSession };
  } else if (st.phase === "overtime") {
    const plannedMinutes = st.completedFocusMinutes !== null ? st.completedFocusMinutes : s.focusMinutes;
    const effectiveNow = st.pausedAt !== null ? (st.overtimeSince + (st.pausedRemaining || 0)) : t;
    const overtimeSec = st.overtimeSince !== null ? Math.max(0, effectiveNow - st.overtimeSince) : 0;
    const overtimeMinutes = Math.floor(overtimeSec / 60);
    const totalMinutes = plannedMinutes + overtimeMinutes;
    loggedSession = computeLoggedSession(totalMinutes, s.minLoggedMinutes, t);
    accumFocus += totalMinutes;
    accumSessions += 1;
    const nextState = startBreak(Object.assign({}, st, { focusMinutesSinceLongBreak: accumFocus, sessionsSinceLongBreak: accumSessions }), s, t);
    return { state: nextState, loggedSession: loggedSession };
  } else if (st.phase === "ready") {
    // Ready -> start break
    const nextState = startBreak(st, s, t);
    return { state: nextState, loggedSession: null };
  } else if (st.phase === "shortBreak" || st.phase === "longBreak") {
    // Break skipped -> back to idle
    return {
      state: Object.assign({}, st, {
        phase: "idle",
        endsAt: null,
        startedAt: null,
        pausedAt: null,
        pausedRemaining: null,
        overtimeSince: null}),
      loggedSession: null
    };
  }

  return { state: Object.assign({}, st), loggedSession: null };
}

// Pure: when a progressive overtime reminder is due. Returns null or
// { level, minutes } — level grows every overtimeReminderMinutes of
// overtime; each level fires once (handled levels live in the state).
// overtimeReminderMinutes <= 0 disables reminders.
function overtimeReminder(state, settings, now) {
  const st = normalizeState(state);
  const s = normalizeSettings(settings);
  if (st.phase !== "overtime" || st.overtimeSince === null) return null;
  const gap = s.overtimeReminderMinutes;
  if (typeof gap !== "number" || gap <= 0) return null;
  if (st.overtimeSnoozeUntil !== null && now < st.overtimeSnoozeUntil) return null;
  const overtimeMin = Math.floor((now - st.overtimeSince) / 60);
  const level = Math.floor(overtimeMin / gap);
  const handled = st.overtimeReminderLevel || 0;
  if (level <= handled) return null;
  return { level: level, minutes: overtimeMin };
}

// "10 more min" from a notification: silence overtime reminders for a while.
// Limited per session so overtime cannot be snoozed forever.
const SNOOZE_MINUTES = 10;
const SNOOZE_LIMIT = 2;

function snoozesLeft(state) {
  return Math.max(0, SNOOZE_LIMIT - normalizeState(state).overtimeSnoozes);
}

function snoozeOvertime(state, now) {
  const st = normalizeState(state);
  if (st.phase !== "overtime" || snoozesLeft(st) <= 0) return null;
  return Object.assign({}, st, {
    overtimeSnoozeUntil: now + SNOOZE_MINUTES * 60,
    overtimeSnoozes: st.overtimeSnoozes + 1
  });
}

// How insistent the ambient overtime cues are: 0 none, 1 calm (just past
// 0:00, paused or snoozed), 2 after the first reminder gap, 3 after three
// gaps (the screen edges glow). Uses a 5 min rhythm if reminders are off.
function overtimeStage(state, settings, now) {
  const st = normalizeState(state);
  const s = normalizeSettings(settings);
  if (!s.ambientCues || st.phase !== "overtime" || st.overtimeSince === null) return 0;
  if (st.pausedAt !== null) return 1;
  if (st.overtimeSnoozeUntil !== null && now < st.overtimeSnoozeUntil) return 1;
  const gap = s.overtimeReminderMinutes > 0 ? s.overtimeReminderMinutes : 5;
  const minutes = (now - st.overtimeSince) / 60;
  if (minutes >= gap * 3) return 3;
  if (minutes >= gap) return 2;
  return 1;
}

// Today's saved focus (local calendar day) and two gentle milestones for the
// "saved" notification. Only the last 7 days are considered.
// Breakpoint delivery (Iqbal & Bailey, CHI '08): a due reminder waits for a
// pause in the user's input, but never longer than MAX_DEFER_SECONDS.
const MAX_DEFER_SECONDS = 90;

function shouldDeliverNow(dueSince, now, atBreakpoint) {
  return !!atBreakpoint || now - dueSince >= MAX_DEFER_SECONDS;
}

function dayTotals(entries, now, minLoggedMinutes) {
  const dayOf = epoch => {
    const d = new Date(epoch * 1000);
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  };
  const minMinutes = typeof minLoggedMinutes === "number" && isFinite(minLoggedMinutes) && minLoggedMinutes >= 0
    ? minLoggedMinutes : 0;
  const today = dayOf(now);
  const perDay = {};
  let minutes = 0;
  let sessions = 0;
  (entries || []).forEach(e => {
    if (!e || typeof e.t !== "number" || typeof e.minutes !== "number") return;
    if (!isFinite(e.t) || e.t < 0 || !isFinite(e.minutes) || e.minutes < 0) return;
    if (e.minutes < minMinutes) return;
    if (now - e.t > 7 * 86400 || e.t > now + 60) return;
    const key = dayOf(e.t);
    perDay[key] = (perDay[key] || 0) + e.minutes;
    if (key === today) {
      minutes += e.minutes;
      sessions += 1;
    }
  });
  let best = sessions > 0;
  let otherDays = 0;
  for (const key in perDay) {
    if (Number(key) === today) continue;
    otherDays += 1;
    if (perDay[key] >= minutes) best = false;
  }
  return { minutes: minutes, sessions: sessions, bestThisWeek: best && otherDays > 0, firstToday: sessions === 1 };
}

function getRemainingSeconds(state, now) {
  const st = normalizeState(state);
  const t = typeof now === "number" ? now : Math.floor(Date.now() / 1000);

  if (st.phase === "overtime") {
    if (st.pausedAt !== null) {
      return typeof st.pausedRemaining === "number" ? st.pausedRemaining : 0;
    }
    return st.overtimeSince !== null ? Math.max(0, t - st.overtimeSince) : 0;
  }

  if (st.pausedAt !== null && typeof st.pausedRemaining === "number") {
    return st.pausedRemaining;
  }

  if (st.endsAt !== null) {
    return Math.max(0, st.endsAt - t);
  }

  return 0;
}

function formatTime(seconds, isOvertime) {
  const sec = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  const padM = m < 10 ? "0" + m : "" + m;
  const padS = s < 10 ? "0" + s : "" + s;
  const prefix = isOvertime ? "+" : "";
  return prefix + padM + ":" + padS;
}

const DAY_LABELS = Object.freeze(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

function getBucketLevel(minutes) {
  const m = typeof minutes === "number" ? minutes : 0;
  if (m < 1) return 0;
  if (m < 15) return 1;
  if (m < 30) return 2;
  if (m < 60) return 3;
  return 4;
}

function getWeekStartAnchor(now) {
  const d = now ? (typeof now === "number" ? new Date(now > 1e11 ? now : now * 1000) : new Date(now)) : new Date();
  const day = d.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diffToMonday = (day === 0 ? -6 : 1 - day);
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMonday, 0, 0, 0, 0);
  return Math.floor(monday.getTime() / 1000);
}

// Compare civil dates without treating a local day as a fixed 24-hour span.
function localCivilDay(date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function bucketHeatmap(logEntries, minLoggedMinutes, weekStartAnchor) {
  let anchor = weekStartAnchor;
  if (typeof anchor !== "number") {
    anchor = getWeekStartAnchor(Date.now());
  } else if (anchor > 1e11) {
    anchor = Math.floor(anchor / 1000);
  }
  const minMinutes = typeof minLoggedMinutes === "number" ? minLoggedMinutes : 0;
  const entries = Array.isArray(logEntries) ? logEntries : [];
  const counts = [0, 0, 0, 0, 0, 0, 0];
  const anchorDate = new Date(anchor * 1000);
  const anchorDay = localCivilDay(anchorDate);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry.t !== "number" || typeof entry.minutes !== "number") {
      continue;
    }
    if (entry.minutes < minMinutes) continue;
    if (entry.t < anchor) continue;
    const date = new Date(entry.t * 1000);
    const day = localCivilDay(date);
    const dayIndex = (day - anchorDay) / 86400000;
    if (dayIndex >= 0 && dayIndex < 7) {
      counts[dayIndex] += 1;
    }
  }

  return { days: DAY_LABELS.slice(0, 7), counts: counts };
}

// A local Monday-to-Sunday view of saved focus, with uncapped daily counts.
function weeklySummary(logEntries, minLoggedMinutes, now) {
  const epoch = typeof now === "number" ? now : Date.now() / 1000;
  const today = new Date(epoch > 1e11 ? epoch : epoch * 1000);
  const weekStart = getWeekStartAnchor(today);
  const monday = new Date(weekStart * 1000);
  const todayIndex = (today.getDay() + 6) % 7;
  const days = [];
  for (let index = 0; index < 7; index++) {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
    const month = date.getMonth() + 1;
    const day = date.getDate();
    days.push({
      index: index,
      label: DAY_LABELS[index],
      dateKey: date.getFullYear() + "-" + (month < 10 ? "0" : "") + month + "-" + (day < 10 ? "0" : "") + day,
      dayOfMonth: day,
      monthIndex: date.getMonth(),
      startAt: date.getTime() / 1000,
      isFuture: index > todayIndex,
      count: 0,
      minutes: 0
    });
  }
  const entries = Array.isArray(logEntries) ? logEntries : [];
  const minMinutes = typeof minLoggedMinutes === "number" ? minLoggedMinutes : 0;
  const anchorDay = localCivilDay(monday);
  let totalSessions = 0;
  let totalMinutes = 0;
  let maxCount = 1;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry.t !== "number" || typeof entry.minutes !== "number") continue;
    if (!isFinite(entry.t) || entry.t < 0 || !isFinite(entry.minutes) || entry.minutes < 0) continue;
    if (entry.minutes < minMinutes || entry.t < weekStart) continue;
    const date = new Date(entry.t * 1000);
    const day = localCivilDay(date);
    const index = (day - anchorDay) / 86400000;
    // The UI may cache now at midnight: later timestamps today still count.
    if (index >= 0 && index <= todayIndex) {
      days[index].count += 1;
      days[index].minutes += entry.minutes;
      totalSessions += 1;
      totalMinutes += entry.minutes;
      maxCount = Math.max(maxCount, days[index].count);
    }
  }
  return { weekStart: weekStart, todayIndex: todayIndex, days: days,
    totalSessions: totalSessions, totalMinutes: totalMinutes, maxCount: maxCount };
}

function splitLogLines(rawText) {
  if (typeof rawText !== "string" || rawText.length === 0) return [];
  return rawText.endsWith("\n") ? rawText.slice(0, -1).split("\n") : rawText.split("\n");
}

function parseLogRecords(rawText) {
  const lines = splitLogLines(rawText);
  const entries = [];
  const records = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed = JSON.parse(trimmed);
      entries.push(parsed);
      records.push({ lineIndex: i, rawLine: rawLine, entry: parsed });
    } catch (err) {}
  }
  return { lines: lines, entries: entries, records: records };
}

function parseDurationInput(value) {
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value >= 0) {
      return { ok: true, minutes: value };
    }
    return { ok: false, error: "invalid", message: "Enter whole minutes (0 or more)." };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isSafeInteger(n) && n >= 0) {
        return { ok: true, minutes: n };
      }
    }
  }
  return { ok: false, error: "invalid", message: "Enter whole minutes (0 or more)." };
}

function appendLogLine(rawText, entry) {
  if (!entry || typeof entry !== "object") {
    return { ok: false, error: "invalid", message: "Invalid session entry." };
  }
  const lines = splitLogLines(rawText);
  const rawLine = JSON.stringify(entry);
  const lineIndex = lines.length;
  lines.push(rawLine);
  return {
    ok: true,
    text: lines.join("\n") + "\n",
    entry: entry,
    lineIndex: lineIndex,
    rawLine: rawLine
  };
}

function editLogEntryMinutes(rawText, target, newMinutes) {
  const parsedMin = parseDurationInput(newMinutes);
  if (!parsedMin.ok) return parsedMin;
  if (!target || !Number.isSafeInteger(target.lineIndex) || typeof target.rawLine !== "string") {
    return { ok: false, error: "conflict", message: "This session changed on disk. Cancel and reopen the session." };
  }
  const lines = splitLogLines(rawText);
  if (target.lineIndex < 0 || target.lineIndex >= lines.length || lines[target.lineIndex] !== target.rawLine) {
    return { ok: false, error: "conflict", message: "This session changed on disk. Cancel and reopen the session." };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(lines[target.lineIndex].trim());
  } catch (err) {
    return { ok: false, error: "conflict", message: "This session changed on disk. Cancel and reopen the session." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "conflict", message: "This session changed on disk. Cancel and reopen the session." };
  }
  const updated = Object.assign({}, parsed, { minutes: parsedMin.minutes });
  const updatedLine = JSON.stringify(updated);
  lines[target.lineIndex] = updatedLine;
  return {
    ok: true,
    text: lines.join("\n") + "\n",
    entry: updated,
    lineIndex: target.lineIndex,
    rawLine: updatedLine
  };
}

function formatLocalTime(epochSeconds) {
  const d = new Date(epochSeconds * 1000);
  const pad = n => (n < 10 ? "0" : "") + n;
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}

function weeklyDaySessions(logSource, minLoggedMinutes, now) {
  const epoch = typeof now === "number" ? now : Date.now() / 1000;
  const today = new Date(epoch > 1e11 ? epoch : epoch * 1000);
  const weekStart = getWeekStartAnchor(today);
  const monday = new Date(weekStart * 1000);
  const todayIndex = (today.getDay() + 6) % 7;
  const anchorDay = localCivilDay(monday);
  const minMinutes = typeof minLoggedMinutes === "number" && isFinite(minLoggedMinutes) && minLoggedMinutes >= 0
    ? minLoggedMinutes : 0;
  const byDay = [[], [], [], [], [], [], []];
  const list = Array.isArray(logSource) ? logSource : [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const isRecord = typeof item.lineIndex === "number" && typeof item.rawLine === "string" && item.entry && typeof item.entry === "object";
    const entry = isRecord ? item.entry : item;
    const lineIndex = isRecord ? item.lineIndex : i;
    const rawLine = isRecord ? item.rawLine : JSON.stringify(entry);
    if (!entry || typeof entry.t !== "number" || typeof entry.minutes !== "number") continue;
    if (!isFinite(entry.t) || entry.t < 0 || !isFinite(entry.minutes) || entry.minutes < 0) continue;
    if (entry.t < weekStart) continue;
    const date = new Date(entry.t * 1000);
    const day = localCivilDay(date);
    const index = (day - anchorDay) / 86400000;
    if (index >= 0 && index <= todayIndex) {
      byDay[index].push({
        lineIndex: lineIndex,
        rawLine: rawLine,
        t: entry.t,
        minutes: entry.minutes,
        partial: entry.partial === true,
        belowMin: entry.minutes < minMinutes,
        timeLabel: formatLocalTime(entry.t)
      });
    }
  }
  for (let d = 0; d < 7; d++) {
    byDay[d].sort((a, b) => (b.t - a.t) || (b.lineIndex - a.lineIndex));
  }
  return byDay;
}

function shouldNudge(arg1, arg2, arg3, arg4, arg5, arg6) {
  let now;
  let lastFocusAt;
  let nudgeGapMinutes;
  let lastNudgedAt;
  let phase = "idle";
  let nudgeEnabled = true;

  if (typeof arg1 === "object" && arg1 !== null && typeof arg1.now !== "undefined") {
    // Options object: { now, lastFocusAt, nudgeGapMinutes, lastNudgedAt, phase, nudge/nudgeEnabled }
    now = arg1.now;
    lastFocusAt = arg1.lastFocusAt;
    nudgeGapMinutes = typeof arg1.nudgeGapMinutes === "number" ? arg1.nudgeGapMinutes : 90;
    lastNudgedAt = arg1.lastNudgedAt;
    phase = typeof arg1.phase === "string" ? arg1.phase : "idle";
    nudgeEnabled = typeof arg1.nudge === "boolean" ? arg1.nudge : (typeof arg1.nudgeEnabled === "boolean" ? arg1.nudgeEnabled : true);
  } else if (typeof arg1 === "object" && arg1 !== null && typeof arg1.phase === "string") {
    // State + Settings signature: (state, settings, now, lastFocusAt, lastNudgedAt)
    const st = arg1;
    const settings = (typeof arg2 === "object" && arg2 !== null) ? arg2 : {};
    phase = st.phase || "idle";
    nudgeEnabled = typeof settings.nudge === "boolean" ? settings.nudge : true;
    nudgeGapMinutes = typeof settings.nudgeGapMinutes === "number" ? settings.nudgeGapMinutes : 90;
    now = typeof arg3 === "number" ? arg3 : Math.floor(Date.now() / 1000);
    lastFocusAt = typeof arg4 === "number" ? arg4 : (st.lastFocusAt || 0);
    lastNudgedAt = typeof arg5 === "number" ? arg5 : (st.lastNudgedAt || 0);
  } else {
    // Positional signature: (now, lastFocusAt, nudgeGapMinutes, lastNudgedAt, phase, nudgeEnabled)
    now = arg1;
    lastFocusAt = arg2;
    nudgeGapMinutes = typeof arg3 === "number" ? arg3 : 90;
    lastNudgedAt = arg4;
    phase = typeof arg5 === "string" ? arg5 : "idle";
    nudgeEnabled = typeof arg6 === "boolean" ? arg6 : true;
  }

  // 1. If nudge toggle is off, never nudge
  if (!nudgeEnabled) {
    return false;
  }

  // 2. Never fires during an active session or a break
  if (phase === "focus" || phase === "overtime" || phase === "shortBreak" || phase === "longBreak" || phase === "ready") {
    return false;
  }

  // Startup seeds lastNudgedAt to prevent an immediate alert. That is a
  // cooldown baseline, not a permanent veto until the next focus session.
  // A fresh install may have no focus history at all.
  if (typeof now !== "number" || !isFinite(now)) return false;
  const focusAt = typeof lastFocusAt === "number" && isFinite(lastFocusAt) ? Math.max(0, lastFocusAt) : 0;
  const nudgedAt = typeof lastNudgedAt === "number" && isFinite(lastNudgedAt) ? Math.max(0, lastNudgedAt) : 0;
  const baseline = Math.max(focusAt, nudgedAt);
  if (baseline <= 0) return false;

  const gapSeconds = (nudgeGapMinutes > 0 ? nudgeGapMinutes : 90) * 60;
  return now - baseline >= gapSeconds;
}

// Module export compatibility for Node.js / CommonJS and browser / QML
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
  overtimeReminder,
    SNOOZE_MINUTES,
    SNOOZE_LIMIT,
    snoozesLeft,
    snoozeOvertime,
    overtimeStage,
    dayTotals,
    MAX_DEFER_SECONDS,
    shouldDeliverNow,
    DEFAULT_SETTINGS,
    DEFAULT_STATE,
    DAY_LABELS,
    localDayKey,
    normalizeSettings,
    normalizeState,
    startFocus,
    startBreak,
    pause,
    resume,
    tick,
    finish,
    skip,
    getRemainingSeconds,
    formatTime,
    computeLoggedSession,
    getBucketLevel,
    getWeekStartAnchor,
    bucketHeatmap,
    weeklySummary,
    splitLogLines,
    parseLogRecords,
    parseDurationInput,
    appendLogLine,
    editLogEntryMinutes,
    formatLocalTime,
    weeklyDaySessions,
    shouldNudge
  };
}
