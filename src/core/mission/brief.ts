import { World } from "../data/loader.js";
import type { MissionTemplate } from "../data/types.js";
import type { MissionPlan } from "./plan.js";
import { describeWeather } from "./weather.js";
import { toDisplayDate } from "../util/dates.js";
import { dist } from "../util/geo.js";
import {
  formatAltitude,
  formatClimbRate,
  formatDistance,
  formatSpeed,
  type UnitSystem
} from "../util/units.js";
import { missionScoringRules } from "../campaign/logistics.js";

function course(a: { x: number; z: number }, b: { x: number; z: number }): string {
  const degrees = (Math.atan2(b.z - a.z, b.x - a.x) * 180) / Math.PI;
  return String(Math.round((degrees + 360) % 360)).padStart(3, "0");
}

function routeLines(plan: MissionPlan, units: UnitSystem): string[] {
  return plan.waypoints.map((waypoint, index) => {
    const sequence = String(index + 1).padStart(2, "0");
    const altitude = Math.max(0, Math.round(waypoint.altM / 50) * 50);
    const leg = index === 0
      ? ""
      : `, course ${course(plan.waypoints[index - 1], waypoint)} for ${formatDistance(dist(plan.waypoints[index - 1], waypoint), units)}`;
    return `${sequence} ${waypoint.label}: ${formatAltitude(altitude, units)} at ${formatSpeed(waypoint.speedKph, units)}${leg}.`;
  });
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.round(seconds % 60);
  return remainingSeconds
    ? `${minutes} min ${remainingSeconds} sec`
    : `${minutes} min`;
}

function fieldStateLabel(state: NonNullable<MissionPlan["airfieldPopulations"]>[number]["state"]): string {
  return state.replaceAll("_", " ");
}

export interface BriefingOptions {
  maskUnconfirmedEnemyTruth?: boolean;
}

