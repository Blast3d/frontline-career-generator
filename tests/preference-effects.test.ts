import { describe, expect, it } from "vitest";
import { DEFAULT_PREFS } from "../src/core/campaign/create.js";
import {
  ambientConvoyCount,
  ambientEnemyPatrolChance,
  bomberFormationSize,
  campaignBattleIntensity,
  enemyFighterProbeChance,
  enemyPilotSkill,
  fighterPatrolPackage,
  frontBattleCount,
  frontSmokeColumnCount,
  friendlyPatrolCount,
  homeAirfieldRaidChance,
  missionPreferencePreview,
  objectiveAaaCount,
  objectiveResponseChance
} from "../src/core/mission/preferenceEffects.js";

describe("mission preference effects", () => {
  it("reports the exact default generation consequences shown in settings", () => {
    const preview = missionPreferencePreview(DEFAULT_PREFS);

    expect(preview.lengthFactor).toBe(0.8);
    expect(preview.objectiveResponseMin).toBeCloseTo(0.525);
    expect(preview.objectiveResponseMax).toBeCloseTo(0.725);
    expect(preview.ambientEnemyPatrolChance).toBeCloseTo(0.675);
    expect(preview.homeAirfieldRaidChance).toBeCloseTo(0.1);
    expect(preview.enemyFighterProbeChance).toBeCloseTo(0.15);
    expect(preview.friendlyPatrolCount).toBe(3);
    expect(preview.fighterAircraftPerGroup).toBe(2);
    expect(preview.maximumBomberFormation).toBe(6);
    expect(preview.convoyCount).toBe(2);
    expect(preview.objectiveAaaCount).toBe(4);
    expect(preview.homeAirfieldStaticTarget).toBe(26);
    expect(preview.operationalAirfieldStaticTarget).toBe(18);
    expect(preview.typicalEnemySkillMin).toBeCloseTo(0.45);
    expect(preview.typicalEnemySkillMax).toBeCloseTo(0.65);
  });

  it("clamps out-of-range settings before they reach mission generation", () => {
    expect(objectiveResponseChance(-1, -10)).toBe(0.25);
    expect(objectiveResponseChance(2, 200)).toBe(1);
    expect(ambientEnemyPatrolChance(-1)).toBe(0.35);
    expect(ambientEnemyPatrolChance(2)).toBe(1);
    expect(homeAirfieldRaidChance(-1)).toBe(0.05);
    expect(homeAirfieldRaidChance(2)).toBeCloseTo(0.15);
    expect(enemyFighterProbeChance(0, -1)).toBeCloseTo(0.05);
    expect(enemyFighterProbeChance(0.5, 0)).toBeCloseTo(0.15);
    expect(enemyFighterProbeChance(1, 1)).toBeCloseTo(0.25);
    expect(enemyFighterProbeChance(-1, -2)).toBeCloseTo(0.05);
    expect(enemyFighterProbeChance(2, 2)).toBeCloseTo(0.25);
    expect(friendlyPatrolCount(0)).toBe(1);
    expect(friendlyPatrolCount(0.5)).toBe(3);
    expect(friendlyPatrolCount(1)).toBe(4);
    expect(fighterPatrolPackage(0.5)).toEqual({ groups: 3, aircraftPerGroup: 2 });
    expect(fighterPatrolPackage(0.6)).toEqual({ groups: 4, aircraftPerGroup: 4 });
    expect(fighterPatrolPackage(0.85)).toEqual({ groups: 4, aircraftPerGroup: 6 });
    expect(fighterPatrolPackage(1)).toEqual({ groups: 4, aircraftPerGroup: 8 });
    expect(bomberFormationSize(0)).toBe(2);
    expect(bomberFormationSize(0.5)).toBe(6);
    expect(bomberFormationSize(1)).toBe(10);
    expect(ambientConvoyCount(-1)).toBe(1);
    expect(ambientConvoyCount(2)).toBe(5);
    expect(objectiveAaaCount(-1, true)).toBe(0);
    expect(objectiveAaaCount(2, true)).toBe(8);
    expect(enemyPilotSkill(0, 0, -1)).toBe(0.2);
    expect(enemyPilotSkill(1, 1, 1)).toBe(1);
  });

  it("drives front battles and smoke from campaign intensity with doubled high-end ceilings", () => {
    const quiet = campaignBattleIntensity({
      turn: 0,
      frontShiftM: 0,
      supplyAllied: 0.9,
      supplyAxis: 0.9,
      fuelAllied: 0.9,
      fuelAxis: 0.9,
      munitionsAllied: 0.9,
      munitionsAxis: 0.9,
      logisticsMomentumAllied: 0,
      logisticsMomentumAxis: 0
    });
    const intense = campaignBattleIntensity({
      turn: 30,
      frontShiftM: 20_000,
      supplyAllied: 0.15,
      supplyAxis: 0.15,
      fuelAllied: 0.15,
      fuelAxis: 0.15,
      munitionsAllied: 0.15,
      munitionsAxis: 0.15,
      logisticsMomentumAllied: 0.8,
      logisticsMomentumAxis: -0.8
    });

    expect(intense).toBeGreaterThan(quiet);
    expect(frontBattleCount(0)).toBe(2);
    expect(frontBattleCount(1)).toBe(6);
    expect(frontSmokeColumnCount(0)).toBe(5);
    expect(frontSmokeColumnCount(1)).toBe(16);
  });
});
