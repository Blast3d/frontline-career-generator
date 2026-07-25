import fs from "node:fs";
import path from "node:path";
import { parseStartupCfg, setSystemKeys, StartupCfg } from "./startupcfg.js";

/** IL-2 install detection, path validation and the diagnostics report shown in the
 *  install wizard and the Diagnostics tab. References the user's local game files
 *  only; nothing is copied out of the install. */

export const COMMON_INSTALL_PATHS = [
  "C:\\Program Files (x86)\\1C Game Studios\\IL-2 Sturmovik Great Battles",
  "C:\\Program Files\\1C Game Studios\\IL-2 Sturmovik Great Battles",
  "C:\\Program Files (x86)\\Steam\\steamapps\\common\\IL-2 Sturmovik Battle of Stalingrad",
  "C:\\Program Files\\Steam\\steamapps\\common\\IL-2 Sturmovik Battle of Stalingrad",
  "D:\\Games\\IL-2 Sturmovik Great Battles",
  "D:\\SteamLibrary\\steamapps\\common\\IL-2 Sturmovik Battle of Stalingrad"
];

export function detectInstall(): string | null {
  for (const p of COMMON_INSTALL_PATHS) {
    if (fs.existsSync(path.join(p, "data"))) return p;
  }
  return null;
}

export interface PathCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

export interface DiagnosticsReport {
  il2Root: string;
  checks: PathCheck[];
  startup: StartupCfg | null;
  logDir: string | null;
  missionOutDir: string;
  ready: boolean;
}

export function missionsDirOf(il2Root: string): string {
  // The game historically uses data/Missions; accept lowercase variants on disk.
  const upper = path.join(il2Root, "data", "Missions");
  const lower = path.join(il2Root, "data", "missions");
  if (fs.existsSync(upper)) return upper;
  if (fs.existsSync(lower)) return lower;
  return upper;
}

export function logDirOf(il2Root: string, startup: StartupCfg | null): string {
  const dataDir = path.join(il2Root, "data");
  if (startup?.textLogFolder) {
    const cleaned = startup.textLogFolder.replace(/[\\/]+$/, "");
    return path.isAbsolute(cleaned) ? cleaned : path.join(dataDir, cleaned);
  }
  return dataDir;
}

export function runDiagnostics(il2Root: string): DiagnosticsReport {
  const checks: PathCheck[] = [];
  const dataDir = path.join(il2Root, "data");
  const startupPath = path.join(dataDir, "startup.cfg");
  const exePath = path.join(il2Root, "bin", "game");

  const add = (id: string, label: string, ok: boolean, detail: string, fix?: string) =>
    checks.push({ id, label, ok, detail, fix });

  add("root", "IL-2 root folder", fs.existsSync(il2Root), il2Root, "Point the app at the folder that contains bin\\ and data\\.");
  add("data", "data folder", fs.existsSync(dataDir), dataDir);
  add("exe", "Game binaries (bin\\game)", fs.existsSync(exePath), exePath, "Not fatal — but this does not look like a complete install.");
  add("startup", "data\\startup.cfg", fs.existsSync(startupPath), startupPath, "Run the game once so it creates its configuration, then re-check.");

  const missionsDir = missionsDirOf(il2Root);
  add("missions", "Missions folder", fs.existsSync(missionsDir), missionsDir, "The export step will create data\\Missions\\FrontlineCareerGenerator on first use.");

  let startup: StartupCfg | null = null;
  let logDir: string | null = null;
  if (fs.existsSync(startupPath)) {
    try {
      startup = parseStartupCfg(fs.readFileSync(startupPath, "utf8"));
      const logOk = startup.missionTextLog === 1;
      add(
        "textlog",
        "Mission text logging (mission_text_log = 1)",
        logOk,
        logOk ? "Enabled — combat reports will work." : `Currently ${startup.missionTextLog ?? "not set"}.`,
        "Use the “Enable mission logging” button below, or set mission_text_log = 1 inside the [KEY = system] block of data\\startup.cfg yourself."
      );
      logDir = logDirOf(il2Root, startup);
      add(
        "logdir",
        startup.textLogFolder ? `Custom log folder (text_log_folder = "${startup.textLogFolder}")` : "Log folder (default: data\\)",
        fs.existsSync(logDir),
        logDir,
        startup.textLogFolder ? "Create this folder or fix text_log_folder — the game only writes logs into an existing folder." : undefined
      );
      if (startup.binLogFolder) {
        add("binlog", `Binary log folder (bin_log_folder = "${startup.binLogFolder}")`, true, "Detected — not used by this app, noted for completeness.");
      }
    } catch (e) {
      add("textlog", "Mission text logging", false, `Could not parse startup.cfg: ${(e as Error).message}`);
    }
  }

  const resaver = path.join(il2Root, "bin", "resaver", "MissionResaver.exe");
  add("resaver", "MissionResaver.exe (optional)", fs.existsSync(resaver), resaver,
    "Optional. The game loads .Mission source files directly; the resaver only speeds up loading.");

  const ready = checks.filter((c) => ["root", "data", "startup", "textlog"].includes(c.id)).every((c) => c.ok);
  return { il2Root, checks, startup, logDir, missionOutDir: path.join(il2Root, "data", "Missions", "FrontlineCareerGenerator"), ready };
}

/** Patches startup.cfg to enable text logging (backing the original up first). */
export function enableMissionLogging(il2Root: string): { ok: boolean; message: string } {
  const startupPath = path.join(il2Root, "data", "startup.cfg");
  if (!fs.existsSync(startupPath)) {
    return { ok: false, message: "startup.cfg not found. Run the game once so it creates its configuration." };
  }
  try {
    const original = fs.readFileSync(startupPath, "utf8");
    fs.writeFileSync(startupPath + ".fcg-backup", original, "utf8");
    fs.writeFileSync(startupPath, setSystemKeys(original, { mission_text_log: 1 }), "utf8");
    return { ok: true, message: "mission_text_log = 1 written. A backup was saved as startup.cfg.fcg-backup." };
  } catch (e) {
    return { ok: false, message: `Could not write startup.cfg: ${(e as Error).message}. Is the game running, or the file read-only?` };
  }
}
