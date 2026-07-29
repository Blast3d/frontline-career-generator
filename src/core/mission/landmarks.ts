import { World } from "../data/loader.js";
import { dist } from "../util/geo.js";

/** Player-facing location phrases for briefings. Sim IDs and coordinates stay
 *  the source of truth; this resolves a separate presentation phrase so orders
 *  never leak backend inventory names ("Bridge crossing 05") or the words
 *  "strategic area". Resolution order: curated briefName/briefHint override on
 *  the strategic location, nearest map town, nearest airfield, grid only. */

const MAX_TOWN_DISTANCE_M = 30_000;
const MAX_AIRFIELD_DISTANCE_M = 40_000;

/** Player-facing nouns per target kind; keep these free of backend jargon. */
const KIND_NOUNS: Record<string, string> = {
  patrol_zone: "patrol sector",
  enemy_aircraft: "reported air activity",
  friendly_flight: "ground concentration",
  ground_units: "armored concentration",
  artillery: "artillery battery",
  rail: "rail objective",
  convoy: "supply convoy",
  bridge: "bridge crossing",
  shipping: "river traffic",
  recon_area: "photographic objective",
  front_sector: "front sector",
  airfield: "airfield"
};

export interface LocationPhraseQuery {
  mapId: string;
  x: number;
  z: number;
  /** Target kind used to pick the player-facing noun. */
  kind?: string;
  /** Enables curated briefName/briefHint overrides from strategic_locations.json. */
  strategicLocationId?: string;
  /** Where the phrase will appear; reserved for role-specific phrasing. */
  role?: "target" | "defended_site" | "reference";
}

export interface LocationPhrase {
  /** Compact label: a town name, "<field> airfield", or a curated briefName. */
  short: string;
  /** Full phrase for sentence use, e.g. "the bridge crossing near Kalach". */
  phrase: string;
  /** Ten-kilometre map grid, e.g. "1013". */
  grid: string;
  source: "curated" | "nearest_town" | "airfield" | "grid";
}

export function locationGrid(x: number, z: number): string {
  return `${String(Math.floor(x / 10000)).padStart(2, "0")}${String(Math.floor(z / 10000)).padStart(2, "0")}`;
}

export function resolveLocationPhrase(world: World, query: LocationPhraseQuery): LocationPhrase {
  const grid = locationGrid(query.x, query.z);
  const noun = KIND_NOUNS[query.kind ?? ""] ?? "objective";
  if (query.strategicLocationId) {
    const site = world.ds.strategicLocations.find(
      (candidate) => candidate.id === query.strategicLocationId
    );
    if (site?.briefName) {
      return {
        short: site.briefName,
        phrase: site.briefHint ?? site.briefName,
        grid,
        source: "curated"
      };
    }
  }
  const towns = world.map(query.mapId).towns;
  const town = towns.length
    ? towns.reduce((best, candidate) => (dist(candidate, query) < dist(best, query) ? candidate : best))
    : undefined;
  if (town && dist(town, query) <= MAX_TOWN_DISTANCE_M) {
    return {
      short: town.name,
      phrase: `the ${noun} near ${town.name}`,
      grid,
      source: "nearest_town"
    };
  }
  const fields = world.ds.airfields.filter((candidate) => candidate.mapId === query.mapId);
  const field = fields.length
    ? fields.reduce((best, candidate) => (dist(candidate, query) < dist(best, query) ? candidate : best))
    : undefined;
  if (field && dist(field, query) <= MAX_AIRFIELD_DISTANCE_M) {
    return {
      short: `${field.name} airfield`,
      phrase: `the ${noun} near ${field.name} airfield`,
      grid,
      source: "airfield"
    };
  }
  return {
    short: `grid ${grid}`,
    phrase: `the ${noun} in grid ${grid}`,
    grid,
    source: "grid"
  };
}
