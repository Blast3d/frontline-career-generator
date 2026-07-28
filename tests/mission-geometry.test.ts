import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createCampaign } from "../src/core/campaign/create.js";
import { resolveTurn } from "../src/core/campaign/turn.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { generateMission } from "../src/core/mission/service.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

async function rhinelandCampaign(world: World, seed = 71): Promise<{ db: Db; id: string }> {
  const db = await Db.open(null);
  const id = createCampaign(db, world, {
    name: "Geometry Test",
    datasetId: "base",
    mapId: "rheinland",
    startDate: "1944-12-15",
    playerName: "A. Pilot",
    squadronId: "us_352fg",
    seed
  });
  // These tests force advanced strike profiles; qualify the fixture without weakening campaign gates.
  db.run("UPDATE pilots SET career_points=30 WHERE campaign_id=? AND is_player=1", [id]);
  return { db, id };
}

describe("mission geography", () => {
  let world: World;

  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("uses the full Rhineland map and the Y-29 runway start", () => {
    const map = world.map("rheinland");
    const asch = world.airfield("af_y29_asch");

    expect([map.sizeX, map.sizeZ]).toEqual([384000, 460800]);
    expect(asch.x).toBeCloseTo(156335.916, 3);
    expect(asch.y).toBeCloseTo(97.079, 3);
    expect(asch.z).toBeCloseTo(171690.639, 3);
    expect(asch.heading).toBeCloseTo(56.68, 2);
    expect(asch.runwayEnd).toEqual({
      x: 157080.857,
      y: 97.079,
      z: 172823.755
    });
    expect(asch.taxiPaths).toHaveLength(2);
    expect(asch.taxiPaths?.every((path) => path.length >= 5)).toBe(true);
  });

  it("returns ordinary sorties to their departure runway", async () => {
    const { db, id } = await rhinelandCampaign(world, 72);
    const draft = generateMission(db, world, id, { forceTemplateId: "t_bridge" });
    const finalWaypoint = draft.plan.waypoints.at(-1)!;

    expect(draft.plan.target.siteId).toMatch(/^rh_bridge_/);
    expect(draft.plan.landingField?.id).toBe(draft.plan.homeField.id);
    expect(finalWaypoint.action).toBe("land");
    expect(finalWaypoint.x).toBeCloseTo(draft.plan.homeField.x, 3);
    expect(finalWaypoint.z).toBeCloseTo(draft.plan.homeField.z, 3);
  });

  it("places strike compositions on editor-validated objective elevations", async () => {
    const { db, id } = await rhinelandCampaign(world, 73);
    const draft = generateMission(db, world, id, { forceTemplateId: "t_artillery" });
    const site = world.ds.strategicLocations.find((candidate) => candidate.id === draft.plan.target.siteId);
    const targets = draft.plan.groundObjects.filter((object) => object.role === "target");

    expect(site).toBeDefined();
    expect(draft.plan.target.x).toBe(site!.x);
    expect(draft.plan.target.y).toBe(site!.y);
    expect(draft.plan.target.z).toBe(site!.z);
    expect(targets).toHaveLength(10);
    expect(targets.every((object) => object.y === site!.y)).toBe(true);
    expect(targets.filter((object) =>
      world.ds.vehicles.find((vehicle) => vehicle.id === object.vehicleTypeId)?.kind === "artillery"
    )).toHaveLength(6);
  });

  it("targets a real opposing airfield for airfield strikes", async () => {
    const { db, id } = await rhinelandCampaign(world, 74);
    const draft = generateMission(db, world, id, { forceTemplateId: "t_airfield" });
    const targetField = world.airfield(draft.plan.target.siteId!);

    expect(targetField.side).toBe("axis");
    expect(draft.plan.target.x).toBe(targetField.x);
    expect(draft.plan.target.y).toBe(targetField.y);
    expect(draft.plan.target.z).toBe(targetField.z);
    expect(draft.plan.target.description).toContain(targetField.name);
  });

  it("ends ferry missions at another friendly airfield", async () => {
    const { db, id } = await rhinelandCampaign(world, 75);
    const draft = generateMission(db, world, id, { forceTemplateId: "t_ferry" });
    const destination = draft.plan.landingField!;
    const finalWaypoint = draft.plan.waypoints.at(-1)!;

    expect(destination.id).not.toBe(draft.plan.homeField.id);
    expect(world.airfield(destination.id).side).toBe("allied");
    expect(draft.plan.target.siteId).toBe(destination.id);
    expect(finalWaypoint.action).toBe("land");
    expect(finalWaypoint.x).toBeCloseTo(destination.x, 3);
    expect(finalWaypoint.z).toBeCloseTo(destination.z, 3);
    expect(draft.briefing).toContain(`recover at ${destination.name}`);
  });

  it("moves ferry recovery deeper when the player's side is losing ground", async () => {
    const { db, id } = await rhinelandCampaign(world, 76);
    resolveTurn(db, world, id);
    const draft = generateMission(db, world, id, { forceTemplateId: "t_ferry" });

    expect(draft.plan.target.description).toMatch(/^Defensive relocation to /);
    expect(draft.plan.landingField?.id).not.toBe(draft.plan.homeField.id);
    expect(draft.plan.waypoints.at(-1)?.label).toBe(`Land at ${draft.plan.landingField?.name}`);
  });
});
