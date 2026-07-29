import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { Rng, rngFor } from "../util/rng.js";
import { newId } from "../util/id.js";
import { addDays, cmpIso, toDisplayDate } from "../util/dates.js";
import { formatDistance } from "../util/units.js";
import { getCampaign, pilotsOf, mapPilot, mapAircraft, CampaignRow } from "./state.js";
import { generatePilotName } from "./create.js";
import {
  earnedFlightPosition,
  flightPositionLabel,
  flightPositionPriority,
  hasEarnedAceStatus
} from "./career.js";
import { allocationCounts } from "./equipment.js";
import {
  dailyRepairCapacity,
  repairWorkRequired,
  replacementDelayFactor,
  resourcesForSide
} from "./logistics.js";
import {
  dailyTheaterUpdate,
  theaterLogisticsProfile,
  type TheaterLogisticsProfile
} from "./theater.js";
import {
  assessOperationalTurn,
  operationalPressureDeltas,
  type OperationalAssessment
} from "./operations.js";
import {
  campaignStatusFor,
  capitulationReady,
  dailyStress,
  isTerminalStatus,
  normalizeTheaterPosture,
  updateSidePosture
} from "./victory.js";
import type { Side } from "../data/types.js";
import { simulateDailyAiRecon } from "./intel.js";
import { appendPilotHistory } from "./history.js";
import {
  squadronOperationalViability,
  synchronizeSquadronConversions
} from "./viability.js";

/** One campaign turn = the world moving forward `daysPerTurn` days, resolved after
 *  the player's mission (or when the player passes time). Deterministic: everything
 *  draws from rngFor(campaign.seed, turn, purpose). */

export interface TurnReport {
  date: string;
  headlines: string[];
  squadronNotes: string[];
  frontShiftKm: number;
  assessment: OperationalAssessment;
  status: string;
}

export interface TurnResolutionOptions {
  /** Crew already recorded in the player's sortie cannot also fly off-screen. */
  unavailablePilotIds?: Iterable<string>;
  /** Airframes already recorded in the player's sortie cannot also fly off-screen. */
  unavailableAircraftIds?: Iterable<string>;
  /** The player's mission score this turn; feeds the operational ledger (capped). */
  playerMissionScore?: number | null;
}

function addEvent(db: Db, campaignId: string, turn: number, date: string, kind: string, title: string, body = ""): void {
  db.run("INSERT INTO events (id, campaign_id, turn, date, kind, title, body) VALUES (?,?,?,?,?,?,?)", [
    newId("evt"), campaignId, turn, date, kind, title, body
  ]);
}

// --- replacement pipeline ---------------------------------------------------

export function requestReplacements(
  db: Db,
  world: World,
  camp: CampaignRow,
  rng: Rng,
  notes: string[] = []
): void {
  for (const sq of world.squadronsOnMap(camp.mapId)) {
    if (!sq.playerSelectable) {
      db.run(
        "DELETE FROM replacements WHERE campaign_id=? AND squadron_id=?",
        [camp.id, sq.id]
      );
      continue;
    }
    const resources = resourcesForSide(camp, sq.side);
    const squadronState = db.get(
      "SELECT morale FROM squadron_state WHERE campaign_id=? AND squadron_id=?",
      [camp.id, sq.id]
    );
    const morale = squadronState ? Number(squadronState.morale) : 0.5;
    const acRows = db.all(
      "SELECT COUNT(*) AS n FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status IN ('ready','damaged','repair')",
      [camp.id, sq.id]
    );
    const acCount = Number(acRows[0].n);
    const pending = Number(
      db.get("SELECT COUNT(*) AS n FROM replacements WHERE campaign_id=? AND squadron_id=? AND kind='aircraft' AND stage!='arrived'", [camp.id, sq.id])!.n
    );
    const acShort = sq.establishment - acCount - pending;
    const aircraftPriority = Math.max(
      1,
      Math.floor(resources.supply * 4 + Math.max(0, resources.momentum) * 2)
    );
    const aircraftRequests = resources.supply >= 0.22
      ? Math.min(acShort, aircraftPriority)
      : 0;
    const targetMix = allocationCounts(
      world.squadronAircraftAllocations(sq, camp.currentDate),
      sq.establishment
    );
    const projectedMix = new Map<string, number>();
    for (const row of db.all(
      `SELECT type_id, COUNT(*) AS n
       FROM aircraft
       WHERE campaign_id=? AND squadron_id=? AND status IN ('ready','damaged','repair')
       GROUP BY type_id`,
      [camp.id, sq.id]
    )) {
      projectedMix.set(String(row.type_id), Number(row.n));
    }
    for (const row of db.all(
      `SELECT type_id, COUNT(*) AS n
       FROM replacements
       WHERE campaign_id=? AND squadron_id=? AND kind='aircraft' AND stage!='arrived'
       GROUP BY type_id`,
      [camp.id, sq.id]
    )) {
      const typeId = String(row.type_id ?? "");
      if (typeId) projectedMix.set(typeId, (projectedMix.get(typeId) ?? 0) + Number(row.n));
    }
    for (let i = 0; i < aircraftRequests; i++) {
      const typeId = [...targetMix]
        .sort((a, b) =>
          (b[1] - (projectedMix.get(b[0]) ?? 0)) -
          (a[1] - (projectedMix.get(a[0]) ?? 0))
        )[0]?.[0] ?? world.squadronAircraftType(sq, camp.currentDate).id;
      const delay = Math.max(
        2,
        Math.round(
          rng.range(2, 6) * replacementDelayFactor(resources, morale, "aircraft")
        )
      );
      db.run(
        "INSERT INTO replacements (id, campaign_id, kind, squadron_id, type_id, stage, eta_date, created_date) VALUES (?,?,?,?,?,?,?,?)",
        [newId("rep"), camp.id, "aircraft", sq.id, typeId, "factory", addDays(camp.currentDate, delay), camp.currentDate]
      );
      projectedMix.set(typeId, (projectedMix.get(typeId) ?? 0) + 1);
    }
    if (acShort > 0 && aircraftRequests === 0) {
      notes.push(`${sq.code}: aircraft replacements held at depot; side supply is below the release threshold.`);
    }

    // Wounded and resting personnel still count against squadron establishment.
    const activeN = Number(db.get(
      `SELECT COUNT(*) AS n FROM pilots
       WHERE campaign_id=? AND squadron_id=? AND status IN ('active','wounded','leave')`,
      [camp.id, sq.id]
    )!.n);
    const pendingP = Number(
      db.get("SELECT COUNT(*) AS n FROM replacements WHERE campaign_id=? AND squadron_id=? AND kind='pilot' AND stage!='arrived'", [camp.id, sq.id])!.n
    );
    const pShort = sq.establishment - activeN - pendingP;
    const pilotPriority = Math.max(
      1,
      Math.floor(resources.supply * 3 + Math.max(0, resources.momentum))
    );
    const pilotRequests = resources.supply >= 0.12
      ? Math.min(pShort, pilotPriority)
      : 0;
    for (let i = 0; i < pilotRequests; i++) {
      const delay = Math.max(
        3,
        Math.round(
          rng.range(3, 8) * replacementDelayFactor(resources, morale, "pilot")
        )
      );
      db.run(
        "INSERT INTO replacements (id, campaign_id, kind, squadron_id, stage, eta_date, created_date) VALUES (?,?,?,?,?,?,?)",
        [newId("rep"), camp.id, "pilot", sq.id, "factory", addDays(camp.currentDate, delay), camp.currentDate]
      );
    }
    if (pShort > 0 && pilotRequests === 0) {
      notes.push(`${sq.code}: replacement pilot postings are suspended by the supply situation.`);
    }
  }
}

