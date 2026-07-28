import type { World } from "../data/loader.js";
import type {
  AircraftType,
  Role,
  Side,
  SquadronDef,
  VehicleType
} from "../data/types.js";
import { cmpIso } from "../util/dates.js";

export type OwnedContentPacks = readonly string[] | undefined;
type PayloadKind = AircraftType["payloads"][number]["kind"];

export function contentPackOwned(
  contentPack: string,
  ownedPacks: OwnedContentPacks
): boolean {
  return ownedPacks === undefined || ownedPacks.includes(contentPack);
}

export function aircraftAvailableOnDate(type: AircraftType, date: string): boolean {
  return cmpIso(type.availableFrom, date) <= 0 &&
    (!type.availableTo || cmpIso(date, type.availableTo) <= 0);
}

export function squadronActiveOnDate(squadron: SquadronDef, date: string): boolean {
  return squadron.basing.some((entry) => cmpIso(entry.from, date) <= 0) &&
    squadron.aircraft.some((entry) =>
      cmpIso(entry.from, date) <= 0 &&
      (!entry.to || cmpIso(date, entry.to) <= 0)
    );
}

export function eligibleSquadronAircraft(
  world: World,
  squadron: SquadronDef,
  date: string,
  options: {
    ownedPacks?: readonly string[];
    roles?: readonly Role[];
    payloadKinds?: readonly PayloadKind[];
  } = {}
): AircraftType[] {
  if (!squadronActiveOnDate(squadron, date)) return [];
  const unique = new Map<string, AircraftType>();
  for (const allocation of world.squadronAircraftAllocations(squadron, date)) {
    const type = world.aircraftType(allocation.typeId);
    if (!aircraftAvailableOnDate(type, date)) continue;
    if (!contentPackOwned(type.contentPack, options.ownedPacks)) continue;
    if (options.roles?.length && !options.roles.some((role) => type.roles.includes(role))) continue;
    if (
      options.payloadKinds?.length &&
      !type.payloads.some((payload) => options.payloadKinds!.includes(payload.kind))
    ) continue;
    unique.set(type.id, type);
  }
  return [...unique.values()];
}

/** Career entry is intentionally stricter than AI package eligibility. */
export function eligiblePlayerCareerAircraft(
  world: World,
  squadron: SquadronDef,
  date: string,
  ownedPacks?: readonly string[],
  requireOperationalDate = true
): AircraftType[] {
  if (!squadron.playerSelectable) return [];
  const candidates = requireOperationalDate
    ? eligibleSquadronAircraft(world, squadron, date, { ownedPacks })
    : world.squadronAircraftAllocations(squadron, date)
      .map((allocation) => world.aircraftType(allocation.typeId))
      .filter((type) =>
        aircraftAvailableOnDate(type, date) &&
        contentPackOwned(type.contentPack, ownedPacks)
      );
  return candidates
    .filter((type) => type.control === "flyable");
}

/** Mission packages use every exportable historical unit and native aircraft.
 * `playerSelectable` and aircraft `control` are player-career constraints only. */
export function eligibleMissionSquadrons(
  world: World,
  options: {
    mapId: string;
    date: string;
    side: Side;
    excludeSquadronId?: string;
    squadronRoles?: readonly Role[];
    aircraftRoles?: readonly Role[];
    payloadKinds?: readonly PayloadKind[];
    ownedPacks?: readonly string[];
  }
): Array<{ squadron: SquadronDef; type: AircraftType }> {
  return world.squadronsOnMap(options.mapId).flatMap((squadron) => {
    if (squadron.side !== options.side || squadron.id === options.excludeSquadronId) return [];
    if (!squadron.missionExportable) return [];
    if (
      options.squadronRoles?.length &&
      !options.squadronRoles.includes(squadron.role)
    ) return [];
    return eligibleSquadronAircraft(world, squadron, options.date, {
      ownedPacks: options.ownedPacks,
      roles: options.aircraftRoles,
      payloadKinds: options.payloadKinds
    }).map((type) => ({ squadron, type }));
  });
}

export function eligibleMissionVehicles(
  world: World,
  options: {
    mapId: string;
    date: string;
    side: Side;
    kind: VehicleType["kind"];
    ownedPacks?: readonly string[];
  }
): VehicleType[] {
  return world.vehiclesFor(options.side, options.kind, options.mapId).filter((vehicle) =>
    contentPackOwned(vehicle.contentPack, options.ownedPacks) &&
    (!vehicle.availableFrom || cmpIso(vehicle.availableFrom, options.date) <= 0) &&
    (!vehicle.availableTo || cmpIso(options.date, vehicle.availableTo) <= 0)
  );
}
