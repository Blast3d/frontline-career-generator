import { Db, Row } from "../db/database.js";
import { World } from "../data/loader.js";
import type { CampaignPrefs } from "./create.js";
import { DEFAULT_PREFS, normalizeCampaignPrefs } from "./create.js";
import type { FlightPosition } from "./career.js";
import type { OperationalAssessment } from "./operations.js";
import { normalizeTheaterPosture, type TheaterPosture } from "./victory.js";
import {
  fieldServicePolicy,
  resourcesForSide,
  type FieldServicePolicy
} from "./logistics.js";
import { aircraftEligible } from "./equipment.js";
import { cleanupCampaignIntel } from "./intel.js";
import {
  squadronOperationalViability,
  type SquadronOperationalViability
} from "./viability.js";

export interface CampaignRow {
  id: string;
  name: string;
  dataset: string;
  mapId: string;
  seed: number;
  startDate: string;
  currentDate: string;
  turn: number;
  mode: string;
  frontShiftM: number;
  supplyAllied: number;
  supplyAxis: number;
  fuelAllied: number;
  fuelAxis: number;
  munitionsAllied: number;
  munitionsAxis: number;
  logisticsMomentumAllied: number;
  logisticsMomentumAxis: number;
  prefs: CampaignPrefs;
  status: string;
  theaterPosture: TheaterPosture;
  lastAssessment: OperationalAssessment | null;
}

export interface PilotRow {
  id: string;
  squadronId: string;
  name: string;
  rankId: string;
  isPlayer: boolean;
  aceRef: string | null;
  isAce: boolean;
  aceSince: string | null;
  skill: number;
  fatigue: number;
  morale: number;
  status: string;
  wounds: number;
  woundUntil: string | null;
  sorties: number;
  victories: number;
  groundVictories: number;
  claimsDenied: number;
  careerPoints: number;
  missionSuccesses: number;
  simulatedSorties: number;
  leadSorties: number;
  flightPosition: FlightPosition;
  integrityStrikes: number;
  awards: string[];
  joinedDate: string;
}

export interface AircraftRow {
  id: string;
  squadronId: string;
  typeId: string;
  marking: string;
  status: string;
  condition: number;
  repairUntil: string | null;
  repairWorkRemaining: number;
  hours: number;
  arrivedDate: string;
}

export function mapCampaign(r: Row): CampaignRow {
  let prefs: CampaignPrefs;
  try {
    prefs = normalizeCampaignPrefs(JSON.parse(String(r.prefs_json)), DEFAULT_PREFS);
  } catch {
    prefs = { ...DEFAULT_PREFS };
  }
  let posture: TheaterPosture;
  try {
    posture = normalizeTheaterPosture(JSON.parse(String(r.theater_posture_json ?? "{}")));
  } catch {
    posture = normalizeTheaterPosture({});
  }
  let lastAssessment: OperationalAssessment | null = null;
  try {
    if (r.last_assessment_json) {
      lastAssessment = JSON.parse(String(r.last_assessment_json)) as OperationalAssessment;
    }
  } catch {
    lastAssessment = null;
  }
  return {
    id: String(r.id), name: String(r.name), dataset: String(r.dataset), mapId: String(r.map_id),
    seed: Number(r.seed), startDate: String(r.start_date), currentDate: String(r.current_date),
    turn: Number(r.turn), mode: String(r.mode), frontShiftM: Number(r.front_shift_m),
    supplyAllied: Number(r.supply_allied), supplyAxis: Number(r.supply_axis),
    fuelAllied: Number(r.fuel_allied), fuelAxis: Number(r.fuel_axis),
    munitionsAllied: Number(r.munitions_allied), munitionsAxis: Number(r.munitions_axis),
    logisticsMomentumAllied: Number(r.logistics_momentum_allied),
    logisticsMomentumAxis: Number(r.logistics_momentum_axis),
    prefs, status: String(r.status),
    theaterPosture: posture,
    lastAssessment
  };
}

