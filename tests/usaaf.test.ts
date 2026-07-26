import { describe, it, expect, beforeAll } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { getCampaign, pilotsOf } from "../src/core/campaign/state.js";
import { generateMission, previewMissionText } from "../src/core/mission/service.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { exportMission } from "../src/core/mission/export/exporter.js";
import { resolveTurn } from "../src/core/campaign/turn.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function usCampaign(db: Db, world: World, seed = 44, start = "1944-12-15", squadronId = "us_352fg") {
  return createCampaign(db, world, {
    name: "Bulge Test", datasetId: "base", mapId: "rheinland",
    startDate: start, playerName: "J. Doe", squadronId, seed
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

  it("generates a valid default P-51D mission with US country codes in the mission file", async () => {
    const db = await Db.open(null);
    const id = usCampaign(db, world, 45);
    expect(getCampaign(db, id).prefs.unitSystem).toBe("imperial");
    const draft = generateMission(db, world, id, {});
    expect(draft.plan.aircraftTypeId).toBe("p51d15");
    expect(draft.plan.enemyFlights.length).toBeGreaterThan(0);

    const issues = validatePlan(world, draft.plan, "rheinland", ["BOS", "BOBP", "BON"]);
    expect(issues.filter((i) => i.level === "error")).toEqual([]);

    draft.plan.weather.entry.cloudConfig = "winter\\04_overcast_05\\sky.ini";
    const text = previewMissionText(world, draft, "rheinland");
    expect(text).toContain("p51d15.txt");
    expect(text).toContain('GuiMap = "rheinland-winter"');
    expect(text).toContain("LANDSCAPE_Rheinland_wi");
    expect(text).toContain('CloudConfig = "winter\\04_Overcast_05\\sky.ini";');
    expect(text).not.toContain("LANDSCAPE_Rheinland_w\\");
    expect(text).not.toMatch(/winter\\(?:01_light|03_heavy|04_overcast|05_overcast)/);
    expect(text).toContain("    103 : 1;");           // USA registered as coalition 1
    expect(text).toContain("    201 : 2;");           // Germany registered as coalition 2
    expect(text).toMatch(/Country = 103;/);           // player flight carries US markings
    expect(text).toMatch(/Country = 201;/);           // interception flight is German
    expect(text).toContain(world.aircraftType(draft.plan.enemyFlights[0].typeId).script);
    expect(text).toContain("MCU_CMD_Formation\r\n{");
    expect(text).toContain("MCU_CMD_AttackArea\r\n{");
    expect(text).toContain("AttackAir = 1;");
    expect(text).toMatch(/OnEvents[\s\S]*?Type = 13;[\s\S]*?TarId = \d+;/);
    expect(text).toMatch(/MCU_Counter[\s\S]*?Targets = \[\d+,\d+\];[\s\S]*?Dropcount = 0;/);
    expect(text).toContain("IconId = 901;");
    expect(text).toContain("IconId = 902;");
    expect(text).toContain("IconId = 904;");
    expect(text).toContain("LineType = 14;");
    expect(text).toContain("LineType = 15;");
    expect(text).toContain("Ground control departure");
    expect(text).toContain("TaskType = 0;");
    expect(text).toContain("IconType = 902;");
    const planeBlocks = text.match(/^Plane\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    expect(planeBlocks.filter((candidate) => candidate.includes("AILevel = 0;"))).toHaveLength(1);
    expect(text).not.toMatch(/[^\x09\x0a\x0d\x20-\x7e]/);
    expect(draft.briefing).toContain("352nd Fighter Group");
    expect(draft.briefing).toMatch(/\d[\d,]* ft/);
    expect(draft.briefing).not.toContain("near Reported enemy air activity");
  });

  it("exports a standalone P-51D mission without importing unrelated generated scenery", async () => {
    const db = await Db.open(null);
    const id = usCampaign(db, world, 45);
    const draft = generateMission(db, world, id, { forceTemplateId: "t_artillery" });
    const il2Root = fs.mkdtempSync(path.join(os.tmpdir(), "fcg-il2-"));
    const missionDir = path.join(il2Root, "data", "Missions");
    fs.mkdirSync(missionDir, { recursive: true });
    fs.writeFileSync(path.join(missionDir, "_gen.Mission"), [
      "# Mission File Version = 1.0;",
      "",
      "Block",
      "{",
      "  Name = \"Terrain reference\";",
      `  XPos = ${draft.plan.target.x};`,
      "  YPos = 123;",
      `  ZPos = ${draft.plan.target.z};`,
      "  Model = \"graphics\\blocks\\dummy.mgm\";",
      "  Script = \"LuaScripts\\WorldObjects\\Blocks\\dummy.txt\";",
      "}",
      "",
      "Group",
      "{",
      "  Name = \"Editor statics\";",
      "  Block",
      "  {",
      "    Model = \"graphics\\blocks\\static_p47d28.mgm\";",
      "    Script = \"LuaScripts\\WorldObjects\\Blocks\\static_p47d28.txt\";",
      "  }",
      "}",
      ""
    ].join("\r\n"), "utf8");
    const missionCache = path.join(il2Root, "data", "mtreecache.eng");
    fs.writeFileSync(missionCache, "stale mission tree", "utf8");

    const exported = exportMission(world, draft.plan, "rheinland", il2Root, "FCG_Test_T001", "Test", draft.briefing, {
      runResaver: false
    });
    const text = fs.readFileSync(exported.missionPath, "utf8");
    expect(text).toContain("p51d15.txt");
    expect(text).not.toContain('Name = "Terrain reference";');
    expect(text).not.toContain('Name = "Editor statics";');
    expect(text).not.toContain("graphics\\blocks\\dummy.mgm");
    const playerPlane = text.match(/Plane\r\n\{[\s\S]*?AILevel = 0;[\s\S]*?\r\n\}\r\n/)?.[0] ?? "";
    expect(playerPlane).toContain("p51d15.txt");
    expect(playerPlane).not.toMatch(/p47|p-47|thunderbolt/i);
    expect(text).toContain("Vehicle\r\n{");
    expect(text).toContain("Effect\r\n{");
    expect(text).toContain(`YPos = ${draft.plan.target.y};`);
    expect(text).toContain("VillageSmoke_loop.txt");
    expect(text).toMatch(/# end of file\r\n$/);
    expect(exported.missionCache).toEqual({ invalidated: true, warning: "" });
    expect(fs.existsSync(missionCache)).toBe(false);
    const english = fs.readFileSync(exported.files.find((file) => file.endsWith(".eng"))!).toString("utf16le");
    const description = english.split("\r\n").find((line) => line.startsWith("1:"))!;
    expect(description).toContain("<b>352nd Fighter Group (det.) - Silence artillery positions</b>");
    expect(description).toContain("<b>ORDERS</b>");
    expect(description).toContain("<b>ROUTE</b>");
    expect(description).toContain("<br><br>");
    expect(description).not.toMatch(/[\r\n]/);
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
