import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createCampaign } from "../src/core/campaign/create.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { airfieldMovementClearance } from "../src/core/mission/airfieldGeometry.js";
import { eligibleMissionSquadrons } from "../src/core/mission/eligibility.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { previewMissionText, generateMission } from "../src/core/mission/service.js";
import { dist, distToPolyline } from "../src/core/util/geo.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");
const OWNED_PACKS = ["BOS", "BOBP", "BON"];

async function campaign(world: World, seed: number): Promise<{ db: Db; id: string }> {
  const db = await Db.open(null);
  const id = createCampaign(db, world, {
    name: "Player Mission Profiles Test",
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

function blocks(text: string, name: string): string[] {
  return text.match(new RegExp(`^${name}\\r?\\n\\{[\\s\\S]*?^\\}\\r?$`, "gm")) ?? [];
}

function field(block: string, name: string): string {
  const match = block.match(new RegExp(`^\\s*${name} = (.+);$`, "m"));
  if (!match) throw new Error(`Missing ${name} in mission block:\n${block}`);
  return match[1];
}

describe("first-class player mission profiles", () => {
  let world: World;

  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("builds the opposing bomber corridor before deriving a strategic interception route", async () => {
    const { db, id } = await campaign(world, 7001);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_intercept",
      ownedPacks: OWNED_PACKS,
      reroll: 0
    });
    const intercept = draft.plan.interceptPackage!;
    const bombers = draft.plan.ambientFlights!.find((flight) =>
      flight.flightId === intercept.bomberFlightId
    )!;
    const routePoint = draft.plan.waypoints[intercept.interceptWaypointIndex];
    const eligible = eligibleMissionSquadrons(world, {
      mapId: "rheinland",
      date: draft.plan.date,
      side: "axis",
      squadronRoles: ["attack", "dive_bomber", "level_bomber"],
      payloadKinds: ["bombs", "mixed"],
      ownedPacks: OWNED_PACKS
    });

    expect(draft.plan.profileKind).toBe("strategic_intercept");
    expect(bombers.purpose).toBe("enemy_bombing_raid");
    expect(eligible.some(({ squadron, type }) =>
      squadron.id === bombers.squadronId && type.id === bombers.typeId
    )).toBe(true);
    expect(Math.min(...bombers.route.slice(1, 3).map((point) => dist(point, routePoint))))
      .toBeLessThan(1);
    expect(draft.plan.airObjectiveFlightIds).toContain(bombers.flightId);
    expect(draft.briefing).toContain("Interception package:");
    // Player text must carry resolved landmark phrases, never backend jargon.
    expect(draft.briefing).not.toMatch(/strategic area/i);
    expect(intercept.defendedTarget.description).not.toMatch(/strategic area/i);
    expect(validatePlan(world, draft.plan, "rheinland", OWNED_PACKS)
      .filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("scrambles through a brief airfield rally circle against incoming attackers", async () => {
    const { db, id } = await campaign(world, 7002);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_scramble",
      ownedPacks: OWNED_PACKS,
      reroll: 0
    });
    const hold = draft.plan.playerHold!;
    const holdPoints = hold.waypointIndices.map((index) => draft.plan.waypoints[index]);
    const bombers = draft.plan.ambientFlights!.find((flight) =>
      flight.flightId === draft.plan.interceptPackage!.bomberFlightId
    )!;

    expect(draft.plan.profileKind).toBe("airfield_defense");
    expect(hold.durationSec).toBeGreaterThanOrEqual(45);
    expect(holdPoints).toHaveLength(4);
    expect(holdPoints.every((point) => point.action === "hold")).toBe(true);
    expect(new Set(holdPoints.map((point) => `${point.x}:${point.z}`)).size).toBe(4);
    expect(Math.max(...holdPoints.map((point) => dist(point, hold.center))))
      .toBeLessThan(3000);
    expect(bombers.attack.x).toBeCloseTo(draft.plan.homeField.x, -2);
    expect(bombers.attack.z).toBeCloseTo(draft.plan.homeField.z, -2);
    expect(draft.briefing).toContain("Airfield defense rally:");
    expect(previewMissionText(world, draft, "rheinland")).toContain("Airfield rally hold A");
    expect(validatePlan(world, draft.plan, "rheinland", OWNED_PACKS)
      .filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("keeps the dedicated CAP box low and aligned to the live front", async () => {
    const { db, id } = await campaign(world, 7003);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_low_cap",
      ownedPacks: OWNED_PACKS,
      reroll: 0
    });
    const patrol = draft.plan.waypoints.filter((waypoint) => waypoint.action === "patrol");

    expect(draft.plan.profileKind).toBe("low_alt_cap");
    expect(patrol).toHaveLength(4);
    expect(Math.max(...patrol.map((waypoint) => waypoint.altM))).toBeLessThanOrEqual(1200);
    const center = {
      x: patrol.reduce((sum, point) => sum + point.x, 0) / patrol.length,
      z: patrol.reduce((sum, point) => sum + point.z, 0) / patrol.length
    };
    expect(distToPolyline(center, draft.plan.frontLine!).d).toBeLessThan(11_000);
    expect(validatePlan(world, draft.plan, "rheinland", OWNED_PACKS)
      .filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("exports independently scored mixed assault pockets along the live front", async () => {
    const { db, id } = await campaign(world, 7004);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_ground_hunt",
      ownedPacks: OWNED_PACKS,
      reroll: 0
    });
    const pockets = draft.plan.objectivePockets!;
    const targetObjects = draft.plan.groundObjects.filter((object) => object.role === "target");

    expect(pockets.length).toBeGreaterThanOrEqual(2);
    for (const pocket of pockets) {
      const objects = targetObjects.filter((object) => object.objectivePocketId === pocket.id);
      const kinds = new Set(objects.map((object) => world.ds.vehicles.find((vehicle) =>
        vehicle.id === object.vehicleTypeId
      )!.kind));
      expect(objects).toHaveLength(pocket.targetCount);
      expect(pocket.killThreshold).toBe(Math.ceil(pocket.targetCount * 0.6));
      expect([...kinds]).toEqual(expect.arrayContaining(["armor", "artillery", "truck"]));
      expect(distToPolyline(pocket, draft.plan.frontLine!).d).toBeLessThan(6000);
      expect(objects.every((object) => Number.isFinite(object.y))).toBe(true);
      for (const object of objects) {
        for (const airfield of world.ds.airfields.filter((candidate) =>
          candidate.mapId === "rheinland"
        )) {
          const clearance = airfieldMovementClearance(airfield, object);
          expect(clearance.runwayM).toBeGreaterThanOrEqual(500);
          expect(clearance.taxiM).toBeGreaterThanOrEqual(300);
        }
      }
    }

    const text = previewMissionText(world, draft, "rheinland");
    const counters = blocks(text, "MCU_Counter");
    const overall = counters.find((block) => block.includes("Clear") && block.includes("assault pockets"))!;
    expect(Number(field(overall, "Counter"))).toBe(pockets.length);
    for (const pocket of pockets) {
      const counter = counters.find((block) => block.includes(`${pocket.label}: destroy`))!;
      expect(Number(field(counter, "Counter"))).toBe(pocket.killThreshold);
      expect(field(counter, "Targets")).toContain(field(overall, "Index"));
    }
    expect(draft.briefing).toContain("Assault objective:");
    expect(validatePlan(world, draft.plan, "rheinland", OWNED_PACKS)
      .filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("rejects unsupported and date-invalid opposing package assets", async () => {
    const { db, id } = await campaign(world, 7005);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_intercept",
      ownedPacks: OWNED_PACKS,
      reroll: 0
    });
    const invalid = structuredClone(draft.plan);
    const bombers = invalid.ambientFlights!.find((flight) =>
      flight.flightId === invalid.interceptPackage!.bomberFlightId
    )!;
    bombers.typeId = "b26b55";

    expect(validatePlan(world, invalid, "rheinland", OWNED_PACKS)
      .map((issue) => issue.code)).toContain("historical-aircraft-package");
    expect(validatePlan(world, draft.plan, "rheinland", [])
      .map((issue) => issue.code)).toContain("content-missing");

    const futureDataset = structuredClone(loadDatasetPack(PACK_DIR));
    for (const type of futureDataset.aircraft) {
      if (type.side === "axis" && type.roles.some((role) =>
        ["attack", "dive_bomber", "level_bomber"].includes(role)
      )) {
        type.availableFrom = "1945-01-01";
      }
    }
    const futureWorld = new World(futureDataset);
    const futureCampaign = await campaign(futureWorld, 7006);
    expect(() => generateMission(futureCampaign.db, futureWorld, futureCampaign.id, {
      forceTemplateId: "t_intercept",
      ownedPacks: OWNED_PACKS,
      reroll: 0
    })).toThrow(/unavailable|profile/i);
  });
});
