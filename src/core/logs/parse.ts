import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/** Parser for IL-2 GB mission text logs: files named
 *    missionReport(YYYY-MM-DD_HH-MM-SS)[N].txt
 *  written into <data> (or the custom text_log_folder). Each line is
 *    T:<tick> AType:<n> KEY:value ... POS(x,y,z)
 *  Ticks run at 50/sec. AType meanings (community-documented):
 *    0 mission start · 1 hit · 2 damage · 3 kill · 4 player sortie end · 5 takeoff
 *    6 landing · 7 mission end · 8 objective · 9 airfield info · 10 player plane
 *    11 group init · 12 object spawned · 13/14 influence areas · 15 log version
 *    16 object despawn · 17 pos update · 18 bail-out · 19 round end · 20 join · 21 leave */

export interface LogLine {
  tick: number;
  atype: number;
  kv: Record<string, string>;
  pos?: { x: number; y: number; z: number };
}

export interface LogSet {
  key: string;         // the (timestamp) group key
  files: string[];
  hash: string;
  missionFile: string; // MFile from AType:0
  gameDate?: string;
  lines: LogLine[];
}

const NAME_RE = /^missionReport\((.+?)\)\[(\d+)\]\.txt$/i;

/** IL-2 can append shutdown/noise records after AType:7. They belong to no
 * active sortie and must never influence the debrief. Keep the terminal line
 * itself so mission duration remains available. */
export function trimAfterMissionEnd(lines: readonly LogLine[]): LogLine[] {
  const endIndex = lines.findIndex((line) => line.atype === 7);
  return endIndex < 0 ? [...lines] : lines.slice(0, endIndex + 1);
}

export function parseLogLine(line: string): LogLine | null {
  const m = line.match(/^T:(-?\d+)\s+AType:(\d+)\s*(.*)$/);
  if (!m) return null;
  const rest = m[3];
  const kv: Record<string, string> = {};
  let pos: LogLine["pos"];
  const posMatch = rest.match(/POS\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/);
  if (posMatch) pos = { x: Number(posMatch[1]), y: Number(posMatch[2]), z: Number(posMatch[3]) };
  // KEY:value pairs; IL-2 mixes key casing (for example MFile/GDate).
  // Normalize keys so callers do not need to know which spelling a log used.
  const kvRe = /([A-Za-z][A-Za-z0-9_]*):((?:(?!\s[A-Za-z][A-Za-z0-9_]*:).)*)/g;
  let mm: RegExpExecArray | null;
  while ((mm = kvRe.exec(rest.replace(/POS\([^)]*\)/, "")))) {
    kv[mm[1].toUpperCase()] = mm[2].trim();
  }
  return { tick: Number(m[1]), atype: Number(m[2]), kv, pos };
}

/** Scan a folder for log sets, newest first. Multi-part files with the same
 *  timestamp are stitched in [N] order. */
export function scanLogSets(logDir: string): LogSet[] {
  if (!fs.existsSync(logDir)) return [];
  const groups = new Map<string, Array<{ n: number; file: string }>>();
  for (const f of fs.readdirSync(logDir)) {
    const m = f.match(NAME_RE);
    if (!m) continue;
    const arr = groups.get(m[1]) ?? [];
    arr.push({ n: Number(m[2]), file: path.join(logDir, f) });
    groups.set(m[1], arr);
  }
  const sets: LogSet[] = [];
  for (const [key, files] of groups) {
    files.sort((a, b) => a.n - b.n);
    const raw = files.map((f) => fs.readFileSync(f.file, "utf8")).join("\n");
    const set = parseLogText(raw, key, files.map((f) => f.file));
    if (set) sets.push(set);
  }
  sets.sort((a, b) => (a.key < b.key ? 1 : -1));
  return sets;
}

export function parseLogText(raw: string, key: string, files: string[]): LogSet | null {
  const parsedLines: LogLine[] = [];
  for (const l of raw.split(/\r?\n/)) {
    const parsed = parseLogLine(l.trim());
    if (parsed) parsedLines.push(parsed);
  }
  const lines = trimAfterMissionEnd(parsedLines);
  if (lines.length === 0) return null;
  const start = lines.find((l) => l.atype === 0);
  return {
    key,
    files,
    hash: crypto.createHash("sha1").update(raw).digest("hex"),
    missionFile: start?.kv["MFILE"] ?? "",
    gameDate: start?.kv["GDATE"],
    lines
  };
}

