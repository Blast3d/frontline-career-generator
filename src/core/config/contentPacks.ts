export type ContentPackKind = "battle" | "collector" | "vehicle";
export type ContentReadiness = "active" | "planned";

export interface ContentPackDefinition {
  id: string;
  label: string;
  kind: ContentPackKind;
  mapId?: string;
  mapName?: string;
  readiness: ContentReadiness;
}

export const CONTENT_PACKS: readonly ContentPackDefinition[] = [
  {
    id: "BOS",
    label: "Battle of Stalingrad",
    kind: "battle",
    mapId: "stalingrad",
    mapName: "Stalingrad",
    readiness: "active"
  },
  {
    id: "BOM",
    label: "Battle of Moscow",
    kind: "battle",
    mapId: "moscow",
    mapName: "Moscow",
    readiness: "planned"
  },
  {
    id: "BOK",
    label: "Battle of Kuban",
    kind: "battle",
    mapId: "kuban",
    mapName: "Kuban",
    readiness: "planned"
  },
  {
    id: "BOBP",
    label: "Battle of Bodenplatte",
    kind: "battle",
    mapId: "rheinland",
    mapName: "Rheinland",
    readiness: "active"
  },
  {
    id: "BON",
    label: "Battle of Normandy",
    kind: "battle",
    mapId: "normandy",
    mapName: "Normandy",
    readiness: "planned"
  },
  {
    id: "COLLECTOR",
    label: "Collector aircraft",
    kind: "collector",
    readiness: "active"
  },
  {
    id: "TC",
    label: "Tank Crew",
    kind: "vehicle",
    readiness: "planned"
  }
];

export const DEFAULT_OWNED_PACKS = ["BOS", "BOBP", "BON"] as const;

export function contentPackDefinition(id: string): ContentPackDefinition | undefined {
  return CONTENT_PACKS.find((pack) => pack.id === id.toUpperCase());
}

export function plannedOwnedTheaters(ownedPacks: readonly string[]): ContentPackDefinition[] {
  return CONTENT_PACKS.filter((pack) =>
    pack.kind === "battle" &&
    pack.readiness === "planned" &&
    ownedPacks.includes(pack.id)
  );
}
