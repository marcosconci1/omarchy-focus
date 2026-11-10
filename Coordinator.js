.pragma library
// Coordinator.js - one instance per shell process, shared by every monitor's
// Panel. The panels tick independently against the same state file, and a
// file write from one reaches the other only after an asynchronous reload.
// Claiming an event here first makes side effects (notifications, chimes,
// Spotify, DND) happen once instead of once per monitor.
// Plain JS on purpose: the `.pragma library` line is the only QML-specific
// part, and tests strip it to load the same code in Node.

var claims = ({})

// Returns true for the first caller of `key`; false for any other caller
// within `windowSeconds` of that claim. Uses the absolute distance so a clock
// stepping backwards does not reopen a claim that was just taken.
function claim(key, now, windowSeconds) {
    var last = claims[key]
    if (typeof last === "number" && Math.abs(now - last) < windowSeconds) return false
    claims[key] = now
    prune(now)
    return true
}

// Keys are unique per session transition, so drop anything older than a day.
function prune(now) {
    for (var key in claims) {
        if (Math.abs(now - claims[key]) > 86400) delete claims[key]
    }
}