// ---------------------------------------------------------------------------

export interface TrackedObject {
  id: number;
  type: string;
  country: number;
  name: string;
  parentId: number;   // pilots/gunners parent to their plane; -1 otherwise
  isPlane: boolean;
}

export interface SortieEvents {
  objects: Map<number, TrackedObject>;
  playerPlanes: Array<{
    planeId: number;
    pilotBotId: number;
    name: string;
    type: string;
    country: number;
    payloadId?: number;
    wmMask?: number;
    fuel?: number;
  }>;
  takeoffs: Array<{ tick: number; planeId: number }>;
  landings: Array<{ tick: number; planeId: number }>;
  hits: Array<{ tick: number; attackerId: number; targetId: number; ammo: string }>;
  damages: Array<{ tick: number; attackerId: number; targetId: number; amount: number }>;
  kills: Array<{ tick: number; attackerId: number; targetId: number }>;
  bailouts: Array<{ tick: number; botId: number; parentId: number; pos?: { x: number; z: number } }>;
  sortieEnds: Array<{ tick: number; planeId: number; pilotId: number; bullets: number; bombs: number }>;
  objectives: Array<{ tick: number; success: boolean; coalition: number }>;
  missionEndTick: number | null;
}

const num = (s: string | undefined, d = -1): number => (s === undefined || s === "" ? d : Number(s));

export function extractEvents(set: LogSet): SortieEvents {
  const ev: SortieEvents = {
    objects: new Map(),
    playerPlanes: [],
    takeoffs: [], landings: [], hits: [], damages: [], kills: [],
    bailouts: [], sortieEnds: [], objectives: [], missionEndTick: null
  };
  for (const l of set.lines) {
    const k = l.kv;
    switch (l.atype) {
      case 12: {
        const id = num(k.ID);
        if (id >= 0) {
          const type = k.TYPE ?? "";
          ev.objects.set(id, {
            id, type,
            country: num(k.COUNTRY, 0),
            name: k.NAME ?? "",
            parentId: num(k.PID, -1),
            isPlane: !/^Bot|^bot|vehicle|turret|block/i.test(type)
          });
        }
        break;
      }
      case 10:
        ev.playerPlanes.push({
          planeId: num(k.PLID), pilotBotId: num(k.PID),
          name: k.NAME ?? "", type: k.TYPE ?? "", country: num(k.COUNTRY, 0),
          payloadId: k.PAYLOAD === undefined ? undefined : num(k.PAYLOAD),
          wmMask: k.WM === undefined ? undefined : num(k.WM),
          fuel: k.FUEL === undefined ? undefined : Number(k.FUEL)
        });
        break;
      case 5: ev.takeoffs.push({ tick: l.tick, planeId: num(k.PID) }); break;
      case 6: ev.landings.push({ tick: l.tick, planeId: num(k.PID) }); break;
      case 1: ev.hits.push({ tick: l.tick, attackerId: num(k.AID), targetId: num(k.TID), ammo: k.AMMO ?? "" }); break;
      case 2: ev.damages.push({ tick: l.tick, attackerId: num(k.AID), targetId: num(k.TID), amount: Number(k.DMG ?? 0) }); break;
      case 3: ev.kills.push({ tick: l.tick, attackerId: num(k.AID), targetId: num(k.TID) }); break;
      case 18: ev.bailouts.push({ tick: l.tick, botId: num(k.BOTID), parentId: num(k.PARENTID ?? k.PARENT, -1), pos: l.pos ? { x: l.pos.x, z: l.pos.z } : undefined }); break;
      case 4: ev.sortieEnds.push({ tick: l.tick, planeId: num(k.PLID), pilotId: num(k.PID), bullets: num(k.BUL, 0), bombs: num(k.BOMB, 0) }); break;
      case 8: ev.objectives.push({ tick: l.tick, success: num(k.RES, 0) === 1, coalition: num(k.COAL, 0) }); break;
      case 7: ev.missionEndTick = l.tick; break;
    }
  }
  return ev;
}

export function ticksToMinutes(ticks: number): number {
  return Math.round(ticks / 50 / 60);
}
