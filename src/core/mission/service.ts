import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { rngFor, hashSeed, Rng } from "../util/rng.js";
import { newId } from "../util/id.js";
import { addDays, toDisplayDate } from "../util/dates.js";
import { getCampaign, activePilots, readyAircraft } from "../campaign/state.js";
import { resolveTurn, TurnReport } from "../campaign/turn.js";
import { rollWeather } from "./weather.js";
import { selectMission, RationaleItem } from "./select.js";
import { planMission, MissionPlan } from "./plan.js";
import { buildBriefing } from "./brief.js";
import { validatePlan, ValidationIssue } from "./export/validate.js";
import { exportMission, missionFileBase, ExportResult } from "./export/exporter.js";
import { buildMissionFile } from "./export/missionfile.js";
import { scanLogSets, LogSet, parseLogText } from "../logs/parse.js";
import { buildAar, AarSummary } from "../logs/aar.js";
import { adjudicateClaims, persistClaims, ClaimInput } from "../claims/claims.js";
import fs from "node:fs";

export interface MissionDraft {
  id: string;
  turn: number;
  date: string;
  templateId: string;
  templateName: string;
  squadronId: string;
  status: string;
  plan: MissionPlan;
  briefing: string;
  rationale: RationaleItem[];
  fileBase: string | null;
}

function rowToDraft(r: Record<string, unknown>): MissionDraft {
  const plan: MissionPlan = JSON.parse(String(r.plan_json));
  return {
    id: String(r.id), turn: Number(r.turn), date: String(r.date),
    templateId: String(r.template_id), templateName: plan.templateName,
    squadronId: String(r.squadron_id), status: String(r.status),
    plan, briefing: String(r.briefing),
    rationale: JSON.parse(String(r.rationale_json || "[]")),
    fileBase: r.file_base ? String(r.file_base) : null
  };
}

export function currentDraft(db: Db, campaignId: string): MissionDraft | null {
  const r = db.get("SELECT * FROM missions WHERE campaign_id=? AND status IN ('draft','exported') ORDER BY turn DESC LIMIT 1", [campaignId]);
  return r ? rowToDraft(r) : null;
}

