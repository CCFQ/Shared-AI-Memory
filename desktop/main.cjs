'use strict';

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  shell,
  nativeImage,
  globalShortcut,
  screen,
  Notification,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const PRELOAD = path.join(__dirname, 'preload.cjs');
const STATE_FILE = path.join(__dirname, 'state.json');
const ICON = path.join(ROOT, 'ui', 'assets', 'icon.png');
const ICON_ICO = path.join(ROOT, 'ui', 'assets', 'icon.ico');
const TRAY_ICON = path.join(ROOT, 'ui', 'assets', 'tray.png');
const LAUNCHER = path.join(ROOT, 'start-ui.vbs');
const STARTUP_LINK = path.join(
  process.env.APPDATA || '',
  'Microsoft',
  'Windows',
  'Start Menu',
  'Programs',
  'Startup',
  'LifePartnerMemory.lnk',
);
const SHORTCUT_LABEL = 'Ctrl+Alt+M 打开面板 · Ctrl+Alt+N 快速记一条';
const PANEL_SIZES = {
  small: { width: 360, height: 520 },
  medium: { width: 410, height: 600 },
  large: { width: 460, height: 700 },
};
let applyingPreset = false;

let serverInfo = null;
let petWin = null;
let panelWin = null;
let tray = null;
let isQuitting = false;
let panelReady = false;
let pendingAction = null;
let shortcutM = false;
let shortcutN = false;
let moveTimers = new Map();

let state = loadState();

app.setName('共享记忆库');
app.setAppUserModelId('local.life-partner-memory');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showPanel();
  });
  app.whenReady().then(bootstrap).catch((err) => {
    console.error(err);
    app.quit();
  });
}

function loadState() {
  try {
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      panelPinned: data.panelPinned !== false,
      petVisible: data.petVisible !== false,
      panelSize: PANEL_SIZES[data.panelSize] ? data.panelSize : 'small',
      petBounds: data.petBounds || null,
      panelBounds: data.panelBounds || null,
      ...data,
    };
  } catch {
    return { panelPinned: true, petVisible: true, panelSize: 'small', petBounds: null, panelBounds: null };
  }
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch (e) {
    console.error('保存状态失败', e);
  }
}

function boundsVisible(bounds) {
  if (!bounds) return false;
  return screen.getAllDisplays().some((display) => {
    const wa = display.workArea;
    return (
      bounds.x < wa.x + wa.width &&
      bounds.x + bounds.width > wa.x &&
      bounds.y < wa.y + wa.height &&
      bounds.y + bounds.height > wa.y
    );
  });
}

function debounceMove(win, key, onChange) {
  const persist = () => {
    clearTimeout(moveTimers.get(key));
    moveTimers.set(
      key,
      setTimeout(() => {
        if (!win.isDestroyed()) {
          state[key] = win.getBounds();
          saveState();
          if (typeof onChange === 'function') onChange();
        }
      }, 350),
    );
  };
  win.on('move', persist);
  win.on('resize', persist);
}

async function bootstrap() {
  await startMemoryServer();
  if (process.argv.includes('--shortcut')) {
    try {
      const out = createDesktopShortcut();
      console.log(`[life-memory] shortcut: ${out.path}`);
    } catch (e) {
      console.error(`[life-memory] shortcut failed: ${e.message}`);
    }
    setTimeout(() => quitApp(), 300);
    return;
  }
  createPetWindow();
  createTray();
  registerShortcuts();
  const tabArg = process.argv.find((a) => a.startsWith('--open-tab='));
  if (process.argv.includes('--panel') || process.argv.includes('--capture') || tabArg || process.env.LPM_UI_OPEN_PANEL === '1') {
    showPanel(tabArg ? `open-${tabArg.split('=')[1]}` : undefined);
  }
  if (process.argv.includes('--capture')) captureWindows();
  app.on('activate', () => {
    showPet();
    showPanel();
  });
}

