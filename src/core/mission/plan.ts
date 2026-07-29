import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { Rng } from "../util/rng.js";
import { activePilots, readyAircraft, getCampaign, PilotRow, AircraftRow } from "../campaign/state.js";
import { flightPositionPriority, type FlightPosition } from "../campaign/career.js";
import {
  aircraftEligible,
  aircraftMeritRequired,
  equipmentMerit,
  selectPilotPayload,
  selectUnitPayload
} from "../campaign/equipment.js";
import {
  fieldServicePolicy,
  resourcesForSide,
  type FieldServicePolicy
} from "../campaign/logistics.js";
import { shiftedCampaignFront } from "../campaign/frontline.js";
import type {
  AircraftType, Airfield, MissionProfileKind, MissionTemplate, SquadronDef, Side,
  StrategicLocationKind, VehicleType
} from "../data/types.js";
import type { WeatherRoll } from "./weather.js";
import { resolveLocationPhrase } from "./landmarks.js";
import { Pt, dist, dir, perp, add, scale, clampToMap, pointAlong, distToPolyline, lerp } from "../util/geo.js";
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
  homeAirfieldRaidChance,
  missionLengthFactor,
  objectiveAaaCount,
  objectiveResponseChance
} from "./preferenceEffects.js";
import {
  buildAirfieldPopulations,
  buildApproachDefenseSites,
  type AirfieldPopulationPlan
} from "./airfieldPopulation.js";
import {
  airfieldRunwayEnd,
  clearsAirfieldMovement
} from "./airfieldGeometry.js";
import {
  eligibleMissionSquadrons,
  eligibleMissionVehicles
} from "./eligibility.js";
import { theaterProfileForMap } from "../config/theaterProfiles.js";
import { listStoredIntelSubjects } from "../campaign/intel.js";

export interface Waypoint {
  x: number;
  z: number;
  altM: number;
  speedKph: number;
  action: "start" | "climb" | "hold" | "ingress" | "target" | "patrol" | "egress" | "land";
  label: string;
}

export interface ClimbPlan {
  /** Slowest-climbing assigned type; the formation plan is constrained by it. */
  referenceTypeId: string;
  startAltitudeM: number;
  targetAltitudeM: number;
  bestClimbKph: number;
  climbRateMps: number;
  estimatedTimeSec: number;
  estimatedDistanceM: number;
}

export interface CrewSlot {
  pilotId: string;
  pilotName: string;
  aircraftId: string;
  /** Exact assigned variant; older drafts fall back to MissionPlan.aircraftTypeId. */
  aircraftTypeId?: string;
  marking: string;
  payloadId: number;
  isPlayerSeat: boolean;
  personaUser?: string;
  /** Optional for compatibility with mission drafts saved before flight appointments existed. */
  flightPosition?: FlightPosition;
}

export interface EnemyFlightPlan {
  squadronId: string;
  typeId: string;
  count: number;
  skill: number;
  route: Array<{ x: number; z: number; altM: number; speedKph: number }>;
}

export type AmbientFlightPurpose =
  | "friendly_patrol"
  | "friendly_strike"
  | "enemy_fighter_sortie"
  | "enemy_fighter_probe"
  | "enemy_scramble"
  | "friendly_bombing_raid"
  | "enemy_bombing_raid"
  | "enemy_bomber_escort";

export interface AmbientFlightPlan {
  side: Side;
  purpose: AmbientFlightPurpose;
  squadronId: string;
  typeId: string;
  count: number;
  skill: number;
  payloadId: number;
  startDelaySec: number;
  /** Stable package identity used to link coordinated ambient flights. */
  flightId?: string;
  /** The flight whose leader this flight receives an IL-2 Cover command for. */
  coverTargetFlightId?: string;
  /** Seconds after this flight starts before Cover is force-completed for egress. */
  coverDurationSec?: number;
  /** Route point activated when the Cover command ends. */
  coverUntilRouteIndex?: number;
  /** Runway-start alert logic for fighters held at a real airfield. */
  groundStart?: {
    airfieldId: string;
    trigger: "proximity" | "random";
    triggerRadiusM: number;
  };
  /** Friendly field selected as the penetration objective for an enemy fighter probe. */
  probeTargetAirfieldId?: string;
  /** Temporary formation hold used by a friendly strike awaiting the player's escort flight. */
  rendezvousHold?: {
    center: { x: number; z: number };
    route: Array<{ x: number; z: number; altM: number; speedKph: number }>;
    sourceAirfieldId?: string;
    stagingDurationSec?: number;
    holdEntryRouteIndex?: number;
    releaseRouteIndex?: number;
    releaseRadiusM: number;
    timeoutSec: number;
    flareIntervalSec: number;
  };
  /** Verified approach/landing route indices for returning AI flights. */
  recovery?: {
    airfieldId: string;
    /** First post-task point that enables the near-home combat guard. */
    guardRouteIndex: number;
    approachRouteIndex: number;
    landingRouteIndex: number;
    guardRadiusM: number;
  };
  route: Array<{ x: number; z: number; altM: number; speedKph: number }>;
  attack: {
    mode: "air" | "ground";
    routeIndex: number;
    x: number;
    y?: number;
    z: number;
    radiusM: number;
    durationSec: number;
  };
}

export interface AmbientEffectPlan {
  kind: "village_smoke" | "small_fire";
  label: string;
  x: number;
  y: number;
  z: number;
  startDelaySec: number;
}

export type AmbientConvoyCategory =
  | "supply_logistics"
  | "personnel"
  | "armored_detachment";

export interface GroundObjectPlan {
  vehicleTypeId: string;
  x: number;
  y?: number;
  z: number;
  headingDeg: number;
  side: Side;
  role:
    | "target"
    | "aaa"
    | "friendly"
    | "ambient_combat"
    | "ambient_convoy"
    | "frontline_aaa"
    | "airfield_defense";
  /** Objects sharing an engagement id receive opposing ground-attack commands. */
  engagementId?: string;
  /** Airfield defenses sharing an id receive one persistent anti-air command. */
  defenseId?: string;
  /** Frontline AAA sharing an id receives one persistent anti-air command. */
  activityId?: string;
  /** Primary targets sharing a pocket id feed that pocket's kill threshold. */
  objectivePocketId?: string;
  /** Ambient convoy vehicles receive persistent on-road movement orders. */
  movement?: {
    convoyId: string;
    /** Optional for compatibility with mission drafts saved before convoy compositions existed. */
    category?: AmbientConvoyCategory;
    destination: { x: number; y: number; z: number };
    speed: number;
    formationPosition: number;
  };
}

export interface MissionAirfield {
  id: string;
  name: string;
  x: number;
  y?: number;
  z: number;
  heading: number;
}

export interface MissionPlan {
  templateId: string;
  templateName: string;
  /** First-class template behavior; omitted only by legacy saved drafts. */
  profileKind?: MissionProfileKind;
  squadronId: string;
  aircraftTypeId: string;
  date: string;
  timeHHMM: string;
  airStart: boolean;
  /** Alternates for related completed sorties so outbound routes do not repeat the same turn direction. */
  routeHandedness?: "left" | "right";
  /** Standalone observation missions may protect only the player's aircraft. */
  playerInvulnerable?: boolean;
  /** Snapshot of stocks and services when this mission was planned. */
  fieldService?: FieldServicePolicy;
  /** Historically and ownership-eligible service vehicle selected during planning. */
  serviceVehicleTypeId?: string;
  homeField: MissionAirfield;
  /** Destination runway. Older saved drafts omit this and land back at homeField. */
  landingField?: MissionAirfield;
  target: {
    kind: string;
    x: number;
    y?: number;
    z: number;
    heading?: number;
    siteId?: string;
    description: string;
  };
  waypoints: Waypoint[];
  /** Optional for compatibility with mission drafts created before climb-aware routing. */
  climbPlan?: ClimbPlan;
  crew: CrewSlot[];
  enemyFlights: EnemyFlightPlan[];
  groundObjects: GroundObjectPlan[];
  /** Optional for compatibility with mission drafts saved before ambient activity existed. */
  ambientFlights?: AmbientFlightPlan[];
  /** Player flight cover assignment linked to a generated friendly strike package. */
  playerCover?: {
    targetFlightId: string;
    startWaypointIndex: number;
    resumeWaypointIndex: number;
    durationSec: number;
  };
  /** A brief player rally circle before an airfield-defense interception. */
  playerHold?: {
    center: Pt;
    waypointIndices: number[];
    durationSec: number;
  };
  /** Opposing bomber package whose corridor defines the player's interception route. */
  interceptPackage?: {
    bomberFlightId: string;
    escortFlightIds: string[];
    interceptWaypointIndex: number;
    defendedTarget: { x: number; y: number; z: number; description: string };
    intelBasis: "known_unit" | "signals_contact";
  };
  /** Ambient package flights that count toward the player's air-combat objective. */
  airObjectiveFlightIds?: string[];
  /** Independently scored assault pockets; all must meet their own kill threshold. */
  objectivePockets?: Array<{
    id: string;
    label: string;
    x: number;
    y: number;
    z: number;
    targetCount: number;
    killThreshold: number;
  }>;
  /** Optional for compatibility with mission drafts saved before ambient activity existed. */
  ambientEffects?: AmbientEffectPlan[];
  /** Resolved parking, support, and operational state for populated mission airfields. */
  airfieldPopulations?: AirfieldPopulationPlan[];
  /** Current campaign line after dated-map and campaign-shift adjustments. */
  frontLine?: Pt[];
  weather: WeatherRoll;
  estFlightMin: number;
}

interface TargetChoice {
  pt: Pt;
  y?: number;
  heading?: number;
  siteId?: string;
  compositionKind?: StrategicLocationKind;
  description: string;
}

function frontZAtX(x: number, front: Pt[]): number {
  const crossings: number[] = [];
  for (let i = 0; i < front.length - 1; i++) {
    const a = front[i];
    const b = front[i + 1];
    if (x < Math.min(a.x, b.x) || x > Math.max(a.x, b.x)) continue;
    const span = b.x - a.x;
    const t = Math.abs(span) < 0.001 ? 0.5 : (x - a.x) / span;
    crossings.push(a.z + (b.z - a.z) * t);
  }
  if (!crossings.length) {
    return front.reduce((best, point) =>
      Math.abs(point.x - x) < Math.abs(best.x - x) ? point : best
    ).z;
  }
  crossings.sort((a, b) => a - b);
  return crossings[Math.floor(crossings.length / 2)];
}

/** Positive values are behind the named side's line; negative values are across it. */
function depthForSide(
  point: Pt,
  side: Side,
  front: Pt[],
  axisDepthSignZ: number
): number {
  const axisDepth = axisDepthSignZ * (point.z - frontZAtX(point.x, front));
  return side === "axis" ? axisDepth : -axisDepth;
}

function chooseInRange<T extends Pt>(
  candidates: T[],
  field: Pt,
  rangeKm: [number, number],
  rng: Rng
): T {
  const [minR, maxR] = rangeKm.map((value) => value * 1000) as [number, number];
  const inBand = candidates.filter((candidate) => {
    const distance = dist(candidate, field);
    return distance >= minR && distance <= maxR;
  });
  if (inBand.length) return rng.pick(inBand);

  const preferred = (minR + maxR) / 2;
  return [...candidates]
    .sort((a, b) => Math.abs(dist(a, field) - preferred) - Math.abs(dist(b, field) - preferred))[0];
}

function targetDescription(
  world: World, mapId: string, kind: string, point: Pt, siteId?: string
): string {
  const resolved = resolveLocationPhrase(world, {
    mapId, x: point.x, z: point.z, kind, strategicLocationId: siteId, role: "target"
  });
  if (resolved.source === "curated") return resolved.phrase;
  const near = resolved.source === "grid"
    ? ` in grid ${resolved.grid}`
    : ` near ${resolved.short}`;
  const descriptions: Record<string, string> = {
    patrol_zone: `Patrol sector${near}`,
    enemy_aircraft: `Reported enemy air activity${near}`,
    friendly_flight: `Enemy ground concentration${near}`,
    ground_units: `Enemy armored concentration${near}`,
    artillery: `Artillery battery${near}`,
    rail: `Rail objective${near}`,
    convoy: `Supply convoy${near}`,
    bridge: `Bridge crossing${near}`,
    shipping: `River traffic${near}`,
    recon_area: `Photographic objective${near}`,
    front_sector: `Front sector${near}`,
    ferry: `Relocation flight${near}`
  };
  return descriptions[kind] ?? `Objective${near}`;
}

function strategicTargetKind(kind: string): StrategicLocationKind | null {
  const supported: StrategicLocationKind[] = [
    "ground_units", "artillery", "rail", "convoy", "bridge", "shipping", "recon_area"
  ];
  return supported.includes(kind as StrategicLocationKind) ? kind as StrategicLocationKind : null;
}

function pickTargetPoint(
  world: World, mapId: string, date: string, template: MissionTemplate, sq: SquadronDef,
  field: Pt, frontShiftM: number, rangeKm: [number, number], rng: Rng
): TargetChoice {
  const map = world.map(mapId);
  const front = shiftedCampaignFront(world, mapId, date, frontShiftM);
  const enemySign = sq.side === "allied" ? map.axisDepthSignZ : -map.axisDepthSignZ;
  const enemySide: Side = sq.side === "allied" ? "axis" : "allied";

  if (template.targetKind === "airfield") {
    const airfields = world.ds.airfields.filter((candidate) =>
      candidate.mapId === mapId && candidate.side === enemySide
    );
    if (airfields.length) {
      const chosen = chooseInRange(airfields, field, rangeKm, rng);
      return {
        pt: { x: chosen.x, z: chosen.z },
        y: chosen.y,
        heading: chosen.heading,
        siteId: chosen.id,
        description: `Enemy airfield ${chosen.name}`
      };
    }
  }

  if (template.targetKind === "friendly_flight") {
    const escortTargetKinds = rng.shuffle<StrategicLocationKind>([
      "ground_units",
      "artillery",
      "convoy"
    ]);
    for (const kind of escortTargetKinds) {
      const sites = world.strategicLocations(mapId, kind);
      if (!sites.length) continue;
      const enemySites = sites.filter((site) =>
        depthForSide(site, enemySide, front, map.axisDepthSignZ) >= -2000
      );
      const chosen = chooseInRange(enemySites.length ? enemySites : sites, field, rangeKm, rng);
      return {
        pt: { x: chosen.x, z: chosen.z },
        y: chosen.y,
        heading: chosen.heading,
        siteId: chosen.id,
        compositionKind: kind,
        description: targetDescription(world, mapId, kind, chosen, chosen.id)
      };
    }
  }

  const siteKind = strategicTargetKind(template.targetKind);
  if (siteKind) {
    const sites = world.strategicLocations(mapId, siteKind);
    if (sites.length) {
      const enemySites = sites.filter((site) =>
        depthForSide(site, enemySide, front, map.axisDepthSignZ) >= -2000
      );
      const chosen = chooseInRange(enemySites.length ? enemySites : sites, field, rangeKm, rng);
      return {
        pt: { x: chosen.x, z: chosen.z },
        y: chosen.y,
        heading: chosen.heading,
        siteId: chosen.id,
        description: targetDescription(world, mapId, template.targetKind, chosen, chosen.id)
      };
    }
  }

  // Candidate points sampled along the front, offset into enemy or friendly territory as needed.
  const candidates: Array<{ pt: Pt; d: number }> = [];
  for (let i = 0; i < 24; i++) {
    const along = pointAlong(front, rng.float());
    const a = front[along.seg];
    const b = front[Math.min(along.seg + 1, front.length - 1)];
    const n = perp(dir(a, b));
    const sign = Math.sign(n.z || 1) === Math.sign(enemySign) ? 1 : -1;
    let depthKm: number;
    switch (template.targetKind) {
      case "patrol_zone":
      case "front_sector":
      case "artillery":
        depthKm = rng.range(-2, 3); break;
      case "recon_area":
        depthKm = rng.range(5, 18); break;
      case "airfield":
      case "rail":
      case "bridge":
      case "shipping":
        depthKm = rng.range(8, 22); break;
      default:
        depthKm = rng.range(2, 10);
    }
    const pt = clampToMap(add(along.pt, scale(n, sign * depthKm * 1000 * (template.targetKind === "ferry" ? -1 : 1))), map.sizeX, map.sizeZ);
    candidates.push({ pt, d: dist(pt, field) });
  }
  const [minR, maxR] = rangeKm;
  const inBand = candidates.filter((c) => c.d >= minR * 1000 && c.d <= maxR * 1000);
  const pool = inBand.length ? inBand : candidates.sort((a, b) => Math.abs(a.d - maxR * 1000) - Math.abs(b.d - maxR * 1000)).slice(0, 6);
  const chosen = rng.pick(pool);

  return {
    pt: chosen.pt,
    y: nearestTerrainElevation(world, mapId, chosen.pt),
    description: targetDescription(world, mapId, template.targetKind, chosen.pt)
  };
}

