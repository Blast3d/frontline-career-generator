import { World } from "../data/loader.js";
import type { MissionTemplate } from "../data/types.js";
import type { MissionPlan } from "./plan.js";
import { describeWeather } from "./weather.js";
import { toDisplayDate } from "../util/dates.js";
import { dist, km } from "../util/geo.js";

export function buildBriefing(world: World, plan: MissionPlan, template: MissionTemplate): string {
  const sq = world.squadron(plan.squadronId);
  const type = world.aircraftType(plan.aircraftTypeId);
  const targetDist = dist(plan.homeField, plan.target);
  const gridX = Math.floor(plan.target.x / 10000);
  const gridZ = Math.floor(plan.target.z / 10000);

  const body = template.briefTemplate
    .replaceAll("{squadron}", sq.name)
    .replaceAll("{aircraft}", type.name)
    .replaceAll("{target}", plan.target.description)
    .replaceAll("{distance}", km(targetDist))
    .replaceAll("{grid}", `${String(gridX).padStart(2, "0")}${String(gridZ).padStart(2, "0")}`)
    .replaceAll("{field}", plan.homeField.name)
    .replaceAll("{count}", String(plan.crew.length))
    .replaceAll("{alt}", String(Math.round((plan.waypoints.find((w) => w.action === "target" || w.action === "patrol")?.altM ?? plan.waypoints[1]?.altM ?? 2000) / 50) * 50));

  const lines = [
    `${sq.name} — ${template.name}`,
    `${toDisplayDate(plan.date)}, take-off ${plan.timeHHMM}`,
    ``,
    body,
    ``,
    `Weather: ${describeWeather(plan.weather)}.`,
    `Flight of ${plan.crew.length} × ${type.name} from ${plan.homeField.name}. ` +
      `Objective bears ${km(targetDist)} out; planned time airborne about ${plan.estFlightMin} minutes.`,
    plan.enemyFlights.length
      ? `Intelligence expects enemy fighter activity in the objective area.`
      : `No enemy air activity is currently reported on this sector, but keep your eyes moving.`,
    plan.groundObjects.some((g) => g.role === "aaa")
      ? `Flak has been reported near the objective. Do not linger below 1,000 m longer than the job requires.`
      : ``,
    ``,
    `Crew: ${plan.crew.map((c) => `${c.pilotName} (${c.marking})${c.isPlayerSeat ? " *" : ""}`).join(", ")}.`
  ].filter((l) => l !== null);

  return lines.join("\n");
}
