import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createCampaign } from "../src/core/campaign/create.js";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import {
  generateMission,
  previewMissionText,
  type MissionDraft
} from "../src/core/mission/service.js";
import { buildMissionFile } from "../src/core/mission/export/missionfile.js";
import { validatePlan } from "../src/core/mission/export/validate.js";
import { dist } from "../src/core/util/geo.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

async function campaign(world: World, seed: number): Promise<{ db: Db; id: string }> {
  const db = await Db.open(null);
  const id = createCampaign(db, world, {
    name: "Escort Rendezvous Test",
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

function findEscortDraft(db: Db, world: World, campaignId: string): MissionDraft {
  for (let reroll = 0; reroll < 40; reroll++) {
    const draft = generateMission(db, world, campaignId, {
      forceTemplateId: "t_escort",
      reroll
    });
    if (draft.plan.ambientFlights?.some(
      (flight) => flight.purpose === "friendly_strike" && flight.rendezvousHold
    )) {
      return draft;
    }
  }
  throw new Error("No deterministic escort draft produced a friendly strike rendezvous hold.");
}

function blocks(text: string, name: string): string[] {
  return text.match(new RegExp(`^${name}\\r?\\n\\{[\\s\\S]*?^\\}\\r?$`, "gm")) ?? [];
}

function field(block: string, name: string): string {
  const match = block.match(new RegExp(`^\\s*${name} = (.+);$`, "m"));
  if (!match) throw new Error(`Missing ${name} in mission block:\n${block}`);
  return match[1];
}

function routeDurationSec(
  route: Array<{ x: number; z: number; speedKph: number }>,
  throughIndex: number
): number {
  let seconds = 0;
  for (let index = 1; index <= throughIndex; index++) {
    seconds += dist(route[index - 1], route[index]) /
      Math.max(1, route[index].speedKph / 3.6);
  }
  return seconds;
}

describe("escort rendezvous holding", () => {
  let world: World;

  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("holds the friendly strike until the player flight approaches and signals with green flares", async () => {
    const { db, id } = await campaign(world, 1201);
    const draft = findEscortDraft(db, world, id);
    const strike = draft.plan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike" && flight.rendezvousHold
    )!;
    const hold = strike.rendezvousHold!;
    const targetObjects = draft.plan.groundObjects.filter((object) => object.role === "target");

    expect(draft.plan.target.kind).toBe("friendly_flight");
    expect(draft.plan.target.siteId).toBeDefined();
    expect(draft.plan.target.y).toEqual(expect.any(Number));
    expect(targetObjects).toHaveLength(10);
    expect(targetObjects.every((object) => object.y === draft.plan.target.y)).toBe(true);
    expect(["bombs", "mixed"]).toContain(
      world.aircraftType(strike.typeId).payloads.find((payload) =>
        payload.id === strike.payloadId
      )?.kind
    );
    expect(strike.startDelaySec).toBeGreaterThanOrEqual(1);
    expect(strike.attack.routeIndex).toBe(hold.releaseRouteIndex! + 1);
    expect(strike.attack.y).toBe(draft.plan.target.y);
    const bombApproach = strike.route[strike.attack.routeIndex - 1];
    const initialPoint = strike.route[strike.attack.routeIndex];
    const bombEgress = strike.route[strike.attack.routeIndex + 1];
    const initialPointDistanceM = dist(initialPoint, strike.attack);
    expect(initialPointDistanceM).toBeGreaterThanOrEqual(8000);
    expect(initialPointDistanceM).toBeLessThanOrEqual(12_000);
    expect(dist(bombApproach, strike.attack)).toBeGreaterThan(initialPointDistanceM);
    expect(dist(bombEgress, strike.attack)).toBeGreaterThan(strike.attack.radiusM);
    const approachToTarget = {
      x: strike.attack.x - bombApproach.x,
      z: strike.attack.z - bombApproach.z
    };
    const runToTarget = {
      x: strike.attack.x - initialPoint.x,
      z: strike.attack.z - initialPoint.z
    };
    expect(
      (approachToTarget.x * runToTarget.x + approachToTarget.z * runToTarget.z) /
      (dist(bombApproach, strike.attack) * initialPointDistanceM)
    ).toBeGreaterThan(0.99);
    // Lateral egress: never a through-target continuation of the attack axis.
    const egressForwardM =
      ((bombEgress.x - strike.attack.x) * runToTarget.x +
        (bombEgress.z - strike.attack.z) * runToTarget.z) / initialPointDistanceM;
    expect(egressForwardM).toBeLessThan(dist(bombEgress, strike.attack) * 0.5);
    expect(strike.route[hold.holdEntryRouteIndex!]).toEqual(hold.route[0]);
    expect(dist(strike.route[hold.holdEntryRouteIndex!], hold.center)).toBeLessThan(1);
    expect(strike.groundStart?.airfieldId ?? hold.sourceAirfieldId).toBe(hold.sourceAirfieldId);
    expect(hold.stagingDurationSec).toBeGreaterThan(0);
    expect(hold.stagingDurationSec).toBeLessThanOrEqual(600);
    expect(hold.releaseRouteIndex).toBeGreaterThan(hold.holdEntryRouteIndex!);
    expect(hold.route).toHaveLength(5);
    expect(Math.max(...hold.route.map((point) => dist(point, hold.center)))).toBeLessThan(1500);
    expect(hold.releaseRadiusM).toBe(5000);
    expect(hold.timeoutSec).toBe(720);
    expect(hold.flareIntervalSec).toBe(60);
    expect(draft.plan.playerCover?.targetFlightId).toBe(strike.flightId);
    const playerArrivalSec = routeDurationSec(
      draft.plan.waypoints,
      draft.plan.playerCover!.startWaypointIndex
    );
    const strikeArrivalSec = strike.startDelaySec + hold.stagingDurationSec!;
    expect(strikeArrivalSec).toBeLessThan(playerArrivalSec - 30);
    expect(strikeArrivalSec).toBeGreaterThan(playerArrivalSec - 90);
    expect(validatePlan(
      world,
      draft.plan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).filter((issue) => issue.level === "error")).toEqual([]);

    expect(draft.briefing).toContain("Rendezvous:");
    expect(draft.briefing).toContain(world.airfield(hold.sourceAirfieldId!).name);
    expect(draft.briefing).toContain("will reach the marked holding area");
    expect(draft.briefing).toContain("green signal flares every 60 seconds");
    expect(draft.briefing).toContain("(5 km)");
    expect(draft.briefing).toContain("after 12 minutes");

    const text = previewMissionText(world, draft, "rheinland");
    const built = buildMissionFile(
      world,
      draft.plan,
      "rheinland",
      "Escort Rendezvous Test",
      draft.briefing
    );
    const rendezvousLabel = `ESCORT RENDEZVOUS | ${strike.count} AIRCRAFT HOLDING`;
    const rendezvousLabelId = built.lcStrings.indexOf(rendezvousLabel);
    expect(rendezvousLabelId).toBeGreaterThanOrEqual(0);
    const rendezvousIcons = blocks(built.missionText, "MCU_Icon").filter((block) =>
      block.includes(`LCName = ${rendezvousLabelId};`)
    );
    expect(rendezvousIcons).toHaveLength(1);
    expect(field(rendezvousIcons[0], "Targets")).not.toBe("[]");
    expect(field(rendezvousIcons[0], "XPos")).toBe(hold.center.x.toFixed(3));
    expect(field(rendezvousIcons[0], "ZPos")).toBe(hold.center.z.toFixed(3));
    expect(rendezvousIcons[0]).toContain("LineType = 14;");
    expect(rendezvousIcons[0]).toContain("RColor = 45;");
    expect(rendezvousIcons[0]).toContain("GColor = 200;");
    expect(rendezvousIcons[0]).toContain("BColor = 120;");
    expect(rendezvousIcons[0]).toContain("Coalitions = [1];");

    const holdWaypoints = blocks(text, "MCU_Waypoint").filter((block) =>
      block.includes('Name = "Friendly strike rendezvous hold ')
    );
    expect(holdWaypoints).toHaveLength(5);
    for (let index = 0; index < holdWaypoints.length; index++) {
      const nextIndex = Number(field(holdWaypoints[(index + 1) % holdWaypoints.length], "Index"));
      expect(field(holdWaypoints[index], "Targets")).toBe(`[${nextIndex}]`);
      expect(field(holdWaypoints[index], "Objects")).not.toBe("[]");
    }

    const checkZone = blocks(text, "MCU_CheckZone").find((block) =>
      block.includes('Name = "Escort flight approaching rendezvous";')
    )!;
    const timeout = blocks(text, "MCU_Timer").find((block) =>
      block.includes('Name = "Friendly strike rendezvous timeout";')
    )!;
    expect(checkZone).toBeDefined();
    expect(checkZone).toContain("Zone = 5000;");
    expect(checkZone).toContain("PlaneCoalitions = [1];");
    expect(timeout).toContain("Time = 720;");
    expect(field(checkZone, "Targets")).toBe(field(timeout, "Targets"));

    const playerPlaneEntities = draft.plan.crew.map((slot) => {
      const plane = blocks(text, "Plane").find((block) =>
        block.includes(`Name = "${slot.pilotName} ${slot.marking}";`)
      )!;
      return Number(field(plane, "LinkTrId"));
    });
    const checkZoneObjects = field(checkZone, "Objects");
    expect(playerPlaneEntities.every((entityId) =>
      checkZoneObjects.includes(String(entityId))
    )).toBe(true);

    const formation = blocks(text, "MCU_CMD_Formation").find((block) =>
      block.includes('Name = "Friendly strike formation";')
    )!;
    expect(formation).toContain("FormationType = 1;");
    expect(formation).toContain("FormationDensity = 2;");
    expect(text).toContain('Name = "Close friendly strike rendezvous hold";');
    expect(text).toContain('Name = "Friendly strike leave rendezvous hold";');
    expect(text).toContain('Name = "Friendly strike depart rendezvous";');

    const flareCommands = blocks(text, "MCU_CMD_Flare").filter((block) =>
      block.includes('Name = "Friendly strike green signal flare ')
    );
    expect(flareCommands).toHaveLength(11);
    expect(flareCommands.every((block) => block.includes("Color = 1;"))).toBe(true);

    expect(text).toContain('Name = "Player flight cover friendly strike";');
    expect(text).toContain('Name = "Bomb assigned area";');
    expect(text).toContain('Name = "Bomber formation bingo bombs";');
    expect(text).toContain('Name = "Bomber attack complete";');
    const friendlyStrikePlanes = blocks(text, "Plane").filter((block) =>
      block.includes('Name = "Friendly strike ')
    );
    expect(friendlyStrikePlanes).toHaveLength(strike.count);
    expect(friendlyStrikePlanes.every((block) =>
      block.includes("AiRTBDecision = 0;")
    )).toBe(true);
    expect(strike.recovery).toBeDefined();
    const strikeLeaderEntity = Number(field(friendlyStrikePlanes[0], "LinkTrId"));
    const bombArea = blocks(text, "MCU_CMD_AttackArea").find((block) =>
      block.includes('Name = "Bomb assigned area";') &&
      field(block, "Objects") === `[${strikeLeaderEntity}]`
    )!;
    expect(field(bombArea, "YPos")).toBe(draft.plan.target.y!.toFixed(3));
    expect(bombArea).toContain("AttackGround = 0;");
    expect(bombArea).toContain("AttackGTargets = 1;");
    const strikeHomeGuard = blocks(text, "MCU_CheckZone").find((block) =>
      block.includes('Name = "Friendly strike stop attacking near home";')
    )!;
    const strikeRecoveryForceComplete = blocks(text, "MCU_CMD_ForceComplete").find((block) =>
      block.includes('Name = "Friendly strike force recovery near home";')
    )!;
    const strikeLand = blocks(text, "MCU_CMD_Land").find((block) =>
      block.includes('Name = "Friendly strike land at ')
    )!;
    const strikeApproach = blocks(text, "MCU_Waypoint").find((block) =>
      field(block, "Index") === field(strikeLand, "Index")
        ? false
        : field(block, "Targets") === `[${field(strikeLand, "Index")}]`
    )!;
    expect(strikeHomeGuard).toContain(`Objects = [${strikeLeaderEntity}];`);
    expect(strikeHomeGuard).toContain("Zone = 10000;");
    expect(strikeRecoveryForceComplete).toContain(`Objects = [${strikeLeaderEntity}];`);
    expect(strikeLand).toContain(`Objects = [${strikeLeaderEntity}];`);
    expect(strikeLand).toContain("Priority = 1;");
    expect(strikeApproach).toContain(`Objects = [${strikeLeaderEntity}];`);
    const exportedTargets = blocks(text, "Vehicle").filter((block) =>
      block.includes(' target";')
    );
    expect(exportedTargets).toHaveLength(targetObjects.length);
    const targetEntityIds = exportedTargets.map((block) => Number(field(block, "LinkTrId")));
    expect(field(bombArea, "Targets")).toBe(`[${targetEntityIds.join(",")}]`);

    const strikeEgressWaypoint = blocks(text, "MCU_Waypoint").find((block) =>
      block.includes(`Name = "Friendly strike route ${strike.attack.routeIndex + 1}";`)
    )!;
    const playerForceComplete = blocks(text, "MCU_CMD_ForceComplete").find((block) =>
      block.includes('Name = "Player escort duty complete";')
    )!;
    const playerResumeWaypoint = blocks(text, "MCU_Waypoint").find((block) =>
      block.includes(`Name = "${draft.plan.waypoints[draft.plan.playerCover!.resumeWaypointIndex].label}";`)
    )!;
    const coverDuration = blocks(text, "MCU_Timer").find((block) =>
      block.includes('Name = "Friendly strike cover duration";')
    )!;
    const coverDurationDeactivate = blocks(text, "MCU_Deactivate").find((block) =>
      block.includes('Name = "Deactivate friendly strike cover duration";')
    )!;
    const strikeEgressTurn = blocks(text, "MCU_Timer").find((block) =>
      block.includes('Name = "Bomber egress turn";') &&
      field(block, "Targets").includes(field(strikeEgressWaypoint, "Index"))
    )!;
    const strikeBombEgress = blocks(text, "MCU_Timer").find((block) =>
      block.includes('Name = "Bomber post-release egress";') &&
      field(block, "Targets").includes(field(strikeEgressTurn, "Index"))
    )!;
    expect(strikeBombEgress).toBeDefined();
    expect(field(strikeEgressTurn, "Targets")).toContain(field(playerForceComplete, "Index"));
    expect(field(strikeEgressTurn, "Targets")).toContain(field(playerResumeWaypoint, "Index"));
    expect(field(strikeEgressTurn, "Targets")).toContain(field(coverDurationDeactivate, "Index"));
    expect(field(coverDurationDeactivate, "Targets")).toBe(`[${field(coverDuration, "Index")}]`);
    expect(field(coverDuration, "Targets")).toContain(field(playerForceComplete, "Index"));
    expect(field(coverDuration, "Targets")).toContain(field(playerResumeWaypoint, "Index"));

    const objective = blocks(text, "MCU_TR_MissionObjective")[0];
    const objectiveIndex = Number(field(objective, "Index"));
    const landingLabel = draft.plan.waypoints.filter((waypoint) => waypoint.action === "land").at(-1)!.label;
    const landingWaypoint = blocks(text, "MCU_Waypoint").find((block) =>
      block.includes(`Name = "${landingLabel}";`)
    )!;
    expect(field(landingWaypoint, "Targets")).toContain(String(objectiveIndex));
  });

  it("keeps every generated escort package inside the ten-minute staging budget", async () => {
    for (const seed of [2201, 2202, 2203, 2204, 2205]) {
      const { db, id } = await campaign(world, seed);
      const draft = findEscortDraft(db, world, id);
      const strike = draft.plan.ambientFlights!.find((flight) =>
        flight.purpose === "friendly_strike" && flight.rendezvousHold
      )!;
      expect(strike.rendezvousHold!.stagingDurationSec).toBeLessThanOrEqual(600);
      expect(strike.rendezvousHold!.sourceAirfieldId).toBeDefined();
      if (strike.groundStart) {
        expect(strike.groundStart.airfieldId).toBe(strike.rendezvousHold!.sourceAirfieldId);
      }
    }
  });

  it("rejects a forced escort assignment when no historical strike can meet it", async () => {
    const dataset = structuredClone(loadDatasetPack(PACK_DIR));
    for (const type of dataset.aircraft) {
      if (type.side === "allied") {
        type.payloads = type.payloads.filter((payload) => payload.kind === "guns");
      }
    }
    const noStrikeWorld = new World(dataset);
    const { db, id } = await campaign(noStrikeWorld, 2299);
    expect(() => generateMission(db, noStrikeWorld, id, {
      forceTemplateId: "t_escort",
      reroll: 0
    })).toThrow(/No historically valid friendly strike/);
  });

  it("uses AI-only non-player strike units when they are the eligible escort package", async () => {
    const dataset = structuredClone(loadDatasetPack(PACK_DIR));
    for (const type of dataset.aircraft) {
      if (type.side === "allied" && type.control === "flyable") {
        type.payloads = type.payloads.filter((payload) =>
          payload.kind !== "bombs" && payload.kind !== "mixed"
        );
      }
    }
    const aiPackageWorld = new World(dataset);
    const { db, id } = await campaign(aiPackageWorld, 2300);
    const draft = findEscortDraft(db, aiPackageWorld, id);
    const strike = draft.plan.ambientFlights!.find((flight) =>
      flight.purpose === "friendly_strike"
    )!;
    const strikeSquadron = aiPackageWorld.squadron(strike.squadronId);
    const strikeType = aiPackageWorld.aircraftType(strike.typeId);

    expect(strikeSquadron.playerSelectable).toBe(false);
    expect(strikeType.control).toBe("ai_only");
    expect(["b25draf", "b26b55"]).toContain(strikeType.id);
    expect(draft.plan.playerCover?.targetFlightId).toBe(strike.flightId);
  });

  it("validates malformed or missing escort hold packages", async () => {
    const { db, id } = await campaign(world, 1202);
    const draft = findEscortDraft(db, world, id);
    const invalidHoldPlan = structuredClone(draft.plan);
    const invalidStrike = invalidHoldPlan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike" && flight.rendezvousHold
    )!;
    invalidStrike.rendezvousHold!.releaseRadiusM = 0;
    expect(validatePlan(
      world,
      invalidHoldPlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("ambient-rendezvous-hold");

    const latePlan = structuredClone(draft.plan);
    const lateStrike = latePlan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike" && flight.rendezvousHold
    )!;
    lateStrike.rendezvousHold!.stagingDurationSec = 601;
    expect(validatePlan(
      world,
      latePlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("escort-staging-budget");

    const missingHoldPlan = structuredClone(draft.plan);
    const missingHoldStrike = missingHoldPlan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike"
    )!;
    delete missingHoldStrike.rendezvousHold;
    expect(validatePlan(
      world,
      missingHoldPlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("player-escort-package");

    const missingElevationPlan = structuredClone(draft.plan);
    delete missingElevationPlan.target.y;
    for (const object of missingElevationPlan.groundObjects) {
      if (object.role === "target") delete object.y;
    }
    expect(validatePlan(
      world,
      missingElevationPlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("ground-target-elevation");

    const malformedBombRoutePlan = structuredClone(draft.plan);
    const malformedBombRouteStrike = malformedBombRoutePlan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike"
    )!;
    malformedBombRouteStrike.route[malformedBombRouteStrike.attack.routeIndex - 1] = {
      ...malformedBombRouteStrike.route[malformedBombRouteStrike.attack.routeIndex - 1],
      x: malformedBombRouteStrike.attack.x + 100,
      z: malformedBombRouteStrike.attack.z
    };
    expect(validatePlan(
      world,
      malformedBombRoutePlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("ambient-bomb-route");

    const missingBombTargetsPlan = structuredClone(draft.plan);
    missingBombTargetsPlan.groundObjects = missingBombTargetsPlan.groundObjects.filter(
      (object) => object.role !== "target"
    );
    expect(validatePlan(
      world,
      missingBombTargetsPlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("ambient-bomb-targets");

    const missingBombElevationPlan = structuredClone(draft.plan);
    const missingBombElevationStrike = missingBombElevationPlan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike"
    )!;
    delete missingBombElevationStrike.attack.y;
    expect(validatePlan(
      world,
      missingBombElevationPlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("ambient-bomb-target-elevation");

    const missingRecoveryPlan = structuredClone(draft.plan);
    const missingRecoveryStrike = missingRecoveryPlan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike"
    )!;
    delete missingRecoveryStrike.recovery;
    expect(validatePlan(
      world,
      missingRecoveryPlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("ambient-recovery-missing");

    const badApproachPlan = structuredClone(draft.plan);
    const badApproachStrike = badApproachPlan.ambientFlights!.find(
      (flight) => flight.purpose === "friendly_strike"
    )!;
    badApproachStrike.route[badApproachStrike.recovery!.approachRouteIndex] = {
      ...badApproachStrike.route[badApproachStrike.recovery!.approachRouteIndex],
      x: world.airfield(badApproachStrike.recovery!.airfieldId).x
    };
    expect(validatePlan(
      world,
      badApproachPlan,
      "rheinland",
      ["BOS", "BOBP", "BON"]
    ).map((issue) => issue.code)).toContain("ambient-recovery-route");
  });

  it("does not add rendezvous hold MCUs to ordinary missions", async () => {
    const { db, id } = await campaign(world, 1203);
    const draft = generateMission(db, world, id, {
      forceTemplateId: "t_patrol",
      reroll: 0
    });
    const text = previewMissionText(world, draft, "rheinland");

    expect(draft.plan.ambientFlights?.every((flight) => !flight.rendezvousHold)).toBe(true);
    expect(text).not.toContain("Friendly strike rendezvous hold");
    expect(text).not.toContain("Escort flight approaching rendezvous");
    expect(text).not.toContain("MCU_CMD_Flare");
  });
});
