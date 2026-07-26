import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { Rng, rngFor } from "../util/rng.js";
import { newId } from "../util/id.js";
import { addDays, cmpIso, toDisplayDate } from "../util/dates.js";
import { formatDistance } from "../util/units.js";
import { getCampaign, pilotsOf, mapPilot, mapAircraft, CampaignRow } from "./state.js";
import { generatePilotName } from "./create.js";

/** One campaign turn = the world moving forward `daysPerTurn` days, resolved after
 *  the player's mission (or when the player passes time). Deterministic: everything
 *  draws from rngFor(campaign.seed, turn, purpose). */

export interface TurnReport {
  date: string;
  headlines: string[];
  squadronNotes: string[];
  frontShiftKm: number;
}

function addEvent(db: Db, campaignId: string, turn: number, date: string, kind: string, title: string, body = ""): void {
  db.run("INSERT INTO events (id, campaign_id, turn, date, kind, title, body) VALUES (?,?,?,?,?,?,?)", [
    newId("evt"), campaignId, turn, date, kind, title, body
  ]);
}

// --- replacement pipeline ---------------------------------------------------

export function requestReplacements(db: Db, world: World, camp: CampaignRow, rng: Rng): void {
  for (const sq of world.squadronsOnMap(camp.mapId)) {
    const type = world.squadronAircraftType(sq, camp.currentDate);
    const supply = sq.side === "allied" ? camp.supplyAllied : camp.supplyAxis;
    const acRows = db.all(
      "SELECT COUNT(*) AS n FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status IN ('ready','damaged','repair')",
      [camp.id, sq.id]
    );
    const acCount = Number(acRows[0].n);
    const pending = Number(
      db.get("SELECT COUNT(*) AS n FROM replacements WHERE campaign_id=? AND squadron_id=? AND kind='aircraft' AND stage!='arrived'", [camp.id, sq.id])!.n
    );
    const acShort = sq.establishment - acCount - pending;
    for (let i = 0; i < acShort; i++) {
      const delay = Math.max(1, Math.round(rng.range(2, 6) * (1.4 - supply)));
      db.run(
        "INSERT INTO replacements (id, campaign_id, kind, squadron_id, type_id, stage, eta_date, created_date) VALUES (?,?,?,?,?,?,?,?)",
        [newId("rep"), camp.id, "aircraft", sq.id, type.id, "factory", addDays(camp.currentDate, delay), camp.currentDate]
      );
    }
    const activeN = Number(db.get("SELECT COUNT(*) AS n FROM pilots WHERE campaign_id=? AND squadron_id=? AND status='active'", [camp.id, sq.id])!.n);
    const pendingP = Number(
      db.get("SELECT COUNT(*) AS n FROM replacements WHERE campaign_id=? AND squadron_id=? AND kind='pilot' AND stage!='arrived'", [camp.id, sq.id])!.n
    );
    const pShort = sq.establishment - activeN - pendingP;
    for (let i = 0; i < pShort; i++) {
      const delay = Math.max(2, Math.round(rng.range(3, 8) * (1.4 - supply)));
      db.run(
        "INSERT INTO replacements (id, campaign_id, kind, squadron_id, stage, eta_date, created_date) VALUES (?,?,?,?,?,?,?)",
        [newId("rep"), camp.id, "pilot", sq.id, "factory", addDays(camp.currentDate, delay), camp.currentDate]
      );
    }
  }
}

export function deliverReplacements(db: Db, world: World, camp: CampaignRow, date: string, rng: Rng, notes: string[]): void {
  const due = db.all(
    "SELECT * FROM replacements WHERE campaign_id=? AND stage!='arrived' AND eta_date<=?",
    [camp.id, date]
  );
  const marksBySq = new Map<string, number>();
  for (const r of due) {
    const sqId = String(r.squadron_id);
    const sq = world.squadron(sqId);
    if (String(r.kind) === "aircraft") {
      const typeId = String(r.type_id ?? world.squadronAircraftType(sq, date).id);
      const seq = (marksBySq.get(sqId) ?? 0) + 1;
      marksBySq.set(sqId, seq);
      db.run(
        "INSERT INTO aircraft (id, campaign_id, squadron_id, type_id, marking, status, condition, arrived_date) VALUES (?,?,?,?,?,?,1.0,?)",
        [newId("ac"), camp.id, sqId, typeId, (sq.side === "axis" ? "R" : "9") + rng.int(10, 99), "ready", date]
      );
      notes.push(`${sq.code}: replacement ${world.aircraftType(typeId).name} delivered from depot.`);
    } else {
      const ranks = world.ranksFor(sq.service).ranks;
      db.run(
        `INSERT INTO pilots (id, campaign_id, squadron_id, name, rank_id, is_player, skill, joined_date)
         VALUES (?,?,?,?,?,0,?,?)`,
        [newId("plt"), camp.id, sqId, generatePilotName(world, sq.service, rng), ranks[0].id, 0.2 + rng.float() * 0.3, date]
      );
      notes.push(`${sq.code}: a replacement pilot reported for duty.`);
    }
    db.run("UPDATE replacements SET stage='arrived' WHERE id=?", [r.id]);
  }
}

