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
    property var logRecords: []
    property real minLoggedMinutes: 5
    property var timerState: ({ phase: "idle", pausedAt: null })
    property color foregroundColor: "#dedede"
    property color mutedColor: "#888888"
    property color accentColor: "#aaaaaa"
    property color errorColor: "#e06c75"
    property bool clockEnabled: true
    property real calendarNow: Date.now() / 1000
    readonly property var summary: Model.weeklySummary(root.logEntries, root.minLoggedMinutes, root.calendarNow)
    readonly property var daySessionsMap: Model.weeklyDaySessions(
        root.logRecords && root.logRecords.length > 0 ? root.logRecords : root.logEntries,
        root.minLoggedMinutes,
        root.calendarNow
    )
    readonly property real weekStart: root.summary.weekStart
    property int selectedDay: root.summary.todayIndex
    readonly property var selected: root.summary.days[Math.max(0, Math.min(6, root.selectedDay))]
    readonly property var selectedSessions: root.daySessionsMap[Math.max(0, Math.min(6, root.selectedDay))] || []
    readonly property var months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    property bool sessionsExpanded: false
    property int editingLineIndex: -1
    property string editingRawLine: ""
    property string editDraft: ""
    property string editError: ""
    onEditErrorChanged: {
        if (root.editingLineIndex >= 0 && root.editError !== "") {
            Qt.callLater(root.ensureActiveRowVisible)
        }
    }
    property var editSessionsSnapshot: null
    signal editRequested(var target, var minutes, var done)
    signal ensureVisibleRequested(var item)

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
        root.discardEdit(false)
        root.selectedDay = root.summary.todayIndex
        // Delegates may become disabled during Sunday-to-Monday rollover.
        // Keep keyboard ownership inside the chart, never steal it from a
        // settings field or another control that already owns focus.
        if (ownedFocus) Qt.callLater(function() {
            if (root.activeFocus) root.selectDay(root.selectedDay)
        })
    }

    onSelectedDayChanged: root.discardEdit(false)

    function selectDay(index) {
        root.selectedDay = Math.max(0, Math.min(root.summary.todayIndex, index))
        var item = dayRepeater.itemAt(root.selectedDay)
        if (item) item.forceActiveFocus()
    }

    function toggleSessions() {
        if (root.selectedSessions.length === 0) {
            root.sessionsExpanded = false
            root.discardEdit(false)
            return
        }
        root.sessionsExpanded = !root.sessionsExpanded
        if (!root.sessionsExpanded) root.discardEdit(false)
        else Qt.callLater(function() { root.ensureVisibleRequested(sessionsList) })
    }

    component ActionButton: FocusScope {
        id: btn
        property string text: ""
        property bool emphasized: false
        property bool mutedText: false
        property bool escapeCancels: false
        property string accessibleName: text
        signal activated()
        signal cancelled()
        implicitWidth: btnLabel.implicitWidth + (emphasized ? 12 : 10)
        implicitHeight: 22
        Accessible.role: Accessible.Button
        Accessible.name: accessibleName
        Accessible.onPressAction: btn.activated()
        Keys.onPressed: event => {
            if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
                btn.activated()
                event.accepted = true
            } else if (btn.escapeCancels && event.key === Qt.Key_Escape) {
                btn.cancelled()
                event.accepted = true
            }
        }
        Rectangle {
            anchors.fill: parent
            radius: 4
            color: btn.emphasized
                ? root.accentColor
                : (btnMouse.containsMouse || btn.activeFocus
                    ? Qt.rgba(root.mutedColor.r, root.mutedColor.g, root.mutedColor.b, 0.24)
                    : "transparent")
            opacity: btn.emphasized ? (btnMouse.containsMouse || btn.activeFocus ? 1.0 : 0.88) : 1.0
            border.width: !btn.emphasized && btn.activeFocus ? 1 : 0
            border.color: root.accentColor
        }
        Text {
            id: btnLabel
            anchors.centerIn: parent
            text: btn.text
            color: btn.emphasized ? "#111111" : (btn.mutedText ? root.mutedColor : root.foregroundColor)
            font.pixelSize: 10
            font.bold: btn.emphasized || !btn.mutedText
        }
        MouseArea {
            id: btnMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: btn.activated()
        }
    }

    function ensureRowVisible(rowItem) {
        if (!rowItem || !sessionsList.visible || sessionsList.height <= 0) return
        if (typeof rowItem.forceRowLayout === "function") rowItem.forceRowLayout()
        if (typeof sessionsColumn.forceLayout === "function") sessionsColumn.forceLayout()
        var top = rowItem.y
        var bottom = rowItem.y + rowItem.height
        var viewTop = sessionsList.contentY
        var viewBottom = viewTop + sessionsList.height
        if (top < viewTop) {
            sessionsList.contentY = Math.max(0, top)
        } else if (bottom > viewBottom) {
            var maxY = Math.max(0, Math.max(sessionsList.contentHeight, sessionsColumn.implicitHeight) - sessionsList.height)
            sessionsList.contentY = Math.min(maxY, bottom - sessionsList.height)
        }
        root.ensureVisibleRequested(rowItem)
    }

    function ensureActiveRowVisible() {
        if (root.editingLineIndex < 0) return
        for (var i = 0; i < sessionRepeater.count; i++) {
            var row = sessionRepeater.itemAt(i)
            if (row && row.sessionLineIndex === root.editingLineIndex) {
                root.ensureRowVisible(row)
                return
            }
        }
    }

    function focusMinutesInput() {
        if (typeof sessionsColumn.forceLayout === "function") sessionsColumn.forceLayout()
        for (var i = 0; i < sessionRepeater.count; i++) {
            var row = sessionRepeater.itemAt(i)
            if (row && row.sessionLineIndex === root.editingLineIndex && row.minutesInputItem) {
                row.minutesInputItem.text = root.editDraft
                row.minutesInputItem.forceActiveFocus()
                row.minutesInputItem.selectAll()
                root.ensureRowVisible(row)
                Qt.callLater(root.ensureActiveRowVisible)
                return
            }
        }
    }

    function focusRowEditButton(lineIndex) {
        if (typeof sessionsColumn.forceLayout === "function") sessionsColumn.forceLayout()
        for (var i = 0; i < sessionRepeater.count; i++) {
            var row = sessionRepeater.itemAt(i)
            if (row && row.sessionLineIndex === lineIndex && row.editButtonItem) {
                row.editButtonItem.forceActiveFocus()
                root.ensureRowVisible(row)
                Qt.callLater(function() {
                    if (row && row.editButtonItem && row.editButtonItem.activeFocus) {
                        root.ensureRowVisible(row)
                    }
                })
                return
            }
        }
    }

    function beginEdit(session) {
        if (!session) return
        root.sessionsExpanded = true
        root.editSessionsSnapshot = root.selectedSessions.slice()
        root.editingLineIndex = session.lineIndex
        root.editingRawLine = session.rawLine
        root.editDraft = String(session.minutes)
        root.editError = ""
        Qt.callLater(function() { root.focusMinutesInput() })
    }

    function discardEdit(restoreFocus) {
        var prevLine = root.editingLineIndex
        root.editingLineIndex = -1
        root.editingRawLine = ""
        root.editDraft = ""
        root.editError = ""
        root.editSessionsSnapshot = null
        if (restoreFocus && prevLine >= 0) {
            Qt.callLater(function() { root.focusRowEditButton(prevLine) })
        }
    }

    function submitEdit() {
        if (root.editingLineIndex < 0) return
        var parsed = Model.parseDurationInput(root.editDraft)
        if (!parsed.ok) {
            root.editError = parsed.message
            return
        }
        root.editError = ""
        var target = { lineIndex: root.editingLineIndex, rawLine: root.editingRawLine }
        root.editRequested(target, parsed.minutes, function(outcome) {
            if (outcome && outcome.ok) {
                var lineIdx = typeof outcome.lineIndex === "number" ? outcome.lineIndex : target.lineIndex
                root.editingLineIndex = -1
                root.editingRawLine = ""
                root.editDraft = ""
                root.editError = ""
                root.editSessionsSnapshot = null
                Qt.callLater(function() { root.focusRowEditButton(lineIdx) })
            } else {
                root.editError = (outcome && outcome.message) ? outcome.message : "Could not save changes."
            }
        })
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
        anchors.fill: parent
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
            RowLayout {
                width: parent.width
                spacing: 8
                Text {
                    Layout.fillWidth: true
                    text: root.selectedDay === root.summary.todayIndex && root.timerState && (root.timerState.phase === "focus" || root.timerState.phase === "overtime")
                        ? "Focus in progress · counted when saved"
                        : root.selected.count > 0
                            ? "Saved focus time · select another day"
                            : root.selectedSessions.length > 0
                                ? "No counted sessions · all under " + root.minLoggedMinutes + "m min"
                                : "No saved focus sessions on this day"
                    color: root.mutedColor
                    font.pixelSize: 10
                    wrapMode: Text.Wrap
                }
                ActionButton {
                    id: sessionsToggle
                    objectName: "sessionsToggle"
                    visible: root.selectedSessions.length > 0
                    enabled: visible
                    activeFocusOnTab: visible
                    implicitHeight: 20
                    text: (root.sessionsExpanded ? "▾ " : "▸ ") + "Sessions (" + root.selectedSessions.length + ")"
                    accessibleName: (root.sessionsExpanded ? "Hide " : "Show ") + "Sessions (" + root.selectedSessions.length + ")"
                    onActiveFocusChanged: if (activeFocus) root.ensureVisibleRequested(sessionsToggle)
                    onActivated: {
                        sessionsToggle.forceActiveFocus()
                        root.toggleSessions()
                    }
                }
            }
        }

        Flickable {
            id: sessionsList
            objectName: "sessionsList"
            visible: root.sessionsExpanded && root.selectedSessions.length > 0
            Layout.fillWidth: true
            Layout.preferredHeight: visible ? Math.min(180, sessionsColumn.implicitHeight) : 0
            Layout.maximumHeight: visible ? Math.min(180, sessionsColumn.implicitHeight) : 0
            contentWidth: width
            contentHeight: sessionsColumn.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

            Column {
                id: sessionsColumn
                width: sessionsList.width
                spacing: 4

                Repeater {
                    id: sessionRepeater
                    model: root.editingLineIndex >= 0 && root.editSessionsSnapshot
                        ? root.editSessionsSnapshot
                        : root.selectedSessions
                    delegate: Item {
                        id: sessionRow
                        objectName: "sessionRow" + index
                        required property int index
                        required property var modelData
                        readonly property int sessionLineIndex: modelData.lineIndex
                        readonly property bool editing: root.editingLineIndex === modelData.lineIndex
                        property alias editButtonItem: editBtn
                        property alias minutesInputItem: minutesInput
                        function forceRowLayout() {
                            if (typeof rowCol.forceLayout === "function") rowCol.forceLayout()
                        }
                        width: sessionsColumn.width
                        implicitHeight: rowCol.implicitHeight + 8
                        onHeightChanged: {
                            if (sessionRow.editing) Qt.callLater(root.ensureActiveRowVisible)
                        }

                        Rectangle {
                            anchors.fill: parent
                            radius: 4
                            color: Qt.rgba(root.mutedColor.r, root.mutedColor.g, root.mutedColor.b, sessionRow.editing ? 0.16 : 0.08)
                        }

                        Column {
                            id: rowCol
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.leftMargin: 8
                            anchors.rightMargin: 8
                            spacing: 4

                            RowLayout {
                                width: parent.width
                                spacing: 6

                                Text {
                                    objectName: "sessionTime" + sessionRow.index
                                    text: sessionRow.modelData.timeLabel
                                    color: root.mutedColor
                                    font.pixelSize: 11
                                    font.family: "DejaVu Sans Mono"
                                }

                                // View mode
                                Text {
                                    objectName: "sessionDuration" + sessionRow.index
                                    visible: !sessionRow.editing
                                    text: Copy.formatDuration(sessionRow.modelData.minutes)
                                    color: sessionRow.modelData.belowMin ? root.mutedColor : root.foregroundColor
                                    font.pixelSize: 11
                                    font.bold: !sessionRow.modelData.belowMin
                                }

                                Text {
                                    objectName: "sessionBelowMin" + sessionRow.index
                                    visible: !sessionRow.editing && sessionRow.modelData.belowMin
                                    Layout.fillWidth: true
                                    text: "Excluded (< " + root.minLoggedMinutes + "m min)"
                                    color: root.mutedColor
                                    font.pixelSize: 10
                                    elide: Text.ElideRight
                                }

                                Item {
                                    visible: !sessionRow.editing && !sessionRow.modelData.belowMin
                                    Layout.fillWidth: true
                                }

                                ActionButton {
                                    id: editBtn
                                    objectName: "sessionEditButton" + sessionRow.index
                                    visible: !sessionRow.editing
                                    enabled: visible
                                    activeFocusOnTab: visible
                                    text: "Edit"
                                    accessibleName: "Edit session at " + sessionRow.modelData.timeLabel
                                    onActiveFocusChanged: if (activeFocus) root.ensureRowVisible(sessionRow)
                                    onActivated: root.beginEdit(sessionRow.modelData)
                                }

                                // Edit mode
                                TextField {
                                    id: minutesInput
                                    objectName: "sessionMinutesInput"
                                    visible: sessionRow.editing
                                    enabled: visible
                                    activeFocusOnTab: visible
                                    Layout.preferredWidth: 58
                                    implicitHeight: 24
                                    font.pixelSize: 11
                                    font.bold: true
                                    horizontalAlignment: TextInput.AlignHCenter
                                    verticalAlignment: TextInput.AlignVCenter
                                    color: root.foregroundColor
                                    selectionColor: root.accentColor
                                    selectedTextColor: "#111111"
                                    background: Rectangle {
                                        color: "transparent"
                                        border.color: root.accentColor
                                        border.width: 1
                                        radius: 4
                                    }
                                    onActiveFocusChanged: if (activeFocus) root.ensureRowVisible(sessionRow)
                                    onTextEdited: root.editDraft = text
                                    Keys.onPressed: event => {
                                        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                                            root.submitEdit()
                                            event.accepted = true
                                        } else if (event.key === Qt.Key_Escape) {
                                            root.discardEdit(true)
                                            event.accepted = true
                                        }
                                    }
                                }

                                Text {
                                    visible: sessionRow.editing
                                    text: "min"
                                    color: root.mutedColor
                                    font.pixelSize: 10
                                }

                                Item {
                                    visible: sessionRow.editing
                                    Layout.fillWidth: true
                                }

                                ActionButton {
                                    id: saveBtn
                                    objectName: "sessionSaveButton"
                                    visible: sessionRow.editing
                                    enabled: visible
                                    activeFocusOnTab: visible
                                    text: "Save"
                                    emphasized: true
                                    escapeCancels: true
                                    onActiveFocusChanged: if (activeFocus) root.ensureRowVisible(sessionRow)
                                    onActivated: root.submitEdit()
                                    onCancelled: root.discardEdit(true)
                                }

                                ActionButton {
                                    id: cancelBtn
                                    objectName: "sessionCancelButton"
                                    visible: sessionRow.editing
                                    enabled: visible
                                    activeFocusOnTab: visible
                                    text: "Cancel"
                                    mutedText: true
                                    escapeCancels: true
                                    onActiveFocusChanged: if (activeFocus) root.ensureRowVisible(sessionRow)
                                    onActivated: root.discardEdit(true)
                                    onCancelled: root.discardEdit(true)
                                }
                            }

                            Text {
                                objectName: "sessionEditError"
                                visible: sessionRow.editing && root.editError !== ""
                                width: parent.width
                                text: root.editError
                                color: root.errorColor
                                font.pixelSize: 10
                                wrapMode: Text.WordWrap
                            }
                        }
                    }
                }
            }
        }
    }
}
