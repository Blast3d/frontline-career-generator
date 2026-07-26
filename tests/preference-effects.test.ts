import { describe, expect, it } from "vitest";
import { DEFAULT_PREFS } from "../src/core/campaign/create.js";
import {
  ambientConvoyCount,
  ambientEnemyPatrolChance,
  bomberFormationSize,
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
    expect(preview.friendlyPatrolCount).toBe(3);
    expect(preview.fighterAircraftPerGroup).toBe(2);
    expect(preview.maximumBomberFormation).toBe(6);
    expect(preview.convoyCount).toBe(2);
    expect(preview.frontBattleCount).toBe(2);
    expect(preview.frontSmokeColumnCount).toBe(6);
    expect(preview.objectiveAaaCount).toBe(3);
    expect(preview.homeAirfieldStaticTarget).toBe(11);
    expect(preview.operationalAirfieldStaticTarget).toBe(8);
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
    expect(ambientConvoyCount(2)).toBe(3);
    expect(objectiveAaaCount(-1, true)).toBe(0);
    expect(objectiveAaaCount(2, true)).toBe(5);
    expect(enemyPilotSkill(0, 0, -1)).toBe(0.2);
    expect(enemyPilotSkill(1, 1, 1)).toBe(1);
  });

  it("adds the high-density front battle pocket only at the documented threshold", () => {
    expect(frontBattleCount(0.7)).toBe(2);
    expect(frontBattleCount(0.75)).toBe(3);
    expect(frontSmokeColumnCount(0.7)).toBe(6);
    expect(frontSmokeColumnCount(0.75)).toBe(7);
  });
});
