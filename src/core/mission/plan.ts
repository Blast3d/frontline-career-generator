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
import type {
  Airfield, MissionTemplate, SquadronDef, Side, StrategicLocationKind, VehicleType
} from "../data/types.js";
import type { WeatherRoll } from "./weather.js";
import { Pt, dist, dir, perp, add, scale, clampToMap, pointAlong, distToPolyline, lerp } from "../util/geo.js";
import {
  ambientConvoyCount,
  ambientEnemyPatrolChance,
  bomberFormationSize,
  campaignBattleIntensity,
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
import { airfieldRunwayEnd } from "./airfieldGeometry.js";

export interface Waypoint {
  x: number;
  z: number;
  altM: number;
  speedKph: number;
  action: "start" | "climb" | "ingress" | "target" | "patrol" | "egress" | "land";
  label: string;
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
  | "enemy_scramble"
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
  squadronId: string;
  aircraftTypeId: string;
  date: string;
  timeHHMM: string;
  airStart: boolean;
  /** Standalone observation missions may protect only the player's aircraft. */
  playerInvulnerable?: boolean;
  /** Snapshot of stocks and services when this mission was planned. */
  fieldService?: FieldServicePolicy;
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
  description: string;
}

function shiftedFront(world: World, mapId: string, date: string, frontShiftM: number): Pt[] {
  return world.frontLine(mapId, date).map((point) => ({ x: point.x, z: point.z + frontShiftM }));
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

function nearbyTown(world: World, mapId: string, point: Pt): string {
  const towns = world.map(mapId).towns;
  if (!towns.length) return "";
  const town = towns.reduce((best, candidate) =>
    dist(candidate, point) < dist(best, point) ? candidate : best
  );
  return ` near ${town.name}`;
}

function targetDescription(world: World, mapId: string, kind: string, point: Pt): string {
  const near = nearbyTown(world, mapId, point);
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
  const front = shiftedFront(world, mapId, date, frontShiftM);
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
        description: targetDescription(world, mapId, template.targetKind, chosen)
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
  const front = shiftedFront(world, mapId, date, frontShiftM);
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

function buildRoute(
  field: Airfield, landingField: Airfield, target: Pt, template: MissionTemplate, weather: WeatherRoll,
  cruiseKph: number, lengthFactor: number, airStart: boolean, rng: Rng, mapSize: { x: number; z: number }
): Waypoint[] {
  const [altLo, altHi] = template.altitudeBandM;
  let actionAlt = Math.round(rng.range(altLo, altHi) / 100) * 100;
  // Stay under the cloud base with margin when the deck is low.
  const weatherLimit = Math.max(400, weather.ceilingM - 300);
  actionAlt = Math.min(actionAlt, weatherLimit);
  const transitAlt = Math.min(weatherLimit, actionAlt + transitAltitudeBoost(template));
  const wps: Waypoint[] = [];
  const toTarget = dir(field, target);
  const away = perp(toTarget);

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

  const climbPt = clampToMap(add(field, add(scale(toTarget, 9000 * lengthFactor + 4000), scale(away, rng.range(-4000, 4000)))), mapSize.x, mapSize.z);
  wps.push({ ...climbPt, altM: transitAlt, speedKph: cruiseKph, action: "climb", label: "Climb on course" });

  const ingress = clampToMap(lerp(climbPt, target, 0.7), mapSize.x, mapSize.z);
  wps.push({ ...ingress, altM: transitAlt, speedKph: cruiseKph, action: "ingress", label: "Ingress point" });

  if (template.targetKind === "ferry") {
    const runwayRad = (landingField.heading * Math.PI) / 180;
    const approach = clampToMap({
      x: landingField.x - Math.cos(runwayRad) * 3000,
      z: landingField.z - Math.sin(runwayRad) * 3000
    }, mapSize.x, mapSize.z);
    wps.push({
      ...approach,
      altM: Math.max(400, Math.min(800, Math.round(transitAlt * 0.4))),
      speedKph: Math.round(cruiseKph * 0.75),
      action: "target",
      label: `Approach ${landingField.name}`
    });
    wps.push({
      x: landingField.x,
      z: landingField.z,
      altM: 300,
      speedKph: Math.round(cruiseKph * 0.7),
      action: "land",
      label: `Land at ${landingField.name}`
    });
    return wps;
  }

  if (template.targetKind === "patrol_zone" || template.targetKind === "front_sector") {
    const halfLengthM = (8 * lengthFactor + 4) * 1000;
    const halfWidthM = Math.min(4500, Math.max(2500, halfLengthM * 0.32));
    const patrolPoints = [
      add(target, add(scale(away, halfLengthM), scale(toTarget, -halfWidthM))),
      add(target, add(scale(away, -halfLengthM), scale(toTarget, -halfWidthM))),
      add(target, add(scale(away, -halfLengthM), scale(toTarget, halfWidthM))),
      add(target, add(scale(away, halfLengthM), scale(toTarget, halfWidthM)))
    ].map((point) => clampToMap(point, mapSize.x, mapSize.z));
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

  const toLanding = dir(target, landingField);
  const egress = clampToMap(
    add(target, add(scale(toLanding, Math.min(9000, dist(target, landingField) * 0.2)), scale(perp(toLanding), rng.range(-3000, 3000)))),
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
  wps.push({
    x: landingField.x,
    z: landingField.z,
    altM: 300,
    speedKph: Math.round(cruiseKph * 0.8),
    action: "land",
    label: `Land at ${landingField.name}`
  });
  return wps;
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
        { kind: "artillery", forwardM: -150, rightM: -75 },
        { kind: "artillery", forwardM: -40, rightM: 75 },
        { kind: "artillery", forwardM: 70, rightM: -75 },
        { kind: "artillery", forwardM: 180, rightM: 75 },
        { kind: "truck", forwardM: -220, rightM: 170, headingOffset: 90 },
        { kind: "truck", forwardM: 130, rightM: 170, headingOffset: 90 }
      ];
    case "convoy":
      return [-360, -240, -120, 0, 120, 240, 360].map((forwardM) => ({
        kind: "truck" as const, forwardM, rightM: 0
      }));
    case "ground_units":
      return [
        { kind: "armor", forwardM: -150, rightM: -90 },
        { kind: "armor", forwardM: -30, rightM: 90 },
        { kind: "armor", forwardM: 110, rightM: -70 },
        { kind: "armor", forwardM: 230, rightM: 70 },
        { kind: "truck", forwardM: -210, rightM: 180 },
        { kind: "truck", forwardM: 80, rightM: 190 }
      ];
    case "rail":
      return [
        { kind: "train", forwardM: 0, rightM: 0 },
        { kind: "truck", forwardM: -180, rightM: 120, headingOffset: 90 },
        { kind: "truck", forwardM: 20, rightM: 135, headingOffset: 90 },
        { kind: "truck", forwardM: 220, rightM: 120, headingOffset: 90 }
      ];
    case "airfield":
      return [
        { kind: "truck", forwardM: -500, rightM: 450, headingOffset: 90 },
        { kind: "truck", forwardM: -250, rightM: 520, headingOffset: 90 },
        { kind: "truck", forwardM: 0, rightM: 480, headingOffset: 90 },
        { kind: "truck", forwardM: 250, rightM: 540, headingOffset: 90 },
        { kind: "truck", forwardM: 500, rightM: 460, headingOffset: 90 }
      ];
    case "bridge":
      return [-440, -330, -220, 220, 330].map((forwardM) => ({
        kind: "truck" as const, forwardM, rightM: 20
      }));
    case "shipping":
      return [-220, 0, 220].map((forwardM) => ({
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
  rng: Rng
): VehicleType | undefined {
  const candidates = world.vehiclesFor(side, kind, mapId);
  if (!candidates.length) return undefined;
  if (kind !== "aaa") return rng.pick(candidates);

  const tracerIds = side === "allied"
    ? ["us_m16", "mg_61k", "us_bofors", "zis5_52k"]
    : ["axis_mobelwagen", "flak37", "flak38"];
  const preferred = candidates.filter((candidate) => tracerIds.includes(candidate.id));
  return rng.pick(preferred.length ? preferred : candidates);
}

function addAmbientGroundBattle(
  world: World,
  mapId: string,
  route: Pt[],
  front: Pt[],
  primaryTarget: Pt,
  friendlySide: Side,
  protectedPoints: Pt[],
  excludedPoints: Pt[],
  groundObjects: GroundObjectPlan[],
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
      const vehicle = preferredVehicle(world, group.side, slot.kind, mapId, rng)
        ?? preferredVehicle(world, group.side, "artillery", mapId, rng);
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
    const frontlineAaaPool = world.vehiclesFor(group.side, "aaa", mapId);
    const preferredAaa = frontlineAaaPool.filter((candidate) => frontlineAaaIds.includes(candidate.id));
    const frontlineAaa = (preferredAaa.length ? preferredAaa : frontlineAaaPool)[0];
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
  preferredIds: string[],
  rng: Rng,
  allowFallback = true
): VehicleType | undefined {
  const candidates = world.vehiclesFor(side, kind, mapId);
  const preferred = candidates.filter((candidate) => preferredIds.includes(candidate.id));
  const pool = preferred.length ? preferred : allowFallback ? candidates : [];
  return pool.length ? rng.pick(pool) : undefined;
}

function ambientConvoyComposition(
  world: World,
  mapId: string,
  side: Side,
  category: AmbientConvoyCategory,
  rng: Rng
): { vehicleTypeIds: string[]; speed: number; spacingM: number } | undefined {
  const truckIds = side === "allied"
    ? (mapId === "rheinland" ? ["us_cckw"] : ["gaz_aa"])
    : ["opel_blitz"];
  const armorIds = side === "allied"
    ? (mapId === "rheinland" ? ["us_m4a3"] : ["t34_76"])
    : (mapId === "rheinland" ? ["ger_pziv_h"] : ["pziii_l"]);
  const mobileAaaIds = side === "allied"
    ? (mapId === "rheinland" ? ["us_m16"] : [])
    : (mapId === "rheinland"
      ? ["axis_mobelwagen"]
      : []);
  const truck = convoyVehicle(world, side, "truck", mapId, truckIds, rng);
  const mobileAaa = convoyVehicle(world, side, "aaa", mapId, mobileAaaIds, rng, false);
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

  const armor = convoyVehicle(world, side, "armor", mapId, armorIds, rng);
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
  route: Pt[],
  front: Pt[],
  primaryTarget: Pt,
  protectedPoints: Pt[],
  enemyDensity: number,
  groundObjects: GroundObjectPlan[],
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
      side,
      category,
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
  mapId: string
): { light: VehicleType[]; medium: VehicleType[]; heavy: VehicleType[] } {
  const available = world.vehiclesFor(side, "aaa", mapId);
  const ids = side === "allied"
    ? (mapId === "rheinland"
      ? {
        light: ["us_m16"],
        medium: ["us_bofors"],
        heavy: [] as string[]
      }
      : {
        light: [] as string[],
        medium: ["mg_61k"],
        heavy: ["zis5_52k"]
      })
    : {
      light: mapId === "rheinland"
        ? ["axis_mobelwagen"]
        : [],
      medium: ["flak37"],
      heavy: ["flak38"]
    };
  const select = (preferredIds: string[]) =>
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
  populations: AirfieldPopulationPlan[],
  groundObjects: GroundObjectPlan[],
  rng: Rng
): void {
  const map = world.map(mapId);

  for (const population of populations) {
    const aaaPool = world.vehiclesFor(population.side, "aaa", mapId);
    if (!aaaPool.length) continue;
    const field = world.airfield(population.airfieldId);
    const fieldRng = rng.fork(population.airfieldId);
    const layers = airfieldDefenseLayers(world, population.side, mapId);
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

function activityAltitude(weather: WeatherRoll, desiredM: number): number {
  const ceilingLimit = Math.max(700, weather.ceilingM - 250);
  return Math.round(Math.max(700, Math.min(desiredM, ceilingLimit)) / 100) * 100;
}

function pickPatrolCenter(
  front: Pt[],
  route: Pt[],
  primaryTarget: Pt,
  side: Side,
  axisDepthSignZ: number,
  mapSize: { x: number; z: number },
  rng: Rng,
  existingCenters: Pt[] = []
): Pt {
  const depthSign = side === "axis" ? axisDepthSignZ : -axisDepthSignZ;
  const candidates = Array.from({ length: 24 }, () => {
    const sampled = pointAlong(front, rng.float()).pt;
    const center = clampToMap(
      { x: sampled.x, z: sampled.z + depthSign * rng.range(2500, 7000) },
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
      score: distToPolyline(center, route).d + targetPenalty + separationPenalty
    };
  }).sort((a, b) => a.score - b.score);
  return rng.pick(candidates.slice(0, 4)).center;
}

function buildPatrolFlight(
  world: World,
  squadron: SquadronDef,
  date: string,
  purpose: "friendly_patrol" | "enemy_fighter_sortie",
  aircraftCount: number,
  center: Pt,
  weather: WeatherRoll,
  mapSize: { x: number; z: number },
  rng: Rng
): AmbientFlightPlan {
  const type = world.squadronAircraftType(squadron, date);
  const field = world.squadronAirfield(squadron, date);
  const altitude = activityAltitude(weather, rng.range(1700, 3300));
  const outbound = dir(field, center);
  const cross = perp(outbound);
  const start = clampToMap(add(field, scale(outbound, 3000)), mapSize.x, mapSize.z);
  const ingress = clampToMap(add(center, add(scale(outbound, -7000), scale(cross, -2500))), mapSize.x, mapSize.z);
  const patrolEnd = clampToMap(add(center, scale(cross, 9000)), mapSize.x, mapSize.z);
  const returnPoint = clampToMap(add(field, scale(outbound, 4500)), mapSize.x, mapSize.z);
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
      { ...returnPoint, altM: altitude, speedKph: type.cruiseKph }
    ],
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
  targetField: Airfield,
  activityDensity: number,
  weather: WeatherRoll,
  mapSize: { x: number; z: number },
  rng: Rng
): AmbientFlightPlan {
  const type = world.squadronAircraftType(squadron, date);
  const field = world.squadronAirfield(squadron, date);
  const altitude = activityAltitude(weather, rng.range(1500, 2900));
  const outbound = dir(field, targetField);
  const cross = perp(outbound);
  const start = clampToMap(add(field, scale(outbound, 3000)), mapSize.x, mapSize.z);
  const finalApproach = clampToMap(
    add(targetField, add(scale(outbound, -6000), scale(cross, rng.range(-900, 900)))),
    mapSize.x,
    mapSize.z
  );
  const egress = clampToMap(
    add(targetField, add(scale(outbound, 12_000), scale(cross, rng.range(-1800, 1800)))),
    mapSize.x,
    mapSize.z
  );
  const withdrawalSide = rng.pick([-1, 1]);
  const withdrawal = clampToMap(
    add(targetField, add(scale(outbound, 20_000), scale(cross, withdrawalSide * 18_000))),
    mapSize.x,
    mapSize.z
  );
  const returnPoint = clampToMap(
    add(field, add(scale(outbound, 4500), scale(cross, withdrawalSide * 4500))),
    mapSize.x,
    mapSize.z
  );
  const payload = type.payloads.find((candidate) => candidate.kind === "bombs")
    ?? type.payloads.find((candidate) => candidate.kind === "mixed")
    ?? type.payloads[0];

  return {
    side: squadron.side,
    purpose: "enemy_bombing_raid",
    flightId: "home-field-raid-bombers",
    squadronId: squadron.id,
    typeId: type.id,
    count: bomberFormationSize(activityDensity),
    skill: Math.min(1, Math.max(0.2, squadron.quality + rng.range(-0.1, 0.1))),
    payloadId: payload.id,
    startDelaySec: rng.int(90, 240),
    route: [
      { ...start, altM: altitude, speedKph: type.cruiseKph },
      { ...finalApproach, altM: altitude, speedKph: type.cruiseKph },
      { ...egress, altM: altitude, speedKph: type.cruiseKph },
      { ...withdrawal, altM: altitude, speedKph: type.cruiseKph },
      { ...returnPoint, altM: altitude, speedKph: type.cruiseKph }
    ],
    attack: {
      mode: "ground",
      routeIndex: 1,
      x: targetField.x,
      y: targetField.y,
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
  playerTypeIds: string[],
  playerRoute: Waypoint[],
  playerAirStart: boolean,
  target: Pt,
  activityDensity: number,
  weather: WeatherRoll,
  rng: Rng
): { flight: AmbientFlightPlan; cover: NonNullable<MissionPlan["playerCover"]> } | undefined {
  const map = world.map(mapId);
  const candidates = world.squadronsOnMap(mapId)
    .filter((candidate) => candidate.side === playerSquadron.side && candidate.id !== playerSquadron.id)
    .filter((candidate) => {
      const aircraft = world.squadronAircraftType(candidate, date);
      return aircraft.payloads.some((payload) =>
        ["bombs", "rockets", "mixed"].includes(payload.kind)
      );
    })
    .sort((a, b) => {
      const aType = world.squadronAircraftType(a, date);
      const bType = world.squadronAircraftType(b, date);
      const playerUsesMustang = playerTypeIds.some((typeId) => typeId === "p51b5" || typeId === "p51d15");
      const score = (squadron: SquadronDef, typeId: string): number =>
        (squadron.role === "attack" ? 8 : 0) +
        (playerUsesMustang && typeId === "p47d28" ? 10 : 0) +
        (squadron.id === "us_404fg" ? 4 : 0);
      return score(b, bType.id) - score(a, aType.id);
    });
  const strikeSquadron = candidates[0];
  if (!strikeSquadron) return undefined;

  const type = world.squadronAircraftType(strikeSquadron, date);
  const field = world.squadronAirfield(strikeSquadron, date);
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
  const outbound = dir(field, rendezvous);
  const attackDirection = dir(rendezvous, target);
  const cross = perp(attackDirection);
  const start = clampToMap(add(field, scale(outbound, 3000)), mapSize.x, mapSize.z);
  const finalApproach = clampToMap(add(target, scale(attackDirection, -4500)), mapSize.x, mapSize.z);
  const egress = clampToMap(
    add(target, add(scale(attackDirection, 9000), scale(cross, rng.range(-1800, 1800)))),
    mapSize.x,
    mapSize.z
  );
  const returnDirection = dir(egress, field);
  const returnApproach = clampToMap(
    add(field, scale(returnDirection, -4500)),
    mapSize.x,
    mapSize.z
  );
  const transitAltitude = activityAltitude(weather, rng.range(1500, 2300));
  const attackAltitude = Math.max(550, Math.min(900, transitAltitude - 700));
  const payload = selectUnitPayload(type, "mixed");
  const count = activityDensity >= 0.82 ? 6 : activityDensity >= 0.38 ? 4 : 2;
  const route: AmbientFlightPlan["route"] = [
    { ...start, altM: transitAltitude, speedKph: type.cruiseKph },
    { x: rendezvous.x, z: rendezvous.z, altM: transitAltitude, speedKph: type.cruiseKph },
    { ...finalApproach, altM: Math.max(900, attackAltitude + 250), speedKph: type.cruiseKph },
    { ...target, altM: attackAltitude, speedKph: Math.round(type.cruiseKph * 0.88) },
    { ...egress, altM: Math.max(900, attackAltitude + 300), speedKph: type.cruiseKph },
    { ...returnApproach, altM: 900, speedKph: Math.round(type.cruiseKph * 0.85) },
    { x: field.x, z: field.z, altM: 450, speedKph: Math.round(type.cruiseKph * 0.72) }
  ];
  const playerToRendezvousSec = routeDurationSec(playerRoute, 0, startWaypointIndex);
  const strikeToRendezvousSec = routeDurationSec(route, 0, 1);
  const startDelaySec = Math.max(
    15,
    Math.round(playerToRendezvousSec - strikeToRendezvousSec + (playerAirStart ? 0 : 90))
  );
  const attackRouteIndex = 3;
  const coverDurationSec = Math.ceil(
    routeDurationSec(route, 1, attackRouteIndex) +
    150 +
    routeDurationSec(route, attackRouteIndex, 4)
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
      route,
      attack: {
        mode: "ground",
        routeIndex: attackRouteIndex,
        x: target.x,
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
  bombers: AmbientFlightPlan,
  aircraftCount: number,
  mapSize: { x: number; z: number },
  rng: Rng
): AmbientFlightPlan {
  const type = world.squadronAircraftType(squadron, date);
  const outbound = dir(bombers.route[0], bombers.route[1]);
  const cross = perp(outbound);
  const escortAltitude = Math.min(type.maxAltM - 300, bombers.route[0].altM + 300);
  const route = bombers.route.map((waypoint, index) => {
    const lateralM = index <= 1 ? 650 : index === 2 ? 900 : 500;
    const point = clampToMap(add(waypoint, scale(cross, lateralM)), mapSize.x, mapSize.z);
    return {
      ...point,
      altM: escortAltitude,
      speedKph: index <= 1 ? type.cruiseKph : Math.min(type.cruiseKph, waypoint.speedKph + 30)
    };
  });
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
  weather: WeatherRoll,
  rng: Rng
): AmbientFlightPlan[] {
  const map = world.map(mapId);
  const mapSize = { x: map.sizeX, z: map.sizeZ };
  const enemySide = oppositeSide(playerSquadron.side);
  const flights: AmbientFlightPlan[] = [];
  const friendlyFighters = world.squadronsOnMap(mapId).filter((candidate) =>
    candidate.side === playerSquadron.side && candidate.role === "fighter"
  );
  const enemyFighters = world.squadronsOnMap(mapId).filter((candidate) =>
    candidate.side === enemySide && candidate.role === "fighter"
  );
  const patrolPackage = fighterPatrolPackage(enemyDensity);

  if (friendlyFighters.length) {
    const available = friendlyFighters.filter((candidate) => candidate.id !== playerSquadron.id);
    const sourceSquadrons = available.length ? available : friendlyFighters;
    let patrolSquadrons = rng.shuffle(sourceSquadrons);
    const patrolCenters: Pt[] = [];
    for (let patrolIndex = 0; patrolIndex < patrolPackage.groups; patrolIndex++) {
      if (!patrolSquadrons.length) patrolSquadrons = rng.shuffle(sourceSquadrons);
      const squadron = patrolSquadrons.shift()!;
      const center = pickPatrolCenter(
        front, route, primaryTarget, playerSquadron.side, map.axisDepthSignZ, mapSize,
        rng.fork(`friendly-patrol-${patrolIndex}`),
        patrolCenters
      );
      patrolCenters.push(center);
      const flight = buildPatrolFlight(
        world, squadron, date, "friendly_patrol", patrolPackage.aircraftPerGroup,
        center, weather, mapSize,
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
      const squadron = patrolSquadrons.shift()!;
      const patrolRng = rng.fork(`enemy-patrol-${patrolIndex}`);
      const center = pickPatrolCenter(
        front,
        route,
        primaryTarget,
        enemySide,
        map.axisDepthSignZ,
        mapSize,
        patrolRng,
        patrolCenters
      );
      patrolCenters.push(center);
      const flight = buildPatrolFlight(
        world,
        squadron,
        date,
        "enemy_fighter_sortie",
        patrolPackage.aircraftPerGroup,
        center,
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

  const strikeSquadrons = world.squadronsOnMap(mapId).filter((candidate) => {
    if (candidate.side !== enemySide || !["level_bomber", "dive_bomber", "attack"].includes(candidate.role)) {
      return false;
    }
    const aircraft = world.squadronAircraftType(candidate, date);
    return aircraft.payloads.some((payload) => payload.kind === "bombs" || payload.kind === "mixed");
  });
  const raidRng = rng.fork("home-field-raid");
  if (strikeSquadrons.length && raidRng.chance(homeAirfieldRaidChance(enemyDensity))) {
    const bomberSquadrons = strikeSquadrons.filter((candidate) => candidate.role === "level_bomber");
    const squadron = raidRng.pick(bomberSquadrons.length ? bomberSquadrons : strikeSquadrons);
    const flight = buildBombingRaid(
      world,
      squadron,
      date,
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
      const escortSquadron = raidRng.pick(enemyFighters);
      const escort = buildBomberEscort(
        world,
        escortSquadron,
        date,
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
  template: MissionTemplate, weather: WeatherRoll, rng: Rng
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
  const currentFront = shiftedFront(world, camp.mapId, camp.currentDate, camp.frontShiftM);
  const homeDepth = depthForSide(field, sq.side, currentFront, map.axisDepthSignZ);
  const landingDepth = depthForSide(landingField, sq.side, currentFront, map.axisDepthSignZ);
  const relocationType = landingDepth < homeDepth - 2000
    ? "Forward deployment"
    : sidePressureM < -1000
      ? "Defensive relocation"
      : "Rear-area transfer";
  const targetChoice: TargetChoice = template.targetKind === "ferry"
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

  const waypoints = buildRoute(
    field,
    landingField,
    target,
    template,
    weather,
    missionType.cruiseKph,
    lengthFactor,
    camp.prefs.airStart,
    rng,
    { x: map.sizeX, z: map.sizeZ }
  );

  // Enemy response scales with slider, template and how deep the target sits.
  const enemyFlights: EnemyFlightPlan[] = [];
  const oppSquadrons = world.squadronsOnMap(camp.mapId).filter((s) => s.side !== sq.side && s.role === "fighter");
  const front = world.frontLine(camp.mapId, camp.currentDate);
  const depthKm = distToPolyline(target, front).d / 1000;
  let responseP = objectiveResponseChance(camp.prefs.enemyDensity, depthKm);
  if (template.targetKind === "enemy_aircraft") responseP = 1;
  if (oppSquadrons.length && rng.chance(responseP)) {
    const esq = rng.pick(oppSquadrons);
    const etype = world.squadronAircraftType(esq, camp.currentDate);
    const count = fighterPatrolPackage(camp.prefs.enemyDensity).aircraftPerGroup;
    const eAlt = Math.max(600, Math.min(weather.ceilingM - 200, waypoints[3]?.altM ?? 2000) + rng.int(-300, 500));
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
  const composition = compositionFor(
    template.targetKind === "friendly_flight"
      ? rng.pick(["ground_units", "convoy", "artillery"])
      : template.targetKind
  );
  const targetHeading = targetChoice.heading ?? rng.int(0, 359);
  for (const slot of composition) {
    const requested = world.vehiclesFor(enemySide, slot.kind, map.id);
    const fallback = world.vehiclesFor(enemySide, "truck", map.id);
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

  const aaaPool = world.vehiclesFor(enemySide, "aaa", map.id);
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
    frontLine: currentFront,
    missionRoute: routePoints,
    airfieldDensity: camp.prefs.airfieldDensity,
    aaaDensity: camp.prefs.aaaDensity,
    campaignSeed: camp.seed,
    fallbackTypeId: missionType.id,
    fallbackService: sq.service
  });
  addAirfieldDefenses(
    world,
    camp.mapId,
    airfieldPopulations,
    groundObjects,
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
      routePoints,
      currentFront,
      target,
      sq.side,
      protectedAirfields,
      battleAnchors,
      groundObjects,
      groundBattleRng.fork(battleNumber)
    );
    if (anchor) battleAnchors.push(anchor);
  }
  addAmbientConvoys(
    world,
    camp.mapId,
    routePoints,
    currentFront,
    target,
    protectedAirfields,
    camp.prefs.enemyDensity,
    groundObjects,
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
  const ambientFlights = buildAmbientFlights(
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
    weather,
    ambientRng.fork("air-activity")
  );
  const escortStrike = template.targetKind === "friendly_flight"
    ? buildPlayerEscortStrike(
        world,
        camp.mapId,
        camp.currentDate,
        sq,
        crew.map((slot) => slot.aircraftTypeId ?? missionType.id),
        waypoints,
        camp.prefs.airStart,
        target,
        camp.prefs.enemyDensity,
        weather,
        ambientRng.fork("player-escort-strike")
      )
    : undefined;
  if (escortStrike) ambientFlights.unshift(escortStrike.flight);

  // Distance-based duration estimate.
  let routeM = 0;
  for (let i = 0; i < waypoints.length - 1; i++) routeM += dist(waypoints[i], waypoints[i + 1]);
  const estFlightMin = Math.round((routeM / 1000 / missionType.cruiseKph) * 60 + (camp.prefs.airStart ? 4 : 10));

  return {
    templateId: template.id, templateName: template.name, squadronId, aircraftTypeId: missionType.id,
    date: camp.currentDate, timeHHMM,
    airStart: camp.prefs.airStart,
    fieldService: fieldServicePolicy(resourcesForSide(camp, sq.side)),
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
    crew,
    enemyFlights,
    groundObjects,
    ambientFlights,
    playerCover: escortStrike?.cover,
    ambientEffects,
    airfieldPopulations,
    frontLine: currentFront,
    weather,
    estFlightMin
  };
}
