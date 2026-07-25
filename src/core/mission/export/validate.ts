import { World } from "../../data/loader.js";
import type { MissionPlan } from "../plan.js";

export interface ValidationIssue {
  level: "error" | "warning";
  code: string;
  message: string;
}

/** Pre-export checks so failures happen here, with a readable message, instead of a
 *  cryptic in-game load error. `ownedPacks` comes from Settings ("Content owned"). */
export function validatePlan(world: World, plan: MissionPlan, mapId: string, ownedPacks: string[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const owned = new Set(ownedPacks.map((p) => p.toUpperCase()));

  const need = (pack: string, what: string) => {
    if (!owned.has(pack.toUpperCase())) {
      issues.push({
        level: "error",
        code: "content-missing",
        message: `${what} requires the "${pack}" content pack, which is not marked as owned in Settings. ` +
          `Either mark it owned (if you have it) or regenerate the mission.`
      });
    }
  };

  const type = world.aircraftType(plan.aircraftTypeId);
  need(type.contentPack, `Player aircraft ${type.name}`);
  for (const ef of plan.enemyFlights) {
    const et = world.aircraftType(ef.typeId);
    need(et.contentPack, `Enemy aircraft ${et.name}`);
  }
  for (const g of plan.groundObjects) {
    const vt = world.ds.vehicles.find((v) => v.id === g.vehicleTypeId);
    if (vt) need(vt.contentPack, `Ground object ${vt.name}`);
  }

  try {
    world.map(mapId);
  } catch {
    issues.push({ level: "error", code: "map-missing", message: `Map "${mapId}" is not present in the loaded dataset.` });
  }

  if (plan.crew.length === 0) {
    issues.push({ level: "error", code: "no-crew", message: "No pilots or serviceable aircraft could be assigned. Check the roster and inventory." });
  }
  const seenAc = new Set<string>();
  const seenPilot = new Set<string>();
  for (const c of plan.crew) {
    if (seenAc.has(c.aircraftId)) issues.push({ level: "error", code: "dup-aircraft", message: `Aircraft ${c.marking} assigned twice.` });
    if (seenPilot.has(c.pilotId)) issues.push({ level: "error", code: "dup-pilot", message: `${c.pilotName} assigned to two aircraft.` });
    seenAc.add(c.aircraftId);
    seenPilot.add(c.pilotId);
  }
  if (!plan.crew.some((c) => c.isPlayerSeat)) {
    issues.push({ level: "warning", code: "no-player-seat", message: "No player persona is seated in this flight; the mission will be all-AI." });
  }
  if (plan.waypoints.length < 3) {
    issues.push({ level: "error", code: "route-short", message: "Route has fewer than three waypoints." });
  }
  if (plan.weather.ceilingM < 350) {
    issues.push({ level: "warning", code: "low-ceiling", message: `Cloud base is only ${plan.weather.ceilingM} m — expect hard instrument conditions.` });
  }
  return issues;
}
