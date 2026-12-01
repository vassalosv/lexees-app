// Preload — exposes a tiny `window.lexees` bridge to the renderer.
// Everything else flows through the Express server over HTTP, so this stays
// minimal: just the bits HTTP can't do (open URLs in the OS default browser,
// read app version for the About box).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lexees', {
  getVersion:   () => ipcRenderer.invoke('lexees:getVersion'),
  openExternal: (url) => ipcRenderer.invoke('lexees:openExternal', url),
  // Reveal a folder in the OS file explorer.
  openPath:     (path) => ipcRenderer.invoke('lexees:openPath', path),
  // Native folder picker (used by the Settings → Data Folder "Browse..." button).
  pickFolder:   (defaultPath) => ipcRenderer.invoke('lexees:pickFolder', defaultPath),
  // Returns { bundled, running, root } describing the local Whisper bundle.
  // The renderer uses `bundled` to decide whether the "Local (CPU)" engine
  // option in Settings should say "Local (CPU) – bundled" (happy path) or
  // "Local (CPU) – not installed" (footgun, default to OpenAI).
  whisperBundleStatus: () => ipcRenderer.invoke('lexees:whisperBundleStatus'),
  // Screen/window sources for the capture picker:
  // [{ id, name, kind: 'screen'|'window', thumbnail: dataURL }]
  listCaptureSources: () => ipcRenderer.invoke('lexees:listCaptureSources'),
  // Set the source used by the next getDisplayMedia call (null = first screen).
  setCaptureSource: (id) => ipcRenderer.invoke('lexees:setCaptureSource', id ?? null),
  // Tell the main process a recording / background job is running (closing the
  // window then hides to the tray instead of quitting), and quit everything.
  // One still image of a screen/window: { bytes, mime, width, height, source } | { error }.
  captureScreenshot: (id) => ipcRenderer.invoke('lexees:captureScreenshot', id ?? null),
  // Global Ctrl/Cmd+Alt+S while recording; `cb` runs on each press. Returns an unsubscribe fn.
  setScreenshotHotkey: (enabled) => ipcRenderer.invoke('lexees:setScreenshotHotkey', Boolean(enabled)),
  onScreenshotHotkey: (cb) => {
    const h = () => cb();
    ipcRenderer.on('lexees:screenshot-hotkey', h);
    return () => ipcRenderer.removeListener('lexees:screenshot-hotkey', h);
  },
  setBusy: (busy) => ipcRenderer.invoke('lexees:setBusy', Boolean(busy)),
  quitAll: () => ipcRenderer.invoke('lexees:quitAll'),
  // True only when running inside the packaged Electron build. Useful so the
  // React app can hide web-only affordances (e.g. "open in new tab" buttons).
  isElectron:   true,
});