function pickLandingField(
  world: World,
  mapId: string,
  date: string,
  sq: SquadronDef,
  home: Airfield,
  frontShiftM: number,
  rangeKm: [number, number]
): Airfield {
  const map = world.map(mapId);
  const front = shiftedCampaignFront(world, mapId, date, frontShiftM);
  const candidates = world.ds.airfields.filter((field) =>
    field.mapId === mapId && field.side === sq.side && field.id !== home.id
  );
  if (!candidates.length) return home;

  const rangeCandidates = candidates.filter((field) => {
    const distance = dist(field, home);
    return distance >= rangeKm[0] * 1000 && distance <= rangeKm[1] * 1000;
  });
  const pool = rangeCandidates.length ? rangeCandidates : candidates;
  const sidePressureM = frontShiftM * map.axisDepthSignZ * (sq.side === "allied" ? 1 : -1);
  const retreating = sidePressureM < -1000;
  const homeDepth = depthForSide(home, sq.side, front, map.axisDepthSignZ);
  const directional = pool.filter((field) => {
    const depth = depthForSide(field, sq.side, front, map.axisDepthSignZ);
    return retreating ? depth > homeDepth + 2000 : depth < homeDepth - 2000;
  });
  const ranked = [...(directional.length ? directional : pool)].sort((a, b) => {
    const aDepth = depthForSide(a, sq.side, front, map.axisDepthSignZ);
    const bDepth = depthForSide(b, sq.side, front, map.axisDepthSignZ);
    return retreating ? bDepth - aDepth : aDepth - bDepth;
  });
  return ranked[0];
}

function transitAltitudeBoost(template: MissionTemplate): number {
  if (template.targetKind === "recon_area") return 0;
  if (template.targetKind === "ferry") return 400;
  if (["patrol_zone", "enemy_aircraft", "front_sector", "friendly_flight"].includes(template.targetKind)) {
    return 500;
  }
  if (["ground_units", "artillery", "airfield", "rail", "convoy", "bridge", "shipping"].includes(template.targetKind)) {
    return 900;
  }
  return 600;
}

function routeFamily(targetKind: string): string {
  if (["patrol_zone", "enemy_aircraft", "front_sector"].includes(targetKind)) return "air_control";
  if (targetKind === "friendly_flight") return "escort";
  if (["ground_units", "artillery", "airfield", "rail", "convoy", "bridge", "shipping"].includes(targetKind)) {
    return "strike";
  }
  if (targetKind === "ferry") return "relocation";
  if (targetKind === "recon_area") return "recon";
  return targetKind;
}

function previousRouteHandedness(
  db: Db,
  campaignId: string,
  squadronId: string,
  targetKind: string
): "left" | "right" | undefined {
  const family = routeFamily(targetKind);
  const rows = db.all(
    `SELECT plan_json
     FROM missions
     WHERE campaign_id=? AND squadron_id=? AND status='resolved'
     ORDER BY turn DESC, rowid DESC
     LIMIT 12`,
    [campaignId, squadronId]
  );
  for (const row of rows) {
    let plan: MissionPlan;
    try {
      plan = JSON.parse(String(row.plan_json)) as MissionPlan;
    } catch {
      continue;
    }
    if (routeFamily(plan.target?.kind ?? "") !== family) continue;
    if (plan.routeHandedness) return plan.routeHandedness;

    const ingress = plan.waypoints?.find((waypoint) => waypoint.action === "ingress");
    if (!ingress || !plan.homeField || !plan.target) continue;
    const outbound = dir(plan.homeField, plan.target);
    const lateral = perp(outbound);
    const offset =
      (ingress.x - plan.homeField.x) * lateral.x +
      (ingress.z - plan.homeField.z) * lateral.z;
    if (Math.abs(offset) >= 250) return offset > 0 ? "left" : "right";
  }
  return undefined;
}

function buildRoute(
  field: Airfield, landingField: Airfield, target: Pt, template: MissionTemplate, weather: WeatherRoll,
  aircraftTypes: readonly AircraftType[], cruiseKph: number, lengthFactor: number, airStart: boolean,
  handedness: "left" | "right", rng: Rng, mapSize: { x: number; z: number },
  front: Pt[], side: Side, axisDepthSignZ: number
): { waypoints: Waypoint[]; climbPlan: ClimbPlan } {
  const [altLo, altHi] = template.altitudeBandM;
  let actionAlt = Math.round(rng.range(altLo, altHi) / 100) * 100;
  // Stay under the cloud base with margin when the deck is low.
  const weatherLimit = Math.max(400, weather.ceilingM - 300);
  actionAlt = Math.min(actionAlt, weatherLimit);
  const transitAlt = template.profileKind === "low_alt_cap"
    ? Math.min(weatherLimit, actionAlt)
    : Math.min(weatherLimit, actionAlt + transitAltitudeBoost(template));
  const wps: Waypoint[] = [];
  const toTarget = dir(field, target);
  const away = perp(toTarget);
  const corridorSide = handedness === "left" ? 1 : -1;
  const targetDistanceM = dist(field, target);
  const corridorOffsetM = Math.min(
    12_000,
    Math.max(3500, targetDistanceM * rng.range(0.11, 0.2))
  );

  const startPt = airStart
    ? clampToMap(add(field, scale(toTarget, 3000)), mapSize.x, mapSize.z)
    : { x: field.x, z: field.z };
  wps.push({
    ...startPt,
    altM: airStart ? Math.max(400, Math.min(transitAlt, Math.round(transitAlt * 0.55))) : 0,
    speedKph: cruiseKph,
    action: "start",
    label: airStart ? "Form up" : "Take off"
  });

  const referenceType = [...aircraftTypes].sort((a, b) =>
    a.climbRateMps - b.climbRateMps ||
    a.bestClimbKph - b.bestClimbKph ||
    a.id.localeCompare(b.id)
  )[0];
  const formationClimbKph = Math.min(...aircraftTypes.map((aircraft) => aircraft.bestClimbKph));
  const startAltitudeM = airStart ? wps[0].altM : Math.max(0, field.y);
  const estimatedTimeSec = Math.ceil(
    Math.max(0, transitAlt - startAltitudeM) / referenceType.climbRateMps
  );
  const requiredClimbDistanceM = estimatedTimeSec * formationClimbKph / 3.6;
  const nominalClimbDistanceM = Math.min(
    targetDistanceM * 0.4,
    9000 * lengthFactor + 4000
  );
  const climbDistanceM = Math.max(requiredClimbDistanceM, nominalClimbDistanceM);
  const climbForwardM = Math.min(climbDistanceM * 0.9, targetDistanceM * 0.45);
  const requiredLateralM = Math.sqrt(Math.max(
    0,
    climbDistanceM ** 2 - climbForwardM ** 2
  ));
  const climbPt = clampToMap(
    add(
      field,
      add(
        scale(toTarget, climbForwardM),
        scale(
          away,
          corridorSide * Math.max(requiredLateralM, corridorOffsetM * 0.55) +
            rng.range(-500, 500)
        )
      )
    ),
    mapSize.x,
    mapSize.z
  );
  wps.push({
    ...climbPt,
    altM: transitAlt,
    speedKph: formationClimbKph,
    action: "climb",
    label: "Best-climb point"
  });
  const climbPlan: ClimbPlan = {
    referenceTypeId: referenceType.id,
    startAltitudeM,
    targetAltitudeM: transitAlt,
    bestClimbKph: formationClimbKph,
    climbRateMps: referenceType.climbRateMps,
    estimatedTimeSec,
    estimatedDistanceM: dist(startPt, climbPt)
  };

  if (template.profileKind === "airfield_defense") {
    const runwayEnd = airfieldRunwayEnd(field);
    const departureAxis = dir(field, runwayEnd);
    const rallyCenter = clampToMap(
      add(runwayEnd, scale(departureAxis, 2600)),
      mapSize.x,
      mapSize.z
    );
    const rallyCross = perp(departureAxis);
    const rallyRadiusM = 2100;
    [
      add(rallyCenter, scale(departureAxis, rallyRadiusM)),
      add(rallyCenter, scale(rallyCross, rallyRadiusM)),
      add(rallyCenter, scale(departureAxis, -rallyRadiusM)),
      add(rallyCenter, scale(rallyCross, -rallyRadiusM))
    ].forEach((point, index) => {
      wps.push({
        ...clampToMap(point, mapSize.x, mapSize.z),
        altM: Math.max(650, Math.min(transitAlt, actionAlt)),
        speedKph: Math.round(cruiseKph * 0.82),
        action: "hold",
        label: `Airfield rally hold ${String.fromCharCode(65 + index)}`
      });
    });
  }

  const ingress = clampToMap(
    add(
      lerp(field, target, rng.range(0.58, 0.73)),
      scale(away, corridorSide * corridorOffsetM)
    ),
    mapSize.x,
    mapSize.z
  );
  wps.push({ ...ingress, altM: transitAlt, speedKph: cruiseKph, action: "ingress", label: "Ingress point" });

  if (template.targetKind === "ferry") {
    const runwayRad = (landingField.heading * Math.PI) / 180;
    const approach = clampToMap({
      x: landingField.x - Math.cos(runwayRad) * 4500,
      z: landingField.z - Math.sin(runwayRad) * 4500
    }, mapSize.x, mapSize.z);
    wps.push({
      ...approach,
      altM: landingField.y + Math.max(550, Math.min(900, Math.round(transitAlt * 0.4))),
      speedKph: Math.round(cruiseKph * 0.75),
      action: "target",
      label: `Approach ${landingField.name}`
    });
    wps.push({
      x: landingField.x,
      z: landingField.z,
      altM: landingField.y,
      speedKph: Math.round(cruiseKph * 0.7),
      action: "land",
      label: `Land at ${landingField.name}`
    });
    return { waypoints: wps, climbPlan };
  }

  if (template.targetKind === "patrol_zone" || template.targetKind === "front_sector") {
    const nearestFront = distToPolyline(target, front);
    const patrolAxis = dir(front[nearestFront.seg], front[nearestFront.seg + 1]);
    let friendlyDepthAxis = perp(patrolAxis);
    const depthSign = side === "axis" ? axisDepthSignZ : -axisDepthSignZ;
    if (Math.sign(friendlyDepthAxis.z || depthSign) !== Math.sign(depthSign)) {
      friendlyDepthAxis = scale(friendlyDepthAxis, -1);
    }
    const halfLengthM = Math.min(18_000, Math.max(11_000, (8 * lengthFactor + rng.range(4, 7)) * 1000));
    const halfWidthM = rng.range(2400, 3400);
    const patrolCenter = clampToMap(
      add(nearestFront.pt, scale(friendlyDepthAxis, rng.range(4800, 7200))),
      mapSize.x,
      mapSize.z
    );
    const patrolCross = friendlyDepthAxis;
    const corners = [
      add(patrolCenter, add(scale(patrolAxis, halfLengthM), scale(patrolCross, halfWidthM))),
      add(patrolCenter, add(scale(patrolAxis, -halfLengthM), scale(patrolCross, halfWidthM))),
      add(patrolCenter, add(scale(patrolAxis, -halfLengthM), scale(patrolCross, -halfWidthM))),
      add(patrolCenter, add(scale(patrolAxis, halfLengthM), scale(patrolCross, -halfWidthM)))
    ].map((point) => clampToMap(point, mapSize.x, mapSize.z));
    const nearestCorner = corners
      .map((point, index) => ({ index, distance: dist(ingress, point) }))
      .sort((a, b) => a.distance - b.distance)[0].index;
    const patrolDirection = corridorSide > 0 ? 1 : -1;
    const patrolPoints = Array.from({ length: corners.length }, (_, index) =>
      corners[(nearestCorner + patrolDirection * index + corners.length * 2) % corners.length]
    );
    patrolPoints.forEach((point, index) => {
      wps.push({
        ...point,
        altM: transitAlt,
        speedKph: cruiseKph,
        action: "patrol",
        label: `Patrol leg ${String.fromCharCode(65 + index)}`
      });
    });
  } else {
    const attackAlt = template.payloadKind === "bombs" && template.id.includes("dive") ? Math.min(actionAlt, 2500)
      : template.payloadKind === "camera" ? actionAlt
      : template.payloadKind === "bombs" ? actionAlt
      : Math.min(actionAlt, 1200);
    wps.push({ ...target, altM: Math.max(400, attackAlt), speedKph: cruiseKph, action: "target", label: "Objective" });
  }

  const missionExit = wps[wps.length - 1];
  const toLanding = dir(missionExit, landingField);
  const returnLateral = perp(toLanding);
  const egress = clampToMap(
    add(
      lerp(missionExit, landingField, rng.range(0.18, 0.28)),
      scale(returnLateral, corridorSide * corridorOffsetM * 0.8)
    ),
    mapSize.x,
    mapSize.z
  );
  wps.push({
    ...egress,
    altM: Math.max(400, Math.min(weatherLimit, Math.round(transitAlt * 0.75))),
    speedKph: cruiseKph,
    action: "egress",
    label: "Egress"
  });
  const returnCorridor = clampToMap(
    add(
      lerp(missionExit, landingField, rng.range(0.62, 0.76)),
      scale(returnLateral, corridorSide * corridorOffsetM * 0.35)
    ),
    mapSize.x,
    mapSize.z
  );
  wps.push({
    ...returnCorridor,
    altM: Math.max(400, Math.min(weatherLimit, Math.round(transitAlt * 0.6))),
    speedKph: cruiseKph,
    action: "egress",
    label: "Return corridor"
  });
  const runwayRad = (landingField.heading * Math.PI) / 180;
  const approach = clampToMap({
    x: landingField.x - Math.cos(runwayRad) * 4500,
    z: landingField.z - Math.sin(runwayRad) * 4500
  }, mapSize.x, mapSize.z);
  wps.push({
    ...approach,
    altM: landingField.y + Math.max(550, Math.min(900, Math.round(transitAlt * 0.35))),
    speedKph: Math.round(cruiseKph * 0.72),
    action: "egress",
    label: `Approach ${landingField.name}`
  });
  wps.push({
    x: landingField.x,
    z: landingField.z,
    altM: landingField.y,
    speedKph: Math.round(cruiseKph * 0.65),
    action: "land",
    label: `Land at ${landingField.name}`
  });
  return { waypoints: wps, climbPlan };
}