async function captureWindows() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const modeArg = process.argv.find((a) => a.startsWith('--capture-tab='));
  await sleep(3000);
  const dir = path.join(__dirname, 'captures');
  let suffix = '';
  try {
    if (modeArg && panelWin && !panelWin.isDestroyed()) {
      const mode = modeArg.split('=')[1].replace(/[^a-z]/g, '');
      suffix = `-${mode}`;
      try {
        if (mode === 'add') {
          await panelWin.webContents.executeJavaScript("document.getElementById('btn-add')?.click()");
        } else if (mode === 'detail') {
          await panelWin.webContents.executeJavaScript("document.querySelector('.mem-card')?.click()");
        } else {
          await panelWin.webContents.executeJavaScript(
            `document.querySelector('[data-tab="${mode}"]')?.click()`,
          );
        }
        await sleep(1600);
      } catch (e) {
        console.error('capture action failed', e);
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    if (petWin && !petWin.isDestroyed()) {
      const img = await petWin.webContents.capturePage();
      fs.writeFileSync(path.join(dir, 'pet.png'), img.toPNG());
    }
    if (panelWin && !panelWin.isDestroyed()) {
      const img = await panelWin.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `panel${suffix}.png`), img.toPNG());
    }
    console.log(`[life-memory] captures saved to ${dir}`);
  } catch (e) {
    console.error('capture failed', e);
  }
}

async function startMemoryServer() {
  const serverPath = path.join(ROOT, 'server.mjs');
  const mod = await import(pathToFileURL(serverPath).href);
  serverInfo = await mod.startServer({ port: 0 });
  console.log(`[life-memory] UI server: ${serverInfo.url}`);
}

function hardenWebContents(contents) {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (serverInfo && !url.startsWith(serverInfo.url)) event.preventDefault();
  });
  if (process.argv.includes('--capture') || process.env.LPM_DEBUG) {
    contents.on('console-message', (...args) => {
      console.log('[renderer]', ...args.slice(1).map((a) => (typeof a === 'object' ? JSON.stringify(a) : a)));
    });
    contents.on('did-fail-load', (_e, code, desc, url) => {
      console.error('[life-memory] load failed', code, desc, url);
    });
  }
}

function createPetWindow() {
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = 150;
  const height = 168;
  const defaultBounds = {
    x: workArea.x + workArea.width - width - 24,
    y: workArea.y + workArea.height - height - 24,
    width,
    height,
  };
  const bounds = boundsVisible(state.petBounds) ? state.petBounds : defaultBounds;

  petWin = new BrowserWindow({
    ...bounds,
    width,
    height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    title: '共享记忆库',
    icon: ICON,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  petWin.setAlwaysOnTop(true, 'floating');
  petWin.setMenuBarVisibility(false);
  hardenWebContents(petWin.webContents);
  petWin.loadURL(`${serverInfo.url}/?mode=pet`);
  petWin.once('ready-to-show', () => {
    if (state.petVisible) petWin.showInactive();
  });
  debounceMove(petWin, 'petBounds');
  petWin.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hidePet();
    }
  });
  petWin.webContents.on('context-menu', () => {
    buildPetMenu().popup({ window: petWin });
  });

  if (!state.petVisible) petWin.hide();
}

function buildPetMenu() {
  return Menu.buildFromTemplate([
    { label: '打开记忆库', click: () => showPanel() },
    { label: '快速记一条', click: () => showPanel('add') },
    { label: '现在整理（做梦）', click: () => runDreamFromTray() },
    { type: 'separator' },
    {
      label: '显示桌宠',
      type: 'checkbox',
      checked: !!state.petVisible,
      click: () => (state.petVisible ? hidePet() : showPet()),
    },
    { type: 'separator' },
    { label: '退出', click: () => quitApp() },
  ]);
}

function createPanelWindow() {
  const workArea = screen.getPrimaryDisplay().workArea;
  const preset = PANEL_SIZES[state.panelSize] || PANEL_SIZES.small;
  const pet = petWin && !petWin.isDestroyed() ? petWin.getBounds() : null;
  const defaultBounds = panelDefaultBounds(pet, workArea, preset.width, preset.height);
  const bounds = boundsVisible(state.panelBounds) ? state.panelBounds : defaultBounds;

  panelWin = new BrowserWindow({
    ...bounds,
    width: bounds.width || preset.width,
    height: bounds.height || preset.height,
    minWidth: 320,
    minHeight: 440,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: true,
    hasShadow: false,
    show: false,
    skipTaskbar: false,
    title: '共享记忆库',
    icon: ICON,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  panelReady = false;
  panelWin.setMenuBarVisibility(false);
  panelWin.setAlwaysOnTop(Boolean(state.panelPinned), 'floating');
  hardenWebContents(panelWin.webContents);
  panelWin.loadURL(`${serverInfo.url}/?mode=panel`);
  panelWin.webContents.on('did-finish-load', () => {
    panelReady = true;
    if (pendingAction) {
      panelWin.webContents.send('lpm:action', pendingAction);
      pendingAction = null;
    }
  });
  panelWin.once('ready-to-show', () => {
    panelWin.show();
    panelWin.focus();
  });
  debounceMove(panelWin, 'panelBounds', () => {
    if (applyingPreset) return;
    const [cw, ch] = panelWin.getContentSize();
    const matchesPreset = Object.values(PANEL_SIZES).some(
      (s) => Math.abs(cw - s.width) <= 2 && Math.abs(ch - s.height) <= 2,
    );
    if (!matchesPreset) {
      state.panelSize = 'custom';
      saveState();
    }
  });
  panelWin.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      panelWin.hide();
    }
  });
  panelWin.on('closed', () => {
    panelWin = null;
    panelReady = false;
  });
}

