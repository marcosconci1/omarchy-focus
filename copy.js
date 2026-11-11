// copy.js - Personality-driven notification lines and copy for omarchy-focus
// Compatible with both Node.js and QML JS engine (no Qt imports, .pragma-free)

const NUDGE_LINES = Object.freeze([
  "Ready when you are. The keyboard misses you. ✨",
  "No rush, but a 25-minute sprint is waiting whenever you want. 🎯",
  "The hardest part is hitting Start. You've got this. ☕",
  "Clear desk, clear head? One quiet session might feel good. 🌿",
  "Your future self wouldn't mind 30 minutes of deep work. 🚀",
  "Still here if you want to get into the groove today. 💡",
  "One block at a time. Pick something small and begin. ⏳"
]);

const PHASE_END_LINES = Object.freeze([
  "Focus block in the bag. Step away from the glass. 🍃",
  "Clean run. Grab some water, stretch your legs. 💧",
  "Nicely done. Brain off, shoulders down for a few. 🧘",
  "Timer's done. You showed up and delivered. ⭐",
  "That's a solid block banked. Enjoy the break. 🍵",
  "Well focused. Time to let your mind wander a bit. 🌤️"
]);

const EMPTY_HEATMAP_LINE = "your week starts today";

function getRandomNudgeLine() {
  const idx = Math.floor(Math.random() * NUDGE_LINES.length);
  return NUDGE_LINES[idx];
}

// Overtime reminders escalate in three tiers. Titles lead with an emoji and
// say how long overtime has run; bodies say what Finish will save ({total}).
const OVERTIME_REMINDER_TIERS = Object.freeze([
  {
    emoji: "⏳",
    urgency: "normal",
    expireMs: 30000,
    bodies: [
      "Nice focus! 🎉 Wrap up and press Finish to save {total} min.",
      "You're past 0:00 🌱 Finish when it feels right — {total} min so far.",
      "Great streak 🔥 Land the plane — Finish saves {total} min.",
      "Time's up for this block ✅ Finish to bank your {total} min."
    ]
  },
  {
    emoji: "📯",
    urgency: "normal",
    expireMs: 30000,
    bodies: [
      "Still going? 👀 Press Finish to bank {total} min.",
      "Overtime is adding up 📈 Finish saves {total} min ☕",
      "Don't lose track 🧭 Finish now and keep your {total} min.",
      "Your break misses you 🛋️ Finish to save {total} min."
    ]
  },
  {
    emoji: "🛑",
    urgency: "critical",
    expireMs: 0,
    bodies: [
      "Time to stop 🧘 Press Finish to save {total} min and take your break.",
      "That's plenty 💤 Finish now — {total} min is a great session.",
      "Your future self says rest 🌿 Finish and keep {total} min.",
      "Close it out 🏁 {total} min of focus is waiting to be saved."
    ]
  }
]);

// Returns { title, body, urgency, expireMs } for an overtime reminder.
// `pick` selects a body deterministically (tests); otherwise random.
function getOvertimeReminder(level, overtimeMinutes, totalMinutes, pick) {
  const tier = OVERTIME_REMINDER_TIERS[Math.min(2, Math.max(0, (level || 1) - 1))];
  const minutes = Math.max(0, Math.round(overtimeMinutes || 0));
  const total = Math.max(0, Math.round(totalMinutes || 0));
  const index = typeof pick === "number"
    ? Math.abs(pick) % tier.bodies.length
    : Math.floor(Math.random() * tier.bodies.length);
  return {
    title: tier.emoji + " " + minutes + " min of overtime",
    body: tier.bodies[index].replace(/\{total\}/g, String(total)),
    urgency: tier.urgency,
    expireMs: tier.expireMs
  };
}

function getRandomPhaseEndLine() {
  const idx = Math.floor(Math.random() * PHASE_END_LINES.length);
  return PHASE_END_LINES[idx];
}

// Notification buttons. Keys are the requests bin/focus-command.sh accepts.
const ACTION_LABELS = Object.freeze({
  "finish": "✅ Finish",
  "snooze": "😴 10 more min",
  "start-break": "☕ Start break",
  "start-focus": "🎯 Start focus",
  "finish-away": "⏪ Save until I left"
});

