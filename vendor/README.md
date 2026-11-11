# Bundled confetti effect

- Upstream: https://github.com/MeldStudio/canvas-confetti-qml
- Revision: `38fc3ec523c21c20dcd0610a844bfbddc078a7aa`
- Source: `ConfettiExampleProject/Confetti/ConfettiCanvas.qml`
- License: ISC; see `canvas-confetti-qml.LICENSE` for the original notice.
- Authors credited by upstream: Michael Meldrum (Meld Studio) and Kiril Vatev.

`ConfettiCanvas.qml` is copied without modification from the pinned revision.
It is the QML port of canvas-confetti, not the DOM/browser JavaScript build.
The plugin adds its own lifecycle and click-through layer-shell surface in
`../ConfettiOverlay.qml`. No network requests, npm packages, C++ plugin builds,
or external runtime dependencies are needed.

Verification:

```sh
node --test tests/confetti.test.js
```

The default pixel test uses a standard offscreen Qt window, because Quickshell
layer-shell windows require a real Wayland backend. It keeps the overlay's
animation and lifecycle functions unchanged. To additionally test the actual,
unmodified layer-shell overlay on a running desktop (one visible burst):

```sh
FOCUS_NATIVE_EFFECT_TEST=1 node --test tests/confetti.test.js
```