export function deliverReplacements(db: Db, world: World, camp: CampaignRow, date: string, rng: Rng, notes: string[]): void {
  const due = db.all(
    "SELECT * FROM replacements WHERE campaign_id=? AND stage!='arrived' AND eta_date<=?",
    [camp.id, date]
  );
  const marksBySq = new Map<string, number>();
  const usedNames = new Set(
    db.all("SELECT name FROM pilots WHERE campaign_id=?", [camp.id]).map((row) => String(row.name))
  );
  const delayed = new Set<string>();
  for (const r of due) {
    const sqId = String(r.squadron_id);
    const sq = world.squadron(sqId);
    if (!sq.playerSelectable) {
      db.run("DELETE FROM replacements WHERE id=?", [r.id]);
      continue;
    }
    const currentCamp = getCampaign(db, camp.id);
    const resources = resourcesForSide(currentCamp, sq.side);
    const squadronState = db.get(
      "SELECT morale FROM squadron_state WHERE campaign_id=? AND squadron_id=?",
      [camp.id, sqId]
    );
    const morale = squadronState ? Number(squadronState.morale) : 0.5;
    const isAircraft = String(r.kind) === "aircraft";
    if (String(r.stage) === "factory") {
      const depotDelay = Math.max(
        1,
        Math.round(
          rng.int(1, 3) *
          replacementDelayFactor(resources, morale, isAircraft ? "aircraft" : "pilot") *
          0.7
        )
      );
      db.run("UPDATE replacements SET stage='depot', eta_date=? WHERE id=?", [
        addDays(date, depotDelay),
        r.id
      ]);
      continue;
    }

    const releaseThreshold = isAircraft ? 0.22 : 0.12;
    if (resources.supply < releaseThreshold) {
      db.run("UPDATE replacements SET eta_date=? WHERE id=?", [addDays(date, 1), r.id]);
      const key = `${sqId}:${String(r.kind)}`;
      if (!delayed.has(key)) {
        notes.push(`${sq.code}: ${isAircraft ? "aircraft" : "pilot"} replacements remain at depot awaiting supply clearance.`);
        delayed.add(key);
      }
      continue;
    }

    if (String(r.kind) === "aircraft") {
      const queuedTypeId = String(r.type_id ?? "");
      const activeAllocations = world.squadronAircraftAllocations(sq, date);
      const typeId = activeAllocations.some((allocation) => allocation.typeId === queuedTypeId)
        ? queuedTypeId
        : world.squadronAircraftType(sq, date).id;
      if (typeId !== queuedTypeId) {
        db.run("UPDATE replacements SET type_id=? WHERE id=?", [typeId, r.id]);
      }
      const seq = (marksBySq.get(sqId) ?? 0) + 1;
      marksBySq.set(sqId, seq);
      db.run(
        "INSERT INTO aircraft (id, campaign_id, squadron_id, type_id, marking, status, condition, arrived_date) VALUES (?,?,?,?,?,?,1.0,?)",
        [newId("ac"), camp.id, sqId, typeId, (sq.side === "axis" ? "R" : "9") + rng.int(10, 99), "ready", date]
      );
      const supplyColumn = sq.side === "allied" ? "supply_allied" : "supply_axis";
      const fuelColumn = sq.side === "allied" ? "fuel_allied" : "fuel_axis";
      db.run(
        `UPDATE campaigns
         SET ${supplyColumn}=MAX(0.02, ${supplyColumn}-0.018),
             ${fuelColumn}=MAX(0.02, ${fuelColumn}-0.003)
         WHERE id=?`,
        [camp.id]
      );
      notes.push(`${sq.code}: replacement ${world.aircraftType(typeId).name} delivered from depot.`);
    } else {
      const ranks = world.ranksFor(sq.service).ranks;
      db.run(
        `INSERT INTO pilots (
           id, campaign_id, squadron_id, name, rank_id, is_player, skill, joined_date, flight_position
         )
         VALUES (?,?,?,?,?,0,?,?,?)`,
        [
          newId("plt"), camp.id, sqId,
          generatePilotName(world, sq.service, rng, usedNames),
          ranks[0].id,
          0.2 + rng.float() * 0.3,
          date,
          "wingman"
        ]
      );
      const supplyColumn = sq.side === "allied" ? "supply_allied" : "supply_axis";
      db.run(`UPDATE campaigns SET ${supplyColumn}=MAX(0.02, ${supplyColumn}-0.006) WHERE id=?`, [camp.id]);
      notes.push(`${sq.code}: a replacement pilot reported for duty.`);
    }
    db.run("UPDATE replacements SET stage='arrived' WHERE id=?", [r.id]);
  }
}

// --- repairs, recovery, aircraft type withdrawal ----------------------------