// --- repairs, recovery, aircraft type withdrawal ----------------------------

function tickRepairs(db: Db, camp: CampaignRow, date: string, rng: Rng): void {
  for (const r of db.all("SELECT * FROM aircraft WHERE campaign_id=? AND status='damaged'", [camp.id])) {
    const ac = mapAircraft(r);
    const days = ac.condition > 0.7 ? rng.int(1, 2) : rng.int(2, 6);
    db.run("UPDATE aircraft SET status='repair', repair_until=? WHERE id=?", [addDays(date, days), ac.id]);
  }
  db.run("UPDATE aircraft SET status='ready', condition=1.0, repair_until=NULL WHERE campaign_id=? AND status='repair' AND repair_until<=?", [camp.id, date]);
  db.run("UPDATE pilots SET status='active', wound_until=NULL WHERE campaign_id=? AND status IN ('wounded','leave') AND wound_until IS NOT NULL AND wound_until<=?", [camp.id, date]);
}

function tickTypeChanges(db: Db, world: World, camp: CampaignRow, date: string, turn: number): void {
  for (const sq of world.squadronsOnMap(camp.mapId)) {
    const want = world.squadronAircraftType(sq, date).id;
    const rows = db.all(
      "SELECT DISTINCT type_id FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status IN ('ready','damaged','repair')",
      [camp.id, sq.id]
    );
    for (const r of rows) {
      if (String(r.type_id) !== want) {
        db.run(
          "UPDATE aircraft SET status='withdrawn' WHERE campaign_id=? AND squadron_id=? AND type_id=? AND status IN ('ready','damaged','repair')",
          [camp.id, sq.id, r.type_id]
        );
        addEvent(db, camp.id, turn, date, "supply", `${sq.code} re-equips`,
          `${sq.name} hands its ${world.aircraftType(String(r.type_id)).name}s back to the depot; ${world.aircraftType(want).name}s are inbound.`);
      }
    }
  }
}

// --- world activity ----------------------------------------------------------

function simulateSquadronDay(db: Db, world: World, camp: CampaignRow, sqId: string, date: string, turn: number, rng: Rng, notes: string[]): { sorties: number; losses: number } {
  const sq = world.squadron(sqId);
  const state = db.get("SELECT morale, tempo FROM squadron_state WHERE campaign_id=? AND squadron_id=?", [camp.id, sqId]);
  const tempo = state ? Number(state.tempo) : 1;
  const ready = db.all("SELECT * FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status='ready'", [camp.id, sqId]).map(mapAircraft);
  const pilots = pilotsOf(db, camp.id, sqId).filter((p) => p.status === "active" && !p.isPlayer);
  if (ready.length === 0 || pilots.length === 0) return { sorties: 0, losses: 0 };

  const weatherFactor = rng.range(0.6, 1.1);
  const sorties = Math.max(0, Math.round(Math.min(ready.length, pilots.length) * tempo * weatherFactor * 0.7));
  let losses = 0;

  const baseLoss: Record<string, number> = { fighter: 0.015, attack: 0.03, dive_bomber: 0.028, level_bomber: 0.022, recon: 0.012, transport: 0.01 };
  for (let s = 0; s < sorties; s++) {
    if (rng.chance((baseLoss[sq.role] ?? 0.02) * (1.2 - sq.quality * 0.5))) {
      losses++;
      const ac = rng.pick(ready);
      db.run("UPDATE aircraft SET status='destroyed' WHERE id=?", [ac.id]);
      const pilot = rng.pick(pilots);
      const roll = rng.float();
      if (roll < 0.45) {
        db.run("UPDATE pilots SET status='kia' WHERE id=?", [pilot.id]);
        notes.push(`${sq.code}: ${pilot.name} failed to return.`);
        addEvent(db, camp.id, turn, date, "pilot", `${pilot.name} lost`, `${sq.name} reports ${pilot.name} missing, believed killed, during operations near the front.`);
      } else if (roll < 0.65) {
        db.run("UPDATE pilots SET status='pow' WHERE id=?", [pilot.id]);
        notes.push(`${sq.code}: ${pilot.name} down behind the lines — presumed captured.`);
      } else {
        db.run("UPDATE pilots SET status='wounded', wound_until=? WHERE id=?", [addDays(date, rng.int(4, 15)), pilot.id]);
        notes.push(`${sq.code}: ${pilot.name} wounded; aircraft written off.`);
      }
    } else if (rng.chance(0.05)) {
      const ac = rng.pick(ready);
      db.run("UPDATE aircraft SET status='damaged', condition=? WHERE id=?", [rng.range(0.35, 0.8), ac.id]);
    }
  }

  // Occasional ace scoring keeps the ladder alive.
  const aces = pilots.filter((p) => p.victories >= 3 || p.aceRef);
  if (aces.length && rng.chance(0.25 * tempo)) {
    const ace = rng.pick(aces);
    db.run("UPDATE pilots SET victories = victories + 1 WHERE id=?", [ace.id]);
    addEvent(db, camp.id, turn, date, "pilot", `${ace.name} scores`, `${sq.name} credits ${ace.name} with another victory (${ace.victories + 1} total).`);
  }

  // fatigue & morale drift
  db.run("UPDATE pilots SET fatigue = MIN(1.0, fatigue + 0.05) WHERE campaign_id=? AND squadron_id=? AND status='active' AND is_player=0", [camp.id, sqId]);
  const moraleDelta = losses > 0 ? -0.05 * losses : 0.02;
  db.run("UPDATE squadron_state SET morale = MAX(0.05, MIN(1.0, morale + ?)) WHERE campaign_id=? AND squadron_id=?", [moraleDelta, camp.id, sqId]);
  return { sorties, losses };
}