export function generateMission(db: Db, world: World, campaignId: string, opts: { squadronId?: string; forceTemplateId?: string; reroll?: number } = {}): MissionDraft {
  const camp = getCampaign(db, campaignId);
  // Scrub any previous unflown draft for this turn.
  db.run("UPDATE missions SET status='scrubbed' WHERE campaign_id=? AND status IN ('draft','exported')", [campaignId]);

  const persona = db.get(
    "SELECT pl.squadron_id FROM personas p JOIN pilots pl ON pl.id=p.pilot_id WHERE p.campaign_id=? AND p.is_primary=1",
    [campaignId]
  );
  const squadronId = opts.squadronId ?? (persona ? String(persona.squadron_id) : world.squadronsOnMap(camp.mapId)[0].id);

  const turn = camp.turn + 1;
  const seed = hashSeed(camp.seed, turn, "mission", opts.reroll ?? 0);
  const rng = new Rng(seed);
  const weather = rollWeather(world, camp.mapId, camp.currentDate, rng.fork("weather"));
  const sel = selectMission(db, world, campaignId, squadronId, weather, rng.fork("select"), opts.forceTemplateId);
  const plan = planMission(db, world, campaignId, squadronId, sel.template, weather, rng.fork("plan"));
  const briefing = buildBriefing(world, plan, sel.template, camp.prefs.unitSystem);

  const id = newId("msn");
  db.run(
    `INSERT INTO missions (id, campaign_id, turn, date, time, template_id, squadron_id, seed, status, plan_json, briefing, rationale_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, campaignId, turn, camp.currentDate, plan.timeHHMM, sel.template.id, squadronId, seed, "draft",
      JSON.stringify(plan), briefing, JSON.stringify(sel.rationale)]
  );
  return currentDraft(db, campaignId)!;
}

export function updateDraftPlan(db: Db, world: World, campaignId: string, missionId: string, mutate: (plan: MissionPlan) => void): MissionDraft {
  const r = db.get("SELECT * FROM missions WHERE id=? AND campaign_id=?", [missionId, campaignId]);
  if (!r) throw new Error("Mission draft not found");
  const draft = rowToDraft(r);
  if (draft.status !== "draft" && draft.status !== "exported") throw new Error("This mission is already resolved.");
  mutate(draft.plan);
  const template = world.templates().find((t) => t.id === draft.templateId)!;
  const briefing = buildBriefing(world, draft.plan, template, getCampaign(db, campaignId).prefs.unitSystem);
  db.run("UPDATE missions SET plan_json=?, briefing=?, status='draft' WHERE id=?", [JSON.stringify(draft.plan), briefing, missionId]);
  return currentDraft(db, campaignId)!;
}

export interface CrewOption {
  pilots: Array<{ id: string; name: string; skill: number; fatigue: number; isPlayerPersona: boolean }>;
  aircraft: Array<{ id: string; marking: string; condition: number; typeId: string }>;
  payloads: Array<{ id: number; name: string; kind: string }>;
}

export function crewOptions(db: Db, world: World, campaignId: string, draft: MissionDraft): CrewOption {
  const personas = new Set(
    db.all("SELECT pilot_id FROM personas WHERE campaign_id=?", [campaignId]).map((r) => String(r.pilot_id))
  );
  const type = world.aircraftType(draft.plan.aircraftTypeId);
  return {
    pilots: activePilots(db, campaignId, draft.squadronId).map((p) => ({
      id: p.id, name: p.name, skill: p.skill, fatigue: p.fatigue, isPlayerPersona: personas.has(p.id)
    })),
    aircraft: readyAircraft(db, campaignId, draft.squadronId).map((a) => ({
      id: a.id, marking: a.marking, condition: a.condition, typeId: a.typeId
    })),
    payloads: type.payloads.map((p) => ({ id: p.id, name: p.name, kind: p.kind }))
  };
}

export function previewMissionText(world: World, draft: MissionDraft, mapId: string): string {
  const built = buildMissionFile(world, draft.plan, mapId, `${draft.templateName} — turn ${draft.turn}`, draft.briefing);
  return built.missionText;
}

export interface ExportOutcome {
  issues: ValidationIssue[];
  exported: ExportResult | null;
  backupPath: string | null;
}

export function exportDraft(
  db: Db, world: World, campaignId: string, missionId: string,
  il2Root: string, ownedPacks: string[], backupDir: string
): ExportOutcome {
  const r = db.get("SELECT * FROM missions WHERE id=? AND campaign_id=?", [missionId, campaignId]);
  if (!r) throw new Error("Mission draft not found");
  const draft = rowToDraft(r);
  const camp = getCampaign(db, campaignId);

  const issues = validatePlan(world, draft.plan, camp.mapId, ownedPacks, camp.prefs.unitSystem);
  if (issues.some((i) => i.level === "error")) return { issues, exported: null, backupPath: null };

  const backupPath = db.backup(backupDir, `pre-export-${camp.name.replace(/\W+/g, "_")}`);
  const fileBase = missionFileBase(camp.name, draft.turn);
  const title = `${draft.templateName} — ${toDisplayDate(draft.date)}`;
  const exported = exportMission(world, draft.plan, camp.mapId, il2Root, fileBase, title, draft.briefing, {
    runResaver: true
  });
  db.run("UPDATE missions SET status='exported', file_base=? WHERE id=?", [fileBase, missionId]);
  db.save();
  return { issues, exported, backupPath };
}

// --- After-action -----------------------------------------------------------

export interface LogCandidate {
  key: string;
  missionFile: string;
  files: string[];
  hash: string;
  matchesDraft: boolean;
  alreadyImported: boolean;
}

export function findLogCandidates(db: Db, campaignId: string, logDir: string, draft: MissionDraft | null): LogCandidate[] {
  const imported = new Set(db.all("SELECT file_hash FROM imported_logs WHERE campaign_id=?", [campaignId]).map((r) => String(r.file_hash)));
  return scanLogSets(logDir).slice(0, 25).map((s) => ({
    key: s.key,
    missionFile: s.missionFile,
    files: s.files,
    hash: s.hash,
    matchesDraft: Boolean(draft?.fileBase && s.missionFile.toLowerCase().includes(draft.fileBase.toLowerCase())),
    alreadyImported: imported.has(s.hash)
  }));
}

export function loadLogSet(files: string[]): LogSet {
  const raw = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  const set = parseLogText(raw, files[0] ?? "manual", files);
  if (!set) throw new Error("Those files contain no parseable IL-2 mission log lines.");
  return set;
}

export function previewAar(db: Db, world: World, campaignId: string, missionId: string, sets: LogSet[]): AarSummary {
  const r = db.get("SELECT * FROM missions WHERE id=? AND campaign_id=?", [missionId, campaignId]);
  if (!r) throw new Error("Mission not found");
  const draft = rowToDraft(r);
  const camp = getCampaign(db, campaignId);
  // Merge multiple log sets (coop: host + remote players) by concatenating lines.
  const merged: LogSet = sets.length === 1 ? sets[0] : {
    key: sets.map((s) => s.key).join("+"),
    files: sets.flatMap((s) => s.files),
    hash: sets.map((s) => s.hash).join("+"),
    missionFile: sets[0].missionFile,
    gameDate: sets[0].gameDate,
    lines: sets.flatMap((s) => s.lines).sort((a, b) => a.tick - b.tick)
  };
  return buildAar(world, draft.plan, merged, camp.mapId, draft.date);
}

export interface ImportOutcome {
  aar: AarSummary;
  claims: ReturnType<typeof adjudicateClaims>;
  turn: TurnReport;
  backupPath: string | null;
}

/** Applies a flown mission to the career: pilot/aircraft outcomes, adjudicated
 *  claims, journal entry — then resolves the world turn. */
export function importAar(
  db: Db, world: World, campaignId: string, missionId: string,
  sets: LogSet[], userClaims: ClaimInput[], backupDir: string
): ImportOutcome {
  const camp = getCampaign(db, campaignId);
  const backupPath = db.backup(backupDir, `pre-aar-${camp.name.replace(/\W+/g, "_")}`);
  const aar = previewAar(db, world, campaignId, missionId, sets);
  const r = db.get("SELECT * FROM missions WHERE id=?", [missionId])!;
  const draft = rowToDraft(r);
  const rng = rngFor(camp.seed, camp.turn + 1, "claims");

  const witnesses = aar.crew.filter((c) => !c.pilotDied && !c.bailedOut).length - 1;
  const adjudicated = adjudicateClaims(userClaims, Math.max(0, witnesses), rng);

  db.transaction(() => {
    for (const [i, c] of aar.crew.entries()) {
      const slot = draft.plan.crew[i];
      db.run("UPDATE pilots SET sorties = sorties + 1, fatigue = MIN(1.0, fatigue + 0.12) WHERE id=?", [c.pilotId]);
      if (c.pilotDied) {
        db.run("UPDATE pilots SET status='kia' WHERE id=?", [c.pilotId]);
      } else if (c.bailedOut && c.bailedOverEnemy) {
        db.run("UPDATE pilots SET status='pow' WHERE id=?", [c.pilotId]);
      } else if (c.planeDamaged > 0.6 && rng.chance(0.35)) {
        db.run("UPDATE pilots SET status='wounded', wounds = wounds + 1, wound_until=? WHERE id=?", [addDays(camp.currentDate, rng.int(3, 12)), c.pilotId]);
      }
      if (slot) {
        if (c.planeLost) db.run("UPDATE aircraft SET status='destroyed' WHERE id=?", [slot.aircraftId]);
        else if (c.planeDamaged > 0.15) db.run("UPDATE aircraft SET status='damaged', condition=? WHERE id=?", [Math.max(0.2, 1 - c.planeDamaged), slot.aircraftId]);
        db.run("UPDATE aircraft SET hours = hours + ? WHERE id=?", [aar.durationMin / 60, slot.aircraftId]);
      }
    }
    persistClaims(db, campaignId, missionId, adjudicated);
    db.run("UPDATE missions SET status='resolved', result_json=? WHERE id=?", [JSON.stringify(aar), missionId]);
    for (const s of sets) {
      db.run("INSERT OR IGNORE INTO imported_logs (campaign_id, mission_id, file_hash, file_name) VALUES (?,?,?,?)", [
        campaignId, missionId, s.hash, s.files.map((f) => f.split(/[\\/]/).pop()).join(", ")
      ]);
    }
    const confirmed = adjudicated.filter((c) => c.status === "confirmed");
    const journalBody = [
      draft.briefing.split("\n")[0] + ".",
      `Airborne roughly ${aar.durationMin} minutes. ` +
        (aar.enemyAircraftDowned ? `The flight brought down ${aar.enemyAircraftDowned} enemy aircraft. ` : "") +
        (aar.groundTargetsDestroyed ? `${aar.groundTargetsDestroyed} ground targets were destroyed. ` : ""),
      aar.friendlyEvents.join(" "),
      confirmed.length ? `Confirmed: ${confirmed.map((c) => c.target).join(", ")}.` : (userClaims.length ? "No claims were confirmed." : "")
    ].filter(Boolean).join("\n");
    db.run("INSERT INTO journal (id, campaign_id, date, title, body, kind) VALUES (?,?,?,?,?, 'auto')", [
      newId("jrn"), campaignId, camp.currentDate, `${draft.templateName}, ${toDisplayDate(camp.currentDate)}`, journalBody
    ]);
  });

  const turn = resolveTurn(db, world, campaignId);
  db.save();
  return { aar, claims: adjudicated, turn, backupPath };
}

/** Player skips flying: the world still moves. */
export function passTime(db: Db, world: World, campaignId: string): TurnReport {
  db.run("UPDATE missions SET status='scrubbed' WHERE campaign_id=? AND status IN ('draft','exported')", [campaignId]);
  const report = resolveTurn(db, world, campaignId);
  db.save();
  return report;
}