export function tickRepairs(
  db: Db,
  world: World,
  camp: CampaignRow,
  date: string,
  notes: string[] = [],
  daysOfWork = Math.max(1, camp.prefs.daysPerTurn)
): void {
  for (const row of db.all(
    "SELECT * FROM aircraft WHERE campaign_id=? AND status='damaged'",
    [camp.id]
  )) {
    const aircraft = mapAircraft(row);
    const work = aircraft.repairWorkRemaining > 0
      ? aircraft.repairWorkRemaining
      : repairWorkRequired(aircraft.condition);
    db.run(
      `UPDATE aircraft
       SET status='repair', repair_work_remaining=?, repair_until=NULL
       WHERE id=?`,
      [work, aircraft.id]
    );
  }

  for (const squadron of world.squadronsOnMap(camp.mapId)) {
    const repairRows = db
      .all(
        `SELECT * FROM aircraft
         WHERE campaign_id=? AND squadron_id=? AND status='repair'
         ORDER BY repair_work_remaining, condition DESC, marking`,
        [camp.id, squadron.id]
      )
      .map(mapAircraft);
    if (!repairRows.length) continue;

    const resources = resourcesForSide(camp, squadron.side);
    const state = db.get(
      "SELECT morale FROM squadron_state WHERE campaign_id=? AND squadron_id=?",
      [camp.id, squadron.id]
    );
    const morale = state ? Number(state.morale) : 0.5;
    const oneDayCapacity = dailyRepairCapacity(resources, morale);
    let availableWork = oneDayCapacity * daysOfWork;
    if (availableWork <= 0.01) {
      db.run(
        `UPDATE aircraft
         SET repair_until=NULL
         WHERE campaign_id=? AND squadron_id=? AND status='repair'`,
        [camp.id, squadron.id]
      );
      notes.push(`${squadron.code}: the repair section is stopped for lack of spare parts.`);
      continue;
    }

    let workSpent = 0;
    const waiting: Array<{ id: string; remaining: number }> = [];
    let completed = 0;
    for (const aircraft of repairRows) {
      const remaining = aircraft.repairWorkRemaining > 0
        ? aircraft.repairWorkRemaining
        : repairWorkRequired(aircraft.condition);
      const workDone = Math.min(remaining, availableWork);
      const newRemaining = Math.max(0, remaining - workDone);
      availableWork -= workDone;
      workSpent += workDone;
      if (newRemaining <= 0.01) {
        completed++;
        db.run(
          `UPDATE aircraft
           SET status='ready', condition=1.0, repair_until=NULL, repair_work_remaining=0
           WHERE id=?`,
          [aircraft.id]
        );
      } else {
        waiting.push({ id: aircraft.id, remaining: newRemaining });
      }
    }

    let queuedWork = 0;
    for (const aircraft of waiting) {
      queuedWork += aircraft.remaining;
      const etaDays = Math.max(1, Math.ceil(queuedWork / Math.max(0.1, oneDayCapacity)));
      db.run(
        `UPDATE aircraft
         SET repair_work_remaining=?, repair_until=?
         WHERE id=?`,
        [aircraft.remaining, addDays(date, etaDays), aircraft.id]
      );
    }

    if (workSpent > 0) {
      const supplyColumn = squadron.side === "allied" ? "supply_allied" : "supply_axis";
      db.run(
        `UPDATE campaigns
         SET ${supplyColumn}=MAX(0.02, ${supplyColumn}-?)
         WHERE id=?`,
        [workSpent * 0.00022, camp.id]
      );
    }
    if (completed > 0) {
      notes.push(
        `${squadron.code}: ${completed} aircraft returned to service after workshop repairs.`
      );
    }
  }

  db.run(
    `UPDATE pilots
     SET status='active', wound_until=NULL
     WHERE campaign_id=? AND status IN ('wounded','leave')
       AND wound_until IS NOT NULL AND wound_until<=?`,
    [camp.id, date]
  );
}

function tickTypeChanges(db: Db, world: World, camp: CampaignRow, date: string, turn: number): void {
  for (const sq of world.squadronsOnMap(camp.mapId)) {
    const activeTypeIds = new Set(
      world.squadronAircraftAllocations(sq, date).map((entry) => entry.typeId)
    );
    const primary = world.squadronAircraftType(sq, date);
    const rows = db.all(
      "SELECT DISTINCT type_id FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status IN ('ready','damaged','repair')",
      [camp.id, sq.id]
    );
    for (const r of rows) {
      if (!activeTypeIds.has(String(r.type_id))) {
        db.run(
          "UPDATE aircraft SET status='withdrawn' WHERE campaign_id=? AND squadron_id=? AND type_id=? AND status IN ('ready','damaged','repair')",
          [camp.id, sq.id, r.type_id]
        );
        addEvent(db, camp.id, turn, date, "supply", `${sq.code} re-equips`,
          `${sq.name} hands its ${world.aircraftType(String(r.type_id)).name}s back to the depot; ${primary.name}s and other authorized replacement variants are inbound.`);
      }
    }
  }
}

// --- world activity ----------------------------------------------------------

function applyHistoricalPilotTimeline(
  db: Db,
  world: World,
  camp: CampaignRow,
  date: string,
  turn: number,
  notes: string[]
): void {
  const records = new Map(world.ds.aces.map((ace) => [ace.id, ace]));
  for (const pilot of pilotsOf(db, camp.id)) {
    if (!pilot.aceRef || pilot.status !== "active") continue;
    const record = records.get(pilot.aceRef);
    if (!record?.activeTo || cmpIso(date, record.activeTo) <= 0) continue;

    const status = record.statusAfter ?? "transferred";
    db.run("UPDATE pilots SET status=?, wound_until=NULL WHERE id=?", [status, pilot.id]);
    if (status === "kia") {
      appendPilotHistory(db, {
        campaignId: camp.id,
        pilotId: pilot.id,
        squadronId: pilot.squadronId,
        date: record.activeTo,
        turn,
        kind: "death",
        source: "historical",
        summary: record.note ?? "Killed in action at the end of the historical posting.",
        details: { status }
      });
    }
    const title = status === "kia"
      ? `${pilot.name} killed in action`
      : status === "mia"
        ? `${pilot.name} reported missing`
        : `${pilot.name} leaves the sector`;
    addEvent(
      db,
      camp.id,
      turn,
      record.activeTo,
      "pilot",
      title,
      record.note ?? `${pilot.name}'s historical posting with this unit has ended.`
    );
    notes.push(title + ".");
  }
}

