import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { rngFor, hashSeed, Rng } from "../util/rng.js";
import { newId } from "../util/id.js";
import { addDays, toDisplayDate } from "../util/dates.js";
import {
  getCampaign,
  activePilots,
  readyAircraft,
  playerReadiness,
  mapPilot
} from "../campaign/state.js";
import {
  mayEditMission,
  mayRequestMission,
  missionAuthority,
  type FlightPosition,
  type MissionAuthority
} from "../campaign/career.js";
import {
  aircraftEligible,
  aircraftMeritRequired,
  eligiblePayloads,
  equipmentMerit
} from "../campaign/equipment.js";
import { resolveTurn, TurnReport } from "../campaign/turn.js";
import {
  applyMissionScore,
  missionScoreCareerPoints,
  scoreMissionOutcome,
  type MissionScoreReport
} from "../campaign/logistics.js";
import {
  applyLoadoutDiscipline,
  disciplinaryMissionScore,
  type DisciplineReport
} from "../campaign/discipline.js";
import { rollWeather } from "./weather.js";
import { selectMission, RationaleItem } from "./select.js";
import { planMission, MissionPlan } from "./plan.js";
import { buildBriefing } from "./brief.js";
import { validatePlan, ValidationIssue } from "./export/validate.js";
import { exportMission, missionFileBase, ExportResult } from "./export/exporter.js";
import { buildMissionFile } from "./export/missionfile.js";
import { scanLogSets, LogSet, parseLogText } from "../logs/parse.js";
import { buildAar, mergeLogSets, AarSummary } from "../logs/aar.js";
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

function primaryPilotPosition(db: Db, campaignId: string): FlightPosition {
  const row = db.get(
    `SELECT pl.flight_position
     FROM personas AS persona
     JOIN pilots AS pl ON pl.id=persona.pilot_id
     WHERE persona.campaign_id=? AND persona.is_primary=1`,
    [campaignId]
  );
  const position = String(row?.flight_position ?? "wingman");
  return ["wingman", "element_lead", "flight_lead", "squadron_commander"].includes(position)
    ? position as FlightPosition
    : "wingman";
}

export interface MissionPermissions {
  position: FlightPosition;
  authority: MissionAuthority;
  canEdit: boolean;
  canRequest: boolean;
}

export function missionPermissions(db: Db, campaignId: string): MissionPermissions {
  const position = primaryPilotPosition(db, campaignId);
  const authority = missionAuthority(position);
  return {
    position,
    authority,
    canEdit: mayEditMission(position),
    canRequest: authority !== "orders_only"
  };
}

export interface MissionTemplateOption {
  id: string;
  name: string;
  kind: string;
  requestable: boolean;
}

export function missionTemplateOptions(
  db: Db,
  world: World,
  campaignId: string
): MissionTemplateOption[] {
  const camp = getCampaign(db, campaignId);
  const persona = db.get(
    `SELECT pl.squadron_id
     FROM personas AS p
     JOIN pilots AS pl ON pl.id=p.pilot_id
     WHERE p.campaign_id=? AND p.is_primary=1`,
    [campaignId]
  );
  const squadron = persona
    ? world.squadron(String(persona.squadron_id))
    : world.squadronsOnMap(camp.mapId)[0];
  const position = primaryPilotPosition(db, campaignId);
  return world.templates().map((template) => ({
    id: template.id,
    name: template.name,
    kind: template.targetKind,
    requestable: mayRequestMission(position, template, squadron.role)
  }));
}

