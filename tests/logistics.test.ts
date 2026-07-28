import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { MIGRATIONS } from "../src/core/db/migrations.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import {
  applyMissionScore,
  dailyRepairCapacity,
  fieldServicePolicy,
  replacementDelayFactor,
  scoreMissionOutcome,
  type SideResources
} from "../src/core/campaign/logistics.js";
import {
  aircraftOf,
  getCampaign,
  pilotsOf
} from "../src/core/campaign/state.js";
import {
  deliverReplacements,
  resolveTurn,
  tickRepairs
} from "../src/core/campaign/turn.js";
import { generateMission } from "../src/core/mission/service.js";
import { buildMissionFile } from "../src/core/mission/export/missionfile.js";
import type { AarSummary, CrewOutcome } from "../src/core/logs/aar.js";
import { Rng } from "../src/core/util/rng.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function crew(overrides: Partial<CrewOutcome> = {}): CrewOutcome {
  return {
    pilotId: "pilot-1",
    pilotName: "Test Pilot",
    marking: "A1",
    isPlayerSeat: true,
    tookOff: true,
    landed: true,
    bailedOut: false,
    bailedOverEnemy: false,
    planeLost: false,
    planeDamaged: 0,
    pilotDied: false,
    airKills: [],
    groundKills: [],
    ...overrides
  };
}

function aar(
  crews: CrewOutcome[],
  objectiveResults: AarSummary["objectiveResults"] = [{ success: true, coalition: 1 }],
  durationMin = 60
): AarSummary {
  return {
    matchedMissionFile: "FCG_Test.msnbin",
    durationMin,
    crew: crews,
    friendlyEvents: [],
    objectiveResults,
    enemyAircraftDowned: crews.reduce((total, outcome) => total + outcome.airKills.length, 0),
    groundTargetsDestroyed: crews.reduce((total, outcome) => total + outcome.groundKills.length, 0)
  };
}

function makeCampaign(db: Db, world: World, seed: number): string {
  return createCampaign(db, world, {
    name: "Logistics Test",
    datasetId: "base",
    mapId: "stalingrad",
    startDate: "1942-11-05",
    playerName: "T. Pilot",
    squadronId: "vvs_237iap",
    seed
  });
}

