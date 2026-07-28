import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createCampaign } from "../src/core/campaign/create.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { previewMissionText, generateMission, type MissionDraft } from "../src/core/mission/service.js";
import { dist, distToPolyline } from "../src/core/util/geo.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

async function campaign(
  world: World,
  seed: number,
  squadronId = "us_352fg"
): Promise<{ db: Db; id: string }> {
  const db = await Db.open(null);
  const id = createCampaign(db, world, {
    name: "Objective Trigger Test",
    datasetId: "base",
    mapId: "rheinland",
    startDate: "1944-12-15",
    playerName: "A. Pilot",
    squadronId,
    seed
  });
  // Objective wiring tests need compatible advanced equipment, not a bypass around merit rules.
  db.run("UPDATE pilots SET career_points=30 WHERE campaign_id=? AND is_player=1", [id]);
  return { db, id };
}

function blocks(text: string, name: string): string[] {
  return text.match(new RegExp(`^${name}\\r?\\n\\{[\\s\\S]*?^\\}\\r?$`, "gm")) ?? [];
}

function numericField(block: string, name: string): number {
  const match = block.match(new RegExp(`^\\s*${name} = (\\d+);$`, "m"));
  if (!match) throw new Error(`Missing ${name} in mission block:\n${block}`);
  return Number(match[1]);
}

function findDraft(
  db: Db,
  world: World,
  campaignId: string,
  templateId: string,
  predicate: (draft: MissionDraft) => boolean
): MissionDraft {
  for (let reroll = 0; reroll < 80; reroll++) {
    const draft = generateMission(db, world, campaignId, {
      forceTemplateId: templateId,
      reroll
    });
    if (predicate(draft)) return draft;
  }
  throw new Error(`No deterministic ${templateId} draft matched the requested condition.`);
}