export function mapPilot(r: Row): PilotRow {
  return {
    id: String(r.id), squadronId: String(r.squadron_id), name: String(r.name), rankId: String(r.rank_id),
    isPlayer: Number(r.is_player) === 1, aceRef: r.ace_ref ? String(r.ace_ref) : null,
    isAce: Number(r.is_ace) === 1, aceSince: r.ace_since ? String(r.ace_since) : null,
    skill: Number(r.skill), fatigue: Number(r.fatigue), morale: Number(r.morale), status: String(r.status),
    wounds: Number(r.wounds), woundUntil: r.wound_until ? String(r.wound_until) : null,
    sorties: Number(r.sorties), victories: Number(r.victories), groundVictories: Number(r.ground_victories),
    claimsDenied: Number(r.claims_denied), careerPoints: Number(r.career_points),
    missionSuccesses: Number(r.mission_successes), simulatedSorties: Number(r.simulated_sorties),
    leadSorties: Number(r.lead_sorties),
    flightPosition: ["wingman", "element_lead", "flight_lead", "squadron_commander"].includes(String(r.flight_position))
      ? String(r.flight_position) as FlightPosition
      : "wingman",
    integrityStrikes: Number(r.integrity_strikes),
    awards: JSON.parse(String(r.awards_json || "[]")),
    joinedDate: String(r.joined_date)
  };
}

export function mapAircraft(r: Row): AircraftRow {
  return {
    id: String(r.id), squadronId: String(r.squadron_id), typeId: String(r.type_id), marking: String(r.marking),
    status: String(r.status), condition: Number(r.condition),
    repairUntil: r.repair_until ? String(r.repair_until) : null,
    repairWorkRemaining: Number(r.repair_work_remaining),
    hours: Number(r.hours), arrivedDate: String(r.arrived_date)
  };
}

export function getCampaign(db: Db, id: string): CampaignRow {
  const r = db.get("SELECT * FROM campaigns WHERE id=?", [id]);
  if (!r) throw new Error("Campaign not found");
  return mapCampaign(r);
}

export function listCampaigns(db: Db): CampaignRow[] {
  return db.all("SELECT * FROM campaigns ORDER BY created_at DESC").map(mapCampaign);
}

export function pilotsOf(db: Db, campaignId: string, squadronId?: string): PilotRow[] {
  return squadronId
    ? db.all("SELECT * FROM pilots WHERE campaign_id=? AND squadron_id=? ORDER BY victories DESC, name", [campaignId, squadronId]).map(mapPilot)
    : db.all("SELECT * FROM pilots WHERE campaign_id=? ORDER BY squadron_id, victories DESC", [campaignId]).map(mapPilot);
}

export function aircraftOf(db: Db, campaignId: string, squadronId?: string): AircraftRow[] {
  return squadronId
    ? db.all("SELECT * FROM aircraft WHERE campaign_id=? AND squadron_id=? ORDER BY marking", [campaignId, squadronId]).map(mapAircraft)
    : db.all("SELECT * FROM aircraft WHERE campaign_id=? ORDER BY squadron_id, marking", [campaignId]).map(mapAircraft);
}

export function readyAircraft(db: Db, campaignId: string, squadronId: string): AircraftRow[] {
  return db
    .all("SELECT * FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status='ready' ORDER BY condition DESC, hours ASC, marking", [campaignId, squadronId])
    .map(mapAircraft);
}

export function activePilots(db: Db, campaignId: string, squadronId: string): PilotRow[] {
  return db
    .all("SELECT * FROM pilots WHERE campaign_id=? AND squadron_id=? AND status='active' ORDER BY is_player DESC, skill DESC", [campaignId, squadronId])
    .map(mapPilot);
}

