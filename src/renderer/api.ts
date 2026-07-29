import type { MissionDraft } from "../core/mission/service.js";
import type { DiagnosticsReport } from "../core/config/il2.js";
import type { CampaignPrefs } from "../core/campaign/create.js";
import type { MissionPlan } from "../core/mission/plan.js";
import type { PlayerReadiness } from "../core/campaign/state.js";
import type { MissionPermissions } from "../core/mission/service.js";
import type {
  IntelPictureDto,
  IntelSubjectDto
} from "../core/campaign/intel.js";

declare global {
  interface Window {
    fcg: { invoke: (method: string, params?: unknown) => Promise<{ ok: boolean; data?: unknown; error?: string }> };
  }
}

export async function call<T = unknown>(method: string, params?: unknown): Promise<T> {
  const res = await window.fcg.invoke(method, params);
  if (!res.ok) throw new Error(res.error ?? "Unknown error");
  return res.data as T;
}

export type { MissionDraft, DiagnosticsReport, CampaignPrefs, MissionPlan };

export interface AppState {
  config: { il2Root: string | null; ownedPacks: string[]; activeCampaignId: string | null; wizardDone: boolean };
  packs: Array<{ id: string; dir: string }>;
  activePack: string;
  campaigns: Array<{ id: string; name: string; date: string; turn: number; mode: string }>;
}

export interface Dashboard {
  camp: {
    id: string; name: string; mapId: string; seed: string; currentDate: string; turn: number; mode: string;
    frontShiftM: number; supplyAllied: number; supplyAxis: number;
    fuelAllied: number; fuelAxis: number;
    munitionsAllied: number; munitionsAxis: number;
    logisticsMomentumAllied: number; logisticsMomentumAxis: number;
    prefs: CampaignPrefs;
    status: string;
    theaterPosture: {
      allied: { stressDays: number };
      axis: { stressDays: number };
      capitulated: "allied" | "axis" | null;
      capitulationDate: string | null;
    };
    lastAssessment: {
      turn: number; date: string; days: number;
      scores: { allied: number; axis: number };
      winner: "allied" | "axis" | null;
      margin: number;
      components: Array<{ key: string; label: string; allied: number; axis: number }>;
      summary: string[];
    } | null;
  };
  boards: Array<{
    friendly: boolean;
    squadron: { id: string; name: string; code: string; side: string; role: string; service: string };
    airfieldId: string | null; airfieldName: string;
    ready: number | null; damaged: number | null; repair: number | null; destroyed: number | null;
    activePilots: number | null; morale: number | null; tempo: number | null;
    typeName: string; strength: string; aces: string;
    intel: { confidence: number; source: string; ageDays: number | null };
  }>;
  events: Array<Record<string, unknown>>;
  persona: Record<string, unknown> | null;
  readiness: PlayerReadiness;
  replacements: Array<{
    id: string; kind: "aircraft" | "pilot"; type_id: string | null;
    stage: "factory" | "depot"; eta_date: string; created_date: string;
  }>;
  missionPermissions: MissionPermissions;
  draft: MissionDraft | null;
}

export interface CampaignMapDto {
  map: {
    id: string;
    name: string;
    sizeX: number;
    sizeZ: number;
    towns: Array<{ name: string; x: number; z: number }>;
  };
  front: Array<{ x: number; z: number }>;
  airfields: IntelSubjectDto[];
  squadrons: IntelSubjectDto[];
  draft: MissionDraft | null;
}

export type { IntelPictureDto, IntelSubjectDto };

export function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[(m ?? 1) - 1]} ${y}`;
}

export function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}
