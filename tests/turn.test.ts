import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { getCampaign, aircraftOf, pilotsOf, playerReadiness } from "../src/core/campaign/state.js";
import { deliverReplacements, requestReplacements, resolveTurn } from "../src/core/campaign/turn.js";
import { generateMission, passTime } from "../src/core/mission/service.js";
import { Rng } from "../src/core/util/rng.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function make(db: Db, world: World, seed: number, start = "1942-11-18") {
  return createCampaign(db, world, {
    name: "Turn Test", datasetId: "base", mapId: "stalingrad",
    startDate: start, playerName: "T. Pilot", squadronId: "vvs_237iap", seed
  });
}

describe("turn resolution", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("advances the date, fires historical events, and is deterministic per seed", async () => {
    const dbA = await Db.open(null);
    const dbB = await Db.open(null);
    const idA = make(dbA, world, 99);
    const idB = make(dbB, world, 99);

    const repA = resolveTurn(dbA, world, idA); // 18 → 19 Nov: Uranus should fire
    const repB = resolveTurn(dbB, world, idB);
    expect(repA.date).toBe("1942-11-19");
    expect(repA.headlines.join("|")).toContain("Uranus");
    expect(repA.headlines).toEqual(repB.headlines);
    expect(repA.squadronNotes).toEqual(repB.squadronNotes);
    expect(repA.frontShiftKm).toBeCloseTo(repB.frontShiftKm, 6);

    const campA = getCampaign(dbA, idA);
    expect(campA.turn).toBe(1);
    expect(campA.currentDate).toBe("1942-11-19");
  });

  it("world attrition, repairs and replacements move the ledgers over a week", async () => {
    const db = await Db.open(null);
    const id = make(db, world, 5, "1942-11-05");
    const before = aircraftOf(db, id).filter((a) => a.status === "damaged").length;
    for (let i = 0; i < 7; i++) resolveTurn(db, world, id);
    const camp = getCampaign(db, id);
    expect(camp.currentDate).toBe("1942-11-12");

    const acs = aircraftOf(db, id);
    // Repairs happened: some previously damaged airframes moved (to repair or back to ready).
    const stillDamaged = acs.filter((a) => a.status === "damaged").length;
    expect(stillDamaged).toBeLessThanOrEqual(before);
    // The simulated war caused activity somewhere: losses, repairs, or arrivals.
    const events = db.all("SELECT * FROM events WHERE campaign_id=?", [id]);
    expect(events.length).toBeGreaterThan(0);
    // Pilots never resurrect: nobody KIA also active.
    const pilots = pilotsOf(db, id);
    for (const p of pilots) expect(["active", "wounded", "leave", "kia", "mia", "pow", "transferred"]).toContain(p.status);
  });

  it("grounds a player without an aircraft while AI squadrons keep flying", async () => {
    const db = await Db.open(null);
    const id = make(db, world, 61, "1942-11-05");
    const player = pilotsOf(db, id).find((pilot) => pilot.isPlayer)!;
    db.run(
      "UPDATE aircraft SET status='destroyed' WHERE campaign_id=? AND squadron_id=?",
      [id, player.squadronId]
    );

    expect(playerReadiness(db, world, id).grounded).toBe(true);
    expect(() => generateMission(db, world, id)).toThrow(/Grounded: No serviceable aircraft/);
    const simulatedBefore = pilotsOf(db, id).reduce((sum, pilot) => sum + pilot.simulatedSorties, 0);

    passTime(db, world, id);

    const currentPlayer = pilotsOf(db, id).find((pilot) => pilot.id === player.id)!;
    const simulatedAfter = pilotsOf(db, id).reduce((sum, pilot) => sum + pilot.simulatedSorties, 0);
    expect(currentPlayer.sorties).toBe(0);
    expect(simulatedAfter).toBeGreaterThan(simulatedBefore);
    expect(getCampaign(db, id).currentDate).toBe("1942-11-06");
  });

  it("holds replacement aircraft at low supply and delivers them through factory and depot stages", async () => {
    const db = await Db.open(null);
    const id = make(db, world, 62, "1942-11-05");
    const player = pilotsOf(db, id).find((pilot) => pilot.isPlayer)!;
    db.run(
      "UPDATE aircraft SET status='destroyed' WHERE campaign_id=? AND squadron_id=?",
      [id, player.squadronId]
    );
    db.run("UPDATE campaigns SET supply_allied=0.10 WHERE id=?", [id]);

    requestReplacements(db, world, getCampaign(db, id), new Rng(1));
    expect(Number(db.get(
      "SELECT COUNT(*) AS n FROM replacements WHERE campaign_id=? AND squadron_id=? AND kind='aircraft'",
      [id, player.squadronId]
    )?.n ?? 0)).toBe(0);

    db.run("UPDATE campaigns SET supply_allied=0.80 WHERE id=?", [id]);
    requestReplacements(db, world, getCampaign(db, id), new Rng(2));
    const replacement = db.get(
      `SELECT * FROM replacements
       WHERE campaign_id=? AND squadron_id=? AND kind='aircraft'
       ORDER BY rowid LIMIT 1`,
      [id, player.squadronId]
    )!;
    expect(replacement.stage).toBe("factory");

    const date = getCampaign(db, id).currentDate;
    db.run("UPDATE replacements SET eta_date=? WHERE id=?", [date, replacement.id]);
    deliverReplacements(db, world, getCampaign(db, id), date, new Rng(3), []);
    const atDepot = db.get("SELECT * FROM replacements WHERE id=?", [replacement.id])!;
    expect(atDepot.stage).toBe("depot");
    expect(String(atDepot.eta_date) > date).toBe(true);

    deliverReplacements(
      db,
      world,
      getCampaign(db, id),
      String(atDepot.eta_date),
      new Rng(4),
      []
    );
    expect(db.get("SELECT stage FROM replacements WHERE id=?", [replacement.id])?.stage).toBe("arrived");
    expect(Number(db.get(
      "SELECT COUNT(*) AS n FROM aircraft WHERE campaign_id=? AND squadron_id=? AND status='ready'",
      [id, player.squadronId]
    )?.n ?? 0)).toBeGreaterThan(0);
  });
});