describe("mission logistics scoring", () => {
  it("lets morale strengthen gains and soften penalties", () => {
    const successful = aar([
      crew({
        airKills: [{ targetType: "Bf 109 F-4", minute: 15 }],
        groundKills: [{ targetType: "Opel Blitz", minute: 22 }]
      })
    ]);
    const highMorale = scoreMissionOutcome({
      side: "allied",
      targetKind: "convoy",
      payloadKind: "rockets",
      morale: 0.9,
      aar: successful
    });
    const lowMorale = scoreMissionOutcome({
      side: "allied",
      targetKind: "convoy",
      payloadKind: "rockets",
      morale: 0.15,
      aar: successful
    });
    expect(highMorale.score).toBeGreaterThan(lowMorale.score);
    expect(highMorale.positiveMultiplier).toBeGreaterThan(lowMorale.positiveMultiplier);

    const failed = aar([
      crew({
        landed: false,
        bailedOut: true,
        bailedOverEnemy: true,
        planeLost: true,
        pilotDied: true
      })
    ], [{ success: false, coalition: 1 }]);
    const steadyUnit = scoreMissionOutcome({
      side: "allied",
      targetKind: "airfield",
      payloadKind: "bombs",
      morale: 0.9,
      aar: failed
    });
    const shakenUnit = scoreMissionOutcome({
      side: "allied",
      targetKind: "airfield",
      payloadKind: "bombs",
      morale: 0.15,
      aar: failed
    });
    expect(steadyUnit.score).toBeGreaterThan(shakenUnit.score);
    expect(shakenUnit.penaltyMultiplier).toBeGreaterThan(steadyUnit.penaltyMultiplier);
  });

  it("uses the correct singular and plural fatality labels", () => {
    const score = (count: number) => scoreMissionOutcome({
      side: "allied",
      targetKind: "airfield",
      payloadKind: "bombs",
      morale: 0.5,
      aar: aar(Array.from({ length: count }, (_, index) =>
        crew({ pilotId: `pilot-${index + 1}`, pilotDied: true })
      ))
    }).breakdown.find((component) => component.key === "pilot_losses")?.detail;

    expect(score(1)).toBe("1 fatality");
    expect(score(2)).toBe("2 fatalities");
  });

  it("credits only the player's coalition objective result", () => {
    const report = scoreMissionOutcome({
      side: "allied",
      targetKind: "convoy",
      payloadKind: "guns",
      morale: 0.5,
      aar: aar(
        [crew()],
        [
          { success: true, coalition: 2 },
          { success: false, coalition: 1 }
        ]
      )
    });

    expect(report.objectiveSucceeded).toBe(false);
    expect(report.breakdown.find((component) => component.key === "objective")?.points).toBe(-8);
  });

  it("damages the enemy logistics category that was actually attacked", () => {
    const convoy = scoreMissionOutcome({
      side: "allied",
      targetKind: "convoy",
      payloadKind: "rockets",
      morale: 0.6,
      aar: aar([
        crew({
          groundKills: [
            { targetType: "Opel Blitz", minute: 18 },
            { targetType: "Opel Blitz", minute: 19 }
          ]
        })
      ])
    });

    expect(convoy.impacts.axis.supply).toBeLessThan(-0.05);
    expect(convoy.impacts.axis.fuel).toBeLessThan(-0.03);
    expect(convoy.impacts.axis.munitions).toBeLessThan(-0.02);
    expect(convoy.impacts.allied.fuel).toBeLessThan(0);
    expect(convoy.impacts.allied.munitions).toBeLessThan(0);
    expect(convoy.impacts.allied.momentum).toBeGreaterThan(0);

    const targetOfOpportunity = scoreMissionOutcome({
      side: "allied",
      targetKind: "patrol_zone",
      payloadKind: "guns",
      morale: 0.6,
      aar: aar(
        [crew({ groundKills: [{ targetType: "Opel Blitz", minute: 30 }] })],
        [{ success: false, coalition: 1 }]
      )
    });
    expect(targetOfOpportunity.impacts.axis.supply).toBeLessThan(0);
    expect(targetOfOpportunity.impacts.axis.fuel).toBeLessThan(0);
  });

  it("scales field service, replacement delay, and repair work from current stocks", () => {
    const rich: SideResources = { supply: 0.9, fuel: 0.9, munitions: 0.9, momentum: 0.6 };
    const strained: SideResources = { supply: 0.18, fuel: 0.12, munitions: 0.11, momentum: -0.5 };
    const exhausted: SideResources = { supply: 0.08, fuel: 0.05, munitions: 0.05, momentum: -0.8 };
    const richService = fieldServicePolicy(rich);
    const strainedService = fieldServicePolicy(strained);
    const exhaustedService = fieldServicePolicy(exhausted);

    expect(richService.repairAvailable).toBe(true);
    expect(richService.rearmAvailable).toBe(true);
    expect(richService.refuelAvailable).toBe(true);
    expect(strainedService.repairTimeSec).toBeGreaterThan(richService.repairTimeSec);
    expect(strainedService.rearmTimeSec).toBeGreaterThan(richService.rearmTimeSec);
    expect(strainedService.refuelTimeSec).toBeGreaterThan(richService.refuelTimeSec);
    expect(exhaustedService.repairAvailable).toBe(false);
    expect(exhaustedService.rearmAvailable).toBe(false);
    expect(exhaustedService.refuelAvailable).toBe(false);
    expect(exhaustedService.startingFuelFraction).toBeLessThan(richService.startingFuelFraction);
    expect(replacementDelayFactor(rich, 0.85, "aircraft"))
      .toBeLessThan(replacementDelayFactor(exhausted, 0.2, "aircraft"));
    expect(dailyRepairCapacity(exhausted, 0.8)).toBe(0);
    expect(dailyRepairCapacity(rich, 0.8)).toBeGreaterThan(10);
  });

  it("reports reheal availability and timing independently of repairs", () => {
    const policy = fieldServicePolicy({
      supply: 0.14,
      fuel: 0.05,
      munitions: 0.05,
      momentum: 0
    });

    expect(policy.repairAvailable).toBe(false);
    expect(policy.rehealAvailable).toBe(true);
    expect(policy.rehealTimeSec).toBeGreaterThan(0);
    expect(policy.label).toBe("FIELD SERVICE | REHEAL");
    expect(policy.description).toContain(`Available: reheal ${policy.rehealTimeSec}s.`);
    expect(policy.description).toContain("Unavailable: repair, rearm, refuel.");
  });

});

