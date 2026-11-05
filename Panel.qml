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

    // Stepper value box currently being edited (see Stepper.commitEdit).
    // Committing on panel dismissal makes "click off" behave like Enter.
    property var activeEditor: null
    Connections {
        target: root.hostWidget
        function onPopupOpenChanged() {
            if (root.hostWidget && !root.hostWidget.popupOpen && root.activeEditor)
                root.activeEditor.commitEdit()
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
    property string displayTime: "00:00"
    property bool settingsOpen: false
    property var effectsState: Effects.DEFAULT_EFFECTS_STATE

    // Injected by BarWidget.qml along with hostWidget — the shell owns the
    // settings source of truth (manifest defaults + bar layout entry).
    property var hostWidget: null

    // Paths (HOME-based so the plugin is machine-portable; "~" literals are
    // never expanded by the QML engine)
    readonly property string stateFilePath: Quickshell.env("HOME") + "/.local/state/omarchy/omarchy-focus.json"
    readonly property string logFilePath: Quickshell.env("HOME") + "/.local/state/omarchy/omarchy-focus-log.jsonl"

    // Inline UI helpers
    component StepperButton: Rectangle {
        id: btn
        signal clicked()
        property alias text: label.text
        implicitWidth: 26
        implicitHeight: 26
        radius: 4
        color: btnMouse.containsMouse ? Commons.Color.muted : "transparent"
        opacity: btnMouse.containsMouse ? 0.35 : 0.15
        border.color: Commons.Color.muted
        border.width: 1

        Text {
            id: label
            anchors.centerIn: parent
            color: Commons.Color.foreground
            font.pixelSize: 15
            font.bold: true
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
        color: sw.checked ? Commons.Color.accent : Commons.Color.muted
        opacity: sw.checked ? 0.9 : 0.3

        Rectangle {
            width: 16
            height: 16
            radius: 8
            anchors.verticalCenter: parent.verticalCenter
            x: sw.checked ? (parent.width - width - 3) : 3
            color: Commons.Color.background

            Behavior on x {
                NumberAnimation { duration: 120 }
            }
        }

        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: {
                sw.toggled(!sw.checked)
            }
        }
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
            Layout.minimumWidth: 36
            Layout.preferredWidth: valueBox.editing ? 64 : Math.max(valueLabel.implicitWidth, 36)
            Layout.fillHeight: true

            Text {
                id: valueLabel
                anchors.centerIn: parent
                visible: !valueBox.editing
                text: stp.value + (stp.suffix !== "" ? " " + stp.suffix : "")
                color: stp.accentValue ? Commons.Color.accent : Commons.Color.foreground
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
                color: stp.accentValue ? Commons.Color.accent : Commons.Color.foreground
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
            root.updateClock()
        }
    }

    function updateClock() {
        var now = Math.floor(Date.now() / 1000)
        var tickRes = Model.tick(root.timerState, root.settings, now)
        if (tickRes.loggedSession) {
            recordLoggedSession(tickRes.loggedSession)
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
            if (Model.shouldNudge(root.timerState, root.settings, now, lastFocusTime, lastNudged)) {
                var updated = Object.assign({}, root.timerState)
                updated.lastNudgedAt = now
                root.timerState = updated
                persistState()
                sendNotification("omarchy-focus", Copy.getRandomNudgeLine())
                if (Effects.shouldPauseSpotifyOnNudge(root.settings)) {
                    root.pauseSpotify()
                }
            }
        }

        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
        var isOvertime = root.timerState && root.timerState.phase === "overtime"
        root.displayTime = Model.formatTime(root.remainingSeconds, isOvertime)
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
        if (!root.timerState) return Commons.Color.foreground
        switch (root.timerState.phase) {
            case "focus":
                return Commons.Color.accent
            case "shortBreak":
            case "longBreak":
                return Commons.Color.muted
            case "overtime":
                return Commons.Color.urgent
            case "ready":
                return Commons.Color.accent
            case "idle":
            default:
                return Commons.Color.foreground
        }
    }

    // Path resolution
    // File I/O
    function applyStateText(raw) {
        if (!raw) return
        try {
            var parsedState = JSON.parse(raw)
            if (parsedState) {
                root.timerState = Model.normalizeState(parsedState)
                if (parsedState.lastEffectKey) {
                    root.effectsState = {
                        lastHandledKey: parsedState.lastEffectKey,
                        dndActive: (parsedState.phase === "focus" || parsedState.phase === "overtime")
                    }
                }
                if (parsedState.lastFocusAt) {
                    root.timerState.lastFocusAt = parsedState.lastFocusAt
                }
                if (parsedState.lastNudgedAt) {
                    root.timerState.lastNudgedAt = parsedState.lastNudgedAt
                }
                updateClock()
            }
        } catch (e) {}
    }

    function applyLogText(raw) {
        var entries = []
        if (raw) {
            var lines = raw.split("\n")
            for (var i = 0; i < lines.length; i++) {
                var l = lines[i].trim()
                if (l.length > 0) {
                    try {
                        entries.push(JSON.parse(l))
                    } catch (err) {}
                }
            }
        }
        root.logText = raw || ""
        root.logEntries = entries
        root.heatmapCounts = Model.bucketHeatmap(entries, root.settings.minLoggedMinutes).counts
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

    function sendNotification(title, message) {
        var cleanTitle = Effects.sanitizeNotifyText(title || "omarchy-focus") || "omarchy-focus"
        var cleanMsg = Effects.sanitizeNotifyText(message || "")
        var safeTitle = cleanTitle.replace(/'/g, "'\\''")
        var safeMsg = cleanMsg.replace(/'/g, "'\\''")
        var cmd = "if command -v omarchy-notification-send >/dev/null 2>&1; then " +
                  "omarchy-notification-send '" + safeTitle + "' '" + safeMsg + "'; " +
                  "elif command -v notify-send >/dev/null 2>&1; then " +
                  "notify-send '" + safeTitle + "' '" + safeMsg + "'; " +
                  "fi"
        if (cleanMsg.length <= 80) {
            console.warn("[omarchy-focus] notify: enqueued (omarchy-notification-send|notify-send fallback) | title:", cleanTitle, "| message:", cleanMsg)
        } else {
            console.warn("[omarchy-focus] notify: enqueued (omarchy-notification-send|notify-send fallback) | title:", cleanTitle)
        }
        runShellCommand(cmd)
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

    function executeEffects(effRes) {
        if (!effRes) return

        // 1. DND on/off — via the shell's notifications service, the same
        // path the bar's Dnd indicator uses ("omarchy dnd on" is not a real
        // command, so shell-script fallbacks would silently do nothing).
        if (effRes.effects.dnd === true) {
            setSystemDnd(true)
        } else if (effRes.effects.dnd === false) {
            setSystemDnd(false)
        }

        // 2. Chime (freedesktop complete.oga path, exempt from being muted itself)
        if (effRes.effects.chime) {
            runShellCommand("if command -v mpv >/dev/null 2>&1; then mpv --really-quiet /usr/share/sounds/freedesktop/stereo/complete.oga & elif command -v paplay >/dev/null 2>&1; then paplay /usr/share/sounds/freedesktop/stereo/complete.oga & elif command -v pw-play >/dev/null 2>&1; then pw-play /usr/share/sounds/freedesktop/stereo/complete.oga & fi")
        }

        // 3. Spotify pause via MPRIS + fallback
        if (effRes.effects.pauseSpotify) {
            pauseSpotify()
        }
    }

    function transitionToState(newState, now) {
        var oldState = root.timerState
        var t = typeof now === "number" ? now : Math.floor(Date.now() / 1000)

        // If no change in phase or timestamps
        if (oldState &&
            oldState.phase === newState.phase &&
            oldState.startedAt === newState.startedAt &&
            oldState.endsAt === newState.endsAt &&
            oldState.overtimeSince === newState.overtimeSince &&
            oldState.pausedAt === newState.pausedAt) {
            return
        }

        // Pure effect decision logic
        var effRes = Effects.decideEffects(oldState, newState, root.settings, root.effectsState)
        root.effectsState = effRes.nextEffectsState

        // Execute side effects once
        if (effRes.wanted.length > 0 || effRes.restore.length > 0) {
            executeEffects(effRes)
        }

        // Confetti on reached-zero completed focus block
        if (root.settings.confetti && Effects.isFocusEndAtZero(oldState, newState)) {
            confettiOverlay.trigger()
        }

        // Notification on phase end
        if (Effects.isPhaseEnd(oldState ? oldState.phase : "idle", newState ? newState.phase : "idle")) {
            sendNotification("omarchy-focus", Copy.getRandomPhaseEndLine())
        }

        // Track lastFocusAt for nudge calculations
        var stateToSave = Object.assign({}, newState)
        if ((oldState && oldState.phase === "focus") || stateToSave.phase === "focus") {
            stateToSave.lastFocusAt = t
        }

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


    FileView {
        id: stateFile
        path: root.stateFilePath
        watchChanges: true
        atomicWrites: true
        printErrors: false
        onLoaded: root.applyStateText(text())
        onLoadFailed: {}
    }

    FileView {
        id: logFile
        path: root.logFilePath
        watchChanges: true
        printErrors: false
        onFileChanged: reload()
        onLoaded: root.applyLogText(text())
        onLoadFailed: root.applyLogText("")
    }

    function persistState() {
        try {
            stateFile.setText(JSON.stringify(root.timerState, null, 2))
        } catch (e) {
            console.warn("[omarchy-focus] persistState failed:", e)
        }
    }

    function recordLoggedSession(entry) {
        if (!entry) return
        var list = root.logEntries ? root.logEntries.slice() : []
        list.push(entry)
        root.logEntries = list
        var serialized = ""
        for (var i = 0; i < list.length; i++) {
            serialized += JSON.stringify(list[i]) + "\n"
        }
        root.logText = serialized
        logFile.setText(serialized)
        root.heatmapCounts = Model.bucketHeatmap(root.logEntries, root.settings.minLoggedMinutes).counts
    }

    function persistSettings() {
        // The shell owns shell.json: the merged settings are injected into
        // the widget (manifest defaults + bar layout entry) and writes go
        // back through bar.shell.updateEntryInline — same flow the
        // marketplace plugins use. shell.json's plugins is an ARRAY of
        // layout entries, so reading plugins["<id>"] never worked.
        var bar = root.hostWidget ? root.hostWidget.bar : null
        if (bar && bar.shell && typeof bar.shell.updateEntryInline === "function") {
            bar.shell.updateEntryInline("io.github.marcosconci.omarchy-focus", root.settings)
            return
        }
        // No bar shell reachable — settings remain session-local
        console.warn("[omarchy-focus] settings saved locally only (no bar shell)")
    }

    function updateSetting(key, val) {
        var newSettings = Object.assign({}, root.settings)
        newSettings[key] = val
        root.settings = Model.normalizeSettings(newSettings)
        persistSettings()
    }

    function loadStateAndConfig() {
        // FileViews load asynchronously; onLoaded callbacks apply each file.
        stateFile.reload()
        logFile.reload()
        updateClock()
    }

    Component.onCompleted: {
        loadStateAndConfig()
    }

    // Action handlers
    function startOrPause() {
        var now = Math.floor(Date.now() / 1000)
        var targetState = null
        if (root.timerState.phase === "idle") {
            targetState = Model.startFocus(root.timerState, root.settings, now)
        } else if (root.timerState.phase === "ready") {
            targetState = Model.startBreak(root.timerState, root.settings, now)
        } else if (root.timerState.phase === "overtime") {
            var res = Model.finish(root.timerState, root.settings, now)
            if (res.loggedSession) recordLoggedSession(res.loggedSession)
            targetState = res.state
        } else if (root.timerState.pausedAt !== null) {
            targetState = Model.resume(root.timerState, now)
        } else {
            if (root.settings.allowPause) {
                targetState = Model.pause(root.timerState, now, root.settings)
            }
        }
        if (targetState) {
            transitionToState(targetState, now)
        }
        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
        var isOvertime = root.timerState && root.timerState.phase === "overtime"
        root.displayTime = Model.formatTime(root.remainingSeconds, isOvertime)
    }

    function skipSession() {
        var now = Math.floor(Date.now() / 1000)
        var res = Model.skip(root.timerState, root.settings, now)
        if (res.loggedSession) recordLoggedSession(res.loggedSession)
        transitionToState(res.state, now)
        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
        var isOvertime = root.timerState && root.timerState.phase === "overtime"
        root.displayTime = Model.formatTime(root.remainingSeconds, isOvertime)
    }

    function resetSession() {
        var now = Math.floor(Date.now() / 1000)
        var res = Model.finish(root.timerState, root.settings, now)
        if (res.loggedSession) recordLoggedSession(res.loggedSession)
        transitionToState(res.state, now)
        root.remainingSeconds = Model.getRemainingSeconds(root.timerState, now)
        var isOvertime = root.timerState && root.timerState.phase === "overtime"
        root.displayTime = Model.formatTime(root.remainingSeconds, isOvertime)
    }

    function todayIndex() {
        var d = new Date().getDay()
        return d === 0 ? 6 : d - 1
    }

    function isLogEmpty() {
        return !root.logEntries || root.logEntries.length === 0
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
        ColumnLayout {
            id: timerSection
            visible: !root.settingsOpen
            Layout.fillWidth: true
            spacing: 10

            // Phase label
            Text {
                text: root.getPhaseLabel()
                font.pixelSize: 13
                font.bold: true
                font.letterSpacing: 1
                color: root.getPhaseColor()
                opacity: 0.85
                Layout.alignment: Qt.AlignHCenter
            }

            // Countdown dominates: large type, the only live number
            Text {
                text: root.displayTime
                font.pixelSize: 64
                font.bold: true
                font.family: "DejaVu Sans Mono"
                color: root.getPhaseColor()
                opacity: (root.timerState && root.timerState.pausedAt !== null) ? 0.6 : 1.0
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

            // Heatmap View: calendar grid, 7 day columns x 6 session slots
            ColumnLayout {
                id: heatmapSection
                Layout.fillWidth: true
                spacing: 6

                Item {
                    id: heatGrid
                    Layout.fillWidth: true
                    readonly property int gap: 6
                    readonly property real cell: Math.max(8, (width - 6 * gap) / 7)
                    implicitHeight: 16 + 6 * cell + 5 * gap

                    Repeater {
                        model: 7
                        delegate: Item {
                            id: dayCol
                            property int dayIdx: index
                            property int cnt: (root.heatmapCounts && root.heatmapCounts[index]) ? root.heatmapCounts[index] : 0
                            x: index * (heatGrid.cell + heatGrid.gap)
                            width: heatGrid.cell
                            height: heatGrid.height

                            Text {
                                width: parent.width
                                horizontalAlignment: Text.AlignHCenter
                                text: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][dayCol.dayIdx]
                                color: Commons.Color.muted
                                font.pixelSize: 10
                            }

                            Repeater {
                                model: 6
                                delegate: Rectangle {
                                    id: tile
                                    property int slot: index
                                    property bool filled: slot < dayCol.cnt
                                    property bool overflow: dayCol.cnt > 6 && slot === 5
                                    property bool running: filled && !overflow && slot === dayCol.cnt - 1
                                                           && dayCol.dayIdx === root.todayIndex()
                                                           && root.timerState && root.timerState.phase === "focus"
                                    x: 0
                                    y: 16 + slot * (heatGrid.cell + heatGrid.gap)
                                    width: heatGrid.cell
                                    height: heatGrid.cell
                                    radius: 3
                                    color: filled ? Commons.Color.accent : Commons.Color.muted
                                    opacity: filled ? (running ? 0.55 : 1.0) : 0.12

                                    Text {
                                        visible: tile.overflow
                                        anchors.centerIn: parent
                                        text: "+" + (dayCol.cnt - 5)
                                        font.pixelSize: 9
                                        color: Commons.Color.background
                                    }
                                }
                            }
                        }
                    }
                }

                // Dim line when log is empty
                Text {
                    visible: root.isLogEmpty()
                    text: Copy.EMPTY_HEATMAP_LINE
                    color: Commons.Color.muted
                    opacity: 0.6
                    font.pixelSize: 11
                    horizontalAlignment: Text.AlignHCenter
                    Layout.fillWidth: true
                    Layout.topMargin: 4
                }

                // Legend line
                Text {
                    visible: !root.isLogEmpty()
                    text: "each block = one session"
                    color: Commons.Color.muted
                    font.pixelSize: 10
                    opacity: 0.8
                    horizontalAlignment: Text.AlignHCenter
                    Layout.fillWidth: true
                    Layout.topMargin: 2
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
                Text { text: "Durations"; color: Commons.Color.foreground; font.pixelSize: 14; font.bold: true; Layout.topMargin: 4; Layout.bottomMargin: 14 }

                RowLayout {
                    Layout.fillWidth: true
                    Layout.bottomMargin: 8
                    spacing: 8
                    Repeater {
                        model: [
                            { cap: "Focus", key: "focusMinutes", step: 5 },
                            { cap: "Short", key: "shortBreakMinutes", step: 1 },
                            { cap: "Long", key: "longBreakMinutes", step: 5 }
                        ]
                        delegate: ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Text { text: modelData.cap; color: Commons.Color.muted; font.pixelSize: 11 }
                            Stepper {
                                value: root.settings[modelData.key]
                                onEdited: (newValue) => root.updateSetting(modelData.key, newValue)
                                onMinus: root.updateSetting(modelData.key, Math.max(1, root.settings[modelData.key] - modelData.step))
                                onPlus: root.updateSetting(modelData.key, root.settings[modelData.key] + modelData.step)
                            }
                        }
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Long break after"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    Chip { label: "Sessions"; active: root.settings.longBreakTriggerMode === "sessions"; onPicked: root.updateSetting("longBreakTriggerMode", "sessions") }
                    Chip { label: "Minutes"; active: root.settings.longBreakTriggerMode === "minutes"; onPicked: root.updateSetting("longBreakTriggerMode", "minutes") }
                }

                RowLayout {
                    id: everyRow
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Layout.leftMargin: 16
                    readonly property bool bySessions: root.settings.longBreakTriggerMode === "sessions"
                    Text { text: "every"; color: Commons.Color.muted; font.pixelSize: 13; Layout.fillWidth: true }
                    Stepper {
                        accentValue: true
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

                Divider {}

                // ---- Behavior ----
                Text { text: "Behavior"; color: Commons.Color.foreground; font.pixelSize: 14; font.bold: true; Layout.bottomMargin: 8 }

                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "When focus ends"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    Repeater {
                        model: ["overtime", "ready", "auto"]
                        delegate: Chip {
                            label: modelData
                            active: root.settings.endOfFocus === modelData
                            onPicked: root.updateSetting("endOfFocus", modelData)
                        }
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Allow pause"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    ToggleSwitch { checked: root.settings.allowPause; onToggled: (st) => root.updateSetting("allowPause", st) }
                }

                Divider {}

                // ---- Feedback ----
                Text { text: "Feedback"; color: Commons.Color.foreground; font.pixelSize: 14; font.bold: true; Layout.bottomMargin: 8 }

                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Silence notifications (DND)"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    ToggleSwitch { checked: root.settings.autoDnd; onToggled: (st) => root.updateSetting("autoDnd", st) }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Pause Spotify at end"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    ToggleSwitch { checked: root.settings.pauseSpotifyOnFocusEnd; onToggled: (st) => root.updateSetting("pauseSpotifyOnFocusEnd", st) }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Chime at phase end"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    ToggleSwitch { checked: root.settings.chime; onToggled: (st) => root.updateSetting("chime", st) }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Confetti"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    ToggleSwitch { checked: root.settings.confetti; onToggled: (st) => root.updateSetting("confetti", st) }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Remind me to focus"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    ToggleSwitch { checked: root.settings.nudge; onToggled: (st) => root.updateSetting("nudge", st) }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Layout.leftMargin: 16
                    opacity: root.settings.nudge ? 1.0 : 0.4
                    Text { text: "after"; color: Commons.Color.muted; font.pixelSize: 13; Layout.fillWidth: true }
                    Stepper {
                        suffix: "min"
                        minimum: 15
                        value: root.settings.nudgeGapMinutes
                        onEdited: (newValue) => root.updateSetting("nudgeGapMinutes", newValue)
                        onMinus: root.updateSetting("nudgeGapMinutes", Math.max(15, root.settings.nudgeGapMinutes - 15))
                        onPlus: root.updateSetting("nudgeGapMinutes", root.settings.nudgeGapMinutes + 15)
                    }
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Text { text: "Ignore sessions under"; color: Commons.Color.foreground; font.pixelSize: 13; Layout.fillWidth: true }
                    Stepper {
                        suffix: "min"
                        minimum: 0
                        value: root.settings.minLoggedMinutes
                        onEdited: (newValue) => root.updateSetting("minLoggedMinutes", newValue)
                        onMinus: root.updateSetting("minLoggedMinutes", Math.max(0, root.settings.minLoggedMinutes - 1))
                        onPlus: root.updateSetting("minLoggedMinutes", root.settings.minLoggedMinutes + 1)
                    }
                }
            }
        }
    }

    // Confetti Celebratory Overlay (light & calm, under 2 seconds)
    Item {
        id: confettiOverlay
        anchors.fill: parent
        visible: opacity > 0
        opacity: 0
        z: 999
        clip: true
        enabled: false

        function trigger() {
            for (var i = 0; i < confettiRepeater.count; i++) {
                var item = confettiRepeater.itemAt(i)
                if (item) item.resetAndStart()
            }
            fadeAnim.restart()
        }

        NumberAnimation {
            id: fadeAnim
            target: confettiOverlay
            property: "opacity"
            from: 1.0
            to: 0.0
            duration: 1600
            easing.type: Easing.InQuad
        }

        Repeater {
            id: confettiRepeater
            model: 20
            delegate: Rectangle {
                id: piece
                width: (index % 3 === 0) ? 6 : 8
                height: (index % 2 === 0) ? 6 : 10
                radius: (index % 4 === 0) ? 3 : 1
                color: {
                    var colors = [Commons.Color.accent, Commons.Color.foreground, Commons.Color.muted, "#e0af68", "#7aa2f7", "#9ece6a"]
                    return colors[index % colors.length]
                }
                opacity: 0.85

                property real startX: 20 + ((index * 37) % 310)
                property real startY: -10 - ((index * 13) % 40)
                property real endX: startX + (((index % 2 === 0) ? 1 : -1) * (15 + (index * 7) % 30))
                property real endY: 200 + (index * 17) % 150

                x: startX
                y: startY
                rotation: (index * 45) % 360

                function resetAndStart() {
                    piece.x = piece.startX
                    piece.y = piece.startY
                    piece.rotation = (index * 45) % 360
                    fallAnim.restart()
                }

                ParallelAnimation {
                    id: fallAnim
                    NumberAnimation {
                        target: piece
                        property: "y"
                        from: piece.startY
                        to: piece.endY
                        duration: 1200 + (index * 25) % 350
                        easing.type: Easing.OutCubic
                    }
                    NumberAnimation {
                        target: piece
                        property: "x"
                        from: piece.startX
                        to: piece.endX
                        duration: 1200 + (index * 25) % 350
                    }
                    NumberAnimation {
                        target: piece
                        property: "rotation"
                        from: piece.rotation
                        to: piece.rotation + 180 + (index * 40)
                        duration: 1400
                    }
                }
            }
        }
    }
}
