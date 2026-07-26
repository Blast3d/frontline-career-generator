import { Db, Row } from "../db/database.js";
import { World } from "../data/loader.js";
import type { CampaignPrefs } from "./create.js";
import { DEFAULT_PREFS } from "./create.js";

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
  prefs: CampaignPrefs;
  status: string;
}

export interface PilotRow {
  id: string;
  squadronId: string;
  name: string;
  rankId: string;
  isPlayer: boolean;
  aceRef: string | null;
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
  hours: number;
  arrivedDate: string;
}

export function mapCampaign(r: Row): CampaignRow {
  let prefs: CampaignPrefs;
  try {
    prefs = { ...DEFAULT_PREFS, ...JSON.parse(String(r.prefs_json)) };
    if (prefs.unitSystem !== "imperial") prefs.unitSystem = "metric";
  } catch {
    prefs = { ...DEFAULT_PREFS };
  }
  return {
    id: String(r.id), name: String(r.name), dataset: String(r.dataset), mapId: String(r.map_id),
    seed: Number(r.seed), startDate: String(r.start_date), currentDate: String(r.current_date),
    turn: Number(r.turn), mode: String(r.mode), frontShiftM: Number(r.front_shift_m),
    supplyAllied: Number(r.supply_allied), supplyAxis: Number(r.supply_axis),
    prefs, status: String(r.status)
  };
}

export function mapPilot(r: Row): PilotRow {
  return {
    id: String(r.id), squadronId: String(r.squadron_id), name: String(r.name), rankId: String(r.rank_id),
    isPlayer: Number(r.is_player) === 1, aceRef: r.ace_ref ? String(r.ace_ref) : null,
    skill: Number(r.skill), fatigue: Number(r.fatigue), morale: Number(r.morale), status: String(r.status),
    wounds: Number(r.wounds), woundUntil: r.wound_until ? String(r.wound_until) : null,
    sorties: Number(r.sorties), victories: Number(r.victories), groundVictories: Number(r.ground_victories),
    claimsDenied: Number(r.claims_denied), awards: JSON.parse(String(r.awards_json || "[]")),
    joinedDate: String(r.joined_date)
  };
}

export function mapAircraft(r: Row): AircraftRow {
  return {
    id: String(r.id), squadronId: String(r.squadron_id), typeId: String(r.type_id), marking: String(r.marking),
    status: String(r.status), condition: Number(r.condition),
    repairUntil: r.repair_until ? String(r.repair_until) : null,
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
    .all("SELECT * FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status='ready' ORDER BY condition DESC", [campaignId, squadronId])
    .map(mapAircraft);
}

export function activePilots(db: Db, campaignId: string, squadronId: string): PilotRow[] {
  return db
    .all("SELECT * FROM pilots WHERE campaign_id=? AND squadron_id=? AND status='active' ORDER BY is_player DESC, skill DESC", [campaignId, squadronId])
    .map(mapPilot);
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

export function savePrefs(db: Db, campaignId: string, prefs: CampaignPrefs): void {
  db.run("UPDATE campaigns SET prefs_json=? WHERE id=?", [JSON.stringify(prefs), campaignId]);
}

export function deleteCampaign(db: Db, campaignId: string): void {
  if (!db.get("SELECT id FROM campaigns WHERE id=?", [campaignId])) {
    throw new Error("Campaign not found");
  }

  db.transaction(() => {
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
