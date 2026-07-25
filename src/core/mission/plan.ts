import { Db } from "../db/database.js";
import { World } from "../data/loader.js";
import { Rng } from "../util/rng.js";
import { activePilots, readyAircraft, getCampaign, PilotRow, AircraftRow } from "../campaign/state.js";
import type { MissionTemplate, SquadronDef, Side } from "../data/types.js";
import type { WeatherRoll } from "./weather.js";
import { Pt, dist, dir, perp, add, scale, clampToMap, pointAlong, distToPolyline, lerp } from "../util/geo.js";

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
  marking: string;
  payloadId: number;
  isPlayerSeat: boolean;
  personaUser?: string;
}

export interface EnemyFlightPlan {
  squadronId: string;
  typeId: string;
  count: number;
  skill: number;
  route: Array<{ x: number; z: number; altM: number; speedKph: number }>;
}

export interface GroundObjectPlan {
  vehicleTypeId: string;
  x: number;
  z: number;
  headingDeg: number;
  side: Side;
  role: "target" | "aaa" | "friendly";
}

export interface MissionPlan {
  templateId: string;
  templateName: string;
  squadronId: string;
  aircraftTypeId: string;
  date: string;
  timeHHMM: string;
  airStart: boolean;
  homeField: { id: string; name: string; x: number; z: number; heading: number };
  target: { kind: string; x: number; z: number; description: string };
  waypoints: Waypoint[];
  crew: CrewSlot[];
  enemyFlights: EnemyFlightPlan[];
  groundObjects: GroundObjectPlan[];
  weather: WeatherRoll;
  estFlightMin: number;
}

const LENGTH_FACTOR: Record<string, number> = { short: 0.55, medium: 0.8, realistic: 1.0 };

function pickTargetPoint(
  world: World, mapId: string, date: string, template: MissionTemplate, sq: SquadronDef,
  field: Pt, frontShiftM: number, rangeKm: [number, number], rng: Rng
): { pt: Pt; description: string } {
  const map = world.map(mapId);
  const front = world.frontLine(mapId, date).map((p) => ({ x: p.x, z: p.z + frontShiftM }));
  const enemySign = sq.side === "allied" ? map.axisDepthSignZ : -map.axisDepthSignZ;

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

  const town = map.towns.length
    ? map.towns.reduce((best, t) => (dist({ x: t.x, z: t.z }, chosen.pt) < dist({ x: best.x, z: best.z }, chosen.pt) ? t : best), map.towns[0])
    : null;
  const near = town ? ` near ${town.name}` : "";
  const desc: Record<string, string> = {
    patrol_zone: `Patrol sector${near}`,
    enemy_aircraft: `Reported enemy air activity${near}`,
    friendly_flight: `Rendezvous with the escorted flight${near}`,
    ground_units: `Enemy column reported${near}`,
    artillery: `Artillery positions${near}`,
    airfield: `Enemy landing ground${near}`,
    rail: `Rail traffic${near}`,
    convoy: `Supply convoy${near}`,
    bridge: `Bridge crossing${near}`,
    shipping: `River traffic${near}`,
    recon_area: `Photographic objective${near}`,
    front_sector: `Front sector${near}`,
    ferry: `Delivery flight${near}`
  };
  return { pt: chosen.pt, description: desc[template.targetKind] ?? `Objective${near}` };
}