interface CompositionSlot {
  kind: VehicleType["kind"];
  forwardM: number;
  rightM: number;
  headingOffset?: number;
}

function compositionFor(kind: string): CompositionSlot[] {
  switch (kind) {
    case "artillery":
      return [
        { kind: "artillery", forwardM: -250, rightM: -85 },
        { kind: "artillery", forwardM: -150, rightM: 85 },
        { kind: "artillery", forwardM: -50, rightM: -85 },
        { kind: "artillery", forwardM: 50, rightM: 85 },
        { kind: "artillery", forwardM: 150, rightM: -85 },
        { kind: "artillery", forwardM: 250, rightM: 85 },
        { kind: "truck", forwardM: -280, rightM: 210, headingOffset: 90 },
        { kind: "truck", forwardM: -80, rightM: 220, headingOffset: 90 },
        { kind: "truck", forwardM: 120, rightM: 220, headingOffset: 90 },
        { kind: "truck", forwardM: 300, rightM: 205, headingOffset: 90 }
      ];
    case "convoy":
      return [-540, -420, -300, -180, -60, 60, 180, 300, 420, 540].map((forwardM) => ({
        kind: "truck" as const, forwardM, rightM: 0
      }));
    case "ground_units":
      return [
        { kind: "armor", forwardM: -280, rightM: -100 },
        { kind: "armor", forwardM: -170, rightM: 100 },
        { kind: "armor", forwardM: -60, rightM: -100 },
        { kind: "armor", forwardM: 60, rightM: 100 },
        { kind: "armor", forwardM: 180, rightM: -100 },
        { kind: "armor", forwardM: 290, rightM: 100 },
        { kind: "truck", forwardM: -250, rightM: 220 },
        { kind: "truck", forwardM: -50, rightM: 230 },
        { kind: "truck", forwardM: 150, rightM: 230 },
        { kind: "truck", forwardM: 320, rightM: 210 }
      ];
    case "rail":
      return [
        { kind: "train", forwardM: 0, rightM: 0 },
        { kind: "truck", forwardM: -300, rightM: 120, headingOffset: 90 },
        { kind: "truck", forwardM: -150, rightM: 135, headingOffset: 90 },
        { kind: "truck", forwardM: 0, rightM: 145, headingOffset: 90 },
        { kind: "truck", forwardM: 150, rightM: 135, headingOffset: 90 },
        { kind: "truck", forwardM: 300, rightM: 120, headingOffset: 90 }
      ];
    case "airfield":
      return [
        { kind: "truck", forwardM: -560, rightM: 450, headingOffset: 90 },
        { kind: "truck", forwardM: -400, rightM: 520, headingOffset: 90 },
        { kind: "truck", forwardM: -230, rightM: 470, headingOffset: 90 },
        { kind: "truck", forwardM: -60, rightM: 540, headingOffset: 90 },
        { kind: "truck", forwardM: 110, rightM: 470, headingOffset: 90 },
        { kind: "truck", forwardM: 280, rightM: 540, headingOffset: 90 },
        { kind: "truck", forwardM: 450, rightM: 470, headingOffset: 90 },
        { kind: "truck", forwardM: 610, rightM: 520, headingOffset: 90 }
      ];
    case "bridge":
      return [-560, -440, -320, -200, 200, 320, 440, 560].map((forwardM) => ({
        kind: "truck" as const, forwardM, rightM: 20
      }));
    case "shipping":
      return [-440, -220, 0, 220, 440].map((forwardM) => ({
        kind: "ship" as const, forwardM, rightM: 0
      }));
    default:
      return [];
  }
}

function offsetAlongHeading(center: Pt, headingDeg: number, forwardM: number, rightM: number): Pt {
  const radians = (headingDeg * Math.PI) / 180;
  return {
    x: center.x + Math.cos(radians) * forwardM - Math.sin(radians) * rightM,
    z: center.z + Math.sin(radians) * forwardM + Math.cos(radians) * rightM
  };
}

function oppositeSide(side: Side): Side {
  return side === "allied" ? "axis" : "allied";
}

function nearestTerrainElevation(world: World, mapId: string, point: Pt): number {
  const anchors = [
    ...world.ds.strategicLocations.filter((site) => site.mapId === mapId),
    ...world.ds.airfields.filter((field) => field.mapId === mapId)
  ];
  if (!anchors.length) return 0;
  return anchors.reduce((nearest, candidate) =>
    dist(candidate, point) < dist(nearest, point) ? candidate : nearest
  ).y;
}

function headingBetween(a: Pt, b: Pt): number {
  const radians = Math.atan2(b.z - a.z, b.x - a.x);
  return (radians * 180 / Math.PI + 360) % 360;
}

interface TerrainAnchor extends Pt {
  id: string;
  name: string;
  y: number;
  heading: number;
}

const AMBIENT_ROUTE_CORRIDOR_M = 6500;
const FRIENDLY_AIRFIELD_SAFETY_M = 6500;
const AMBIENT_ACTIVITY_SPACING_M = 10000;

function terrainAnchors(world: World, mapId: string): TerrainAnchor[] {
  const sites = world.ds.strategicLocations
    .filter((site) => site.mapId === mapId)
    .map((site) => ({
      id: site.id,
      name: site.name,
      x: site.x,
      y: site.y,
      z: site.z,
      heading: site.heading
    }));
  const fields = world.ds.airfields
    .filter((candidate) => candidate.mapId === mapId)
    .map((candidate) => ({
      id: candidate.id,
      name: candidate.name,
      x: candidate.x,
      y: candidate.y,
      z: candidate.z,
      heading: candidate.heading
    }));
  return [...sites, ...fields];
}

function buildAssaultObjectivePockets(
  world: World,
  mapId: string,
  date: string,
  front: Pt[],
  primaryTarget: Pt,
  attackingSide: Side,
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): {
  pockets: NonNullable<MissionPlan["objectivePockets"]>;
  objects: GroundObjectPlan[];
} {
  const map = world.map(mapId);
  const defendingSide = oppositeSide(attackingSide);
  const fields = world.ds.airfields.filter((field) => field.mapId === mapId);
  const elevationAnchors = world.ds.strategicLocations.filter((site) => site.mapId === mapId);
  const anchored = elevationAnchors
    .map((site) => {
      const nearest = distToPolyline(site, front);
      return {
        x: site.x,
        y: site.y,
        z: site.z,
        heading: headingBetween(site, nearest.pt),
        score: dist(site, primaryTarget),
        frontDistanceM: nearest.d
      };
    })
    .filter((candidate) =>
      candidate.frontDistanceM <= 5500 &&
      depthForSide(candidate, defendingSide, front, map.axisDepthSignZ) >= -1000
    )
    .filter((candidate) => fields.every((field) =>
      dist(candidate, field) >= FRIENDLY_AIRFIELD_SAFETY_M &&
      clearsAirfieldMovement(field, candidate, 500, 300)
    ))
    .sort((a, b) => a.score - b.score);
  const sampled = Array.from({ length: 48 }, (_, index) => {
    const along = pointAlong(front, (index + 0.5) / 48);
    const frontAxis = dir(front[along.seg], front[Math.min(along.seg + 1, front.length - 1)]);
    let enemyNormal = perp(frontAxis);
    const enemyDepthSign = defendingSide === "axis"
      ? map.axisDepthSignZ
      : -map.axisDepthSignZ;
    if (Math.sign(enemyNormal.z || enemyDepthSign) !== Math.sign(enemyDepthSign)) {
      enemyNormal = scale(enemyNormal, -1);
    }
    const center = clampToMap(
      add(along.pt, scale(enemyNormal, 2200 + (index % 4) * 350)),
      map.sizeX,
      map.sizeZ
    );
    const elevation = elevationAnchors.length
      ? elevationAnchors.reduce((best, candidate) =>
          dist(candidate, center) < dist(best, center) ? candidate : best
        ).y
      : 0;
    return {
      ...center,
      y: elevation,
      heading: headingBetween(center, along.pt),
      score: dist(center, primaryTarget)
    };
  })
    .filter((candidate) => fields.every((field) =>
      dist(candidate, field) >= FRIENDLY_AIRFIELD_SAFETY_M &&
      clearsAirfieldMovement(field, candidate, 500, 300)
    ))
    .sort((a, b) => a.score - b.score);

  const centers: Array<typeof sampled[number]> = [];
  for (const candidate of [...anchored, ...sampled]) {
    if (centers.every((center) => dist(center, candidate) >= 5000)) {
      centers.push(candidate);
      if (centers.length === 3) break;
    }
  }
  if (centers.length < 2) {
    throw new Error("The live front has no terrain-cleared space for multiple assault pockets.");
  }

  const pools = new Map<VehicleType["kind"], VehicleType[]>();
  for (const kind of ["armor", "artillery", "truck"] as const) {
    pools.set(kind, eligibleMissionVehicles(world, {
      mapId,
      date,
      side: defendingSide,
      kind,
      ownedPacks
    }));
  }
  const slots: CompositionSlot[] = [
    { kind: "armor", forwardM: -280, rightM: -170 },
    { kind: "armor", forwardM: -80, rightM: 150 },
    { kind: "armor", forwardM: 130, rightM: -140 },
    { kind: "armor", forwardM: 310, rightM: 170 },
    { kind: "artillery", forwardM: -230, rightM: 360 },
    { kind: "artillery", forwardM: 190, rightM: 350 },
    { kind: "truck", forwardM: -340, rightM: -370 },
    { kind: "truck", forwardM: -110, rightM: -390 },
    { kind: "truck", forwardM: 120, rightM: -380 },
    { kind: "truck", forwardM: 350, rightM: -350 }
  ];
  const objects: GroundObjectPlan[] = [];
  const pockets = centers.map((center, pocketIndex) => {
    const id = `assault-pocket-${pocketIndex + 1}`;
    const pocketObjects: GroundObjectPlan[] = [];
    for (const slot of slots) {
      const pool = pools.get(slot.kind) ?? [];
      if (!pool.length) continue;
      const position = clampToMap(
        offsetAlongHeading(center, center.heading, slot.forwardM, slot.rightM),
        map.sizeX,
        map.sizeZ
      );
      if (!fields.every((field) =>
        dist(position, field) >= FRIENDLY_AIRFIELD_SAFETY_M &&
        clearsAirfieldMovement(field, position, 500, 300)
      )) continue;
      pocketObjects.push({
        vehicleTypeId: rng.pick(pool).id,
        x: position.x,
        y: center.y,
        z: position.z,
        headingDeg: center.heading,
        side: defendingSide,
        role: "target",
        objectivePocketId: id
      });
    }
    objects.push(...pocketObjects);
    return {
      id,
      label: `Assault pocket ${pocketIndex + 1}`,
      x: center.x,
      y: center.y,
      z: center.z,
      targetCount: pocketObjects.length,
      killThreshold: Math.max(1, Math.ceil(pocketObjects.length * 0.6))
    };
  });
  return { pockets, objects };
}

function pickAmbientAnchor(
  world: World,
  mapId: string,
  route: Pt[],
  front: Pt[],
  primaryTarget: Pt,
  options: {
    friendlySide: Side;
    protectedPoints: Pt[];
    preferTown: boolean;
    maxRouteDistanceM?: number;
    maxFrontDistanceM?: number;
    excludedPoints?: Pt[];
    minSpacingM?: number;
  },
  rng: Rng
): TerrainAnchor | undefined {
  const map = world.map(mapId);
  const friendlyFields = world.ds.airfields.filter((candidate) =>
    candidate.mapId === mapId && candidate.side === options.friendlySide
  );
  const ranked = terrainAnchors(world, mapId)
    .map((anchor) => {
      const routeDistance = distToPolyline(anchor, route).d;
      const frontDistance = distToPolyline(anchor, front).d;
      const targetPenalty = dist(anchor, primaryTarget) < 9000 ? 18000 : 0;
      const townDistance = options.preferTown && map.towns.length
        ? Math.min(...map.towns.map((town) => dist(anchor, town)))
        : 0;
      return {
        anchor,
        routeDistance,
        frontDistance,
        score: routeDistance + frontDistance * 0.45 + townDistance * 0.65 + targetPenalty
      };
    })
    .filter((candidate) =>
      candidate.routeDistance <= (options.maxRouteDistanceM ?? AMBIENT_ROUTE_CORRIDOR_M)
    )
    .filter((candidate) =>
      candidate.frontDistance <= (options.maxFrontDistanceM ?? Number.POSITIVE_INFINITY)
    )
    .filter((candidate) =>
      options.protectedPoints.every((point) => dist(candidate.anchor, point) >= FRIENDLY_AIRFIELD_SAFETY_M)
    )
    .filter((candidate) =>
      friendlyFields.every((field) => dist(candidate.anchor, field) >= FRIENDLY_AIRFIELD_SAFETY_M)
    )
    .filter((candidate) =>
      (options.excludedPoints ?? []).every((point) =>
        dist(candidate.anchor, point) >= (options.minSpacingM ?? AMBIENT_ACTIVITY_SPACING_M)
      )
    )
    .sort((a, b) => a.score - b.score);
  if (!ranked.length) return undefined;
  return rng.pick(ranked.slice(0, Math.min(6, ranked.length))).anchor;
}

function preferredVehicle(
  world: World,
  side: Side,
  kind: VehicleType["kind"],
  mapId: string,
  date: string,
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): VehicleType | undefined {
  const candidates = eligibleMissionVehicles(world, { side, kind, mapId, date, ownedPacks });
  if (!candidates.length) return undefined;
  if (kind !== "aaa") return rng.pick(candidates);

  const tracerIds = side === "allied"
    ? [
        ...theaterProfileForMap(world.map(mapId)).aaa.allied.light,
        ...theaterProfileForMap(world.map(mapId)).aaa.allied.medium,
        ...theaterProfileForMap(world.map(mapId)).aaa.allied.heavy
      ]
    : [
        ...theaterProfileForMap(world.map(mapId)).aaa.axis.light,
        ...theaterProfileForMap(world.map(mapId)).aaa.axis.medium,
        ...theaterProfileForMap(world.map(mapId)).aaa.axis.heavy
      ];
  const weighted = candidates.flatMap((candidate) =>
    tracerIds.includes(candidate.id) ? [candidate, candidate] : [candidate]
  );
  return rng.pick(weighted);
}

