// Ventana de escritorio (Electron) para WriteTrace.
const { app, BrowserWindow, protocol, net, session } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

// Origen seguro propio: necesario para usar la cámara.
protocol.registerSchemesAsPrivileged([
  { scheme: 'hwreplay', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

app.whenReady().then(() => {
  protocol.handle('hwreplay', req => {
    const file = path.join(__dirname, decodeURIComponent(new URL(req.url).pathname));
    if (!file.startsWith(__dirname + path.sep)) return new Response('', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  // Solo se concede la cámara, y solo a la propia app
  session.defaultSession.setPermissionRequestHandler((wc, permission, done) =>
    done(permission === 'media' && wc.getURL().startsWith('hwreplay://')));

  const win = new BrowserWindow({
    width: 1280, height: 820, backgroundColor: '#0e1a2b', autoHideMenuBar: true, title: 'WriteTrace',
    webPreferences: { backgroundThrottling: false },
  });
  win.loadURL('hwreplay://app/src/index.html');
});

app.on('window-all-closed', () => app.quit());
