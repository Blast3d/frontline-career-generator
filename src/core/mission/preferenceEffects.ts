import type { CampaignPrefs } from "../campaign/create.js";

const LENGTH_FACTORS: Record<CampaignPrefs["lengthPreset"], number> = {
  short: 0.55,
  medium: 0.8,
  realistic: 1
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function missionLengthFactor(preset: CampaignPrefs["lengthPreset"]): number {
  return LENGTH_FACTORS[preset] ?? LENGTH_FACTORS.medium;
}

export function objectiveResponseChance(enemyDensity: number, targetDepthKm: number): number {
  const depthBonus = Math.min(0.2, Math.max(0, targetDepthKm) / 100);
  return clamp01(0.25 + clamp01(enemyDensity) * 0.55 + depthBonus);
}

export function ambientEnemyPatrolChance(enemyDensity: number): number {
  return clamp01(0.35 + clamp01(enemyDensity) * 0.65);
}

export function homeAirfieldRaidChance(enemyDensity: number): number {
  return 0.05 + clamp01(enemyDensity) * 0.1;
}

export interface FighterPatrolPackage {
  groups: number;
  aircraftPerGroup: 2 | 4 | 6 | 8;
}

export function fighterPatrolPackage(activityDensity: number): FighterPatrolPackage {
  const density = clamp01(activityDensity);
  if (density >= 0.95) return { groups: 4, aircraftPerGroup: 8 };
  if (density >= 0.8) return { groups: 4, aircraftPerGroup: 6 };
  if (density >= 0.55) return { groups: 4, aircraftPerGroup: 4 };
  if (density >= 0.25) return { groups: 3, aircraftPerGroup: 2 };
  return { groups: 1, aircraftPerGroup: 2 };
}

export function bomberFormationSize(activityDensity: number): 2 | 4 | 6 | 8 | 10 {
  const density = clamp01(activityDensity);
  if (density >= 0.8) return 10;
  if (density >= 0.6) return 8;
  if (density >= 0.4) return 6;
  if (density >= 0.2) return 4;
  return 2;
}

export function friendlyPatrolCount(activityDensity: number): number {
  return fighterPatrolPackage(activityDensity).groups;
}

export function ambientConvoyCount(enemyDensity: number): number {
  return Math.max(1, Math.min(3, 1 + Math.round(clamp01(enemyDensity) * 2)));
}

export function frontBattleCount(aaaDensity: number): number {
  return clamp01(aaaDensity) >= 0.75 ? 3 : 2;
}

export function frontSmokeColumnCount(aaaDensity: number): number {
  return Math.max(5, Math.min(8, frontBattleCount(aaaDensity) + 4));
}

export function objectiveAaaCount(aaaDensity: number, hasGroundComposition: boolean): number {
  return Math.round(clamp01(aaaDensity) * (hasGroundComposition ? 5 : 2.6));
}

export function homeAirfieldStaticTarget(airfieldDensity: number): number {
  return 6 + Math.round(clamp01(airfieldDensity) * 6);
}

export function operationalAirfieldStaticTarget(airfieldDensity: number): number {
  return 3 + Math.round(clamp01(airfieldDensity) * 6);
}

export function enemyPilotSkill(
  squadronQuality: number,
  enemySkillPreference: number,
  randomOffset = 0
): number {
  return Math.max(
    0.2,
    Math.min(1, clamp01(squadronQuality) * 0.6 + clamp01(enemySkillPreference) * 0.5 + randomOffset)
  );
}

export interface MissionPreferencePreview {
  lengthFactor: number;
  objectiveResponseMin: number;
  objectiveResponseMax: number;
  ambientEnemyPatrolChance: number;
  homeAirfieldRaidChance: number;
  friendlyPatrolCount: number;
  fighterAircraftPerGroup: number;
  maximumBomberFormation: number;
  convoyCount: number;
  frontBattleCount: number;
  frontSmokeColumnCount: number;
  objectiveAaaCount: number;
  homeAirfieldStaticTarget: number;
  operationalAirfieldStaticTarget: number;
  typicalEnemySkillMin: number;
  typicalEnemySkillMax: number;
}

export function missionPreferencePreview(prefs: CampaignPrefs): MissionPreferencePreview {
  const patrolPackage = fighterPatrolPackage(prefs.enemyDensity);
  return {
    lengthFactor: missionLengthFactor(prefs.lengthPreset),
    objectiveResponseMin: objectiveResponseChance(prefs.enemyDensity, 0),
    objectiveResponseMax: objectiveResponseChance(prefs.enemyDensity, 20),
    ambientEnemyPatrolChance: ambientEnemyPatrolChance(prefs.enemyDensity),
    homeAirfieldRaidChance: homeAirfieldRaidChance(prefs.enemyDensity),
    friendlyPatrolCount: patrolPackage.groups,
    fighterAircraftPerGroup: patrolPackage.aircraftPerGroup,
    maximumBomberFormation: bomberFormationSize(prefs.enemyDensity),
    convoyCount: ambientConvoyCount(prefs.enemyDensity),
    frontBattleCount: frontBattleCount(prefs.aaaDensity),
    frontSmokeColumnCount: frontSmokeColumnCount(prefs.aaaDensity),
    objectiveAaaCount: objectiveAaaCount(prefs.aaaDensity, true),
    homeAirfieldStaticTarget: homeAirfieldStaticTarget(prefs.airfieldDensity),
    operationalAirfieldStaticTarget: operationalAirfieldStaticTarget(prefs.airfieldDensity),
    typicalEnemySkillMin: enemyPilotSkill(0.5, prefs.enemySkill, -0.1),
    typicalEnemySkillMax: enemyPilotSkill(0.5, prefs.enemySkill, 0.1)
  };
}