function addAmbientGroundBattle(
  world: World,
  mapId: string,
  date: string,
  route: Pt[],
  front: Pt[],
  primaryTarget: Pt,
  friendlySide: Side,
  protectedPoints: Pt[],
  excludedPoints: Pt[],
  groundObjects: GroundObjectPlan[],
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): TerrainAnchor | undefined {
  const map = world.map(mapId);
  const anchor = pickAmbientAnchor(
    world,
    mapId,
    route,
    front,
    primaryTarget,
    {
      friendlySide,
      protectedPoints,
      preferTown: true,
      maxFrontDistanceM: 18000,
      excludedPoints,
      minSpacingM: AMBIENT_ACTIVITY_SPACING_M
    },
    rng
  );
  if (!anchor) return undefined;

  const nearest = distToPolyline(anchor, front);
  const a = front[nearest.seg];
  const b = front[Math.min(nearest.seg + 1, front.length - 1)];
  let axisNormal = perp(dir(a, b));
  if (Math.sign(axisNormal.z || 1) !== Math.sign(map.axisDepthSignZ)) {
    axisNormal = scale(axisNormal, -1);
  }

  const axisCenter = clampToMap(add(anchor, scale(axisNormal, 320)), map.sizeX, map.sizeZ);
  const alliedCenter = clampToMap(add(anchor, scale(axisNormal, -320)), map.sizeX, map.sizeZ);
  const engagementId = `ambient-ground-${anchor.id}`;
  const sides: Array<{ side: Side; center: Pt; opposingCenter: Pt }> = [
    { side: "allied", center: alliedCenter, opposingCenter: axisCenter },
    { side: "axis", center: axisCenter, opposingCenter: alliedCenter }
  ];

  for (const group of sides) {
    const heading = headingBetween(group.center, group.opposingCenter);
    const slots: Array<{ kind: VehicleType["kind"]; forwardM: number; rightM: number }> = [
      { kind: "aaa", forwardM: 20, rightM: -70 },
      { kind: "aaa", forwardM: 20, rightM: 70 },
      { kind: "armor", forwardM: -80, rightM: 0 }
    ];
    for (const slot of slots) {
      const vehicle = preferredVehicle(world, group.side, slot.kind, mapId, date, ownedPacks, rng)
        ?? preferredVehicle(world, group.side, "artillery", mapId, date, ownedPacks, rng);
      if (!vehicle) continue;
      const position = clampToMap(
        offsetAlongHeading(group.center, heading, slot.forwardM, slot.rightM),
        map.sizeX,
        map.sizeZ
      );
      groundObjects.push({
        vehicleTypeId: vehicle.id,
        x: position.x,
        y: anchor.y,
        z: position.z,
        headingDeg: heading,
        side: group.side,
        role: "ambient_combat",
        engagementId
      });
    }

    const frontlineAaaIds = group.side === "allied"
      ? ["us_m16", "us_bofors", "mg_61k", "zis5_52k"]
      : ["axis_mobelwagen", "flak37", "flak38"];
    const frontlineAaaPool = eligibleMissionVehicles(world, {
      side: group.side,
      kind: "aaa",
      mapId,
      date,
      ownedPacks
    });
    const weightedAaa = frontlineAaaPool.flatMap((candidate) =>
      frontlineAaaIds.includes(candidate.id) ? [candidate, candidate] : [candidate]
    );
    const frontlineAaa = weightedAaa.length ? rng.pick(weightedAaa) : undefined;
    if (frontlineAaa) {
      const position = clampToMap(
        offsetAlongHeading(group.center, heading, -520, 230),
        map.sizeX,
        map.sizeZ
      );
      groundObjects.push({
        vehicleTypeId: frontlineAaa.id,
        x: position.x,
        y: anchor.y,
        z: position.z,
        headingDeg: heading,
        side: group.side,
        role: "frontline_aaa",
        activityId: engagementId
      });
    }
  }

  return anchor;
}

function buildAmbientEffects(
  world: World,
  mapId: string,
  route: Pt[],
  front: Pt[],
  primaryTarget: Pt,
  friendlySide: Side,
  protectedPoints: Pt[],
  battleAnchors: TerrainAnchor[],
  desiredClusters: number,
  rng: Rng
): AmbientEffectPlan[] {
  const map = world.map(mapId);
  const anchors = [...battleAnchors];
  while (anchors.length < desiredClusters) {
    const anchor = pickAmbientAnchor(
      world,
      mapId,
      route,
      front,
      primaryTarget,
      {
        friendlySide,
        protectedPoints,
        preferTown: true,
        maxFrontDistanceM: 14000,
        excludedPoints: anchors,
        minSpacingM: 6000
      },
      rng
    );
    if (!anchor) break;
    anchors.push(anchor);
  }
  while (anchors.length < desiredClusters) {
    const anchor = pickAmbientAnchor(
      world,
      mapId,
      route,
      front,
      primaryTarget,
      {
        friendlySide,
        protectedPoints,
        preferTown: true,
        maxRouteDistanceM: 10500,
        maxFrontDistanceM: 18000,
        excludedPoints: anchors,
        minSpacingM: 3500
      },
      rng
    );
    if (!anchor) break;
    anchors.push(anchor);
  }
  while (anchors.length < desiredClusters) {
    const anchor = pickAmbientAnchor(
      world,
      mapId,
      route,
      front,
      primaryTarget,
      {
        friendlySide,
        protectedPoints,
        preferTown: false,
        maxRouteDistanceM: 10500,
        maxFrontDistanceM: 18000,
        excludedPoints: anchors,
        minSpacingM: 1200
      },
      rng
    );
    if (!anchor) break;
    anchors.push(anchor);
  }

  return anchors.flatMap((anchor, anchorIndex) => {
    const nearestTown = map.towns.length
      ? map.towns.reduce((best, town) => dist(anchor, town) < dist(anchor, best) ? town : best)
      : null;
    const label = nearestTown
      ? `Front-line battle damage near ${nearestTown.name}`
      : `Front-line battle damage near ${anchor.name}`;
    const heading = anchor.heading || rng.int(0, 359);
    const offsets = [
      { kind: "village_smoke" as const, forwardM: 0, rightM: 0, delay: 4 + anchorIndex * 2 },
      { kind: "small_fire" as const, forwardM: 45, rightM: 35, delay: 6 + anchorIndex * 2 },
      ...(anchorIndex % 2 === 0
        ? [{ kind: "small_fire" as const, forwardM: -55, rightM: -30, delay: 8 + anchorIndex * 2 }]
        : [])
    ];
    return offsets.map((offset) => {
      const position = clampToMap(
        offsetAlongHeading(anchor, heading, offset.forwardM, offset.rightM),
        map.sizeX,
        map.sizeZ
      );
      return {
        kind: offset.kind,
        label,
        x: position.x,
        y: anchor.y,
        z: position.z,
        startDelaySec: offset.delay
      };
    });
  });
}

function convoyVehicle(
  world: World,
  side: Side,
  kind: VehicleType["kind"],
  mapId: string,
  date: string,
  ownedPacks: readonly string[] | undefined,
  preferredIds: readonly string[],
  rng: Rng,
  allowFallback = true
): VehicleType | undefined {
  const candidates = eligibleMissionVehicles(world, { side, kind, mapId, date, ownedPacks });
  const preferred = candidates.filter((candidate) => preferredIds.includes(candidate.id));
  const pool = allowFallback
    ? candidates.flatMap((candidate) =>
        preferredIds.includes(candidate.id) ? [candidate, candidate, candidate] : [candidate]
      )
    : preferred;
  return pool.length ? rng.pick(pool) : undefined;
}

function ambientConvoyComposition(
  world: World,
  mapId: string,
  date: string,
  side: Side,
  category: AmbientConvoyCategory,
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): { vehicleTypeIds: string[]; speed: number; spacingM: number } | undefined {
  const preferences = theaterProfileForMap(world.map(mapId)).convoy[side];
  const truckIds = preferences.trucks;
  const armorIds = preferences.armor;
  const mobileAaaIds = preferences.mobileAaa;
  const truck = convoyVehicle(world, side, "truck", mapId, date, ownedPacks, truckIds, rng);
  const mobileAaa = convoyVehicle(
    world,
    side,
    "aaa",
    mapId,
    date,
    ownedPacks,
    mobileAaaIds,
    rng,
    false
  );
  if (!truck) return undefined;

  if (category === "supply_logistics") {
    const trucks = Array.from({ length: rng.int(5, 7) }, () => truck.id);
    if (mobileAaa) trucks.splice(Math.min(3, trucks.length), 0, mobileAaa.id);
    return { vehicleTypeIds: trucks, speed: 10, spacingM: 18 };
  }

  if (category === "personnel") {
    const transports = Array.from({ length: rng.int(4, 6) }, () => truck.id);
    if (mobileAaa) transports.splice(Math.min(2, transports.length), 0, mobileAaa.id);
    return { vehicleTypeIds: transports, speed: 12, spacingM: 20 };
  }

  const armor = convoyVehicle(world, side, "armor", mapId, date, ownedPacks, armorIds, rng);
  if (!armor) return undefined;
  const armoredColumn = [
    truck.id,
    ...Array.from({ length: rng.int(5, 7) }, () => armor.id)
  ];
  if (mobileAaa) armoredColumn.push(mobileAaa.id);
  return { vehicleTypeIds: armoredColumn, speed: 8, spacingM: 28 };
}

function addAmbientConvoys(
  world: World,
  mapId: string,
  date: string,
  route: Pt[],
  front: Pt[],
  primaryTarget: Pt,
  protectedPoints: Pt[],
  enemyDensity: number,
  groundObjects: GroundObjectPlan[],
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): void {
  const map = world.map(mapId);
  const airfields = world.ds.airfields.filter((field) => field.mapId === mapId);
  const candidates = world.strategicLocations(mapId, "convoy")
    .map((anchor) => ({
      anchor,
      routeDistance: distToPolyline(anchor, route).d,
      frontDistance: distToPolyline(anchor, front).d
    }))
    .filter((candidate) => candidate.routeDistance <= 10500)
    .filter((candidate) => dist(candidate.anchor, primaryTarget) >= 9000)
    .filter((candidate) => protectedPoints.every((point) => dist(candidate.anchor, point) >= 7500))
    .filter((candidate) => airfields.every((field) => dist(candidate.anchor, field) >= 5500))
    .sort((a, b) =>
      (a.routeDistance + a.frontDistance * 0.15) - (b.routeDistance + b.frontDistance * 0.15)
    );
  const desiredCount = ambientConvoyCount(enemyDensity);
  const selected: typeof candidates = [];
  for (const candidate of rng.shuffle(candidates.slice(0, Math.min(12, candidates.length)))) {
    if (selected.every((chosen) => dist(candidate.anchor, chosen.anchor) >= 9000)) {
      selected.push(candidate);
    }
    if (selected.length >= desiredCount) break;
  }

  const categories: AmbientConvoyCategory[] = [
    "armored_detachment",
    ...rng.shuffle<AmbientConvoyCategory>(["supply_logistics", "personnel"])
  ];

  selected.forEach(({ anchor }, convoyNumber) => {
    const side: Side = depthForSide(anchor, "axis", front, map.axisDepthSignZ) >= 0
      ? "axis"
      : "allied";
    const category = categories[convoyNumber % categories.length];
    const composition = ambientConvoyComposition(
      world,
      mapId,
      date,
      side,
      category,
      ownedPacks,
      rng.fork(`composition-${convoyNumber}`)
    );
    if (!composition) return;

    const heading = (anchor.heading + (rng.chance(0.5) ? 0 : 180)) % 360;
    const destinationCenter = clampToMap(
      offsetAlongHeading(anchor, heading, rng.range(3000, 4800), 0),
      map.sizeX,
      map.sizeZ
    );
    const convoyId = `ambient-${category}-${anchor.id}-${convoyNumber + 1}`;
    composition.vehicleTypeIds.forEach((vehicleTypeId, vehicleNumber) => {
      const lineOffsetM = -110 - vehicleNumber * composition.spacingM;
      const position = clampToMap(
        offsetAlongHeading(anchor, heading, lineOffsetM, 0),
        map.sizeX,
        map.sizeZ
      );
      const destination = clampToMap(
        offsetAlongHeading(destinationCenter, heading, lineOffsetM, 0),
        map.sizeX,
        map.sizeZ
      );
      groundObjects.push({
        vehicleTypeId,
        x: position.x,
        y: anchor.y,
        z: position.z,
        headingDeg: heading,
        side,
        role: "ambient_convoy",
        movement: {
          convoyId,
          category,
          destination: { x: destination.x, y: anchor.y, z: destination.z },
          speed: composition.speed,
          formationPosition: vehicleNumber
        }
      });
    });
  });
}

function airfieldDefenseLayers(
  world: World,
  side: Side,
  mapId: string,
  date: string,
  ownedPacks: readonly string[] | undefined
): { light: VehicleType[]; medium: VehicleType[]; heavy: VehicleType[] } {
  const available = eligibleMissionVehicles(world, {
    side,
    kind: "aaa",
    mapId,
    date,
    ownedPacks
  });
  const ids = theaterProfileForMap(world.map(mapId)).aaa[side];
  const select = (preferredIds: readonly string[]) =>
    available.filter((candidate) => preferredIds.includes(candidate.id));
  return {
    light: select(ids.light),
    medium: select(ids.medium),
    heavy: select(ids.heavy)
  };
}

function addAirfieldDefenses(
  world: World,
  mapId: string,
  date: string,
  populations: AirfieldPopulationPlan[],
  groundObjects: GroundObjectPlan[],
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): void {
  const map = world.map(mapId);

  for (const population of populations) {
    const aaaPool = eligibleMissionVehicles(world, {
      side: population.side,
      kind: "aaa",
      mapId,
      date,
      ownedPacks
    });
    if (!aaaPool.length) continue;
    const field = world.airfield(population.airfieldId);
    const fieldRng = rng.fork(population.airfieldId);
    const layers = airfieldDefenseLayers(world, population.side, mapId, date, ownedPacks);
    const light = layers.light.length ? layers.light : aaaPool;
    const medium = layers.medium.length ? layers.medium : light;
    const heavy = layers.heavy.length ? layers.heavy : medium;
    const layerPattern = [light, medium, light, heavy];
    const sites = buildApproachDefenseSites(
      field,
      population.approachAaaPairs,
      { x: map.sizeX, z: map.sizeZ }
    );
    population.approachAaaPairs = Math.floor(sites.length / 2);

    sites.forEach((position, index) => {
      const layer = layerPattern[index % layerPattern.length];
      groundObjects.push({
        vehicleTypeId: fieldRng.pick(layer).id,
        x: position.x,
        y: field.y,
        z: position.z,
        headingDeg: (field.heading + 180) % 360,
        side: population.side,
        role: "airfield_defense",
        defenseId: field.id
      });
    });
  }
}

const MIN_AMBIENT_ALTITUDE_M = 650;

function activityAltitude(
  weather: WeatherRoll,
  desiredRangeM: [number, number],
  rng: Rng
): number {
  const [requestedLow, requestedHigh] = desiredRangeM;
  const underCloudHigh = weather.ceilingM - 250;
  let low: number;
  let high: number;

  if (underCloudHigh >= MIN_AMBIENT_ALTITUDE_M + 250) {
    high = Math.max(
      MIN_AMBIENT_ALTITUDE_M,
      Math.min(requestedHigh, underCloudHigh)
    );
    low = Math.max(
      MIN_AMBIENT_ALTITUDE_M,
      Math.min(requestedLow, high - 200)
    );
  } else {
    const aboveCloudLow = weather.ceilingM + weather.entry.cloudHeight + 250;
    low = Math.max(MIN_AMBIENT_ALTITUDE_M, requestedLow, aboveCloudLow);
    high = Math.max(requestedHigh, low + 300);
  }

  return Math.round(rng.range(low, high) / 50) * 50;
}

