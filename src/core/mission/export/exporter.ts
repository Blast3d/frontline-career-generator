import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { World } from "../../data/loader.js";
import type { MissionPlan } from "../plan.js";
import { buildMissionFile } from "./missionfile.js";
import { writeLanguageFiles } from "./localization.js";

export const MISSION_SUBDIR = path.join("data", "Missions", "FrontlineCareerGenerator");

export interface ExportResult {
  missionPath: string;
  files: string[];
  resaver: { attempted: boolean; ok: boolean; output: string };
  missionCache: { invalidated: boolean; warning: string };
}

export function missionFileBase(campaignName: string, turn: number): string {
  const safe = campaignName.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40);
  return `FCG_${safe}_T${String(turn).padStart(3, "0")}`;
}

function invalidateMissionTreeCache(il2Root: string): ExportResult["missionCache"] {
  const cachePath = path.join(il2Root, "data", "mtreecache.eng");
  if (!fs.existsSync(cachePath)) return { invalidated: false, warning: "" };

  try {
    fs.unlinkSync(cachePath);
    return { invalidated: true, warning: "" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      invalidated: false,
      warning: `IL-2 mission cache could not be refreshed. Close IL-2, remove ${cachePath}, and relaunch the game. ${message}`
    };
  }
}

/** Writes the flyable mission into the user's IL-2 install. Resaver compiles the
 *  .msnbin/.list files IL-2 uses to list and load the mission reliably. */
export function exportMission(
  world: World,
  plan: MissionPlan,
  mapId: string,
  il2Root: string,
  fileBase: string,
  missionTitle: string,
  briefing: string,
  options: { runResaver: boolean }
): ExportResult {
  const outDir = path.join(il2Root, MISSION_SUBDIR);
  fs.mkdirSync(outDir, { recursive: true });

  const built = buildMissionFile(world, plan, mapId, missionTitle, briefing);
  const missionPath = path.join(outDir, `${fileBase}.Mission`);
  fs.writeFileSync(missionPath, built.missionText, "utf8");
  const langFiles = writeLanguageFiles(path.join(outDir, fileBase), built.lcStrings);

  const result: ExportResult = {
    missionPath,
    files: [missionPath, ...langFiles],
    resaver: { attempted: false, ok: true, output: "" },
    missionCache: invalidateMissionTreeCache(il2Root)
  };

  if (options.runResaver) {
    const resaver = path.join(il2Root, "bin", "resaver", "MissionResaver.exe");
    result.resaver.attempted = true;
    if (!fs.existsSync(resaver)) {
      result.resaver.ok = false;
      result.resaver.output = `MissionResaver.exe not found at ${resaver}. The .Mission file still works — the game compiles it on load.`;
    } else {
      const proc = spawnSync(resaver, ["-d", path.join(il2Root, "data"), "-f", missionPath], {
        encoding: "utf8",
        cwd: path.dirname(resaver),
        timeout: 180000
      });
      result.resaver.ok = proc.status === 0;
      result.resaver.output = [proc.stdout, proc.stderr].filter(Boolean).join("\n").slice(-4000);
      const msnbin = path.join(outDir, `${fileBase}.msnbin`);
      const list = path.join(outDir, `${fileBase}.list`);
      if (fs.existsSync(msnbin)) result.files.push(msnbin);
      if (fs.existsSync(list)) result.files.push(list);
    }
  }
  return result;
}

/** Coop package: copies the mission set plus a campaign snapshot into a folder the
 *  host can send to other players; their logs come back for after-action merging. */
export function exportCoopPackage(files: string[], snapshotJson: string, destDir: string): string {
  fs.mkdirSync(destDir, { recursive: true });
  for (const f of files) {
    if (fs.existsSync(f)) fs.copyFileSync(f, path.join(destDir, path.basename(f)));
  }
  fs.writeFileSync(path.join(destDir, "campaign-snapshot.json"), snapshotJson, "utf8");
  fs.writeFileSync(
    path.join(destDir, "README.txt"),
    "Frontline Career Generator — coop mission package\n" +
      "1. Every player copies the mission files into data/Missions/FrontlineCareerGenerator (or data/Multiplayer/Cooperative for a coop host).\n" +
      "2. Fly the mission together.\n" +
      "3. Each remote player sends their missionReport(...).txt log files back to the host.\n" +
      "4. The host imports all log sets on the After-Action screen before resolving the turn.\n",
    "utf8"
  );
  return destDir;
}