export function buildBriefing(
  world: World,
  plan: MissionPlan,
  template: MissionTemplate,
  units: UnitSystem = "metric",
  options: BriefingOptions = {}
): string {
  const sq = world.squadron(plan.squadronId);
  const type = world.aircraftType(plan.aircraftTypeId);
  const crewTypeCounts = new Map<string, number>();
  for (const slot of plan.crew) {
    const typeId = slot.aircraftTypeId ?? plan.aircraftTypeId;
    crewTypeCounts.set(typeId, (crewTypeCounts.get(typeId) ?? 0) + 1);
  }
  const crewComposition = [...crewTypeCounts]
    .map(([typeId, count]) => `${count} x ${world.aircraftType(typeId).name}`)
    .join(", ");
  const aircraftLabel = [...crewTypeCounts.keys()]
    .map((typeId) => world.aircraftType(typeId).name)
    .join(" / ") || type.name;
  const targetDist = dist(plan.homeField, plan.target);
  const targetAltitude = Math.round(
    (plan.waypoints.find((w) => w.action === "target" || w.action === "patrol")?.altM ??
      plan.waypoints[1]?.altM ??
      2000) / 50
  ) * 50;
  const gridX = Math.floor(plan.target.x / 10000);
  const gridZ = Math.floor(plan.target.z / 10000);
  const landingField = plan.landingField ?? plan.homeField;
  const briefTarget = plan.target.kind === "ferry" && plan.target.description.includes(" to ")
    ? plan.target.description.slice(plan.target.description.lastIndexOf(" to ") + 4)
    : plan.target.description.includes(" near ")
    ? plan.target.description.slice(plan.target.description.lastIndexOf(" near ") + 6)
    : plan.target.description;
  const scoring = missionScoringRules(plan.target.kind);
  const escortHold = (plan.ambientFlights ?? []).find(
    (flight) => flight.purpose === "friendly_strike" && flight.rendezvousHold
  )?.rendezvousHold;
  const rendezvousGrid = escortHold
    ? `${String(Math.floor(escortHold.center.x / 10000)).padStart(2, "0")}` +
      `${String(Math.floor(escortHold.center.z / 10000)).padStart(2, "0")}`
    : undefined;
  const rendezvousLabel = rendezvousGrid
    ? `the marked holding area in grid ${rendezvousGrid}`
    : plan.homeField.name;

  const body = template.briefTemplate
    .replaceAll("{squadron}", sq.name)
    .replaceAll("{aircraft}", aircraftLabel)
    .replaceAll("{target}", briefTarget)
    .replaceAll("{distance} km", formatDistance(targetDist, units))
    .replaceAll("{distance}", formatDistance(targetDist, units))
    .replaceAll("{grid}", `${String(gridX).padStart(2, "0")}${String(gridZ).padStart(2, "0")}`)
    .replaceAll("{field}", rendezvousLabel)
    .replaceAll("{count}", String(plan.crew.length))
    .replaceAll("{alt} m", formatAltitude(targetAltitude, units))
    .replaceAll("{alt}", formatAltitude(targetAltitude, units));

  const interceptFlights = plan.interceptPackage
    ? (plan.ambientFlights ?? []).filter((flight) =>
        flight.flightId === plan.interceptPackage!.bomberFlightId ||
        plan.interceptPackage!.escortFlightIds.includes(flight.flightId ?? "")
      )
    : [];
  const enemySummary = options.maskUnconfirmedEnemyTruth
    ? `Enemy response strength, aircraft type, and route are unconfirmed.`
    : interceptFlights.length
    ? `The assigned opposing package contains ${interceptFlights
      .map((flight) => `${flight.count} x ${world.aircraftType(flight.typeId).name}`)
      .join(", ")} on the plotted inbound corridor.`
    : plan.enemyFlights.length
    ? `Intelligence estimates ${plan.enemyFlights
      .map((flight) => `${flight.count} x ${world.aircraftType(flight.typeId).name}`)
      .join(", ")} operating near the objective.`
    : `No enemy fighter response is currently reported over the primary objective, but keep your eyes moving.`;
  const ambientFlights = plan.ambientFlights ?? [];
  const sectorActivity: string[] = [];
  const friendlyPatrols = ambientFlights.filter((flight) => flight.purpose === "friendly_patrol");
  const friendlyStrikes = ambientFlights.filter((flight) => flight.purpose === "friendly_strike");
  const friendlyBomberSupport = ambientFlights.filter((flight) =>
    flight.purpose === "friendly_bombing_raid"
  );
  const enemySorties = ambientFlights.filter((flight) =>
    flight.purpose === "enemy_fighter_sortie" || flight.purpose === "enemy_scramble"
  );
  const enemyProbes = ambientFlights.filter((flight) => flight.purpose === "enemy_fighter_probe");
  const enemyScrambles = ambientFlights.filter((flight) => flight.purpose === "enemy_scramble");
  const bombingRaids = ambientFlights.filter((flight) => flight.purpose === "enemy_bombing_raid");
  const bomberEscorts = ambientFlights.filter((flight) => flight.purpose === "enemy_bomber_escort");
  if (friendlyPatrols.length) {
    sectorActivity.push(
      `${friendlyPatrols.reduce((sum, flight) => sum + flight.count, 0)} friendly fighters in ${friendlyPatrols.length} patrols are operating across the wider sector.`
    );
  }
  if (friendlyStrikes.length) {
    sectorActivity.push(
      `Escort package: ${friendlyStrikes
        .map((flight) => {
          const aircraft = world.aircraftType(flight.typeId);
          const payload = aircraft.payloads.find((candidate) => candidate.id === flight.payloadId);
          return `${flight.count} x ${aircraft.name} carrying ${payload?.name ?? "assigned ground ordnance"}`;
        })
        .join(", ")} will attack the objective and return to its home field.`
    );
  }
  if (friendlyBomberSupport.length) {
    sectorActivity.push(
      `Friendly bomber support: ${friendlyBomberSupport
        .map((flight) => `${flight.count} x ${world.aircraftType(flight.typeId).name}`)
        .join(", ")} will strike targets in the mission area.`
    );
  }
  if (escortHold && rendezvousGrid) {
    const releaseDistance = formatDistance(escortHold.releaseRadiusM, units);
    const releaseDistanceLabel = units === "metric"
      ? releaseDistance
      : `${releaseDistance} (${(escortHold.releaseRadiusM / 1000).toFixed(0)} km)`;
    sectorActivity.push(
      `Rendezvous: the strike is launching from ${
        escortHold.sourceAirfieldId
          ? world.airfield(escortHold.sourceAirfieldId).name
          : "a nearby friendly field"
      } and will reach the marked holding area in grid ${rendezvousGrid} within ${
        Math.ceil((escortHold.stagingDurationSec ?? 600) / 60)
      } minutes. It will hold in formation there ` +
      `and will fire green signal flares every ${escortHold.flareIntervalSec} seconds. ` +
      `It will depart when your flight comes within ${releaseDistanceLabel} ` +
      `or after ${Math.round(escortHold.timeoutSec / 60)} minutes.`
    );
  }
  if (!options.maskUnconfirmedEnemyTruth && enemySorties.length) {
    sectorActivity.push(
      `${enemySorties.reduce((sum, flight) => sum + flight.count, 0)} enemy fighters in ${enemySorties.length} independent patrol groups have been reported across the sector.`
    );
  }
  if (!options.maskUnconfirmedEnemyTruth && enemyScrambles.length) {
    sectorActivity.push(
      `${enemyScrambles.length} enemy airfield alert flight${enemyScrambles.length === 1 ? " is" : "s are"} held on runway readiness.`
    );
  }
  if (!options.maskUnconfirmedEnemyTruth && enemyProbes.length) {
    const probeTargets = [...new Set(enemyProbes
      .map((flight) => flight.probeTargetAirfieldId)
      .filter((airfieldId): airfieldId is string => Boolean(airfieldId))
      .map((airfieldId) => world.airfield(airfieldId).name))];
    sectorActivity.push(
      `${enemyProbes.reduce((sum, flight) => sum + flight.count, 0)} enemy fighters are probing friendly airspace` +
      `${probeTargets.length ? ` near ${probeTargets.join(" / ")}` : " near operational airfields"}.`
    );
  }
  if (!options.maskUnconfirmedEnemyTruth && bombingRaids.length) {
    const raidObjective = plan.interceptPackage?.defendedTarget.description ?? plan.homeField.name;
    sectorActivity.push(
      `Signals intelligence reports ${bombingRaids.reduce((sum, flight) => sum + flight.count, 0)} enemy bombers ` +
      `with ${bomberEscorts.reduce((sum, flight) => sum + flight.count, 0)} fighter escorts inbound to ${raidObjective}.`
    );
  }
  if (!options.maskUnconfirmedEnemyTruth && plan.interceptPackage) {
    sectorActivity.push(
      `Interception package: the player route was derived from the bombers' inbound corridor; meet it at waypoint ` +
      `${plan.interceptPackage.interceptWaypointIndex + 1} before the raid reaches ${plan.interceptPackage.defendedTarget.description}. ` +
      `${plan.interceptPackage.intelBasis === "known_unit"
        ? "The attacking formation matches a previously identified enemy unit."
        : "Unit identity is unconfirmed; the assignment is based on a fresh signals contact."}`
    );
  }
  if (plan.playerHold) {
    sectorActivity.push(
      `Airfield defense rally: fly one brief circle through the ${plan.playerHold.waypointIndices.length} marked hold points ` +
      `for approximately ${formatDuration(plan.playerHold.durationSec)}, then proceed directly to the incoming attackers.`
    );
  }
  if (plan.objectivePockets?.length) {
    sectorActivity.push(
      `Assault objective: clear all ${plan.objectivePockets.length} marked pockets. ` +
      plan.objectivePockets.map((pocket) =>
        `${pocket.label} requires ${pocket.killThreshold} of ${pocket.targetCount} primary targets`
      ).join("; ") + "."
    );
  }
  const groundBattles = new Set(
    options.maskUnconfirmedEnemyTruth
      ? []
      : plan.groundObjects
        .filter((object) => object.role === "ambient_combat" && object.engagementId)
        .map((object) => object.engagementId)
  );
  if (groundBattles.size) {
    sectorActivity.push(
      `${groundBattles.size} active ground battle${groundBattles.size === 1 ? "" : "s"} lie near the planned route; expect tracer fire and front-line flak.`
    );
  }
  const convoys = new Map(
    plan.groundObjects
      .filter((object) => object.role === "ambient_convoy" && object.movement)
      .filter((object) =>
        !options.maskUnconfirmedEnemyTruth || object.side === sq.side
      )
      .map((object) => [
        object.movement!.convoyId,
        object.movement!.category
      ] as const)
  );
  if (convoys.size) {
    const categoryCounts = new Map<string, number>();
    for (const category of convoys.values()) {
      const label = category === "supply_logistics"
        ? "supply/logistics"
        : category === "personnel"
        ? "personnel"
        : category === "armored_detachment"
        ? "armored battalion detachment"
        : "unclassified";
      categoryCounts.set(label, (categoryCounts.get(label) ?? 0) + 1);
    }
    const composition = [...categoryCounts]
      .map(([label, count]) => `${count} ${label}`)
      .join(", ");
    sectorActivity.push(
      `${convoys.size} road convoy${convoys.size === 1 ? " is" : "s are"} moving through the wider sector: ${composition}.`
    );
  }
  const smokeColumns = (plan.ambientEffects ?? []).filter((effect) => effect.kind === "village_smoke").length;
  if (smokeColumns) {
    sectorActivity.push(
      `${smokeColumns} smoke column${smokeColumns === 1 ? "" : "s"} from recent fighting may mark damaged positions en route.`
    );
  }
  if (!sectorActivity.length) {
    sectorActivity.push(`No supporting operations are scheduled in the immediate sector.`);
  }
  const airfieldOperations: string[] = [];
  const fieldPopulations = plan.airfieldPopulations ?? [];
  if (plan.fieldService) {
    airfieldOperations.push(
      `Field service at ${plan.homeField.name}: ${plan.fieldService.description}`
    );
  }
  const homePopulation = fieldPopulations.find((field) => field.airfieldId === plan.homeField.id);
  if (homePopulation) {
    const supportKinds = new Set(
      homePopulation.support
        .filter((item) => item.kind !== "parking_composition")
        .map((item) => item.kind)
    );
    airfieldOperations.push(
      `${homePopulation.name} is ${fieldStateLabel(homePopulation.state)} with ` +
      `${homePopulation.staticAircraft.length} dispersed aircraft, ${supportKinds.size} support sections, and ` +
      `${homePopulation.approachAaaPairs * 2} guns defending the field perimeter.`
    );
  }
  const otherFriendlyFields = fieldPopulations.filter((field) =>
    field.side === sq.side && field.airfieldId !== plan.homeField.id
  );
  if (otherFriendlyFields.length) {
    const affected = otherFriendlyFields.filter((field) => field.state !== "active");
    airfieldOperations.push(
      `${otherFriendlyFields.length} other friendly fields are populated in the mission area` +
      `${affected.length
        ? `; ${affected.map((field) => `${field.name} is ${fieldStateLabel(field.state)}`).join(", ")}`
        : ""}.`
    );
  }
  const enemyFields = fieldPopulations.filter((field) => field.side !== sq.side);
  if (!options.maskUnconfirmedEnemyTruth && enemyFields.length) {
    const parkedAircraft = enemyFields.reduce((sum, field) => sum + field.staticAircraft.length, 0);
    const approachGuns = enemyFields.reduce((sum, field) => sum + field.approachAaaPairs * 2, 0);
    airfieldOperations.push(
      `Intelligence identifies ${enemyFields.length} populated enemy fields with approximately ` +
      `${parkedAircraft} dispersed aircraft and ${approachGuns} defensive guns inside the mission AO.`
    );
  }
  const climbPlanLines = plan.climbPlan
    ? [
      `Formation-limiting aircraft: ${world.aircraftType(plan.climbPlan.referenceTypeId).name}.`,
      `Use the best-climb (Vx) planning profile of ${formatSpeed(plan.climbPlan.bestClimbKph, units)} ` +
        `at ${formatClimbRate(plan.climbPlan.climbRateMps, units)} from ` +
        `${formatAltitude(plan.climbPlan.startAltitudeM, units)} to ` +
        `${formatAltitude(plan.climbPlan.targetAltitudeM, units)}.`,
      `Allow approximately ${formatDuration(plan.climbPlan.estimatedTimeSec)} and ` +
        `${formatDistance(plan.climbPlan.estimatedDistanceM, units)} to reach mission altitude at the Best-climb point.`
    ]
    : [];

  const lines = [
    `${sq.name} — ${template.name}`,
    `${toDisplayDate(plan.date)}, take-off ${plan.timeHHMM}`,
    ``,
    `ORDERS`,
    body,
    ``,
    `ROUTE`,
    ...routeLines(plan, units),
    ``,
    ...(climbPlanLines.length ? [`CLIMB PLAN`, ...climbPlanLines, ``] : []),
    `CONDITIONS`,
    `Weather: ${describeWeather(plan.weather, units)}.`,
    `Flight of ${crewComposition} from ${plan.homeField.name}; recover at ${landingField.name}. ` +
      `Objective bears ${formatDistance(targetDist, units)} out; planned time airborne about ${plan.estFlightMin} minutes.`,
    ``,
    `THREATS`,
    enemySummary,
    plan.groundObjects.some((g) => g.role === "aaa")
      ? `Flak has been reported near the objective. Do not linger below ${formatAltitude(1000, units)} longer than the job requires.`
      : ``,
    ``,
    ...(airfieldOperations.length ? [`AIRFIELD OPERATIONS`, ...airfieldOperations, ``] : []),
    `SECTOR ACTIVITY`,
    ...sectorActivity,
    ``,
    `AFTER-ACTION STANDARD`,
    `Primary objective: +${scoring.objectiveSuccess}; explicit failure ${scoring.objectiveFailure}; no friendly objective event ${scoring.objectiveUnconfirmed}.`,
    `Verified combat: enemy aircraft +${scoring.airKill}; ground targets +${scoring.groundKillMin} to +${scoring.groundKillMax} by class.`,
    `Recovery and loss: sound aircraft landed +${scoring.recoveredAircraft} each (maximum +${scoring.recoveredAircraftCap}); ` +
      `aircraft lost ${scoring.aircraftLost}; pilot killed ${scoring.pilotKilled}; captured ${scoring.pilotCaptured}; friendly-territory bailout ${scoring.friendlyBailout}.`,
    `Repairable damage above 15% costs 1 point for each 33% of total damage, rounded up. Positive and negative point totals are adjusted separately for morale (60% squadron, 40% flight crew).`,
    ``,
    `FLIGHT`,
    `Crew: ${plan.crew.map((c) => `${c.pilotName} (${c.marking})${c.isPlayerSeat ? " *" : ""}`).join(", ")}.`
  ].filter((l) => l !== null);

  return lines.join("\n");
}