function pickPatrolStation(
  front: Pt[],
  route: Pt[],
  primaryTarget: Pt,
  side: Side,
  axisDepthSignZ: number,
  mapSize: { x: number; z: number },
  rng: Rng,
  existingCenters: Pt[] = []
): { center: Pt; axis: Pt } {
  const depthSign = side === "axis" ? axisDepthSignZ : -axisDepthSignZ;
  const candidates = Array.from({ length: 24 }, () => {
    const sampled = pointAlong(front, rng.float());
    const axis = dir(front[sampled.seg], front[sampled.seg + 1]);
    let depthAxis = perp(axis);
    if (Math.sign(depthAxis.z || depthSign) !== Math.sign(depthSign)) {
      depthAxis = scale(depthAxis, -1);
    }
    const center = clampToMap(
      add(sampled.pt, scale(depthAxis, rng.range(2500, 7000))),
      mapSize.x,
      mapSize.z
    );
    const targetPenalty = dist(center, primaryTarget) < 12000 ? 22000 : 0;
    const separationPenalty = existingCenters.reduce((penalty, existing) => {
      const separation = dist(center, existing);
      return penalty + (separation < 16_000 ? 45_000 + (16_000 - separation) * 3 : 0);
    }, 0);
    return {
      center,
      axis,
      score: distToPolyline(center, route).d + targetPenalty + separationPenalty
    };
  }).sort((a, b) => a.score - b.score);
  const selected = rng.pick(candidates.slice(0, 4));
  return { center: selected.center, axis: selected.axis };
}

function aiRecoveryPoints(
  field: Airfield,
  cruiseKph: number,
  transitAltitudeM: number,
  mapSize: { x: number; z: number }
): [
  { x: number; z: number; altM: number; speedKph: number },
  { x: number; z: number; altM: number; speedKph: number }
] {
  const runwayRad = (field.heading * Math.PI) / 180;
  const approach = clampToMap({
    x: field.x - Math.cos(runwayRad) * 4500,
    z: field.z - Math.sin(runwayRad) * 4500
  }, mapSize.x, mapSize.z);
  return [
    {
      ...approach,
      altM: field.y + Math.max(550, Math.min(900, Math.round(transitAltitudeM * 0.35))),
      speedKph: Math.round(cruiseKph * 0.72)
    },
    {
      x: field.x,
      z: field.z,
      altM: field.y,
      speedKph: Math.round(cruiseKph * 0.65)
    }
  ];
}

function buildPatrolFlight(
  world: World,
  squadron: SquadronDef,
  date: string,
  purpose: "friendly_patrol" | "enemy_fighter_sortie" | "enemy_fighter_probe",
  aircraftCount: number,
  typeId: string,
  center: Pt,
  frontAxis: Pt | undefined,
  weather: WeatherRoll,
  mapSize: { x: number; z: number },
  rng: Rng
): AmbientFlightPlan {
  const type = world.aircraftType(typeId);
  const field = world.squadronAirfield(squadron, date);
  const altitude = activityAltitude(weather, [1700, 3300], rng);
  const outbound = dir(field, center);
  const patrolAxis = frontAxis ?? perp(outbound);
  const stagingDistanceM = rng.fork("staging").range(30_000, 45_000);
  const start = clampToMap(
    dist(field, center) > stagingDistanceM + 3000
      ? add(center, scale(outbound, -stagingDistanceM))
      : add(field, scale(outbound, 3000)),
    mapSize.x,
    mapSize.z
  );
  const patrolHalfLengthM = rng.fork("patrol-leg").range(14_000, 18_000);
  const endA = clampToMap(
    add(center, scale(patrolAxis, -patrolHalfLengthM)),
    mapSize.x,
    mapSize.z
  );
  const endB = clampToMap(
    add(center, scale(patrolAxis, patrolHalfLengthM)),
    mapSize.x,
    mapSize.z
  );
  const [ingress, patrolEnd] = dist(start, endA) <= dist(start, endB)
    ? [endA, endB]
    : [endB, endA];
  const recoveryPoints = aiRecoveryPoints(field, type.cruiseKph, altitude, mapSize);
  const payload = type.payloads.find((candidate) => candidate.kind === "guns") ?? type.payloads[0];

  return {
    side: squadron.side,
    purpose,
    squadronId: squadron.id,
    typeId: type.id,
    count: aircraftCount,
    skill: Math.min(1, Math.max(0.2, squadron.quality + rng.range(-0.1, 0.1))),
    payloadId: payload.id,
    startDelaySec: rng.int(35, 150),
    route: [
      { ...start, altM: altitude, speedKph: type.cruiseKph },
      { ...ingress, altM: altitude, speedKph: type.cruiseKph },
      { ...center, altM: altitude, speedKph: type.cruiseKph },
      { ...patrolEnd, altM: altitude, speedKph: type.cruiseKph },
      ...recoveryPoints
    ],
    recovery: {
      airfieldId: field.id,
      guardRouteIndex: 3,
      approachRouteIndex: 4,
      landingRouteIndex: 5,
      guardRadiusM: 10_000
    },
    attack: {
      mode: "air",
      routeIndex: 2,
      x: center.x,
      z: center.z,
      radiusM: 11000,
      durationSec: rng.int(600, 840)
    }
  };
}

function convertToGroundScramble(
  world: World,
  date: string,
  flight: AmbientFlightPlan,
  trigger: "proximity" | "random",
  mapSize: { x: number; z: number },
  rng: Rng
): AmbientFlightPlan {
  const squadron = world.squadron(flight.squadronId);
  const field = world.squadronAirfield(squadron, date);
  const runwayEnd = airfieldRunwayEnd(field);
  const runwayDirection = dir(field, runwayEnd);
  const departure = clampToMap(
    add(runwayEnd, scale(runwayDirection, 2200)),
    mapSize.x,
    mapSize.z
  );
  const cruiseAltitude = flight.route[0].altM;

  return {
    ...flight,
    purpose: "enemy_scramble",
    startDelaySec: trigger === "proximity" ? rng.int(20, 55) : rng.int(150, 480),
    groundStart: {
      airfieldId: field.id,
      trigger,
      triggerRadiusM: trigger === "proximity" ? 18_000 : 0
    },
    route: [
      {
        x: field.x,
        z: field.z,
        altM: field.y,
        speedKph: flight.route[0].speedKph
      },
      {
        ...departure,
        altM: Math.min(cruiseAltitude, 900),
        speedKph: flight.route[0].speedKph
      },
      ...flight.route.slice(1)
    ],
    recovery: flight.recovery
      ? {
          ...flight.recovery,
          guardRouteIndex: flight.recovery.guardRouteIndex + 1,
          approachRouteIndex: flight.recovery.approachRouteIndex + 1,
          landingRouteIndex: flight.recovery.landingRouteIndex + 1
        }
      : undefined,
    attack: {
      ...flight.attack,
      routeIndex: flight.attack.routeIndex + 1
    }
  };
}

function buildBombingRaid(
  world: World,
  squadron: SquadronDef,
  date: string,
  typeId: string,
  purpose: "friendly_bombing_raid" | "enemy_bombing_raid",
  targetField: Pt & { y?: number },
  activityDensity: number,
  weather: WeatherRoll,
  mapSize: { x: number; z: number },
  rng: Rng
): AmbientFlightPlan {
  const type = world.aircraftType(typeId);
  const field = world.squadronAirfield(squadron, date);
  const altitude = activityAltitude(weather, [1500, 2900], rng);
  const outbound = dir(field, targetField);
  const cross = perp(outbound);
  const start = clampToMap(add(field, scale(outbound, 3000)), mapSize.x, mapSize.z);
  const runAngleRad = rng.range(-3, 3) * Math.PI / 180;
  const runDirection = add(
    scale(outbound, Math.cos(runAngleRad)),
    scale(cross, Math.sin(runAngleRad))
  );
  const bombApproach = clampToMap(
    add(targetField, scale(runDirection, -rng.range(15_000, 18_000))),
    mapSize.x,
    mapSize.z
  );
  // Initial point: the last navigation waypoint ~10 km short of the target on
  // the attack axis. Reaching it triggers the AttackArea; the AI flies the
  // terminal run itself, so no closer nav point may cross the bullseye.
  const initialPoint = clampToMap(
    add(targetField, scale(runDirection, -rng.range(9000, 11_000))),
    mapSize.x,
    mapSize.z
  );
  const withdrawalSide = rng.pick([-1, 1]);
  // Lateral egress: break off the attack axis, never through the target.
  const egress = clampToMap(
    add(targetField, add(scale(cross, withdrawalSide * 12_000), scale(runDirection, -3000))),
    mapSize.x,
    mapSize.z
  );
  const withdrawal = clampToMap(
    add(targetField, add(scale(outbound, -10_000), scale(cross, withdrawalSide * 20_000))),
    mapSize.x,
    mapSize.z
  );
  const returnPoint = clampToMap(
    add(field, add(scale(outbound, 12_000), scale(cross, withdrawalSide * 7000))),
    mapSize.x,
    mapSize.z
  );
  const recoveryPoints = aiRecoveryPoints(field, type.cruiseKph, altitude, mapSize);
  const payload = type.payloads.find((candidate) => candidate.kind === "bombs")
    ?? type.payloads.find((candidate) => candidate.kind === "mixed")
    ?? type.payloads[0];

  return {
    side: squadron.side,
    purpose,
    flightId: purpose === "enemy_bombing_raid"
      ? "home-field-raid-bombers"
      : "friendly-medium-bomber-support",
    squadronId: squadron.id,
    typeId: type.id,
    count: bomberFormationSize(activityDensity),
    skill: Math.min(1, Math.max(0.2, squadron.quality + rng.range(-0.1, 0.1))),
    payloadId: payload.id,
    startDelaySec: rng.int(90, 240),
    route: [
      { ...start, altM: altitude, speedKph: type.cruiseKph },
      { ...bombApproach, altM: altitude, speedKph: type.cruiseKph },
      { ...initialPoint, altM: altitude, speedKph: type.cruiseKph },
      { ...egress, altM: altitude, speedKph: type.cruiseKph },
      { ...withdrawal, altM: altitude, speedKph: type.cruiseKph },
      { ...returnPoint, altM: altitude, speedKph: type.cruiseKph },
      ...recoveryPoints
    ],
    recovery: {
      airfieldId: field.id,
      guardRouteIndex: 3,
      approachRouteIndex: 6,
      landingRouteIndex: 7,
      guardRadiusM: 10_000
    },
    attack: {
      mode: "ground",
      routeIndex: 2,
      x: targetField.x,
      y: targetField.y ?? 0,
      z: targetField.z,
      radiusM: 900,
      durationSec: 120
    }
  };
}

function routeDurationSec(
  route: AmbientFlightPlan["route"],
  fromIndex: number,
  throughIndex: number
): number {
  let durationSec = 0;
  for (let index = Math.max(1, fromIndex + 1); index <= throughIndex; index++) {
    const previous = route[index - 1];
    const current = route[index];
    durationSec += dist(previous, current) / Math.max(1, current.speedKph / 3.6);
  }
  return durationSec;
}

