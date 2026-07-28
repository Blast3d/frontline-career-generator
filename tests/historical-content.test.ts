import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createCampaign } from "../src/core/campaign/create.js";
import { CONTENT_PACKS } from "../src/core/config/contentPacks.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { MapDefSchema } from "../src/core/data/types.js";
import {
  eligibleMissionSquadrons,
  eligibleMissionVehicles
} from "../src/core/mission/eligibility.js";
import { buildMissionFile } from "../src/core/mission/export/missionfile.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { generateMission, type MissionDraft } from "../src/core/mission/service.js";
import { selectMission } from "../src/core/mission/select.js";
import { rollWeather } from "../src/core/mission/weather.js";
import { Rng } from "../src/core/util/rng.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

async function rheinlandCampaign(world: World, seed: number): Promise<{ db: Db; id: string }> {
  const db = await Db.open(null);
  const id = createCampaign(db, world, {
    name: "Historical Content Test",
    datasetId: "base",
    mapId: "rheinland",
    startDate: "1944-12-15",
    playerName: "A. Pilot",
    squadronId: "us_352fg",
    seed
  });
  db.run("UPDATE pilots SET career_points=30 WHERE campaign_id=? AND is_player=1", [id]);
  return { db, id };
}

describe("historical content and module scaffold", () => {
  let world: World;

  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("keeps native medium bombers AI-only and historically allocated", async () => {
    expect(world.aircraftType("b25draf").control).toBe("ai_only");
    expect(world.aircraftType("b26b55").control).toBe("ai_only");
    expect(world.squadron("raf_180sq").playerSelectable).toBe(false);
    expect(world.squadron("us_322bg").playerSelectable).toBe(false);
    expect(world.squadron("us_387bg").playerSelectable).toBe(false);
    const db = await Db.open(null);
    expect(() => createCampaign(db, world, {
      name: "Invalid AI Career",
      datasetId: "base",
      mapId: "rheinland",
      startDate: "1944-12-15",
      playerName: "A. Pilot",
      squadronId: "raf_180sq",
      seed: 1
    })).toThrow(/AI-only operational unit/);

    const decemberBombers = eligibleMissionSquadrons(world, {
      mapId: "rheinland",
      date: "1944-12-15",
      side: "allied",
      squadronRoles: ["level_bomber"],
      payloadKinds: ["bombs"],
      ownedPacks: ["BOBP", "BON"]
    });
    expect(decemberBombers.map(({ type }) => type.id)).toContain("b25draf");
    expect(decemberBombers.map(({ type }) => type.id)).toContain("b26b55");
    expect(decemberBombers.map(({ squadron }) => squadron.id)).toEqual(
      expect.arrayContaining(["us_322bg", "us_387bg"])
    );

    const melsbroek = world.airfield("af_b58_melsbroek");
    expect(melsbroek).toMatchObject({
      x: 152464.74,
      y: 38.309,
      z: 94078.072
    });
    expect(melsbroek.runwayEnd).toMatchObject({
      x: 153326.095,
      y: 38.309,
      z: 96193.865
    });

    const aprilBombers = eligibleMissionSquadrons(world, {
      mapId: "rheinland",
      date: "1945-04-10",
      side: "allied",
      squadronRoles: ["level_bomber"],
      payloadKinds: ["bombs"],
      ownedPacks: ["BON"]
    });
    expect(aprilBombers.map(({ type }) => type.id)).toContain("b26b55");

    const permissiveDataset = structuredClone(loadDatasetPack(PACK_DIR));
    permissiveDataset.squadrons.find((squadron) =>
      squadron.id === "raf_180sq"
    )!.playerSelectable = true;
    const permissiveWorld = new World(permissiveDataset);
    const permissiveDb = await Db.open(null);
    expect(() => createCampaign(permissiveDb, permissiveWorld, {
      name: "Invalid AI Aircraft Career",
      datasetId: "base",
      mapId: "rheinland",
      startDate: "1944-12-15",
      playerName: "A. Pilot",
      squadronId: "raf_180sq",
      seed: 2
    })).toThrow(/no flyable aircraft/i);
  });

  it("filters aircraft and vehicle pools by selected content", () => {
    const noBodenplatteBombers = eligibleMissionSquadrons(world, {
      mapId: "rheinland",
      date: "1944-12-15",
      side: "allied",
      squadronRoles: ["level_bomber"],
      payloadKinds: ["bombs"],
      ownedPacks: ["BON"]
    });
    expect(noBodenplatteBombers.map(({ type }) => type.id)).not.toContain("b25draf");

    const alliedArmor = eligibleMissionVehicles(world, {
      mapId: "rheinland",
      date: "1944-12-15",
      side: "allied",
      kind: "armor",
      ownedPacks: ["BOBP"]
    }).map((vehicle) => vehicle.id);
    expect(alliedArmor).toEqual(expect.arrayContaining(["us_sherman", "us_m4a3"]));
  });

  it("generates historically valid friendly B-25 and B-26 support", async () => {
    const { db, id } = await rheinlandCampaign(world, 19441215);
    let bomberDraft: MissionDraft | undefined;
    const generatedBomberTypes = new Set<string>();
    for (let reroll = 0; reroll < 60; reroll++) {
      const draft = generateMission(db, world, id, {
        forceTemplateId: "t_ground_attack",
        ownedPacks: ["BOBP", "BON"],
        reroll
      });
      for (const flight of draft.plan.ambientFlights ?? []) {
        if (flight.purpose !== "friendly_bombing_raid") continue;
        generatedBomberTypes.add(flight.typeId);
        if (flight.typeId === "b25draf") bomberDraft = draft;
      }
      if (bomberDraft && generatedBomberTypes.has("b26b55")) break;
    }
    expect(bomberDraft).toBeDefined();
    expect([...generatedBomberTypes]).toEqual(expect.arrayContaining(["b25draf", "b26b55"]));
    expect(bomberDraft!.briefing).toContain("Friendly bomber support");

    const ownershipIssues = validatePlan(
      world,
      bomberDraft!.plan,
      "rheinland",
      ["BON"],
      "imperial"
    );
    expect(ownershipIssues.some((issue) => issue.code === "map-content-pack")).toBe(true);
    expect(ownershipIssues.some((issue) =>
      issue.code === "content-missing" && issue.message.includes("B-25D")
    )).toBe(true);
  });

  it("keeps abstract photo-recon proxies out of mission export", async () => {
    for (const id of ["us_10prg", "lw_nagr13_1"]) {
      const squadron = world.squadron(id);
      expect(squadron).toMatchObject({
        role: "recon",
        playerSelectable: false,
        missionExportable: false,
        aiReconCapability: { mode: "offscreen_abstract" }
      });
    }
    const packageRecon = eligibleMissionSquadrons(world, {
      mapId: "rheinland",
      date: "1944-12-15",
      side: "allied",
      squadronRoles: ["recon"],
      ownedPacks: ["BOBP"]
    });
    expect(packageRecon.map(({ squadron }) => squadron.id)).not.toContain("us_10prg");

    const { db, id } = await rheinlandCampaign(world, 19441216);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_patrol",
      ownedPacks: ["BOBP", "BON"],
      reroll: 1
    });
    const invalid = structuredClone(draft.plan);
    const flight = invalid.ambientFlights?.[0];
    expect(flight).toBeDefined();
    flight!.squadronId = "us_10prg";
    flight!.typeId = "p38j25";

    expect(validatePlan(
      world,
      invalid,
      "rheinland",
      ["BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("abstract-unit-export");
  });

  it("applies dated target priorities with visible selection rationale", async () => {
    const { db, id } = await rheinlandCampaign(world, 19441220);
    db.run("UPDATE campaigns SET current_date='1944-12-20' WHERE id=?", [id]);
    const weather = {
      ...rollWeather(world, "rheinland", "1944-12-20", new Rng(1)),
      ceilingM: 5000,
      visibilityM: 20_000
    };
    const preferred = selectMission(
      db, world, id, "us_352fg", weather, new Rng(2), "t_escort"
    );
    const noPreferenceDataset = structuredClone(loadDatasetPack(PACK_DIR));
    noPreferenceDataset.targetPreferences = [];
    const baseline = selectMission(
      db,
      new World(noPreferenceDataset),
      id,
      "us_352fg",
      weather,
      new Rng(2),
      "t_escort"
    );
    const preferredWeight = preferred.candidates.find((candidate) =>
      candidate.id === "t_escort"
    )!.weight;
    const baselineWeight = baseline.candidates.find((candidate) =>
      candidate.id === "t_escort"
    )!.weight;

    expect(preferredWeight / baselineWeight).toBeCloseTo(1.25, 2);
    expect(preferred.rationale).toContainEqual(expect.objectContaining({
      factor: "Historical target priority",
      detail: expect.stringContaining("Ardennes"),
      effect: 1.25
    }));
    expect(baseline.rationale.some((item) =>
      item.factor === "Historical target priority"
    )).toBe(false);
  });

  it("scaffolds planned modules without treating them as playable maps", () => {
    expect(world.map("stalingrad").requiredContentPacks).toEqual(["BOS"]);
    expect(world.map("stalingrad").theaterProfile).toBe("eastern");
    expect(world.map("rheinland").requiredContentPacks).toEqual(["BOBP"]);
    expect(world.map("rheinland").theaterProfile).toBe("western");

    const planned = CONTENT_PACKS.filter((pack) => pack.readiness === "planned");
    expect(planned.map((pack) => pack.id)).toEqual(
      expect.arrayContaining(["BOM", "BOK", "BON"])
    );
    expect(world.ds.maps.map((map) => map.id)).not.toEqual(
      expect.arrayContaining(["moscow", "kuban", "normandy"])
    );
  });

  it("defaults optional map metadata for older imported datasets", () => {
    const parsed = MapDefSchema.parse({
      id: "legacy",
      name: "Legacy map",
      sizeX: 1000,
      sizeZ: 1000,
      guiMap: "legacy",
      seasons: {
        winter: {
          hmap: "height.hini",
          textures: "textures.tini",
          forests: "woods.wds",
          seasonPrefix: "wi"
        }
      },
      axisDepthSignZ: 1
    });
    expect(parsed.requiredContentPacks).toEqual([]);
    expect(parsed.status).toBe("active");
    expect(parsed.theaterProfile).toBeUndefined();
  });

  it("exports representative owned-content missions for both active theaters", async () => {
    const rheinland = await rheinlandCampaign(world, 5101);
    const rheinlandDraft = generateMission(rheinland.db, world, rheinland.id, {
      forceTemplateId: "t_patrol",
      ownedPacks: ["BOBP", "BON"],
      reroll: 2
    });
    const rheinlandServiceVehicle = world.ds.vehicles.find((vehicle) =>
      vehicle.id === rheinlandDraft.plan.serviceVehicleTypeId
    );
    expect(rheinlandServiceVehicle).toBeDefined();
    expect(["BOBP", "BON"]).toContain(rheinlandServiceVehicle!.contentPack);
    expect(validatePlan(
      world,
      rheinlandDraft.plan,
      "rheinland",
      ["BOBP", "BON"],
      "imperial"
    ).filter((issue) => issue.level === "error")).toEqual([]);
    expect(buildMissionFile(
      world,
      rheinlandDraft.plan,
      "rheinland",
      rheinlandDraft.templateName,
      rheinlandDraft.briefing
    ).missionText)
      .toContain("# Mission File Version = 1.0;");

    const db = await Db.open(null);
    const stalingradId = createCampaign(db, world, {
      name: "Stalingrad Export Test",
      datasetId: "base",
      mapId: "stalingrad",
      startDate: "1942-11-05",
      playerName: "T. Pilot",
      squadronId: "vvs_237iap",
      seed: 5102
    });
    const stalingradDraft = generateMission(db, world, stalingradId, {
      forceTemplateId: "t_patrol",
      ownedPacks: ["BOS"],
      reroll: 3
    });
    const stalingradServiceVehicle = world.ds.vehicles.find((vehicle) =>
      vehicle.id === stalingradDraft.plan.serviceVehicleTypeId
    );
    expect(stalingradServiceVehicle?.contentPack).toBe("BOS");
    expect(validatePlan(
      world,
      stalingradDraft.plan,
      "stalingrad",
      ["BOS"],
      "metric"
    ).filter((issue) => issue.level === "error")).toEqual([]);
    expect(buildMissionFile(
      world,
      stalingradDraft.plan,
      "stalingrad",
      stalingradDraft.templateName,
      stalingradDraft.briefing
    ).missionText)
      .toContain("# Mission File Version = 1.0;");
  });
});
