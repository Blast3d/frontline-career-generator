import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { Db } from "../src/core/db/database.js";
import { loadDatasetPack, World } from "../src/core/data/loader.js";
import { createCampaign } from "../src/core/campaign/create.js";
import { getCampaign, pilotsOf, savePrefs } from "../src/core/campaign/state.js";
import { resolveTurn } from "../src/core/campaign/turn.js";
import { applyMissionScore, scoreMissionOutcome } from "../src/core/campaign/logistics.js";
import {
  dailyTheaterUpdate,
  theaterBaseline,
  theaterLogisticsProfile
} from "../src/core/campaign/theater.js";
import {
  assessOperationalTurn,
  operationalPressureDeltas
} from "../src/core/campaign/operations.js";
import { generateMission, passTime } from "../src/core/mission/service.js";
import type { AarSummary } from "../src/core/logs/aar.js";

const PACK_DIR = path.join(process.cwd(), "resources", "data", "base");

function makeCampaign(db: Db, world: World, seed: number): string {
  return createCampaign(db, world, {
    name: "Theater Test", datasetId: "base", mapId: "stalingrad",
    startDate: "1942-11-05", playerName: "T. Pilot", squadronId: "vvs_237iap", seed
  });
}

function winningAar(): AarSummary {
  return {
    matchedMissionFile: "FCG_Theater.msnbin",
    durationMin: 60,
    crew: [{
      pilotId: "pilot-1", pilotName: "Test Pilot", marking: "34", isPlayerSeat: true,
      tookOff: true, landed: true, bailedOut: false, bailedOverEnemy: false,
      planeLost: false, planeDamaged: 0, pilotDied: false,
      airKills: [],
      groundKills: [
        { targetType: "Locomotive", minute: 20 },
        { targetType: "Opel Blitz", minute: 22 }
      ]
    }],
    friendlyEvents: [],
    objectiveResults: [{ success: true, coalition: 1 }],
    enemyAircraftDowned: 0,
    groundTargetsDestroyed: 2
  };
}