function simulateSquadronDay(
  db: Db,
  world: World,
  camp: CampaignRow,
  sqId: string,
  date: string,
  turn: number,
  rng: Rng,
  notes: string[],
  flownPilotIds: Set<string>,
  unavailableAircraftIds: ReadonlySet<string>
): { sorties: number; losses: number } {
  const sq = world.squadron(sqId);
  const state = db.get("SELECT morale, tempo FROM squadron_state WHERE campaign_id=? AND squadron_id=?", [camp.id, sqId]);
  const tempo = state ? Number(state.tempo) : 1;
  const squadronMorale = state ? Number(state.morale) : 0.5;
  const viability = squadronOperationalViability(
    db,
    world,
    camp.id,
    sqId,
    date,
    {
      unavailablePilotIds: flownPilotIds,
      unavailableAircraftIds
    }
  );
  const authorizedTypes = new Set(viability.authorizedTypeIds);
  const ready = db
    .all("SELECT * FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status='ready'", [camp.id, sqId])
    .map(mapAircraft)
    .filter((aircraft) =>
      authorizedTypes.has(aircraft.typeId) &&
      !unavailableAircraftIds.has(aircraft.id)
    );
  // Player personas and historical pilots are never exposed to random off-screen losses.
  const pilots = pilotsOf(db, camp.id, sqId).filter((p) =>
    p.status === "active" &&
    !p.isPlayer &&
    !p.aceRef &&
    !flownPilotIds.has(p.id)
  );
  if (!viability.viable || ready.length === 0 || pilots.length === 0) {
    return { sorties: 0, losses: 0 };
  }

  const resources = resourcesForSide(camp, sq.side);
  const weatherFactor = rng.range(0.6, 1.1);
  const combatRole = !["recon", "transport"].includes(sq.role);
  const resourceFactor = resources.fuel < 0.07 || (combatRole && resources.munitions < 0.04)
    ? 0
    : Math.max(
      0.12,
      Math.min(
        1,
        0.12 +
        resources.supply * 0.3 +
        resources.fuel * 0.34 +
        (combatRole ? resources.munitions : resources.supply) * 0.2 +
        (0.7 + squadronMorale * 0.5) * 0.08
      )
    );
  const sorties = Math.max(0, Math.min(
    ready.length,
    pilots.length,
    Math.round(
      Math.min(ready.length, pilots.length) *
      tempo *
      viability.tempoFactor *
      weatherFactor *
      0.7 *
      resourceFactor
    )
  ));
  let losses = 0;

  const baseLoss: Record<string, number> = { fighter: 0.015, attack: 0.03, dive_bomber: 0.028, level_bomber: 0.022, recon: 0.012, transport: 0.01 };
  const availableAircraft = [...ready];
  const availablePilots = [...pilots];
  for (let s = 0; s < sorties; s++) {
    const ac = availableAircraft.splice(rng.int(0, availableAircraft.length - 1), 1)[0];
    const pilot = availablePilots.splice(rng.int(0, availablePilots.length - 1), 1)[0];
    flownPilotIds.add(pilot.id);
    db.run(
      `UPDATE pilots
       SET sorties=sorties+1, simulated_sorties=simulated_sorties+1,
           career_points=career_points+1, fatigue=MIN(1.0, fatigue+0.05)
       WHERE id=?`,
      [pilot.id]
    );
    db.run("UPDATE aircraft SET hours=hours+? WHERE id=?", [rng.range(0.7, 1.8), ac.id]);
    let outcome = "returned";
    let victoryKind: "air" | "ground" | null = null;

    if (rng.chance((baseLoss[sq.role] ?? 0.02) * (1.2 - sq.quality * 0.5))) {
      losses++;
      db.run("UPDATE aircraft SET status='destroyed' WHERE id=?", [ac.id]);
      const roll = rng.float();
      if (roll < 0.20) {
        db.run("UPDATE pilots SET status='kia' WHERE id=?", [pilot.id]);
        outcome = "kia";
        appendPilotHistory(db, {
          campaignId: camp.id,
          pilotId: pilot.id,
          squadronId: sqId,
          date,
          turn,
          kind: "death",
          source: "simulated",
          summary: "Killed during off-screen squadron operations.",
          details: { status: "kia", aircraftTypeId: ac.typeId }
        });
        notes.push(`${sq.code}: ${pilot.name} failed to return.`);
        addEvent(db, camp.id, turn, date, "pilot", `${pilot.name} lost`, `${sq.name} reports ${pilot.name} missing, believed killed, during operations near the front.`);
      } else if (roll < 0.30) {
        db.run("UPDATE pilots SET status='pow' WHERE id=?", [pilot.id]);
        outcome = "pow";
        notes.push(`${sq.code}: ${pilot.name} down behind the lines — presumed captured.`);
      } else if (roll < 0.65) {
        const woundUntil = addDays(date, rng.int(4, 15));
        db.run(
          "UPDATE pilots SET status='wounded', wounds=wounds+1, wound_until=? WHERE id=?",
          [woundUntil, pilot.id]
        );
        outcome = "wounded";
        appendPilotHistory(db, {
          campaignId: camp.id,
          pilotId: pilot.id,
          squadronId: sqId,
          date,
          turn,
          kind: "wound",
          source: "simulated",
          summary: `Wounded during off-screen operations; unavailable until ${woundUntil}.`,
          details: { woundUntil, aircraftTypeId: ac.typeId }
        });
        notes.push(`${sq.code}: ${pilot.name} wounded; aircraft written off.`);
      } else {
        outcome = "aircraft_lost";
        notes.push(`${sq.code}: ${pilot.name} returned safely after losing an aircraft.`);
      }
    } else if (rng.chance(0.05)) {
      db.run("UPDATE aircraft SET status='damaged', condition=? WHERE id=?", [rng.range(0.35, 0.8), ac.id]);
      outcome = "aircraft_damaged";
    } else if (
      sq.role === "fighter" &&
      rng.chance(
        0.015 +
        pilot.skill * 0.05 +
        sq.quality * 0.02 +
        pilot.morale * 0.012 +
        squadronMorale * 0.01
      )
    ) {
      db.run("UPDATE pilots SET victories=victories+1, career_points=career_points+5 WHERE id=?", [pilot.id]);
      victoryKind = "air";
      appendPilotHistory(db, {
        campaignId: camp.id,
        pilotId: pilot.id,
        squadronId: sqId,
        date,
        turn,
        kind: "victory",
        source: "simulated",
        summary: "Credited with an off-screen aerial victory.",
        details: { victoryKind: "air" }
      });
      addEvent(db, camp.id, turn, date, "pilot", `${pilot.name} scores`, `${sq.name} credits ${pilot.name} with an off-screen aerial victory.`);
    } else if (["attack", "dive_bomber", "level_bomber"].includes(sq.role) && rng.chance(0.08 + pilot.skill * 0.04)) {
      db.run("UPDATE pilots SET ground_victories=ground_victories+1, career_points=career_points+1 WHERE id=?", [pilot.id]);
      victoryKind = "ground";
      appendPilotHistory(db, {
        campaignId: camp.id,
        pilotId: pilot.id,
        squadronId: sqId,
        date,
        turn,
        kind: "victory",
        source: "simulated",
        summary: "Credited with an off-screen ground victory.",
        details: { victoryKind: "ground" }
      });
    }
    appendPilotHistory(db, {
      campaignId: camp.id,
      pilotId: pilot.id,
      squadronId: sqId,
      date,
      turn,
      kind: "mission_outcome",
      source: "simulated",
      summary: `Off-screen sortie: ${outcome.replaceAll("_", " ")}${victoryKind ? `, ${victoryKind} victory credited` : ""}.`,
      details: {
        outcome,
        victoryKind,
        aircraftTypeId: ac.typeId,
        conversionActive: viability.conversion !== null
      }
    });
  }

  const moraleDelta = losses > 0 ? -0.05 * losses : 0.02;
  db.run("UPDATE squadron_state SET morale = MAX(0.05, MIN(1.0, morale + ?)) WHERE campaign_id=? AND squadron_id=?", [moraleDelta, camp.id, sqId]);
  db.run(
    `UPDATE pilots
     SET morale=MAX(0.05, MIN(1.0, morale+?))
     WHERE campaign_id=? AND squadron_id=? AND status='active'`,
    [moraleDelta * 0.35, camp.id, sqId]
  );
  return { sorties, losses };
}

