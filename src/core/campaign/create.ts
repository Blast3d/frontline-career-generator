import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { Rng, hashSeed } from "../util/rng.js";
import { newId } from "../util/id.js";
import { defaultUnitSystemForService, type UnitSystem } from "../util/units.js";
import type { SquadronDef } from "../data/types.js";
import { hasEarnedAceStatus, seededFlightPosition } from "./career.js";
import { allocationCounts } from "./equipment.js";

export interface CreateCampaignInput {
  name: string;
  datasetId: string;
  mapId: string;
  startDate: string;
  playerName: string;
  squadronId: string;
  startAsFlightLeader?: boolean;
  mode?: "single" | "coop" | "competitive";
  seed?: number;
}

export interface CampaignPrefs {
  unitSystem: UnitSystem;
  lengthPreset: "short" | "medium" | "realistic";
  enemyDensity: number;   // 0..1
  aaaDensity: number;     // 0..1
  enemySkill: number;     // 0..1 bias
  airfieldDensity: number; // 0..1 static aircraft and support detail
  airStart: boolean;
  daysPerTurn: number;
  autoResave: boolean;
}

export const DEFAULT_PREFS: CampaignPrefs = {
  unitSystem: "metric",
  lengthPreset: "medium",
  enemyDensity: 0.5,
  aaaDensity: 0.5,
  enemySkill: 0.5,
  airfieldDensity: 0.75,
  airStart: true,
  daysPerTurn: 1,
  autoResave: true
};

export function defaultCampaignPrefs(service: string): CampaignPrefs {
  return {
    ...DEFAULT_PREFS,
    unitSystem: defaultUnitSystemForService(service)
  };
}

const MARKS_ALLIED = "0123456789".split("");
const MARKS_AXIS = "ABCDEFGHKLMNPRSTUVWX".split("");

export function generatePilotName(
  world: World,
  service: string,
  rng: Rng,
  usedNames?: Set<string>,
  reservedNames?: Set<string>
): string {
  const pool = world.namesFor(service);
  for (let attempt = 0; attempt < 200; attempt++) {
    const name = `${rng.pick(pool.first)} ${rng.pick(pool.last)}`;
    if (!usedNames?.has(name) && !reservedNames?.has(name)) {
      usedNames?.add(name);
      return name;
    }
  }
  const fallback = `${rng.pick(pool.first)} ${rng.pick(pool.last)} ${rng.int(2, 99)}`;
  usedNames?.add(fallback);
  return fallback;
}

function seedSquadron(
  db: Db,
  world: World,
  campaignId: string,
  sq: SquadronDef,
  date: string,
  rng: Rng,
  usedNames: Set<string>,
  reservedHistoricalNames: Set<string>
): void {
  db.run("INSERT INTO squadron_state (campaign_id, squadron_id, morale, tempo) VALUES (?,?,?,?)", [
    campaignId, sq.id, 0.5 + rng.range(0, 0.2), 0.85 + rng.range(0, 0.3)
  ]);

  const ranks = world.ranksFor(sq.service).ranks;
  const aces = world.ds.aces.filter((a) =>
    a.squadronId === sq.id &&
    (!a.activeFrom || a.activeFrom <= date) &&
    (!a.activeTo || a.activeTo >= date) &&
    !usedNames.has(a.name)
  );
  const rosterSize = Math.max(sq.establishment, 10) + rng.int(0, 4);

  for (let i = 0; i < rosterSize; i++) {
    const ace = aces[i];
    const seniority = rng.float();
    const rankIdx = Math.min(ranks.length - 1, ace ? Math.max(2, Math.floor(seniority * ranks.length)) : Math.floor(seniority * seniority * (ranks.length - 1)));
    const name = ace ? ace.name : generatePilotName(world, sq.service, rng, usedNames, reservedHistoricalNames);
    usedNames.add(name);
    const victories = ace ? ace.victoriesAtStart : 0;
    const priorSorties = ace
      ? Math.max(24, Math.round(victories * 3.5))
      : rankIdx * 7 + rng.int(0, 6);
    const careerPoints = priorSorties * 2 + victories * 5;
    const flightPosition = seededFlightPosition(i, Boolean(ace));
    db.run(
      `INSERT INTO pilots (
         id, campaign_id, squadron_id, name, rank_id, is_player, ace_ref, is_ace, ace_since, skill,
         fatigue, morale, joined_date, victories, sorties, career_points, flight_position
       )
       VALUES (?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        newId("plt"), campaignId, sq.id,
        name,
        ranks[rankIdx].id,
        ace ? ace.id : null,
        hasEarnedAceStatus(victories) ? 1 : 0,
        hasEarnedAceStatus(victories) ? date : null,
        ace ? ace.skill : Math.min(0.95, 0.25 + sq.quality * 0.4 + rng.float() * 0.35),
        rng.range(0, 0.2),
        0.5 + rng.range(0, 0.3),
        date,
        victories,
        priorSorties,
        careerPoints,
        flightPosition
      ]
    );
  }

  const marks = sq.side === "axis" ? MARKS_AXIS : MARKS_ALLIED;
  const planeCount = Math.max(6, sq.establishment - rng.int(0, 3));
  const allocation = allocationCounts(world.squadronAircraftAllocations(sq, date), planeCount);
  const typeIds = rng.shuffle(
    [...allocation].flatMap(([typeId, count]) => Array.from({ length: count }, () => typeId))
  );
  for (let i = 0; i < typeIds.length; i++) {
    const damaged = rng.chance(0.12);
    db.run(
      `INSERT INTO aircraft (id, campaign_id, squadron_id, type_id, marking, status, condition, arrived_date)
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        newId("ac"), campaignId, sq.id, typeIds[i],
        marks[i % marks.length] + (sq.side === "allied" ? String(rng.int(1, 9)) : ""),
        damaged ? "damaged" : "ready",
        damaged ? rng.range(0.4, 0.8) : 1.0,
        date
      ]
    );
  }
}

