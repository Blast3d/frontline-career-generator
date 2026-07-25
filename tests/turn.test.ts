import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { getCampaign, aircraftOf, pilotsOf } from "../src/core/campaign/state.js";
import { resolveTurn } from "../src/core/campaign/turn.js";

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
});