export function generateMission(
  db: Db,
  world: World,
  campaignId: string,
  opts: {
    squadronId?: string;
    forceTemplateId?: string;
    requestedTemplateId?: string;
    reroll?: number;
  } = {}
): MissionDraft {
  const camp = getCampaign(db, campaignId);
  const readiness = playerReadiness(db, world, campaignId);
  if (readiness.grounded) {
    throw new Error(`Grounded: ${readiness.reason} Pass a day while the rest of the squadron continues operations.`);
  }
  const persona = db.get(
    `SELECT pl.squadron_id, pl.flight_position
     FROM personas p
     JOIN pilots pl ON pl.id=p.pilot_id
     WHERE p.campaign_id=? AND p.is_primary=1`,
    [campaignId]
  );
  const squadronId = opts.squadronId ?? (persona ? String(persona.squadron_id) : world.squadronsOnMap(camp.mapId)[0].id);
  const squadron = world.squadron(squadronId);
  const position = primaryPilotPosition(db, campaignId);
  const existingDraft = currentDraft(db, campaignId);
  if (
    existingDraft &&
    ["draft", "exported"].includes(existingDraft.status) &&
    missionAuthority(position) === "orders_only" &&
    opts.forceTemplateId === undefined &&
    opts.reroll === undefined
  ) {
    throw new Error("Wingmen receive the mission assigned by operations and may not request replacement orders.");
  }
  let forcedTemplateId = opts.forceTemplateId;
  let requestedTemplateId = opts.requestedTemplateId;
  let requestWeight = 1;
  if (requestedTemplateId) {
    const requested = world.templates().find((template) => template.id === requestedTemplateId);
    if (!requested || !mayRequestMission(position, requested, squadron.role)) {
      throw new Error("Your current flight appointment does not authorize that mission request.");
    }
    if (position === "squadron_commander") {
      forcedTemplateId = requestedTemplateId;
      requestedTemplateId = undefined;
    } else {
      requestWeight = position === "flight_lead" ? 4 : 2.25;
    }
  }

  const turn = camp.turn + 1;
  const generatedThisTurn = Number(db.get(
    "SELECT COUNT(*) AS n FROM missions WHERE campaign_id=? AND turn=?",
    [campaignId, turn]
  )?.n ?? 0);
  const seed = hashSeed(camp.seed, turn, "mission", opts.reroll ?? generatedThisTurn);
  const rng = new Rng(seed);
  const weather = rollWeather(world, camp.mapId, camp.currentDate, rng.fork("weather"));
  const sel = selectMission(
    db,
    world,
    campaignId,
    squadronId,
    weather,
    rng.fork("select"),
    forcedTemplateId,
    requestedTemplateId,
    requestWeight
  );
  const plan = planMission(db, world, campaignId, squadronId, sel.template, weather, rng.fork("plan"));
  const briefing = buildBriefing(world, plan, sel.template, camp.prefs.unitSystem);

  const id = newId("msn");
  db.transaction(() => {
    db.run(
      "UPDATE missions SET status='scrubbed' WHERE campaign_id=? AND status IN ('draft','exported')",
      [campaignId]
    );
    db.run(
      `INSERT INTO missions (id, campaign_id, turn, date, time, template_id, squadron_id, seed, status, plan_json, briefing, rationale_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, campaignId, turn, camp.currentDate, plan.timeHHMM, sel.template.id, squadronId, seed, "draft",
        JSON.stringify(plan), briefing, JSON.stringify(sel.rationale)]
    );
  });
  const created = db.get("SELECT * FROM missions WHERE id=? AND campaign_id=?", [id, campaignId]);
  if (!created) throw new Error("Mission draft could not be persisted.");
  return rowToDraft(created);
}

function persistDraftPlan(
  db: Db,
  world: World,
  campaignId: string,
  missionId: string,
  mutate: (plan: MissionPlan) => void,
  enforceAssignments = false
): MissionDraft {
  const r = db.get("SELECT * FROM missions WHERE id=? AND campaign_id=?", [missionId, campaignId]);
  if (!r) throw new Error("Mission draft not found");
  const draft = rowToDraft(r);
  if (draft.status !== "draft" && draft.status !== "exported") throw new Error("This mission is already resolved.");
  mutate(draft.plan);
  if (enforceAssignments) {
    const assignmentError = validateMissionAssignments(db, world, campaignId, draft)
      .find((issue) => issue.level === "error");
    if (assignmentError) throw new Error(assignmentError.message);
  }
  const template = world.templates().find((t) => t.id === draft.templateId)!;
  const briefing = buildBriefing(world, draft.plan, template, getCampaign(db, campaignId).prefs.unitSystem);
  db.run("UPDATE missions SET plan_json=?, briefing=?, status='draft' WHERE id=?", [JSON.stringify(draft.plan), briefing, missionId]);
  return currentDraft(db, campaignId)!;
}

export function refreshDraftPlan(
  db: Db,
  world: World,
  campaignId: string,
  missionId: string
): MissionDraft {
  return persistDraftPlan(db, world, campaignId, missionId, () => undefined);
}

export function updateDraftPlan(db: Db, world: World, campaignId: string, missionId: string, mutate: (plan: MissionPlan) => void): MissionDraft {
  if (!mayEditMission(primaryPilotPosition(db, campaignId))) {
    throw new Error("Only the squadron commander may alter assigned routes, crew, aircraft, or loadouts.");
  }
  return persistDraftPlan(db, world, campaignId, missionId, mutate, true);
}

export interface CrewOption {
  pilots: Array<{
    id: string;
    name: string;
    rankId: string;
    skill: number;
    fatigue: number;
    sorties: number;
    victories: number;
    groundVictories: number;
    missionSuccesses: number;
    careerPoints: number;
    equipmentMerit: number;
    isAce: boolean;
    flightPosition: FlightPosition;
    isPlayerPersona: boolean;
  }>;
  aircraft: Array<{
    id: string;
    marking: string;
    condition: number;
    typeId: string;
    typeName: string;
    meritRequired: number;
  }>;
  payloadsByType: Record<string, Array<{
    id: number;
    name: string;
    kind: string;
    meritRequired: number;
  }>>;
  requestedPayloadKind: string;
}

export function crewOptions(db: Db, world: World, campaignId: string, draft: MissionDraft): CrewOption {
  const personas = new Set(
    db.all("SELECT pilot_id FROM personas WHERE campaign_id=?", [campaignId]).map((r) => String(r.pilot_id))
  );
  const camp = getCampaign(db, campaignId);
  const squadron = world.squadron(draft.squadronId);
  const template = world.templates().find((candidate) => candidate.id === draft.templateId);
  const aircraft = readyAircraft(db, campaignId, draft.squadronId);
  const typeIds = [...new Set(aircraft.map((item) => item.typeId))];
  return {
    pilots: activePilots(db, campaignId, draft.squadronId).map((p) => ({
      id: p.id,
      name: p.name,
      rankId: p.rankId,
      skill: p.skill,
      fatigue: p.fatigue,
      sorties: p.sorties,
      victories: p.victories,
      groundVictories: p.groundVictories,
      missionSuccesses: p.missionSuccesses,
      careerPoints: p.careerPoints,
      equipmentMerit: equipmentMerit(p),
      isAce: p.isAce,
      flightPosition: p.flightPosition,
      isPlayerPersona: personas.has(p.id)
    })),
    aircraft: aircraft.map((a) => ({
      id: a.id,
      marking: a.marking,
      condition: a.condition,
      typeId: a.typeId,
      typeName: world.aircraftType(a.typeId).name,
      meritRequired: aircraftMeritRequired(world, squadron, camp.currentDate, a.typeId)
    })),
    payloadsByType: Object.fromEntries(typeIds.map((typeId) => [
      typeId,
      world.aircraftType(typeId).payloads.map((payload) => ({
        id: payload.id,
        name: payload.name,
        kind: payload.kind,
        meritRequired: payload.meritRequired
      }))
    ])),
    requestedPayloadKind: template?.payloadKind ?? "guns"
  };
}

function validateMissionAssignments(
  db: Db,
  world: World,
  campaignId: string,
  draft: MissionDraft
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const camp = getCampaign(db, campaignId);
  const squadron = world.squadron(draft.squadronId);
  const template = world.templates().find((candidate) => candidate.id === draft.templateId);
  if (!template) {
    return [{
      level: "error",
      code: "assignment-template",
      message: `Mission template "${draft.templateId}" is not present in the active dataset.`
    }];
  }

  for (const slot of draft.plan.crew) {
    const pilotRow = db.get(
      "SELECT * FROM pilots WHERE id=? AND campaign_id=? AND squadron_id=?",
      [slot.pilotId, campaignId, draft.squadronId]
    );
    const aircraftRow = db.get(
      "SELECT * FROM aircraft WHERE id=? AND campaign_id=? AND squadron_id=?",
      [slot.aircraftId, campaignId, draft.squadronId]
    );
    if (!pilotRow || String(pilotRow.status) !== "active") {
      issues.push({
        level: "error",
        code: "assignment-pilot",
        message: `${slot.pilotName} is not an active pilot in this squadron.`
      });
      continue;
    }
    if (!aircraftRow || String(aircraftRow.status) !== "ready") {
      issues.push({
        level: "error",
        code: "assignment-aircraft",
        message: `Aircraft "${slot.marking}" is not serviceable in this squadron.`
      });
      continue;
    }

    const pilot = mapPilot(pilotRow);
    const typeId = String(aircraftRow.type_id);
    if (slot.aircraftTypeId && slot.aircraftTypeId !== typeId) {
      issues.push({
        level: "error",
        code: "assignment-aircraft-type",
        message: `${slot.pilotName}'s saved aircraft variant does not match aircraft "${slot.marking}".`
      });
      continue;
    }
    if (!aircraftEligible(world, squadron, camp.currentDate, typeId, pilot)) {
      issues.push({
        level: "error",
        code: "assignment-aircraft-merit",
        message:
          `${slot.pilotName} has equipment merit ${equipmentMerit(pilot)}, below the authorization ` +
          `for ${world.aircraftType(typeId).name}.`
      });
      continue;
    }

    const type = world.aircraftType(typeId);
    const authorizedPayload = eligiblePayloads(type, template.payloadKind, pilot)
      .find((payload) => payload.id === slot.payloadId);
    if (!authorizedPayload) {
      issues.push({
        level: "error",
        code: "assignment-payload-merit",
        message:
          `${slot.pilotName} is not authorized for payload ${slot.payloadId} on ${type.name} ` +
          `for this ${template.payloadKind} sortie.`
      });
    }
  }

  return issues;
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

  const issues = [
    ...validatePlan(world, draft.plan, camp.mapId, ownedPacks, camp.prefs.unitSystem),
    ...validateMissionAssignments(db, world, campaignId, draft)
  ];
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
  const merged = mergeLogSets(sets);
  return buildAar(world, draft.plan, merged, camp.mapId, draft.date);
}