// --- promotions & awards -----------------------------------------------------

function checkPromotionsAndAwards(db: Db, world: World, camp: CampaignRow, date: string, turn: number, notes: string[]): void {
  for (const sq of world.squadronsOnMap(camp.mapId)) {
    const ranks = world.ranksFor(sq.service).ranks;
    const awards = world.ds.awards.filter((a) => a.service === sq.service);
    for (const p of pilotsOf(db, camp.id, sq.id)) {
      if (["kia", "mia", "pow", "transferred"].includes(p.status)) continue;
      const curIdx = Math.max(0, ranks.findIndex((r) => r.id === p.rankId));
      const next = ranks[curIdx + 1];
      if (next && p.victories >= next.minVictories && p.sorties >= next.minSorties) {
        db.run("UPDATE pilots SET rank_id=? WHERE id=?", [next.id, p.id]);
        addEvent(db, camp.id, turn, date, "award", `${p.name} promoted`, `${p.name} of ${sq.name} is promoted to ${next.name}.`);
        if (p.isPlayer) notes.push(`You have been promoted to ${next.name}.`);
      }
      for (const a of awards) {
        if (p.awards.includes(a.id)) continue;
        const ok = (a.criteria.victories === undefined || p.victories >= a.criteria.victories) &&
          (a.criteria.sorties === undefined || p.sorties >= a.criteria.sorties) &&
          (a.criteria.victories !== undefined || a.criteria.sorties !== undefined);
        if (ok) {
          db.run("UPDATE pilots SET awards_json=? WHERE id=?", [JSON.stringify([...p.awards, a.id]), p.id]);
          addEvent(db, camp.id, turn, date, "award", `${a.name} awarded`, `${p.name} of ${sq.name} receives the ${a.name}.`);
          if (p.isPlayer) notes.push(`Awarded: ${a.name}.`);
          p.awards.push(a.id);
        }
      }
    }
  }
}

// --- the turn ---------------------------------------------------------------

export function resolveTurn(db: Db, world: World, campaignId: string): TurnReport {
  const camp = getCampaign(db, campaignId);
  const turn = camp.turn + 1;
  const rng = rngFor(camp.seed, turn, "world");
  const newDate = addDays(camp.currentDate, camp.prefs.daysPerTurn);
  const headlines: string[] = [];
  const squadronNotes: string[] = [];
  let frontShiftKm = 0;

  db.transaction(() => {
    // Historical events between old and new date (inclusive of newDate).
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
    }

    // Ground war pressure: sortie balance + supply nudges the dynamic front offset.
    let alliedSorties = 0, axisSorties = 0, alliedLosses = 0, axisLosses = 0;
    for (const sq of world.squadronsOnMap(camp.mapId)) {
      const r = simulateSquadronDay(db, world, camp, sq.id, newDate, turn, rng.fork(sq.id), squadronNotes);
      if (sq.side === "allied") { alliedSorties += r.sorties; alliedLosses += r.losses; }
      else { axisSorties += r.sorties; axisLosses += r.losses; }
    }
    const refreshed = getCampaign(db, campaignId);
    const pressure = (alliedSorties - axisSorties) * 0.02 + (refreshed.supplyAllied - refreshed.supplyAxis) * 0.4 + rng.gauss() * 0.3;
    frontShiftKm += Math.max(-2.5, Math.min(2.5, pressure));
    const map = world.map(camp.mapId);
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

    tickRepairs(db, camp, newDate, rng.fork("repairs"));
    tickTypeChanges(db, world, camp, newDate, turn);
    requestReplacements(db, world, { ...camp, currentDate: newDate }, rng.fork("requests"));
    deliverReplacements(db, world, camp, newDate, rng.fork("deliveries"), squadronNotes);
    checkPromotionsAndAwards(db, world, camp, newDate, turn, headlines);

    // Player pilots recover a little fatigue on non-flying days.
    db.run("UPDATE pilots SET fatigue = MAX(0, fatigue - 0.08) WHERE campaign_id=? AND is_player=1", [campaignId]);
    db.run("UPDATE campaigns SET current_date=?, turn=? WHERE id=?", [newDate, turn, campaignId]);
  });

  return { date: newDate, headlines, squadronNotes, frontShiftKm };
}
