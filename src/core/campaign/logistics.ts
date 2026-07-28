import type { Db } from "../db/database.js";
import type { Side } from "../data/types.js";
import type { AarSummary } from "../logs/aar.js";
import type { CampaignRow } from "./state.js";

export interface SideResources {
  supply: number;
  fuel: number;
  munitions: number;
  momentum: number;
}

export interface ResourceDelta {
  supply: number;
  fuel: number;
  munitions: number;
  momentum: number;
}

export interface FieldServicePolicy {
  repairAvailable: boolean;
  rehealAvailable: boolean;
  rearmAvailable: boolean;
  refuelAvailable: boolean;
  repairTimeSec: number;
  rehealTimeSec: number;
  rearmTimeSec: number;
  refuelTimeSec: number;
  radiusM: number;
  startingFuelFraction: number;
  label: string;
  description: string;
  stocks: SideResources;
}

export interface MissionScoreComponent {
  key: string;
  label: string;
  points: number;
  detail: string;
}

export type MissionScoreGrade =
  | "Decisive success"
  | "Successful"
  | "Favorable"
  | "Mixed result"
  | "Setback"
  | "Disaster"
  | "No sortie";

export interface MissionScoreReport {
  rawScore: number;
  score: number;
  grade: MissionScoreGrade;
  objectiveSucceeded: boolean;
  morale: number;
  positiveMultiplier: number;
  penaltyMultiplier: number;
  breakdown: MissionScoreComponent[];
  impacts: Record<Side, ResourceDelta>;
  squadronMoraleDelta: number;
  summary: string[];
}

export interface MissionScoreInput {
  side: Side;
  targetKind: string;
  payloadKind: string;
  morale: number;
  aar: AarSummary;
  intel?: {
    newlyRevealed?: number;
    staleRefreshed?: number;
    exploitedFreshIntel?: boolean;
  };
}

const TARGET_SUCCESS_POINTS: Record<string, number> = {
  convoy: 18,
  rail: 20,
  airfield: 20,
  bridge: 17,
  shipping: 16,
  artillery: 14,
  ground_units: 13,
  enemy_aircraft: 14,
  patrol_zone: 10,
  front_sector: 11,
  friendly_flight: 12,
  recon_area: 12,
  ferry: 10
};

export interface MissionScoringRules {
  objectiveSuccess: number;
  objectiveFailure: number;
  objectiveUnconfirmed: number;
  airKill: number;
  groundKillMin: number;
  groundKillMax: number;
  recoveredAircraft: number;
  recoveredAircraftCap: number;
  aircraftLost: number;
  pilotKilled: number;
  pilotCaptured: number;
  friendlyBailout: number;
}

/** Single source for the point values shown in mission briefings and documentation. */
export function missionScoringRules(targetKind: string): MissionScoringRules {
  const objectiveSuccess = TARGET_SUCCESS_POINTS[targetKind] ?? 10;
  return {
    objectiveSuccess,
    objectiveFailure: -Math.max(5, Math.round(objectiveSuccess * 0.45)),
    objectiveUnconfirmed: -4,
    airKill: 4,
    groundKillMin: 2,
    groundKillMax: 5,
    recoveredAircraft: 1,
    recoveredAircraftCap: 4,
    aircraftLost: -8,
    pilotKilled: -12,
    pilotCaptured: -8,
    friendlyBailout: -2
  };
}

