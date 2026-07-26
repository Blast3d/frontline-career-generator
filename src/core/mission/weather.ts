import { World } from "../data/loader.js";
import { Rng } from "../util/rng.js";
import { seasonOf } from "../util/dates.js";
import { formatAltitude, formatTemperature, formatWindSpeed, type UnitSystem } from "../util/units.js";
import type { WeatherEntry } from "../data/types.js";

export interface WeatherRoll {
  entry: WeatherEntry;
  temperature: number;
  windDirDeg: number;
  windMs: number;
  /** flight conditions summary used in briefings and selection */
  ceilingM: number;
  visibilityM: number;
}

export function rollWeather(world: World, mapId: string, date: string, rng: Rng): WeatherRoll {
  const table = world.weatherTable(mapId);
  const season = seasonOf(date);
  const entries = table.seasons[season] ?? Object.values(table.seasons)[0];
  const entry = rng.weighted(entries.map((e) => ({ item: e, weight: e.weight })));
  const [tMin, tMax] = table.temperature[season] ?? [-10, 0];
  return {
    entry,
    temperature: Math.round(rng.range(tMin, tMax)),
    windDirDeg: rng.int(0, 359),
    windMs: rng.range(entry.windMs[0], entry.windMs[1]),
    ceilingM: entry.cloudLevel,
    visibilityM: entry.visibilityM
  };
}

export function describeWeather(w: WeatherRoll, units: UnitSystem = "metric"): string {
  const vis = w.visibilityM >= 9000 ? "excellent visibility" : w.visibilityM >= 5000 ? "fair visibility" : "poor visibility";
  return `${w.entry.name}, cloud base ${formatAltitude(w.ceilingM, units)}, ${vis}, wind ${formatWindSpeed(w.windMs, units)} from ${w.windDirDeg}\u00b0, ${formatTemperature(w.temperature, units)}`;
}