// --- promotions & awards -----------------------------------------------------

function checkPromotionsAndAwards(db: Db, world: World, camp: CampaignRow, date: string, turn: number, notes: string[]): void {
  for (const sq of world.squadronsOnMap(camp.mapId)) {
    const squadronPilots = pilotsOf(db, camp.id, sq.id);
    if (!squadronPilots.length) continue;
    const ranks = world.ranksFor(sq.service).ranks;
    const awards = world.ds.awards.filter((a) => a.service === sq.service);
    let commanderId = squadronPilots.find((pilot) =>
      pilot.status === "active" && pilot.flightPosition === "squadron_commander"
    )?.id;
    for (const p of squadronPilots) {
      if (p.status !== "active") continue;
      if (!p.isAce && hasEarnedAceStatus(p.victories)) {
        db.run(
          `UPDATE pilots
           SET is_ace=1, ace_since=?, skill=MIN(1.0, skill+0.03),
               morale=MIN(1.0, morale+0.05)
           WHERE id=?`,
          [date, p.id]
        );
        db.run(
          `UPDATE squadron_state
           SET morale=MIN(1.0, morale+0.025)
           WHERE campaign_id=? AND squadron_id=?`,
          [camp.id, sq.id]
        );
        addEvent(
          db,
          camp.id,
          turn,
          date,
          "award",
          `${p.name} becomes an ace`,
          `${p.name} of ${sq.name} is officially credited with a fifth aerial victory and recognized as an ace.`
        );
        notes.push(
          p.isPlayer
            ? "You have been officially recognized as an ace."
            : `${sq.code}: ${p.name} has been recognized as an ace.`
        );
        p.isAce = true;
        p.aceSince = date;
        p.skill = Math.min(1, p.skill + 0.03);
        p.morale = Math.min(1, p.morale + 0.05);
        appendPilotHistory(db, {
          campaignId: camp.id,
          pilotId: p.id,
          squadronId: sq.id,
          date,
          turn,
          kind: "award",
          source: "career",
          summary: "Officially recognized as an ace.",
          details: { awardId: "ace_status", victories: p.victories }
        });
      }
      const curIdx = Math.max(0, ranks.findIndex((r) => r.id === p.rankId));
      const next = ranks[curIdx + 1];
      let rankIdx = curIdx;
      if (!p.aceRef && next && p.victories >= next.minVictories && p.sorties >= next.minSorties) {
        db.run("UPDATE pilots SET rank_id=? WHERE id=?", [next.id, p.id]);
        appendPilotHistory(db, {
          campaignId: camp.id,
          pilotId: p.id,
          squadronId: sq.id,
          date,
          turn,
          kind: "promotion",
          source: "career",
          summary: `Promoted from ${ranks[curIdx].name} to ${next.name}.`,
          details: { fromRankId: ranks[curIdx].id, toRankId: next.id }
        });
        addEvent(db, camp.id, turn, date, "award", `${p.name} promoted`, `${p.name} of ${sq.name} is promoted to ${next.name}.`);
        if (p.isPlayer) notes.push(`You have been promoted to ${next.name}.`);
        rankIdx = curIdx + 1;
      }

      if (!p.aceRef) {
        let earnedPosition = earnedFlightPosition(
          p.flightPosition,
          p.careerPoints,
          p.sorties,
          rankIdx
        );
        if (
          earnedPosition === "squadron_commander" &&
          commanderId &&
          commanderId !== p.id
        ) {
          earnedPosition = "flight_lead";
        }
        if (flightPositionPriority(earnedPosition) > flightPositionPriority(p.flightPosition)) {
          db.run("UPDATE pilots SET flight_position=? WHERE id=?", [earnedPosition, p.id]);
          appendPilotHistory(db, {
            campaignId: camp.id,
            pilotId: p.id,
            squadronId: sq.id,
            date,
            turn,
            kind: "appointment",
            source: "career",
            summary: `Appointed ${flightPositionLabel(earnedPosition).toLowerCase()}.`,
            details: {
              fromPosition: p.flightPosition,
              toPosition: earnedPosition
            }
          });
          if (earnedPosition === "squadron_commander") commanderId = p.id;
          addEvent(
            db,
            camp.id,
            turn,
            date,
            "pilot",
            `${p.name} receives a flight appointment`,
            `${p.name} of ${sq.name} is now assigned as ${flightPositionLabel(earnedPosition).toLowerCase()}.`
          );
          if (p.isPlayer) notes.push(`New flight appointment: ${flightPositionLabel(earnedPosition)}.`);
        }
      }
      for (const a of awards) {
        if (p.awards.includes(a.id)) continue;
        const ok = (a.criteria.victories === undefined || p.victories >= a.criteria.victories) &&
          (a.criteria.sorties === undefined || p.sorties >= a.criteria.sorties) &&
          (a.criteria.victories !== undefined || a.criteria.sorties !== undefined);
        if (ok) {
          db.run("UPDATE pilots SET awards_json=? WHERE id=?", [JSON.stringify([...p.awards, a.id]), p.id]);
          appendPilotHistory(db, {
            campaignId: camp.id,
            pilotId: p.id,
            squadronId: sq.id,
            date,
            turn,
            kind: "award",
            source: "career",
            summary: `Awarded ${a.name}.`,
            details: { awardId: a.id, awardName: a.name }
          });
          addEvent(db, camp.id, turn, date, "award", `${a.name} awarded`, `${p.name} of ${sq.name} receives the ${a.name}.`);
          if (p.isPlayer) notes.push(`Awarded: ${a.name}.`);
          p.awards.push(a.id);
        }
      }
    }
  }
}