export interface ImportOutcome {
  aar: AarSummary;
  claims: ReturnType<typeof adjudicateClaims>;
  score: MissionScoreReport;
  discipline: DisciplineReport[];
  turn: TurnReport;
  backupPath: string | null;
}

function normalizedClaimTarget(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** The renderer may suggest which claims came from the log, but the career
 *  database only trusts kills reconstructed by the core AAR parser. */
export function reconcileClaimsWithAar(
  aar: AarSummary,
  submitted: ClaimInput[]
): ClaimInput[] {
  const crewByPilot = new Map(aar.crew.map((crew) => [crew.pilotId, crew]));
  const logged = new Map<string, number>();
  for (const crew of aar.crew) {
    for (const kill of crew.airKills) {
      const key = `${crew.pilotId}\u0000air\u0000${normalizedClaimTarget(kill.targetType)}`;
      logged.set(key, (logged.get(key) ?? 0) + 1);
    }
    for (const kill of crew.groundKills) {
      const key = `${crew.pilotId}\u0000ground\u0000${normalizedClaimTarget(kill.targetType)}`;
      logged.set(key, (logged.get(key) ?? 0) + 1);
    }
  }

  return submitted.map((claim) => {
    const crew = crewByPilot.get(String(claim.pilotId));
    if (!crew) {
      throw new Error("A submitted claim names a pilot who was not assigned to this mission.");
    }
    if (!crew.tookOff) {
      throw new Error(`${crew.pilotName} did not fly this sortie and cannot submit a claim.`);
    }
    if (claim.kind !== "air" && claim.kind !== "ground") {
      throw new Error("A submitted claim has an invalid victory type.");
    }
    const target = typeof claim.target === "string" ? claim.target.trim() : "";
    if (!target) throw new Error("Every submitted claim must name a target.");

    const key = `${crew.pilotId}\u0000${claim.kind}\u0000${normalizedClaimTarget(target)}`;
    const remaining = logged.get(key) ?? 0;
    if (remaining > 0) logged.set(key, remaining - 1);
    return {
      pilotId: crew.pilotId,
      kind: claim.kind,
      target,
      logVerified: remaining > 0
    };
  });
}

function validateAarImport(
  db: Db,
  campaignId: string,
  draft: MissionDraft,
  sets: LogSet[]
): void {
  if (draft.status !== "exported" || !draft.fileBase) {
    throw new Error("Only an exported, unresolved mission can be debriefed.");
  }
  if (sets.length === 0) throw new Error("Select at least one mission log set to debrief.");

  const expected = draft.fileBase.toLowerCase();
  const submittedHashes = new Set<string>();
  for (const set of sets) {
    if (!set.missionFile.toLowerCase().includes(expected)) {
      throw new Error(
        `Log set "${set.key}" belongs to ${set.missionFile || "an unidentified mission"}, not ${draft.fileBase}.`
      );
    }
    if (submittedHashes.has(set.hash)) {
      throw new Error(`Log set "${set.key}" was selected more than once.`);
    }
    submittedHashes.add(set.hash);
    if (db.get(
      "SELECT 1 AS found FROM imported_logs WHERE campaign_id=? AND file_hash=?",
      [campaignId, set.hash]
    )) {
      throw new Error(`Log set "${set.key}" has already been imported into this career.`);
    }
  }
}

/** Applies a flown mission to the career: pilot/aircraft outcomes, adjudicated
 *  claims, journal entry — then resolves the world turn. */
export function importAar(
  db: Db, world: World, campaignId: string, missionId: string,
  sets: LogSet[], userClaims: ClaimInput[], backupDir: string
): ImportOutcome {
  const r = db.get("SELECT * FROM missions WHERE id=? AND campaign_id=?", [missionId, campaignId]);
  if (!r) throw new Error("Mission not found in this career.");
  const draft = rowToDraft(r);
  validateAarImport(db, campaignId, draft, sets);
  const camp = getCampaign(db, campaignId);
  const aar = previewAar(db, world, campaignId, missionId, sets);
  const reconciledClaims = reconcileClaimsWithAar(aar, userClaims);
  const rng = rngFor(camp.seed, camp.turn + 1, "claims");

  const survivingAirbornePilots = new Set(
    aar.crew
      .filter((crew) => crew.tookOff && !crew.pilotDied && !crew.bailedOut)
      .map((crew) => crew.pilotId)
  );
  const integrityChecks = aar.loadoutIntegrity ?? [];
  const integrityFailures = integrityChecks.filter((check) => check.status === "mismatch");
  const offendingPilots = new Set(integrityFailures.map((check) => check.pilotId));
  const adjudicated = adjudicateClaims(
    reconciledClaims,
    (claim) => [...survivingAirbornePilots].filter((pilotId) => pilotId !== claim.pilotId).length,
    rng
  )
    .map((claim) => offendingPilots.has(claim.pilotId)
      ? {
          ...claim,
          status: "denied" as const,
          notes: "voided after the combat log showed an unauthorized aircraft configuration"
        }
      : claim
    );
  const sq = world.squadron(draft.squadronId);
  const squadronState = db.get(
    "SELECT morale FROM squadron_state WHERE campaign_id=? AND squadron_id=?",
    [campaignId, draft.squadronId]
  );
  const flownPilotIds = aar.crew
    .filter((crew) => crew.tookOff)
    .map((crew) => crew.pilotId);
  const crewMorale = flownPilotIds
    .map((pilotId) => db.get("SELECT morale FROM pilots WHERE id=?", [pilotId]))
    .filter((row): row is Record<string, unknown> => row !== undefined)
    .map((row) => Number(row.morale));
  const averageCrewMorale = crewMorale.length
    ? crewMorale.reduce((total, morale) => total + morale, 0) / crewMorale.length
    : 0.5;
  const missionMorale =
    (squadronState ? Number(squadronState.morale) : 0.5) * 0.6 +
    averageCrewMorale * 0.4;
  const template = world.templates().find((candidate) => candidate.id === draft.templateId);
  const scoredOutcome = scoreMissionOutcome({
    side: sq.side,
    targetKind: draft.plan.target.kind,
    payloadKind: template?.payloadKind ?? "guns",
    morale: missionMorale,
    aar
  });
  const score = integrityFailures.length
    ? disciplinaryMissionScore(scoredOutcome, sq.side, integrityFailures)
    : scoredOutcome;
  // Discipline replaces the shared operational result, but non-offending crew
  // retain the personal credit earned by the flown outcome.
  const personalMissionSucceeded = scoredOutcome.objectiveSucceeded;
  const personalScoreCareerPoints = missionScoreCareerPoints(scoredOutcome);
  const discipline: DisciplineReport[] = [];
  const backupPath = db.backup(backupDir, `pre-aar-${camp.name.replace(/\W+/g, "_")}`);

  db.transaction(() => {
    for (const [i, c] of aar.crew.entries()) {
      const slot = draft.plan.crew[i];
      if (c.tookOff) {
        const configurationViolation = offendingPilots.has(c.pilotId);
        const missionPoints = configurationViolation
            ? 0
            : 2 +
            (c.landed ? 1 : 0) +
            (personalMissionSucceeded ? 2 : 0) +
            personalScoreCareerPoints;
        db.run(
          `UPDATE pilots
           SET sorties=sorties+1,
               mission_successes=mission_successes+?,
               lead_sorties=lead_sorties+?,
               career_points=career_points+?,
               fatigue=MIN(1.0, fatigue+0.12)
           WHERE id=?`,
          [
            personalMissionSucceeded && !configurationViolation ? 1 : 0,
            i === 0 && !configurationViolation ? 1 : 0,
            missionPoints,
            c.pilotId
          ]
        );
      }
      if (c.pilotDied) {
        db.run("UPDATE pilots SET status='kia' WHERE id=?", [c.pilotId]);
      } else if (c.bailedOut && c.bailedOverEnemy) {
        db.run("UPDATE pilots SET status='pow' WHERE id=?", [c.pilotId]);
      } else if (c.planeDamaged > 0.6 && rng.chance(0.35)) {
        db.run("UPDATE pilots SET status='wounded', wounds = wounds + 1, wound_until=? WHERE id=?", [addDays(camp.currentDate, rng.int(3, 12)), c.pilotId]);
      }
      if (slot) {
        if (c.planeLost) {
          db.run(
            `UPDATE aircraft
             SET status='destroyed', repair_until=NULL, repair_work_remaining=0
             WHERE id=?`,
            [slot.aircraftId]
          );
        } else if (c.planeDamaged > 0.15) {
          db.run(
            `UPDATE aircraft
             SET status='damaged', condition=?, repair_until=NULL, repair_work_remaining=0
             WHERE id=?`,
            [Math.max(0.2, 1 - c.planeDamaged), slot.aircraftId]
          );
        }
        if (c.tookOff) {
          db.run("UPDATE aircraft SET hours = hours + ? WHERE id=?", [aar.durationMin / 60, slot.aircraftId]);
        }
      }
    }
    for (const check of integrityFailures) {
      const report = applyLoadoutDiscipline(
        db,
        world,
        campaignId,
        missionId,
        draft.squadronId,
        camp.currentDate,
        check,
        rng.fork(`discipline-${check.pilotId}`)
      );
      discipline.push(report);
      db.run(
        `INSERT INTO events (id, campaign_id, turn, date, kind, title, body)
         VALUES (?,?,?,?,?,?,?)`,
        [
          newId("evt"),
          campaignId,
          draft.turn,
          camp.currentDate,
          "pilot",
          `Disciplinary action: ${check.pilotName}`,
          report.summary
        ]
      );
    }
    persistClaims(db, campaignId, missionId, adjudicated);
    applyMissionScore(db, campaignId, draft.squadronId, score);
    db.run(
      `UPDATE missions
       SET status='resolved', result_json=?, score=?, score_json=?, logistics_impact_json=?,
           integrity_report_json=?
       WHERE id=?`,
      [
        JSON.stringify(aar),
        score.score,
        JSON.stringify(score),
        JSON.stringify(score.impacts),
        JSON.stringify(integrityChecks),
        missionId
      ]
    );
    db.run(
      `INSERT INTO events (id, campaign_id, turn, date, kind, title, body)
       VALUES (?,?,?,?,?,?,?)`,
      [
        newId("evt"),
        campaignId,
        draft.turn,
        camp.currentDate,
        "supply",
        `${score.grade}: ${draft.templateName}`,
        `Operational score ${score.score}. ${score.summary.join(" ")}`
      ]
    );
    for (const s of sets) {
      db.run("INSERT OR IGNORE INTO imported_logs (campaign_id, mission_id, file_hash, file_name) VALUES (?,?,?,?)", [
        campaignId, missionId, s.hash, s.files.map((f) => f.split(/[\\/]/).pop()).join(", ")
      ]);
    }
    const confirmed = adjudicated.filter((c) => c.status === "confirmed");
    const journalBody = [
      draft.briefing.split("\n")[0] + ".",
      `Mission log covered roughly ${aar.durationMin} minutes. ` +
        (aar.enemyAircraftDowned ? `The flight brought down ${aar.enemyAircraftDowned} enemy aircraft. ` : "") +
        (aar.groundTargetsDestroyed ? `${aar.groundTargetsDestroyed} ground targets were destroyed. ` : ""),
      aar.friendlyEvents.join(" "),
      confirmed.length ? `Confirmed: ${confirmed.map((c) => c.target).join(", ")}.` : (reconciledClaims.length ? "No claims were confirmed." : ""),
      `Operational score ${score.score}: ${score.grade}.`,
      score.summary.join(" "),
      ...discipline.map((report) => report.summary)
    ].filter(Boolean).join("\n");
    db.run("INSERT INTO journal (id, campaign_id, date, title, body, kind) VALUES (?,?,?,?,?, 'auto')", [
      newId("jrn"), campaignId, camp.currentDate, `${draft.templateName}, ${toDisplayDate(camp.currentDate)}`, journalBody
    ]);
  });

  const flownAircraftIds = aar.crew.flatMap((crew, index) => {
    const aircraftId = draft.plan.crew[index]?.aircraftId;
    return crew.tookOff && aircraftId ? [aircraftId] : [];
  });
  const turn = resolveTurn(db, world, campaignId, {
    unavailablePilotIds: flownPilotIds,
    unavailableAircraftIds: flownAircraftIds
  });
  db.save();
  return { aar, claims: adjudicated, score, discipline, turn, backupPath };
}

/** Player skips flying: the world still moves. */
export function passTime(db: Db, world: World, campaignId: string): TurnReport {
  db.run("UPDATE missions SET status='scrubbed' WHERE campaign_id=? AND status IN ('draft','exported')", [campaignId]);
  const report = resolveTurn(db, world, campaignId);
  db.save();
  return report;
}
