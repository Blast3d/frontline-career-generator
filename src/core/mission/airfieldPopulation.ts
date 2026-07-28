import { World } from "../data/loader.js";
import type { Airfield, AircraftType, Side, SquadronDef } from "../data/types.js";
import { cmpIso, parseIso } from "../util/dates.js";
import { dist, distToPolyline } from "../util/geo.js";
import { hashSeed, Rng } from "../util/rng.js";
import {
  clearsAirfieldMovement,
  type GroundPoint
} from "./airfieldGeometry.js";
import { contentPackOwned } from "./eligibility.js";
import { theaterProfileForMap } from "../config/theaterProfiles.js";

export type ParkingSize = AircraftType["parkingSize"];
export type AirfieldRole = "home" | "destination" | "operational" | "satellite" | "target";
export type AirfieldOperationalState = "active" | "damaged" | "recently_attacked" | "relocating";
export type AirfieldSupportKind =
  | "parking_composition"
  | "control_tower"
  | "maintenance"
  | "fuel"
  | "ammunition"
  | "operations"
  | "supply"
  | "personnel"
  | "dispersal"
  | "staff_vehicle"
  | "windsock"
  | "searchlight";

export type AirfieldSupportAsset =
  | { type: "block"; base: string; durability: number }
  | { type: "flag"; model: string; script: string }
  | { type: "vehicle"; model: string; script: string };

export interface PreparedParkingSlot {
  id: string;
  x: number;
  y: number;
  z: number;
  heading: number;
  maxSize: ParkingSize;
  source: "composition" | "apron" | "taxi_dispersal";
  occupiedByTypeId?: string;
}

export interface ParkedAircraftPlan {
  slotId: string;
  typeId: string;
  size: ParkingSize;
  x: number;
  y: number;
  z: number;
  heading: number;
}

export interface AirfieldSupportPlan {
  kind: AirfieldSupportKind;
  label: string;
  x: number;
  y: number;
  z: number;
  heading: number;
  asset: AirfieldSupportAsset;
  /** Position copied from a verified shipped airfield composition. */
  verifiedPlacement?: boolean;
}

export interface AirfieldDamageEffectPlan {
  kind: "village_smoke" | "small_fire";
  label: string;
  x: number;
  y: number;
  z: number;
  startDelaySec: number;
}

export interface AirfieldPopulationPlan {
  airfieldId: string;
  name: string;
  side: Side;
  service: string;
  role: AirfieldRole;
  state: AirfieldOperationalState;
  basedSquadronIds: string[];
  basedAircraft: number;
  staticBudget: number;
  parkingSlots: PreparedParkingSlot[];
  staticAircraft: ParkedAircraftPlan[];
  support: AirfieldSupportPlan[];
  damageEffects: AirfieldDamageEffectPlan[];
  approachAaaPairs: number;
  routeDistanceM: number;
  fullDetail: boolean;
}

export interface BuildAirfieldPopulationOptions {
  mapId: string;
  date: string;
  timeHHMM: string;
  friendlySide: Side;
  homeFieldId: string;
  landingFieldId: string;
  targetAirfieldId?: string;
  missionTarget: GroundPoint;
  frontLine: GroundPoint[];
  missionRoute: GroundPoint[];
  airfieldDensity: number;
  aaaDensity: number;
  campaignSeed: number;
  fallbackTypeId: string;
  fallbackService: string;
  ownedPacks?: readonly string[];
}

interface RelativeParkingSlot {
  distanceM: number;
  angleDeg: number;
  maxSize: ParkingSize;
}

export const STATIC_AIRCRAFT_BASENAME: Record<string, string> = {
  lagg3s29: "static_lagg3",
  yak1s69: "static_yak1",
  la5s8: "static_lagg3",
  il2m42: "static_il2",
  pe2s87: "static_pe2",
  u2vs: "static_u2vs",
  bf109f4: "static_bf109",
  bf109g2: "static_bf109",
  bf109g14: "static_bf109",
  bf109k4: "static_bf109k4",
  fw190a3: "static_fw190a8",
  fw190a8: "static_fw190a8",
  fw190d9: "static_fw190d9",
  ju87d3: "static_ju87",
  ju88a4: "static_ju88",
  he111h6: "static_he111",
  p47d28: "static_p47d28",
  p51d15: "static_p51d15",
  p51b5: "static_p51b5",
  p38j25: "static_p38j25"
};

export const AIRFIELD_PLANE_HOTSPOTS: Record<string, RelativeParkingSlot[]> = {
  arf_caponiers_4_r_6: [
    { distanceM: 25, angleDeg: 140, maxSize: "small" },
    { distanceM: 170, angleDeg: 290, maxSize: "medium" },
    { distanceM: 150, angleDeg: 55, maxSize: "medium" },
    { distanceM: 160, angleDeg: 168, maxSize: "medium" },
    { distanceM: 215, angleDeg: 115, maxSize: "medium" },
    { distanceM: 245, angleDeg: 245, maxSize: "medium" }
  ],
  arf_caponiers_7_h_4: [
    { distanceM: 35, angleDeg: 100, maxSize: "small" },
    { distanceM: 35, angleDeg: 260, maxSize: "small" },
    { distanceM: 105, angleDeg: 290, maxSize: "medium" },
    { distanceM: 100, angleDeg: 100, maxSize: "medium" }
  ],
  arf_caponiers_3_v_5: [
    { distanceM: 85, angleDeg: 325, maxSize: "medium" },
    { distanceM: 60, angleDeg: 35, maxSize: "small" },
    { distanceM: 110, angleDeg: 245, maxSize: "medium" },
    { distanceM: 65, angleDeg: 183, maxSize: "small" },
    { distanceM: 90, angleDeg: 123, maxSize: "medium" }
  ],
  arf_caponiers_9_h_3: [
    { distanceM: 1, angleDeg: 1, maxSize: "small" },
    { distanceM: 72, angleDeg: 85, maxSize: "medium" },
    { distanceM: 72, angleDeg: 275, maxSize: "medium" }
  ],
  arf_hangarbox: [{ distanceM: 45, angleDeg: 1, maxSize: "medium" }],
  arf_hangararc: [{ distanceM: 55, angleDeg: 1, maxSize: "medium" }],
  arf_eu_lufthangar: [{ distanceM: 45, angleDeg: 0, maxSize: "large" }]
};

