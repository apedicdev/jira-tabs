// Gives the tab strip and toolbar (ui/) a small, fixed set of calls into the app.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jiraTabs', {
  platform: process.platform,
  onState: (fn) => ipcRenderer.on('state', (_e, state) => fn(state)),
  onCommand: (fn) => ipcRenderer.on('command', (_e, name, arg) => fn(name, arg)),
  action: (name, arg) => ipcRenderer.send('ui', String(name), arg),
});

// Back and forward: the mouse's back and forward buttons (on Windows they arrive as app commands
// instead), and on a Mac ⌘← and ⌘→ outside text fields, where they move to the start or end of
// the line as usual.
const editable = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
addEventListener('mouseup', (e) => {
  if (process.platform === 'win32' || (e.button !== 3 && e.button !== 4)) return;
  e.preventDefault();
  ipcRenderer.send('ui', (e.button === 3 ? -1 : 1) < 0 ? 'back' : 'forward');
}, true);
addEventListener('keydown', (e) => {
  if (process.platform !== 'darwin' || e.defaultPrevented || !e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  if (editable(e.composedPath()[0])) return;
  e.preventDefault();
  ipcRenderer.send('ui', (e.key === 'ArrowLeft' ? -1 : 1) < 0 ? 'back' : 'forward');
});
