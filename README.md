# omarchy-focus

A pomodoro timer for the Omarchy bar with a compact weekly history panel. Glanceable, calm, zero infrastructure, and a little bit human.

`omarchy-focus` lives right in your bar as a clean status chip and unfolds into a detailed panel with seven-day focus bars, flexible timer controls, and unobtrusive desktop side effects. It follows your desktop's live theme tokens automatically (`qs.Commons` colors: background, foreground, accent, muted, and urgent) with no manual palette configuration needed.

## Requirements

- Omarchy 4 (Quattro shell) with plugin support enabled.
- `playerctl` for the Spotify integration (pause when a timer hits 0:00, resume on the next focus). Every other feature works without it; the plugin just skips the media commands and logs a warning.

## Features

- **Glanceable Bar Chip**: Native Omarchy/Nerd Font icons distinguish standby (play), focus (stopwatch), short/long breaks and ready-for-break (coffee mug), paused (pause bars), and overtime (hourglass), alongside the countdown. Uses the shell's optical glyph alignment and icon-size tokens; existing theme colours, pause dimming, and overtime breathing remain unchanged.
- **Pomodoro Cycles**: Focus sessions, short breaks, and long breaks with an ultradian anchor (triggers long break after accumulating 90 minutes of focus). The first new focus of each local day resets the long-break counters; an already-running session is not reset at midnight.
- **Compact Weekly History**: Mon–Sun bars compare saved session counts with no six-session cap. The header totals actual saved minutes and sessions; select a day for its exact count and duration. Future days are marked with a dash. Counts include qualifying partial saves, never an unsaved running session. Select days with a click, Tab, arrows, or h/l; Home/End select Monday/today. Local-date boundaries refresh the view without restarting the shell.
- **Readable Settings**: Controls align with their labels, helper text uses the full row width, and consistent padding separates settings. Reminder thresholds show their duration once, beside a concise “Remind after” label.
- **Flexible End-of-Focus**: Choose `overtime` (count up until stopped), `ready` (wait for break trigger), or `auto` (break begins automatically).
- **Desktop Side Effects**:
  - Auto-DND: Silences notifications during focus blocks and restores afterward.
  - Spotify Pause: Pauses Spotify playback over MPRIS when focus ends and again at each delivered overtime decision prompt. Choosing **😴 10 more min** resumes Spotify while continuing the same overtime session and snoozing reminders; when the next prompt arrives, playback pauses again. Turning Spotify integration off leaves playback untouched.
  - Sound: Quiet breath gently signals automatic focus expiry (alongside Spotify pause); Arcade clear rewards a completed session saved with Finish. Breaks and reminders keep their soft cue. Bundled audio plays without changing system volume.
  - Multi-Monitor Coordination: Synchronized via state file so side effects trigger exactly once across multi-head setups.
- **Kind Nudges**: Sends gentle, guilt-free reminders when the workstation has been idle past the configured gap.
- **Celebratory Confetti**: Brief, click-through confetti across the screen when completing a focus block or logging it with Finish, even with the popup closed. Preview it from Settings → Show confetti.

## Install

Install and enable with a single command:

```bash
omarchy plugin add https://github.com/marcosconci1/omarchy-focus.git --enable
```

## Use

### Bar Chip

| Action | Result |
| :--- | :--- |
| **Click Chip** | Toggles the focus panel open or closed. |

### Panel Controls

| Control | Behavior |
| :--- | :--- |
| **Start Focus** | Begins a new focus countdown from idle. |
| **Start Break** | Begins a scheduled break from ready state. |
| **Pause / Resume** | Pauses active session countdown without losing time; resumes when clicked again. |
| **Finish** | Stops an active overtime session and records elapsed focus time. |
| **Skip** (ghost) | Advances to next phase early (focus $\ge$ 5 min is logged as a partial session). |
| **Reset** (dim) | Resets the active session back to idle. |
| **Gear (⚙ / ✕)** | Toggles the settings disclosure view. |

## Settings

Settings can be customized directly in the panel's settings view or configured in `~/.config/omarchy/shell.json`.