const TARGET_LOGISTICS_DAMAGE: Record<string, Partial<ResourceDelta>> = {
  convoy: { supply: -0.055, fuel: -0.035, munitions: -0.03, momentum: -0.035 },
  rail: { supply: -0.065, fuel: -0.035, munitions: -0.04, momentum: -0.045 },
  airfield: { supply: -0.02, fuel: -0.06, munitions: -0.05, momentum: -0.05 },
  bridge: { supply: -0.055, fuel: -0.035, munitions: -0.015, momentum: -0.04 },
  shipping: { supply: -0.06, fuel: -0.045, munitions: -0.02, momentum: -0.035 },
  artillery: { supply: -0.01, fuel: -0.01, munitions: -0.045, momentum: -0.025 },
  ground_units: { supply: -0.02, fuel: -0.025, munitions: -0.025, momentum: -0.025 },
  enemy_aircraft: { supply: -0.01, fuel: -0.015, munitions: -0.01, momentum: -0.02 },
  patrol_zone: { momentum: -0.015 },
  front_sector: { momentum: -0.02 },
  friendly_flight: { momentum: -0.015 },
  recon_area: { momentum: -0.01 }
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function emptyDelta(): ResourceDelta {
  return { supply: 0, fuel: 0, munitions: 0, momentum: 0 };
}

function addDelta(target: ResourceDelta, delta: Partial<ResourceDelta>, scale = 1): void {
  target.supply += (delta.supply ?? 0) * scale;
  target.fuel += (delta.fuel ?? 0) * scale;
  target.munitions += (delta.munitions ?? 0) * scale;
  target.momentum += (delta.momentum ?? 0) * scale;
}

function clampDelta(delta: ResourceDelta): ResourceDelta {
  return {
    supply: clamp(delta.supply, -0.2, 0.08),
    fuel: clamp(delta.fuel, -0.2, 0.08),
    munitions: clamp(delta.munitions, -0.2, 0.08),
    momentum: clamp(delta.momentum, -0.15, 0.15)
  };
}

function oppositeSide(side: Side): Side {
  return side === "allied" ? "axis" : "allied";
}

export function resourcesForSide(camp: CampaignRow, side: Side): SideResources {
  return side === "allied"
    ? {
      supply: camp.supplyAllied,
      fuel: camp.fuelAllied,
      munitions: camp.munitionsAllied,
      momentum: camp.logisticsMomentumAllied
    }
    : {
      supply: camp.supplyAxis,
      fuel: camp.fuelAxis,
      munitions: camp.munitionsAxis,
      momentum: camp.logisticsMomentumAxis
    };
}

function serviceTime(stock: number, fastest: number, slowest: number): number {
  const readiness = clamp((stock - 0.08) / 0.92, 0, 1);
  const scarcity = Math.pow(1 - readiness, 1.25);
  return Math.round(fastest + (slowest - fastest) * scarcity);
}

export function fieldServicePolicy(resources: SideResources): FieldServicePolicy {
  const repairAvailable = resources.supply >= 0.16;
  const rehealAvailable = resources.supply >= 0.12;
  const rearmAvailable = resources.munitions >= 0.1;
  const refuelAvailable = resources.fuel >= 0.1;
  const repairTimeSec = repairAvailable ? serviceTime(resources.supply, 20, 240) : 0;
  const rehealTimeSec = rehealAvailable ? serviceTime(resources.supply, 20, 180) : 0;
  const rearmTimeSec = rearmAvailable ? serviceTime(resources.munitions, 15, 150) : 0;
  const refuelTimeSec = refuelAvailable ? serviceTime(resources.fuel, 12, 120) : 0;
  const available = [
    repairAvailable ? "REPAIR" : null,
    rehealAvailable ? "REHEAL" : null,
    rearmAvailable ? "REARM" : null,
    refuelAvailable ? "REFUEL" : null
  ].filter((item): item is string => item !== null);
  const unavailable = [
    repairAvailable ? null : "repair",
    rehealAvailable ? null : "reheal",
    rearmAvailable ? null : "rearm",
    refuelAvailable ? null : "refuel"
  ].filter((item): item is string => item !== null);
  const timing = [
    repairAvailable ? `repair ${repairTimeSec}s` : null,
    rehealAvailable ? `reheal ${rehealTimeSec}s` : null,
    rearmAvailable ? `rearm ${rearmTimeSec}s` : null,
    refuelAvailable ? `refuel ${refuelTimeSec}s` : null
  ].filter((item): item is string => item !== null);
  const stockLine =
    `Stocks: parts ${Math.round(resources.supply * 100)}%, ` +
    `fuel ${Math.round(resources.fuel * 100)}%, ammunition ${Math.round(resources.munitions * 100)}%.`;
  const availabilityLine = available.length
    ? `Available: ${timing.join(", ")}.${unavailable.length ? ` Unavailable: ${unavailable.join(", ")}.` : ""}`
    : "All field services are suspended until stocks arrive.";

  return {
    repairAvailable,
    rehealAvailable,
    rearmAvailable,
    refuelAvailable,
    repairTimeSec,
    rehealTimeSec,
    rearmTimeSec,
    refuelTimeSec,
    radiusM: 300,
    startingFuelFraction: clamp(0.55 + resources.fuel * 0.35, 0.55, 0.9),
    label: available.length
      ? `FIELD SERVICE | ${available.join(" / ")}`
      : "FIELD SERVICE | SUPPLIES EXHAUSTED",
    description: `${stockLine} ${availabilityLine} Operate within 300 m of the marker.`,
    stocks: { ...resources }
  };
}

export function replacementDelayFactor(
  resources: SideResources,
  morale: number,
  kind: "aircraft" | "pilot"
): number {
  const operatingStock = kind === "aircraft"
    ? resources.supply * 0.65 + resources.fuel * 0.2 + resources.munitions * 0.15
    : resources.supply * 0.75 + resources.fuel * 0.1 + clamp(morale, 0, 1) * 0.15;
  const stockFactor = 1.7 - operatingStock;
  const momentumFactor = 1 - clamp(resources.momentum, -1, 1) * 0.28;
  const moraleFactor = 1.15 - clamp(morale, 0, 1) * 0.3;
  return clamp(stockFactor * momentumFactor * moraleFactor, 0.55, 2.5);
}

export function repairWorkRequired(condition: number): number {
  const normalized = clamp(condition, 0.05, 1);
  const structuralPenalty = normalized < 0.35 ? 10 : 0;
  return Math.max(0, Math.ceil((1 - normalized) * 80 + structuralPenalty));
}

export function dailyRepairCapacity(resources: SideResources, morale: number): number {
  if (resources.supply < 0.12) return 0;
  const partsReadiness = clamp((resources.supply - 0.12) / 0.88, 0, 1);
  const baseCapacity = 4 + partsReadiness * 16;
  const moraleFactor = 0.7 + clamp(morale, 0, 1) * 0.6;
  const momentumFactor = 1 + clamp(resources.momentum, -1, 1) * 0.2;
  const fuelFactor = 0.85 + clamp(resources.fuel, 0, 1) * 0.15;
  return clamp(baseCapacity * moraleFactor * momentumFactor * fuelFactor, 0, 26);
}

function groundTargetScore(label: string): number {
  const target = label.toLowerCase();
  if (/locomotive|train|rail|wagon/.test(target)) return 5;
  if (/ship|barge|boat|ferry/.test(target)) return 5;
  if (/tank|panzer|sherman|m4a|t-?34|armor/.test(target)) return 4;
  if (/ammo|ammunition|fuel|tanker/.test(target)) return 4;
  if (/flak|bofors|aaa|anti.?air/.test(target)) return 3;
  if (/opel|cckw|gaz|truck|lorry/.test(target)) return 3;
  return 2;
}

function groundTargetDamage(label: string): Partial<ResourceDelta> {
  const target = label.toLowerCase();
  if (/locomotive|train|rail|wagon/.test(target)) {
    return { supply: -0.015, fuel: -0.008, munitions: -0.008, momentum: -0.005 };
  }
  if (/ammo|ammunition/.test(target)) {
    return { supply: -0.003, munitions: -0.015, momentum: -0.003 };
  }
  if (/fuel|tanker|bowser/.test(target)) {
    return { supply: -0.003, fuel: -0.016, momentum: -0.003 };
  }
  if (/ship|barge|boat|ferry/.test(target)) {
    return { supply: -0.012, fuel: -0.008, munitions: -0.004, momentum: -0.004 };
  }
  if (/tank|panzer|sherman|m4a|t-?34|armor/.test(target)) {
    return { supply: -0.004, fuel: -0.008, munitions: -0.004, momentum: -0.003 };
  }
  if (/flak|bofors|aaa|anti.?air|artillery|gun/.test(target)) {
    return { supply: -0.003, munitions: -0.006, momentum: -0.002 };
  }
  if (/opel|cckw|gaz|truck|lorry/.test(target)) {
    return { supply: -0.006, fuel: -0.003, munitions: -0.002, momentum: -0.002 };
  }
  return { supply: -0.002, munitions: -0.002 };
}

function scoreGrade(score: number, tookOff: boolean): MissionScoreGrade {
  if (!tookOff) return "No sortie";
  if (score >= 24) return "Decisive success";
  if (score >= 13) return "Successful";
  if (score >= 5) return "Favorable";
  if (score > -5) return "Mixed result";
  if (score > -15) return "Setback";
  return "Disaster";
}

function moraleDeltaForScore(score: number, tookOff: boolean): number {
  if (!tookOff) return 0;
  if (score >= 24) return 0.055;
  if (score >= 13) return 0.035;
  if (score >= 5) return 0.015;
  if (score > -5) return -0.005;
  if (score > -15) return -0.035;
  return -0.065;
}

function deltaSummary(side: Side, delta: ResourceDelta): string | null {
  const entries = ([
    ["supply", delta.supply],
    ["fuel", delta.fuel],
    ["munitions", delta.munitions],
    ["momentum", delta.momentum]
  ] as const)
    .filter(([, value]) => Math.abs(value) >= 0.0005)
    .map(([label, value]) => `${label} ${value >= 0 ? "+" : ""}${Math.round(value * 100)}%`);
  if (!entries.length) return null;
  return `${side === "allied" ? "Allied" : "Axis"}: ${entries.join(", ")}.`;
}

export function scoreMissionOutcome(input: MissionScoreInput): MissionScoreReport {
  const morale = clamp(input.morale, 0.05, 1);
  const positiveMultiplier = 0.85 + morale * 0.3;
  const penaltyMultiplier = 1.15 - morale * 0.3;
  const friendlyCoalition = input.side === "allied" ? 1 : 2;
  const friendlyObjectiveResults = input.aar.objectiveResults.filter(
    (result) => result.coalition === friendlyCoalition
  );
  const objectiveSucceeded = friendlyObjectiveResults.some((result) => result.success);
  const tookOff = input.aar.crew.some((crew) => crew.tookOff);
  const breakdown: MissionScoreComponent[] = [];
  const rules = missionScoringRules(input.targetKind);

  if (tookOff) {
    if (objectiveSucceeded) {
      breakdown.push({
        key: "objective",
        label: "Primary objective completed",
        points: rules.objectiveSuccess,
        detail: `${input.targetKind.replaceAll("_", " ")} objective`
      });
    } else {
      const failedPoints = friendlyObjectiveResults.length
        ? rules.objectiveFailure
        : rules.objectiveUnconfirmed;
      breakdown.push({
        key: "objective",
        label: friendlyObjectiveResults.length ? "Primary objective failed" : "Objective not confirmed",
        points: failedPoints,
        detail: friendlyObjectiveResults.length
          ? "The mission objective was explicitly recorded as incomplete."
          : "No friendly objective event was present in the combat log."
      });
    }
  }

  const newlyRevealed = Math.max(0, Math.floor(input.intel?.newlyRevealed ?? 0));
  if (newlyRevealed > 0) {
    breakdown.push({
      key: "intel_discovery",
      label: "New intelligence revealed",
      points: Math.min(6, newlyRevealed * 6),
      detail: `${newlyRevealed} previously uncharted enemy formation${newlyRevealed === 1 ? "" : "s"}`
    });
  }
  const staleRefreshed = Math.max(0, Math.floor(input.intel?.staleRefreshed ?? 0));
  if (staleRefreshed > 0) {
    breakdown.push({
      key: "intel_refresh",
      label: "Stale intelligence refreshed",
      points: Math.min(2, staleRefreshed * 2),
      detail: `${staleRefreshed} outdated report${staleRefreshed === 1 ? "" : "s"} brought current`
    });
  }
  if (input.intel?.exploitedFreshIntel) {
    breakdown.push({
      key: "intel_exploitation",
      label: "Fresh intelligence exploited",
      points: 2,
      detail: "The objective was supported by a recent relevant intelligence report."
    });
  }

  const loggedAirKills = input.aar.crew.flatMap((crew) => crew.airKills);
  if (loggedAirKills.length) {
    breakdown.push({
      key: "air_kills",
      label: "Verified enemy aircraft destroyed",
      points: loggedAirKills.length * rules.airKill,
      detail: `${loggedAirKills.length} aircraft`
    });
  }

  const loggedGroundKills = input.aar.crew.flatMap((crew) => crew.groundKills);
  if (loggedGroundKills.length) {
    const points = loggedGroundKills.reduce((total, kill) => total + groundTargetScore(kill.targetType), 0);
    breakdown.push({
      key: "ground_kills",
      label: "Verified ground targets destroyed",
      points,
      detail: loggedGroundKills.map((kill) => kill.targetType).join(", ")
    });
  }

  const safeLandings = input.aar.crew.filter((crew) => crew.landed && !crew.planeLost).length;
  if (safeLandings) {
    breakdown.push({
      key: "recoveries",
      label: "Aircraft recovered",
      points: Math.min(
        rules.recoveredAircraftCap,
        safeLandings * rules.recoveredAircraft
      ),
      detail: `${safeLandings} aircraft landed`
    });
  }

  const aircraftLost = input.aar.crew.filter((crew) => crew.planeLost).length;
  if (aircraftLost) {
    breakdown.push({
      key: "aircraft_losses",
      label: "Friendly aircraft lost",
      points: aircraftLost * rules.aircraftLost,
      detail: `${aircraftLost} aircraft written off`
    });
  }

  const pilotsKilled = input.aar.crew.filter((crew) => crew.pilotDied).length;
  if (pilotsKilled) {
    breakdown.push({
      key: "pilot_losses",
      label: "Pilots killed",
      points: pilotsKilled * rules.pilotKilled,
      detail: `${pilotsKilled} ${pilotsKilled === 1 ? "fatality" : "fatalities"}`
    });
  }

  const captured = input.aar.crew.filter((crew) => crew.bailedOut && crew.bailedOverEnemy && !crew.pilotDied).length;
  if (captured) {
    breakdown.push({
      key: "captured",
      label: "Pilots lost behind enemy lines",
      points: captured * rules.pilotCaptured,
      detail: `${captured} pilot${captured === 1 ? "" : "s"} presumed captured`
    });
  }

  const friendlyBailouts = input.aar.crew.filter((crew) =>
    crew.bailedOut && !crew.bailedOverEnemy && !crew.pilotDied
  ).length;
  if (friendlyBailouts) {
    breakdown.push({
      key: "bailouts",
      label: "Emergency bailouts",
      points: friendlyBailouts * rules.friendlyBailout,
      detail: `${friendlyBailouts} bailout${friendlyBailouts === 1 ? "" : "s"} over friendly territory`
    });
  }

  const damagedAircraft = input.aar.crew.filter((crew) => !crew.planeLost && crew.planeDamaged > 0.15);
  if (damagedAircraft.length) {
    const points = -damagedAircraft.reduce(
      (total, crew) => total + Math.max(1, Math.ceil(crew.planeDamaged * 3)),
      0
    );
    breakdown.push({
      key: "damage",
      label: "Aircraft damage",
      points,
      detail: `${damagedAircraft.length} aircraft sent to the repair section`
    });
  }

  const positiveRaw = breakdown
    .filter((component) => component.points > 0)
    .reduce((total, component) => total + component.points, 0);
  const penaltyRaw = breakdown
    .filter((component) => component.points < 0)
    .reduce((total, component) => total + component.points, 0);
  const rawScore = positiveRaw + penaltyRaw;
  const score = tookOff
    ? Math.round(positiveRaw * positiveMultiplier + penaltyRaw * penaltyMultiplier)
    : 0;
  const impacts: Record<Side, ResourceDelta> = {
    allied: emptyDelta(),
    axis: emptyDelta()
  };
  const friendly = impacts[input.side];
  const enemy = impacts[oppositeSide(input.side)];
  const airborne = input.aar.crew.filter((crew) => crew.tookOff).length;
  const flightHours = Math.max(0.35, input.aar.durationMin / 60);

  if (airborne > 0) {
    friendly.fuel -= airborne * flightHours * 0.0045;
    const ammunitionRate = input.payloadKind === "camera"
      ? 0.0005
      : ["bombs", "rockets"].includes(input.payloadKind)
        ? 0.008
        : input.payloadKind === "mixed"
          ? 0.009
          : 0.003;
    friendly.munitions -= airborne * ammunitionRate;
  }
  friendly.supply -= aircraftLost * 0.01;
  friendly.supply -= damagedAircraft.reduce(
    (total, crew) => total + Math.max(0.001, crew.planeDamaged * 0.004),
    0
  );

  if (objectiveSucceeded) {
    addDelta(enemy, TARGET_LOGISTICS_DAMAGE[input.targetKind] ?? { momentum: -0.015 });
    if (input.targetKind === "ferry") {
      addDelta(friendly, { supply: 0.018, momentum: 0.02 });
    }
  }
  for (const kill of loggedAirKills) {
    addDelta(enemy, { supply: -0.003, fuel: -0.005, munitions: -0.003, momentum: -0.002 });
  }
  for (const kill of loggedGroundKills) {
    addDelta(enemy, groundTargetDamage(kill.targetType));
  }

  if (score > 0) {
    friendly.momentum += Math.min(0.08, score * 0.0025);
    enemy.momentum -= Math.min(0.03, score * 0.0008);
  } else if (score < 0) {
    friendly.momentum += Math.max(-0.08, score * 0.003);
    enemy.momentum += Math.min(0.025, Math.abs(score) * 0.0008);
  }

  impacts.allied = clampDelta(impacts.allied);
  impacts.axis = clampDelta(impacts.axis);
  const summary = [
    deltaSummary("allied", impacts.allied),
    deltaSummary("axis", impacts.axis)
  ].filter((line): line is string => line !== null);

  return {
    rawScore,
    score,
    grade: scoreGrade(score, tookOff),
    objectiveSucceeded,
    morale,
    positiveMultiplier,
    penaltyMultiplier,
    breakdown,
    impacts,
    squadronMoraleDelta: moraleDeltaForScore(score, tookOff),
    summary
  };
}

export function applyMissionScore(
  db: Db,
  campaignId: string,
  squadronId: string,
  report: MissionScoreReport
): void {
  const allied = report.impacts.allied;
  const axis = report.impacts.axis;
  db.run(
    `UPDATE campaigns
     SET supply_allied=MAX(0.02, MIN(1.0, supply_allied+?)),
         fuel_allied=MAX(0.02, MIN(1.0, fuel_allied+?)),
         munitions_allied=MAX(0.02, MIN(1.0, munitions_allied+?)),
         logistics_momentum_allied=MAX(-1.0, MIN(1.0, logistics_momentum_allied+?)),
         supply_axis=MAX(0.02, MIN(1.0, supply_axis+?)),
         fuel_axis=MAX(0.02, MIN(1.0, fuel_axis+?)),
         munitions_axis=MAX(0.02, MIN(1.0, munitions_axis+?)),
         logistics_momentum_axis=MAX(-1.0, MIN(1.0, logistics_momentum_axis+?))
     WHERE id=?`,
    [
      allied.supply,
      allied.fuel,
      allied.munitions,
      allied.momentum,
      axis.supply,
      axis.fuel,
      axis.munitions,
      axis.momentum,
      campaignId
    ]
  );
  db.run(
    `UPDATE squadron_state
     SET morale=MAX(0.05, MIN(1.0, morale+?))
     WHERE campaign_id=? AND squadron_id=?`,
    [report.squadronMoraleDelta, campaignId, squadronId]
  );
  db.run(
    `UPDATE pilots
     SET morale=MAX(0.05, MIN(1.0, morale+?))
     WHERE campaign_id=? AND squadron_id=? AND status='active'`,
    [report.squadronMoraleDelta * 0.6, campaignId, squadronId]
  );
}

export function missionScoreCareerPoints(report: MissionScoreReport): number {
  return Math.max(0, Math.min(8, Math.floor(Math.max(0, report.score) / 6)));
}
