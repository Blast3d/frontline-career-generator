import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { getCampaign, pilotsOf } from "../src/core/campaign/state.js";
import { generateMission, previewMissionText } from "../src/core/mission/service.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { resolveTurn } from "../src/core/campaign/turn.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function usCampaign(db: Db, world: World, seed = 44, start = "1944-12-15") {
  return createCampaign(db, world, {
    name: "Bulge Test", datasetId: "base", mapId: "rheinland",
    startDate: start, playerName: "J. Doe", squadronId: "us_366fg", seed
  });
}

describe("USAAF theater", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("player starts as a Flight Officer with real USAAF ranks above", async () => {
    const db = await Db.open(null);
    const id = usCampaign(db, world);
    const player = pilotsOf(db, id).find((p) => p.isPlayer)!;
    expect(player.rankId).toBe("flight_officer");
    const ladder = world.ranksFor("usaaf").ranks.map((r) => r.name);
    expect(ladder).toEqual([
      "Flight Officer", "Second Lieutenant", "First Lieutenant", "Captain",
      "Major", "Lieutenant Colonel", "Colonel"
    ]);
  });

  it("generates a valid P-47 mission with US country codes in the mission file", async () => {
    const db = await Db.open(null);
    const id = usCampaign(db, world, 45);
    const draft = generateMission(db, world, id, {});
    expect(draft.plan.aircraftTypeId).toBe("p47d28");

    const issues = validatePlan(world, draft.plan, "rheinland", ["BOS", "BOBP"]);
    expect(issues.filter((i) => i.level === "error")).toEqual([]);

    const text = previewMissionText(world, draft, "rheinland");
    expect(text).toContain('GuiMap = "rheinland-winter"');
    expect(text).toContain("    103 : 1;");           // USA registered as coalition 1
    expect(text).toMatch(/Country = 103;/);           // player flight carries US markings
    expect(text).toMatch(/Country = 201;/);           // opposition is German
    expect(text).not.toMatch(/Name = "[^"]*—[^"]*"[\s\S]{0,400}?Country = 101;/); // no Soviet-flagged crew planes
    expect(draft.briefing).toContain("366th Fighter Group");
  });

  it("ground targets on the Rhineland map come from the western vehicle set", async () => {
    // Try several seeds until a strike profile with ground objects appears.
    for (let seed = 50; seed < 60; seed++) {
      const db = await Db.open(null);
      const id = usCampaign(db, world, seed);
      const draft = generateMission(db, world, id, { forceTemplateId: "t_convoy" });
      const targets = draft.plan.groundObjects.filter((g) => g.role === "target");
      if (!targets.length) continue;
      for (const g of targets) {
        const vt = world.ds.vehicles.find((v) => v.id === g.vehicleTypeId)!;
        expect(vt.mapIds ?? []).toContain("rheinland");
      }
      return;
    }
    throw new Error("no convoy targets generated across seeds");
  });

  it("first turn fires the Ardennes offensive and the world reacts", async () => {
    const db = await Db.open(null);
    const id = usCampaign(db, world, 46, "1944-12-15");
    const rep = resolveTurn(db, world, id);
    expect(rep.date).toBe("1944-12-16");
    expect(rep.headlines.join("|")).toContain("Ardennes");
    const camp = getCampaign(db, id);
    expect(camp.frontShiftM).toBeLessThan(0); // German offensive pushes the line west
  });

  it("US decorations exist with era-correct names", () => {
    const names = world.ds.awards.filter((a) => a.service === "usaaf").map((a) => a.name);
    for (const n of ["Air Medal", "Distinguished Flying Cross", "Silver Star", "Distinguished Service Cross", "Medal of Honor"]) {
      expect(names).toContain(n);
    }
  });

  it("both P-51 versions from the game are selectable on the US side", async () => {
    // Every Mustang module in Great Battles is present with the right content pack.
    const b5 = world.aircraftType("p51b5");
    const d15 = world.aircraftType("p51d15");
    expect(b5.contentPack).toBe("BON");
    expect(d15.contentPack).toBe("BOBP");
    // Each is flown by a selectable USAAF squadron at the campaign's opening date.
    const flownAtStart = world.ds.squadrons
      .filter((s) => s.service === "usaaf")
      .map((s) => world.squadronAircraftType(s, "1944-12-15").id);
    expect(flownAtStart).toContain("p51b5");
    expect(flownAtStart).toContain("p51d15");

    // A campaign in the 354th starts on the B-model and the plan validates with BON owned.
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Pioneer Test", datasetId: "base", mapId: "rheinland",
      startDate: "1944-12-15", playerName: "S. Reed", squadronId: "us_354fg", seed: 48
    });
    const draft = generateMission(db, world, id, {});
    expect(draft.plan.aircraftTypeId).toBe("p51b5");
    const issues = validatePlan(world, draft.plan, "rheinland", ["BOS", "BOBP", "BON"]);
    expect(issues.filter((i) => i.level === "error")).toEqual([]);
    expect(previewMissionText(world, draft, "rheinland")).toContain("p51b5.txt");

    // Dated re-equipment: the Pioneer Mustangs move to the D-15 in February 1945.
    const sq354 = world.squadron("us_354fg");
    expect(world.squadronAircraftType(sq354, "1945-01-20").id).toBe("p51b5");
    expect(world.squadronAircraftType(sq354, "1945-02-05").id).toBe("p51d15");
  });
});