function panelDefaultBounds(pet, workArea, width, height) {
  if (pet) {
    let x = pet.x - width - 12;
    if (x < workArea.x + 8) x = pet.x;
    let y = pet.y + pet.height - height;
    if (y < workArea.y + 8) y = workArea.y + 8;
    if (y + height > workArea.y + workArea.height - 8) y = workArea.y + workArea.height - height - 8;
    return { x, y, width, height };
  }
  return {
    x: workArea.x + workArea.width - width - 24,
    y: workArea.y + Math.max(8, Math.round((workArea.height - height) / 2)),
    width,
    height,
  };
}

function showPanel(action) {
  if (!panelWin || panelWin.isDestroyed()) {
    pendingAction = action || null;
    createPanelWindow();
    return;
  }
  if (action) {
    if (panelReady) panelWin.webContents.send('lpm:action', action);
    else pendingAction = action;
  }
  if (panelWin.isMinimized()) panelWin.restore();
  panelWin.show();
  panelWin.focus();
}

function setPanelSize(preset) {
  const size = PANEL_SIZES[preset];
  if (!size) throw new Error(`未知面板尺寸：${preset}`);
  state.panelSize = preset;
  if (panelWin && !panelWin.isDestroyed()) {
    const b = panelWin.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    let x = b.x;
    let y = b.y;
    if (x + size.width > wa.x + wa.width) x = wa.x + wa.width - size.width - 8;
    if (y + size.height > wa.y + wa.height) y = wa.y + wa.height - size.height - 8;
    x = Math.max(wa.x + 8, x);
    y = Math.max(wa.y + 8, y);
    applyingPreset = true;
    panelWin.setBounds({ x, y, width: size.width, height: size.height });
    state.panelBounds = panelWin.getBounds();
    setTimeout(() => {
      applyingPreset = false;
    }, 500);
  }
  saveState();
  refreshTrayMenu();
  return { preset, ...size };
}

function showPet() {
  if (!petWin || petWin.isDestroyed()) return;
  state.petVisible = true;
  saveState();
  petWin.showInactive();
  refreshTrayMenu();
}

function hidePet() {
  if (!petWin || petWin.isDestroyed()) return;
  state.petVisible = false;
  saveState();
  petWin.hide();
  refreshTrayMenu();
}

function createTray() {
  let icon = nativeImage.createFromPath(TRAY_ICON);
  if (icon.isEmpty()) icon = nativeImage.createFromPath(ICON);
  tray = new Tray(icon.resize({ width: 32, height: 32 }));
  tray.setToolTip('共享记忆库');
  tray.on('click', () => showPanel());
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: '打开记忆库', click: () => showPanel() },
    { label: '快速记一条', click: () => showPanel('add') },
    { label: '模型接入', click: () => showPanel('models') },
    { label: '现在整理（做梦）', click: () => runDreamFromTray() },
    {
      label: '面板大小',
      submenu: [
        { label: '小', type: 'radio', checked: state.panelSize === 'small', click: () => setPanelSize('small') },
        { label: '中', type: 'radio', checked: state.panelSize === 'medium', click: () => setPanelSize('medium') },
        { label: '大', type: 'radio', checked: state.panelSize === 'large', click: () => setPanelSize('large') },
      ],
    },
    { type: 'separator' },
    {
      label: '显示桌宠',
      type: 'checkbox',
      checked: !!state.petVisible,
      click: () => (state.petVisible ? hidePet() : showPet()),
    },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: autostartEnabled(),
      click: () => setAutostart(!autostartEnabled()),
    },
    { label: '创建桌面快捷方式', click: () => createDesktopShortcut() },
    { type: 'separator' },
    { label: '退出', click: () => quitApp() },
  ]);
  tray.setContextMenu(menu);
}

function registerShortcuts() {
  shortcutM = globalShortcut.register('CommandOrControl+Alt+M', () => showPanel());
  shortcutN = globalShortcut.register('CommandOrControl+Alt+N', () => showPanel('add'));
}