interface SideActivity {
  sorties: number;
  losses: number;
}

/** One calendar day of theater economics for both sides: mean-reverting regen
 *  toward the dated baseline minus that day's sortie/loss burn (see theater.ts).
 *  Threshold-crossing supply events fire on the day the crossing happens. */
function applyDailyTheaterLogistics(
  db: Db,
  camp: CampaignRow,
  profile: TheaterLogisticsProfile,
  date: string,
  turn: number,
  dayShiftKm: number,
  activity: Record<Side, SideActivity>,
  rng: Rng,
  notes: string[]
): void {
  const updated: Record<Side, ReturnType<typeof dailyTheaterUpdate>> = {
    allied: resourcesForSide(camp, "allied"),
    axis: resourcesForSide(camp, "axis")
  };

  for (const side of ["allied", "axis"] as const) {
    const before = resourcesForSide(camp, side);
    const sideRng = rng.fork(side);
    updated[side] = dailyTheaterUpdate({
      profile,
      side,
      date,
      current: before,
      sorties: activity[side].sorties,
      losses: activity[side].losses,
      pressureKm: side === "allied" ? dayShiftKm : -dayShiftKm,
      noise: {
        supply: sideRng.range(-0.003, 0.003),
        fuel: sideRng.range(-0.003, 0.003),
        munitions: sideRng.range(-0.003, 0.003)
      }
    });
    const { supply, fuel, munitions } = updated[side];

    const sideName = side === "allied" ? "Allied" : "Axis";
    if (before.supply >= 0.22 && supply < 0.22) {
      addEvent(
        db,
        camp.id,
        turn,
        date,
        "supply",
        `${sideName} aircraft replacements halted`,
        `${sideName} depot supply fell below the release threshold. Queued airframes will wait until the route recovers.`
      );
      notes.push(`${sideName} aircraft replacements are now held at depot.`);
    } else if (before.supply < 0.22 && supply >= 0.22) {
      addEvent(
        db,
        camp.id,
        turn,
        date,
        "supply",
        `${sideName} replacement route reopened`,
        `${sideName} depots may release queued aircraft again.`
      );
    }
    if (before.munitions >= 0.12 && munitions < 0.12) {
      addEvent(
        db,
        camp.id,
        turn,
        date,
        "supply",
        `${sideName} munitions rationed`,
        `${sideName} units are reducing armed sorties and reserving heavy ordnance.`
      );
    }
    if (before.fuel >= 0.1 && fuel < 0.1) {
      addEvent(
        db,
        camp.id,
        turn,
        date,
        "supply",
        `${sideName} aviation fuel exhausted`,
        `${sideName} fields have suspended refueling and are restricting flying to emergency operations.`
      );
      notes.push(`${sideName} air operations are restricted by a critical fuel shortage.`);
    } else if (before.fuel < 0.1 && fuel >= 0.1) {
      addEvent(
        db,
        camp.id,
        turn,
        date,
        "supply",
        `${sideName} fuel deliveries resume`,
        `${sideName} airfields may refuel operational aircraft again.`
      );
    }
  }

  db.run(
    `UPDATE campaigns
     SET supply_allied=?, supply_axis=?,
         fuel_allied=?, fuel_axis=?,
         munitions_allied=?, munitions_axis=?,
         logistics_momentum_allied=?, logistics_momentum_axis=?
     WHERE id=?`,
    [
      updated.allied.supply,
      updated.axis.supply,
      updated.allied.fuel,
      updated.axis.fuel,
      updated.allied.munitions,
      updated.axis.munitions,
      updated.allied.momentum,
      updated.axis.momentum,
      camp.id
    ]
  );
}

// --- the turn ---------------------------------------------------------------

