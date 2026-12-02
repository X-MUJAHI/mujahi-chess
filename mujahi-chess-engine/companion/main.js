'use strict';

const path = require('node:path');
const zlib = require('node:zlib');
const { app, BrowserWindow, Tray, Menu, screen, ipcMain, nativeImage } = require('electron');
const { createBridgeServer, DEFAULT_PORT } = require('./src/bridge-server');
const { sanitizeStreamerState } = require('./src/state-validator');

const PORT = Number.parseInt(process.env.CH_COMPANION_PORT || String(DEFAULT_PORT), 10) || DEFAULT_PORT;

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let overlayWin = null;
let hudWin = null;
let tray = null;
let bridge = null;
let staleTimer = null;

const appState = {
  mode: 'overlay', // 'overlay' | 'hud'
  demoActive: false,
  offsetX: 0,
  offsetY: 0,
  liveState: sanitizeStreamerState(null),
};

// Pure-Node 16x16 RGBA PNG generator so Tray works identically on Windows/macOS/Linux without external binary assets
function createTrayImage() {
  const size = 16;
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      const dx = x - 7.5;
      const dy = y - 7.5;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist <= 7.2) {
        const isBorder = dist > 5.8;
        const isInner = Math.abs(dx) < 2.2 && Math.abs(dy) < 2.2;
        if (isBorder) {
          raw[px] = 129; raw[px + 1] = 182; raw[px + 2] = 76; raw[px + 3] = 255; // #81b64c
        } else if (isInner) {
          raw[px] = 74; raw[px + 1] = 222; raw[px + 2] = 128; raw[px + 3] = 255; // #4ade80
        } else {
          raw[px] = 20; raw[px + 1] = 24; raw[px + 2] = 32; raw[px + 3] = 255;
        }
      } else {
        raw[px] = 0; raw[px + 1] = 0; raw[px + 2] = 0; raw[px + 3] = 0;
      }
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return nativeImage.createFromBuffer(png);
}

function getDemoState() {
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const size = Math.min(480, Math.max(300, Math.round(Math.min(area.width, area.height) * 0.55)));
  return {
    enabled: true,
    visible: true,
    tabHidden: false,
    masterToggle: true,
    fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    myColor: 'w',
    flipped: false,
    boardBounds: {
      x: Math.round(area.x + (area.width - size) / 2),
      y: Math.round(area.y + (area.height - size) / 2),
      width: size,
      height: size,
    },
    arrows: {
      d15: 'f3g5',
      d10: 'c2c3',
      d5: 'd2d3',
      softMistake: 'b1c3',
    },
    arrowShow: { d15: true, d10: true, d5: true },
    superMode: {
      hudCorner: 'top-left',
      hudCompact: false,
      evalBar: true,
      evaluation: 0.42,
      depth: 15,
      mate: null,
      winPercent: 54,
      ponder: 'd7d5',
      pv: ['f3g5', 'd7d5', 'e4d5'],
      hanging: ['f7'],
      attacked: [],
      center: ['d4', 'e4'],
      opponentBest: '',
      blunder: null,
      materialDiff: 0,
    },
    softMistakes: {
      loading: false,
      status: '',
      candidates: [{ move: 'b1c3', dropPawns: 0.35, evalPawns: 0.07 }],
    },
    demo: true,
    updatedAt: Date.now(),
  };
}

function getEffectiveState() {
  if (appState.demoActive) return getDemoState();
  return appState.liveState;
}

function applyCaptureProtection(win, clickThrough = false) {
  if (!win || win.isDestroyed()) return;
  win.setContentProtection(true);
  win.setSkipTaskbar(true);
  if (clickThrough) {
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, 'screen-saver');
  } else {
    win.setAlwaysOnTop(true, 'floating');
  }
}

function createOverlayWindow() {
  if (overlayWin && !overlayWin.isDestroyed()) return overlayWin;
  overlayWin = new BrowserWindow({
    width: 400,
    height: 400,
    show: false,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  applyCaptureProtection(overlayWin, true);
  overlayWin.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));
  overlayWin.on('closed', () => { overlayWin = null; });
  return overlayWin;
}

