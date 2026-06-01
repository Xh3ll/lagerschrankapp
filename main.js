const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs   = require('fs');

let mainWindow = null;

function dataFile() {
  return path.join(app.getPath('userData'), 'lager.json');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 900,
    minWidth: 1100,
    minHeight: 650,
    title: 'Lagerschrankapp',
    backgroundColor: '#0d1521',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile('index.html');
  Menu.setApplicationMenu(null);
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.webContents.on('did-finish-load', () => {
    autoUpdater.checkForUpdates().catch(() => {});
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { app.quit(); });

// ─── DATA ────────────────────────────────────────────────────────────────────

ipcMain.handle('data:load', () => {
  const file = dataFile();
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
});

ipcMain.handle('data:save', (_e, store) => {
  fs.writeFileSync(dataFile(), JSON.stringify(store), 'utf8');
  return { ok: true };
});

ipcMain.handle('app:getVersion', () => app.getVersion());

// ─── AUTO-UPDATER ────────────────────────────────────────────────────────────

autoUpdater.autoDownload = false;

autoUpdater.on('update-available',  (info)     => mainWindow?.webContents.send('update:available', { version: info.version }));
autoUpdater.on('download-progress', (progress) => mainWindow?.webContents.send('update:progress',  { percent: Math.round(progress.percent) }));
autoUpdater.on('update-downloaded', ()          => mainWindow?.webContents.send('update:ready'));

ipcMain.handle('update:download', () => autoUpdater.downloadUpdate());
ipcMain.handle('update:install',  () => autoUpdater.quitAndInstall());