function buildPlayerEscortStrike(
  world: World,
  mapId: string,
  date: string,
  playerSquadron: SquadronDef,
  playerRoute: Waypoint[],
  target: Pt & { y?: number },
  playerAirStart: boolean,
  activityDensity: number,
  weather: WeatherRoll,
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): { flight: AmbientFlightPlan; cover: NonNullable<MissionPlan["playerCover"]> } | undefined {
  const map = world.map(mapId);
  const mapSize = { x: map.sizeX, z: map.sizeZ };
  const targetWaypointIndex = Math.max(
    1,
    playerRoute.findIndex((waypoint) => waypoint.action === "target")
  );
  const startWaypointIndex = Math.max(
    1,
    playerRoute.findIndex((waypoint, index) =>
      index < targetWaypointIndex && waypoint.action === "ingress"
    )
  );
  const resumeWaypointIndex = Math.max(
    startWaypointIndex + 1,
    playerRoute.findIndex((waypoint, index) =>
      index > targetWaypointIndex && waypoint.action === "egress"
    )
  );
  const rendezvous = playerRoute[startWaypointIndex] ?? playerRoute[Math.max(1, targetWaypointIndex - 1)];
  const attackDirection = dir(rendezvous, target);
  const cross = perp(attackDirection);
  const holdHalfLengthM = 1200;
  const holdHalfWidthM = 600;
  const holdEntry = clampToMap(rendezvous, mapSize.x, mapSize.z);
  const playerArrivalSec =
    routeDurationSec(playerRoute, 0, startWaypointIndex) +
    (playerAirStart ? 0 : 90);
  const rendezvousLeadSec = 45;
  const takeoffAndClimbBufferSec = 90;
  const maxStagingDurationSec = 600;
  const roleScore = (squadron: SquadronDef): number =>
    squadron.role === "level_bomber"
      ? 12
      : squadron.role === "dive_bomber"
        ? 10
        : squadron.role === "attack"
          ? 9
          : 4;
  const candidates = eligibleMissionSquadrons(world, {
    mapId,
    date,
    side: playerSquadron.side,
    excludeSquadronId: playerSquadron.id,
    squadronRoles: ["fighter", "attack", "dive_bomber", "level_bomber"],
    payloadKinds: ["bombs", "mixed"],
    ownedPacks
  })
    .map(({ squadron, type }) => {
      const field = world.squadronAirfield(squadron, date);
      const runwayEnd = airfieldRunwayEnd(field);
      const departureDirection = dir(field, runwayEnd);
      const departure = clampToMap(
        add(runwayEnd, scale(departureDirection, 2200)),
        mapSize.x,
        mapSize.z
      );
      const stagingDurationSec =
        takeoffAndClimbBufferSec +
        dist(field, departure) / Math.max(1, type.cruiseKph * 0.75 / 3.6) +
        dist(departure, holdEntry) / Math.max(1, type.cruiseKph * 0.82 / 3.6);
      return { squadron, type, field, departure, stagingDurationSec };
    })
    .sort((a, b) =>
      a.stagingDurationSec - b.stagingDurationSec ||
      roleScore(b.squadron) - roleScore(a.squadron) ||
      a.squadron.id.localeCompare(b.squadron.id)
    );
  const selected = candidates[0];
  if (!selected) return undefined;

  const {
    squadron: strikeSquadron,
    type,
    field,
    departure,
    stagingDurationSec: groundStagingDurationSec
  } = selected;
  const runAngleRad = rng.range(-3, 3) * Math.PI / 180;
  const runDirection = add(
    scale(attackDirection, Math.cos(runAngleRad)),
    scale(cross, Math.sin(runAngleRad))
  );
  const bombApproach = clampToMap(
    add(target, scale(runDirection, -rng.range(15_000, 18_000))),
    mapSize.x,
    mapSize.z
  );
  // Initial point: the last navigation waypoint ~10 km short of the target on
  // the attack axis; reaching it triggers the strike's AttackArea.
  const initialPoint = clampToMap(
    add(target, scale(runDirection, -rng.range(9000, 11_000))),
    mapSize.x,
    mapSize.z
  );
  const egressSide = rng.pick([-1, 1]);
  // Lateral egress: break off the attack axis, never through the target.
  const egress = clampToMap(
    add(target, add(scale(cross, egressSide * 10_000), scale(runDirection, -2500))),
    mapSize.x,
    mapSize.z
  );
  const returnDirection = dir(egress, field);
  const returnTransit = clampToMap(
    add(field, scale(returnDirection, -12_000)),
    mapSize.x,
    mapSize.z
  );
  const transitAltitude = activityAltitude(weather, [1500, 2300], rng);
  const attackAltitude = Math.max(550, Math.min(900, transitAltitude - 700));
  const recoveryPoints = aiRecoveryPoints(field, type.cruiseKph, transitAltitude, mapSize);
  const payload = selectUnitPayload(type, "bombs");
  const count = activityDensity >= 0.82 ? 6 : activityDensity >= 0.38 ? 4 : 2;
  const holdSpeedKph = Math.round(type.cruiseKph * 0.82);
  const holdRoute = [
    holdEntry,
    add(rendezvous, add(scale(attackDirection, holdHalfLengthM), scale(cross, holdHalfWidthM))),
    add(rendezvous, add(scale(attackDirection, holdHalfLengthM), scale(cross, -holdHalfWidthM))),
    add(rendezvous, add(scale(attackDirection, -holdHalfLengthM), scale(cross, -holdHalfWidthM))),
    add(rendezvous, add(scale(attackDirection, -holdHalfLengthM), scale(cross, holdHalfWidthM)))
  ].map((point) => ({
    ...clampToMap(point, mapSize.x, mapSize.z),
    altM: transitAltitude,
    speedKph: holdSpeedKph
  }));
  const useGroundStart =
    !playerAirStart &&
    groundStagingDurationSec + rendezvousLeadSec <= playerArrivalSec;
  const departureToHoldM = dist(departure, holdEntry);
  const availableAirborneSec = Math.min(
    maxStagingDurationSec,
    Math.max(30, playerArrivalSec - rendezvousLeadSec)
  );
  const airborneDistanceBudgetM = availableAirborneSec * holdSpeedKph / 3.6;
  const advanceFromDepartureM = Math.max(0, departureToHoldM - airborneDistanceBudgetM);
  const airborneStart = departureToHoldM > 0
    ? lerp(departure, holdEntry, Math.min(1, advanceFromDepartureM / departureToHoldM))
    : departure;
  const stagingDurationSec = useGroundStart
    ? groundStagingDurationSec
    : dist(airborneStart, holdEntry) / Math.max(1, holdSpeedKph / 3.6);
  const startDelaySec = Math.max(
    1,
    Math.round(playerArrivalSec - stagingDurationSec - rendezvousLeadSec)
  );
  const departureRoute: AmbientFlightPlan["route"] = useGroundStart
    ? [
        { x: field.x, z: field.z, altM: field.y, speedKph: type.cruiseKph },
        {
          ...departure,
          altM: Math.min(transitAltitude, 900),
          speedKph: Math.round(type.cruiseKph * 0.75)
        },
        holdRoute[0]
      ]
    : [
        {
          ...airborneStart,
          altM: transitAltitude,
          speedKph: holdSpeedKph
        },
        holdRoute[0]
      ];
  const holdEntryRouteIndex = departureRoute.length - 1;
  const releaseRouteIndex = holdEntryRouteIndex + 1;
  const attackRouteIndex = releaseRouteIndex + 1;
  const route: AmbientFlightPlan["route"] = [
    ...departureRoute,
    { ...bombApproach, altM: Math.max(900, attackAltitude + 250), speedKph: type.cruiseKph },
    { ...initialPoint, altM: attackAltitude, speedKph: Math.round(type.cruiseKph * 0.88) },
    { ...egress, altM: Math.max(900, attackAltitude + 300), speedKph: type.cruiseKph },
    { ...returnTransit, altM: 900, speedKph: Math.round(type.cruiseKph * 0.85) },
    ...recoveryPoints
  ];
  const egressRouteIndex = attackRouteIndex + 1;
  const coverDurationSec = Math.ceil(
    routeDurationSec(route, releaseRouteIndex - 1, attackRouteIndex) +
    150 +
    routeDurationSec(route, attackRouteIndex, egressRouteIndex)
  );
  const flightId = "player-escort-strike";
  return {
    flight: {
      side: playerSquadron.side,
      purpose: "friendly_strike",
      flightId,
      squadronId: strikeSquadron.id,
      typeId: type.id,
      count,
      skill: Math.min(1, Math.max(0.2, strikeSquadron.quality + rng.range(-0.08, 0.12))),
      payloadId: payload.id,
      startDelaySec,
      groundStart: useGroundStart
        ? {
            airfieldId: field.id,
            trigger: "random",
            triggerRadiusM: 0
          }
        : undefined,
      rendezvousHold: {
        center: { x: rendezvous.x, z: rendezvous.z },
        route: holdRoute,
        sourceAirfieldId: field.id,
        stagingDurationSec: Math.ceil(stagingDurationSec),
        holdEntryRouteIndex,
        releaseRouteIndex,
        releaseRadiusM: 5000,
        timeoutSec: 720,
        flareIntervalSec: 60
      },
      recovery: {
        airfieldId: field.id,
        guardRouteIndex: egressRouteIndex,
        approachRouteIndex: route.length - 2,
        landingRouteIndex: route.length - 1,
        guardRadiusM: 10_000
      },
      route,
      attack: {
        mode: "ground",
        routeIndex: attackRouteIndex,
        x: target.x,
        y: target.y,
        z: target.z,
        radiusM: 1000,
        durationSec: 150
      }
    },
    cover: {
      targetFlightId: flightId,
      startWaypointIndex,
      resumeWaypointIndex,
      durationSec: coverDurationSec
    }
  };
}

function buildBomberEscort(
  world: World,
  squadron: SquadronDef,
  date: string,
  typeId: string,
  bombers: AmbientFlightPlan,
  aircraftCount: number,
  mapSize: { x: number; z: number },
  rng: Rng
): AmbientFlightPlan {
  const type = world.aircraftType(typeId);
  const field = world.squadronAirfield(squadron, date);
  const outbound = dir(bombers.route[0], bombers.route[1]);
  const cross = perp(outbound);
  const escortAltitude = Math.min(type.maxAltM - 300, bombers.route[0].altM + 300);
  const sharedRoute = bombers.route.slice(0, Math.min(4, bombers.route.length)).map((waypoint, index) => {
    const lateralM = index <= 1 ? 650 : index === 2 ? 900 : 500;
    const point = clampToMap(add(waypoint, scale(cross, lateralM)), mapSize.x, mapSize.z);
    return {
      ...point,
      altM: escortAltitude,
      speedKph: index <= 1 ? type.cruiseKph : Math.min(type.cruiseKph, waypoint.speedKph + 30)
    };
  });
  const recoveryPoints = aiRecoveryPoints(field, type.cruiseKph, escortAltitude, mapSize);
  const route = [...sharedRoute, ...recoveryPoints];
  const payload = type.payloads.find((candidate) => candidate.kind === "guns") ?? type.payloads[0];
  const coverUntilRouteIndex = 3;
  const coverDurationSec = Math.ceil(
    routeDurationSec(bombers.route, 0, bombers.attack.routeIndex) +
    bombers.attack.durationSec +
    routeDurationSec(bombers.route, bombers.attack.routeIndex, coverUntilRouteIndex)
  );

  return {
    side: squadron.side,
    purpose: "enemy_bomber_escort",
    flightId: "home-field-raid-escort",
    coverTargetFlightId: bombers.flightId,
    coverDurationSec,
    coverUntilRouteIndex,
    squadronId: squadron.id,
    typeId: type.id,
    count: aircraftCount,
    skill: Math.min(1, Math.max(0.2, squadron.quality + rng.range(-0.1, 0.1))),
    payloadId: payload.id,
    startDelaySec: bombers.startDelaySec,
    recovery: {
      airfieldId: field.id,
      guardRouteIndex: coverUntilRouteIndex,
      approachRouteIndex: route.length - 2,
      landingRouteIndex: route.length - 1,
      guardRadiusM: 10_000
    },
    route,
    attack: {
      mode: "air",
      routeIndex: bombers.attack.routeIndex,
      x: bombers.attack.x,
      y: escortAltitude,
      z: bombers.attack.z,
      radiusM: 7000,
      durationSec: bombers.attack.durationSec
    }
  };
}

interface PlayerInterceptPackage {
  flights: AmbientFlightPlan[];
  interceptPoint: Pt;
  defendedTarget: { x: number; y: number; z: number; description: string };
  bomberFlightId: string;
  escortFlightIds: string[];
  intelBasis: "known_unit" | "signals_contact";
}

function buildPlayerInterceptPackage(
  db: Db,
  world: World,
  campaignId: string,
  mapId: string,
  date: string,
  playerSquadron: SquadronDef,
  homeField: Airfield,
  profileKind: "strategic_intercept" | "airfield_defense",
  front: Pt[],
  activityDensity: number,
  weather: WeatherRoll,
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): PlayerInterceptPackage | undefined {
  const map = world.map(mapId);
  const enemySide = oppositeSide(playerSquadron.side);
  const knownEnemySquadrons = new Set(
    listStoredIntelSubjects(db, campaignId, playerSquadron.side)
      .filter((subject) => subject.subjectType === "squadron" && subject.identityKnown)
      .map((subject) => subject.subjectId)
  );
  const rolePriority = (squadron: SquadronDef): number =>
    squadron.role === "level_bomber"
      ? 4
      : squadron.role === "dive_bomber"
        ? 3
        : squadron.role === "attack"
          ? 2
          : 0;
  const attackers = eligibleMissionSquadrons(world, {
    mapId,
    date,
    side: enemySide,
    squadronRoles: ["attack", "dive_bomber", "level_bomber"],
    payloadKinds: ["bombs", "mixed"],
    ownedPacks
  }).sort((a, b) =>
    Number(knownEnemySquadrons.has(b.squadron.id)) -
      Number(knownEnemySquadrons.has(a.squadron.id)) ||
    rolePriority(b.squadron) - rolePriority(a.squadron) ||
    b.squadron.quality - a.squadron.quality ||
    a.squadron.id.localeCompare(b.squadron.id)
  );
  if (!attackers.length) return undefined;
  const bestRole = rolePriority(attackers[0].squadron);
  const attackerPool = attackers.filter(({ squadron }) =>
    rolePriority(squadron) >= bestRole - 1
  );
  const selected = rng.pick(attackerPool.slice(0, Math.min(5, attackerPool.length)));

  let defendedTarget: PlayerInterceptPackage["defendedTarget"] = {
    x: homeField.x,
    y: homeField.y,
    z: homeField.z,
    description: `${homeField.name} airfield`
  };
  if (profileKind === "strategic_intercept") {
    const friendlyStrategicSites = world.ds.strategicLocations
      .filter((site) => site.mapId === mapId)
      .filter((site) =>
        depthForSide(site, playerSquadron.side, front, map.axisDepthSignZ) >= -1500
      )
      .filter((site) => dist(site, homeField) >= 18_000 && dist(site, homeField) <= 75_000)
      .filter((site) => world.ds.airfields
        .filter((field) => field.mapId === mapId)
        .every((field) => dist(site, field) >= 3500)
      );
    if (friendlyStrategicSites.length) {
      const site = rng.pick(friendlyStrategicSites);
      defendedTarget = {
        x: site.x,
        y: site.y,
        z: site.z,
        // Player-facing phrase only; the site id/coords stay the sim truth.
        description: resolveLocationPhrase(world, {
          mapId, x: site.x, z: site.z,
          kind: site.kinds[0], strategicLocationId: site.id, role: "defended_site"
        }).phrase
      };
    }
  }

  const bombers = buildBombingRaid(
    world,
    selected.squadron,
    date,
    selected.type.id,
    "enemy_bombing_raid",
    defendedTarget,
    activityDensity,
    weather,
    { x: map.sizeX, z: map.sizeZ },
    rng.fork("bombers")
  );
  const bomberFlightId = profileKind === "airfield_defense"
    ? "player-airfield-defense-bombers"
    : "player-strategic-intercept-bombers";
  bombers.flightId = bomberFlightId;
  bombers.startDelaySec = profileKind === "airfield_defense"
    ? Math.max(150, bombers.startDelaySec)
    : Math.max(60, bombers.startDelaySec - 45);

  const flights: AmbientFlightPlan[] = [bombers];
  const escortFlightIds: string[] = [];
  const escorts = eligibleMissionSquadrons(world, {
    mapId,
    date,
    side: enemySide,
    excludeSquadronId: selected.squadron.id,
    squadronRoles: ["fighter"],
    aircraftRoles: ["fighter"],
    payloadKinds: ["guns"],
    ownedPacks
  });
  if (escorts.length && activityDensity >= 0.35) {
    const escortSelection = rng.pick(escorts.slice(0, Math.min(6, escorts.length)));
    const escort = buildBomberEscort(
      world,
      escortSelection.squadron,
      date,
      escortSelection.type.id,
      bombers,
      Math.max(2, Math.min(4, fighterPatrolPackage(activityDensity).aircraftPerGroup)),
      { x: map.sizeX, z: map.sizeZ },
      rng.fork("escort")
    );
    escort.flightId = `${bomberFlightId}-escort`;
    escort.coverTargetFlightId = bomberFlightId;
    escort.startDelaySec = bombers.startDelaySec;
    escortFlightIds.push(escort.flightId);
    flights.push(escort);
  }

  const corridorIndex = profileKind === "airfield_defense" ? 2 : 1;
  const corridorPoint = bombers.route[corridorIndex] ?? bombers.route[1];
  return {
    flights,
    interceptPoint: { x: corridorPoint.x, z: corridorPoint.z },
    defendedTarget,
    bomberFlightId,
    escortFlightIds,
    intelBasis: knownEnemySquadrons.has(selected.squadron.id)
      ? "known_unit"
      : "signals_contact"
  };
}

