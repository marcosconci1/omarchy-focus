import QtQuick
import Quickshell
import Quickshell.Wayland

// A soft breathing glow along the screen edges for long overtime. Peripheral
// on purpose: it is noticed without being looked at, never takes clicks or
// keyboard focus (empty input mask), and fades out when no longer active.
PanelWindow {
    id: root
    color: "transparent"
    exclusionMode: ExclusionMode.Ignore
    anchors { top: true; bottom: true; left: true; right: true }
    mask: Region {}
    visible: root.active || edges.opacity > 0.01

    WlrLayershell.namespace: "omarchy-focus-edge-glow"
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

    property bool active: false
    property color glowColor: "#ff5555"
    property int thickness: 26
    property int breathMs: 1400

    Component.onCompleted: if (active) breathing.start()
    onActiveChanged: {
        if (active) {
            fadeOut.stop()
            breathing.restart()
        } else {
            breathing.stop()
            fadeOut.restart()
        }
    }

    Item {
        id: edges
        anchors.fill: parent
        opacity: 0

        Rectangle {
            anchors { top: parent.top; left: parent.left; right: parent.right }
            height: root.thickness
            gradient: Gradient {
                GradientStop { position: 0.0; color: root.glowColor }
                GradientStop { position: 1.0; color: "transparent" }
            }
        }
        Rectangle {
            anchors { bottom: parent.bottom; left: parent.left; right: parent.right }
            height: root.thickness
            gradient: Gradient {
                GradientStop { position: 0.0; color: "transparent" }
                GradientStop { position: 1.0; color: root.glowColor }
            }
        }
        Rectangle {
            anchors { top: parent.top; bottom: parent.bottom; left: parent.left }
            width: root.thickness
            gradient: Gradient {
                orientation: Gradient.Horizontal
                GradientStop { position: 0.0; color: root.glowColor }
                GradientStop { position: 1.0; color: "transparent" }
            }
        }
        Rectangle {
            anchors { top: parent.top; bottom: parent.bottom; right: parent.right }
            width: root.thickness
            gradient: Gradient {
                orientation: Gradient.Horizontal
                GradientStop { position: 0.0; color: "transparent" }
                GradientStop { position: 1.0; color: root.glowColor }
            }
        }
    }

    SequentialAnimation {
        id: breathing
        loops: Animation.Infinite
        NumberAnimation { target: edges; property: "opacity"; to: 0.85; duration: root.breathMs; easing.type: Easing.InOutSine }
        NumberAnimation { target: edges; property: "opacity"; to: 0.3; duration: root.breathMs; easing.type: Easing.InOutSine }
    }

    NumberAnimation {
        id: fadeOut
        target: edges
        property: "opacity"
        to: 0
        duration: 600
        easing.type: Easing.OutQuad
    }
}
