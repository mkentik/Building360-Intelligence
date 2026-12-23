// Building360 Intelligence V4.0 RC3 desktop wrapper. DEMO ONLY: synthetic data, no network services.
// Security: no Node in the renderer, context isolation, sandbox, a private app:// scheme that serves only
// the bundled files, no new windows, no navigation away from the app, external links refused.
const { app, BrowserWindow, protocol, net, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, 'web');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, allowServiceWorkers: true } }]);

function serveBundled() {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 360, minHeight: 600, title: BACKEND ? 'Building360 Intelligence RC3' : 'Building360 Intelligence RC3 (DEMO)',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://b360/')) e.preventDefault(); });
  void win.loadURL('app://b360/index.html');
}

// Production build only: exactly one backend origin (written into web/backend-origin.txt at build time) may be reached. The demo build has none.
function backendOrigin() {
  try {
    const f = path.join(__dirname, 'web', 'backend-origin.txt');
    if (!fs.existsSync(f)) return null;
    const u = new URL(fs.readFileSync(f, 'utf8').trim());
    const local = /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    return u.origin;
  } catch { return null; }
}
const BACKEND = backendOrigin();

app.whenReady().then(() => {
  // No dictionary downloads (Chromium fetches spell-check files from Google by default).
  session.defaultSession.setSpellCheckerEnabled(false);
  session.defaultSession.setSpellCheckerLanguages([]);
  // Deny every permission request (camera, notifications, geolocation...). The demo needs none.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // Block all outbound network requests from the renderer. The demo is fully local. A production build may reach its one backend origin and nothing else.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => cb({ cancel: !(BACKEND && d.url.startsWith(BACKEND + '/')) }));
  // Security headers on every bundled response (the same policy as the web build, plus frame and type protections).
  session.defaultSession.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: {
    ...d.responseHeaders,
    'Content-Security-Policy': [`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'${BACKEND ? ' ' + BACKEND : ''}; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`],
    'X-Content-Type-Options': ['nosniff'], 'Referrer-Policy': ['no-referrer'], 'Cross-Origin-Opener-Policy': ['same-origin'],
  } }));
  serveBundled();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