describe("mission objective triggers", () => {
  let world: World;

  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("requires destruction of primary ground targets instead of completing at the target waypoint", async () => {
    const { db, id } = await campaign(world, 901);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_ground_attack",
      reroll: 0
    });
    const targetObjects = draft.plan.groundObjects.filter((object) => object.role === "target");
    expect(targetObjects.length).toBeGreaterThan(0);

    const text = previewMissionText(world, draft, "rheinland");
    const targetVehicles = blocks(text, "Vehicle").filter((block) =>
      /^  Name = ".* target";$/m.test(block)
    );
    const groundCounter = blocks(text, "MCU_Counter").find((block) =>
      block.includes("primary ground targets")
    );
    const objective = blocks(text, "MCU_TR_MissionObjective")[0];

    expect(targetVehicles).toHaveLength(targetObjects.length);
    expect(groundCounter).toBeDefined();
    expect(numericField(groundCounter!, "Counter")).toBe(Math.ceil(targetObjects.length * 0.6));

    const counterId = numericField(groundCounter!, "Index");
    const objectiveId = numericField(objective, "Index");
    const entities = blocks(text, "MCU_TR_Entity");
    for (const vehicle of targetVehicles) {
      const entityId = numericField(vehicle, "LinkTrId");
      const entity = entities.find((block) => numericField(block, "Index") === entityId);
      expect(entity).toBeDefined();
      expect(entity).toContain("Type = 13;");
      expect(entity).toContain(`TarId = ${counterId};`);
    }

    expect(groundCounter).toContain(`Targets = [${objectiveId},`);
    expect(blocks(text, "MCU_Waypoint").every((block) =>
      !new RegExp(`Targets = \\[[^\\]]*\\b${objectiveId}\\b`).test(block)
    )).toBe(true);
  });

  it("uses four distinct patrol legs and keeps the route alive through the last leg", async () => {
    const { db, id } = await campaign(world, 902);
    const draft = findDraft(
      db,
      world,
      id,
      "t_patrol",
      (candidate) => candidate.plan.enemyFlights.length > 0
    );
    const patrol = draft.plan.waypoints.filter((waypoint) => waypoint.action === "patrol");

    expect(patrol.map((waypoint) => waypoint.label)).toEqual([
      "Patrol leg A",
      "Patrol leg B",
      "Patrol leg C",
      "Patrol leg D"
    ]);
    for (let i = 0; i < patrol.length; i++) {
      for (let j = i + 1; j < patrol.length; j++) {
        expect(dist(patrol[i], patrol[j])).toBeGreaterThan(1000);
      }
    }
    const center = {
      x: patrol.reduce((sum, waypoint) => sum + waypoint.x, 0) / patrol.length,
      z: patrol.reduce((sum, waypoint) => sum + waypoint.z, 0) / patrol.length
    };
    const front = draft.plan.frontLine!;
    const nearest = distToPolyline(center, front);
    const frontA = front[nearest.seg];
    const frontB = front[nearest.seg + 1];
    const frontDx = frontB.x - frontA.x;
    const frontDz = frontB.z - frontA.z;
    const frontLength = Math.hypot(frontDx, frontDz);
    const patrolLegs = patrol.map((waypoint, index) => {
      const next = patrol[(index + 1) % patrol.length];
      const dx = next.x - waypoint.x;
      const dz = next.z - waypoint.z;
      const length = Math.hypot(dx, dz);
      return {
        length,
        alignment: Math.abs((dx * frontDx + dz * frontDz) / (length * frontLength))
      };
    });
    expect(nearest.d).toBeGreaterThan(1000);
    expect(nearest.d).toBeLessThan(11_000);
    expect(patrolLegs.every((leg) => leg.length > 3500)).toBe(true);
    expect(patrolLegs.filter((leg) => leg.length >= 20_000 && leg.alignment >= 0.9))
      .toHaveLength(2);

    const text = previewMissionText(world, draft, "rheinland");
    const objectiveId = numericField(blocks(text, "MCU_TR_MissionObjective")[0], "Index");
    const patrolWaypoints = blocks(text, "MCU_Waypoint").filter((block) =>
      /Name = "Patrol leg [A-D]";/.test(block)
    );
    const airCounter = blocks(text, "MCU_Counter").find((block) =>
      block.includes("enemy aircraft")
    );

    expect(patrolWaypoints).toHaveLength(4);
    expect(patrolWaypoints[3]).not.toContain("Targets = [];");
    expect(patrolWaypoints.every((block) => !block.includes(`Targets = [${objectiveId}]`))).toBe(true);
    expect(airCounter).toBeDefined();
    expect(airCounter).toContain(`Targets = [${objectiveId},`);
  });

  it("completes ferry and reconnaissance tasks at landing, not on first reaching the objective", async () => {
    const cases = [
      { templateId: "t_ferry", squadronId: "us_352fg", reroll: 0 },
      { templateId: "t_recon", squadronId: "lw_kg66_i", reroll: 1 }
    ] as const;
    for (const { templateId, squadronId, reroll } of cases) {
      const { db, id } = await campaign(world, 903, squadronId);
      const draft = generateMission(db, world, id, {
        forceTemplateId: templateId,
        reroll
      });
      const text = previewMissionText(world, draft, "rheinland");
      const objectiveId = numericField(blocks(text, "MCU_TR_MissionObjective")[0], "Index");
      const routeWaypoints = blocks(text, "MCU_Waypoint");
      const landing = routeWaypoints.find((block) => /^  Name = "Land at /m.test(block));
      const firstTaskPoint = routeWaypoints.find((block) =>
        /^  Name = "(Approach |Objective")/m.test(block)
      );

      expect(landing).toBeDefined();
      expect(landing).toMatch(new RegExp(`Targets = \\[[^\\]]*\\b${objectiveId}\\b`));
      expect(firstTaskPoint).toBeDefined();
      expect(firstTaskPoint).not.toMatch(new RegExp(`Targets = \\[[^\\]]*\\b${objectiveId}\\b`));
    }
  });
});