describe("persistent logistics and ace progression", () => {
  let world: World;
  beforeAll(() => {
    world = new World(loadDatasetPack(PACK_DIR));
  });

  it("does not double-simulate flown assets and rests only non-flying pilots", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 705);
    const squadronId = "vvs_237iap";
    const beforePilots = pilotsOf(db, id, squadronId);
    const player = beforePilots.find((pilot) => pilot.isPlayer)!;
    const restingAi = beforePilots.find((pilot) =>
      pilot.status === "active" && !pilot.isPlayer && !pilot.aceRef
    )!;
    const unavailablePilotIds = beforePilots
      .filter((pilot) =>
        pilot.status === "active" &&
        !pilot.aceRef &&
        pilot.id !== restingAi.id
      )
      .map((pilot) => pilot.id);
    const unavailableAircraftIds = aircraftOf(db, id, squadronId)
      .filter((aircraft) => aircraft.status === "ready")
      .map((aircraft) => aircraft.id);
    const hoursBefore = new Map(
      aircraftOf(db, id, squadronId).map((aircraft) => [aircraft.id, aircraft.hours])
    );
    db.run("UPDATE pilots SET fatigue=0.4 WHERE id IN (?,?)", [player.id, restingAi.id]);

    resolveTurn(db, world, id, {
      unavailablePilotIds,
      unavailableAircraftIds
    });

    const afterPilots = pilotsOf(db, id, squadronId);
    expect(
      afterPilots.reduce((total, pilot) => total + pilot.simulatedSorties, 0)
    ).toBe(
      beforePilots.reduce((total, pilot) => total + pilot.simulatedSorties, 0)
    );
    expect(afterPilots.find((pilot) => pilot.id === player.id)?.fatigue).toBeCloseTo(0.4, 6);
    expect(afterPilots.find((pilot) => pilot.id === restingAi.id)?.fatigue).toBeCloseTo(0.32, 6);
    for (const aircraft of aircraftOf(db, id, squadronId)) {
      if (hoursBefore.has(aircraft.id)) {
        expect(aircraft.hours).toBeCloseTo(hoursBefore.get(aircraft.id)!, 6);
      }
    }
  });

  it("applies the score to persistent side stocks and squadron morale", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 701);
    const player = pilotsOf(db, id).find((pilot) => pilot.isPlayer)!;
    const before = getCampaign(db, id);
    const beforeMorale = Number(db.get(
      "SELECT morale FROM squadron_state WHERE campaign_id=? AND squadron_id=?",
      [id, player.squadronId]
    )?.morale);
    const report = scoreMissionOutcome({
      side: "allied",
      targetKind: "rail",
      payloadKind: "bombs",
      morale: beforeMorale,
      aar: aar([
        crew({
          groundKills: [{ targetType: "Locomotive", minute: 25 }]
        })
      ])
    });

    applyMissionScore(db, id, player.squadronId, report);
    const after = getCampaign(db, id);
    const afterMorale = Number(db.get(
      "SELECT morale FROM squadron_state WHERE campaign_id=? AND squadron_id=?",
      [id, player.squadronId]
    )?.morale);
    expect(after.supplyAxis).toBeLessThan(before.supplyAxis);
    expect(after.fuelAxis).toBeLessThan(before.fuelAxis);
    expect(after.munitionsAxis).toBeLessThan(before.munitionsAxis);
    expect(after.fuelAllied).toBeLessThan(before.fuelAllied);
    expect(after.logisticsMomentumAllied).toBeGreaterThan(before.logisticsMomentumAllied);
    expect(afterMorale).toBeGreaterThan(beforeMorale);
  });

  it("stalls repairs without parts and recalculates progress when supply returns", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 702);
    const player = pilotsOf(db, id).find((pilot) => pilot.isPlayer)!;
    const aircraft = aircraftOf(db, id, player.squadronId)[0];
    db.run(
      `UPDATE aircraft
       SET status='ready', condition=1.0, repair_until=NULL, repair_work_remaining=0
       WHERE campaign_id=? AND squadron_id=?`,
      [id, player.squadronId]
    );
    db.run(
      `UPDATE aircraft
       SET status='damaged', condition=0.45, repair_until=NULL, repair_work_remaining=0
       WHERE id=?`,
      [aircraft.id]
    );
    db.run(
      "UPDATE campaigns SET supply_allied=0.08, fuel_allied=0.5, munitions_allied=0.5 WHERE id=?",
      [id]
    );

    tickRepairs(db, world, getCampaign(db, id), "1942-11-06", []);
    const stalled = aircraftOf(db, id, player.squadronId).find((item) => item.id === aircraft.id)!;
    expect(stalled.status).toBe("repair");
    expect(stalled.repairWorkRemaining).toBeGreaterThan(0);
    expect(stalled.repairUntil).toBeNull();

    db.run(
      "UPDATE campaigns SET supply_allied=0.9, fuel_allied=0.9, munitions_allied=0.9, logistics_momentum_allied=0.5 WHERE id=?",
      [id]
    );
    tickRepairs(db, world, getCampaign(db, id), "1942-11-07", []);
    const progressing = aircraftOf(db, id, player.squadronId).find((item) => item.id === aircraft.id)!;
    expect(progressing.repairWorkRemaining).toBeLessThan(stalled.repairWorkRemaining);
    expect(progressing.status === "ready" || progressing.repairUntil !== null).toBe(true);
  });

  it("awards ace status to both the player and an ordinary AI pilot at five victories", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 703);
    const roster = pilotsOf(db, id);
    const player = roster.find((pilot) => pilot.isPlayer)!;
    const aiPilot = roster.find((pilot) =>
      !pilot.isPlayer && !pilot.aceRef && pilot.squadronId === player.squadronId
    )!;
    db.run(
      "UPDATE squadron_state SET tempo=0 WHERE campaign_id=? AND squadron_id=?",
      [id, player.squadronId]
    );
    for (const pilot of [player, aiPilot]) {
      db.run(
        "UPDATE pilots SET victories=5, is_ace=0, ace_since=NULL WHERE id=?",
        [pilot.id]
      );
    }

    resolveTurn(db, world, id);
    const after = pilotsOf(db, id);
    expect(after.find((pilot) => pilot.id === player.id)?.isAce).toBe(true);
    expect(after.find((pilot) => pilot.id === aiPilot.id)?.isAce).toBe(true);
    const aceEvents = db.all(
      "SELECT title FROM events WHERE campaign_id=? AND title LIKE '%becomes an ace'",
      [id]
    );
    expect(aceEvents.map((event) => String(event.title))).toEqual(
      expect.arrayContaining([
        `${player.name} becomes an ace`,
        `${aiPilot.name} becomes an ace`
      ])
    );
  });

  it("reroutes an obsolete queued aircraft to the allocation active on its delivery date", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Dated Replacement Test",
      datasetId: "base",
      mapId: "rheinland",
      startDate: "1944-11-25",
      playerName: "T. Pilot",
      squadronId: "us_354fg",
      seed: 705
    });
    const squadronId = "us_354fg";
    const existingIds = new Set(
      aircraftOf(db, id, squadronId).map((aircraft) => aircraft.id)
    );
    db.run(
      `INSERT INTO replacements (
         id, campaign_id, kind, squadron_id, type_id, stage, eta_date, created_date
       )
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        "dated-transition-replacement",
        id,
        "aircraft",
        squadronId,
        "p51b5",
        "depot",
        "1944-11-26",
        "1944-11-25"
      ]
    );

    deliverReplacements(
      db,
      world,
      getCampaign(db, id),
      "1944-11-26",
      new Rng(705),
      []
    );

    const delivered = aircraftOf(db, id, squadronId)
      .find((aircraft) => !existingIds.has(aircraft.id));
    const replacement = db.get(
      "SELECT type_id, stage FROM replacements WHERE id=?",
      ["dated-transition-replacement"]
    );
    expect(delivered?.typeId).toBe("p47d28");
    expect(replacement).toMatchObject({ type_id: "p47d28", stage: "arrived" });
  });

  it("migrates historical aces into command and flight-lead positions", async () => {
    const db = await Db.open(null);
    const id = createCampaign(db, world, {
      name: "Historical Position Migration Test",
      datasetId: "base",
      mapId: "rheinland",
      startDate: "1944-12-15",
      playerName: "T. Pilot",
      squadronId: "us_352fg",
      seed: 706
    });
    db.run(
      "UPDATE pilots SET flight_position='wingman' WHERE campaign_id=?",
      [id]
    );
    db.run("DROP INDEX idx_pilot_command");
    const migration = MIGRATIONS.find((candidate) => candidate.version === 6)!;
    for (const statement of migration.sql.split(";").map((sql) => sql.trim()).filter(Boolean)) {
      db.run(statement);
    }

    const commandCounts = db.all(
      `SELECT squadron_id,
              SUM(CASE WHEN flight_position='squadron_commander' THEN 1 ELSE 0 END) AS commanders
       FROM pilots
       WHERE campaign_id=? AND status='active'
       GROUP BY squadron_id`,
      [id]
    );
    const historicalPositions = db.all(
      `SELECT flight_position
       FROM pilots
       WHERE campaign_id=? AND status='active' AND ace_ref LIKE 'hist_%'`,
      [id]
    );

    expect(commandCounts.every((row) => Number(row.commanders) === 1)).toBe(true);
    expect(historicalPositions.length).toBeGreaterThan(1);
    expect(historicalPositions.every((row) =>
      ["squadron_commander", "flight_lead"].includes(String(row.flight_position))
    )).toBe(true);
    expect(historicalPositions.some((row) => row.flight_position === "flight_lead")).toBe(true);
  });

  it("exports stock-limited field service and starting fuel into the mission", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 704);
    const draft = generateMission(db, world, id, { forceTemplateId: "t_patrol" });
    const policy = fieldServicePolicy({
      supply: 0.08,
      fuel: 0.05,
      munitions: 0.05,
      momentum: -0.6
    });
    draft.plan.fieldService = policy;
    const built = buildMissionFile(
      world,
      draft.plan,
      "stalingrad",
      "Logistics export test",
      draft.briefing
    );
    const vehicleBlocks = built.missionText.match(/^Vehicle\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const serviceBlock = vehicleBlocks.find((block) =>
      block.includes("repair rearm refuel service")
    )!;
    const planeBlocks = built.missionText.match(/^Plane\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [];
    const playerPlane = planeBlocks.find((block) => block.includes("AILevel = 0;"))!;

    expect(serviceBlock).toContain("RepairFriendlies = 0;");
    expect(serviceBlock).toContain("RearmFriendlies = 0;");
    expect(serviceBlock).toContain("RefuelFriendlies = 0;");
    expect(serviceBlock).toContain("RepairTime = 0;");
    expect(serviceBlock).toContain("RearmTime = 0;");
    expect(serviceBlock).toContain("RefuelTime = 0;");
    const serviceX = Number(serviceBlock.match(/XPos = ([-\d.]+);/)?.[1]);
    const serviceZ = Number(serviceBlock.match(/ZPos = ([-\d.]+);/)?.[1]);
    expect(Math.hypot(
      serviceX - draft.plan.homeField.x,
      serviceZ - draft.plan.homeField.z
    )).toBeLessThan(300);
    const serviceLabelId = built.lcStrings.indexOf("FIELD SERVICE | SUPPLIES EXHAUSTED");
    const serviceIcon = (built.missionText.match(/^MCU_Icon\r?\n\{[\s\S]*?^\}\r?$/gm) ?? [])
      .find((block) => block.includes(`LCName = ${serviceLabelId};`))!;
    expect(serviceIcon).toContain("IconId = 901;");
    expect(serviceIcon).toContain("GColor = 255;");
    expect(serviceIcon).toContain(`XPos = ${serviceX.toFixed(3)};`);
    expect(serviceIcon).toContain(`ZPos = ${serviceZ.toFixed(3)};`);
    expect(playerPlane).toContain(`Fuel = ${policy.startingFuelFraction.toFixed(3)};`);
    expect(built.lcStrings).toContain("FIELD SERVICE | SUPPLIES EXHAUSTED");
  });
});