function createHudWindow() {
  if (hudWin && !hudWin.isDestroyed()) return hudWin;
  const area = screen.getPrimaryDisplay().workArea;
  hudWin = new BrowserWindow({
    width: 340,
    height: 440,
    minWidth: 260,
    minHeight: 330,
    x: Math.round(area.x + area.width - 360),
    y: Math.round(area.y + 40),
    show: false,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  applyCaptureProtection(hudWin, false);
  hudWin.loadFile(path.join(__dirname, 'renderer', 'hud.html'));
  hudWin.on('closed', () => { hudWin = null; });
  return hudWin;
}

function renderWindows() {
  const state = getEffectiveState();
  const payload = {
    ...state,
    mode: appState.mode,
    offsetX: appState.offsetX,
    offsetY: appState.offsetY,
    connected: Boolean(state.enabled && Date.now() - (state.updatedAt || 0) < 15000),
  };

  if (appState.mode === 'overlay') {
    if (hudWin && !hudWin.isDestroyed() && hudWin.isVisible()) hudWin.hide();
    const win = createOverlayWindow();
    const b = state.boardBounds;
    const shouldShow = Boolean(state.enabled && state.visible && b && b.width >= 40 && b.height >= 40);
    if (shouldShow) {
      const nextBounds = {
        x: Math.round(b.x + appState.offsetX),
        y: Math.round(b.y + appState.offsetY),
        width: Math.round(b.width),
        height: Math.round(b.height),
      };
      const cur = win.getBounds();
      if (cur.x !== nextBounds.x || cur.y !== nextBounds.y || cur.width !== nextBounds.width || cur.height !== nextBounds.height) {
        win.setBounds(nextBounds);
      }
      applyCaptureProtection(win, true);
      if (!win.isVisible()) win.showInactive();
      win.webContents.send('companion:state', payload);
    } else if (win.isVisible()) {
      win.hide();
    }
  } else {
    if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) overlayWin.hide();
    const win = createHudWindow();
    applyCaptureProtection(win, false);
    if (!win.isVisible()) win.showInactive();
    win.webContents.send('companion:state', payload);
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Mujahi StreamerProof (OBS Stealth ON)', enabled: false },
    { type: 'separator' },
    {
      label: 'Board Overlay Mode (Click-Through)',
      type: 'radio',
      checked: appState.mode === 'overlay',
      click: () => {
        appState.mode = 'overlay';
        renderWindows();
        rebuildTrayMenu();
      },
    },
    {
      label: 'Mini-HUD Mode (Floating Board)',
      type: 'radio',
      checked: appState.mode === 'hud',
      click: () => {
        appState.mode = 'hud';
        renderWindows();
        rebuildTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: appState.demoActive ? 'Stop Demo Arrows' : 'Test Demo Arrows (Verify OBS)',
      click: () => {
        appState.demoActive = !appState.demoActive;
        renderWindows();
        rebuildTrayMenu();
      },
    },
    {
      label: 'Overlay Position Nudge',
      submenu: [
        { label: `Left (-2px) [X: ${appState.offsetX}]`, click: () => { appState.offsetX -= 2; renderWindows(); rebuildTrayMenu(); } },
        { label: `Right (+2px) [X: ${appState.offsetX}]`, click: () => { appState.offsetX += 2; renderWindows(); rebuildTrayMenu(); } },
        { label: `Up (-2px) [Y: ${appState.offsetY}]`, click: () => { appState.offsetY -= 2; renderWindows(); rebuildTrayMenu(); } },
        { label: `Down (+2px) [Y: ${appState.offsetY}]`, click: () => { appState.offsetY += 2; renderWindows(); rebuildTrayMenu(); } },
        { type: 'separator' },
        { label: 'Reset Offset (0, 0)', click: () => { appState.offsetX = 0; appState.offsetY = 0; renderWindows(); rebuildTrayMenu(); } },
      ],
    },
    { type: 'separator' },
    { label: 'Quit StreamerProof Companion', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) {
    app.dock.hide();
  }

  tray = new Tray(createTrayImage());
  tray.setToolTip('Mujahi StreamerProof — OBS Stealth Active');
  tray.on('click', () => {
    if (appState.mode === 'hud') {
      const win = createHudWindow();
      if (win.isVisible()) win.hide();
      else { win.showInactive(); renderWindows(); }
    } else {
      appState.mode = 'hud';
      renderWindows();
      rebuildTrayMenu();
    }
  });
  rebuildTrayMenu();

  createOverlayWindow();
  createHudWindow();

  ipcMain.on('companion:set-mode', (_e, nextMode) => {
    appState.mode = nextMode === 'hud' ? 'hud' : 'overlay';
    renderWindows();
    rebuildTrayMenu();
  });
  ipcMain.on('companion:toggle-demo', () => {
    appState.demoActive = !appState.demoActive;
    renderWindows();
    rebuildTrayMenu();
  });
  ipcMain.on('companion:nudge-offset', (_e, { dx = 0, dy = 0 } = {}) => {
    appState.offsetX += Number(dx) || 0;
    appState.offsetY += Number(dy) || 0;
    renderWindows();
    rebuildTrayMenu();
  });
  ipcMain.on('companion:hide-hud', () => {
    if (hudWin && !hudWin.isDestroyed()) hudWin.hide();
  });

  bridge = createBridgeServer({
    port: PORT,
    host: '127.0.0.1',
    getStatus: () => ({
      mode: appState.mode,
      visible: Boolean(getEffectiveState().visible),
      contentProtection: true,
    }),
    onStateUpdate: (nextState) => {
      appState.liveState = nextState;
      if (nextState.enabled && appState.demoActive) {
        appState.demoActive = false;
        rebuildTrayMenu();
      }
      renderWindows();
    },
  });

  await bridge.start();

  // Auto-hide overlay if Chrome closes or stops syncing for > 12s while visible
  staleTimer = setInterval(() => {
    if (!appState.demoActive && appState.liveState.visible && Date.now() - appState.liveState.updatedAt > 12000) {
      appState.liveState.visible = false;
      renderWindows();
    }
  }, 3000);
});

app.on('window-all-closed', (e) => {
  e.preventDefault(); // Stay resident in System Tray
});

app.on('before-quit', async () => {
  if (staleTimer) clearInterval(staleTimer);
  if (bridge) await bridge.stop().catch(() => {});
});