export function resolveTurn(
  db: Db,
  world: World,
  campaignId: string,
  options: TurnResolutionOptions = {}
): TurnReport {
  const camp = getCampaign(db, campaignId);
  const playerUnavailablePilotIds = new Set(options.unavailablePilotIds ?? []);
  const flownPilotIds = new Set(playerUnavailablePilotIds);
  const unavailableAircraftIds = new Set(options.unavailableAircraftIds ?? []);
  const turn = camp.turn + 1;
  const newDate = addDays(camp.currentDate, camp.prefs.daysPerTurn);
  const headlines: string[] = [];
  const squadronNotes: string[] = [];
  const theaterProfile = theaterLogisticsProfile(camp.mapId);
  const posture = normalizeTheaterPosture(camp.theaterPosture);
  const playerPersona = db.get(
    `SELECT pl.squadron_id FROM personas p
     JOIN pilots pl ON pl.id=p.pilot_id
     WHERE p.campaign_id=? AND p.is_primary=1`,
    [campaignId]
  );
  const playerSide: Side = playerPersona
    ? world.squadron(String(playerPersona.squadron_id)).side
    : "allied";
  const map = world.map(camp.mapId);
  const startingAlliedGainKm = camp.frontShiftM / 1000 / map.axisDepthSignZ;
  let frontShiftKm = 0;
  let alliedSorties = 0;
  let axisSorties = 0;
  let alliedLosses = 0;
  let axisLosses = 0;
  let assessment: OperationalAssessment | null = null;
  let status = camp.status;

  db.transaction(() => {
    // Advance every calendar day exactly once. Historical personnel changes and
    // off-screen operations cannot be deferred to only the final day of a
    // multi-day turn because that erases intermediate sorties and losses.
    let previousDate = camp.currentDate;
    for (let d = addDays(camp.currentDate, 1); cmpIso(d, newDate) <= 0; d = addDays(d, 1)) {
      for (const evd of world.ds.events.filter((e) => e.date === d && (!e.mapId || e.mapId === camp.mapId))) {
        addEvent(db, campaignId, turn, d, "world", evd.title, evd.text);
        headlines.push(`${toDisplayDate(d)} — ${evd.title}`);
        if (evd.effects?.frontShiftKm) frontShiftKm += evd.effects.frontShiftKm;
        if (evd.effects?.supplyDelta) {
          const sd = evd.effects.supplyDelta;
          db.run("UPDATE campaigns SET supply_allied = MAX(0.1, MIN(1.0, supply_allied + ?)), supply_axis = MAX(0.1, MIN(1.0, supply_axis + ?)) WHERE id=?", [
            sd["allied"] ?? 0, sd["axis"] ?? 0, campaignId
          ]);
        }
        if (evd.effects?.tempoDelta) {
          for (const [key, delta] of Object.entries(evd.effects.tempoDelta)) {
            if (key === "allied" || key === "axis") {
              for (const s of world.squadronsOnMap(camp.mapId).filter((s) => s.side === key)) {
                db.run("UPDATE squadron_state SET tempo = MAX(0.2, MIN(2.0, tempo + ?)) WHERE campaign_id=? AND squadron_id=?", [delta, campaignId, s.id]);
              }
            } else {
              db.run("UPDATE squadron_state SET tempo = MAX(0.2, MIN(2.0, tempo + ?)) WHERE campaign_id=? AND squadron_id=?", [delta, campaignId, key]);
            }
          }
        }
      }
      synchronizeSquadronConversions(
        db,
        world,
        campaignId,
        camp.mapId,
        previousDate,
        d,
        turn
      );
      const reconCamp = getCampaign(db, campaignId);
      simulateDailyAiRecon(db, world, {
        id: reconCamp.id,
        mapId: reconCamp.mapId,
        seed: reconCamp.seed,
        aiReconSuccessChance: reconCamp.prefs.aiReconSuccessChance,
        supplyAllied: reconCamp.supplyAllied,
        supplyAxis: reconCamp.supplyAxis,
        fuelAllied: reconCamp.fuelAllied,
        fuelAxis: reconCamp.fuelAxis
      }, d, turn);
      const operationalCamp = getCampaign(db, campaignId);
      applyHistoricalPilotTimeline(db, world, operationalCamp, d, turn, squadronNotes);
      // Date-keyed so seven 1-day turns and one 7-day turn roll the same days.
      const dayRng = rngFor(camp.seed, 0, `world-${d}`);
      const dayFlownPilotIds = new Set(playerUnavailablePilotIds);
      let dayAlliedSorties = 0;
      let dayAxisSorties = 0;
      let dayAlliedLosses = 0;
      let dayAxisLosses = 0;
      for (const sq of world.squadronsOnMap(camp.mapId)) {
        const result = simulateSquadronDay(
          db,
          world,
          operationalCamp,
          sq.id,
          d,
          turn,
          dayRng.fork(sq.id),
          squadronNotes,
          dayFlownPilotIds,
          unavailableAircraftIds
        );
        if (sq.side === "allied") {
          dayAlliedSorties += result.sorties;
          dayAlliedLosses += result.losses;
        } else {
          dayAxisSorties += result.sorties;
          dayAxisLosses += result.losses;
        }
      }
      dayFlownPilotIds.forEach((pilotId) => flownPilotIds.add(pilotId));
      alliedSorties += dayAlliedSorties;
      axisSorties += dayAxisSorties;
      alliedLosses += dayAlliedLosses;
      axisLosses += dayAxisLosses;

      const dailyState = getCampaign(db, campaignId);
      const alliedReadiness =
        (dailyState.supplyAllied + dailyState.fuelAllied + dailyState.munitionsAllied) / 3 +
        dailyState.logisticsMomentumAllied * 0.1;
      const axisReadiness =
        (dailyState.supplyAxis + dailyState.fuelAxis + dailyState.munitionsAxis) / 3 +
        dailyState.logisticsMomentumAxis * 0.1;
      const pressure =
        (dayAlliedSorties - dayAxisSorties) * 0.02 +
        (alliedReadiness - axisReadiness) * 0.4 +
        dayRng.gauss() * 0.3;
      const dayShiftKm = Math.max(-2.5, Math.min(2.5, pressure));
      frontShiftKm += dayShiftKm;

      // Economics run per calendar day so 1-day and 7-day turns stay
      // equivalent over the same span: theater stocks mean-revert toward
      // baseline, then repairs, replacements, and crew rest tick one day.
      applyDailyTheaterLogistics(
        db,
        dailyState,
        theaterProfile,
        d,
        turn,
        dayShiftKm,
        {
          allied: { sorties: dayAlliedSorties, losses: dayAlliedLosses },
          axis: { sorties: dayAxisSorties, losses: dayAxisLosses }
        },
        rngFor(camp.seed, 0, `theater-${d}`),
        squadronNotes
      );
      const economyCamp = getCampaign(db, campaignId);
      tickRepairs(db, world, economyCamp, d, squadronNotes, 1);
      requestReplacements(
        db,
        world,
        { ...getCampaign(db, campaignId), currentDate: d },
        rngFor(camp.seed, 0, `requests-${d}`),
        squadronNotes
      );
      deliverReplacements(
        db,
        world,
        getCampaign(db, campaignId),
        d,
        rngFor(camp.seed, 0, `deliveries-${d}`),
        squadronNotes
      );
      for (const row of db.all(
        `SELECT id FROM pilots
         WHERE campaign_id=? AND status IN ('active','wounded','leave')`,
        [campaignId]
      )) {
        if (!dayFlownPilotIds.has(String(row.id))) {
          db.run("UPDATE pilots SET fatigue = MAX(0, fatigue - 0.08) WHERE id=?", [row.id]);
        }
      }

      // Daily strain accounting toward phased, historically gated collapse.
      const postureCamp = getCampaign(db, campaignId);
      const alliedGainKm = startingAlliedGainKm + frontShiftKm;
      for (const side of ["allied", "axis"] as const) {
        const stocks = resourcesForSide(postureCamp, side);
        const stress = dailyStress({
          profile: theaterProfile,
          side,
          date: d,
          stocks,
          alliedGainKm
        });
        posture[side] = updateSidePosture(posture[side], stress.stressed);
        if (
          posture.capitulated === null &&
          capitulationReady(theaterProfile, side, d, posture[side], stocks)
        ) {
          posture.capitulated = side;
          posture.capitulationDate = d;
        }
      }
      previousDate = d;
    }

    // Ground war pressure: accumulated daily sortie balance and supply nudge
    // the dynamic front offset once after the final day has been simulated.
    // Toward-axis pressure moves the front deeper into axis territory.
    const shiftM = frontShiftKm * 1000 * map.axisDepthSignZ;
    db.run("UPDATE campaigns SET front_shift_m = front_shift_m + ? WHERE id=?", [shiftM, campaignId]);
    if (Math.abs(frontShiftKm) >= 0.8) {
      addEvent(db, campaignId, turn, newDate, "front",
        frontShiftKm * 1 > 0 ? "Front line pressed forward" : "Enemy pressure on the line",
        `Ground fighting shifted the local front by about ${formatDistance(Math.abs(frontShiftKm) * 1000, camp.prefs.unitSystem)}. Convoys, artillery and armor are on the move; expect tasking to follow.`);
    }
    if (alliedLosses + axisLosses > 0) {
      headlines.push(`Air activity: ${alliedSorties + axisSorties} sorties flown across the sector, ${alliedLosses + axisLosses} aircraft lost.`);
    }

    // Operational turn score on top of the day-level economics: name the side
    // holding the initiative, then grant the winner a regen bonus and charge
    // the loser a surcharge, both scaled per calendar day.
    const assessedCamp = getCampaign(db, campaignId);
    assessment = assessOperationalTurn({
      turn,
      date: newDate,
      days: Math.max(1, camp.prefs.daysPerTurn),
      activity: {
        allied: { sorties: alliedSorties, losses: alliedLosses },
        axis: { sorties: axisSorties, losses: axisLosses }
      },
      frontShiftKm,
      stocks: {
        allied: resourcesForSide(assessedCamp, "allied"),
        axis: resourcesForSide(assessedCamp, "axis")
      },
      profile: theaterProfile,
      playerMissionScore: options.playerMissionScore ?? null,
      playerSide
    });
    const pressureDeltas = operationalPressureDeltas(assessment);
    db.run(
      `UPDATE campaigns
       SET supply_allied=MAX(0.02, MIN(1.0, supply_allied+?)),
           fuel_allied=MAX(0.02, MIN(1.0, fuel_allied+?)),
           munitions_allied=MAX(0.02, MIN(1.0, munitions_allied+?)),
           logistics_momentum_allied=MAX(-1.0, MIN(1.0, logistics_momentum_allied+?)),
           supply_axis=MAX(0.02, MIN(1.0, supply_axis+?)),
           fuel_axis=MAX(0.02, MIN(1.0, fuel_axis+?)),
           munitions_axis=MAX(0.02, MIN(1.0, munitions_axis+?)),
           logistics_momentum_axis=MAX(-1.0, MIN(1.0, logistics_momentum_axis+?))
       WHERE id=?`,
      [
        pressureDeltas.allied.supply,
        pressureDeltas.allied.fuel,
        pressureDeltas.allied.munitions,
        pressureDeltas.allied.momentum,
        pressureDeltas.axis.supply,
        pressureDeltas.axis.fuel,
        pressureDeltas.axis.munitions,
        pressureDeltas.axis.momentum,
        campaignId
      ]
    );
    headlines.push(`Sector assessment: ${assessment.summary[0]}`);

    tickTypeChanges(db, world, camp, newDate, turn);
    synchronizeSquadronConversions(
      db,
      world,
      campaignId,
      camp.mapId,
      newDate,
      newDate,
      turn
    );
    checkPromotionsAndAwards(db, world, getCampaign(db, campaignId), newDate, turn, headlines);

    // Phase transitions and terminal states from the daily strain ledger.
    status = campaignStatusFor(posture, playerSide);
    if (status !== camp.status) {
      if (isTerminalStatus(status)) {
        const loserName = posture.capitulated === "allied" ? "Allied" : "Axis";
        const title = status === "won"
          ? `${loserName} forces capitulate — the campaign is won`
          : `${loserName} forces capitulate — the campaign is lost`;
        const body = `Sustained shortages, frozen replacements, and front-line collapse have broken the ${loserName} war effort in this sector. Further combat missions are stood down; the roster and journal remain open for review.`;
        addEvent(db, campaignId, turn, posture.capitulationDate ?? newDate, "theater", title, body);
        db.run(
          "INSERT INTO journal (id, campaign_id, date, title, body, kind) VALUES (?,?,?,?,?, 'auto')",
          [newId("jrn"), campaignId, posture.capitulationDate ?? newDate, title, body]
        );
        headlines.push(title + ".");
      } else if (status !== "active") {
        const [phase, side] = status.split("_");
        const sideName = side === "allied" ? "Allied" : "Axis";
        addEvent(db, campaignId, turn, newDate, "theater",
          `${sideName} war effort under ${phase}`,
          phase === "collapse"
            ? `${sideName} logistics have been failing for weeks; replacements are frozen and operational viability is breaking down.`
            : `${sideName} stocks, replacements, and momentum have been failing together for days. The strain is beginning to tell.`);
      } else {
        addEvent(db, campaignId, turn, newDate, "theater",
          "Theater situation stabilized",
          "Supply routes and replacement flow have recovered; the sector returns to sustained operations.");
      }
    }

    db.run(
      `UPDATE campaigns
       SET current_date=?, turn=?, status=?, theater_posture_json=?, last_assessment_json=?
       WHERE id=?`,
      [newDate, turn, status, JSON.stringify(posture), JSON.stringify(assessment), campaignId]
    );
  });

  return {
    date: newDate,
    headlines,
    squadronNotes: [...new Set(squadronNotes)],
    frontShiftKm,
    assessment: assessment!,
    status
  };
}