function pickFrom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// Phase ends: an emoji-led title saying what happened, and the next step as
// a button. ctx: { focusMinutes, breakMinutes }. Returns null for
// transitions that do not announce themselves.
function getPhaseEndNotification(fromPhase, toPhase, ctx) {
  const c = ctx || {};
  const focus = Math.max(0, Math.round(c.focusMinutes || 0));
  const brk = Math.max(0, Math.round(c.breakMinutes || 0));
  const wasBreak = fromPhase === "shortBreak" || fromPhase === "longBreak";
  if (fromPhase === "focus" && toPhase === "overtime") {
    return { title: "🎯 Focus complete · " + focus + " min", urgency: "normal", expireMs: 30000,
      body: pickFrom([
        "In the zone? Keep going 🔥 Finish when you're ready.",
        "Block done 🎉 Wrap up your thought, then Finish.",
        "Great work ⭐ Overtime counts too — Finish when it fits."
      ]),
      actions: ["finish", "snooze"] };
  }
  if (fromPhase === "focus" && toPhase === "ready") {
    return { title: "🎯 Focus complete · " + focus + " min", urgency: "normal", expireMs: 30000,
      body: pickFrom([
        "Nice work 🎉 Start your break when you're ready.",
        "Saved ✅ Your break is one click away ☕"
      ]),
      actions: ["start-break"] };
  }
  if (fromPhase === "focus" && toPhase === "shortBreak") {
    return { title: "☕ Break time · " + brk + " min", urgency: "normal", expireMs: 15000,
      body: pickFrom(PHASE_END_LINES), actions: [] };
  }
  if (fromPhase === "focus" && toPhase === "longBreak") {
    return { title: "🌴 Long break · " + brk + " min", urgency: "normal", expireMs: 15000,
      body: pickFrom([
        "You earned a proper rest 🛋️ Step away from the screen.",
        "Big block of focus done 🏆 Go recharge.",
        "Long break unlocked 🌤️ Walk, stretch, hydrate."
      ]),
      actions: [] };
  }
  if (wasBreak && toPhase === "idle") {
    return { title: "⚡ Break's over", urgency: "normal", expireMs: 30000,
      body: pickFrom([
        "Ready for the next focus? 🎯",
        "Recharged? One more block and you're flying 🚀",
        "Back at it whenever you are 💪"
      ]),
      actions: ["start-focus"] };
  }
  if (wasBreak && toPhase === "focus") {
    return { title: "🎯 Back to focus · " + focus + " min", urgency: "low", expireMs: 0,
      body: pickFrom([
        "Fresh block started. You've got this 💪",
        "Here we go again 🚀 One thing at a time."
      ]),
      actions: [] };
  }
  return null;
}

function getNudgeNotification() {
  return { title: "🎯 Time for a focus block?", body: getRandomNudgeLine(),
    urgency: "normal", expireMs: 15000, actions: ["start-focus"] };
}

function getSnoozeConfirmation(minutes, left) {
  return { title: "😴 Snoozed for " + minutes + " min",
    body: left > 0 ? "One more snooze left this session." : "No snoozes left — Finish is next 🏁",
    urgency: "low", expireMs: 0, actions: [] };
}

// Back at the desk during overtime: Finish counts everything, or save only
// the minutes before you left.
function getWelcomeBackNotification(awayMinutes, totalNow, totalUntilLeft) {
  return {
    title: "👋 Welcome back · away " + Math.max(0, Math.round(awayMinutes)) + " min",
    body: "Finish saves " + Math.round(totalNow) + " min, or keep it honest with " + Math.round(totalUntilLeft) + " min up to when you left 🙂",
    urgency: "normal",
    expireMs: 30000,
    actions: ["finish", "finish-away"]
  };
}

function formatDuration(minutes) {
  const m = Math.max(0, Math.round(minutes || 0));
  if (m < 60) return m + "m";
  const rest = m % 60;
  return Math.floor(m / 60) + "h " + (rest < 10 ? "0" : "") + rest + "m";
}

// "Today: 1h 07m · 2 sessions", plus a milestone when there is one.
function formatToday(totals) {
  const t = totals || {};
  const sessions = t.sessions || 0;
  let line = "Today: " + formatDuration(t.minutes) + " · " + sessions + (sessions === 1 ? " session" : " sessions");
  if (t.bestThisWeek) line += " · Best day this week 📈";
  else if (t.firstToday) line += " · First session today 🌅";
  return line;
}

// Reward for saving a session from Finish (or Skip). Praise varies; it is
// never conditional on doing "enough", and never mentions losing anything.
// A partial session (ended before 0:00) is saved and acknowledged, not
// celebrated.
function getSavedNotification(minutes, totals, pick, partial) {
  const praise = ["Nice work ✨", "Locked in 🔒", "That's how it's done 💪", "Another one in the bag 🎯", "Well focused 🌟"];
  const index = typeof pick === "number" ? Math.abs(pick) % praise.length : Math.floor(Math.random() * praise.length);
  return {
    title: (partial ? "✅" : "🎉") + " Saved " + Math.max(0, Math.round(minutes || 0)) + " min",
    body: praise[index] + " " + formatToday(totals),
    urgency: "normal",
    expireMs: 12000,
    actions: []
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    NUDGE_LINES,
    PHASE_END_LINES,
    EMPTY_HEATMAP_LINE,
    getRandomNudgeLine,
    getOvertimeReminder,
    getRandomPhaseEndLine,
    ACTION_LABELS,
    getPhaseEndNotification,
    getNudgeNotification,
    getSnoozeConfirmation,
    formatDuration,
    formatToday,
    getSavedNotification,
    getWelcomeBackNotification
  };
}
