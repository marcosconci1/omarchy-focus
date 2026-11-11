import QtQuick
import Quickshell
import Quickshell.Wayland
import "vendor" as Confetti

// Own surface: the celebration must remain visible when the popup is closed.
// The empty input region and lack of keyboard focus keep it click-through.
PanelWindow {
    id: root
    color: "transparent"
    exclusionMode: ExclusionMode.Ignore
    anchors { top: true; bottom: true; left: true; right: true }
    mask: Region {}
    visible: celebrating

    WlrLayershell.namespace: "omarchy-focus-confetti"
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

    property bool celebrating: false
    property bool pendingBurst: false
    property string lastSessionKey: ""
    property string pendingRequestKey: ""
    signal celebrationStarted(string sessionKey)

    function celebrate(sessionKey) {
        if (!sessionKey || sessionKey === root.lastSessionKey) return
        if (sessionKey.indexOf("preview-") !== 0) root.lastSessionKey = sessionKey
        root.pendingRequestKey = sessionKey
        root.pendingBurst = true
        root.celebrating = true
        watchdog.restart()
        Qt.callLater(root.launch)
    }

    function finish() {
        root.pendingBurst = false
        root.celebrating = false
        watchdog.stop()
    }

    function launch() {
        if (!root.pendingBurst || !canvas.available || canvas.width <= 0 || canvas.height <= 0) return
        root.pendingBurst = false
        canvas.fire({ particleCount: 90, angle: 65, spread: 65,
            startVelocity: 26, origin: Qt.point(0.25, 0.75), ticks: 90 }, root.finish)
        canvas.fire({ particleCount: 90, angle: 115, spread: 65,
            startVelocity: 26, origin: Qt.point(0.75, 0.75), ticks: 90 })
        root.celebrationStarted(root.pendingRequestKey)
    }

    Confetti.ConfettiCanvas {
        id: canvas
        objectName: "focusConfettiCanvas"
        anchors.fill: parent
        shapes: ["square"]
        scalar: 1.3
        maxFps: 60
        // A layer surface gets its final size asynchronously after mapping.
        // Availability alone can arrive while the canvas still has zero size.
        onAvailableChanged: if (available) Qt.callLater(root.launch)
        onWidthChanged: Qt.callLater(root.launch)
        onHeightChanged: Qt.callLater(root.launch)
    }

    Timer {
        id: watchdog
        interval: 4500
        onTriggered: root.finish()
    }
}
