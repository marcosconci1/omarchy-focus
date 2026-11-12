import QtQuick
import QtQuick.Layouts
import QtQuick.Controls
import "Model.js" as Model
import "copy.js" as Copy

// Compact, current-week history. Logs remain the source of truth: no goal,
// session-length assumption, count cap, or fabricated in-progress session.
FocusScope {
    id: root
    implicitWidth: 350
    implicitHeight: layout.implicitHeight

    property var logEntries: []
    property real minLoggedMinutes: 5
    property var timerState: ({ phase: "idle", pausedAt: null })
    property color foregroundColor: "#dedede"
    property color mutedColor: "#888888"
    property color accentColor: "#aaaaaa"
    property bool clockEnabled: true
    property real calendarNow: Date.now() / 1000
    readonly property var summary: Model.weeklySummary(root.logEntries, root.minLoggedMinutes, root.calendarNow)
    readonly property real weekStart: root.summary.weekStart
    property int selectedDay: root.summary.todayIndex
    readonly property var selected: root.summary.days[Math.max(0, Math.min(6, root.selectedDay))]
    readonly property var months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    // Recompute only at a civil-date boundary, on a log change, or on a
    // threshold edit. A timer spanning midnight needs no restart or file write.
    Timer {
        interval: 1000
        running: root.clockEnabled
        repeat: true
        onTriggered: {
            var now = Date.now() / 1000
            var a = new Date(now * 1000)
            var b = new Date(root.calendarNow * 1000)
            if (a.getFullYear() !== b.getFullYear() || a.getMonth() !== b.getMonth() || a.getDate() !== b.getDate())
                root.calendarNow = now
        }
    }
    onWeekStartChanged: {
        var ownedFocus = root.activeFocus
        root.selectedDay = root.summary.todayIndex
        // Delegates may become disabled during Sunday-to-Monday rollover.
        // Keep keyboard ownership inside the chart, never steal it from a
        // settings field or another control that already owns focus.
        if (ownedFocus) Qt.callLater(function() {
            if (root.activeFocus) root.selectDay(root.selectedDay)
        })
    }

    function selectDay(index) {
        root.selectedDay = Math.max(0, Math.min(root.summary.todayIndex, index))
        var item = dayRepeater.itemAt(root.selectedDay)
        if (item) item.forceActiveFocus()
    }

    function dateLabel(day) {
        return day.label + ", " + root.months[day.monthIndex] + " " + day.dayOfMonth
    }

    function weekLabel() {
        var first = root.summary.days[0]
        var last = root.summary.days[6]
        return root.months[first.monthIndex] + " " + first.dayOfMonth + "–"
            + (first.monthIndex !== last.monthIndex ? root.months[last.monthIndex] + " " : "") + last.dayOfMonth
    }

    ColumnLayout {
        id: layout
        width: parent.width
        spacing: 14

        RowLayout {
            Layout.fillWidth: true
            Text {
                text: "This week"
                color: root.foregroundColor
                font.pixelSize: 13
                font.bold: true
            }
            Item { Layout.fillWidth: true }
            Text {
                objectName: "weeklyPeriod"
                text: root.weekLabel()
                color: root.mutedColor
                font.pixelSize: 10
            }
        }

        Row {
            spacing: 24
            Column {
                spacing: 2
                Text {
                    objectName: "weeklyTotalMinutes"
                    text: Copy.formatDuration(root.summary.totalMinutes)
                    color: root.foregroundColor
                    font.pixelSize: 23
                    font.bold: true
                }
                Text { text: "focused"; color: root.mutedColor; font.pixelSize: 10 }
            }
            Column {
                spacing: 2
                Text {
                    objectName: "weeklyTotalSessions"
                    text: String(root.summary.totalSessions)
                    color: root.foregroundColor
                    font.pixelSize: 23
                    font.bold: true
                }
                Text { text: "saved sessions"; color: root.mutedColor; font.pixelSize: 10 }
            }
        }

        Item {
            id: chart
            Layout.fillWidth: true
            implicitHeight: 154
            readonly property int gap: 9
            readonly property real cell: Math.max(1, (width - 6 * gap) / 7)
            readonly property real plotHeight: 108

            Rectangle {
                y: chart.plotHeight
                width: parent.width
                height: 1
                color: root.mutedColor
                opacity: 0.25
            }

            Repeater {
                id: dayRepeater
                model: 7
                delegate: FocusScope {
                    id: dayCol
                    objectName: "weeklyDay" + index
                    required property int index
                    readonly property var day: root.summary.days[index]
                    readonly property bool future: day.isFuture
                    readonly property bool chosen: root.selectedDay === index
                    readonly property bool active: index === root.summary.todayIndex
                        && root.timerState && (root.timerState.phase === "focus" || root.timerState.phase === "overtime")
                        && root.timerState.pausedAt === null
                    readonly property real barHeight: future ? 0 : day.count > 0
                        ? Math.max(3, chart.plotHeight * day.count / root.summary.maxCount) : 2
                    x: index * (chart.cell + chart.gap)
                    width: chart.cell
                    height: chart.height
                    activeFocusOnTab: true
                    enabled: !future
                    onActiveFocusChanged: {
                        if (activeFocus && !future) root.selectedDay = index
                    }
                    Accessible.role: Accessible.Button
                    Accessible.name: root.dateLabel(day) + ", " + day.count + " sessions, " + Copy.formatDuration(day.minutes)
                    Accessible.onPressAction: root.selectDay(index)

                    Keys.onPressed: event => {
                        if (event.modifiers !== Qt.NoModifier) return
                        if (event.key === Qt.Key_Left || event.key === Qt.Key_H) root.selectDay(index - 1)
                        else if (event.key === Qt.Key_Right || event.key === Qt.Key_L) root.selectDay(index + 1)
                        else if (event.key === Qt.Key_Home) root.selectDay(0)
                        else if (event.key === Qt.Key_End) root.selectDay(root.summary.todayIndex)
                        else return
                        event.accepted = true
                    }

                    Rectangle {
                        id: bar
                        objectName: "weeklyBar"
                        y: chart.plotHeight - height
                        width: parent.width
                        height: dayCol.barHeight
                        radius: 4
                        color: root.accentColor
                        opacity: dayCol.chosen || dayMouse.containsMouse ? 1 : 0.78
                        visible: !dayCol.future && dayCol.day.count > 0
                    }
                    Rectangle {
                        x: -3
                        y: bar.y - 3
                        width: parent.width + 6
                        height: bar.height + 6
                        radius: 6
                        color: "transparent"
                        border.width: 1
                        border.color: root.foregroundColor
                        visible: dayCol.chosen && !dayCol.future
                    }
                    Text {
                        objectName: "weeklyCount"
                        y: 115
                        width: parent.width
                        horizontalAlignment: Text.AlignHCenter
                        text: dayCol.future ? "—" : String(dayCol.day.count)
                        color: dayCol.future ? root.mutedColor : root.foregroundColor
                        font.pixelSize: 11
                        font.bold: true
                    }
                    Text {
                        y: 134
                        width: parent.width
                        horizontalAlignment: Text.AlignHCenter
                        text: dayCol.day.label
                        color: dayCol.chosen || dayCol.active ? root.foregroundColor : root.mutedColor
                        font.pixelSize: 10
                    }
                    Rectangle {
                        width: 3
                        height: 3
                        radius: 2
                        x: (parent.width - width) / 2
                        y: 149
                        color: root.accentColor
                        visible: dayCol.active
                    }
                    MouseArea {
                        id: dayMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: root.selectDay(dayCol.index)
                    }
                    ToolTip.visible: dayMouse.containsMouse && !dayCol.future
                    ToolTip.delay: 450
                    ToolTip.text: root.dateLabel(dayCol.day) + " · " + dayCol.day.count
                        + (dayCol.day.count === 1 ? " session · " : " sessions · ") + Copy.formatDuration(dayCol.day.minutes)
                }
            }
        }

        Rectangle {
            Layout.fillWidth: true
            height: 1
            color: root.mutedColor
            opacity: 0.25
        }

        Column {
            Layout.fillWidth: true
            spacing: 4
            Text {
                objectName: "weeklyDetail"
                width: parent.width
                text: root.dateLabel(root.selected) + " · " + root.selected.count
                    + (root.selected.count === 1 ? " session · " : " sessions · ") + Copy.formatDuration(root.selected.minutes)
                color: root.foregroundColor
                font.pixelSize: 11
                font.bold: true
                wrapMode: Text.Wrap
            }
            Text {
                width: parent.width
                text: root.selectedDay === root.summary.todayIndex && root.timerState && (root.timerState.phase === "focus" || root.timerState.phase === "overtime")
                    ? "Focus in progress · counted when saved"
                    : root.selected.count > 0 ? "Saved focus time · select another day" : "No saved focus sessions on this day"
                color: root.mutedColor
                font.pixelSize: 10
                wrapMode: Text.Wrap
            }
        }
    }
}
