import type { World } from "../data/loader.js";
import type { Pt } from "../util/geo.js";

/** Resolve the dated historical line plus the campaign's cumulative ground-war shift. */
export function shiftedCampaignFront(
  world: World,
  mapId: string,
  date: string,
  frontShiftM: number
): Pt[] {
  return world.frontLine(mapId, date).map((point) => ({
    x: point.x,
    z: point.z + frontShiftM
  }));
}