describe("theater logistics model", () => {
  let world: World;
  beforeAll(() => { world = new World(loadDatasetPack(PACK_DIR)); });

  it("mean-reverts stocks toward the dated baseline", () => {
    const profile = theaterLogisticsProfile("stalingrad");
    const noNoise = { supply: 0, fuel: 0, munitions: 0 };
    const below = dailyTheaterUpdate({
      profile, side: "allied", date: "1942-11-10",
      current: { supply: 0.3, fuel: 0.3, munitions: 0.3, momentum: 0 },
      sorties: 0, losses: 0, pressureKm: 0, noise: noNoise
    });
    expect(below.supply).toBeGreaterThan(0.3);
    expect(below.fuel).toBeGreaterThan(0.3);

    const above = dailyTheaterUpdate({
      profile, side: "allied", date: "1942-11-10",
      current: { supply: 0.95, fuel: 0.95, munitions: 0.95, momentum: 0 },
      sorties: 0, losses: 0, pressureKm: 0, noise: noNoise
    });
    expect(above.supply).toBeLessThan(0.95);

    // The daily update never pushes a stock below the soft floor on its own,
    // and a stock already below it recovers instead of snapping up.
    const atFloor = dailyTheaterUpdate({
      profile, side: "axis", date: "1943-01-20",
      current: { supply: 0.09, fuel: 0.09, munitions: 0.09, momentum: -0.5 },
      sorties: 200, losses: 20, pressureKm: -2.5, noise: noNoise
    });
    expect(atFloor.supply).toBeGreaterThanOrEqual(profile.softFloor);
    const sunk = dailyTheaterUpdate({
      profile, side: "axis", date: "1943-01-20",
      current: { supply: 0.03, fuel: 0.03, munitions: 0.03, momentum: -0.5 },
      sorties: 0, losses: 0, pressureKm: 0, noise: noNoise
    });
    expect(sunk.supply).toBeGreaterThan(0.03);
    expect(sunk.supply).toBeLessThan(profile.softFloor + 0.03);
  });

  it("keeps both sides near baseline across 60 idle days", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 8101);
    for (let i = 0; i < 60; i++) resolveTurn(db, world, id);
    const camp = getCampaign(db, id);
    const profile = theaterLogisticsProfile("stalingrad");
    const alliedBaseline = theaterBaseline(profile, "allied", camp.currentDate);
    const axisBaseline = theaterBaseline(profile, "axis", camp.currentDate);

    expect(camp.currentDate).toBe("1943-01-04");
    // Neither side collapses to the floor; stocks track their baselines.
    expect(camp.supplyAllied).toBeGreaterThan(Math.max(0.3, alliedBaseline.supply - 0.25));
    expect(camp.supplyAxis).toBeGreaterThan(Math.max(0.15, axisBaseline.supply - 0.25));
    expect(camp.fuelAllied).toBeGreaterThan(0.25);
    expect(camp.fuelAxis).toBeGreaterThan(0.12);
    expect(camp.munitionsAllied).toBeGreaterThan(0.25);
    expect(camp.munitionsAxis).toBeGreaterThan(0.12);
    expect(["won", "lost"]).not.toContain(camp.status);
    expect(camp.lastAssessment).not.toBeNull();
  });

  it("names an operational winner and converts the margin into recovery pressure", () => {
    const profile = theaterLogisticsProfile("stalingrad");
    const assessment = assessOperationalTurn({
      turn: 5,
      date: "1942-11-25",
      days: 1,
      activity: {
        allied: { sorties: 60, losses: 1 },
        axis: { sorties: 30, losses: 6 }
      },
      frontShiftKm: 2,
      stocks: {
        allied: { supply: 0.66, fuel: 0.66, munitions: 0.66, momentum: 0.2 },
        axis: { supply: 0.4, fuel: 0.42, munitions: 0.44, momentum: -0.2 }
      },
      profile,
      playerMissionScore: null,
      playerSide: "allied"
    });
    expect(assessment.winner).toBe("allied");
    expect(assessment.scores.allied).toBeGreaterThan(assessment.scores.axis);

    const deltas = operationalPressureDeltas(assessment);
    expect(deltas.allied.supply).toBeGreaterThan(0);
    expect(deltas.axis.supply).toBeLessThan(0);
    // Winner bonus outweighs the loser surcharge.
    expect(deltas.allied.supply).toBeGreaterThan(Math.abs(deltas.axis.supply));

    const contested = assessOperationalTurn({
      turn: 5,
      date: "1942-11-25",
      days: 1,
      activity: {
        allied: { sorties: 40, losses: 2 },
        axis: { sorties: 40, losses: 2 }
      },
      frontShiftKm: 0,
      stocks: {
        allied: { supply: 0.62, fuel: 0.64, munitions: 0.62, momentum: 0 },
        axis: { supply: 0.58, fuel: 0.6, munitions: 0.62, momentum: 0 }
      },
      profile
    });
    const contestedDeltas = operationalPressureDeltas(contested);
    expect(contestedDeltas.allied.supply).toBe(0);
    expect(contestedDeltas.axis.supply).toBe(0);
  });

  it("caps the player contribution so sorties feed the ledger without flipping it", () => {
    const profile = theaterLogisticsProfile("stalingrad");
    const base = {
      turn: 1,
      date: "1942-11-10",
      days: 1,
      activity: {
        allied: { sorties: 40, losses: 2 },
        axis: { sorties: 40, losses: 2 }
      },
      frontShiftKm: 0,
      stocks: {
        allied: { supply: 0.62, fuel: 0.64, munitions: 0.62, momentum: 0 },
        axis: { supply: 0.62, fuel: 0.64, munitions: 0.62, momentum: 0 }
      },
      profile,
      playerSide: "allied" as const
    };
    const huge = assessOperationalTurn({ ...base, playerMissionScore: 500 });
    const modest = assessOperationalTurn({ ...base, playerMissionScore: 30 });
    const playerComponent = (assessment: typeof huge) =>
      assessment.components.find((component) => component.key === "player")!.allied;
    expect(playerComponent(huge)).toBe(3);
    expect(playerComponent(modest)).toBe(3);
  });

  it("holds 1-day and 7-day turns economically equivalent over the same span", async () => {
    const dbA = await Db.open(null);
    const dbB = await Db.open(null);
    const idA = makeCampaign(dbA, world, 8102);
    const idB = makeCampaign(dbB, world, 8102);
    savePrefs(dbB, idB, { ...getCampaign(dbB, idB).prefs, daysPerTurn: 7 });

    for (let i = 0; i < 14; i++) resolveTurn(dbA, world, idA);
    for (let i = 0; i < 2; i++) resolveTurn(dbB, world, idB);

    const daily = getCampaign(dbA, idA);
    const weekly = getCampaign(dbB, idB);
    expect(daily.currentDate).toBe(weekly.currentDate);
    const tolerance = 0.08;
    expect(Math.abs(daily.supplyAllied - weekly.supplyAllied)).toBeLessThan(tolerance);
    expect(Math.abs(daily.supplyAxis - weekly.supplyAxis)).toBeLessThan(tolerance);
    expect(Math.abs(daily.fuelAllied - weekly.fuelAllied)).toBeLessThan(tolerance);
    expect(Math.abs(daily.fuelAxis - weekly.fuelAxis)).toBeLessThan(tolerance);
    expect(Math.abs(daily.munitionsAllied - weekly.munitionsAllied)).toBeLessThan(tolerance);
    expect(Math.abs(daily.munitionsAxis - weekly.munitionsAxis)).toBeLessThan(tolerance);
  });

  it("does not let a burst of player wins capitulate an enemy whose baselines hold", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 8103);
    const player = pilotsOf(db, id).find((pilot) => pilot.isPlayer)!;
    const report = scoreMissionOutcome({
      side: "allied",
      targetKind: "rail",
      payloadKind: "bombs",
      morale: 0.7,
      aar: winningAar()
    });
    for (let i = 0; i < 100; i++) {
      applyMissionScore(db, id, player.squadronId, report);
    }
    // The burst empties the axis ledger to the hard clamp...
    expect(getCampaign(db, id).supplyAxis).toBeLessThanOrEqual(0.1);

    for (let i = 0; i < 30; i++) resolveTurn(db, world, id);
    const camp = getCampaign(db, id);
    // ...but the theater does not fall: the gate is closed and baselines pull
    // stocks back, so sustained strain never completes.
    expect(camp.status).not.toBe("won");
    expect(camp.theaterPosture.capitulated).toBeNull();
    expect(camp.supplyAxis).toBeGreaterThan(0.25);
  });

  it("capitulates a side only inside the historical window under sustained multi-metric strain", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 8104);
    const map = world.map("stalingrad");
    db.run(
      `UPDATE campaigns
       SET current_date='1943-01-15',
           supply_axis=0.05, fuel_axis=0.06, munitions_axis=0.06,
           logistics_momentum_axis=-0.6,
           front_shift_m=?,
           theater_posture_json=?
       WHERE id=?`,
      [
        25 * 1000 * map.axisDepthSignZ,
        JSON.stringify({
          allied: { stressDays: 0 },
          axis: { stressDays: 40 },
          capitulated: null,
          capitulationDate: null
        }),
        id
      ]
    );

    const report = resolveTurn(db, world, id);
    const camp = getCampaign(db, id);
    expect(camp.theaterPosture.capitulated).toBe("axis");
    expect(camp.status).toBe("won");
    expect(report.status).toBe("won");
    expect(db.all(
      "SELECT * FROM events WHERE campaign_id=? AND kind='theater'",
      [id]
    ).length).toBeGreaterThan(0);
    expect(db.all(
      "SELECT * FROM journal WHERE campaign_id=? AND title LIKE '%capitulate%'",
      [id]
    ).length).toBe(1);

    // Terminal states lock further combat but leave the career readable.
    expect(() => generateMission(db, world, id)).toThrow(/concluded/);
    expect(() => passTime(db, world, id)).toThrow(/concluded/);
    expect(pilotsOf(db, id).length).toBeGreaterThan(0);
  });

  it("stays clear of capitulation before the eligibility date even under identical strain", async () => {
    const db = await Db.open(null);
    const id = makeCampaign(db, world, 8105);
    const map = world.map("stalingrad");
    db.run(
      `UPDATE campaigns
       SET supply_axis=0.05, fuel_axis=0.06, munitions_axis=0.06,
           logistics_momentum_axis=-0.6,
           front_shift_m=?,
           theater_posture_json=?
       WHERE id=?`,
      [
        25 * 1000 * map.axisDepthSignZ,
        JSON.stringify({
          allied: { stressDays: 0 },
          axis: { stressDays: 40 },
          capitulated: null,
          capitulationDate: null
        }),
        id
      ]
    );

    resolveTurn(db, world, id); // 1942-11-06: before the 1943-01-10 gate
    const camp = getCampaign(db, id);
    expect(camp.theaterPosture.capitulated).toBeNull();
    expect(camp.status).not.toBe("won");
  });
});
