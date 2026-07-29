import { World } from "../../data/loader.js";
import { dist, distToPolyline } from "../../util/geo.js";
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
import {
  eligibleMissionSquadrons,
  eligibleMissionVehicles
} from "../eligibility.js";
import type { MissionPlan } from "../plan.js";
import { theaterProfileForMap } from "../../config/theaterProfiles.js";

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
  const map = world.map(mapId);
  if (map.status !== "active") {
    issues.push({
      level: "error",
      code: "map-not-ready",
      message: `${map.name} is scaffolded but does not yet have export-ready campaign data.`
    });
  }
  for (const pack of map.requiredContentPacks) {
    if (!ownedPacks.includes(pack)) {
      issues.push({
        level: "error",
        code: "map-content-pack",
        message: `${map.name} requires content pack ${pack}. Enable it in Settings before export.`
      });
    }
  }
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
  const missionAircraftEligible = (
    squadronId: string,
    typeId: string,
    side: "allied" | "axis"
  ): boolean => eligibleMissionSquadrons(world, {
    mapId,
    date: plan.date,
    side,
    ownedPacks
  }).some(({ squadron, type }) =>
    squadron.id === squadronId && type.id === typeId
  );

  const playerTypeIds = new Set(
    plan.crew.map((slot) => slot.aircraftTypeId ?? plan.aircraftTypeId)
  );
  for (const typeId of playerTypeIds) {
    const type = world.aircraftType(typeId);
    need(type.contentPack, `Player aircraft ${type.name}`);
    if (type.control !== "flyable") {
      issues.push({
        level: "error",
        code: "player-aircraft-ai-only",
        message: `${type.name} is AI-only and cannot be assigned to a player career flight.`
      });
    }
  }
  const playerSquadron = world.squadron(plan.squadronId);
  if (!playerSquadron.missionExportable) {
    issues.push({
      level: "error",
      code: "abstract-unit-export",
      message: `${playerSquadron.name} is an off-screen historical abstraction and cannot be exported as a mission unit.`
    });
  }
  const serviceTrucks = world.vehiclesFor(playerSquadron.side, "truck", mapId);
  const preferredServiceTruckIds =
    theaterProfileForMap(map).convoy[playerSquadron.side].trucks;
  const serviceTruck =
    serviceTrucks.find((candidate) => candidate.id === plan.serviceVehicleTypeId) ??
    serviceTrucks.find((candidate) => preferredServiceTruckIds.includes(candidate.id)) ??
    serviceTrucks[0];
  if (serviceTruck) {
    need(serviceTruck.contentPack, `Home-field service truck ${serviceTruck.name}`);
  } else {
    issues.push({
      level: "error",
      code: "field-service-truck",
      message: "No friendly service truck is available for the home airfield on this map."
    });
  }
  for (const ef of plan.enemyFlights) {
    const et = world.aircraftType(ef.typeId);
    need(et.contentPack, `Enemy aircraft ${et.name}`);
    const squadron = world.squadron(ef.squadronId);
    if (!squadron.missionExportable) {
      issues.push({
        level: "error",
        code: "abstract-unit-export",
        message: `${squadron.name} is modeled off-screen and cannot be exported as ${et.name}.`
      });
    }
    if (!missionAircraftEligible(squadron.id, et.id, squadron.side)) {
      issues.push({
        level: "error",
        code: "historical-aircraft-package",
        message: `${squadron.name} cannot historically operate ${et.name} on ${plan.date} with the selected content.`
      });
    }
  }
  const ambientFlights = plan.ambientFlights ?? [];
  const ambientFlightIds = new Set<string>();
  for (const [flightIndex, flight] of ambientFlights.entries()) {
    const aircraft = world.aircraftType(flight.typeId);
    need(aircraft.contentPack, `Ambient aircraft ${aircraft.name}`);
    const squadron = world.squadron(flight.squadronId);
    if (!squadron.missionExportable) {
      issues.push({
        level: "error",
        code: "abstract-unit-export",
        message: `${squadron.name} is modeled as off-screen reconnaissance and cannot be emitted using ${aircraft.name}.`
      });
    }
    if (!missionAircraftEligible(squadron.id, aircraft.id, flight.side)) {
      issues.push({
        level: "error",
        code: "historical-aircraft-package",
        message: `${squadron.name} cannot historically operate ${aircraft.name} on ${plan.date} with the selected content.`
      });
    }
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
    const usesBombRun =
      flight.attack.mode === "ground" &&
      (
        flight.purpose === "friendly_strike" ||
        flight.purpose === "friendly_bombing_raid" ||
        flight.purpose === "enemy_bombing_raid"
      );
    if (usesBombRun) {
      // The attack waypoint is the initial point (IP): the last navigation
      // waypoint ~10 km short of the target on the attack axis. It triggers the
      // AttackArea; egress must break laterally, never through the target.
      const approach = flight.route[flight.attack.routeIndex - 1];
      const initialPoint = flight.route[flight.attack.routeIndex];
      const egress = flight.route[flight.attack.routeIndex + 1];
      const approachDistanceM = approach ? dist(approach, flight.attack) : 0;
      const initialPointDistanceM = initialPoint ? dist(initialPoint, flight.attack) : 0;
      const egressDistanceM = egress ? dist(egress, flight.attack) : 0;
      const approachDx = flight.attack.x - (approach?.x ?? flight.attack.x);
      const approachDz = flight.attack.z - (approach?.z ?? flight.attack.z);
      const runDx = flight.attack.x - (initialPoint?.x ?? flight.attack.x);
      const runDz = flight.attack.z - (initialPoint?.z ?? flight.attack.z);
      const runAlignment =
        (approachDx * runDx + approachDz * runDz) /
        Math.max(1, approachDistanceM * initialPointDistanceM);
      // Projection of the egress point onto the attack axis beyond the target;
      // a large positive value means a through-target continuation.
      const egressForwardM =
        (((egress?.x ?? flight.attack.x) - flight.attack.x) * runDx +
          ((egress?.z ?? flight.attack.z) - flight.attack.z) * runDz) /
        Math.max(1, initialPointDistanceM);
      if (
        !approach ||
        !initialPoint ||
        !egress ||
        initialPointDistanceM < 7900 ||
        initialPointDistanceM > 12_100 ||
        approachDistanceM <= initialPointDistanceM ||
        runAlignment < 0.97 ||
        egressDistanceM < Math.max(7000, flight.attack.radiusM) ||
        egressForwardM > egressDistanceM * 0.5
      ) {
        issues.push({
          level: "error",
          code: "ambient-bomb-route",
          message: `${aircraft.name} lacks a valid ~10 km initial point, aligned approach, or lateral bomb egress.`
        });
      }
      if (!Number.isFinite(flight.attack.y)) {
        issues.push({
          level: "error",
          code: "ambient-bomb-target-elevation",
          message: `${aircraft.name} ground attack has no target elevation.`
        });
      }
      const attacksPrimaryTarget =
        flight.side === playerSquadron.side &&
        dist(flight.attack, plan.target) <= Math.max(1500, flight.attack.radiusM);
      if (
        attacksPrimaryTarget &&
        !plan.groundObjects.some((object) =>
          object.role === "target" &&
          world.ds.vehicles.some((vehicle) => vehicle.id === object.vehicleTypeId) &&
          Number.isFinite(object.y ?? plan.target.y)
        )
      ) {
        issues.push({
          level: "error",
          code: "ambient-bomb-targets",
          message: `${aircraft.name} has no exportable primary ground-target entities to attack.`
        });
      }
    }
    const patrolEgress = flight.route[flight.attack.routeIndex + 1];
    if (
      flight.attack.mode === "air" &&
      !flight.coverTargetFlightId &&
      (!patrolEgress || dist(flight.attack, patrolEgress) <= flight.attack.radiusM)
    ) {
      issues.push({
        level: "error",
        code: "ambient-patrol-egress",
        message: `${aircraft.name} ambient patrol does not have an egress point outside its assigned area.`
      });
    }
    if (
      plan.frontLine &&
      plan.frontLine.length >= 2 &&
      (
        flight.purpose === "friendly_patrol" ||
        flight.purpose === "enemy_fighter_sortie" ||
        flight.purpose === "enemy_scramble"
      )
    ) {
      const patrolIngress = flight.route[flight.attack.routeIndex - 1];
      const patrolEnd = flight.route[flight.attack.routeIndex + 1];
      const nearest = distToPolyline(flight.attack, plan.frontLine);
      const patrolDx = (patrolEnd?.x ?? 0) - (patrolIngress?.x ?? 0);
      const patrolDz = (patrolEnd?.z ?? 0) - (patrolIngress?.z ?? 0);
      const patrolLength = Math.max(1, Math.hypot(patrolDx, patrolDz));
      const nearbySegmentAlignments = plan.frontLine.slice(0, -1).flatMap((frontPoint, index) => {
        const nextFrontPoint = plan.frontLine![index + 1];
        if (distToPolyline(flight.attack, [frontPoint, nextFrontPoint]).d > 15_000) return [];
        const frontDx = nextFrontPoint.x - frontPoint.x;
        const frontDz = nextFrontPoint.z - frontPoint.z;
        return [Math.abs(
          (patrolDx * frontDx + patrolDz * frontDz) /
          Math.max(1, patrolLength * Math.hypot(frontDx, frontDz))
        )];
      });
      const alignment = Math.max(0, ...nearbySegmentAlignments);
      if (
        !patrolIngress ||
        !patrolEnd ||
        nearest.d > 12_000 ||
        alignment < 0.8 ||
        dist(patrolIngress, patrolEnd) < 18_000
      ) {
        issues.push({
          level: "error",
          code: "ambient-patrol-front-route",
          message:
            `${aircraft.name} patrol is not a substantial route aligned to its side of the current front ` +
            `(depth ${Math.round(nearest.d)} m, alignment ${alignment.toFixed(2)}, leg ${Math.round(dist(patrolIngress ?? flight.attack, patrolEnd ?? flight.attack))} m).`
        });
      }
    }
    const recovery = flight.recovery;
    if (!recovery) {
      issues.push({
        level: "error",
        code: "ambient-recovery-missing",
        message: `${aircraft.name} ambient flight has no guarded home-airfield recovery chain.`
      });
    } else {
      const recoveryField = world.ds.airfields.find((field) => field.id === recovery.airfieldId);
      const approach = flight.route[recovery.approachRouteIndex];
      const landing = flight.route[recovery.landingRouteIndex];
      const indicesValid =
        Number.isInteger(recovery.guardRouteIndex) &&
        Number.isInteger(recovery.approachRouteIndex) &&
        Number.isInteger(recovery.landingRouteIndex) &&
        recovery.guardRouteIndex > flight.attack.routeIndex &&
        recovery.guardRouteIndex < recovery.approachRouteIndex &&
        recovery.approachRouteIndex < recovery.landingRouteIndex &&
        recovery.landingRouteIndex === flight.route.length - 1;
      const runwayRad = recoveryField ? recoveryField.heading * Math.PI / 180 : 0;
      const approachAlignment = recoveryField && approach
        ? (
            (recoveryField.x - approach.x) * Math.cos(runwayRad) +
            (recoveryField.z - approach.z) * Math.sin(runwayRad)
          ) / Math.max(1, dist(approach, recoveryField))
        : -1;
      if (
        !recoveryField ||
        !indicesValid ||
        !approach ||
        !landing ||
        recovery.guardRadiusM < 8000 ||
        recovery.guardRadiusM > 12_000 ||
        dist(approach, recoveryField) < 3000 ||
        dist(approach, recoveryField) > 6500 ||
        approach.altM < recoveryField.y + 350 ||
        approachAlignment < 0.9 ||
        dist(landing, recoveryField) > 250
      ) {
        issues.push({
          level: "error",
          code: "ambient-recovery-route",
          message: `${aircraft.name} has an invalid approach, landing, or near-home combat guard.`
        });
      }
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
    if (flight.rendezvousHold) {
      const hold = flight.rendezvousHold;
      const validPoint = (point: { x: number; z: number; altM?: number; speedKph?: number }): boolean =>
        Number.isFinite(point.x) &&
        Number.isFinite(point.z) &&
        (point.altM === undefined || Number.isFinite(point.altM)) &&
        (point.speedKph === undefined || Number.isFinite(point.speedKph));
      if (
        !Number.isFinite(hold.stagingDurationSec) ||
        (hold.stagingDurationSec ?? Number.POSITIVE_INFINITY) > 600 ||
        (hold.stagingDurationSec ?? 0) <= 0
      ) {
        issues.push({
          level: "error",
          code: "escort-staging-budget",
          message: `${aircraft.name} cannot reach the escort rendezvous within the 600-second staging budget.`
        });
      }
      if (
        flight.purpose !== "friendly_strike" ||
        hold.route.length < 4 ||
        !validPoint(hold.center) ||
        !hold.route.every(validPoint) ||
        !Number.isFinite(hold.releaseRadiusM) ||
        hold.releaseRadiusM <= 0 ||
        !Number.isFinite(hold.timeoutSec) ||
        hold.timeoutSec <= 0 ||
        !Number.isFinite(hold.flareIntervalSec) ||
        hold.flareIntervalSec < 4 ||
        hold.flareIntervalSec >= hold.timeoutSec ||
        !hold.sourceAirfieldId ||
        (
          flight.groundStart !== undefined &&
          flight.groundStart.airfieldId !== hold.sourceAirfieldId
        ) ||
        !Number.isInteger(hold.holdEntryRouteIndex) ||
        (hold.holdEntryRouteIndex ?? -1) < 1 ||
        (hold.holdEntryRouteIndex ?? flight.route.length) >= flight.route.length ||
        !Number.isInteger(hold.releaseRouteIndex) ||
        (hold.releaseRouteIndex ?? -1) <= (hold.holdEntryRouteIndex ?? -1) ||
        (hold.releaseRouteIndex ?? flight.route.length) >= flight.route.length
      ) {
        issues.push({
          level: "error",
          code: "ambient-rendezvous-hold",
          message: `${aircraft.name} has an invalid escort rendezvous hold.`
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
  if (plan.target.kind === "friendly_flight") {
    const strike = ambientFlights.find((flight) =>
      flight.purpose === "friendly_strike" &&
      flight.flightId === plan.playerCover?.targetFlightId
    );
    if (!plan.playerCover || !strike?.rendezvousHold) {
      issues.push({
        level: "error",
        code: "player-escort-package",
        message: "Friendly-flight mission is missing its linked strike rendezvous package."
      });
    }
  }
  if (
    plan.profileKind === "strategic_intercept" ||
    plan.profileKind === "airfield_defense"
  ) {
    const intercept = plan.interceptPackage;
    const bombers = ambientFlights.find((flight) =>
      flight.flightId === intercept?.bomberFlightId &&
      flight.purpose === "enemy_bombing_raid"
    );
    const playerSide = playerSquadron.side;
    const interceptWaypoint = intercept
      ? plan.waypoints[intercept.interceptWaypointIndex]
      : undefined;
    const corridorMatch = bombers && interceptWaypoint
      ? Math.min(...bombers.route.slice(1, 3).map((point) => dist(point, interceptWaypoint)))
      : Number.POSITIVE_INFINITY;
    if (
      !intercept ||
      !bombers ||
      bombers.side === playerSide ||
      !plan.airObjectiveFlightIds?.includes(intercept.bomberFlightId) ||
      !interceptWaypoint ||
      interceptWaypoint.action !== "target" ||
      corridorMatch > 500
    ) {
      issues.push({
        level: "error",
        code: "player-intercept-package",
        message: "The player interception route is not linked to a valid opposing bomber corridor."
      });
    }
  }
  if (plan.profileKind === "airfield_defense") {
    const hold = plan.playerHold;
    const holdPoints = hold?.waypointIndices.map((index) => plan.waypoints[index]) ?? [];
    if (
      !hold ||
      hold.durationSec < 45 ||
      hold.durationSec > 180 ||
      holdPoints.length < 4 ||
      holdPoints.some((point) => !point || point.action !== "hold") ||
      new Set(holdPoints.map((point) => `${Math.round(point.x)}:${Math.round(point.z)}`)).size <
        holdPoints.length ||
      hold.waypointIndices.some((index) =>
        index >= (plan.interceptPackage?.interceptWaypointIndex ?? -1)
      )
    ) {
      issues.push({
        level: "error",
        code: "player-airfield-rally",
        message: "Airfield defense is missing its brief, distinct pre-intercept rally circle."
      });
    }
  }
  if (plan.profileKind === "low_alt_cap") {
    const patrol = plan.waypoints.filter((waypoint) => waypoint.action === "patrol");
    if (
      patrol.length !== 4 ||
      patrol.some((waypoint) => waypoint.altM < 350 || waypoint.altM > 1200)
    ) {
      issues.push({
        level: "error",
        code: "player-low-cap-altitude",
        message: "Low-altitude CAP must use a complete patrol box between 350 and 1,200 meters."
      });
    }
  }
  const objectivePockets = plan.objectivePockets ?? [];
  if (plan.profileKind === "ground_hunt") {
    const pocketIds = new Set(objectivePockets.map((pocket) => pocket.id));
    const targetObjects = plan.groundObjects.filter((object) => object.role === "target");
    if (
      objectivePockets.length < 2 ||
      pocketIds.size !== objectivePockets.length ||
      objectivePockets.some((pocket) => {
        const pocketTargets = targetObjects.filter((object) =>
          object.objectivePocketId === pocket.id
        );
        const kinds = new Set(pocketTargets.map((object) =>
          world.ds.vehicles.find((vehicle) => vehicle.id === object.vehicleTypeId)?.kind
        ));
        return (
          pocket.targetCount !== pocketTargets.length ||
          pocket.killThreshold < 1 ||
          pocket.killThreshold > pocket.targetCount ||
          !Number.isFinite(pocket.y) ||
          !(["armor", "artillery", "truck"] as const).every((kind) => kinds.has(kind)) ||
          (
            plan.frontLine !== undefined &&
            plan.frontLine.length >= 2 &&
            distToPolyline(pocket, plan.frontLine).d > 6000
          )
        );
      }) ||
      targetObjects.some((object) =>
        !object.objectivePocketId || !pocketIds.has(object.objectivePocketId)
      )
    ) {
      issues.push({
        level: "error",
        code: "assault-objective-pockets",
        message: "Ground hunt requires multiple front-line pockets with valid mixed targets and per-pocket thresholds."
      });
    }
  }
  for (const g of plan.groundObjects) {
    const vt = world.ds.vehicles.find((v) => v.id === g.vehicleTypeId);
    if (vt) need(vt.contentPack, `Ground object ${vt.name}`);
    if (
      vt &&
      !eligibleMissionVehicles(world, {
        mapId,
        date: plan.date,
        side: g.side,
        kind: vt.kind,
        ownedPacks
      }).some((candidate) => candidate.id === vt.id)
    ) {
      issues.push({
        level: "error",
        code: "historical-ground-asset",
        message: `${vt.name} is not historically/content eligible on ${plan.date}.`
      });
    }
    if (g.role === "target" && !Number.isFinite(g.y ?? plan.target.y)) {
      issues.push({
        level: "error",
        code: "ground-target-elevation",
        message: `${vt?.name ?? g.vehicleTypeId} has no terrain elevation and would be omitted from the mission.`
      });
    }
    if (
      g.objectivePocketId &&
      world.ds.airfields
        .filter((field) => field.mapId === mapId)
        .some((field) => {
          const clearance = airfieldMovementClearance(field, g);
          return clearance.runwayM < 500 || clearance.taxiM < 300;
        })
    ) {
      issues.push({
        level: "error",
        code: "assault-pocket-airfield-clearance",
        message: `${vt?.name ?? g.vehicleTypeId} in ${g.objectivePocketId} obstructs runway or taxi movement clearance.`
      });
    }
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
  const landingField = plan.landingField ?? plan.homeField;
  const playerApproach = plan.waypoints.at(-2);
  const playerLanding = plan.waypoints.at(-1);
  const landingHeadingRad = landingField.heading * Math.PI / 180;
  const playerApproachAlignment = playerApproach
    ? (
        (landingField.x - playerApproach.x) * Math.cos(landingHeadingRad) +
        (landingField.z - playerApproach.z) * Math.sin(landingHeadingRad)
      ) / Math.max(1, dist(playerApproach, landingField))
    : -1;
  if (
    !playerApproach?.label.startsWith("Approach ") ||
    playerLanding?.action !== "land" ||
    dist(playerApproach, landingField) < 3000 ||
    dist(playerApproach, landingField) > 6500 ||
    playerApproach.altM < (landingField.y ?? 0) + 350 ||
    playerApproachAlignment < 0.9 ||
    dist(playerLanding, landingField) > 250
  ) {
    issues.push({
      level: "error",
      code: "player-recovery-route",
      message: "The player route is missing a runway-aligned approach and landing point."
    });
  }
  if (
    ["patrol_zone", "front_sector"].includes(plan.target.kind) &&
    plan.frontLine &&
    plan.frontLine.length >= 2
  ) {
    const patrol = plan.waypoints.filter((waypoint) => waypoint.action === "patrol");
    const center = patrol.length
      ? {
          x: patrol.reduce((sum, waypoint) => sum + waypoint.x, 0) / patrol.length,
          z: patrol.reduce((sum, waypoint) => sum + waypoint.z, 0) / patrol.length
        }
      : plan.target;
    const nearest = distToPolyline(center, plan.frontLine);
    const frontA = plan.frontLine[nearest.seg];
    const frontB = plan.frontLine[nearest.seg + 1];
    const frontDx = frontB.x - frontA.x;
    const frontDz = frontB.z - frontA.z;
    const frontLength = Math.max(1, Math.hypot(frontDx, frontDz));
    const legs = patrol.map((waypoint, index) => {
      const next = patrol[(index + 1) % patrol.length];
      const dx = (next?.x ?? 0) - waypoint.x;
      const dz = (next?.z ?? 0) - waypoint.z;
      const length = Math.hypot(dx, dz);
      return {
        length,
        alignment: Math.abs((dx * frontDx + dz * frontDz) / Math.max(1, length * frontLength))
      };
    });
    if (
      patrol.length !== 4 ||
      nearest.d < 1000 ||
      nearest.d > 11_000 ||
      legs.some((leg) => leg.length < 3500) ||
      legs.filter((leg) => leg.length >= 20_000 && leg.alignment >= 0.9).length < 2
    ) {
      issues.push({
        level: "error",
        code: "player-patrol-front-route",
        message: "The player patrol route is not a distinct, substantial box aligned to the current front."
      });
    }
  }
  if (plan.climbPlan) {
    const climbWaypoint = plan.waypoints.find((waypoint) => waypoint.action === "climb");
    const climb = plan.climbPlan;
    if (
      !playerTypeIds.has(climb.referenceTypeId) ||
      !climbWaypoint ||
      ![
        climb.startAltitudeM,
        climb.targetAltitudeM,
        climb.bestClimbKph,
        climb.climbRateMps,
        climb.estimatedTimeSec,
        climb.estimatedDistanceM
      ].every(Number.isFinite) ||
      climb.bestClimbKph <= 0 ||
      climb.climbRateMps <= 0 ||
      climb.estimatedTimeSec < 0 ||
      climb.estimatedDistanceM <= 0 ||
      climbWaypoint.altM !== climb.targetAltitudeM ||
      climbWaypoint.speedKph !== climb.bestClimbKph
    ) {
      issues.push({
        level: "error",
        code: "climb-plan-invalid",
        message: "The player flight has an invalid aircraft climb profile or Best-climb route point."
      });
    }
  }
  if (plan.weather.ceilingM < 350) {
    issues.push({ level: "warning", code: "low-ceiling", message: `Cloud base is only ${formatAltitude(plan.weather.ceilingM, units)} — expect hard instrument conditions.` });
  }
  return issues;
}

export interface McuGraphValidationIssue {
  code: "duplicate-index" | "dangling-target" | "dangling-object" |
    "land-without-inbound" | "counter-without-inbound" | "counter-chain-broken";
  message: string;
}

interface ParsedMcuBlock {
  type: string;
  index: number;
  targets: number[];
  objects: number[];
  eventTargets: number[];
}

function parseIdList(body: string, field: "Targets" | "Objects"): number[] {
  const match = body.match(new RegExp(`^\\s*${field} = \\[([^\\]]*)\\];$`, "m"));
  if (!match?.[1].trim()) return [];
  return match[1].split(",")
    .map((value) => Number(value.trim()))
    .filter(Number.isFinite);
}

/**
 * Validates the exported IL-2 MCU graph without needing the Mission Editor.
 * Object/entity blocks and command MCUs share one index namespace.
 */
export function validateMcuGraph(missionText: string): McuGraphValidationIssue[] {
  const blocks: ParsedMcuBlock[] = [];
  const pattern = /^([A-Za-z][A-Za-z0-9_]*)\r?\n\{\r?\n([\s\S]*?)^\}\r?$/gm;
  for (const match of missionText.matchAll(pattern)) {
    const indexMatch = match[2].match(/^\s*Index = (\d+);$/m);
    if (!indexMatch) continue;
    blocks.push({
      type: match[1],
      index: Number(indexMatch[1]),
      targets: parseIdList(match[2], "Targets"),
      objects: parseIdList(match[2], "Objects"),
      eventTargets: [...match[2].matchAll(/^\s*TarId = (\d+);$/gm)]
        .map((event) => Number(event[1]))
    });
  }

  const issues: McuGraphValidationIssue[] = [];
  const counts = new Map<number, number>();
  for (const block of blocks) {
    counts.set(block.index, (counts.get(block.index) ?? 0) + 1);
  }
  for (const [index, count] of counts) {
    if (count > 1) {
      issues.push({
        code: "duplicate-index",
        message: `MCU index ${index} is declared ${count} times.`
      });
    }
  }
  const declared = new Set(counts.keys());
  const inbound = new Set<number>();
  for (const block of blocks) {
    for (const target of [...block.targets, ...block.eventTargets]) inbound.add(target);
    for (const target of block.targets) {
      if (!declared.has(target)) {
        issues.push({
          code: "dangling-target",
          message: `${block.type} ${block.index} targets undeclared index ${target}.`
        });
      }
    }
    for (const object of block.objects) {
      if (!declared.has(object)) {
        issues.push({
          code: "dangling-object",
          message: `${block.type} ${block.index} references undeclared object ${object}.`
        });
      }
    }
  }

  for (const land of blocks.filter((block) => block.type === "MCU_CMD_Land")) {
    if (!inbound.has(land.index)) {
      issues.push({
        code: "land-without-inbound",
        message: `Land command ${land.index} has no inbound MCU link.`
      });
    }
  }
  for (const counter of blocks.filter((block) => block.type === "MCU_Counter")) {
    if (!inbound.has(counter.index)) {
      issues.push({
        code: "counter-without-inbound",
        message: `Counter ${counter.index} cannot be incremented by any exported link.`
      });
    }
    if (!counter.targets.length || counter.targets.some((target) => !declared.has(target))) {
      issues.push({
        code: "counter-chain-broken",
        message: `Counter ${counter.index} has no complete outbound target chain.`
      });
    }
  }
  return issues;
}