export interface PlayerReadiness {
  grounded: boolean;
  reason: string | null;
  pilotStatus: string;
  squadronId: string;
  readyAircraft: number;
  authorizedAircraft: number;
  activePilots: number;
  nextAircraftEta: string | null;
  nextPilotEta: string | null;
  nextRepairEta: string | null;
  aircraftInRepair: number;
  supply: number;
  fuel: number;
  munitions: number;
  logisticsMomentum: number;
  squadronMorale: number;
  fieldService: FieldServicePolicy;
  operationalViability: SquadronOperationalViability | null;
}

export function playerReadiness(db: Db, world: World, campaignId: string): PlayerReadiness {
  const camp = getCampaign(db, campaignId);
  const persona = db.get(
    `SELECT pl.* FROM personas p
     JOIN pilots pl ON pl.id=p.pilot_id
     WHERE p.campaign_id=? AND p.is_primary=1`,
    [campaignId]
  );
  if (!persona) {
    return {
      grounded: true,
      reason: "No primary pilot is assigned to this career.",
      pilotStatus: "missing",
      squadronId: "",
      readyAircraft: 0,
      authorizedAircraft: 0,
      activePilots: 0,
      nextAircraftEta: null,
      nextPilotEta: null,
      nextRepairEta: null,
      aircraftInRepair: 0,
      supply: 0,
      fuel: 0,
      munitions: 0,
      logisticsMomentum: 0,
      squadronMorale: 0,
      fieldService: fieldServicePolicy({ supply: 0, fuel: 0, munitions: 0, momentum: 0 }),
      operationalViability: null
    };
  }

  const squadronId = String(persona.squadron_id);
  const squadron = world.squadron(squadronId);
  const readyRows = readyAircraft(db, campaignId, squadronId);
  const operationalViability = squadronOperationalViability(
    db,
    world,
    campaignId,
    squadronId,
    camp.currentDate
  );
  const ready = operationalViability.readyAirframes;
  const primaryPilot = mapPilot(persona);
  const authorizedReady = readyRows.filter((aircraft) =>
    aircraftEligible(
      world,
      squadron,
      camp.currentDate,
      aircraft.typeId,
      primaryPilot
    )
  ).length;
  const active = Number(db.get(
    "SELECT COUNT(*) AS n FROM pilots WHERE campaign_id=? AND squadron_id=? AND status='active'",
    [campaignId, squadronId]
  )?.n ?? 0);
  const nextAircraft = db.get(
    `SELECT eta_date FROM replacements
     WHERE campaign_id=? AND squadron_id=? AND kind='aircraft' AND stage!='arrived'
     ORDER BY eta_date LIMIT 1`,
    [campaignId, squadronId]
  );
  const nextPilot = db.get(
    `SELECT eta_date FROM replacements
     WHERE campaign_id=? AND squadron_id=? AND kind='pilot' AND stage!='arrived'
     ORDER BY eta_date LIMIT 1`,
    [campaignId, squadronId]
  );
  const nextRepair = db.get(
    `SELECT repair_until FROM aircraft
     WHERE campaign_id=? AND squadron_id=? AND status IN ('damaged','repair')
     ORDER BY CASE WHEN repair_until IS NULL THEN 1 ELSE 0 END, repair_until LIMIT 1`,
    [campaignId, squadronId]
  );
  const aircraftInRepair = Number(db.get(
    `SELECT COUNT(*) AS n FROM aircraft
     WHERE campaign_id=? AND squadron_id=? AND status IN ('damaged','repair')`,
    [campaignId, squadronId]
  )?.n ?? 0);
  const squadronState = db.get(
    "SELECT morale FROM squadron_state WHERE campaign_id=? AND squadron_id=?",
    [campaignId, squadronId]
  );
  const resources = resourcesForSide(camp, squadron.side);
  const pilotStatus = String(persona.status);
  let reason: string | null = null;
  if (pilotStatus !== "active") {
    const until = persona.wound_until ? ` until ${String(persona.wound_until)}` : "";
    reason = `Pilot status is ${pilotStatus}${until}.`;
  } else if (!operationalViability.viable) {
    const eta = nextAircraft ? ` Next aircraft ETA: ${String(nextAircraft.eta_date)}.` : "";
    reason = ready === 0
      ? `No serviceable aircraft are available in ${squadron.code}.${eta}`
      : `${operationalViability.reasons[0] ?? `No operational sortie can be assembled by ${squadron.code}.`}${eta}`;
  } else if (authorizedReady === 0) {
    reason = `${squadron.code} has serviceable aircraft, but none are currently authorized for your equipment merit.`;
  } else if (resources.fuel < 0.07) {
    reason = `${squadron.code} has suspended flying while fuel stocks recover.`;
  }

  return {
    grounded: reason !== null,
    reason,
    pilotStatus,
    squadronId,
    readyAircraft: ready,
    authorizedAircraft: authorizedReady,
    activePilots: active,
    nextAircraftEta: nextAircraft ? String(nextAircraft.eta_date) : null,
    nextPilotEta: nextPilot ? String(nextPilot.eta_date) : null,
    nextRepairEta: nextRepair?.repair_until ? String(nextRepair.repair_until) : null,
    aircraftInRepair,
    supply: resources.supply,
    fuel: resources.fuel,
    munitions: resources.munitions,
    logisticsMomentum: resources.momentum,
    squadronMorale: squadronState ? Number(squadronState.morale) : 0.5,
    fieldService: fieldServicePolicy(resources),
    operationalViability
  };
}

