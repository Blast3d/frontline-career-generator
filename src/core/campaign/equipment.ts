import type { World } from "../data/loader.js";
import type {
  AircraftType,
  MissionTemplate,
  SquadronDef
} from "../data/types.js";

export interface PilotMeritRecord {
  careerPoints: number;
  victories: number;
  groundVictories: number;
  missionSuccesses: number;
}

export function equipmentMerit(pilot: PilotMeritRecord): number {
  return Math.max(
    0,
    Math.round(
      pilot.careerPoints +
      pilot.victories * 4 +
      pilot.groundVictories * 2 +
      pilot.missionSuccesses * 3
    )
  );
}

export function aircraftMeritRequired(
  world: World,
  squadron: SquadronDef,
  date: string,
  typeId: string
): number {
  const allocation = world
    .squadronAircraftAllocations(squadron, date)
    .filter((entry) => entry.typeId === typeId)
    .sort((a, b) => b.meritRequired - a.meritRequired)[0];
  return allocation?.meritRequired ?? 0;
}

export function aircraftEligible(
  world: World,
  squadron: SquadronDef,
  date: string,
  typeId: string,
  pilot: PilotMeritRecord
): boolean {
  const activeAllocation = world
    .squadronAircraftAllocations(squadron, date)
    .some((entry) => entry.typeId === typeId);
  return activeAllocation &&
    equipmentMerit(pilot) >= aircraftMeritRequired(world, squadron, date, typeId);
}

type PayloadKind = AircraftType["payloads"][number]["kind"];

function compatiblePayloadKinds(requestedKind: MissionTemplate["payloadKind"]): PayloadKind[] {
  if (requestedKind === "mixed") return ["mixed", "rockets", "bombs"];
  if (requestedKind === "rockets") return ["rockets", "mixed"];
  if (requestedKind === "bombs") return ["bombs", "mixed"];
  if (requestedKind === "camera") return ["camera"];
  return ["guns"];
}

export function eligiblePayloads(
  type: AircraftType,
  requestedKind: MissionTemplate["payloadKind"],
  pilot: PilotMeritRecord
): AircraftType["payloads"] {
  const merit = equipmentMerit(pilot);
  const kinds = compatiblePayloadKinds(requestedKind);
  return type.payloads
    .filter((payload) => kinds.includes(payload.kind) && merit >= payload.meritRequired)
    .sort((a, b) =>
      kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
      b.meritRequired - a.meritRequired ||
      a.id - b.id
    );
}

export function selectPilotPayload(
  type: AircraftType,
  requestedKind: MissionTemplate["payloadKind"],
  pilot: PilotMeritRecord
): AircraftType["payloads"][number] | undefined {
  return eligiblePayloads(type, requestedKind, pilot)[0];
}

export function selectUnitPayload(
  type: AircraftType,
  requestedKind: MissionTemplate["payloadKind"]
): AircraftType["payloads"][number] {
  const kinds = compatiblePayloadKinds(requestedKind);
  return [...type.payloads]
    .filter((payload) => kinds.includes(payload.kind))
    .sort((a, b) =>
      kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
      b.meritRequired - a.meritRequired ||
      a.id - b.id
    )[0] ?? type.payloads.find((payload) => payload.kind === "guns") ?? type.payloads[0];
}

export function allocationCounts(
  allocations: SquadronDef["aircraft"],
  total: number
): Map<string, number> {
  const byType = new Map<string, { share: number; order: number }>();
  allocations.forEach((entry, order) => {
    const current = byType.get(entry.typeId);
    byType.set(entry.typeId, {
      share: (current?.share ?? 0) + entry.share,
      order: current?.order ?? order
    });
  });
  const entries = [...byType]
    .filter(([, value]) => value.share > 0)
    .sort((a, b) => a[1].order - b[1].order);
  const result = new Map(entries.map(([typeId]) => [typeId, 0]));
  if (total <= 0 || entries.length === 0) return result;

  const shareTotal = entries.reduce((sum, [, value]) => sum + value.share, 0);
  const targets = entries.map(([typeId, value]) => {
    const exact = total * value.share / shareTotal;
    const count = Math.floor(exact);
    result.set(typeId, count);
    return { typeId, exact, remainder: exact - count, share: value.share };
  });

  let assigned = [...result.values()].reduce((sum, count) => sum + count, 0);
  for (const target of [...targets].sort((a, b) => b.remainder - a.remainder || b.share - a.share)) {
    if (assigned >= total) break;
    result.set(target.typeId, (result.get(target.typeId) ?? 0) + 1);
    assigned++;
  }

  if (total >= targets.length) {
    for (const target of targets) {
      if ((result.get(target.typeId) ?? 0) > 0) continue;
      const donor = [...targets]
        .sort((a, b) => (result.get(b.typeId) ?? 0) - (result.get(a.typeId) ?? 0))
        .find((candidate) => (result.get(candidate.typeId) ?? 0) > 1);
      if (!donor) break;
      result.set(donor.typeId, (result.get(donor.typeId) ?? 0) - 1);
      result.set(target.typeId, 1);
    }
  }

  return result;
}
