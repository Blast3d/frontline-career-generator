import { World } from "../data/loader.js";
import type { MissionPlan } from "../mission/plan.js";
import { LogSet, extractEvents, ticksToMinutes } from "./parse.js";
import { distToPolyline } from "../util/geo.js";

/** After-action report derived from mission logs. Matching is name-based: the writer
 *  names each Airplane "<pilot> — <marking>", so log NAMEs map back to crew slots. */

export interface CrewOutcome {
  pilotId: string;
  pilotName: string;
  marking: string;
  isPlayerSeat: boolean;
  tookOff: boolean;
  landed: boolean;
  bailedOut: boolean;
  bailedOverEnemy: boolean;
  planeLost: boolean;
  planeDamaged: number;      // cumulative damage fraction 0..1+
  pilotDied: boolean;
  airKills: Array<{ targetType: string; minute: number }>;
  groundKills: Array<{ targetType: string; minute: number }>;
}

export interface AarSummary {
  matchedMissionFile: string;
  durationMin: number;
  crew: CrewOutcome[];
  friendlyEvents: string[];
  objectiveResults: Array<{ success: boolean; coalition: number }>;
  enemyAircraftDowned: number;
  groundTargetsDestroyed: number;
  unmatchedNote?: string;
}

export function buildAar(world: World, plan: MissionPlan, set: LogSet, mapId: string, planDate: string): AarSummary {
  const ev = extractEvents(set);
  const front = world.frontLine(mapId, planDate);
  const sq = world.squadron(plan.squadronId);

  // Map log plane objects to crew slots by the "<pilot> — <marking>" name we wrote.
  const planeIdBySlot = new Map<string, number>();
  for (const [id, obj] of ev.objects) {
    for (const slot of plan.crew) {
      if (obj.name.startsWith(slot.pilotName) && obj.name.includes(slot.marking)) {
        planeIdBySlot.set(slot.pilotId, id);
      }
    }
  }
  // Fallback: player planes reported by AType:10.
  for (const pp of ev.playerPlanes) {
    for (const slot of plan.crew) {
      if (!planeIdBySlot.has(slot.pilotId) && pp.name.startsWith(slot.pilotName)) {
        planeIdBySlot.set(slot.pilotId, pp.planeId);
      }
    }
  }

  const damageByTarget = new Map<number, number>();
  for (const d of ev.damages) {
    damageByTarget.set(d.targetId, (damageByTarget.get(d.targetId) ?? 0) + d.amount);
  }
  const killedIds = new Set(ev.kills.map((kk) => kk.targetId));
  const pilotBotForPlane = (planeId: number): number | null => {
    for (const [id, o] of ev.objects) if (o.parentId === planeId && /bot/i.test(o.type)) return id;
    const pp = ev.playerPlanes.find((p) => p.planeId === planeId);
    return pp ? pp.pilotBotId : null;
  };

  // Dataset-aware classification: log TYPE strings are display names ("Bf 109 F-4",
  // "Opel Blitz"), so cross-check known aircraft and vehicle names before trusting
  // the parser's pattern heuristic. Prefix matching tolerates suffixes like "… truck".
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const acNames = world.ds.aircraft.map((a) => norm(a.name));
  const vehNames = world.ds.vehicles.map((v) => norm(v.name));
  const isPlaneId = (id: number): boolean => {
    const o = ev.objects.get(id);
    if (!o || /bot/i.test(o.type)) return false;
    const t = norm(o.type);
    if (!t) return false;
    if (acNames.some((n) => n === t)) return true;
    if (vehNames.some((n) => n === t)) return false;
    if (vehNames.some((n) => n.startsWith(t) || t.startsWith(n))) return false;
    if (acNames.some((n) => n.startsWith(t) || t.startsWith(n))) return true;
    return o.isPlane;
  };

  const describeTarget = (id: number): { label: string; isPlane: boolean } => {
    const o = ev.objects.get(id);
    if (!o) return { label: "unidentified object", isPlane: false };
    return { label: o.type || "object", isPlane: isPlaneId(id) };
  };

  const crew: CrewOutcome[] = plan.crew.map((slot) => {
    const planeId = planeIdBySlot.get(slot.pilotId) ?? -999;
    const botId = planeId >= 0 ? pilotBotForPlane(planeId) : null;
    const bail = ev.bailouts.find((b) => b.parentId === planeId || (botId !== null && b.botId === botId));
    let bailedOverEnemy = false;
    if (bail?.pos) {
      // crude side check: offset from front along Z tells which territory the chute is in
      const near = distToPolyline({ x: bail.pos.x, z: bail.pos.z }, front);
      const map = world.map(mapId);
      const signToAxis = Math.sign((bail.pos.z - near.pt.z) * map.axisDepthSignZ);
      bailedOverEnemy = sq.side === "allied" ? signToAxis > 0 : signToAxis < 0;
    }
    const kills = ev.kills.filter((kk) => kk.attackerId === planeId);
    const air: CrewOutcome["airKills"] = [];
    const ground: CrewOutcome["groundKills"] = [];
    for (const kk of kills) {
      const t = describeTarget(kk.targetId);
      if (/bot/i.test(t.label)) continue; // crew casualties inside a killed vehicle
      (t.isPlane ? air : ground).push({ targetType: t.label, minute: ticksToMinutes(kk.tick) });
    }
    return {
      pilotId: slot.pilotId,
      pilotName: slot.pilotName,
      marking: slot.marking,
      isPlayerSeat: slot.isPlayerSeat,
      tookOff: plan.airStart || ev.takeoffs.some((t) => t.planeId === planeId),
      landed: ev.landings.some((l) => l.planeId === planeId),
      bailedOut: Boolean(bail),
      bailedOverEnemy,
      planeLost: killedIds.has(planeId) || Boolean(bail),
      planeDamaged: Math.min(1.2, damageByTarget.get(planeId) ?? 0),
      pilotDied: botId !== null && killedIds.has(botId),
      airKills: air,
      groundKills: ground
    };
  });

  const crewPlaneIds = new Set([...planeIdBySlot.values()]);
  const enemyAircraftDowned = ev.kills.filter((kk) => {
    const t = ev.objects.get(kk.targetId);
    return t && isPlaneId(kk.targetId) && !crewPlaneIds.has(kk.targetId) && crewPlaneIds.has(kk.attackerId);
  }).length;
  const groundTargetsDestroyed = ev.kills.filter((kk) => {
    const t = ev.objects.get(kk.targetId);
    return t && !isPlaneId(kk.targetId) && !/bot/i.test(t.type) && crewPlaneIds.has(kk.attackerId);
  }).length;

  const friendlyEvents: string[] = [];
  for (const c of crew) {
    if (c.pilotDied) friendlyEvents.push(`${c.pilotName} was killed in action.`);
    else if (c.bailedOut) friendlyEvents.push(`${c.pilotName} bailed out ${c.bailedOverEnemy ? "over enemy territory" : "over friendly lines"}.`);
    else if (c.planeLost) friendlyEvents.push(`${c.pilotName}'s aircraft (${c.marking}) was lost.`);
    else if (c.planeDamaged > 0.25) friendlyEvents.push(`${c.pilotName} brought ${c.marking} back with significant damage.`);
  }

  const duration = ev.missionEndTick !== null
    ? ticksToMinutes(ev.missionEndTick)
    : ticksToMinutes(Math.max(0, ...set.lines.map((l) => l.tick)));

  return {
    matchedMissionFile: set.missionFile,
    durationMin: duration,
    crew,
    friendlyEvents,
    objectiveResults: ev.objectives.map((o) => ({ success: o.success, coalition: o.coalition })),
    enemyAircraftDowned,
    groundTargetsDestroyed,
    unmatchedNote: planeIdBySlot.size === 0
      ? "No flight aircraft could be matched in this log set — is this the right mission's log?"
      : undefined
  };
}