export interface SquadronBoard {
  squadronId: string;
  code: string;
  name: string;
  side: string;
  role: string;
  service: string;
  airfield: string;
  aircraftType: string;
  ready: number;
  damaged: number;
  repair: number;
  pilotsActive: number;
  pilotsTotal: number;
  morale: number;
  tempo: number;
}

export function squadronBoards(db: Db, world: World, campaignId: string): SquadronBoard[] {
  const camp = getCampaign(db, campaignId);
  const boards: SquadronBoard[] = [];
  for (const sq of world.squadronsOnMap(camp.mapId)) {
    const state = db.get("SELECT morale, tempo FROM squadron_state WHERE campaign_id=? AND squadron_id=?", [campaignId, sq.id]);
    const ac = aircraftOf(db, campaignId, sq.id);
    const pl = pilotsOf(db, campaignId, sq.id);
    boards.push({
      squadronId: sq.id, code: sq.code, name: sq.name, side: sq.side, role: sq.role, service: sq.service,
      airfield: world.squadronAirfield(sq, camp.currentDate).name,
      aircraftType: world.squadronAircraftType(sq, camp.currentDate).name,
      ready: ac.filter((a) => a.status === "ready").length,
      damaged: ac.filter((a) => a.status === "damaged").length,
      repair: ac.filter((a) => a.status === "repair").length,
      pilotsActive: pl.filter((p) => p.status === "active").length,
      pilotsTotal: pl.filter((p) => !["kia", "mia", "pow", "transferred"].includes(p.status)).length,
      morale: state ? Number(state.morale) : 0.5,
      tempo: state ? Number(state.tempo) : 1
    });
  }
  return boards;
}

export function savePrefs(db: Db, campaignId: string, prefs: unknown): void {
  const normalized = normalizeCampaignPrefs(prefs, DEFAULT_PREFS);
  db.run("UPDATE campaigns SET prefs_json=? WHERE id=?", [JSON.stringify(normalized), campaignId]);
}

export function deleteCampaign(db: Db, campaignId: string): void {
  if (!db.get("SELECT id FROM campaigns WHERE id=?", [campaignId])) {
    throw new Error("Campaign not found");
  }

  db.transaction(() => {
    cleanupCampaignIntel(db, campaignId);
    db.run("DELETE FROM pilot_history WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM squadron_conversions WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM discipline_records WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM aar_import_attempts WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM imported_logs WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM claims WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM missions WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM replacements WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM aircraft WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM personas WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM pilots WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM squadron_state WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM events WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM journal WHERE campaign_id=?", [campaignId]);
    db.run("DELETE FROM campaigns WHERE id=?", [campaignId]);
  });
}
