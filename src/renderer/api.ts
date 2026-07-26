import type { MissionDraft } from "../core/mission/service.js";
import type { DiagnosticsReport } from "../core/config/il2.js";
import type { CampaignPrefs } from "../core/campaign/create.js";
import type { MissionPlan } from "../core/mission/plan.js";
import type { PlayerReadiness } from "../core/campaign/state.js";
import type { MissionPermissions } from "../core/mission/service.js";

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
  };
  boards: Array<{
    squadron: { id: string; name: string; code: string; side: string; role: string; service: string };
    airfieldId: string; airfieldName: string;
    ready: number; damaged: number; repair: number; destroyed: number;
    activePilots: number; morale: number; tempo: number; typeName: string;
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

export function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[(m ?? 1) - 1]} ${y}`;
}

export function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}
