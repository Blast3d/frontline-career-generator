import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { getCampaign, pilotsOf, aircraftOf } from "../src/core/campaign/state.js";
import { generateMission, previewMissionText, currentDraft } from "../src/core/mission/service.js";
import { selectMission } from "../src/core/mission/select.js";
import { rollWeather } from "../src/core/mission/weather.js";
import { Rng, hashSeed } from "../src/core/util/rng.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { writeLanguageFiles } from "../src/core/mission/export/localization.js";
import fs from "node:fs";
import os from "node:os";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function newCampaign(db: Db, world: World, seed = 42): string {
  return createCampaign(db, world, {
    name: "Test Campaign", datasetId: "base", mapId: "stalingrad",
    startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed
  });
}

describe("campaign + mission pipeline", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("seeds every squadron on the map with pilots and aircraft", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world);
    const camp = getCampaign(db, id);
    expect(camp.currentDate).toBe("1942-11-05");
    const pilots = pilotsOf(db, id);
    const aircraft = aircraftOf(db, id);
    expect(pilots.length).toBeGreaterThan(60);
    expect(aircraft.length).toBeGreaterThan(40);
    expect(pilots.some((p) => p.isPlayer)).toBe(true);
    expect(pilots.some((p) => p.aceRef)).toBe(true);
  });

  it("generates a deterministic draft for the same seed and reroll", async () => {
    const dbA = await Db.open(null);
    const dbB = await Db.open(null);
    const idA = newCampaign(dbA, world, 7);
    const idB = newCampaign(dbB, world, 7);
    const a = generateMission(dbA, world, idA, { reroll: 0 });
    const b = generateMission(dbB, world, idB, { reroll: 0 });
    expect(a.templateId).toBe(b.templateId);
    expect(a.plan.timeHHMM).toBe(b.plan.timeHHMM);
    expect(a.plan.target.x).toBeCloseTo(b.plan.target.x, 5);
    const c = generateMission(dbA, world, idA, { reroll: 1 });
    expect([c.templateId, c.plan.target.x]).not.toEqual([a.templateId, a.plan.target.x]);
  });

  it("selection excludes templates the ceiling forbids and honors force override", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world, 5);
    const camp = getCampaign(db, id);
    const badWeather = {
      ...rollWeather(world, camp.mapId, camp.currentDate, new Rng(1)),
      ceilingM: 450, visibilityM: 2600
    };
    const sel = selectMission(db, world, id, "vvs_237iap", badWeather, new Rng(hashSeed(5, "sel")));
    const t = world.ds.missionTemplates.find((x) => x.id === sel.template.id)!;
    expect(t.minCeilingM).toBeLessThanOrEqual(450);
    expect(sel.rationale.some((r) => r.effect === 0)).toBe(true);

    const forced = selectMission(db, world, id, "vvs_237iap", badWeather, new Rng(1), "t_patrol");
    expect(forced.template.id).toBe("t_patrol");
  });

  it("draft plan validates and the mission text has the required blocks", async () => {
    const db = await Db.open(null);
    const id = newCampaign(db, world, 11);
    const draft = generateMission(db, world, id, {});
    const issues = validatePlan(world, draft.plan, "stalingrad", ["BOS", "COLLECTOR"]);
    expect(issues.filter((i) => i.level === "error")).toEqual([]);

    const text = previewMissionText(world, draft, "stalingrad");
    expect(text).toContain("# Mission File Version = 1.0;");
    expect(text).toContain('GuiMap = "stalingrad-1942"');
    expect(text).toContain("MCU_TR_MissionBegin");
    expect(text).toContain("MCU_Icon");
    // Exactly one player-controlled aircraft.
    expect(text.match(/AILevel = 0;/g)?.length).toBe(1);
    // Waypoints chain to something (Targets never all empty).
    expect(text).toMatch(/MCU_Waypoint[\s\S]*?Targets = \[\d/);
    // The date uses the game's DD.MM.YYYY format.
    expect(text).toContain("Date = 05.11.1942;");
    const persisted = currentDraft(db, id);
    expect(persisted?.id).toBe(draft.id);
  });

  it("localization files are UTF-16LE with BOM and cover all languages", () => {
    const base = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fcg-")), "FCG_Test_T001");
    const written = writeLanguageFiles(base, ["Title", "Brief", "Author"]);
    const langs = written.map((f) => f.split(".").pop());
    for (const l of ["eng", "ger", "rus", "fra", "spa", "pol", "chs"]) expect(langs).toContain(l);
    const eng = fs.readFileSync(written.find((f) => f.endsWith(".eng"))!);
    expect(eng[0]).toBe(0xff);
    expect(eng[1]).toBe(0xfe);
    expect(eng.toString("utf16le")).toContain("0:Title");
  });
});
