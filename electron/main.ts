import { app, BrowserWindow, ipcMain, shell, dialog } from "electron";
import path from "node:path";
import fs from "node:fs";
import { createRouter, AppContext } from "./router.js";

/** Frontline Career Generator — Electron main process.
 *  Unofficial companion tool for IL-2 Sturmovik: Great Battles.
 *  Not affiliated with 1C Game Studios / 777 Studios, and independent of
 *  Pat Wilson's Campaign Generator (which inspired the genre). */

const isDev = !!process.env.FCG_DEV_SERVER;

function userDataPaths() {
  const base = app.getPath("userData");
  return {
    base,
    config: path.join(base, "config.json"),
    db: path.join(base, "fcg.sqlite"),
    backups: path.join(base, "backups"),
    userData: path.join(base, "data")
  };
}

function resourceDataDir(): string {
  // In dev: <repo>/resources/data ; packaged: <resources>/data
  const devPath = path.join(process.cwd(), "resources", "data");
  if (fs.existsSync(devPath)) return devPath;
  return path.join(process.resourcesPath ?? process.cwd(), "data");
}

async function createWindow(ctx: AppContext) {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#14170f",
    title: "Frontline Career Generator",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  if (isDev) {
    await win.loadURL(process.env.FCG_DEV_SERVER!);
  } else {
    await win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  return win;
}

app.whenReady().then(async () => {
  const paths = userDataPaths();
  fs.mkdirSync(paths.backups, { recursive: true });
  fs.mkdirSync(paths.userData, { recursive: true });

  const ctx = new AppContext({
    configPath: paths.config,
    dbPath: paths.db,
    backupDir: paths.backups,
    datasetRoots: [resourceDataDir(), paths.userData]
  });
  await ctx.init();

  const router = createRouter(ctx, {
    pickFolder: async (title) => {
      const r = await dialog.showOpenDialog({ title, properties: ["openDirectory"] });
      return r.canceled ? null : r.filePaths[0];
    },
    pickFiles: async (title, filters) => {
      const r = await dialog.showOpenDialog({ title, properties: ["openFile", "multiSelections"], filters });
      return r.canceled ? [] : r.filePaths;
    },
    pickSaveDir: async (title) => {
      const r = await dialog.showOpenDialog({ title, properties: ["openDirectory", "createDirectory"] });
      return r.canceled ? null : r.filePaths[0];
    },
    openPath: async (p) => { await shell.openPath(p); }
  });

  ipcMain.handle("fcg", async (_evt, method: string, params: unknown) => {
    try {
      const data = await router(method, params);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: (e as Error).message ?? String(e) };
    }
  });

  await createWindow(ctx);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow(ctx);
  });
});

app.on("window-all-closed", () => {
  app.quit();
});