export function createCampaign(db: Db, world: World, input: CreateCampaignInput): string {
  const seed = input.seed ?? hashSeed(input.name, input.startDate, Date.now());
  const id = newId("cmp");
  const rng = new Rng(hashSeed(seed, "create"));
  const playerSq = world.squadron(input.squadronId);
  const prefs = defaultCampaignPrefs(playerSq.service);
  const usedNames = new Set<string>([input.playerName]);
  const reservedHistoricalNames = new Set(
    world.ds.aces
      .filter((ace) =>
        world.squadron(ace.squadronId).mapId === input.mapId &&
        (!ace.activeFrom || ace.activeFrom <= input.startDate) &&
        (!ace.activeTo || ace.activeTo >= input.startDate)
      )
      .map((ace) => ace.name)
  );

  db.transaction(() => {
    db.run(
      `INSERT INTO campaigns (
         id, name, dataset, map_id, seed, start_date, current_date, turn, mode,
         supply_allied, supply_axis, fuel_allied, fuel_axis,
         munitions_allied, munitions_axis,
         logistics_momentum_allied, logistics_momentum_axis,
         prefs_json, created_at
       )
       VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, input.name, input.datasetId, input.mapId, seed, input.startDate, input.startDate,
        input.mode ?? "single",
        0.7, 0.7,
        0.74, 0.74,
        0.72, 0.72,
        0, 0,
        JSON.stringify(prefs), new Date().toISOString()]
    );

    for (const sq of world.squadronsOnMap(input.mapId)) {
      seedSquadron(db, world, id, sq, input.startDate, rng.fork(sq.id), usedNames, reservedHistoricalNames);
    }

    // Player pilot: lowest rank, joins the chosen squadron today.
    const ranks = world.ranksFor(playerSq.service).ranks;
    const pilotId = newId("plt");
    db.run(
      `INSERT INTO pilots (
         id, campaign_id, squadron_id, name, rank_id, is_player, skill, joined_date, flight_position
       )
       VALUES (?,?,?,?,?,1,?,?,?)`,
      [
        pilotId,
        id,
        playerSq.id,
        input.playerName,
        ranks[0].id,
        0.5,
        input.startDate,
        input.startAsFlightLeader ? "flight_lead" : "wingman"
      ]
    );
    db.run(`INSERT INTO personas (id, campaign_id, user_label, pilot_id, is_primary) VALUES (?,?,?,?,1)`, [
      newId("per"), id, "Host", pilotId
    ]);

    db.run(`INSERT INTO events (id, campaign_id, turn, date, kind, title, body) VALUES (?,?,0,?,?,?,?)`, [
      newId("evt"), id, input.startDate, "squadron",
      `${input.playerName} reports to ${playerSq.name}`,
      `Posted to ${playerSq.name} at ${world.squadronAirfield(playerSq, input.startDate).name}. The adjutant opens a new personnel file.`
    ]);
    db.run(`INSERT INTO journal (id, campaign_id, date, title, body, kind) VALUES (?,?,?,?,?, 'auto')`, [
      newId("jrn"), id, input.startDate, "First day with the squadron",
      `Arrived at ${world.squadronAirfield(playerSq, input.startDate).name} and reported to ${playerSq.name}. ` +
      `The mess is loud, the maps on the wall are marked in red pencil, and everyone keeps one ear on the field telephone.`
    ]);
  });

  return id;
}

/** Add another player persona (coop / competitive careers). Creates a fresh pilot in the given squadron. */
export function addPersona(db: Db, world: World, campaignId: string, userLabel: string, pilotName: string, squadronId: string): string {
  const sq = world.squadron(squadronId);
  const camp = db.get("SELECT current_date, seed FROM campaigns WHERE id=?", [campaignId]);
  if (!camp) throw new Error("Campaign not found");
  const ranks = world.ranksFor(sq.service).ranks;
  const pilotId = newId("plt");
  db.transaction(() => {
    db.run(
      `INSERT INTO pilots (
         id, campaign_id, squadron_id, name, rank_id, is_player, skill, joined_date, flight_position
       )
       VALUES (?,?,?,?,?,1,?,?,?)`,
      [pilotId, campaignId, squadronId, pilotName, ranks[0].id, 0.5, String(camp.current_date), "wingman"]
    );
    db.run(`INSERT INTO personas (id, campaign_id, user_label, pilot_id, is_primary) VALUES (?,?,?,?,0)`, [
      newId("per"), campaignId, userLabel, pilotId
    ]);
  });
  return pilotId;
}