function buildAmbientFlights(
  world: World,
  mapId: string,
  date: string,
  playerSquadron: SquadronDef,
  homeField: Airfield,
  route: Pt[],
  front: Pt[],
  primaryTarget: Pt,
  enemyDensity: number,
  enemySkillPreference: number,
  enemyOperationalMomentum: number,
  weather: WeatherRoll,
  ownedPacks: readonly string[] | undefined,
  rng: Rng
): AmbientFlightPlan[] {
  const map = world.map(mapId);
  const mapSize = { x: map.sizeX, z: map.sizeZ };
  const enemySide = oppositeSide(playerSquadron.side);
  const flights: AmbientFlightPlan[] = [];
  const friendlyFighters = eligibleMissionSquadrons(world, {
    mapId,
    date,
    side: playerSquadron.side,
    squadronRoles: ["fighter"],
    aircraftRoles: ["fighter"],
    payloadKinds: ["guns"],
    ownedPacks
  });
  const enemyFighters = eligibleMissionSquadrons(world, {
    mapId,
    date,
    side: enemySide,
    squadronRoles: ["fighter"],
    aircraftRoles: ["fighter"],
    payloadKinds: ["guns"],
    ownedPacks
  });
  const patrolPackage = fighterPatrolPackage(enemyDensity);

  if (friendlyFighters.length) {
    const available = friendlyFighters.filter(({ squadron }) => squadron.id !== playerSquadron.id);
    const sourceSquadrons = available.length ? available : friendlyFighters;
    let patrolSquadrons = rng.shuffle(sourceSquadrons);
    const patrolCenters: Pt[] = [];
    for (let patrolIndex = 0; patrolIndex < patrolPackage.groups; patrolIndex++) {
      if (!patrolSquadrons.length) patrolSquadrons = rng.shuffle(sourceSquadrons);
      const selected = patrolSquadrons.shift()!;
      const { squadron, type } = selected;
      const station = pickPatrolStation(
        front, route, primaryTarget, playerSquadron.side, map.axisDepthSignZ, mapSize,
        rng.fork(`friendly-patrol-${patrolIndex}`),
        patrolCenters
      );
      const center = station.center;
      patrolCenters.push(center);
      const flight = buildPatrolFlight(
        world, squadron, date, "friendly_patrol", patrolPackage.aircraftPerGroup,
        type.id, center, station.axis, weather, mapSize,
        rng.fork(`friendly-flight-${patrolIndex}`)
      );
      flight.flightId = `friendly-patrol-${patrolIndex + 1}`;
      flight.startDelaySec = 25 + patrolIndex * 55 + rng.int(0, 20);
      flights.push(flight);
    }
  }

  if (enemyFighters.length && rng.chance(ambientEnemyPatrolChance(enemyDensity))) {
    let patrolSquadrons = rng.shuffle(enemyFighters);
    const patrolCenters: Pt[] = [];
    const enemyPatrolFlights: AmbientFlightPlan[] = [];
    for (let patrolIndex = 0; patrolIndex < patrolPackage.groups; patrolIndex++) {
      if (!patrolSquadrons.length) patrolSquadrons = rng.shuffle(enemyFighters);
      const selected = patrolSquadrons.shift()!;
      const { squadron, type } = selected;
      const patrolRng = rng.fork(`enemy-patrol-${patrolIndex}`);
      const station = pickPatrolStation(
        front,
        route,
        primaryTarget,
        enemySide,
        map.axisDepthSignZ,
        mapSize,
        patrolRng,
        patrolCenters
      );
      const center = station.center;
      patrolCenters.push(center);
      const flight = buildPatrolFlight(
        world,
        squadron,
        date,
        "enemy_fighter_sortie",
        patrolPackage.aircraftPerGroup,
        type.id,
        center,
        station.axis,
        weather,
        mapSize,
        patrolRng.fork("flight")
      );
      flight.flightId = `enemy-patrol-${patrolIndex + 1}`;
      flight.startDelaySec = 70 + patrolIndex * 65 + patrolRng.int(0, 30);
      flight.skill = enemyPilotSkill(
        squadron.quality,
        enemySkillPreference,
        patrolRng.range(-0.1, 0.1)
      );
      enemyPatrolFlights.push(flight);
    }

    const scrambleCandidates = enemyPatrolFlights
      .map((flight, index) => {
        const squadron = world.squadron(flight.squadronId);
        const field = world.squadronAirfield(squadron, date);
        return {
          index,
          airfieldId: field.id,
          routeDistanceM: route.length > 1 ? distToPolyline(field, route).d : dist(field, primaryTarget)
        };
      })
      .sort((a, b) => a.routeDistanceM - b.routeDistanceM);
    const nearest = scrambleCandidates[0];
    if (nearest) {
      const trigger = nearest.routeDistanceM <= 45_000 ? "proximity" : "random";
      enemyPatrolFlights[nearest.index] = convertToGroundScramble(
        world,
        date,
        enemyPatrolFlights[nearest.index],
        trigger,
        mapSize,
        rng.fork("primary-scramble")
      );
    }
    if (enemyDensity >= 0.75 && scrambleCandidates.length > 1) {
      const second = scrambleCandidates.find((candidate) =>
        candidate.index !== nearest?.index &&
        candidate.airfieldId !== nearest?.airfieldId
      );
      if (second) {
        enemyPatrolFlights[second.index] = convertToGroundScramble(
          world,
          date,
          enemyPatrolFlights[second.index],
          "random",
          mapSize,
          rng.fork("secondary-scramble")
        );
      }
    }
    flights.push(...enemyPatrolFlights);
  }

  const probeRng = rng.fork("friendly-airspace-probe");
  if (
    enemyFighters.length &&
    probeRng.chance(enemyFighterProbeChance(enemyDensity, enemyOperationalMomentum))
  ) {
    const nearbyFriendlyFields = world.ds.airfields
      .filter((field) =>
        field.mapId === mapId &&
        field.side === playerSquadron.side &&
        field.id !== homeField.id
      )
      .map((field) => ({
        field,
        routeDistanceM: route.length > 1
          ? distToPolyline(field, route).d
          : dist(field, homeField)
      }))
      .filter((candidate) => candidate.routeDistanceM <= 45_000)
      .sort((a, b) => a.routeDistanceM - b.routeDistanceM)
      .slice(0, 6);
    const targetField =
      !nearbyFriendlyFields.length || probeRng.chance(0.55)
        ? homeField
        : probeRng.pick(nearbyFriendlyFields).field;
    const approachAngle = probeRng.range(0, Math.PI * 2);
    const approachOffsetM = probeRng.range(1500, 5000);
    const probeCenter = clampToMap(
      {
        x: targetField.x + Math.cos(approachAngle) * approachOffsetM,
        z: targetField.z + Math.sin(approachAngle) * approachOffsetM
      },
      mapSize.x,
      mapSize.z
    );
    const selected = probeRng.pick(enemyFighters);
    const { squadron, type } = selected;
    const probe = buildPatrolFlight(
      world,
      squadron,
      date,
      "enemy_fighter_probe",
      Math.min(4, patrolPackage.aircraftPerGroup),
      type.id,
      probeCenter,
      undefined,
      weather,
      mapSize,
      probeRng.fork("flight")
    );
    probe.flightId = "enemy-friendly-airspace-probe";
    probe.probeTargetAirfieldId = targetField.id;
    probe.startDelaySec = probeRng.int(75, 180);
    probe.skill = enemyPilotSkill(
      squadron.quality,
      enemySkillPreference,
      probeRng.range(-0.08, 0.12)
    );
    flights.push(probe);
  }

  const friendlyBomberSupport = eligibleMissionSquadrons(world, {
    mapId,
    date,
    side: playerSquadron.side,
    squadronRoles: ["level_bomber"],
    aircraftRoles: ["level_bomber"],
    payloadKinds: ["bombs", "mixed"],
    ownedPacks
  });
  const friendlyBomberRng = rng.fork("friendly-bomber-support");
  if (
    friendlyBomberSupport.length &&
    friendlyBomberRng.chance(0.35 + enemyDensity * 0.45)
  ) {
    const selected = friendlyBomberRng.pick(friendlyBomberSupport);
    const support = buildBombingRaid(
      world,
      selected.squadron,
      date,
      selected.type.id,
      "friendly_bombing_raid",
      primaryTarget,
      enemyDensity,
      weather,
      mapSize,
      friendlyBomberRng.fork("bombers")
    );
    support.startDelaySec = friendlyBomberRng.int(60, 180);
    flights.push(support);
  }

  const strikeSquadrons = eligibleMissionSquadrons(world, {
    mapId,
    date,
    side: enemySide,
    squadronRoles: ["level_bomber", "dive_bomber", "attack"],
    payloadKinds: ["bombs", "mixed"],
    ownedPacks
  });
  const raidRng = rng.fork("home-field-raid");
  if (strikeSquadrons.length && raidRng.chance(homeAirfieldRaidChance(enemyDensity))) {
    const bomberSquadrons = strikeSquadrons.filter(({ squadron }) =>
      squadron.role === "level_bomber"
    );
    const selected = raidRng.pick(bomberSquadrons.length ? bomberSquadrons : strikeSquadrons);
    const { squadron, type } = selected;
    const flight = buildBombingRaid(
      world,
      squadron,
      date,
      type.id,
      "enemy_bombing_raid",
      homeField,
      enemyDensity,
      weather,
      mapSize,
      raidRng.fork("bombers")
    );
    flight.skill = enemyPilotSkill(
      squadron.quality,
      enemySkillPreference,
      raidRng.range(-0.1, 0.1)
    );
    flights.push(flight);
    if (enemyFighters.length) {
      const escortSelection = raidRng.pick(enemyFighters);
      const escortSquadron = escortSelection.squadron;
      const escort = buildBomberEscort(
        world,
        escortSquadron,
        date,
        escortSelection.type.id,
        flight,
        patrolPackage.aircraftPerGroup,
        mapSize,
        raidRng.fork("escort")
      );
      escort.skill = enemyPilotSkill(
        escortSquadron.quality,
        enemySkillPreference,
        raidRng.range(-0.1, 0.1)
      );
      flights.push(escort);
    }
  }

  return flights;
}

