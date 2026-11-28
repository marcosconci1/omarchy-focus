// Effects.js - Pure effect decision logic for omarchy-focus side effects
// Compatible with both Node.js and QML JS engine (no Qt imports, .pragma-free)

const DEFAULT_EFFECTS_STATE = Object.freeze({
  lastHandledKey: null,
  dndActive: false,
  spotifyPausedByUs: false
});

function getTransitionKey(fromState, toState) {
  if (!fromState && !toState) return "none";
  const fromPhase = fromState ? fromState.phase : "none";
  const toPhase = toState ? toState.phase : "none";
  const anchor = toState
    ? (toState.startedAt || toState.overtimeSince || toState.endsAt || toState.pausedAt || 0)
    : (fromState ? (fromState.startedAt || fromState.endsAt || 0) : 0);
  return `${fromPhase}->${toPhase}:${anchor}`;
}

function isPhaseEnd(fromPhase, toPhase) {
  // A phase countdown reached 0:00 naturally
  if (fromPhase === "focus" && (toPhase === "overtime" || toPhase === "ready" || toPhase === "shortBreak" || toPhase === "longBreak")) {
    return true;
  }
  if (fromPhase === "shortBreak" && toPhase === "idle") {
    return true;
  }
  if (fromPhase === "longBreak" && toPhase === "idle") {
    return true;
  }
  if ((fromPhase === "shortBreak" || fromPhase === "longBreak") && toPhase === "focus") {
    return true;
  }
  return false;
}

function isFocusEnd(fromPhase, toPhase) {
  // Focus ended either at 0:00 or stopped/interrupted
  if (fromPhase === "focus" && toPhase !== "focus") {
    return true;
  }
  if (fromPhase === "overtime" && toPhase !== "overtime") {
    return true;
  }
  return false;
}

function isFocusEndAtZero(fromState, toState) {
  if (!fromState || !toState) return false;
  if (fromState.phase !== "focus") return false;
  return (
    toState.phase === "overtime" ||
    toState.phase === "ready" ||
    toState.phase === "shortBreak" ||
    toState.phase === "longBreak"
  );
}

