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
    getRandomPhaseEndLine
  };
}
