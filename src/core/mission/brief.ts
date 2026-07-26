import { World } from "../data/loader.js";
import type { MissionTemplate } from "../data/types.js";
import type { MissionPlan } from "./plan.js";
import { describeWeather } from "./weather.js";
import { toDisplayDate } from "../util/dates.js";
import { dist } from "../util/geo.js";
import { formatAltitude, formatDistance, formatSpeed, type UnitSystem } from "../util/units.js";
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

function fieldStateLabel(state: NonNullable<MissionPlan["airfieldPopulations"]>[number]["state"]): string {
  return state.replaceAll("_", " ");
}

export function buildBriefing(world: World, plan: MissionPlan, template: MissionTemplate, units: UnitSystem = "metric"): string {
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

  const body = template.briefTemplate
    .replaceAll("{squadron}", sq.name)
    .replaceAll("{aircraft}", aircraftLabel)
    .replaceAll("{target}", briefTarget)
    .replaceAll("{distance} km", formatDistance(targetDist, units))
    .replaceAll("{distance}", formatDistance(targetDist, units))
    .replaceAll("{grid}", `${String(gridX).padStart(2, "0")}${String(gridZ).padStart(2, "0")}`)
    .replaceAll("{field}", plan.homeField.name)
    .replaceAll("{count}", String(plan.crew.length))
    .replaceAll("{alt} m", formatAltitude(targetAltitude, units))
    .replaceAll("{alt}", formatAltitude(targetAltitude, units));

  const enemySummary = plan.enemyFlights.length
    ? `Intelligence estimates ${plan.enemyFlights
      .map((flight) => `${flight.count} x ${world.aircraftType(flight.typeId).name}`)
      .join(", ")} operating near the objective.`
    : `No enemy fighter response is currently reported over the primary objective, but keep your eyes moving.`;
  const ambientFlights = plan.ambientFlights ?? [];
  const sectorActivity: string[] = [];
  const friendlyPatrols = ambientFlights.filter((flight) => flight.purpose === "friendly_patrol");
  const friendlyStrikes = ambientFlights.filter((flight) => flight.purpose === "friendly_strike");
  const enemySorties = ambientFlights.filter((flight) =>
    flight.purpose === "enemy_fighter_sortie" || flight.purpose === "enemy_scramble"
  );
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
  if (enemySorties.length) {
    sectorActivity.push(
      `${enemySorties.reduce((sum, flight) => sum + flight.count, 0)} enemy fighters in ${enemySorties.length} independent patrol groups have been reported across the sector.`
    );
  }
  if (enemyScrambles.length) {
    sectorActivity.push(
      `${enemyScrambles.length} enemy airfield alert flight${enemyScrambles.length === 1 ? " is" : "s are"} held on runway readiness.`
    );
  }
  if (bombingRaids.length) {
    sectorActivity.push(
      `Signals intelligence reports ${bombingRaids.reduce((sum, flight) => sum + flight.count, 0)} enemy bombers ` +
      `with ${bomberEscorts.reduce((sum, flight) => sum + flight.count, 0)} fighter escorts inbound to ${plan.homeField.name}.`
    );
  }
  const groundBattles = new Set(
    plan.groundObjects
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
      `${homePopulation.approachAaaPairs * 2} guns covering the landing approach.`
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
  if (enemyFields.length) {
    const parkedAircraft = enemyFields.reduce((sum, field) => sum + field.staticAircraft.length, 0);
    const approachGuns = enemyFields.reduce((sum, field) => sum + field.approachAaaPairs * 2, 0);
    airfieldOperations.push(
      `Intelligence identifies ${enemyFields.length} populated enemy fields with approximately ` +
      `${parkedAircraft} dispersed aircraft and ${approachGuns} approach-defense guns across the map.`
    );
  }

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
    `Repairable damage above 15% costs 1 point per begun third of cumulative damage. Positive and negative totals are adjusted separately by mission morale (60% squadron, 40% flown crew).`,
    ``,
    `FLIGHT`,
    `Crew: ${plan.crew.map((c) => `${c.pilotName} (${c.marking})${c.isPlayerSeat ? " *" : ""}`).join(", ")}.`
  ].filter((l) => l !== null);

  return lines.join("\n");
}
