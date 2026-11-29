import QtQuick
import QtQuick.Layouts
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

BarWidget {
    id: root
    moduleName: "io.github.marcosconci1.omarchy-focus"

    // Sizing
    implicitWidth: chipRow.implicitWidth + 16
    implicitHeight: 28

    // Popup state — shape contract for the shell (open/close/toggle/opened).
    // The popup itself is a shell PopupCard so it renders in its own layer
    // surface below the bar instead of being clipped to the bar window.
    property bool popupOpen: false
    readonly property bool opened: popupOpen

    function open() { popupOpen = true }
    function close() { popupOpen = false }
    function toggle() { popupOpen = !popupOpen }
    function show() { root.open() }

    // State properties (synced from the panel content, or defaults)
    property var panelSettings: panelLoader.item ? panelLoader.item.settings : Model.DEFAULT_SETTINGS
    property var timerState: panelLoader.item ? panelLoader.item.timerState : Model.DEFAULT_STATE
    property int remainingSeconds: panelLoader.item ? panelLoader.item.remainingSeconds : 0
    property string displayTime: panelLoader.item ? panelLoader.item.displayTime : "00:00"

    // Ambient overtime cues (calm technology: periphery first). Stage 1 the
    // chip breathes slowly in the accent colour; 2 faster and urgent; 3 fast,
    // and the edges of this monitor glow. Snoozing or pausing calms it.
    readonly property int stage: panelLoader.item ? panelLoader.item.overtimeStage : 0
    readonly property int breathMs: stage >= 3 ? 450 : stage === 2 ? 800 : 1500
    property real glow: 0
    SequentialAnimation on glow {
        id: breathing
        running: root.stage > 0
        loops: Animation.Infinite
        NumberAnimation { to: 1; duration: root.breathMs; easing.type: Easing.InOutSine }
        NumberAnimation { to: 0.2; duration: root.breathMs; easing.type: Easing.InOutSine }
    }
    onStageChanged: if (stage === 0) glow = 0
    // Running animations keep their old durations; restart to breathe faster.
    onBreathMsChanged: if (breathing.running) breathing.restart()

    EdgeGlowOverlay {
        screen: panelCard.screen
        active: root.stage >= 3
        glowColor: Commons.Color.urgent
    }

    // Fallback timer to update countdown if panel is not loaded
    Timer {
        id: ticker
        interval: 1000
        running: !panelLoader.item
        repeat: true
        triggeredOnStart: true
        onTriggered: {
            root.remainingSeconds = Model.getRemainingSeconds(root.timerState)
            const isOvertime = root.timerState && root.timerState.phase === "overtime"
            root.displayTime = Model.formatTime(root.remainingSeconds, isOvertime)
        }
    }

    // Native glyphs from the same Nerd Font used by Omarchy's bar.
    // Play/pause match media controls; the mug matches Stay Awake.
    function getPhaseIcon() {
        if (!root.timerState) return "󰐊"
        if (typeof root.timerState.pausedAt === "number") return "󰏤"
        switch (root.timerState.phase) {
            case "focus": return "󰔛"
            case "shortBreak":
            case "longBreak":
            case "ready": return ""
            case "overtime": return "󰔟"
            default: return "󰐊"
        }
    }

    // Phase color resolution from Omarchy theme tokens via qs.Commons
    function getPhaseColor() {
        if (!root.timerState) {
            return Commons.Color.foreground
        }

        switch (root.timerState.phase) {
            case "focus":
                return Commons.Color.accent
            case "shortBreak":
            case "longBreak":
                return Commons.Color.muted
            case "overtime":
                return root.stage >= 2 ? Commons.Color.urgent : Commons.Color.accent
            case "ready":
                return Commons.Color.accent
            case "idle":
            default:
                return Commons.Color.foreground
        }
    }

    // Breathing tint behind the chip during overtime.
    Rectangle {
        anchors.fill: parent
        radius: 4
        color: root.getPhaseColor()
        opacity: root.stage > 0 ? root.glow * (root.stage >= 3 ? 0.45 : 0.3) : 0
        visible: opacity > 0
    }

    Rectangle {
        id: chipBackground
        anchors.fill: parent
        radius: 4
        color: (mouseArea.containsMouse || root.opened) ? Commons.Color.muted : "transparent"
        opacity: (mouseArea.containsMouse || root.opened) ? 0.15 : 1.0

        Behavior on color {
            ColorAnimation { duration: 150 }
        }
    }

    RowLayout {
        id: chipRow
        anchors.centerIn: parent
        spacing: 6

        // Phase icon: use the shell's optical alignment and icon-size tokens.
        OpticalGlyph {
            id: phaseIcon
            Layout.preferredWidth: Commons.Style.bar.iconCanvas
            Layout.preferredHeight: Commons.Style.bar.iconCanvas
            text: root.getPhaseIcon()
            fontFamily: root.bar ? root.bar.fontFamily : Commons.Style.font.family
            fontSize: Commons.Style.bar.iconFont
            paintedSize: Commons.Style.bar.iconSize
            color: root.getPhaseColor()
            opacity: (root.timerState && root.timerState.pausedAt !== null) ? 0.4 : 1.0
            scale: root.stage > 0 ? 1 + root.glow * 0.5 : 1
            Layout.alignment: Qt.AlignVCenter
        }

        // Timer label
        Text {
            id: timeText
            text: root.displayTime
            color: root.getPhaseColor()
            opacity: (root.timerState && root.timerState.pausedAt !== null) ? 0.5 : 1.0
            font.bold: true
            font.pixelSize: 13
            Layout.alignment: Qt.AlignVCenter
        }
    }

    MouseArea {
        id: mouseArea
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: {
            root.toggle()
        }
    }

    // Independent layer surface: closing the timer popup must not hide confetti.
    ConfettiOverlay {
        id: celebrationWindow
        screen: panelCard.screen
    }

    Connections {
        target: panelLoader.item
        function onCelebrationRequested(sessionKey) {
            celebrationWindow.celebrate(sessionKey)
        }
    }

    // Popup panel — shell-owned layer surface anchored under the chip.
    // IPC: the bar host registers the io.github.marcosconci1.omarchy-focus
    // target automatically for widgets exposing open/close/opened (see
    // shell.summon / shell.toggle) — no per-widget IpcHandler needed.
    // KeyboardPanel (not PopupCard): the settings view has text fields, and
    // xdg popups can never take keyboard focus. KeyboardPanel is the shell's
    // layer-shell panel with Exclusive-prime → OnDemand keyboard focus — a
    // drop-in for PopupCard's API.
    KeyboardPanel {
        id: panelCard
        anchorItem: root
        bar: root.bar
        owner: root
        open: root.popupOpen
        contentWidth: 350
        contentHeight: panelCard.fittedContentHeight(panelLoader.item ? panelLoader.item.implicitHeight : 0)

        Loader {
            id: panelLoader
            anchors.fill: parent
            source: "Panel.qml"
            onLoaded: {
                panelLoader.item.hostWidget = root
                panelLoader.item.settings = Model.normalizeSettings(root.settings)
            }
        }
    }

    // The shell re-injects settings (merged with manifest defaults) whenever
    // the bar layout entry changes — e.g. after the panel persists one.
    // Normalized here so every binding sees concrete values immediately.
    onSettingsChanged: if (panelLoader.item) panelLoader.item.settings = Model.normalizeSettings(settings)
}