function buildRoute(
  field: { x: number; z: number }, target: Pt, template: MissionTemplate, weather: WeatherRoll,
  cruiseKph: number, lengthFactor: number, airStart: boolean, rng: Rng, mapSize: { x: number; z: number }
): Waypoint[] {
  const [altLo, altHi] = template.altitudeBandM;
  let cruiseAlt = Math.round(rng.range(altLo, altHi) / 100) * 100;
  // Stay under the cloud base with margin when the deck is low.
  if (weather.ceilingM < cruiseAlt + 200) cruiseAlt = Math.max(400, weather.ceilingM - 300);
  const wps: Waypoint[] = [];
  const toTarget = dir(field, target);
  const away = perp(toTarget);

  const startPt = airStart
    ? clampToMap(add(field, scale(toTarget, 3000)), mapSize.x, mapSize.z)
    : { x: field.x, z: field.z };
  wps.push({ ...startPt, altM: airStart ? Math.max(500, Math.round(cruiseAlt * 0.5)) : 0, speedKph: cruiseKph, action: "start", label: airStart ? "Form up" : "Take off" });

  const climbPt = clampToMap(add(field, add(scale(toTarget, 9000 * lengthFactor + 4000), scale(away, rng.range(-4000, 4000)))), mapSize.x, mapSize.z);
  wps.push({ ...climbPt, altM: cruiseAlt, speedKph: cruiseKph, action: "climb", label: "Climb on course" });

  const ingress = clampToMap(lerp(climbPt, target, 0.7), mapSize.x, mapSize.z);
  wps.push({ ...ingress, altM: cruiseAlt, speedKph: cruiseKph, action: "ingress", label: "Ingress point" });

  if (template.targetKind === "patrol_zone" || template.targetKind === "front_sector") {
    const legKm = 8 * lengthFactor + 4;
    const a = clampToMap(add(target, scale(away, legKm * 1000)), mapSize.x, mapSize.z);
    const b = clampToMap(add(target, scale(away, -legKm * 1000)), mapSize.x, mapSize.z);
    wps.push({ ...a, altM: cruiseAlt, speedKph: cruiseKph, action: "patrol", label: "Patrol leg A" });
    wps.push({ ...b, altM: cruiseAlt, speedKph: cruiseKph, action: "patrol", label: "Patrol leg B" });
    wps.push({ ...a, altM: cruiseAlt, speedKph: cruiseKph, action: "patrol", label: "Patrol leg A (2nd pass)" });
  } else {
    const attackAlt = template.payloadKind === "bombs" && template.id.includes("dive") ? Math.min(cruiseAlt, 2500)
      : template.payloadKind === "camera" ? cruiseAlt
      : template.payloadKind === "bombs" ? cruiseAlt
      : Math.min(cruiseAlt, 1200);
    wps.push({ ...target, altM: Math.max(400, attackAlt), speedKph: cruiseKph, action: "target", label: "Objective" });
  }

  const egress = clampToMap(add(field, add(scale(toTarget, 7000), scale(away, rng.range(-3000, 3000)))), mapSize.x, mapSize.z);
  wps.push({ ...egress, altM: Math.max(600, Math.round(cruiseAlt * 0.6)), speedKph: cruiseKph, action: "egress", label: "Egress" });
  wps.push({ x: field.x, z: field.z, altM: 300, speedKph: Math.round(cruiseKph * 0.8), action: "land", label: "Return and land" });
  return wps;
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
  const lengthFactor = LENGTH_FACTOR[camp.prefs.lengthPreset] ?? 0.8;

  const rangeKm: [number, number] = [template.targetRangeKm[0] * lengthFactor, template.targetRangeKm[1] * lengthFactor];
  const { pt: target, description } = pickTargetPoint(world, camp.mapId, camp.currentDate, template, sq, field, camp.frontShiftM, rangeKm, rng);

  // Crew: player persona(s) first, then best available pilots, matched to best airframes.
  const pilots = activePilots(db, campaignId, squadronId);
  const planes = readyAircraft(db, campaignId, squadronId);
  const size = Math.min(rng.int(template.flightSize[0], template.flightSize[1]), planes.length, pilots.length);
  const personas = db.all(
    "SELECT p.user_label, p.pilot_id FROM personas p JOIN pilots pl ON pl.id = p.pilot_id WHERE p.campaign_id=? AND pl.squadron_id=? AND pl.status='active'",
    [campaignId, squadronId]
  );
  const personaByPilot = new Map(personas.map((r) => [String(r.pilot_id), String(r.user_label)]));
  const ordered: PilotRow[] = [
    ...pilots.filter((p) => personaByPilot.has(p.id)),
    ...pilots.filter((p) => !personaByPilot.has(p.id) && p.fatigue < 0.85)
  ].slice(0, Math.max(size, 1));
  const crew: CrewSlot[] = ordered.map((p, i) => {
    const ac: AircraftRow = planes[i];
    const defaultPayload = type.payloads.find((pl) => pl.kind === template.payloadKind) ?? type.payloads[0];
    return {
      pilotId: p.id, pilotName: p.name, aircraftId: ac.id, marking: ac.marking,
      payloadId: defaultPayload.id, isPlayerSeat: personaByPilot.has(p.id),
      personaUser: personaByPilot.get(p.id)
    };
  });

  const waypoints = buildRoute(field, target, template, weather, type.cruiseKph, lengthFactor, camp.prefs.airStart, rng, { x: map.sizeX, z: map.sizeZ });

  // Enemy response scales with slider, template and how deep the target sits.
  const enemyFlights: EnemyFlightPlan[] = [];
  const oppSquadrons = world.squadronsOnMap(camp.mapId).filter((s) => s.side !== sq.side && s.role === "fighter");
  const front = world.frontLine(camp.mapId, camp.currentDate);
  const depthKm = distToPolyline(target, front).d / 1000;
  let responseP = 0.25 + camp.prefs.enemyDensity * 0.55 + Math.min(0.2, depthKm / 100);
  if (template.targetKind === "enemy_aircraft") responseP = 1;
  if (oppSquadrons.length && rng.chance(responseP)) {
    const esq = rng.pick(oppSquadrons);
    const etype = world.squadronAircraftType(esq, camp.currentDate);
    const count = rng.int(2, template.targetKind === "enemy_aircraft" ? 4 : 3);
    const eAlt = Math.max(600, Math.min(weather.ceilingM - 200, waypoints[3]?.altM ?? 2000) + rng.int(-300, 500));
    const off = { x: rng.range(-6000, 6000), z: rng.range(-6000, 6000) };
    const e1 = clampToMap(add(target, off), map.sizeX, map.sizeZ);
    const e2 = clampToMap(add(target, scale(off, -1)), map.sizeX, map.sizeZ);
    enemyFlights.push({
      squadronId: esq.id, typeId: etype.id, count,
      skill: Math.min(1, esq.quality * 0.6 + camp.prefs.enemySkill * 0.5 + rng.range(-0.1, 0.1)),
      route: [
        { ...e1, altM: eAlt, speedKph: etype.cruiseKph },
        { ...e2, altM: eAlt, speedKph: etype.cruiseKph },
        { ...e1, altM: eAlt, speedKph: etype.cruiseKph }
      ]
    });
  }

  // Ground objects: targets for strike profiles, AAA screen by density.
  const groundObjects: GroundObjectPlan[] = [];
  const enemySide: Side = sq.side === "allied" ? "axis" : "allied";
  const groundKinds: Record<string, "truck" | "armor" | "artillery" | "train" | "ship" | null> = {
    ground_units: "armor", convoy: "truck", rail: "train", artillery: "artillery",
    airfield: "truck", bridge: "truck", shipping: "ship"
  };
  const gk = groundKinds[template.targetKind] ?? null;
  if (gk) {
    const pool = world.vehiclesFor(enemySide, gk, map.id).length ? world.vehiclesFor(enemySide, gk, map.id) : world.vehiclesFor(enemySide, "truck", map.id);
    if (pool.length) {
      const n = rng.int(4, 7);
      const lineDir = rng.range(0, Math.PI * 2);
      for (let i = 0; i < n; i++) {
        const p = clampToMap(add(target, { x: Math.cos(lineDir) * i * 90 + rng.range(-40, 40), z: Math.sin(lineDir) * i * 90 + rng.range(-40, 40) }), map.sizeX, map.sizeZ);
        groundObjects.push({ vehicleTypeId: rng.pick(pool).id, x: p.x, z: p.z, headingDeg: Math.round((lineDir * 180) / Math.PI), side: enemySide, role: "target" });
      }
    }
  }
  const aaaPool = world.vehiclesFor(enemySide, "aaa", map.id);
  const aaaCount = Math.round(camp.prefs.aaaDensity * (gk ? 5 : 2.6));
  for (let i = 0; i < aaaCount && aaaPool.length; i++) {
    const p = clampToMap(add(target, { x: rng.range(-1400, 1400), z: rng.range(-1400, 1400) }), map.sizeX, map.sizeZ);
    groundObjects.push({ vehicleTypeId: rng.pick(aaaPool).id, x: p.x, z: p.z, headingDeg: rng.int(0, 359), side: enemySide, role: "aaa" });
  }

  // Distance-based duration estimate.
  let routeM = 0;
  for (let i = 0; i < waypoints.length - 1; i++) routeM += dist(waypoints[i], waypoints[i + 1]);
  const estFlightMin = Math.round((routeM / 1000 / type.cruiseKph) * 60 + (camp.prefs.airStart ? 4 : 10));

  const hour = template.night ? rng.int(20, 22) : rng.int(7, 15);
  return {
    templateId: template.id, templateName: template.name, squadronId, aircraftTypeId: type.id,
    date: camp.currentDate, timeHHMM: `${String(hour).padStart(2, "0")}:${String(rng.int(0, 5) * 10).padStart(2, "0")}`,
    airStart: camp.prefs.airStart,
    homeField: { id: field.id, name: field.name, x: field.x, z: field.z, heading: field.heading },
    target: { kind: template.targetKind, x: target.x, z: target.z, description },
    waypoints, crew, enemyFlights, groundObjects, weather, estFlightMin
  };
}
