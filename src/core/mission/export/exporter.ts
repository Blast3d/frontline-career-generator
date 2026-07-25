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
}

export function missionFileBase(campaignName: string, turn: number): string {
  const safe = campaignName.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40);
  return `FCG_${safe}_T${String(turn).padStart(3, "0")}`;
}

/** Writes the flyable mission into the user's IL-2 install. The game loads source
 *  .Mission text directly; the optional resaver step compiles .msnbin for faster
 *  loading (bin\resaver\MissionResaver.exe from the user's own install). */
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
    resaver: { attempted: false, ok: true, output: "" }
  };

  if (options.runResaver) {
    const resaver = path.join(il2Root, "bin", "resaver", "MissionResaver.exe");
    result.resaver.attempted = true;
    if (!fs.existsSync(resaver)) {
      result.resaver.ok = false;
      result.resaver.output = `MissionResaver.exe not found at ${resaver}. The .Mission file still works — the game compiles it on load.`;
    } else {
      const proc = spawnSync(resaver, ["-t", "-d", path.join(il2Root, "data"), "-f", missionPath], {
        encoding: "utf8",
        timeout: 180000
      });
      result.resaver.ok = proc.status === 0;
      result.resaver.output = [proc.stdout, proc.stderr].filter(Boolean).join("\n").slice(-4000);
      const msnbin = path.join(outDir, `${fileBase}.msnbin`);
      if (fs.existsSync(msnbin)) result.files.push(msnbin);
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