const VERIFIED_AIRFIELD_BLOCKS = new Set([
  ...Object.keys(AIRFIELD_PLANE_HOTSPOTS),
  "arf_hangars_3",
  "arf_hangararc",
  "arf_tower_2",
  "arf_tower",
  "arf_eu_controltower",
  "arf_gsm_1",
  "arf_gsm_2",
  "arf_ammo_2",
  "arf_ammo_3",
  "arf_ammo_4",
  "arf_dugouts_2",
  "arf_sklad",
  "arf_saray",
  "arf_barak",
  "arf_eu_barrackblack",
  "arf_eu_barrackblack4",
  "arf_eu_barrackwhite",
  "arf_eu_barrackwhite4",
  "arf_nets_1_4",
  "arf_nets_2_5",
  "arf_nets_3_3",
  "static_gaz-m",
  "static_zis_fuel",
  "static_opel",
  "static_opel_fuel",
  "static_gmc-cckw",
  "static_gmc-cckw-fuel"
]);
const VERIFIED_SEARCHLIGHT_ASSETS = new Set([
  "LuaScripts\\WorldObjects\\Vehicles\\searchlightsu.txt|graphics\\artillery\\searchlightsu\\searchlightsu.mgm",
  "LuaScripts\\WorldObjects\\Vehicles\\searchlightger.txt|graphics\\artillery\\searchlightger\\searchlightger.mgm",
  "LuaScripts\\WorldObjects\\Vehicles\\searchlightuk.txt|graphics\\artillery\\searchlightuk\\searchlightuk.mgm",
  "LuaScripts\\WorldObjects\\Vehicles\\searchlightus.txt|graphics\\artillery\\searchlightus\\searchlightus.mgm"
]);

export function isVerifiedAirfieldSupportAsset(asset: AirfieldSupportAsset): boolean {
  if (asset.type === "block") return VERIFIED_AIRFIELD_BLOCKS.has(asset.base);
  if (asset.type === "flag") {
    return asset.model === "graphics\\flag\\windsock.mgm" &&
      asset.script === "LuaScripts\\WorldObjects\\Flags\\windsock.txt";
  }
  return VERIFIED_SEARCHLIGHT_ASSETS.has(`${asset.script}|${asset.model}`);
}

const APRON_SLOTS: Array<{
  forwardM: number;
  rightM: number;
  headingDelta: number;
  maxSize: ParkingSize;
}> = [
  { forwardM: 15, rightM: -34, headingDelta: 1, maxSize: "small" },
  { forwardM: 15, rightM: 34, headingDelta: -1, maxSize: "small" },
  { forwardM: -42, rightM: -42, headingDelta: 2, maxSize: "medium" },
  { forwardM: -42, rightM: 42, headingDelta: -2, maxSize: "medium" },
  { forwardM: -105, rightM: -55, headingDelta: 1, maxSize: "medium" },
  { forwardM: -105, rightM: 55, headingDelta: -1, maxSize: "medium" },
  { forwardM: -180, rightM: -85, headingDelta: 2, maxSize: "large" },
  { forwardM: -180, rightM: 85, headingDelta: -2, maxSize: "large" },
  { forwardM: -265, rightM: -105, headingDelta: 1, maxSize: "large" },
  { forwardM: -265, rightM: 105, headingDelta: -1, maxSize: "large" },
  { forwardM: -355, rightM: -130, headingDelta: 2, maxSize: "large" },
  { forwardM: -355, rightM: 130, headingDelta: -2, maxSize: "large" },
  { forwardM: -450, rightM: -160, headingDelta: 2, maxSize: "large" },
  { forwardM: -450, rightM: 160, headingDelta: -2, maxSize: "large" },
  { forwardM: -550, rightM: -190, headingDelta: 3, maxSize: "large" },
  { forwardM: -550, rightM: 190, headingDelta: -3, maxSize: "large" }
];