| Setting | Default | Description |
| :--- | :--- | :--- |
| `focusMinutes` | `30` | Duration of focus sessions in minutes (presets: 25/5/15, 50/10/20, 90/20/30). |
| `shortBreakMinutes` | `5` | Duration of short breaks in minutes. |
| `longBreakMinutes` | `15` | Duration of long breaks in minutes. |
| `longBreakAfterMinutes` | `90` | Total accumulated focus minutes required before scheduling a long break. The count starts over on the first focus of each day. |
| `endOfFocus` | `"overtime"` | Action on focus completion: `overtime` (count up), `ready` (wait), or `auto` (auto-break). |
| `allowPause` | `true` | Allows pausing countdown. When disabled, sessions must complete or end early. |
| `autoDnd` | `true` | Automatically toggles Do Not Disturb during focus blocks and restores after. |
| `pauseSpotifyOnFocusEnd` | `true` | Pauses Spotify playback via MPRIS when focus session ends. |
| `chime` | `true` | Enables the gentle timer-expiry cue, completed-Finish fanfare, and soft break/reminder cues. |
| `confetti` | `true` | Shows a brief, click-through desktop celebration upon completing focus. Includes a Preview button. |
| `nudge` | `true` | Enables gentle, friendly reminders when idle past the nudge gap. |
| `pauseSpotifyOnNudge` | `true` | Pauses Spotify when a focus suggestion appears. Turn off **Pause Spotify with reminder** under Reminders to leave music playing; independent of the focus-end/overtime Spotify setting. |
| `nudgeGapMinutes` | `90` | Inactive minutes before sending a gentle nudge notification. |
| `minLoggedMinutes` | `5` | Minimum focus duration needed to record a session to history. |

## Where Things Live

- **Runtime State**: `~/.local/state/omarchy/omarchy-focus.json`
  Keyed to wall-clock time; stores current phase, timestamps, and multi-monitor coordination keys.
- **Session History Log**: `~/.local/state/omarchy/omarchy-focus-log.jsonl`
  One JSON line per recorded focus session: `{"t": <epoch_seconds>, "minutes": <count>}`.
- **Configuration**: `~/.config/omarchy/shell.json`
  Stored under `plugins["io.github.marcosconci1.omarchy-focus"]`.

## Notification Buttons

Notifications carry the next step as a button, so you rarely need to open the panel. Overtime decision cards (Finish / 10 more min) and their replacement confirmations use Omarchy's native action-notification route, so Do Not Disturb cannot hide the choice or leave an obsolete card on screen. This does not disable global DND; ordinary progress messages still respect it. Continue resumes Spotify when its integration is enabled.

| Notification | Buttons |
| :--- | :--- |
| 🎯 Focus complete (overtime) and overtime reminders | ✅ Finish · 😴 10 more min (twice per session) |
| 🎯 Focus complete (ready) | ☕ Start break |
| ⚡ Break's over · 🎯 Time for a focus block? | 🎯 Start focus |

The same requests work from a keybinding through `bin/focus-command.sh`:

```ini
# Hyprland: finish the session (or overtime) without the mouse
bind = SUPER CTRL, F, exec, sh ~/.config/omarchy/plugins/io.github.marcosconci1.omarchy-focus/bin/focus-command.sh finish
```

Requests: `finish`, `finish-away`, `snooze`, `start-break`, `start-focus`.

Reminders respect what you are doing: a due reminder waits for a short pause in your typing (at most 90 s), and nothing is sent while you are away from the computer. Coming back to overtime shows **👋 Welcome back** with **✅ Finish** or **⏪ Save until I left**, which saves only the minutes before you stepped away. Each one only acts when it makes sense for the current phase.

## Optional Keybindings and Triggers

To bind panel toggling or shortcuts in your window manager:

### Hyprland

```ini
# Toggle omarchy-focus panel
bind = $mainMod, P, exec, omarchy-shell plugin toggle io.github.marcosconci1.omarchy-focus
```

### Sway / i3

```ini
# Toggle omarchy-focus panel
bindsym $mod+p exec omarchy-shell plugin toggle io.github.marcosconci1.omarchy-focus
```

## Uninstall

To remove the plugin:

```bash
omarchy plugin remove io.github.marcosconci1.omarchy-focus
```

To remove stored runtime state and session history files:

```bash
rm -f ~/.local/state/omarchy/omarchy-focus.json ~/.local/state/omarchy/omarchy-focus-log.jsonl
```

## Third-party effect

The bundled QML canvas-confetti effect comes from `MeldStudio/canvas-confetti-qml` and is licensed under ISC, separately from this project. Its pinned revision, original license, and source details are in `vendor/`. No runtime downloads or extra packages are required.

## License

MIT License — Copyright (c) 2026 Marcos Conci.
