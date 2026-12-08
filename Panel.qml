import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import qs.Commons as Commons
import Quickshell
import Quickshell.Io
import Quickshell.Services.Mpris
import Quickshell.Wayland
import "Model.js" as Model
import "Effects.js" as Effects
import "copy.js" as Copy
import "Coordinator.js" as Coordinator

// Popup content item. The shell's PopupCard (hosted by BarWidget.qml)
// supplies the popup window, chrome, padding and anchoring; this file owns
// only the content and its implicit size.
Item {
    id: root

    // Sizing consumed by PopupCard.contentHeight. Settings grow with their
    // content (capped for short screens — the inner ScrollView covers the
    // remainder) instead of a fixed height that silently clips rows.
    implicitWidth: 350
    implicitHeight: settingsOpen
        ? Math.min(820, settingsColumn.implicitHeight + 96)
        : contentColumn.implicitHeight

    // State properties
    property var settings: Model.DEFAULT_SETTINGS
    property var timerState: Model.DEFAULT_STATE
    property var logEntries: []
    property var logRecords: []
    property var logTxReadResult: null
    property var logTxWriteResult: null

    // Stepper value box currently being edited (see Stepper.commitEdit).
    // Committing on panel dismissal makes "click off" behave like Enter.
    property var activeEditor: null
    Connections {
        target: root.hostWidget
        function onPopupOpenChanged() {
            if (root.hostWidget && !root.hostWidget.popupOpen) {
                if (root.activeEditor) root.activeEditor.commitEdit()
                if (typeof weeklyHistory !== "undefined" && weeklyHistory) weeklyHistory.discardEdit(false)
            }
        }
    }
    // Keyboard focus can move to another app (e.g. a click on the other
    // monitor) without any QML focus change inside this window — commit the
    // pending edit when the surface loses keyboard focus.
    Connections {
        target: root.Window ? root.Window.window : null
        function onActiveChanged() {
            var w = root.Window ? root.Window.window : null
            console.warn("[omarchy-focus] window active ->", w ? w.active : "null")
            if (w && !w.active && root.activeEditor) root.activeEditor.commitEdit()
        }
    }

    property var heatmapCounts: [0, 0, 0, 0, 0, 0, 0]
    property int remainingSeconds: 0
    // 0 none .. 3 urgent; drives the bar chip pulse and the edge glow.
    property int overtimeStage: 0
    // The session recordLoggedSession just saved; transitionToState turns it
    // into today's progress on the toast (and a reward on Finish).
    property var pendingSavedSession: null

    // Breakpoint delivery and presence. A due reminder waits until input has
    // paused for a few seconds (a natural breakpoint), capped at 90 s, and
    // nothing is delivered while the user is away. Idle is seat-wide, so
    // every monitor's panel agrees.
    readonly property int awayAfterSeconds: 300
    property bool atBreakpoint: inputPause.isIdle
    property bool away: awayMonitor.isIdle
    property int nudgeDueSince: 0
    property int overtimeDueSince: 0
    onAwayChanged: root.handleAwayChange(root.away)

    IdleMonitor {
        id: inputPause
        timeout: 3
        respectInhibitors: false
    }

    IdleMonitor {
        id: awayMonitor
        timeout: root.awayAfterSeconds
        // A playing video inhibits idle: watching counts as present.
        respectInhibitors: true
    }
    readonly property string displayTime: {
        var phase = root.timerState ? root.timerState.phase : "idle"
        var seconds = phase === "idle"
            ? Math.round(Model.normalizeSettings(root.settings).focusMinutes * 60)
            : root.remainingSeconds
        return Model.formatTime(seconds, phase === "overtime")
    }
    property bool settingsOpen: false
    onSettingsOpenChanged: {
        if (root.settingsOpen && typeof weeklyHistory !== "undefined" && weeklyHistory) {
            weeklyHistory.discardEdit(false)
        }
    }
    property var effectsState: Effects.DEFAULT_EFFECTS_STATE

    // Injected by BarWidget.qml along with hostWidget — the shell owns the
    // settings source of truth (manifest defaults + bar layout entry).
    property var hostWidget: null
    signal celebrationRequested(string sessionKey)

    // Paths (HOME-based so the plugin is machine-portable; "~" literals are
    // never expanded by the QML engine)
    readonly property string stateFilePath: Quickshell.env("HOME") + "/.local/state/omarchy/omarchy-focus.json"
    readonly property string logFilePath: Quickshell.env("HOME") + "/.local/state/omarchy/omarchy-focus-log.jsonl"
    // Requests from notification buttons and keybindings (bin/focus-command.sh).
    readonly property string commandFilePath: Quickshell.env("HOME") + "/.local/state/omarchy/omarchy-focus-command.json"
    readonly property string commandScriptPath: decodeURIComponent(Qt.resolvedUrl("bin/focus-command.sh").toString().replace(/^file:\/\//, ""))
    property string lastCommandId: ""
    readonly property string chimeFilePath: decodeURIComponent(Qt.resolvedUrl("assets/sounds/soft-focus-cue.wav").toString().replace(/^file:\/\//, ""))

    readonly property string completionChimeFilePath: decodeURIComponent(Qt.resolvedUrl("assets/sounds/arcade-clear.wav").toString().replace(/^file:\/\//, ""))
    readonly property string expiryChimeFilePath: decodeURIComponent(Qt.resolvedUrl("assets/sounds/quiet-breath.wav").toString().replace(/^file:\/\//, ""))

    // Inline UI helpers
    component StepperButton: Rectangle {
        id: btn
        signal clicked()
        property alias text: label.text
        implicitWidth: 32
        implicitHeight: 32
        Layout.preferredWidth: 32
        Layout.preferredHeight: 32
        color: "transparent"
        border.width: 0
        activeFocusOnTab: false

        Text {
            id: label
            anchors.centerIn: parent
            color: Commons.Color.muted
            font.pixelSize: 14
        }

        MouseArea {
            id: btnMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: btn.clicked()
        }
    }

    component ToggleSwitch: Rectangle {
        id: sw
        property bool checked: false
        signal toggled(bool newState)
        implicitWidth: 40
        implicitHeight: 22
        radius: 11
        color: sw.checked ? Commons.Color.accent : "transparent"
        border.width: sw.checked ? 0 : 1
        border.color: Commons.Color.muted

        Rectangle {
            width: 16
            height: 16
            radius: 8
            anchors.verticalCenter: parent.verticalCenter
            x: sw.checked ? (parent.width - width - 3) : 3
            color: sw.checked ? Commons.Color.background : Commons.Color.muted

            Behavior on x {
                NumberAnimation { duration: 120 }
            }
        }

        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: sw.toggled(!sw.checked)
        }
    }

    // Compact aligned row: controls sit beside labels, full-width help below.
    // Anchors constrain wrapping text so its implicit width cannot push a
    // control outside the popup. Vertical padding separates adjacent settings.
    component SettingRow: Item {
        id: srow
        property string label: ""
        property string helper: ""
        default property alias control: slot.data
        Layout.fillWidth: true
        Layout.minimumHeight: 46
        implicitHeight: Math.max(46, header.height + (helperText.visible ? 5 + helperText.implicitHeight : 0) + 20)

        Item {
            id: header
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.topMargin: 10
            height: Math.max(labelText.implicitHeight, slot.implicitHeight)

            Text {
                id: labelText
                anchors.left: parent.left
                anchors.right: slot.left
                anchors.rightMargin: 12
                anchors.verticalCenter: parent.verticalCenter
                text: srow.label
                textFormat: Text.PlainText
                color: Commons.Color.foreground
                font.pixelSize: 13
                wrapMode: Text.WordWrap
                Accessible.role: Accessible.StaticText
                Accessible.name: srow.label
                Accessible.description: srow.helper
            }

            Row {
                id: slot
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                spacing: 6
            }
        }

        Text {
            id: helperText
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: header.bottom
            anchors.topMargin: 5
            visible: srow.helper !== ""
            text: srow.helper
            textFormat: Text.PlainText
            color: Commons.Color.muted
            font.pixelSize: 11
            wrapMode: Text.WordWrap
        }
    }

    component GroupHeader: Text {
        color: Commons.Color.foreground
        font.pixelSize: 14
        font.bold: true
        Layout.bottomMargin: 8
    }

    component Stepper: RowLayout {
        id: stp
        property int value: 0
        property int minimum: 1
        property string suffix: ""
        property bool accentValue: false
        signal minus()
        signal plus()
        signal edited(int newValue)
        spacing: 6
        StepperButton { text: "−"; onClicked: stp.minus() }

        // Value display — click to type the number directly. Editing happens
        // inline: the panel lives in a shell KeyboardPanel (layer surface with
        // keyboard focus), so a plain TextField here receives keystrokes.
        Item {
            id: valueBox
            property bool editing: false
            readonly property real slotWidth: Math.max(36, Math.ceil(slotMetrics.advanceWidth) + 8)
            Layout.minimumWidth: slotWidth
            Layout.preferredWidth: slotWidth
            Layout.fillHeight: true

            TextMetrics {
                id: slotMetrics
                font.pixelSize: 15
                font.bold: true
                text: "88" + (stp.suffix !== "" ? " " + stp.suffix : "")
            }

            Text {
                id: valueLabel
                anchors.centerIn: parent
                visible: !valueBox.editing
                text: stp.value + (stp.suffix !== "" ? " " + stp.suffix : "")
                color: Commons.Color.foreground
                font.pixelSize: 15
                font.bold: true
            }

            TextField {
                id: valueInput
                anchors.fill: parent
                visible: valueBox.editing
                font.pixelSize: 15
                font.bold: true
                horizontalAlignment: TextInput.AlignHCenter
                verticalAlignment: TextInput.AlignVCenter
                color: Commons.Color.foreground
                selectionColor: Commons.Color.accent
                selectedTextColor: Commons.Color.background
                background: Rectangle {
                    color: "transparent"
                    border.color: Commons.Color.accent
                    border.width: 1
                    radius: 4
                }
                validator: IntValidator { bottom: stp.minimum; top: 100000 }
                onEditingFinished: valueBox.commitEdit()
            }

            MouseArea {
                anchors.fill: parent
                enabled: !valueBox.editing
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                    // Imperative (not a binding): a bound text would be
                    // re-evaluated and clobber what the user typed whenever
                    // settings are re-injected mid-edit.
                    valueInput.text = String(stp.value)
                    valueBox.editing = true
                    root.activeEditor = valueBox
                    valueInput.forceActiveFocus()
                    valueInput.selectAll()
                }
            }

            // Commit helper — shared by Enter, focus loss and panel dismissal,
            // so clicking anywhere else behaves exactly like pressing Enter.
            function commitEdit() {
                if (!valueBox.editing) return
                var n = parseInt(valueInput.text, 10)
                if (!isNaN(n)) {
                    var v = Math.max(stp.minimum, n)
                    if (v !== stp.value) stp.edited(v)
                }
                valueBox.editing = false
                root.activeEditor = null
            }
        }

        StepperButton { text: "+"; onClicked: stp.plus() }
    }

    component Chip: Item {
        id: chip
        property string label: ""
        property bool active: false
        signal picked()
        implicitWidth: chipText.implicitWidth + 20
        implicitHeight: 26
        Layout.leftMargin: 6
        Rectangle {
            anchors.fill: parent
            radius: 4
            color: chip.active ? Commons.Color.accent : Commons.Color.muted
            opacity: chip.active ? 1.0 : (chipMouse.containsMouse ? 0.3 : 0.15)
        }
        Text {
            id: chipText
            anchors.centerIn: parent
            text: chip.label
            color: chip.active ? Commons.Color.background : Commons.Color.foreground
            font.pixelSize: 11
            font.bold: chip.active
        }
        MouseArea {
            id: chipMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: chip.picked()
        }
    }

    component Divider: Rectangle {
        Layout.fillWidth: true
        Layout.topMargin: 14
        Layout.bottomMargin: 18
        implicitHeight: 1
        color: Commons.Color.muted
        opacity: 0.25
    }


    // Clock update ticker
    Timer {
        id: ticker
        interval: 1000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: {
            // No tick before the state file has loaded once: a premature tick
            // sees the default state, can nudge, and its persistState would
            // clobber the real (possibly power-cut-interrupted) state.
            if (root.stateLoaded) root.updateClock()
        }
    }

    function updateClock() {
        // Single gate for every caller (ticker, file loads, onCompleted):
        // nothing may tick, nudge or persist before the state file has
        // loaded once.
        if (!root.stateLoaded) return
        var now = Math.floor(Date.now() / 1000)
        var tickRes = Model.tick(root.timerState, root.settings, now)
        // Both monitors tick into the same completed session; write it once.
        if (tickRes.loggedSession) {
            if (Coordinator.claim("log:" + (root.timerState.startedAt || 0), now, 30)) {
                recordLoggedSession(tickRes.loggedSession)
            } else {
                // Another monitor wrote it; still celebrate here (confetti
                // is local), without a second toast (that monitor leads).
                root.pendingSavedSession = tickRes.loggedSession
            }
        }
        if (JSON.stringify(root.timerState) !== JSON.stringify(tickRes.state)) {
            transitionToState(tickRes.state, now)
        }

        // Gentle nudge check
        if (root.settings.nudge) {
            var lastFocusTime = 0
            if (root.timerState && root.timerState.lastFocusAt) {
                lastFocusTime = root.timerState.lastFocusAt
            } else if (root.logEntries && root.logEntries.length > 0) {
                lastFocusTime = root.logEntries[root.logEntries.length - 1].t
            }

            var lastNudged = root.timerState ? (root.timerState.lastNudgedAt || 0) : 0
            var nudgeDue = !root.away && Model.shouldNudge(root.timerState, root.settings, now, lastFocusTime, lastNudged)
            if (!nudgeDue) {
                root.nudgeDueSince = 0
            } else if (!root.nudgeDueSince) {
                root.nudgeDueSince = now
            }
            if (nudgeDue && Model.shouldDeliverNow(root.nudgeDueSince, now, root.atBreakpoint)) {
                root.nudgeDueSince = 0
                var updated = Object.assign({}, root.timerState)
                updated.lastNudgedAt = now
                root.timerState = updated
                // Every monitor's instance reaches the deadline in the same
                // second. Only the first one notifies and persists; the rest
                // adopt the new deadline locally so they wait a full gap too.
                // Window: long enough to cover the other monitor's tick, short
                // enough never to swallow the next reminder of a tiny gap.
                var nudgeWindow = Math.max(1, Math.min(60, Math.floor(Model.normalizeSettings(root.settings).nudgeGapMinutes * 30)))
                if (Coordinator.claim("nudge", now, nudgeWindow)) {
                    persistState()
                    sendNotificationSpec(Copy.getNudgeNotification())
                    if (root.settings.chime !== false) playChime()
                    if (Effects.shouldPauseSpotifyOnNudge(root.settings)) {
                        root.pauseSpotify()
                    }
                }
            }
        }

        // Progressive overtime reminder: every overtimeReminderMinutes of
        // overtime, chime + notification, escalating per level. The level is
        // persisted; the Coordinator claim keeps monitors from both firing it.
        var rem = root.away ? null : Model.overtimeReminder(root.timerState, root.settings, now)
        if (!rem) {
            root.overtimeDueSince = 0
        } else if (!root.overtimeDueSince) {
            root.overtimeDueSince = now
        }
        if (rem && Model.shouldDeliverNow(root.overtimeDueSince, now, root.atBreakpoint)) {
            root.overtimeDueSince = 0
            var updated = Object.assign({}, root.timerState, { overtimeReminderLevel: rem.level })
            root.timerState = updated
            var reminderKey = "overtime:" + root.timerState.startedAt + ":" + rem.level
            if (Coordinator.claim(reminderKey, now, 86400)) {
                // Each delivered decision prompt interrupts playback again;
                // an accepted "10 more min" resumes it until the next one.
                if (root.settings.pauseSpotifyOnFocusEnd !== false) {
                    root.pauseSpotify()
                    root.effectsState = Object.assign({}, root.effectsState, { spotifyPausedByUs: true })
                }
                persistState()
                var completed = typeof root.timerState.completedFocusMinutes === "number"
                    ? root.timerState.completedFocusMinutes
                    : Model.normalizeSettings(root.settings).focusMinutes
                var reminder = Copy.getOvertimeReminder(rem.level, rem.minutes, completed + rem.minutes)
                reminder.actions = Model.snoozesLeft(root.timerState) > 0 ? ["finish", "snooze"] : ["finish"]
                sendOvertimeCard(reminder)
                if (root.settings.chime !== false) {
                    playChimeTimes(rem.level)
                    console.warn("[omarchy-focus] overtime reminder: level", rem.level, "at", rem.minutes, "min of overtime")
                }
            }
        }

        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
        root.overtimeStage = Model.overtimeStage(root.timerState, root.settings, now)
    }

    // Phase helpers
    function getPhaseLabel() {
        if (!root.timerState) return "Ready"
        switch (root.timerState.phase) {
            case "focus":
                return (root.timerState.pausedAt !== null) ? "Focus (Paused)" : "Focus"
            case "shortBreak":
                return (root.timerState.pausedAt !== null) ? "Short Break (Paused)" : "Short Break"
            case "longBreak":
                return (root.timerState.pausedAt !== null) ? "Long Break (Paused)" : "Long Break"
            case "overtime":
                return "Overtime"
            case "ready":
                return "Ready for Break"
            case "idle":
            default:
                return "Ready"
        }
    }

    function getPhaseColor() {
        // The popup is opened for reading and interaction. Keep its timer
        // bright; subdued phase colors belong only to the toolbar chip.
        if (root.timerState && root.timerState.phase === "overtime") return Commons.Color.urgent
        return Commons.Color.foreground
    }

    // Path resolution
    // File I/O
    function applyStateText(raw) {
        if (!raw) return
        try {
            var parsedState = JSON.parse(raw)
            if (parsedState) {
                var loadedState = Model.normalizeState(parsedState)
                // Crash recovery is a first-load operation, not a reaction to
                // every shared-state update (including live duration edits).
                root.timerState = root.stateLoaded ? loadedState : finalizeExpiredOnBoot(loadedState)
                var effectsState = root.effectsState
                if (parsedState.lastEffectKey) {
                    effectsState = Object.assign({}, effectsState, {
                        lastHandledKey: parsedState.lastEffectKey,
                        dndActive: (parsedState.phase === "focus" || parsedState.phase === "overtime")
                    })
                }
                if (typeof parsedState.spotifyPausedByUs === "boolean") {
                    effectsState = Object.assign({}, effectsState, {
                        spotifyPausedByUs: parsedState.spotifyPausedByUs
                    })
                }
                root.effectsState = effectsState
                if (parsedState.lastFocusAt) {
                    root.timerState.lastFocusAt = parsedState.lastFocusAt
                }
                if (parsedState.lastNudgedAt) {
                    root.timerState.lastNudgedAt = parsedState.lastNudgedAt
                }
                seedNudgeOnBoot()
                root.stateLoaded = true
                updateClock()
            }
        } catch (e) {}
    }

    function publishLogText(raw) {
        var nextRaw = raw || ""
        if (root.logLoaded && nextRaw === root.logText) return
        root.logLoaded = true
        var parsed = Model.parseLogRecords(nextRaw)
        root.logText = nextRaw
        root.logEntries = parsed.entries
        root.logRecords = parsed.records
        root.heatmapCounts = Model.bucketHeatmap(parsed.entries, root.settings.minLoggedMinutes).counts
    }

    function applyLogText(raw) {
        publishLogText(raw)
        updateClock()
    }

    // Serialized one-shot shell commands (DND toggles, chime, playerctl).
    // A running Process ignores command changes, so calls queue up and flush
    // one at a time (same pattern the marketplace pomodoro plugins use).
    property var commandQueue: []

    Process {
        id: commandProc
        stdout: StdioCollector { waitForEnd: true }
        stderr: StdioCollector { waitForEnd: true }
        onExited: root.flushCommandQueue()
    }

    function runShellCommand(cmd) {
        root.commandQueue = root.commandQueue.concat([cmd])
        root.flushCommandQueue()
    }

    function flushCommandQueue() {
        if (commandProc.running || root.commandQueue.length === 0) return
        var cmd = root.commandQueue[0]
        root.commandQueue = root.commandQueue.slice(1)
        commandProc.command = ["/bin/sh", "-c", cmd]
        commandProc.running = true
    }

    function pauseSpotify() {
        var matched = []
        var pauseFailed = false
        try {
            if (typeof Mpris !== "undefined" && Mpris.players) {
                var players = Mpris.players.values ? Mpris.players.values : Mpris.players
                var count = players.length !== undefined ? players.length : 0
                for (var i = 0; i < count; i++) {
                    var player = players[i]
                    if (!Effects.isSpotifyPlayer(player)) continue
                    matched.push(player.identity || player.busName || player.desktopEntry || "unknown")
                    try {
                        if (player.canPause !== false) player.pause()
                    } catch (pe) {
                        pauseFailed = true
                        console.warn("[omarchy-focus] spotify pause: MPRIS pause() threw:", pe)
                    }
                }
            }
        } catch (e) {
            pauseFailed = true
            console.warn("[omarchy-focus] MPRIS Spotify pause error:", e)
        }

        if (matched.length > 0) {
            console.warn("[omarchy-focus] spotify pause: matched MPRIS player(s):", matched.join(", ") +
                         (pauseFailed ? " (pause() error, see above)" : ""))
        } else {
            console.warn("[omarchy-focus] spotify pause: no MPRIS player matched; relying on playerctl")
        }

        // Defense in depth: MPRIS pause can no-op silently, so always run playerctl too.
        var names = Effects.spotifyPlayerctlArgs().join(",")
        var safeNames = "'" + names.replace(/'/g, "'\\''") + "'"
        runShellCommand("if command -v playerctl >/dev/null 2>&1; then playerctl -p " + safeNames + " pause 2>/dev/null; fi")
    }

    function resumeSpotify() {
        var matched = []
        var resumeFailed = false
        try {
            if (typeof Mpris !== "undefined" && Mpris.players) {
                var players = Mpris.players.values ? Mpris.players.values : Mpris.players
                var count = players.length !== undefined ? players.length : 0
                for (var i = 0; i < count; i++) {
                    var player = players[i]
                    if (!Effects.isSpotifyPlayer(player)) continue
                    matched.push(player.identity || player.busName || player.desktopEntry || "unknown")
                    try {
                        if (player.canPlay !== false) player.play()
                    } catch (pe) {
                        resumeFailed = true
                        console.warn("[omarchy-focus] spotify resume: MPRIS play() threw:", pe)
                    }
                }
            }
        } catch (e) {
            resumeFailed = true
            console.warn("[omarchy-focus] MPRIS Spotify resume error:", e)
        }

        if (matched.length > 0) {
            console.warn("[omarchy-focus] spotify resume: matched MPRIS player(s):", matched.join(", ") +
                         (resumeFailed ? " (play() error, see above)" : ""))
        } else {
            console.warn("[omarchy-focus] spotify resume: no MPRIS player matched; relying on playerctl")
        }

        // Same defense in depth as the pause path.
        var names = Effects.spotifyPlayerctlArgs().join(",")
        var safeNames = "'" + names.replace(/'/g, "'\\''") + "'"
        runShellCommand("if command -v playerctl >/dev/null 2>&1; then playerctl -p " + safeNames + " play 2>/dev/null; fi")
    }

    function shellQuote(text) {
        return "'" + String(text).replace(/'/g, "'\\''") + "'"
    }

    // Toast buttons run bin/focus-command.sh <request> [session] as plain
    // argv (no shell), so the request words come only from Copy.ACTION_LABELS
    // keys. Requests that act on a session carry its startedAt: a card left
    // over from an earlier session can then never finish or snooze a newer one.
    function notificationActionArgs(actions, session) {
        var args = ""
        var list = actions || []
        for (var i = 0; i < list.length; i++) {
            var key = list[i]
            if (!Object.prototype.hasOwnProperty.call(Copy.ACTION_LABELS, key)) continue
            var scoped = key === "finish" || key === "snooze" || key === "finish-away"
            args += " --action " + shellQuote(Copy.ACTION_LABELS[key]) + " sh " + shellQuote(root.commandScriptPath) + " " + key
            if (scoped && typeof session === "number" && session > 0) args += " " + Math.round(session)
        }
        return args
    }

    // options: { urgency: "low"|"normal"|"critical", expireMs, actions,
    // session, replaceId, track }. Defaults to a short low-urgency toast; the
    // shell keeps normal ones up to 30 s and critical ones until dismissed.
    // replaceId updates an existing card in place; track runs the send through
    // toastProc so the card id can be kept (recordReminderToastId). Buttons
    // only exist in the Omarchy sender; notify-send shows the text alone.
    function sendNotification(title, message, options) {
        var opts = options || {}
        var urgency = opts.urgency === "normal" || opts.urgency === "critical" ? opts.urgency : "low"
        var expire = urgency !== "critical" && opts.expireMs > 0 ? " -t " + Math.round(opts.expireMs) : ""
        var replace = typeof opts.replaceId === "number" && opts.replaceId > 0 ? " -r " + Math.round(opts.replaceId) : ""
        var track = opts.track === true && !toastProc.running
        // Overtime decisions must stay actionable while focus DND is on.
        // Native Omarchy action cards bypass quiet; include their replacement
        // confirmations so DND cannot leave an obsolete decision on screen.
        var appName = opts.track === true || replace !== "" ? "omarchy-action" : "Focus"
        var cleanTitle = Effects.sanitizeNotifyText(title || "omarchy-focus") || "omarchy-focus"
        var cleanMsg = Effects.sanitizeNotifyText(message || "")
        var texts = " " + shellQuote(cleanTitle) + " " + shellQuote(cleanMsg)
        var cmd = "if command -v omarchy-notification-send >/dev/null 2>&1; then " +
                  "omarchy-notification-send" + (track ? " -p" : "") + replace + " --app-name " + shellQuote(appName) + " -u " + urgency + expire + texts +
                  notificationActionArgs(opts.actions, opts.session) + "; " +
                  "elif command -v notify-send >/dev/null 2>&1; then " +
                  "notify-send -a " + shellQuote(appName) + " -u " + urgency + expire + texts + "; " +
                  "fi"
        if (cleanMsg.length <= 80) {
            console.warn("[omarchy-focus] notify: enqueued (" + urgency + ") | title:", cleanTitle, "| message:", cleanMsg)
        } else {
            console.warn("[omarchy-focus] notify: enqueued (" + urgency + ") | title:", cleanTitle)
        }
        if (track) {
            toastProc.command = ["/bin/sh", "-c", cmd]
            toastProc.running = true
        } else {
            runShellCommand(cmd)
        }
    }

    function sendNotificationSpec(spec) {
        if (!spec) return
        if (spec.session === undefined) spec.session = root.timerState ? root.timerState.startedAt : null
        sendNotification(spec.title, spec.body, spec)
    }

    // Overtime keeps ONE card: focus-complete, every reminder and the welcome
    // back replace it in place, and leaving overtime turns it into the next
    // message, so stale critical cards with Finish buttons never pile up.
    function sendOvertimeCard(spec) {
        if (!spec) return
        spec.track = true
        if (root.timerState && typeof root.timerState.reminderToastId === "number") spec.replaceId = root.timerState.reminderToastId
        sendNotificationSpec(spec)
    }

    function recordReminderToastId(text) {
        var id = parseInt(String(text || "").trim(), 10)
        if (!(id > 0) || !root.timerState || root.timerState.phase !== "overtime") return
        if (root.timerState.reminderToastId === id) return
        root.timerState = Object.assign({}, root.timerState, { reminderToastId: id })
        persistState()
    }

    Process {
        id: toastProc
        stdout: StdioCollector { id: toastOut; waitForEnd: true }
        onExited: root.recordReminderToastId(toastOut.text)
    }

    function phaseEndNotification(oldState, newState, totals) {
        var settings = Model.normalizeSettings(root.settings)
        var focusMinutes = typeof newState.completedFocusMinutes === "number" ? newState.completedFocusMinutes : settings.focusMinutes
        var breakMinutes = newState.endsAt !== null && newState.startedAt !== null ? (newState.endsAt - newState.startedAt) / 60 : 0
        var spec = Copy.getPhaseEndNotification(oldState ? oldState.phase : "idle", newState.phase,
            { focusMinutes: focusMinutes, breakMinutes: breakMinutes })
        if (spec && totals && totals.sessions > 0) spec.body += " — " + Copy.formatToday(totals)
        if (!spec) return
        spec.session = newState.startedAt || (oldState ? oldState.startedAt : null)
        if (newState.phase === "overtime") sendOvertimeCard(spec)
        else sendNotificationSpec(spec)
    }

    function setSystemDnd(on) {
        var bar = root.hostWidget ? root.hostWidget.bar : null
        var svc = bar && bar.shell ? bar.shell.firstPartyServiceFor("omarchy.notifications") : null
        if (svc && typeof svc.setDoNotDisturb === "function") {
            svc.setDoNotDisturb(on)
            return true
        }
        // Bar-widget plugins don't get first-party service proxies (needs the
        // "bar" kind) — go through the shell's public notifications IPC.
        runShellCommand("qs -p /usr/share/omarchy/shell ipc call notifications setDnd " + (on ? "on" : "off"))
        return true
    }

    function executeEffects(effRes, focusComplete, finishRequested) {
        if (!effRes) return

        // 1. DND on/off — via the shell's notifications service, the same
        // path the bar's Dnd indicator uses ("omarchy dnd on" is not a real
        // command, so shell-script fallbacks would silently do nothing).
        if (effRes.effects.dnd === true) {
            setSystemDnd(true)
        } else if (effRes.effects.dnd === false) {
            setSystemDnd(false)
        }

        // Automatic focus expiry is a gentle transition, not a reward.
        // Only an explicit Finish of a complete session gets the fanfare.
        if (effRes.effects.chime) {
            playChime(focusComplete ? (finishRequested ? root.completionChimeFilePath : root.expiryChimeFilePath) : undefined)
        }

        // 3. Spotify pause via MPRIS + fallback
        if (effRes.effects.pauseSpotify) {
            pauseSpotify()
        }

        // 3b. Spotify resume on the next focus start (only if we paused it)
        if (effRes.effects.resumeSpotify) {
            resumeSpotify()
        }
    }

    // Progressive chime for overtime reminders: the longer the overtime
    // runs, the more chimes play per reminder (capped at three).
    // Use the bundled, approved musical cue in every audio backend.
    // Cue loudness per level. mpv and PulseAudio map stream volume
    // cubically, so the old --volume=20 was -42 dB and left the soft cue at
    // about -58 dBFS: inaudible. Level 1 plays the file as mastered (gentler
    // than the old ding); overtime levels 2 and 3 add about +3.6 and +6.8 dB.
    // pw-play takes a linear factor, hence the cube. Never touches system volume.
    function chimePlaybackCommand(level, filePath) {
        var percents = [100, 115, 130]
        var percent = percents[Math.max(1, Math.min(3, level || 1)) - 1]
        var linear = Math.round(Math.pow(percent / 100, 3) * 100) / 100
        var sound = "'" + (filePath || root.chimeFilePath).replace(/'/g, "'\\''") + "'"
        return "if command -v mpv >/dev/null 2>&1; then mpv --really-quiet --no-video --volume-max=130 --volume=" + percent + " " + sound +
            "; elif command -v paplay >/dev/null 2>&1; then paplay --volume=" + Math.round(65536 * percent / 100) + " " + sound +
            "; elif command -v pw-play >/dev/null 2>&1; then pw-play --volume=" + linear + " " + sound + "; fi"
    }

    // Overtime reminders: level N plays N times (capped at 3), each louder.
    function playChimeTimes(times) {
        var n = Math.max(1, Math.min(3, times || 1))
        var play = chimePlaybackCommand(n)
        var cmd = ""
        for (var i = 0; i < n; i++) cmd += (i > 0 ? "sleep 0.7; " : "") + play + "; "
        runShellCommand(cmd)
    }

    // Do not block notification delivery or music controls while the cue plays.
    function playChime(filePath) {
        runShellCommand("(" + chimePlaybackCommand(1, filePath) + ") &")
    }

    function transitionToState(newState, now, countUntil, finishRequested) {
        var oldState = root.timerState
        var t = typeof now === "number" ? now : Math.floor(Date.now() / 1000)

        // If no change in phase or timestamps
        if (oldState &&
            oldState.phase === newState.phase &&
            oldState.startedAt === newState.startedAt &&
            oldState.endsAt === newState.endsAt &&
            oldState.overtimeSince === newState.overtimeSince &&
            oldState.pausedAt === newState.pausedAt &&
            oldState.pausedRemaining === newState.pausedRemaining) {
            return
        }

        // Pure effect decision logic
        var effRes = Effects.decideEffects(oldState, newState, root.settings, root.effectsState)
        root.effectsState = effRes.nextEffectsState

        // Each monitor's instance ticks into the same transition in the same
        // second. The first to claim it runs the side effects; the others
        // only take the new state (their effectsState still follows along).
        // Idle and ready targets carry no timestamps of their own, so the key
        // also names the phase being left; the short window only has to span
        // the gap until the other instance reloads the shared state file.
        var fromAnchor = oldState ? (oldState.startedAt || oldState.overtimeSince || oldState.endsAt || 0) : 0
        var leader = Coordinator.claim("transition:" + Effects.getTransitionKey(oldState, newState) + "<-" + fromAnchor, t, 30)

        // Execute side effects once
        if (leader && (effRes.wanted.length > 0 || effRes.restore.length > 0)) {
            // A paused countdown stops at pausedAt, even if wall time has
            // passed its old deadline. Finishing it early is still partial.
            var focusClock = typeof countUntil === "number" ? Math.min(t, countUntil) : t
            if (oldState && oldState.pausedAt !== null) focusClock = Math.min(focusClock, oldState.pausedAt)
            var focusComplete = oldState && oldState.phase === "focus" && oldState.endsAt !== null
                && focusClock >= oldState.endsAt && Effects.isFocusEndAtZero(oldState, newState)
                && !(root.pendingSavedSession && root.pendingSavedSession.partial)
            executeEffects(effRes, focusComplete, finishRequested === true)
        }

        // A session saved just before this transition (natural end, Finish
        // or Skip). Consumed here so it is announced exactly once.
        var saved = root.pendingSavedSession
        root.pendingSavedSession = null
        var totals = saved ? Model.dayTotals(root.logEntries, t, root.settings ? root.settings.minLoggedMinutes : 0) : null
        // A focus ended early by Finish or Skip is not a natural phase end: it
        // gets the (quiet) saved toast, not "block banked, enjoy the break".
        var endedEarly = oldState && oldState.phase === "focus" && oldState.endsAt !== null && t < oldState.endsAt
        var phaseEnd = !endedEarly && Effects.isPhaseEnd(oldState ? oldState.phase : "idle", newState ? newState.phase : "idle")

        // Confetti when a complete session is saved: a natural end or Finish
        // from overtime. It plays on this monitor's own overlay (BarWidget),
        // keyed by session so it shows once even if both paths ask for it.
        if (root.settings.confetti && saved && !saved.partial) {
            root.celebrationRequested(String(oldState.startedAt))
        }

        // Natural phase ends get their toast (with today's progress when a
        // session was saved); a Finish gets the reward toast and success cue.
        // Leaving overtime turns the overtime card into that message (or a
        // brief "closed" note), so its old buttons disappear.
        var overtimeCard = oldState && oldState.phase === "overtime" && newState.phase !== "overtime"
            && typeof oldState.reminderToastId === "number" ? oldState.reminderToastId : null
        if (leader && phaseEnd) {
            phaseEndNotification(oldState, newState, totals)
        } else if (leader && saved) {
            var reward = Copy.getSavedNotification(saved.minutes, totals, undefined, saved.partial === true)
            reward.replaceId = overtimeCard
            sendNotificationSpec(reward)
            if (root.settings.chime !== false) playChime(saved.partial ? undefined : root.completionChimeFilePath)
        } else if (leader && overtimeCard) {
            sendNotification("✅ Overtime closed", "", { urgency: "low", replaceId: overtimeCard })
        }

        // Track lastFocusAt for nudge calculations
        var stateToSave = Object.assign({}, newState)
        if ((oldState && oldState.phase === "focus") || stateToSave.phase === "focus") {
            stateToSave.lastFocusAt = t
        }

        // Presence and the overtime card belong to one session. Anything that
        // ends it (Finish, Skip, Reset, a natural end) drops them; a session
        // that starts while the user is already away is marked away now.
        var sameSession = oldState && stateToSave.startedAt === oldState.startedAt
            && (stateToSave.phase === "focus" || stateToSave.phase === "overtime")
        if (!sameSession) {
            var running = stateToSave.phase === "focus" || stateToSave.phase === "overtime"
            stateToSave.awaySince = root.away && running ? t : null
        }
        if (stateToSave.phase !== "overtime") stateToSave.reminderToastId = null

        // Multi-monitor coordination: record transition key in state file so second instance never double-applies
        if (effRes.nextEffectsState && effRes.nextEffectsState.lastHandledKey) {
            stateToSave.lastEffectKey = effRes.nextEffectsState.lastHandledKey
        }

        root.timerState = stateToSave
        persistState()
    }

    // File-backed state. FileView handles reads with change watching so the
    // heatmap and timer state stay current without polling.
    property string logText: ""
    property bool logLoaded: false


    FileView {
        id: stateFile
        path: root.stateFilePath
        watchChanges: true
        atomicWrites: true
        printErrors: false
        onFileChanged: reload()
        onLoaded: root.applyStateText(text())
        onLoadFailed: {
            root.stateLoaded = true
            root.seedNudgeOnBoot()
        }
    }

    FileView {
        id: logFile
        path: root.logFilePath
        watchChanges: true
        atomicWrites: true
        printErrors: false
        onFileChanged: reload()
        onLoaded: root.applyLogText(text())
        onLoadFailed: root.applyLogText("")
    }

    // Dedicated synchronous transaction FileView: appends and edits share one
    // fresh atomic read-modify-write path on the shared QML event loop, so
    // monitors and overlapping saves never clobber raw JSONL lines or stale caches.
    FileView {
        id: logTxFile
        path: root.logFilePath
        watchChanges: false
        preload: false
        blockAllReads: true
        blockWrites: true
        atomicWrites: true
        printErrors: false
        onLoaded: root.logTxReadResult = { ok: true, text: text(), error: null }
        onLoadFailed: error => root.logTxReadResult = { ok: false, text: "", error: error }
        onSaved: root.logTxWriteResult = { ok: true, error: null }
        onSaveFailed: error => root.logTxWriteResult = { ok: false, error: error }
    }

    FileView {
        id: commandFile
        path: root.commandFilePath
        watchChanges: true
        printErrors: false
        onFileChanged: reload()
        onLoaded: root.applyCommandText(text())
    }

    function persistState() {
        try {
            var snapshot = Object.assign({}, root.timerState, {
                spotifyPausedByUs: root.effectsState.spotifyPausedByUs === true
            })
            stateFile.setText(JSON.stringify(snapshot, null, 2))
        } catch (e) {
            console.warn("[omarchy-focus] persistState failed:", e)
        }
    }

    function isFileNotFoundError(error) {
        if (typeof FileViewError !== "undefined" && error === FileViewError.FileNotFound) return true
        if (error === 2) return true
        var text = String(error || "")
        return text.indexOf("FileNotFound") !== -1 || text.indexOf("No such file") !== -1
    }

    function runLogTransaction(op) {
        root.logTxReadResult = null
        root.logTxWriteResult = null
        logTxFile.reload()
        logTxFile.text()
        var freshText = ""
        if (!root.logTxReadResult) {
            return {
                ok: false,
                error: "read",
                message: "Could not read history file."
            }
        }
        if (!root.logTxReadResult.ok) {
            if (isFileNotFoundError(root.logTxReadResult.error)) {
                if (op.type === "append") {
                    freshText = ""
                } else {
                    publishLogText("")
                    return {
                        ok: false,
                        error: "conflict",
                        message: "This session changed on disk. Cancel and reopen the session."
                    }
                }
            } else {
                return {
                    ok: false,
                    error: "read",
                    message: "Could not read history file."
                }
            }
        } else {
            freshText = root.logTxReadResult.text || ""
        }

        var res = op.type === "append"
            ? Model.appendLogLine(freshText, op.entry)
            : Model.editLogEntryMinutes(freshText, op.target, op.newMinutes)
        if (!res || !res.ok) {
            if (res && res.error === "conflict") publishLogText(freshText)
            return {
                ok: false,
                error: (res && res.error) ? res.error : "conflict",
                message: (res && res.message) ? res.message : "Could not update history entry."
            }
        }

        // Quickshell's FileView.setText() omits saved() when candidate text
        // equals the cached text just reloaded from disk. Treat an exact
        // no-op explicitly as a success without calling setText().
        if (res.text === freshText) {
            publishLogText(res.text)
            return {
                ok: true,
                entry: res.entry,
                lineIndex: res.lineIndex,
                rawLine: res.rawLine,
                noOp: true
            }
        }

        root.logTxWriteResult = null
        logTxFile.setText(res.text)
        if (!root.logTxWriteResult || !root.logTxWriteResult.ok) {
            return {
                ok: false,
                error: "write",
                message: "Could not save history file."
            }
        }

        publishLogText(res.text)
        return {
            ok: true,
            entry: res.entry,
            lineIndex: res.lineIndex,
            rawLine: res.rawLine
        }
    }

    function recordLoggedSession(entry, callback) {
        if (!entry) return
        var outcome = runLogTransaction({ type: "append", entry: entry })
        root.pendingSavedSession = entry
        if (!outcome.ok) {
            console.warn("[omarchy-focus] append failed (" + outcome.error + "):", outcome.message)
        }
        if (typeof callback === "function") callback(outcome)
        return outcome
    }

    function editLoggedSession(target, newMinutes, callback) {
        var parsedMin = Model.parseDurationInput(newMinutes)
        if (!parsedMin.ok) {
            if (typeof callback === "function") callback(parsedMin)
            return parsedMin
        }
        var outcome = runLogTransaction({
            type: "edit",
            target: target,
            newMinutes: parsedMin.minutes
        })
        if (typeof callback === "function") callback(outcome)
        return outcome
    }

    function persistSettings() {
        // The shell owns shell.json: the merged settings are injected into
        // the widget (manifest defaults + bar layout entry) and writes go
        // back through bar.shell.updateEntryInline — same flow the
        // marketplace plugins use. shell.json's plugins is an ARRAY of
        // layout entries, so reading plugins["<id>"] never worked.
        var bar = root.hostWidget ? root.hostWidget.bar : null
        if (bar && bar.shell && typeof bar.shell.updateEntryInline === "function") {
            bar.shell.updateEntryInline("io.github.marcosconci1.omarchy-focus", root.settings)
            return
        }
        // No bar shell reachable — settings remain session-local
        console.warn("[omarchy-focus] settings saved locally only (no bar shell)")
    }

    function updateSetting(key, val) {
        var previousValue = root.settings[key]
        var newSettings = Object.assign({}, root.settings)
        newSettings[key] = val
        root.settings = Model.normalizeSettings(newSettings)
        persistSettings()
        applyLiveDuration(key, previousValue)
    }

    // Apply only the duration delta to the existing timeline. Rebuilding
    // endsAt from startedAt would erase the compensation made by Resume.
    function applyLiveDuration(key, previousValue) {
        var st = root.timerState
        if (!st) return
        var phase = st.phase
        var minutesKey = phase === "focus" ? "focusMinutes"
                       : phase === "shortBreak" ? "shortBreakMinutes"
                       : phase === "longBreak" ? "longBreakMinutes" : null
        if (key !== minutesKey) return
        var minutes = root.settings[minutesKey]
        if (typeof minutes !== "number" || minutes <= 0 || typeof previousValue !== "number" || st.endsAt === null) return
        var deltaSeconds = Math.round((minutes - previousValue) * 60)
        var updated = Object.assign({}, st, { endsAt: st.endsAt + deltaSeconds })
        if (st.pausedAt !== null) {
            updated.pausedRemaining = Math.max(0, updated.endsAt - st.pausedAt)
        }
        transitionToState(updated, Math.floor(Date.now() / 1000))
    }

    function loadStateAndConfig() {
        // FileViews load asynchronously; onLoaded callbacks apply each file.
        stateFile.reload()
        logFile.reload()
        updateClock()
    }

    // A power cut (or long shutdown) mid-session leaves the state file with
    // a countdown phase whose endsAt is hours in the past. Without this, the
    // restored session went to overtime counting from power-off and Finish
    // would log the off-time as focus minutes. Finalize instead: the block
    // was completed (planned minutes banked, one session counted), state
    // goes idle, DND restores and the nudge clock re-seeds. Paused sessions
    // are left alone (resume math keeps paused time uncounted). A normal
    // shell restart mid-session has endsAt in the future and is untouched.
    function finalizeExpiredOnBoot(st) {
        if (!st || st.pausedAt !== null) return st
        var phase = st.phase
        if (phase !== "focus" && phase !== "shortBreak" && phase !== "longBreak") return st
        if (st.endsAt === null) return st
        var now = Math.floor(Date.now() / 1000)
        if (now <= st.endsAt) return st
        var updated = Object.assign({}, st, {
            phase: "idle",
            endsAt: null,
            startedAt: null,
            pausedAt: null,
            pausedRemaining: null,
            overtimeSince: null,
            lastNudgedAt: now })
        if (phase === "focus") {
            var planned = (root.settings && root.settings.focusMinutes > 0) ? root.settings.focusMinutes : 0
            updated.focusMinutesSinceLongBreak = (st.focusMinutesSinceLongBreak || 0) + planned
            updated.sessionsSinceLongBreak = (st.sessionsSinceLongBreak || 0) + 1
        }
        setSystemDnd(false)
        return updated
    }

    // Seed only a missing baseline. Replacing a persisted deadline on each
    // reload postpones the reminder forever during ordinary shell updates.
    property bool bootSeeded: false
    // The tick must not run (and must not persist/nudge) before the state
    // file has loaded once: a premature tick sees the default empty state,
    // fires the boot nudge and its persistState overwrites the real state
    // file — exactly what a power-cut boot must not do.
    property bool stateLoaded: false
    function seedNudgeOnBoot() {
        if (root.bootSeeded) return
        root.bootSeeded = true
        if (!root.timerState || root.timerState.phase !== "idle") return
        if (typeof root.timerState.lastNudgedAt === "number" && root.timerState.lastNudgedAt > 0) return
        var now = Math.floor(Date.now() / 1000)
        var updated = Object.assign({}, root.timerState, { lastNudgedAt: now })
        root.timerState = updated
        persistState()
    }

    Component.onCompleted: {
        loadStateAndConfig()
    }

    // Action handlers
    function startOrPause() {
        var now = Math.floor(Date.now() / 1000)
        var targetState = null
        var finishRequested = false
        if (root.timerState.phase === "idle") {
            targetState = Model.startFocus(root.timerState, root.settings, now)
        } else if (root.timerState.phase === "ready") {
            targetState = Model.startBreak(root.timerState, root.settings, now)
        } else if (root.timerState.phase === "overtime") {
            finishRequested = true
            var res = Model.finish(root.timerState, root.settings, now)
            if (res.loggedSession) recordLoggedSession(res.loggedSession)
            targetState = res.state
        } else if (root.timerState.pausedAt !== null) {
            targetState = Model.resume(root.timerState, now)
        } else {
            if (root.settings.allowPause) {
                targetState = Model.pause(root.timerState, now, root.settings)
            } else {
                // The primary button is labelled Finish when pause is off.
                // Honour that action instead of silently ignoring the click.
                finishRequested = true
                var finished = Model.finish(root.timerState, root.settings, now)
                if (finished.loggedSession) recordLoggedSession(finished.loggedSession)
                targetState = finished.state
            }
        }
        if (targetState) {
            transitionToState(targetState, now, undefined, finishRequested)
        }
        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
    }

    function skipSession() {
        var now = Math.floor(Date.now() / 1000)
        var res = Model.skip(root.timerState, root.settings, now)
        if (res.loggedSession) recordLoggedSession(res.loggedSession)
        transitionToState(res.state, now)
        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
    }

    function resetSession() {
        var now = Math.floor(Date.now() / 1000)
        var res = Model.finish(root.timerState, root.settings, now)
        if (res.loggedSession) recordLoggedSession(res.loggedSession)
        transitionToState(res.state, now)
        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
    }

    // A request from a notification button or keybinding. Every monitor's
    // panel sees the file change; the Coordinator lets exactly one act.
    function applyCommandText(raw) {
        if (!raw || !root.stateLoaded) return
        var req = null
        try { req = JSON.parse(raw) } catch (e) { return }
        if (!req || typeof req.action !== "string" || typeof req.id !== "string" || typeof req.t !== "number") return
        if (req.id === root.lastCommandId) return
        root.lastCommandId = req.id
        var now = Math.floor(Date.now() / 1000)
        if (Math.abs(now - req.t) > 120) return          // left over from before a restart
        if (!Coordinator.claim("command:" + req.id, now, 3600)) return
        handleCommand(req.action, now, req.session)
    }

    function handleCommand(action, now, session) {
        var st = root.timerState
        var target = null
        var countUntil = now
        // A button from an earlier session's card: never touch this one.
        if (typeof session === "number" && session > 0 && session !== st.startedAt) return
        if (action === "finish" && (st.phase === "overtime" || st.phase === "focus")) {
            var res = Model.finish(st, root.settings, now)
            if (res.loggedSession) recordLoggedSession(res.loggedSession)
            target = Object.assign({}, res.state, { awaySince: null })
        } else if (action === "finish-away" && (st.phase === "overtime" || st.phase === "focus")) {
            countUntil = typeof st.awaySince === "number" ? st.awaySince : now
            var honest = Model.finish(st, root.settings, now, countUntil)
            if (honest.loggedSession) recordLoggedSession(honest.loggedSession)
            target = Object.assign({}, honest.state, { awaySince: null })
        } else if (action === "start-break" && st.phase === "ready") {
            target = Model.startBreak(st, root.settings, now)
        } else if (action === "start-focus" && st.phase === "idle") {
            target = Model.startFocus(st, root.settings, now)
        } else if (action === "snooze") {
            var snoozed = Model.snoozeOvertime(st, now)
            if (!snoozed) return
            root.timerState = Object.assign({}, st, snoozed)
            // Snoozing explicitly resumes playback regardless of the pause flag.
            if (root.settings.pauseSpotifyOnFocusEnd !== false) {
                resumeSpotify()
                root.effectsState = Object.assign({}, root.effectsState, { spotifyPausedByUs: false })
            }
            persistState()
            sendNotificationSpec(Copy.getSnoozeConfirmation(Model.SNOOZE_MINUTES, Model.snoozesLeft(snoozed)))
            return
        }
        if (!target) return
        transitionToState(target, now, countUntil, action === "finish" || action === "finish-away")
        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
    }

    // Presence changes. Leaving during a session remembers when (idle began
    // awayAfterSeconds ago) so Finish can offer to count only until then.
    // Coming back to overtime gets a welcome with both choices.
    function handleAwayChange(isAway) {
        if (!root.stateLoaded || !root.timerState) return
        var now = Math.floor(Date.now() / 1000)
        var st = root.timerState
        if (isAway) {
            if ((st.phase === "focus" || st.phase === "overtime") && st.pausedAt === null && typeof st.awaySince !== "number") {
                root.timerState = Object.assign({}, st, { awaySince: now - root.awayAfterSeconds })
                if (Coordinator.claim("away:" + st.startedAt, now, 60)) persistState()
            }
            return
        }
        if (typeof st.awaySince !== "number") return
        var leftAt = st.awaySince
        root.timerState = Object.assign({}, st, { awaySince: null })
        if (!Coordinator.claim("back:" + leftAt, now, 3600)) return
        persistState()
        if (st.phase !== "overtime") return
        var all = Model.finish(st, root.settings, now)
        var honest = Model.finish(st, root.settings, now, leftAt)
        if (!all.loggedSession || !honest.loggedSession) return
        var welcome = Copy.getWelcomeBackNotification((now - leftAt) / 60, all.loggedSession.minutes, honest.loggedSession.minutes)
        // Keep the away time pending for the "Save until I left" button, and
        // count the reminders missed while away as handled: the welcome is the
        // one prompt on return, not followed by a catch-up critical reminder.
        var missed = Model.overtimeReminder(st, root.settings, now)
        root.timerState = Object.assign({}, root.timerState, { awaySince: leftAt },
            missed ? { overtimeReminderLevel: missed.level } : {})
        persistState()
        sendOvertimeCard(welcome)
        if (root.settings.chime !== false) playChime()
    }

    function todayIndex() {
        var d = new Date().getDay()
        return d === 0 ? 6 : d - 1
    }

    function isLogEmpty() {
        return !root.logEntries || root.logEntries.length === 0
    }

    function ensureTimerItemVisible(item) {
        if (!item || !timerScroll.visible || timerScroll.height <= 0) return
        var pos = item.mapToItem(timerSection, 0, 0)
        if (!pos) return
        var top = pos.y
        var bottom = top + item.height
        var contentH = Math.max(timerScroll.contentHeight, timerSection.implicitHeight)
        if (bottom < 0 || top > contentH) return
        var viewTop = timerScroll.contentY
        var viewBottom = viewTop + timerScroll.height
        if (top < viewTop) {
            timerScroll.contentY = Math.max(0, top)
        } else if (bottom > viewBottom) {
            var maxY = Math.max(0, contentH - timerScroll.height)
            timerScroll.contentY = Math.min(maxY, bottom - timerScroll.height)
        }
    }

    // Main layout
    ColumnLayout {
        id: contentColumn
        anchors.fill: parent
        spacing: 12

        // Header: title / phase context and settings gear toggle
        RowLayout {
            Layout.fillWidth: true

            // Back to the timer view — only while settings are open
            Rectangle {
                visible: root.settingsOpen
                width: 28
                height: 28
                radius: 14
                color: backMouse.containsMouse ? Commons.Color.muted : "transparent"
                opacity: backMouse.containsMouse ? 0.3 : 0.6

                Text {
                    anchors.centerIn: parent
                    text: "‹"
                    font.pixelSize: 18
                    font.bold: true
                    color: Commons.Color.foreground
                }

                MouseArea {
                    id: backMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.settingsOpen = false
                }
            }

            Item { visible: root.settingsOpen; width: 8 }

            Text {
                text: root.settingsOpen ? "Settings" : "Focus"
                font.pixelSize: 13
                font.bold: true
                color: Commons.Color.foreground
                Layout.alignment: Qt.AlignVCenter
            }

            Item { Layout.fillWidth: true }

            // Gear icon button — ⚙ opens settings; ✕ closes the panel
            Rectangle {
                width: 28
                height: 28
                radius: 14
                color: root.settingsOpen ? Commons.Color.accent : (gearMouse.containsMouse ? Commons.Color.muted : "transparent")
                opacity: root.settingsOpen ? 0.9 : (gearMouse.containsMouse ? 0.3 : 0.6)

                Text {
                    anchors.centerIn: parent
                    text: root.settingsOpen ? "✕" : "⚙"
                    font.pixelSize: 14
                    color: root.settingsOpen ? Commons.Color.background : Commons.Color.foreground
                }

                MouseArea {
                    id: gearMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        if (root.settingsOpen) root.close()
                        else root.settingsOpen = true
                    }
                }
            }
        }

        // Timer View (when settings are closed)
        Flickable {
            id: timerScroll
            objectName: "timerScroll"
            visible: !root.settingsOpen
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            implicitHeight: timerSection.implicitHeight
            contentWidth: width
            contentHeight: timerSection.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
            onHeightChanged: {
                var w = root.Window ? root.Window.window : null
                if (w && w.activeFocusItem) Qt.callLater(function() {
                    if (w && w.activeFocusItem) root.ensureTimerItemVisible(w.activeFocusItem)
                })
            }

        ColumnLayout {
            id: timerSection
            width: timerScroll.width
            spacing: 10

            // Phase label
            Text {
                text: root.getPhaseLabel()
                font.pixelSize: 13
                font.bold: true
                font.letterSpacing: 1
                color: root.getPhaseColor()
                opacity: 1.0
                Layout.alignment: Qt.AlignHCenter
            }

            // Countdown dominates: large type, the only live number
            Text {
                text: root.displayTime
                font.pixelSize: 64
                font.bold: true
                font.family: "DejaVu Sans Mono"
                color: root.getPhaseColor()
                opacity: 1.0
                Layout.alignment: Qt.AlignHCenter
            }

            // Compact centered control cluster
            RowLayout {
                Layout.alignment: Qt.AlignHCenter
                spacing: 12

                // Ghost skip button (plain text, hover background only)
                Rectangle {
                    visible: root.timerState && root.timerState.phase !== "idle"
                    implicitWidth: 64
                    implicitHeight: 34
                    radius: 6
                    color: skipMouse.containsMouse ? Qt.rgba(Qt.color(Commons.Color.muted).r, Qt.color(Commons.Color.muted).g, Qt.color(Commons.Color.muted).b, 0.15) : "transparent"

                    Text {
                        anchors.centerIn: parent
                        text: "Skip"
                        color: Commons.Color.foreground
                        font.pixelSize: 12
                    }

                    MouseArea {
                        id: skipMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.skipSession()
                    }
                }

                // Primary start/pause pill
                Rectangle {
                    implicitWidth: 110
                    implicitHeight: 36
                    radius: 18
                    color: Commons.Color.accent
                    opacity: startMouse.containsMouse ? 0.85 : 1.0

                    Text {
                        anchors.centerIn: parent
                        text: {
                            if (root.timerState.phase === "idle") return "Start Focus"
                            if (root.timerState.phase === "ready") return "Start Break"
                            if (root.timerState.phase === "overtime") return "Finish"
                            if (root.timerState.pausedAt !== null) return "Resume"
                            return root.settings.allowPause ? "Pause" : "Finish"
                        }
                        color: Commons.Color.background
                        font.pixelSize: 13
                        font.bold: true
                    }

                    MouseArea {
                        id: startMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.startOrPause()
                    }
                }

                // Small dim reset button (visible only when session is active)
                Rectangle {
                    visible: root.timerState && root.timerState.phase !== "idle"
                    implicitWidth: 54
                    implicitHeight: 34
                    radius: 6
                    color: resetMouse.containsMouse ? Qt.rgba(Qt.color(Commons.Color.muted).r, Qt.color(Commons.Color.muted).g, Qt.color(Commons.Color.muted).b, 0.15) : "transparent"

                    Text {
                        anchors.centerIn: parent
                        text: "Reset"
                        color: Commons.Color.muted
                        font.pixelSize: 11
                        opacity: resetMouse.containsMouse ? 0.9 : 0.6
                    }

                    MouseArea {
                        id: resetMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.resetSession()
                    }
                }
            }

            // Divider
            Rectangle {
                Layout.fillWidth: true
                height: 1
                color: Commons.Color.muted
                opacity: 0.15
                Layout.topMargin: 8
                Layout.bottomMargin: 8
            }

            // The chosen week-first layout uses actual saved time and exact
            // counts. The component owns selection and local-day refresh.
            WeeklyHistory {
                id: weeklyHistory
                Layout.fillWidth: true
                logEntries: root.logEntries
                logRecords: root.logRecords
                minLoggedMinutes: root.settings.minLoggedMinutes
                timerState: root.timerState
                foregroundColor: Commons.Color.foreground
                mutedColor: Commons.Color.muted
                accentColor: Commons.Color.accent
                errorColor: Commons.Color.urgent
                onEditRequested: (target, minutes, done) => root.editLoggedSession(target, minutes, done)
                onEnsureVisibleRequested: item => root.ensureTimerItemVisible(item)
            }
        }
        }

        // Settings Disclosure View (when settings are open)
        ScrollView {
            id: settingsScroll
            visible: root.settingsOpen
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

            ColumnLayout {
                id: settingsColumn
                width: settingsScroll.width
                spacing: 0

                // ---- Durations ----
                GroupHeader { text: "Durations"; Layout.topMargin: 4 }
                SettingRow {
                    label: "Focus"
                    helper: ""
                    Stepper {
                        suffix: "min"
                        minimum: 1
                        value: root.settings.focusMinutes
                        onEdited: (newValue) => root.updateSetting("focusMinutes", newValue)
                        onMinus: root.updateSetting("focusMinutes", Math.max(1, root.settings.focusMinutes - 5))
                        onPlus: root.updateSetting("focusMinutes", root.settings.focusMinutes + 5)
                    }
                }
                SettingRow {
                    label: "Short break"
                    helper: ""
                    Stepper {
                        suffix: "min"
                        minimum: 1
                        value: root.settings.shortBreakMinutes
                        onEdited: (newValue) => root.updateSetting("shortBreakMinutes", newValue)
                        onMinus: root.updateSetting("shortBreakMinutes", Math.max(1, root.settings.shortBreakMinutes - 1))
                        onPlus: root.updateSetting("shortBreakMinutes", root.settings.shortBreakMinutes + 1)
                    }
                }
                SettingRow {
                    label: "Long break"
                    helper: ""
                    Stepper {
                        suffix: "min"
                        minimum: 1
                        value: root.settings.longBreakMinutes
                        onEdited: (newValue) => root.updateSetting("longBreakMinutes", newValue)
                        onMinus: root.updateSetting("longBreakMinutes", Math.max(1, root.settings.longBreakMinutes - 5))
                        onPlus: root.updateSetting("longBreakMinutes", root.settings.longBreakMinutes + 5)
                    }
                }
                SettingRow {
                    id: everyRow
                    readonly property bool bySessions: root.settings.longBreakTriggerMode === "sessions"
                    label: "Long break every"
                    helper: "The count starts over each day."
                    Stepper {
                        suffix: everyRow.bySessions ? "sessions" : "min"
                        value: everyRow.bySessions ? root.settings.longBreakAfterSessions : root.settings.longBreakAfterMinutes
                        onEdited: (newValue) => everyRow.bySessions
                            ? root.updateSetting("longBreakAfterSessions", newValue)
                            : root.updateSetting("longBreakAfterMinutes", newValue)
                        onMinus: everyRow.bySessions
                            ? root.updateSetting("longBreakAfterSessions", Math.max(1, root.settings.longBreakAfterSessions - 1))
                            : root.updateSetting("longBreakAfterMinutes", Math.max(15, root.settings.longBreakAfterMinutes - 15))
                        onPlus: everyRow.bySessions
                            ? root.updateSetting("longBreakAfterSessions", root.settings.longBreakAfterSessions + 1)
                            : root.updateSetting("longBreakAfterMinutes", root.settings.longBreakAfterMinutes + 15)
                    }
                }
                RowLayout {
                    // Chips on their own row: the stepper + both chips on one
                    // line overflowed the card and clipped the last chip.
                    Layout.leftMargin: 16
                    Layout.bottomMargin: 8
                    Layout.fillWidth: true
                    Chip { label: "min"; active: !everyRow.bySessions; onPicked: root.updateSetting("longBreakTriggerMode", "minutes") }
                    Chip { Layout.leftMargin: 6; label: "sessions"; active: everyRow.bySessions; onPicked: root.updateSetting("longBreakTriggerMode", "sessions") }
                    Text {
                        Layout.leftMargin: 8
                        text: everyRow.bySessions ? "focus sessions" : "focus minutes"
                        color: Commons.Color.muted
                        font.pixelSize: 11
                    }
                    Item { Layout.fillWidth: true }
                }

                Divider {}

                // ---- When a break ends ----
                GroupHeader { text: "When a break ends" }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 34
                    Chip { Layout.leftMargin: 0; label: "Wait for me"; active: root.settings.breakEndMode === "wait"; onPicked: root.updateSetting("breakEndMode", "wait") }
                    Chip { label: "Start next session"; active: root.settings.breakEndMode === "auto"; onPicked: root.updateSetting("breakEndMode", "auto") }
                    Item { Layout.fillWidth: true }
                }

                Divider {}

                // ---- While focusing ----
                GroupHeader { text: "While focusing" }
                SettingRow {
                    label: "Allow pause"
                    helper: "Pick up where you left off. Paused time doesn't count."
                    ToggleSwitch { checked: root.settings.allowPause; onToggled: (st) => root.updateSetting("allowPause", st) }
                }
                SettingRow {
                    label: "Silence notifications"
                    helper: ""
                    ToggleSwitch { checked: root.settings.autoDnd; onToggled: (st) => root.updateSetting("autoDnd", st) }
                }

                Divider {}

                // ---- When focus time is up ----
                GroupHeader { text: "When focus time is up" }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 34
                    Repeater {
                        model: [
                            { v: "overtime", t: "Overtime" },
                            { v: "ready", t: "Stop" },
                            { v: "auto", t: "Auto break" }
                        ]
                        delegate: Chip {
                            Layout.leftMargin: index === 0 ? 0 : 6
                            label: modelData.t
                            active: root.settings.endOfFocus === modelData.v
                            onPicked: root.updateSetting("endOfFocus", modelData.v)
                        }
                    }
                    Item { Layout.fillWidth: true }
                }
                Text {
                    // Fixed height reserves the longest (2-line) explainer.
                    Layout.fillWidth: true
                    Layout.preferredHeight: Math.ceil(fm2.height * 2)
                    Layout.bottomMargin: 8
                    wrapMode: Text.WordWrap
                    maximumLineCount: 2
                    color: Commons.Color.muted
                    font.pixelSize: 11
                    verticalAlignment: Text.AlignTop
                    text: root.settings.endOfFocus === "overtime"
                        ? "The clock keeps running past 0:00 until you press Finish. Extra minutes count toward the session."
                        : root.settings.endOfFocus === "ready"
                            ? "The clock stops at 0:00 and the session is saved. Start your break when you're ready."
                            : "The session is saved and your break starts automatically."
                    TextMetrics { id: fm2; font.pixelSize: 11; text: "Ag" }
                }
                SettingRow {
                    visible: root.settings.endOfFocus === "overtime"
                    label: "Remind me during overtime"
                    helper: root.settings.overtimeReminderMinutes > 0
                        ? "Chime + notification every " + root.settings.overtimeReminderMinutes + " min of overtime, getting louder."
                        : "Chime + notification while overtime runs. 0 turns it off."
                    Stepper {
                        suffix: "min"
                        minimum: 0
                        value: root.settings.overtimeReminderMinutes
                        onEdited: (newValue) => root.updateSetting("overtimeReminderMinutes", newValue)
                        onMinus: root.updateSetting("overtimeReminderMinutes", Math.max(0, root.settings.overtimeReminderMinutes - 1))
                        onPlus: root.updateSetting("overtimeReminderMinutes", root.settings.overtimeReminderMinutes + 1)
                    }
                }
                SettingRow {
                    visible: root.settings.endOfFocus === "overtime"
                    label: "Glow and pulse in overtime"
                    helper: "The bar chip breathes faster as overtime grows, then the screen edges glow."
                    ToggleSwitch { checked: root.settings.ambientCues; onToggled: (st) => root.updateSetting("ambientCues", st) }
                }
                SettingRow {
                    label: "Play a sound"
                    helper: ""
                    ToggleSwitch { checked: root.settings.chime; onToggled: (st) => root.updateSetting("chime", st) }
                }
                SettingRow {
                    label: "Pause Spotify during breaks"
                    helper: ""
                    ToggleSwitch { checked: root.settings.pauseSpotifyOnFocusEnd; onToggled: (st) => root.updateSetting("pauseSpotifyOnFocusEnd", st) }
                }
                SettingRow {
                    label: "Show confetti"
                    helper: "A small celebration each time you finish a session."
                    Row {
                        spacing: 8
                        Chip {
                            label: "Preview"
                            enabled: root.settings.confetti
                            opacity: enabled ? 1.0 : 0.4
                            onPicked: root.celebrationRequested("preview-" + Date.now())
                        }
                        ToggleSwitch {
                            anchors.verticalCenter: parent.verticalCenter
                            checked: root.settings.confetti
                            onToggled: (st) => root.updateSetting("confetti", st)
                        }
                    }
                }

                Divider {}

                // ---- History ----
                GroupHeader { text: "History" }
                SettingRow {
                    label: "Don't count sessions under"
                    helper: "Excluded from totals and stats, but saved entries stay editable in Sessions."
                    Stepper {
                        suffix: "min"
                        minimum: 0
                        value: root.settings.minLoggedMinutes
                        onEdited: (newValue) => root.updateSetting("minLoggedMinutes", newValue)
                        onMinus: root.updateSetting("minLoggedMinutes", Math.max(0, root.settings.minLoggedMinutes - 1))
                        onPlus: root.updateSetting("minLoggedMinutes", root.settings.minLoggedMinutes + 1)
                    }
                }

                Divider {}

                // ---- Reminders ----
                GroupHeader { text: "Reminders" }
                SettingRow {
                    label: "Remind me to focus"
                    helper: "Get a nudge when you haven't started a session in a while."
                    ToggleSwitch { checked: root.settings.nudge; onToggled: (st) => root.updateSetting("nudge", st) }
                }
                SettingRow {
                    label: "Remind after"
                    helper: "Without a focus session."
                    visible: root.settings.nudge
                    Stepper {
                        suffix: "min"
                        minimum: 15
                        value: root.settings.nudgeGapMinutes
                        onEdited: (newValue) => root.updateSetting("nudgeGapMinutes", newValue)
                        onMinus: root.updateSetting("nudgeGapMinutes", Math.max(15, root.settings.nudgeGapMinutes - 15))
                        onPlus: root.updateSetting("nudgeGapMinutes", root.settings.nudgeGapMinutes + 15)
                    }
                }
                SettingRow {
                    label: "Pause Spotify with reminder"
                    helper: "Pause music when the focus suggestion appears."
                    visible: root.settings.nudge
                    ToggleSwitch { checked: root.settings.pauseSpotifyOnNudge; onToggled: (st) => root.updateSetting("pauseSpotifyOnNudge", st) }
                }
            }
        }
    }

}