export function planMission(
  db: Db, world: World, campaignId: string, squadronId: string,
  template: MissionTemplate, weather: WeatherRoll, rng: Rng,
  ownedPacks?: readonly string[]
): MissionPlan {
  const camp = getCampaign(db, campaignId);
  const sq = world.squadron(squadronId);
  const map = world.map(camp.mapId);
  const field = world.squadronAirfield(sq, camp.currentDate);
  const type = world.squadronAircraftType(sq, camp.currentDate);
  const lengthFactor = missionLengthFactor(camp.prefs.lengthPreset);

  const rangeKm: [number, number] = [template.targetRangeKm[0] * lengthFactor, template.targetRangeKm[1] * lengthFactor];
  const landingField = template.targetKind === "ferry"
    ? pickLandingField(world, camp.mapId, camp.currentDate, sq, field, camp.frontShiftM, rangeKm)
    : field;
  const sidePressureM = camp.frontShiftM * map.axisDepthSignZ * (sq.side === "allied" ? 1 : -1);
  const currentFront = shiftedCampaignFront(
    world,
    camp.mapId,
    camp.currentDate,
    camp.frontShiftM
  );
  const playerInterceptPackage =
    template.profileKind === "strategic_intercept" ||
    template.profileKind === "airfield_defense"
      ? buildPlayerInterceptPackage(
          db,
          world,
          campaignId,
          camp.mapId,
          camp.currentDate,
          sq,
          field,
          template.profileKind,
          currentFront,
          camp.prefs.enemyDensity,
          weather,
          ownedPacks,
          rng.fork("player-intercept-package")
        )
      : undefined;
  const homeDepth = depthForSide(field, sq.side, currentFront, map.axisDepthSignZ);
  const landingDepth = depthForSide(landingField, sq.side, currentFront, map.axisDepthSignZ);
  const relocationType = landingDepth < homeDepth - 2000
    ? "Forward deployment"
    : sidePressureM < -1000
      ? "Defensive relocation"
      : "Rear-area transfer";
  const targetChoice: TargetChoice = playerInterceptPackage
    ? {
      pt: playerInterceptPackage.interceptPoint,
      description: template.profileKind === "airfield_defense"
        ? `Incoming raid approaching ${field.name}`
        : `Enemy bomber corridor to ${playerInterceptPackage.defendedTarget.description}`
    }
    : template.targetKind === "ferry"
    ? {
      pt: { x: landingField.x, z: landingField.z },
      y: landingField.y,
      heading: landingField.heading,
      siteId: landingField.id,
      description: `${relocationType} to ${landingField.name}`
    }
    : pickTargetPoint(world, camp.mapId, camp.currentDate, template, sq, field, camp.frontShiftM, rangeKm, rng);
  const target = targetChoice.pt;
  const description = targetChoice.description;
  const timeRng = rng.fork("mission-time");
  const hour = template.night ? timeRng.int(20, 22) : timeRng.int(7, 15);
  const timeHHMM = `${String(hour).padStart(2, "0")}:${String(timeRng.int(0, 5) * 10).padStart(2, "0")}`;

  // Crew command follows earned appointments; personas are guaranteed a seat but not automatic lead.
  const pilots = activePilots(db, campaignId, squadronId);
  const planes = readyAircraft(db, campaignId, squadronId);
  const personas = db.all(
    "SELECT p.user_label, p.pilot_id FROM personas p JOIN pilots pl ON pl.id = p.pilot_id WHERE p.campaign_id=? AND pl.squadron_id=? AND pl.status='active'",
    [campaignId, squadronId]
  );
  const personaByPilot = new Map(personas.map((r) => [String(r.pilot_id), String(r.user_label)]));
  const ranks = world.ranksFor(sq.service).ranks;
  const rankPriority = new Map(ranks.map((rank, index) => [rank.id, index]));
  const commandOrder = (a: PilotRow, b: PilotRow): number =>
    flightPositionPriority(b.flightPosition) - flightPositionPriority(a.flightPosition) ||
    (rankPriority.get(b.rankId) ?? 0) - (rankPriority.get(a.rankId) ?? 0) ||
    b.victories - a.victories ||
    b.sorties - a.sorties ||
    b.skill - a.skill ||
    a.name.localeCompare(b.name);
  const personaPilots = pilots.filter((p) => personaByPilot.has(p.id)).sort(commandOrder);
  const allAiPilots = pilots.filter((p) => !personaByPilot.has(p.id)).sort(commandOrder);
  const restedAiPilots = allAiPilots.filter((p) => p.fatigue < 0.85);
  const aiPilots = restedAiPilots.length > 0 ? restedAiPilots : allAiPilots.slice(0, 1);
  const personaCanLead = personaPilots.some((p) =>
    flightPositionPriority(p.flightPosition) >= flightPositionPriority("flight_lead")
  );
  const candidates = personaCanLead || aiPilots.length === 0
    ? [...personaPilots, ...aiPilots].sort(commandOrder)
    : [aiPilots[0], ...personaPilots, ...aiPilots.slice(1)];
  const minimumCrew = personaPilots.length + (!personaCanLead && aiPilots.length > 0 ? 1 : 0);
  const requestedSize = Math.max(
    rng.int(template.flightSize[0], template.flightSize[1]),
    minimumCrew,
    1
  );
  const availableAircraft = [...planes];
  const pairedAircraft = new Map<string, AircraftRow>();
  const requiredPilotIds = new Set([
    ...personaPilots.map((pilot) => pilot.id),
    ...(!personaCanLead && aiPilots[0] ? [aiPilots[0].id] : [])
  ]);
  const aircraftOptionCount = (pilot: PilotRow): number =>
    planes.filter((aircraft) => {
      const aircraftType = world.aircraftType(aircraft.typeId);
      return (
        aircraftEligible(world, sq, camp.currentDate, aircraft.typeId, pilot) &&
        selectPilotPayload(aircraftType, template.payloadKind, pilot) !== undefined
      );
    }).length;
  const assignmentOrder = [
    ...candidates
      .filter((pilot) => requiredPilotIds.has(pilot.id))
      .sort((a, b) =>
        aircraftOptionCount(a) - aircraftOptionCount(b) ||
        equipmentMerit(a) - equipmentMerit(b) ||
        commandOrder(a, b)
      ),
    ...candidates
      .filter((pilot) => !requiredPilotIds.has(pilot.id))
      .sort((a, b) =>
        equipmentMerit(a) - equipmentMerit(b) ||
        commandOrder(a, b)
      )
  ];
  for (const pilot of assignmentOrder) {
    if (pairedAircraft.size >= requestedSize) break;
    const eligible = availableAircraft
      .filter((aircraft) => {
        const aircraftType = world.aircraftType(aircraft.typeId);
        return (
          aircraftEligible(world, sq, camp.currentDate, aircraft.typeId, pilot) &&
          selectPilotPayload(aircraftType, template.payloadKind, pilot) !== undefined
        );
      })
      .sort((a, b) =>
        aircraftMeritRequired(world, sq, camp.currentDate, b.typeId) -
          aircraftMeritRequired(world, sq, camp.currentDate, a.typeId) ||
        b.condition - a.condition ||
        a.marking.localeCompare(b.marking)
      );
    const aircraft = eligible[0];
    if (!aircraft) continue;
    pairedAircraft.set(pilot.id, aircraft);
    availableAircraft.splice(availableAircraft.findIndex((candidate) => candidate.id === aircraft.id), 1);
  }
  const ordered = candidates
    .filter((pilot) => pairedAircraft.has(pilot.id))
    .slice(0, requestedSize);
  for (const persona of personaPilots) {
    if (!ordered.some((pilot) => pilot.id === persona.id)) {
      throw new Error(
        `${persona.name} has no serviceable aircraft authorized for an equipment merit score of ` +
        `${equipmentMerit(persona)}. Pass time for an eligible aircraft or replacement to become available.`
      );
    }
  }
  if (ordered.length < minimumCrew) {
    throw new Error("The squadron cannot assemble a merit-eligible command crew from its serviceable aircraft.");
  }
  const crew: CrewSlot[] = ordered.map((p) => {
    const ac = pairedAircraft.get(p.id)!;
    const assignedType = world.aircraftType(ac.typeId);
    const defaultPayload = selectPilotPayload(assignedType, template.payloadKind, p);
    if (!defaultPayload) {
      throw new Error(`${p.name} has no authorized ${template.payloadKind} loadout for ${assignedType.name}.`);
    }
    return {
      pilotId: p.id, pilotName: p.name, aircraftId: ac.id, aircraftTypeId: ac.typeId,
      marking: ac.marking,
      payloadId: defaultPayload.id, isPlayerSeat: personaByPilot.has(p.id),
      personaUser: personaByPilot.get(p.id), flightPosition: p.flightPosition
    };
  });
  const missionType = world.aircraftType(crew[0]?.aircraftTypeId ?? type.id);
  const flightAircraftTypes = [...new Set(
    crew.map((slot) => slot.aircraftTypeId ?? missionType.id)
  )].map((typeId) => world.aircraftType(typeId));
  const previousHandedness = previousRouteHandedness(
    db,
    campaignId,
    squadronId,
    template.targetKind
  );
  const routeHandedness: "left" | "right" = previousHandedness
    ? previousHandedness === "left" ? "right" : "left"
    : rng.fork("route-handedness").chance(0.5) ? "left" : "right";

  const { waypoints, climbPlan } = buildRoute(
    field,
    landingField,
    target,
    template,
    weather,
    flightAircraftTypes,
    missionType.cruiseKph,
    lengthFactor,
    camp.prefs.airStart,
    routeHandedness,
    rng.fork("player-route"),
    { x: map.sizeX, z: map.sizeZ },
    currentFront,
    sq.side,
    map.axisDepthSignZ
  );

  // Enemy response scales with slider, template and how deep the target sits.
  const enemyFlights: EnemyFlightPlan[] = [];
  const opposingFighters = eligibleMissionSquadrons(world, {
    mapId: camp.mapId,
    date: camp.currentDate,
    side: oppositeSide(sq.side),
    squadronRoles: ["fighter"],
    aircraftRoles: ["fighter"],
    payloadKinds: ["guns"],
    ownedPacks
  });
  const depthKm = distToPolyline(target, currentFront).d / 1000;
  let responseP = objectiveResponseChance(camp.prefs.enemyDensity, depthKm);
  if (template.targetKind === "enemy_aircraft") responseP = 1;
  if (opposingFighters.length && rng.chance(responseP)) {
    const { squadron: esq, type: etype } = rng.pick(opposingFighters);
    const count = fighterPatrolPackage(camp.prefs.enemyDensity).aircraftPerGroup;
    const underCloudLimit = Math.max(MIN_AMBIENT_ALTITUDE_M, weather.ceilingM - 200);
    const eAlt = Math.max(
      MIN_AMBIENT_ALTITUDE_M,
      Math.min(
        underCloudLimit,
        (waypoints[3]?.altM ?? 2000) + rng.int(-250, 350)
      )
    );
    const off = { x: rng.range(-6000, 6000), z: rng.range(-6000, 6000) };
    const e1 = clampToMap(add(target, off), map.sizeX, map.sizeZ);
    const e2 = clampToMap(add(target, scale(off, -1)), map.sizeX, map.sizeZ);
    enemyFlights.push({
      squadronId: esq.id, typeId: etype.id, count,
      skill: enemyPilotSkill(esq.quality, camp.prefs.enemySkill, rng.range(-0.1, 0.1)),
      route: [
        { ...e1, altM: eAlt, speedKph: etype.cruiseKph },
        { ...e2, altM: eAlt, speedKph: etype.cruiseKph },
        { ...e1, altM: eAlt, speedKph: etype.cruiseKph }
      ]
    });
  }

  // Ground compositions mirror the spacing conventions used by IL-2 campaign groups.
  const groundObjects: GroundObjectPlan[] = [];
  const enemySide: Side = sq.side === "allied" ? "axis" : "allied";
  const assaultObjectives = template.profileKind === "ground_hunt"
    ? buildAssaultObjectivePockets(
        world,
        camp.mapId,
        camp.currentDate,
        currentFront,
        target,
        sq.side,
        ownedPacks,
        rng.fork("assault-objective-pockets")
      )
    : undefined;
  if (assaultObjectives) groundObjects.push(...assaultObjectives.objects);
  const composition = compositionFor(
    template.targetKind === "friendly_flight"
      ? targetChoice.compositionKind ?? "ground_units"
      : template.targetKind
  );
  const targetHeading = targetChoice.heading ?? rng.int(0, 359);
  for (const slot of assaultObjectives ? [] : composition) {
    const requested = eligibleMissionVehicles(world, {
      side: enemySide,
      kind: slot.kind,
      mapId: map.id,
      date: camp.currentDate,
      ownedPacks
    });
    const fallback = eligibleMissionVehicles(world, {
      side: enemySide,
      kind: "truck",
      mapId: map.id,
      date: camp.currentDate,
      ownedPacks
    });
    const pool = requested.length ? requested : fallback;
    if (!pool.length) continue;
    const position = clampToMap(
      offsetAlongHeading(target, targetHeading, slot.forwardM, slot.rightM),
      map.sizeX,
      map.sizeZ
    );
    groundObjects.push({
      vehicleTypeId: rng.pick(pool).id,
      x: position.x,
      y: targetChoice.y,
      z: position.z,
      headingDeg: (targetHeading + (slot.headingOffset ?? 0) + 360) % 360,
      side: enemySide,
      role: "target"
    });
  }

  const aaaPool = eligibleMissionVehicles(world, {
    side: enemySide,
    kind: "aaa",
    mapId: map.id,
    date: camp.currentDate,
    ownedPacks
  });
  const aaaCount = objectiveAaaCount(camp.prefs.aaaDensity, composition.length > 0);
  for (let i = 0; i < aaaCount && aaaPool.length; i++) {
    const angle = (targetHeading + (360 / Math.max(1, aaaCount)) * i + rng.range(-15, 15)) % 360;
    const radius = rng.range(350, 650);
    const p = clampToMap(
      offsetAlongHeading(target, angle, radius, 0),
      map.sizeX,
      map.sizeZ
    );
    groundObjects.push({
      vehicleTypeId: rng.pick(aaaPool).id,
      x: p.x,
      y: targetChoice.y,
      z: p.z,
      headingDeg: (angle + 180) % 360,
      side: enemySide,
      role: "aaa"
    });
  }

  const ambientRng = rng.fork("ambient-war");
  const routePoints: Pt[] = waypoints.map((waypoint) => ({ x: waypoint.x, z: waypoint.z }));
  const protectedAirfields: Pt[] = [field, landingField];
  const airfieldPopulations = buildAirfieldPopulations(world, {
    mapId: camp.mapId,
    date: camp.currentDate,
    timeHHMM,
    friendlySide: sq.side,
    homeFieldId: field.id,
    landingFieldId: landingField.id,
    targetAirfieldId: template.targetKind === "airfield" ? targetChoice.siteId : undefined,
    missionTarget: target,
    frontLine: currentFront,
    missionRoute: routePoints,
    airfieldDensity: camp.prefs.airfieldDensity,
    aaaDensity: camp.prefs.aaaDensity,
    campaignSeed: camp.seed,
    fallbackTypeId: missionType.id,
    fallbackService: sq.service,
    ownedPacks
  });
  addAirfieldDefenses(
    world,
    camp.mapId,
    camp.currentDate,
    airfieldPopulations,
    groundObjects,
    ownedPacks,
    ambientRng.fork("airfield-defenses")
  );
  const groundBattleRng = ambientRng.fork("ground-battle");
  const battleAnchors: TerrainAnchor[] = [];
  const battleIntensity = campaignBattleIntensity(camp);
  const battleCount = frontBattleCount(battleIntensity);
  for (let battleNumber = 0; battleNumber < battleCount; battleNumber++) {
    const anchor = addAmbientGroundBattle(
      world,
      camp.mapId,
      camp.currentDate,
      routePoints,
      currentFront,
      target,
      sq.side,
      protectedAirfields,
      battleAnchors,
      groundObjects,
      ownedPacks,
      groundBattleRng.fork(battleNumber)
    );
    if (anchor) battleAnchors.push(anchor);
  }
  addAmbientConvoys(
    world,
    camp.mapId,
    camp.currentDate,
    routePoints,
    currentFront,
    target,
    protectedAirfields,
    camp.prefs.enemyDensity,
    groundObjects,
    ownedPacks,
    ambientRng.fork("road-convoys")
  );
  const ambientEffects = buildAmbientEffects(
    world,
    camp.mapId,
    routePoints,
    currentFront,
    target,
    sq.side,
    protectedAirfields,
    battleAnchors,
    frontSmokeColumnCount(battleIntensity),
    ambientRng.fork("damaged-village")
  );
  let ambientFlights = buildAmbientFlights(
    world,
    camp.mapId,
    camp.currentDate,
    sq,
    field,
    routePoints,
    currentFront,
    target,
    camp.prefs.enemyDensity,
    camp.prefs.enemySkill,
    sq.side === "allied"
      ? camp.logisticsMomentumAxis
      : camp.logisticsMomentumAllied,
    weather,
    ownedPacks,
    ambientRng.fork("air-activity")
  );
  if (playerInterceptPackage) {
    ambientFlights.unshift(...playerInterceptPackage.flights);
  }
  if (!groundObjects.some((object) => object.role === "target")) {
    ambientFlights = ambientFlights.filter((flight) =>
      flight.purpose !== "friendly_bombing_raid"
    );
  }
  const escortStrike = template.targetKind === "friendly_flight"
    ? buildPlayerEscortStrike(
        world,
        camp.mapId,
        camp.currentDate,
        sq,
        waypoints,
        { ...target, y: targetChoice.y },
        camp.prefs.airStart,
        camp.prefs.enemyDensity,
        weather,
        ownedPacks,
        ambientRng.fork("player-escort-strike")
      )
    : undefined;
  if (escortStrike) ambientFlights.unshift(escortStrike.flight);
  const holdWaypointIndices = waypoints
    .map((waypoint, index) => waypoint.action === "hold" ? index : -1)
    .filter((index) => index >= 0);
  const playerHold = template.profileKind === "airfield_defense" && holdWaypointIndices.length
    ? {
      center: {
        x: holdWaypointIndices.reduce((sum, index) => sum + waypoints[index].x, 0) /
          holdWaypointIndices.length,
        z: holdWaypointIndices.reduce((sum, index) => sum + waypoints[index].z, 0) /
          holdWaypointIndices.length
      },
      waypointIndices: holdWaypointIndices,
      durationSec: 90
    }
    : undefined;
  const interceptWaypointIndex = waypoints.findIndex((waypoint) => waypoint.action === "target");

  // Leg speeds include the formation's best-climb speed instead of treating the whole route as cruise.
  let estimatedFlightSec = (camp.prefs.airStart ? 4 : 10) * 60;
  for (let i = 0; i < waypoints.length - 1; i++) {
    estimatedFlightSec += dist(waypoints[i], waypoints[i + 1]) /
      Math.max(1, waypoints[i + 1].speedKph / 3.6);
  }
  const estFlightMin = Math.round(estimatedFlightSec / 60);
  const serviceVehiclePool = eligibleMissionVehicles(world, {
    mapId: camp.mapId,
    date: camp.currentDate,
    side: sq.side,
    kind: "truck",
    ownedPacks
  });
  const preferredServiceVehicleIds =
    theaterProfileForMap(map).convoy[sq.side].trucks;
  const weightedServiceVehicles = serviceVehiclePool.flatMap((vehicle) =>
    preferredServiceVehicleIds.includes(vehicle.id) ? [vehicle, vehicle] : [vehicle]
  );
  const serviceVehicle = weightedServiceVehicles.length
    ? ambientRng.fork("field-service-vehicle").pick(weightedServiceVehicles)
    : undefined;

  return {
    templateId: template.id, templateName: template.name, profileKind: template.profileKind,
    squadronId, aircraftTypeId: missionType.id,
    date: camp.currentDate, timeHHMM,
    airStart: camp.prefs.airStart,
    routeHandedness,
    fieldService: fieldServicePolicy(resourcesForSide(camp, sq.side)),
    serviceVehicleTypeId: serviceVehicle?.id,
    homeField: { id: field.id, name: field.name, x: field.x, y: field.y, z: field.z, heading: field.heading },
    landingField: {
      id: landingField.id,
      name: landingField.name,
      x: landingField.x,
      y: landingField.y,
      z: landingField.z,
      heading: landingField.heading
    },
    target: {
      kind: template.targetKind,
      x: target.x,
      y: targetChoice.y,
      z: target.z,
      heading: targetChoice.heading,
      siteId: targetChoice.siteId,
      description
    },
    waypoints,
    climbPlan,
    crew,
    enemyFlights,
    groundObjects,
    ambientFlights,
    playerCover: escortStrike?.cover,
    playerHold,
    interceptPackage: playerInterceptPackage
      ? {
          bomberFlightId: playerInterceptPackage.bomberFlightId,
          escortFlightIds: playerInterceptPackage.escortFlightIds,
          interceptWaypointIndex,
          defendedTarget: playerInterceptPackage.defendedTarget,
          intelBasis: playerInterceptPackage.intelBasis
        }
      : undefined,
    airObjectiveFlightIds: playerInterceptPackage
      ? [
          playerInterceptPackage.bomberFlightId,
          ...playerInterceptPackage.escortFlightIds
        ]
      : undefined,
    objectivePockets: assaultObjectives?.pockets,
    ambientEffects,
    airfieldPopulations,
    frontLine: currentFront,
    weather,
    estFlightMin
  };
}