const SIZE_RANK: Record<ParkingSize, number> = { small: 0, medium: 1, large: 2 };
const SIZE_RADIUS_M: Record<ParkingSize, number> = { small: 18, medium: 25, large: 35 };
const COMPACT_HOME_APRON_SCALE = 0.85;
const COMPACT_HOME_SUPPORT_SCALE = 0.72;
const COMPACT_HOME_RADIUS_M = 900;
export const AIRFIELD_AO_ROUTE_RADIUS_M = 30_000;
export const AIRFIELD_AO_TARGET_RADIUS_M = 25_000;
const SLOT_SOURCE_RANK: Record<PreparedParkingSlot["source"], number> = {
  apron: 0,
  taxi_dispersal: 1,
  composition: 2
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function offsetAt(
  center: GroundPoint,
  headingDeg: number,
  forwardM: number,
  rightM: number
): GroundPoint {
  const radians = (headingDeg * Math.PI) / 180;
  return {
    x: center.x + Math.cos(radians) * forwardM - Math.sin(radians) * rightM,
    z: center.z + Math.sin(radians) * forwardM + Math.cos(radians) * rightM
  };
}

function parkingCenter(field: Airfield): { x: number; y: number; z: number; heading: number } {
  if (field.parking) return field.parking;
  const position = offsetAt(field, field.heading, -420, 240);
  return { ...position, y: field.y, heading: field.heading };
}

function slotCanFit(aircraftSize: ParkingSize, slotSize: ParkingSize): boolean {
  return SIZE_RANK[aircraftSize] <= SIZE_RANK[slotSize];
}

export class PreparedParkingManager {
  constructor(
    readonly slots: PreparedParkingSlot[],
    private readonly compact = false,
    private readonly compactCenter?: GroundPoint
  ) {}

  hasSpace(size: ParkingSize): boolean {
    return this.slots.some((slot) => !slot.occupiedByTypeId && slotCanFit(size, slot.maxSize));
  }

  reserve(typeId: string, size: ParkingSize): PreparedParkingSlot | undefined {
    const slot = this.slots
      .filter((candidate) => !candidate.occupiedByTypeId && slotCanFit(size, candidate.maxSize))
      .sort((a, b) =>
        (SIZE_RANK[a.maxSize] - SIZE_RANK[size]) - (SIZE_RANK[b.maxSize] - SIZE_RANK[size]) ||
        (this.compact ? SLOT_SOURCE_RANK[a.source] - SLOT_SOURCE_RANK[b.source] : 0) ||
        (this.compactCenter
          ? Math.hypot(a.x - this.compactCenter.x, a.z - this.compactCenter.z) -
            Math.hypot(b.x - this.compactCenter.x, b.z - this.compactCenter.z)
          : 0) ||
        a.id.localeCompare(b.id)
      )[0];
    if (!slot) return undefined;
    slot.occupiedByTypeId = typeId;
    return slot;
  }
}

export function buildPreparedParkingSlots(
  field: Airfield,
  compact = false
): PreparedParkingSlot[] {
  const slots: PreparedParkingSlot[] = [];
  const addSlot = (slot: PreparedParkingSlot): boolean => {
    if (!clearsAirfieldMovement(field, slot)) return false;
    const radius = SIZE_RADIUS_M[slot.maxSize];
    if (slots.some((other) => {
      const spacing = radius + SIZE_RADIUS_M[other.maxSize];
      return Math.hypot(slot.x - other.x, slot.z - other.z) < spacing;
    })) return false;
    slots.push(slot);
    return true;
  };

  for (const [anchorIndex, anchor] of (field.populationAnchors ?? []).entries()) {
    for (const [slotIndex, hotspot] of (AIRFIELD_PLANE_HOTSPOTS[anchor.base] ?? []).entries()) {
      const position = offsetAt(anchor, anchor.heading + hotspot.angleDeg, hotspot.distanceM, 0);
      addSlot({
        id: `${field.id}:composition:${anchorIndex}:${slotIndex}`,
        ...position,
        y: anchor.y,
        heading: (anchor.heading + hotspot.angleDeg + 180) % 360,
        maxSize: hotspot.maxSize,
        source: "composition"
      });
    }
  }

  const parking = parkingCenter(field);
  for (const [slotIndex, slot] of APRON_SLOTS.entries()) {
    const scale = compact ? COMPACT_HOME_APRON_SCALE : 1;
    const position = offsetAt(
      parking,
      parking.heading,
      slot.forwardM * scale,
      slot.rightM * scale
    );
    addSlot({
      id: `${field.id}:apron:${slotIndex}`,
      ...position,
      y: parking.y,
      heading: (parking.heading + slot.headingDelta + 360) % 360,
      maxSize: slot.maxSize,
      source: "apron"
    });
  }

  let taxiSlotIndex = 0;
  const taxiSlotLimit = compact ? 16 : 32;
  for (const path of field.taxiPaths ?? []) {
    for (let segmentIndex = 0; segmentIndex < path.length - 1; segmentIndex++) {
      const start = path[segmentIndex];
      const end = path[segmentIndex + 1];
      const dx = end.x - start.x;
      const dz = end.z - start.z;
      const length = Math.hypot(dx, dz);
      if (length < 55) continue;
      const heading = (Math.atan2(dz, dx) * 180 / Math.PI + 360) % 360;
      const samples = Math.max(1, Math.floor(length / 95));
      for (let sample = 0; sample < samples; sample++) {
        const t = (sample + 1) / (samples + 1);
        const centerX = start.x + dx * t;
        const centerZ = start.z + dz * t;
        for (const side of [-1, 1]) {
          if (taxiSlotIndex >= taxiSlotLimit) break;
          const offsetM = 60;
          const added = addSlot({
            id: `${field.id}:taxi:${taxiSlotIndex}`,
            x: centerX - (dz / length) * offsetM * side,
            y: start.y + (end.y - start.y) * t,
            z: centerZ + (dx / length) * offsetM * side,
            heading,
            maxSize: "medium",
            source: "taxi_dispersal"
          });
          if (added) taxiSlotIndex++;
        }
      }
      if (taxiSlotIndex >= taxiSlotLimit) break;
    }
    if (taxiSlotIndex >= taxiSlotLimit) break;
  }
  return slots;
}

function isActiveSquadron(squadron: SquadronDef, date: string): boolean {
  return cmpIso(squadron.basing[0].from, date) <= 0 && cmpIso(squadron.aircraft[0].from, date) <= 0;
}

function daysBetween(from: string, to: string): number {
  return Math.floor((parseIso(to).getTime() - parseIso(from).getTime()) / 86_400_000);
}

function recentlyRelocated(squadrons: SquadronDef[], date: string): boolean {
  return squadrons.some((squadron) => {
    const changes = [...squadron.basing]
      .sort((a, b) => cmpIso(a.from, b.from))
      .filter((entry) => cmpIso(entry.from, date) <= 0);
    if (changes.length < 2) return false;
    return daysBetween(changes[changes.length - 1].from, date) <= 3;
  });
}

function fieldState(
  field: Airfield,
  role: AirfieldRole,
  basedSquadrons: SquadronDef[],
  date: string,
  frontLine: GroundPoint[],
  campaignSeed: number
): AirfieldOperationalState {
  if (role === "destination" || recentlyRelocated(basedSquadrons, date)) return "relocating";

  const frontDistanceM = distToPolyline(field, frontLine).d;
  const rng = new Rng(hashSeed(campaignSeed, date, field.id, "airfield-state"));
  const roll = rng.float();
  if (frontDistanceM <= 18_000) {
    if (roll < 0.28) return "recently_attacked";
    if (roll < 0.48) return "damaged";
  } else if (frontDistanceM <= 32_000) {
    if (roll < 0.10) return "recently_attacked";
    if (roll < 0.25) return "damaged";
  }
  return "active";
}

export function airfieldStaticBudget(
  role: AirfieldRole,
  basedAircraft: number,
  density: number,
  state: AirfieldOperationalState,
  slotCount: number
): number {
  const ranges: Record<AirfieldRole, [number, number]> = {
    home: [18, 28],
    destination: [14, 22],
    operational: [10, 20],
    satellite: [5, 12],
    target: [14, 22]
  };
  const [minimum, maximum] = ranges[role];
  const sizeBonus = Math.min(3, Math.floor(basedAircraft / 16));
  let budget = Math.min(maximum, minimum + Math.round(clamp01(density) * (maximum - minimum)) + sizeBonus);
  const stateFactor: Record<AirfieldOperationalState, number> = {
    active: 1,
    damaged: 0.8,
    recently_attacked: 0.7,
    relocating: 0.65
  };
  const minimumAfterState: Record<AirfieldRole, number> = {
    home: 14,
    destination: 11,
    operational: 8,
    satellite: 4,
    target: 11
  };
  budget = Math.max(minimumAfterState[role], Math.round(budget * stateFactor[state]));
  return Math.min(slotCount, budget);
}

export function approachAaaPairBudget(role: AirfieldRole, aaaDensity: number): number {
  const density = clamp01(aaaDensity);
  if (density < 0.15) return role === "home" ? 1 : 0;
  return density >= 0.8 ? 4 : density >= 0.45 ? 3 : density >= 0.2 ? 2 : 1;
}

export function buildApproachDefenseSites(
  field: Airfield,
  pairs: number,
  mapSize: { x: number; z: number }
): GroundPoint[] {
  const center = parkingCenter(field);
  const sites: GroundPoint[] = [];
  for (let pairIndex = 0; pairIndex < pairs; pairIndex++) {
    const radiusM = 220 + pairIndex * 75;
    const baseAngle = field.heading + pairIndex * (180 / Math.max(1, pairs));
    const angularAdjustments = [0, 20, -20, 40, -40, 60, -60];
    for (const adjustment of angularAdjustments) {
      const pair = [0, 180].map((opposite) =>
        offsetAt(center, baseAngle + adjustment + opposite, radiusM, 0)
      );
      if (pair.some((site) =>
        site.x < 500 || site.x > mapSize.x - 500 ||
        site.z < 500 || site.z > mapSize.z - 500 ||
        !clearsAirfieldMovement(field, site)
      )) continue;
      sites.push(...pair);
      break;
    }
  }
  return sites;
}

function findClearSupportPosition(
  field: Airfield,
  parking: { x: number; z: number; heading: number },
  forwardM: number,
  rightM: number,
  occupied: GroundPoint[],
  minimumSpacingM: number,
  compact = false
): GroundPoint | undefined {
  const lateralShifts = compact
    ? [0, 60, -60, 120, -120, 180, -180]
    : [0, 160, -160, 320, -320, 480, -480];
  const forwardShifts = compact
    ? [0, 60, -60, 120, -120, 180, -180]
    : [0, -180, 180, -360, 360];
  for (const lateralShift of lateralShifts) {
    for (const forwardShift of forwardShifts) {
      const candidate = offsetAt(
        parking,
        parking.heading,
        forwardM + forwardShift,
        rightM + lateralShift
      );
      if (!clearsAirfieldMovement(field, candidate)) continue;
      if (occupied.some((point) => Math.hypot(point.x - candidate.x, point.z - candidate.z) < minimumSpacingM)) {
        continue;
      }
      return candidate;
    }
  }
  return undefined;
}

function serviceAssets(service: string): {
  staffBase: string;
  fuelTruckBase: string;
  barracksBase: string;
  alternateBarracksBase: string;
  searchlight: Extract<AirfieldSupportAsset, { type: "vehicle" }>;
} {
  if (service === "vvs") {
    return {
      staffBase: "static_gaz-m",
      fuelTruckBase: "static_zis_fuel",
      barracksBase: "arf_barak",
      alternateBarracksBase: "arf_eu_barrackblack",
      searchlight: {
        type: "vehicle",
        model: "graphics\\artillery\\searchlightsu\\searchlightsu.mgm",
        script: "LuaScripts\\WorldObjects\\Vehicles\\searchlightsu.txt"
      }
    };
  }
  if (service === "luftwaffe") {
    return {
      staffBase: "static_opel",
      fuelTruckBase: "static_opel_fuel",
      barracksBase: "arf_eu_barrackblack",
      alternateBarracksBase: "arf_eu_barrackblack4",
      searchlight: {
        type: "vehicle",
        model: "graphics\\artillery\\searchlightger\\searchlightger.mgm",
        script: "LuaScripts\\WorldObjects\\Vehicles\\searchlightger.txt"
      }
    };
  }
  if (service === "raf") {
    return {
      staffBase: "static_gmc-cckw",
      fuelTruckBase: "static_gmc-cckw-fuel",
      barracksBase: "arf_eu_barrackwhite",
      alternateBarracksBase: "arf_eu_barrackwhite4",
      searchlight: {
        type: "vehicle",
        model: "graphics\\artillery\\searchlightuk\\searchlightuk.mgm",
        script: "LuaScripts\\WorldObjects\\Vehicles\\searchlightuk.txt"
      }
    };
  }
  return {
    staffBase: "static_gmc-cckw",
    fuelTruckBase: "static_gmc-cckw-fuel",
    barracksBase: "arf_eu_barrackwhite",
    alternateBarracksBase: "arf_eu_barrackwhite4",
    searchlight: {
      type: "vehicle",
      model: "graphics\\artillery\\searchlightus\\searchlightus.mgm",
      script: "LuaScripts\\WorldObjects\\Vehicles\\searchlightus.txt"
    }
  };
}

function buildSupport(
  field: Airfield,
  role: AirfieldRole,
  state: AirfieldOperationalState,
  service: string,
  basedSquadronCount: number,
  density: number,
  defenseDensity: number,
  fullDetail: boolean,
  timeHHMM: string,
  airfieldAssets: {
    primaryHangar: string;
    secondaryHangar: string;
    tertiaryHangar: string;
  },
  slots: PreparedParkingSlot[]
): AirfieldSupportPlan[] {
  const parking = parkingCenter(field);
  const compact = role === "home";
  const occupied: GroundPoint[] = slots
    .filter((slot) => !compact || slot.occupiedByTypeId)
    .map((slot) => ({ x: slot.x, z: slot.z }));
  const support: AirfieldSupportPlan[] = [];
  const assets = serviceAssets(service);
  const fallbackHangar = airfieldAssets.primaryHangar;
  const secondaryHangar = airfieldAssets.secondaryHangar;
  const tertiaryHangar = airfieldAssets.tertiaryHangar;
  const hour = Number(timeHHMM.slice(0, 2));
  const lowLight = hour < 8 || hour >= 18;

  const addExact = (
    kind: AirfieldSupportKind,
    label: string,
    base: string,
    position: { x: number; y: number; z: number; heading: number },
    durability: number
  ) => {
    support.push({
      kind,
      label,
      ...position,
      asset: { type: "block", base, durability },
      verifiedPlacement: true
    });
    occupied.push(position);
  };

  for (const [index, anchor] of (field.populationAnchors ?? []).entries()) {
    addExact(
      "parking_composition",
      `parking composition ${index + 1}`,
      anchor.base,
      anchor,
      anchor.base.includes("caponiers") ? 25_000 : 20_000
    );
  }
  for (const anchor of field.sceneryAnchors ?? []) {
    const kind = anchor.base.includes("tower")
      ? "control_tower"
      : anchor.base.includes("hangar")
        ? "maintenance"
        : anchor.base.includes("ammo")
          ? "ammunition"
          : anchor.base.includes("gsm")
            ? "fuel"
            : anchor.base.includes("barrack") || anchor.base.includes("barak")
              ? "personnel"
              : anchor.base.includes("nets")
                ? "dispersal"
                : anchor.base.includes("sklad") || anchor.base.includes("saray")
                  ? "supply"
                  : "operations";
    addExact(kind, anchor.name, anchor.base, anchor, anchor.durability);
  }

  const generated: Array<{
    kind: AirfieldSupportKind;
    label: string;
    forwardM: number;
    rightM: number;
    headingDelta: number;
    asset: AirfieldSupportAsset;
    minimumSpacingM: number;
    include: boolean;
    tightDefense?: boolean;
  }> = [
    {
      kind: "control_tower",
      label: "control tower",
      forwardM: 95,
      rightM: -145,
      headingDelta: 90,
      asset: { type: "block", base: "arf_tower_2", durability: 10_000 },
      minimumSpacingM: 150,
      include: !support.some((item) => item.kind === "control_tower")
    },
    {
      kind: "operations",
      label: "defensive dugouts north",
      forwardM: 250,
      rightM: -300,
      headingDelta: 0,
      asset: { type: "block", base: "arf_dugouts_2", durability: 5_000 },
      minimumSpacingM: 90,
      include: fullDetail && defenseDensity >= 0.2,
      tightDefense: true
    },
    {
      kind: "operations",
      label: "defensive dugouts south",
      forwardM: -250,
      rightM: 300,
      headingDelta: 180,
      asset: { type: "block", base: "arf_dugouts_2", durability: 5_000 },
      minimumSpacingM: 90,
      include: fullDetail && defenseDensity >= 0.2,
      tightDefense: true
    },
    {
      kind: "ammunition",
      label: "defensive revetments east",
      forwardM: 120,
      rightM: 360,
      headingDelta: 90,
      asset: { type: "block", base: "arf_ammo_3", durability: 6_000 },
      minimumSpacingM: 90,
      include: fullDetail && defenseDensity >= 0.2,
      tightDefense: true
    },
    {
      kind: "ammunition",
      label: "defensive revetments west",
      forwardM: -120,
      rightM: -360,
      headingDelta: 270,
      asset: { type: "block", base: "arf_ammo_3", durability: 6_000 },
      minimumSpacingM: 90,
      include: fullDetail && defenseDensity >= 0.2,
      tightDefense: true
    },
    {
      kind: "maintenance",
      label: support.some((item) => item.kind === "maintenance") ? "maintenance hangar 2" : "maintenance hangar 1",
      forwardM: -245,
      rightM: -125,
      headingDelta: 180,
      asset: { type: "block", base: fallbackHangar, durability: 20_000 },
      minimumSpacingM: 160,
      include: basedSquadronCount > 0 || role === "home" || role === "target"
    },
    {
      kind: "maintenance",
      label: "maintenance hangar 2",
      forwardM: -430,
      rightM: -230,
      headingDelta: 180,
      asset: { type: "block", base: secondaryHangar, durability: 20_000 },
      minimumSpacingM: 160,
      include: fullDetail && density >= 0.3
    },
    {
      kind: "maintenance",
      label: "maintenance hangar 3",
      forwardM: -520,
      rightM: 260,
      headingDelta: 180,
      asset: { type: "block", base: tertiaryHangar, durability: 20_000 },
      minimumSpacingM: 160,
      include: fullDetail && density >= 0.7 && role !== "satellite"
    },
    {
      kind: "fuel",
      label: "fuel stores",
      forwardM: -55,
      rightM: 185,
      headingDelta: 90,
      asset: { type: "block", base: "arf_gsm_2", durability: 10_000 },
      minimumSpacingM: 140,
      include: basedSquadronCount > 0 || role === "home" || role === "destination" || role === "target"
    },
    {
      kind: "fuel",
      label: "reserve fuel stores",
      forwardM: -260,
      rightM: 350,
      headingDelta: 90,
      asset: { type: "block", base: "arf_gsm_1", durability: 10_000 },
      minimumSpacingM: 140,
      include: fullDetail && density >= 0.45
    },
    {
      kind: "fuel",
      label: "fuel truck",
      forwardM: 45,
      rightM: 245,
      headingDelta: 90,
      asset: { type: "block", base: assets.fuelTruckBase, durability: 1_000 },
      minimumSpacingM: 75,
      include: fullDetail || basedSquadronCount > 0 || role === "home" || role === "destination"
    },
    {
      kind: "ammunition",
      label: "ammunition stores",
      forwardM: -125,
      rightM: 285,
      headingDelta: 90,
      asset: { type: "block", base: "arf_ammo_2", durability: 5_000 },
      minimumSpacingM: 140,
      include: fullDetail || role !== "satellite" || density >= 0.8
    },
    {
      kind: "ammunition",
      label: "ammunition revetments",
      forwardM: -360,
      rightM: 470,
      headingDelta: 90,
      asset: { type: "block", base: "arf_ammo_3", durability: 5_000 },
      minimumSpacingM: 140,
      include: fullDetail && density >= 0.25
    },
    {
      kind: "ammunition",
      label: "ammunition boxes",
      forwardM: -560,
      rightM: 470,
      headingDelta: 90,
      asset: { type: "block", base: "arf_ammo_4", durability: 5_000 },
      minimumSpacingM: 140,
      include: fullDetail && density >= 0.55
    },
    {
      kind: "ammunition",
      label: "ready-use ammunition boxes",
      forwardM: -180,
      rightM: 455,
      headingDelta: 90,
      asset: { type: "block", base: "arf_ammo_4", durability: 5_000 },
      minimumSpacingM: 120,
      include: fullDetail && density >= 0.35
    },
    {
      kind: "ammunition",
      label: "reserve ammunition boxes",
      forwardM: -700,
      rightM: 430,
      headingDelta: 90,
      asset: { type: "block", base: "arf_ammo_4", durability: 5_000 },
      minimumSpacingM: 120,
      include: fullDetail && density >= 0.7
    },
    {
      kind: "operations",
      label: "operations dugouts",
      forwardM: 30,
      rightM: -260,
      headingDelta: 0,
      asset: { type: "block", base: "arf_dugouts_2", durability: 3_000 },
      minimumSpacingM: 120,
      include: fullDetail || role === "home" || role === "destination" || state === "relocating"
    },
    {
      kind: "supply",
      label: "supply depot",
      forwardM: -350,
      rightM: -430,
      headingDelta: 180,
      asset: { type: "block", base: "arf_sklad", durability: 8_000 },
      minimumSpacingM: 130,
      include: fullDetail && density >= 0.2
    },
    {
      kind: "supply",
      label: "maintenance workshop",
      forwardM: -550,
      rightM: -320,
      headingDelta: 180,
      asset: { type: "block", base: "arf_saray", durability: 8_000 },
      minimumSpacingM: 130,
      include: fullDetail && density >= 0.45
    },
    {
      kind: "personnel",
      label: "crew barracks 1",
      forwardM: -700,
      rightM: -180,
      headingDelta: 180,
      asset: { type: "block", base: assets.barracksBase, durability: 8_000 },
      minimumSpacingM: 130,
      include: fullDetail && density >= 0.25
    },
    {
      kind: "personnel",
      label: "crew barracks 2",
      forwardM: -720,
      rightM: 140,
      headingDelta: 180,
      asset: { type: "block", base: assets.alternateBarracksBase, durability: 8_000 },
      minimumSpacingM: 130,
      include: fullDetail && density >= 0.55
    },
    {
      kind: "dispersal",
      label: "camouflaged dispersal",
      forwardM: 320,
      rightM: 420,
      headingDelta: 90,
      asset: { type: "block", base: "arf_nets_3_3", durability: 2_000 },
      minimumSpacingM: 120,
      include: fullDetail && density >= 0.6
    },
    {
      kind: "staff_vehicle",
      label: "staff vehicle",
      forwardM: 130,
      rightM: 240,
      headingDelta: 90,
      asset: { type: "block", base: assets.staffBase, durability: 1_000 },
      minimumSpacingM: 75,
      include: true
    },
    {
      kind: "staff_vehicle",
      label: "supply truck",
      forwardM: -300,
      rightM: -360,
      headingDelta: 90,
      asset: { type: "block", base: assets.staffBase, durability: 1_000 },
      minimumSpacingM: 75,
      include: fullDetail && density >= 0.2
    },
    {
      kind: "staff_vehicle",
      label: "maintenance truck",
      forwardM: -470,
      rightM: -240,
      headingDelta: 90,
      asset: { type: "block", base: assets.staffBase, durability: 1_000 },
      minimumSpacingM: 75,
      include: fullDetail && density >= 0.4
    },
    {
      kind: "staff_vehicle",
      label: "ammunition truck",
      forwardM: -460,
      rightM: 390,
      headingDelta: 90,
      asset: { type: "block", base: assets.staffBase, durability: 1_000 },
      minimumSpacingM: 75,
      include: fullDetail && density >= 0.6
    },
    {
      kind: "windsock",
      label: "windsock",
      forwardM: 220,
      rightM: -280,
      headingDelta: 0,
      asset: {
        type: "flag",
        model: "graphics\\flag\\windsock.mgm",
        script: "LuaScripts\\WorldObjects\\Flags\\windsock.txt"
      },
      minimumSpacingM: 90,
      include: true
    },
    {
      kind: "searchlight",
      label: "searchlight",
      forwardM: -480,
      rightM: -420,
      headingDelta: 0,
      asset: assets.searchlight,
      minimumSpacingM: 120,
      include: density >= (lowLight ? 0.35 : 0.65) && role !== "satellite"
    }
  ];

  const generatedBaseLimit = fullDetail
    ? role === "home" || role === "destination" || role === "target"
      ? 18 + Math.round(clamp01(density) * 6)
      : role === "satellite"
        ? 12 + Math.round(clamp01(density) * 5)
        : 16 + Math.round(clamp01(density) * 6)
    : role === "satellite"
      ? 3 + Math.round(clamp01(density) * 2)
      : 5 + Math.round(clamp01(density) * 4);
  const generatedLimit =
    generatedBaseLimit + (fullDetail && defenseDensity >= 0.2 ? 4 : 0);
  let generatedCount = 0;
  for (const item of generated) {
    if (!item.include || generatedCount >= generatedLimit) continue;
    const layoutScale = compact ? COMPACT_HOME_SUPPORT_SCALE : 1;
    const tightPlacement = compact || Boolean(item.tightDefense);
    const position = findClearSupportPosition(
      field,
      parking,
      item.forwardM * layoutScale,
      item.rightM * layoutScale,
      occupied,
      item.minimumSpacingM * (tightPlacement ? 0.72 : 1),
      tightPlacement
    );
    if (!position) continue;
    support.push({
      kind: item.kind,
      label: item.label,
      ...position,
      y: parking.y,
      heading: (parking.heading + item.headingDelta + 360) % 360,
      asset: item.asset
    });
    occupied.push(position);
    generatedCount++;
  }
  return support;
}

function buildDamageEffects(
  field: Airfield,
  state: AirfieldOperationalState,
  slots: PreparedParkingSlot[],
  support: AirfieldSupportPlan[]
): AirfieldDamageEffectPlan[] {
  const count = state === "recently_attacked" ? 3 : state === "damaged" ? 2 : 0;
  if (!count) return [];
  const parking = parkingCenter(field);
  const occupied: GroundPoint[] = [
    ...slots.map((slot) => ({ x: slot.x, z: slot.z })),
    ...support.map((item) => ({ x: item.x, z: item.z }))
  ];
  const offsets = [
    { forwardM: -380, rightM: 360 },
    { forwardM: -520, rightM: -280 },
    { forwardM: 360, rightM: 420 }
  ];
  const effects: AirfieldDamageEffectPlan[] = [];
  for (let index = 0; index < count; index++) {
    const offset = offsets[index];
    const position = findClearSupportPosition(
      field,
      parking,
      offset.forwardM,
      offset.rightM,
      occupied,
      90
    );
    if (!position) continue;
    effects.push({
      kind: index % 2 === 0 ? "village_smoke" : "small_fire",
      label: `${field.name} ${state === "recently_attacked" ? "recent raid" : "battle damage"}`,
      ...position,
      y: parking.y,
      startDelaySec: 2 + index * 2
    });
    occupied.push(position);
  }
  return effects;
}

function roleForField(
  field: Airfield,
  homeFieldId: string,
  landingFieldId: string,
  targetAirfieldId: string | undefined
): AirfieldRole {
  if (field.id === homeFieldId) return "home";
  if (field.id === landingFieldId) return "destination";
  if (field.id === targetAirfieldId) return "target";
  return "operational";
}

function typeAvailable(type: AircraftType, date: string): boolean {
  return cmpIso(type.availableFrom, date) <= 0 && (!type.availableTo || cmpIso(type.availableTo, date) >= 0);
}

export function buildAirfieldPopulations(
  world: World,
  options: BuildAirfieldPopulationOptions
): AirfieldPopulationPlan[] {
  const activeSquadrons = world.squadronsOnMap(options.mapId).filter((squadron) =>
    squadron.missionExportable && isActiveSquadron(squadron, options.date)
  );
  const selectedFields = world.ds.airfields
    .filter((field) => field.mapId === options.mapId)
    .map((field) => ({
      field,
      routeDistanceM: options.missionRoute.length > 1
        ? distToPolyline(field, options.missionRoute).d
        : Number.POSITIVE_INFINITY
    }))
    .filter(({ field, routeDistanceM }) =>
      field.id === options.homeFieldId ||
      field.id === options.landingFieldId ||
      field.id === options.targetAirfieldId ||
      routeDistanceM <= AIRFIELD_AO_ROUTE_RADIUS_M ||
      dist(field, options.missionTarget) <= AIRFIELD_AO_TARGET_RADIUS_M
    );

  return selectedFields.map(({ field, routeDistanceM }) => {
    const basedSquadrons = activeSquadrons.filter((squadron) =>
      world.squadronAirfield(squadron, options.date).id === field.id
    );
    const role = roleForField(
      field,
      options.homeFieldId,
      options.landingFieldId,
      options.targetAirfieldId
    );
    const fullDetail = true;
    const effectiveAirfieldDensity = options.airfieldDensity;
    const effectiveAaaDensity = options.aaaDensity;
    const state = fieldState(
      field,
      role,
      basedSquadrons,
      options.date,
      options.frontLine,
      options.campaignSeed
    );
    const service = basedSquadrons[0]?.service ??
      (field.side === options.friendlySide
        ? options.fallbackService
        : theaterProfileForMap(world.map(field.mapId)).service[field.side]);
    const compact = role === "home";
    const center = parkingCenter(field);
    const preparedSlots = buildPreparedParkingSlots(field, compact);
    const slots = compact
      ? preparedSlots.filter((slot) =>
          Math.hypot(slot.x - center.x, slot.z - center.z) <= COMPACT_HOME_RADIUS_M
        )
      : preparedSlots;
    const manager = new PreparedParkingManager(
      slots,
      compact,
      compact ? center : undefined
    );
    const basedAircraft = basedSquadrons.reduce((sum, squadron) => sum + squadron.establishment, 0);
    const staticBudget = airfieldStaticBudget(
      role,
      basedAircraft,
      effectiveAirfieldDensity,
      state,
      slots.length
    );
    const weightedTypes = basedSquadrons
      .map((squadron) => ({
        type: world.squadronAircraftType(squadron, options.date),
        weight: Math.max(1, squadron.establishment)
      }))
      .filter(({ type }) =>
        STATIC_AIRCRAFT_BASENAME[type.id] &&
        typeAvailable(type, options.date) &&
        contentPackOwned(type.contentPack, options.ownedPacks)
      );
    if (!weightedTypes.length) {
      const fallback = world.aircraftType(options.fallbackTypeId);
      const sideFallback = world.ds.aircraft.find((type) =>
        type.side === field.side &&
        STATIC_AIRCRAFT_BASENAME[type.id] &&
        typeAvailable(type, options.date) &&
        contentPackOwned(type.contentPack, options.ownedPacks)
      );
      const selected =
        fallback.side === field.side &&
        contentPackOwned(fallback.contentPack, options.ownedPacks)
          ? fallback
          : sideFallback;
      if (selected && STATIC_AIRCRAFT_BASENAME[selected.id]) {
        weightedTypes.push({ type: selected, weight: 1 });
      }
    }

    const aircraftRng = new Rng(hashSeed(
      options.campaignSeed,
      options.date,
      field.id,
      "static-aircraft"
    ));
    const staticAircraft: ParkedAircraftPlan[] = [];
    while (staticAircraft.length < staticBudget) {
      const candidates = weightedTypes.filter(({ type }) => manager.hasSpace(type.parkingSize));
      if (!candidates.length) break;
      const type = aircraftRng.weighted(candidates.map((candidate) => ({
        item: candidate.type,
        weight: candidate.weight
      })));
      const slot = manager.reserve(type.id, type.parkingSize);
      if (!slot) break;
      staticAircraft.push({
        slotId: slot.id,
        typeId: type.id,
        size: type.parkingSize,
        x: slot.x,
        y: slot.y,
        z: slot.z,
        heading: slot.heading
      });
    }

    const support = buildSupport(
      field,
      role,
      state,
      service,
      basedSquadrons.length,
      effectiveAirfieldDensity,
      effectiveAaaDensity,
      fullDetail,
      options.timeHHMM,
      theaterProfileForMap(world.map(field.mapId)).airfield,
      slots
    );
    return {
      airfieldId: field.id,
      name: field.name,
      side: field.side,
      service,
      role,
      state,
      basedSquadronIds: basedSquadrons.map((squadron) => squadron.id),
      basedAircraft,
      staticBudget,
      parkingSlots: slots,
      staticAircraft,
      support,
      damageEffects: buildDamageEffects(field, state, slots, support),
      approachAaaPairs: approachAaaPairBudget(role, effectiveAaaDensity),
      routeDistanceM,
      fullDetail
    };
  });
}
