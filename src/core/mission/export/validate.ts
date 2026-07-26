import { World } from "../../data/loader.js";
import { formatAltitude, type UnitSystem } from "../../util/units.js";
import {
  isVerifiedAirfieldSupportAsset,
  STATIC_AIRCRAFT_BASENAME,
  type ParkingSize
} from "../airfieldPopulation.js";
import {
  airfieldMovementClearance,
  RUNWAY_SCENERY_CLEARANCE_M,
  TAXI_SCENERY_CLEARANCE_M
} from "../airfieldGeometry.js";
import type { MissionPlan } from "../plan.js";

export interface ValidationIssue {
  level: "error" | "warning";
  code: string;
  message: string;
}

/** Pre-export checks so failures happen here, with a readable message, instead of a
 *  cryptic in-game load error. `ownedPacks` comes from Settings ("Content owned"). */
export function validatePlan(
  world: World,
  plan: MissionPlan,
  mapId: string,
  ownedPacks: string[],
  units: UnitSystem = "metric"
): ValidationIssue[] {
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

  const playerTypeIds = new Set(
    plan.crew.map((slot) => slot.aircraftTypeId ?? plan.aircraftTypeId)
  );
  for (const typeId of playerTypeIds) {
    const type = world.aircraftType(typeId);
    need(type.contentPack, `Player aircraft ${type.name}`);
  }
  for (const ef of plan.enemyFlights) {
    const et = world.aircraftType(ef.typeId);
    need(et.contentPack, `Enemy aircraft ${et.name}`);
  }
  const ambientFlights = plan.ambientFlights ?? [];
  const ambientFlightIds = new Set<string>();
  for (const [flightIndex, flight] of ambientFlights.entries()) {
    const aircraft = world.aircraftType(flight.typeId);
    need(aircraft.contentPack, `Ambient aircraft ${aircraft.name}`);
    if (flight.flightId) {
      if (ambientFlightIds.has(flight.flightId)) {
        issues.push({
          level: "error",
          code: "ambient-flight-id-duplicate",
          message: `Ambient flight id "${flight.flightId}" is duplicated.`
        });
      }
      ambientFlightIds.add(flight.flightId);
    }
    if (flight.route.length < 2) {
      issues.push({
        level: "error",
        code: "ambient-route-short",
        message: `${aircraft.name} ambient activity has fewer than two route points.`
      });
    }
    if (flight.attack.routeIndex < 1 || flight.attack.routeIndex >= flight.route.length) {
      issues.push({
        level: "error",
        code: "ambient-attack-route",
        message: `${aircraft.name} ambient attack is not attached to a valid route point.`
      });
    }
    if (flight.coverTargetFlightId) {
      const targetIndex = ambientFlights.findIndex((candidate) =>
        candidate.flightId === flight.coverTargetFlightId
      );
      if (targetIndex < 0 || targetIndex >= flightIndex) {
        issues.push({
          level: "error",
          code: "ambient-cover-target",
          message: `${aircraft.name} escort does not follow a previously defined cover target.`
        });
      }
      if (
        !Number.isFinite(flight.coverDurationSec) ||
        (flight.coverDurationSec ?? 0) <= 0 ||
        (flight.coverUntilRouteIndex ?? 0) < 2 ||
        (flight.coverUntilRouteIndex ?? 0) >= flight.route.length
      ) {
        issues.push({
          level: "error",
          code: "ambient-cover-sequence",
          message: `${aircraft.name} escort has an invalid cover duration or egress route point.`
        });
      }
    }
  }
  if (plan.playerCover) {
    if (!ambientFlightIds.has(plan.playerCover.targetFlightId)) {
      issues.push({
        level: "error",
        code: "player-cover-target",
        message: `Player cover assignment references missing flight "${plan.playerCover.targetFlightId}".`
      });
    }
    if (
      plan.playerCover.startWaypointIndex < 1 ||
      plan.playerCover.startWaypointIndex >= plan.waypoints.length - 1 ||
      plan.playerCover.resumeWaypointIndex <= plan.playerCover.startWaypointIndex ||
      plan.playerCover.resumeWaypointIndex >= plan.waypoints.length ||
      !Number.isFinite(plan.playerCover.durationSec) ||
      plan.playerCover.durationSec <= 0
    ) {
      issues.push({
        level: "error",
        code: "player-cover-sequence",
        message: "Player cover assignment has an invalid rendezvous, egress, or duration."
      });
    }
  }
  for (const g of plan.groundObjects) {
    const vt = world.ds.vehicles.find((v) => v.id === g.vehicleTypeId);
    if (vt) need(vt.contentPack, `Ground object ${vt.name}`);
  }
  const parkingSizeRank: Record<ParkingSize, number> = { small: 0, medium: 1, large: 2 };
  const checkedStaticTypes = new Set<string>();
  for (const population of plan.airfieldPopulations ?? []) {
    let field;
    try {
      field = world.airfield(population.airfieldId);
    } catch {
      issues.push({
        level: "error",
        code: "airfield-population-field",
        message: `Airfield population references unknown field "${population.airfieldId}".`
      });
      continue;
    }
    const slots = new Map(population.parkingSlots.map((slot) => [slot.id, slot]));
    const usedSlots = new Set<string>();
    for (const aircraft of population.staticAircraft) {
      let aircraftType;
      try {
        aircraftType = world.aircraftType(aircraft.typeId);
      } catch {
        issues.push({
          level: "error",
          code: "airfield-static-type",
          message: `${field.name} references unknown parked aircraft "${aircraft.typeId}".`
        });
        continue;
      }
      if (!checkedStaticTypes.has(aircraftType.id)) {
        need(aircraftType.contentPack, `Parked aircraft ${aircraftType.name}`);
        checkedStaticTypes.add(aircraftType.id);
      }
      if (!STATIC_AIRCRAFT_BASENAME[aircraftType.id]) {
        issues.push({
          level: "error",
          code: "airfield-static-asset",
          message: `${aircraftType.name} has no verified IL-2 static-aircraft asset.`
        });
      }
      const slot = slots.get(aircraft.slotId);
      if (!slot) {
        issues.push({
          level: "error",
          code: "airfield-parking-slot",
          message: `${field.name} parked ${aircraftType.name} is not assigned to a prepared slot.`
        });
        continue;
      }
      if (usedSlots.has(slot.id)) {
        issues.push({
          level: "error",
          code: "airfield-parking-occupied",
          message: `${field.name} prepared slot "${slot.id}" is occupied more than once.`
        });
      }
      usedSlots.add(slot.id);
      if (parkingSizeRank[aircraft.size] > parkingSizeRank[slot.maxSize]) {
        issues.push({
          level: "error",
          code: "airfield-parking-size",
          message: `${aircraftType.name} is too large for prepared slot "${slot.id}" at ${field.name}.`
        });
      }
    }
    for (const support of population.support) {
      if (!isVerifiedAirfieldSupportAsset(support.asset)) {
        issues.push({
          level: "error",
          code: "airfield-support-asset",
          message: `${field.name} ${support.label} uses an unverified IL-2 asset.`
        });
      }
      const clearance = airfieldMovementClearance(field, support);
      const runwayClearanceM = support.verifiedPlacement ? 15 : RUNWAY_SCENERY_CLEARANCE_M;
      const taxiClearanceM = support.verifiedPlacement ? 15 : TAXI_SCENERY_CLEARANCE_M;
      if (
        clearance.runwayM < runwayClearanceM ||
        clearance.taxiM < taxiClearanceM
      ) {
        issues.push({
          level: "error",
          code: "airfield-movement-obstruction",
          message: `${field.name} ${support.label} obstructs the runway or a verified taxi route.`
        });
      }
    }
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
    issues.push({ level: "warning", code: "low-ceiling", message: `Cloud base is only ${formatAltitude(plan.weather.ceilingM, units)} — expect hard instrument conditions.` });
  }
  return issues;
}