function decideEffects(fromState, toState, settings, currentEffectsState) {
  const curState = (currentEffectsState && typeof currentEffectsState === "object")
    ? currentEffectsState
    : DEFAULT_EFFECTS_STATE;
  const s = (settings && typeof settings === "object") ? settings : {};

  const fromPhase = fromState ? fromState.phase : "idle";
  const toPhase = toState ? toState.phase : "idle";

  // If no change in state or both null
  if (!toState || (fromState &&
      fromState.phase === toPhase &&
      fromState.startedAt === toState.startedAt &&
      fromState.endsAt === toState.endsAt &&
      fromState.overtimeSince === toState.overtimeSince)) {
    return {
      wanted: [],
      restore: [],
      effects: { dnd: null, chime: false, pauseSpotify: false, resumeSpotify: false },
      nextEffectsState: Object.assign({}, curState)
    };
  }

  const transitionKey = getTransitionKey(fromState, toState);

  // Idempotency: check if already handled by this instance OR already recorded in toState from another monitor/instance
  if (curState.lastHandledKey === transitionKey || (toState && toState.lastEffectKey === transitionKey)) {
    return {
      wanted: [],
      restore: [],
      effects: { dnd: null, chime: false, pauseSpotify: false, resumeSpotify: false },
      nextEffectsState: {
        lastHandledKey: transitionKey,
        dndActive: curState.dndActive,
        spotifyPausedByUs: !!curState.spotifyPausedByUs
      }
    };
  }

  const wanted = [];
  const restore = [];
  let dndEffect = null;
  let chimeEffect = false;
  let pauseSpotifyEffect = false;
  let resumeSpotifyEffect = false;
  let nextDndActive = curState.dndActive;
  let nextSpotifyPausedByUs = !!curState.spotifyPausedByUs;

  // 1. DND on: transitioning into focus from non-focus
  const isEnteringFocus = (fromPhase !== "focus" && fromPhase !== "overtime") && (toPhase === "focus");
  if (isEnteringFocus) {
    if (s.autoDnd !== false) {
      wanted.push("dnd_on");
      dndEffect = true;
      nextDndActive = true;
    }
  }

  // 2. DND restore (off): leaving focus work (focus or overtime) into non-focus (idle, break, ready)
  // Notice: focus -> overtime does NOT leave focus work; overtime remains DND active
  const isLeavingFocusWork = (fromPhase === "focus" || fromPhase === "overtime") &&
                             (toPhase !== "focus" && toPhase !== "overtime");
  if (isLeavingFocusWork) {
    if (curState.dndActive || s.autoDnd !== false) {
      restore.push("dnd_off");
      dndEffect = false;
      nextDndActive = false;
    }
  }

  // 3. Spotify pause: on focus end
  if (isFocusEnd(fromPhase, toPhase)) {
    if (s.pauseSpotifyOnFocusEnd !== false) {
      wanted.push("pause_spotify");
      pauseSpotifyEffect = true;
      nextSpotifyPausedByUs = true;
    }
  }

  // 3b. Spotify resume: next focus start, only if we paused it
  if (isEnteringFocus && shouldResumeSpotify(curState, s)) {
    wanted.push("resume_spotify");
    resumeSpotifyEffect = true;
    nextSpotifyPausedByUs = false;
  }

  // 4. Chime: on phase end (countdown reached zero)
  if (isPhaseEnd(fromPhase, toPhase)) {
    if (s.chime !== false) {
      wanted.push("chime");
      chimeEffect = true;
    }
  }

  return {
    wanted: wanted,
    restore: restore,
    effects: {
      dnd: dndEffect,
      chime: chimeEffect,
      pauseSpotify: pauseSpotifyEffect,
      resumeSpotify: resumeSpotifyEffect
    },
    nextEffectsState: {
      lastHandledKey: transitionKey,
      dndActive: nextDndActive,
      spotifyPausedByUs: nextSpotifyPausedByUs
    }
  };
}

// Pure: does this MPRIS player look like Spotify (official client, spotifyd,
// spotify_player, etc.)? Matches identity, busName or desktopEntry, case-insensitive.
function isSpotifyPlayer(player) {
  if (!player || typeof player !== "object") return false;
  const fields = [player.identity, player.busName, player.desktopEntry];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (typeof f === "string" && f.toLowerCase().indexOf("spotify") !== -1) {
      return true;
    }
  }
  return false;
}

// Pure: should Spotify be resumed when a focus phase starts? Only if this
// plugin paused it and the pause feature is still enabled.
function shouldResumeSpotify(effectsState, settings) {
  if (!effectsState || typeof effectsState !== "object") return false;
  if (settings && typeof settings === "object" && settings.pauseSpotifyOnFocusEnd === false) return false;
  return effectsState.spotifyPausedByUs === true;
}

// Pure: player names handed to `playerctl --player=<comma list>`.
function spotifyPlayerctlArgs() {
  return ["spotify", "spotifyd", "spotify_player", "org.mpris.MediaPlayer2.spotify"];
}

// Pure: independent opt-out for pausing Spotify when a focus suggestion arrives.
function shouldPauseSpotifyOnNudge(settings) {
  return !!settings && settings.nudge === true && settings.pauseSpotifyOnNudge !== false;
}

// Pure: strip newlines/control whitespace and collapse runs of whitespace.
function sanitizeNotifyText(text) {
  if (typeof text !== "string") return "";
  return text.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    isSpotifyPlayer,
    shouldResumeSpotify,
    spotifyPlayerctlArgs,
    shouldPauseSpotifyOnNudge,
    sanitizeNotifyText,
    DEFAULT_EFFECTS_STATE,
    getTransitionKey,
    isPhaseEnd,
    isFocusEnd,
    isFocusEndAtZero,
    decideEffects
  };
}