function shortcutLabel() {
  if (shortcutM && shortcutN) return SHORTCUT_LABEL;
  const parts = [];
  parts.push(shortcutM ? 'Ctrl+Alt+M 打开面板' : 'Ctrl+Alt+M（被占用）');
  parts.push(shortcutN ? 'Ctrl+Alt+N 快速记一条' : 'Ctrl+Alt+N（被占用）');
  return parts.join(' · ');
}

async function runDreamFromTray() {
  try {
    const res = await fetch(`${serverInfo.url}/api/dream`, {
      method: 'POST',
      headers: { 'X-LPM': '1', 'Content-Type': 'application/json' },
      body: '{}',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    showPanel('open-pending');
    notify('梦整理完成', data.proposals.length ? `${data.proposals.length} 条提案待人工确认` : '没有需要处理的记忆');
  } catch (e) {
    notify('梦整理失败', e.message);
  }
}

function notify(title, body) {
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body, icon: ICON }).show();
    }
  } catch {
    // ignore
  }
}

function startupLinkPath() {
  return STARTUP_LINK;
}

function autostartEnabled() {
  try {
    return fs.existsSync(STARTUP_LINK);
  } catch {
    return false;
  }
}

function setAutostart(enabled) {
  try {
    if (enabled) {
      const ok = shell.writeShortcutLink(STARTUP_LINK, 'create', {
        target: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'),
        args: `"${LAUNCHER}"`,
        cwd: ROOT,
        icon: ICON_ICO,
        iconIndex: 0,
        description: '共享记忆库桌宠',
      });
      if (!ok) throw new Error('写入开机自启快捷方式失败');
    } else if (fs.existsSync(STARTUP_LINK)) {
      fs.rmSync(STARTUP_LINK, { force: true });
    }
    state.autostart = Boolean(enabled);
    saveState();
    refreshTrayMenu();
    return autostartEnabled();
  } catch (e) {
    throw new Error(`设置开机自启失败：${e.message}`);
  }
}

function createDesktopShortcut() {
  const desktop = app.getPath('desktop');
  const target = path.join(desktop, '共享记忆库.lnk');
  const ok = shell.writeShortcutLink(target, 'create', {
    target: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'),
    args: `"${LAUNCHER}"`,
    cwd: ROOT,
    icon: ICON_ICO,
    iconIndex: 0,
    description: '本地共享记忆库',
  });
  if (!ok) throw new Error('创建桌面快捷方式失败');
  return { path: target };
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function stateSnapshot() {
  return {
    panelPinned: Boolean(state.panelPinned),
    petVisible: Boolean(state.petVisible),
    autostart: autostartEnabled(),
    electron: process.versions.electron,
    node: process.versions.node,
    shortcuts: shortcutLabel(),
    panelSize: state.panelSize || 'small',
    home: serverInfo ? serverInfo.home : path.join(ROOT, 'store'),
  };
}

ipcMain.on('lpm:open-panel', (_event, tab) => {
  const action = tab === 'pending' ? 'open-pending' : tab === 'add' ? 'open-add' : tab === 'models' ? 'open-models' : null;
  showPanel(action);
});
ipcMain.on('lpm:close-panel', () => {
  if (panelWin && !panelWin.isDestroyed()) panelWin.hide();
});
ipcMain.on('lpm:minimize-panel', () => {
  if (panelWin && !panelWin.isDestroyed()) panelWin.minimize();
});
ipcMain.on('lpm:show-pet', () => showPet());
ipcMain.on('lpm:hide-pet', () => hidePet());
ipcMain.on('lpm:quit', () => quitApp());

ipcMain.handle('lpm:toggle-pin', () => {
  state.panelPinned = !state.panelPinned;
  saveState();
  if (panelWin && !panelWin.isDestroyed()) panelWin.setAlwaysOnTop(state.panelPinned, 'floating');
  return state.panelPinned;
});

ipcMain.handle('lpm:get-state', () => stateSnapshot());

ipcMain.handle('lpm:set-panel-size', (_event, preset) => setPanelSize(preset));

ipcMain.handle('lpm:open-store', async () => {
  const home = serverInfo ? serverInfo.home : path.join(ROOT, 'store');
  const error = await shell.openPath(home);
  if (error) throw new Error(error);
  return home;
});

ipcMain.handle('lpm:autostart', (_event, enabled) => setAutostart(Boolean(enabled)));

ipcMain.handle('lpm:create-shortcut', () => createDesktopShortcut());

app.on('window-all-closed', () => {
  // 常驻托盘：不退出。
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});
