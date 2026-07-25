import fs from "node:fs";
import path from "node:path";
import { Db } from "../db/database.js";
import { LogSet, scanLogSets, parseLogText } from "./parse.js";

/**
 * Finds mission log sets that belong to a given exported mission and imports
 * them exactly once (hash-based dedupe, so re-scanning a folder is safe).
 *
 * The game names log files missionReport(YYYY-MM-DD_HH-MM-SS)[N].txt and, by
 * default, writes them straight into the data folder. Custom folders come from
 * text_log_folder in startup.cfg — the diagnostics page surfaces both.
 */

export interface ImportCandidate {
  set: LogSet;
  alreadyImported: boolean;
  matchesMission: boolean;
}

function setMatchesFileBase(set: LogSet, fileBase: string): boolean {
  // MFile looks like "Missions\FrontlineCareerGenerator\FCG_xxx_T001.msnbin"
  // (or .Mission when flown from source). Compare on the base name.
  return set.missionFile.toLowerCase().includes(fileBase.toLowerCase());
}

export function findCandidates(db: Db, campaignId: string, fileBase: string, logDirs: string[]): ImportCandidate[] {
  const seen = new Set<string>();
  const out: ImportCandidate[] = [];
  for (const dir of logDirs) {
    for (const set of scanLogSets(dir)) {
      if (seen.has(set.hash)) continue;
      seen.add(set.hash);
      const row = db.get("SELECT file_hash FROM imported_logs WHERE campaign_id=? AND file_hash=?", [campaignId, set.hash]);
      out.push({ set, alreadyImported: !!row, matchesMission: setMatchesFileBase(set, fileBase) });
    }
  }
  // Matching, un-imported sets first; then newest.
  out.sort((a, b) => {
    const am = a.matchesMission && !a.alreadyImported ? 0 : 1;
    const bm = b.matchesMission && !b.alreadyImported ? 0 : 1;
    if (am !== bm) return am - bm;
    return a.set.key < b.set.key ? 1 : -1;
  });
  return out;
}

/** Loads specific files chosen by the user (e.g. a coop teammate's logs sent by
 *  zip/Discord). Files sharing a timestamp key are stitched together. */
export function loadLooseFiles(paths: string[]): LogSet[] {
  const groups = new Map<string, string[]>();
  for (const p of paths) {
    const m = path.basename(p).match(/^missionReport\((.+?)\)\[(\d+)\]\.txt$/i);
    const key = m ? m[1] : path.basename(p);
    const arr = groups.get(key) ?? [];
    arr.push(p);
    groups.set(key, arr);
  }
  const sets: LogSet[] = [];
  for (const [key, files] of groups) {
    files.sort((a, b) => {
      const na = Number(a.match(/\[(\d+)\]/)?.[1] ?? 0);
      const nb = Number(b.match(/\[(\d+)\]/)?.[1] ?? 0);
      return na - nb;
    });
    const raw = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    const set = parseLogText(raw, key, files);
    if (set) sets.push(set);
  }
  return sets;
}

export function markImported(db: Db, campaignId: string, missionId: string, set: LogSet): void {
  db.run(
    "INSERT OR IGNORE INTO imported_logs (campaign_id, mission_id, file_hash, file_name) VALUES (?,?,?,?)",
    [campaignId, missionId, set.hash, set.files.map((f) => path.basename(f)).join(";")]
  );
}

/** Coop: several players each produce a log set for the same sortie. The host
 *  merges them into one synthetic set; duplicate lines collapse, events union. */
export function mergeLogSets(sets: LogSet[]): LogSet {
  if (sets.length === 1) return sets[0];
  const seen = new Set<string>();
  const lines = [] as LogSet["lines"];
  for (const s of sets) {
    for (const l of s.lines) {
      const sig = `${l.tick}|${l.atype}|${JSON.stringify(l.kv)}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      lines.push(l);
    }
  }
  lines.sort((a, b) => a.tick - b.tick);
  return {
    key: sets.map((s) => s.key).join("+"),
    files: sets.flatMap((s) => s.files),
    hash: sets.map((s) => s.hash).join("+").slice(0, 40),
    missionFile: sets[0].missionFile,
    gameDate: sets[0].gameDate,
    lines
  };
}
