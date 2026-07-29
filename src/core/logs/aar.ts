import { World } from "../data/loader.js";
import type { MissionPlan } from "../mission/plan.js";
import { LogSet, extractEvents, ticksToMinutes, trimAfterMissionEnd } from "./parse.js";
import { matchCrewName } from "./identity.js";
import { distToPolyline } from "../util/geo.js";

/** After-action report derived from mission logs. Matching is name-based: the writer
 *  names each Airplane "<pilot> <marking>" (legacy "<pilot> — <marking>" accepted),
 *  so log NAMEs map back to crew slots via the shared identity matcher. */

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

export interface LoadoutIntegrityCheck {
  pilotId: string;
  pilotName: string;
  status: "verified" | "mismatch" | "unverified";
  expected: {
    aircraftType: string;
    payloadId: number;
    wmMask: number;
    fuel: number;
  };
  observed?: {
    aircraftType: string;
    payloadId?: number;
    wmMask?: number;
    fuel?: number;
  };
  violations: Array<{
    field: "aircraft" | "payload" | "weapon_mask" | "fuel";
    expected: string;
    observed: string;
  }>;
}

export type CrewMatchReason = "absent" | "name_mismatch" | "marking_mismatch" | "ambiguous";

/** Why a crew slot could not be tied to any aircraft in the log set. Unmatched
 *  seats are warn-only: they never receive invented takeoff or kill credit. */
export interface CrewMatchDiagnostic {
  pilotId: string;
  pilotName: string;
  marking: string;
  isPlayerSeat: boolean;
  reason: CrewMatchReason;
  detail: string;
}

export interface AarSummary {
  matchedMissionFile: string;
  durationMin: number;
  crew: CrewOutcome[];
  friendlyEvents: string[];
  objectiveResults: Array<{ success: boolean; coalition: number }>;
  enemyAircraftDowned: number;
  groundTargetsDestroyed: number;
  /** Optional for reports and fixtures created before configuration verification existed. */
  loadoutIntegrity?: LoadoutIntegrityCheck[];
  /** Optional for reports created before structured crew-match diagnostics existed. */
  crewMatchDiagnostics?: CrewMatchDiagnostic[];
  unmatchedNote?: string;
}

const ALLIED_COUNTRIES = new Set([101, 102, 103]);
const AXIS_COUNTRIES = new Set([201]);

function sideForCountry(country: number): "allied" | "axis" | null {
  if (ALLIED_COUNTRIES.has(country)) return "allied";
  if (AXIS_COUNTRIES.has(country)) return "axis";
  return null;
}

function logLineKey(line: LogSet["lines"][number]): string {
  return JSON.stringify([
    line.tick,
    line.atype,
    Object.entries(line.kv).sort(([a], [b]) => a.localeCompare(b)),
    line.pos ? [line.pos.x, line.pos.y, line.pos.z] : null
  ]);
}

/** Merge coop log sets while retaining each distinct event only once. Host and
 * client logs commonly repeat the same world-event stream. */
