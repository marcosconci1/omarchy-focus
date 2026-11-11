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

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    NUDGE_LINES,
    PHASE_END_LINES,
    EMPTY_HEATMAP_LINE,
    getRandomNudgeLine,
    getOvertimeReminder,
    getRandomPhaseEndLine
  };
}