export function mergeLogSets(sets: LogSet[]): LogSet {
  if (sets.length === 0) throw new Error("At least one IL-2 log set is required.");
  const seen = new Set<string>();
  const lines = sets
    .flatMap((set) => trimAfterMissionEnd(set.lines))
    .filter((line) => {
      const key = logLineKey(line);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.tick - b.tick);
  return {
    key: sets.map((set) => set.key).join("+"),
    files: sets.flatMap((set) => set.files),
    hash: sets.map((set) => set.hash).join("+"),
    missionFile: sets.find((set) => set.missionFile)?.missionFile ?? "",
    gameDate: sets.find((set) => set.gameDate)?.gameDate,
    lines
  };
}

export function buildAar(world: World, plan: MissionPlan, set: LogSet, mapId: string, planDate: string): AarSummary {
  const ev = extractEvents(set);
  const front = world.frontLine(mapId, planDate);
  const sq = world.squadron(plan.squadronId);

  // Map log plane objects to crew slots by the "<pilot> <marking>" Plane Name the
  // exporter writes (the shared matcher also accepts legacy "<pilot> — <marking>",
  // diacritic-scrubbed, and truncated log names).
  const planeIdBySlot = new Map<string, number>();
  const usedPlaneIds = new Set<number>();
  const ambiguousSlots = new Map<string, string>();
  const planeObjects = [...ev.objects.entries()]
    .filter(([, obj]) => obj.name !== "" && !/bot/i.test(obj.type));
  for (const slot of plan.crew) {
    const candidates = planeObjects.filter(([id, obj]) =>
      !usedPlaneIds.has(id) && matchCrewName(obj.name, slot.pilotName, slot.marking) === "full"
    );
    if (candidates.length === 1) {
      planeIdBySlot.set(slot.pilotId, candidates[0][0]);
      usedPlaneIds.add(candidates[0][0]);
    } else if (candidates.length > 1) {
      ambiguousSlots.set(slot.pilotId, candidates.map(([, obj]) => `"${obj.name}"`).join(", "));
    }
  }
  // Fallback: player planes reported by AType:10 (NAME there is the player's
  // account or crew name, so a pilot-name-only match is accepted).
  for (const pp of ev.playerPlanes) {
    for (const slot of plan.crew) {
      if (planeIdBySlot.has(slot.pilotId) || usedPlaneIds.has(pp.planeId)) continue;
      const quality = matchCrewName(pp.name, slot.pilotName, slot.marking);
      if (quality === "full" || quality === "name_only") {
        planeIdBySlot.set(slot.pilotId, pp.planeId);
        usedPlaneIds.add(pp.planeId);
        ambiguousSlots.delete(slot.pilotId);
      }
    }
  }
  const unmatchedPlayerSlots = plan.crew.filter((slot) =>
    slot.isPlayerSeat && !planeIdBySlot.has(slot.pilotId)
  );
  const unmatchedPlayerPlanes = ev.playerPlanes.filter((plane) =>
    !usedPlaneIds.has(plane.planeId)
  );
  if (unmatchedPlayerSlots.length === 1 && unmatchedPlayerPlanes.length === 1) {
    planeIdBySlot.set(unmatchedPlayerSlots[0].pilotId, unmatchedPlayerPlanes[0].planeId);
    usedPlaneIds.add(unmatchedPlayerPlanes[0].planeId);
    ambiguousSlots.delete(unmatchedPlayerSlots[0].pilotId);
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
  const crewPlaneIds = new Set([...planeIdBySlot.values()]);
  const isKnownFriendlyTarget = (id: number): boolean => {
    if (crewPlaneIds.has(id)) return true;
    const target = ev.objects.get(id);
    return target ? sideForCountry(target.country) === sq.side : false;
  };
  const friendlyFireEvents: string[] = [];

  const crew: CrewOutcome[] = plan.crew.map((slot) => {
    const matchedPlaneId = planeIdBySlot.get(slot.pilotId);
    const planeId = matchedPlaneId ?? -999;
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
      if (isKnownFriendlyTarget(kk.targetId)) {
        friendlyFireEvents.push(
          `Friendly-fire incident: ${slot.pilotName} destroyed friendly ${t.label}.`
        );
        continue;
      }
      (t.isPlane ? air : ground).push({ targetType: t.label, minute: ticksToMinutes(kk.tick) });
    }
    return {
      pilotId: slot.pilotId,
      pilotName: slot.pilotName,
      marking: slot.marking,
      isPlayerSeat: slot.isPlayerSeat,
      tookOff: matchedPlaneId !== undefined &&
        (plan.airStart || ev.takeoffs.some((t) => t.planeId === planeId)),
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

  const enemyAircraftDowned = ev.kills.filter((kk) => {
    const t = ev.objects.get(kk.targetId);
    return t &&
      isPlaneId(kk.targetId) &&
      !isKnownFriendlyTarget(kk.targetId) &&
      crewPlaneIds.has(kk.attackerId);
  }).length;
  const groundTargetsDestroyed = ev.kills.filter((kk) => {
    const t = ev.objects.get(kk.targetId);
    return t &&
      !isPlaneId(kk.targetId) &&
      !/bot/i.test(t.type) &&
      !isKnownFriendlyTarget(kk.targetId) &&
      crewPlaneIds.has(kk.attackerId);
  }).length;

  const normalizeType = (value: string): string =>
    value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const expectedFuel = plan.fieldService?.startingFuelFraction ?? 0.75;
  const loadoutIntegrity: LoadoutIntegrityCheck[] = plan.crew
    .filter((slot) => slot.isPlayerSeat)
    .map((slot) => {
      const type = world.aircraftType(slot.aircraftTypeId ?? plan.aircraftTypeId);
      const payload = type.payloads.find((candidate) => candidate.id === slot.payloadId)
        ?? type.payloads[0];
      const planeId = planeIdBySlot.get(slot.pilotId);
      const observed = planeId === undefined
        ? undefined
        : ev.playerPlanes.find((plane) => plane.planeId === planeId);
      const expected: LoadoutIntegrityCheck["expected"] = {
        aircraftType: type.name,
        payloadId: payload.id,
        wmMask: payload.wmMask,
        fuel: expectedFuel
      };
      if (!observed) {
        return {
          pilotId: slot.pilotId,
          pilotName: slot.pilotName,
          status: "unverified" as const,
          expected,
          violations: []
        };
      }

      const violations: LoadoutIntegrityCheck["violations"] = [];
      const aircraftTypeObserved = observed.type.trim().length > 0;
      if (
        aircraftTypeObserved &&
        normalizeType(observed.type) !== normalizeType(type.name)
      ) {
        violations.push({
          field: "aircraft",
          expected: type.name,
          observed: observed.type || "not reported"
        });
      }
      if (observed.payloadId !== undefined && observed.payloadId !== payload.id) {
        violations.push({
          field: "payload",
          expected: String(payload.id),
          observed: String(observed.payloadId)
        });
      }
      if (observed.wmMask !== undefined && observed.wmMask !== payload.wmMask) {
        violations.push({
          field: "weapon_mask",
          expected: String(payload.wmMask),
          observed: String(observed.wmMask)
        });
      }
      if (observed.fuel !== undefined && Math.abs(observed.fuel - expectedFuel) > 0.02) {
        violations.push({
          field: "fuel",
          expected: `${Math.round(expectedFuel * 100)}%`,
          observed: `${Math.round(observed.fuel * 100)}%`
        });
      }
      const incomplete = !aircraftTypeObserved ||
        observed.payloadId === undefined ||
        observed.wmMask === undefined ||
        observed.fuel === undefined;
      return {
        pilotId: slot.pilotId,
        pilotName: slot.pilotName,
        status: violations.length
          ? "mismatch" as const
          : incomplete
            ? "unverified" as const
            : "verified" as const,
        expected,
        observed: {
          aircraftType: observed.type,
          payloadId: observed.payloadId,
          wmMask: observed.wmMask,
          fuel: observed.fuel
        },
        violations
      };
    });

  const friendlyEvents: string[] = [...friendlyFireEvents];
  for (const c of crew) {
    if (c.pilotDied) friendlyEvents.push(`${c.pilotName} was killed in action.`);
    else if (c.bailedOut) friendlyEvents.push(`${c.pilotName} bailed out ${c.bailedOverEnemy ? "over enemy territory" : "over friendly lines"}.`);
    else if (c.planeLost) friendlyEvents.push(`${c.pilotName}'s aircraft (${c.marking}) was lost.`);
    else if (c.planeDamaged > 0.25) friendlyEvents.push(`${c.pilotName} brought ${c.marking} back with significant damage.`);
  }

  const duration = ev.missionEndTick !== null
    ? ticksToMinutes(ev.missionEndTick)
    : ticksToMinutes(Math.max(0, ...set.lines.map((l) => l.tick)));
  // Structured per-seat reasons for unmatched crew. Warn-only: unmatched seats
  // keep tookOff=false and never receive invented credit.
  const loggedNames = [
    ...planeObjects.map(([, obj]) => ({ name: obj.name, country: obj.country })),
    ...ev.playerPlanes.map((plane) => ({ name: plane.name, country: plane.country }))
  ].filter((entry) => entry.name !== "");
  const crewMatchDiagnostics: CrewMatchDiagnostic[] = plan.crew
    .filter((slot) => !planeIdBySlot.has(slot.pilotId))
    .map((slot) => {
      const base = {
        pilotId: slot.pilotId,
        pilotName: slot.pilotName,
        marking: slot.marking,
        isPlayerSeat: slot.isPlayerSeat
      };
      const ambiguous = ambiguousSlots.get(slot.pilotId);
      if (ambiguous !== undefined) {
        return { ...base, reason: "ambiguous" as const,
          detail: `Multiple log aircraft match this crew slot: ${ambiguous}.` };
      }
      const quality = (name: string) => matchCrewName(name, slot.pilotName, slot.marking);
      const claimed = loggedNames.find((entry) => quality(entry.name) === "full");
      if (claimed) {
        return { ...base, reason: "ambiguous" as const,
          detail: `Log aircraft "${claimed.name}" matches but was already claimed by another crew slot.` };
      }
      const nameOnly = loggedNames.find((entry) => quality(entry.name) === "name_only");
      if (nameOnly) {
        return { ...base, reason: "marking_mismatch" as const,
          detail: `Log aircraft "${nameOnly.name}" matches the pilot but not marking "${slot.marking}".` };
      }
      // Marking-token hits only count from same-side aircraft; enemy type names
      // like "Bf 109 F-4" would otherwise shadow a genuinely absent wingman.
      const markingOnly = loggedNames.find((entry) =>
        sideForCountry(entry.country) === sq.side && quality(entry.name) === "marking_only"
      );
      if (markingOnly) {
        return { ...base, reason: "name_mismatch" as const,
          detail: `Log aircraft "${markingOnly.name}" carries marking "${slot.marking}" but a different pilot name.` };
      }
      return { ...base, reason: "absent" as const,
        detail: "No aircraft with this name appears in the log set. Single-player logs often omit AI wingmen; this seat gets no takeoff or kill credit." };
    });
  const reasonLabel: Record<CrewMatchReason, string> = {
    absent: "not in logs",
    name_mismatch: "pilot name differs",
    marking_mismatch: "marking differs",
    ambiguous: "ambiguous match"
  };
  const unmatchedNote = crewMatchDiagnostics.length === 0
    ? undefined
    : crewMatchDiagnostics.length === plan.crew.length
      ? "No flight aircraft could be matched in this log set — is this the right mission's log?"
      : `Some flight aircraft could not be matched in this log set: ${
        crewMatchDiagnostics.map((d) => `${d.pilotName} (${reasonLabel[d.reason]})`).join(", ")
      }. Unmatched crew received no takeoff credit.`;

  return {
    matchedMissionFile: set.missionFile,
    durationMin: duration,
    crew,
    friendlyEvents,
    objectiveResults: ev.objectives.map((o) => ({ success: o.success, coalition: o.coalition })),
    enemyAircraftDowned,
    groundTargetsDestroyed,
    loadoutIntegrity,
    crewMatchDiagnostics,
    unmatchedNote
  };
}
