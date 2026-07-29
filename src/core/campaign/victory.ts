import type { Side } from "../data/types.js";
import { cmpIso } from "../util/dates.js";
import type { SideResources } from "./logistics.js";
import type { TheaterLogisticsProfile } from "./theater.js";
import { theaterBaseline } from "./theater.js";

/** Phased, historically gated theater collapse: Strain → Collapse → Capitulation.
 *  Stress is counted per calendar day from multiple simultaneous metrics, so
 *  the thresholds are timescale-fair, and the terminal state additionally
 *  requires the map's historical eligibility window. A burst of player wins
 *  moves stocks, but mean reversion recovers them while baselines hold, so
 *  sustained multi-metric strain — not sortie count — decides the theater. */

export interface SidePosture {
  stressDays: number;
}

export interface TheaterPosture {
  allied: SidePosture;
  axis: SidePosture;
  capitulated: Side | null;
  capitulationDate: string | null;
}

export type SidePhase = "steady" | "strain" | "collapse";

export const STRAIN_PHASE_DAYS = 7;
export const COLLAPSE_PHASE_DAYS = 21;
export const CAPITULATION_STRESS_DAYS = 35;

export function normalizeTheaterPosture(value: unknown): TheaterPosture {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const sideDays = (side: string): number => {
    const candidate = (input[side] as Record<string, unknown> | undefined)?.stressDays;
    return typeof candidate === "number" && Number.isFinite(candidate)
      ? Math.max(0, Math.round(candidate))
      : 0;
  };
  const capitulated = input.capitulated === "allied" || input.capitulated === "axis"
    ? input.capitulated
    : null;
  return {
    allied: { stressDays: sideDays("allied") },
    axis: { stressDays: sideDays("axis") },
    capitulated,
    capitulationDate: typeof input.capitulationDate === "string" ? input.capitulationDate : null
  };
}

export function sidePhase(posture: SidePosture): SidePhase {
  if (posture.stressDays >= COLLAPSE_PHASE_DAYS) return "collapse";
  if (posture.stressDays >= STRAIN_PHASE_DAYS) return "strain";
  return "steady";
}

export interface DailyStressInput {
  profile: TheaterLogisticsProfile;
  side: Side;
  date: string;
  stocks: SideResources;
  /** Cumulative front drift in km, positive = toward axis (allied gain). */
  alliedGainKm: number;
}

/** A day counts as stressed when at least three independent metrics fail. */
export function dailyStress(input: DailyStressInput): { stressed: boolean; failing: string[] } {
  const baseline = theaterBaseline(input.profile, input.side, input.date);
  const baselineAvg = (baseline.supply + baseline.fuel + baseline.munitions) / 3;
  const stockAvg = (input.stocks.supply + input.stocks.fuel + input.stocks.munitions) / 3;
  const enemyGainKm = input.side === "allied" ? -input.alliedGainKm : input.alliedGainKm;
  const failing: string[] = [];
  if (stockAvg < baselineAvg * 0.55 || input.stocks.supply < input.profile.softFloor + 0.04) {
    failing.push("stocks");
  }
  if (input.stocks.momentum < -0.15) failing.push("momentum");
  if (input.stocks.supply < 0.22) failing.push("replacements_frozen");
  if (input.stocks.fuel < 0.1) failing.push("fuel_grounded");
  if (enemyGainKm > 20) failing.push("front");
  return { stressed: failing.length >= 3, failing };
}

export function updateSidePosture(posture: SidePosture, stressed: boolean): SidePosture {
  return { stressDays: stressed ? posture.stressDays + 1 : Math.max(0, posture.stressDays - 1) };
}

/** Terminal gate: sustained stress plus the map's historical window plus a
 *  final depth check. Never triggerable while the side's baselines hold. */
export function capitulationReady(
  profile: TheaterLogisticsProfile,
  side: Side,
  date: string,
  posture: SidePosture,
  stocks: SideResources
): boolean {
  const gate = profile.capitulation[side];
  if (!gate) return false;
  if (cmpIso(date, gate.eligibleFrom) < 0) return false;
  if (posture.stressDays < CAPITULATION_STRESS_DAYS) return false;
  const stockAvg = (stocks.supply + stocks.fuel + stocks.munitions) / 3;
  return stockAvg < profile.softFloor + 0.06 && stocks.momentum < -0.2;
}

/** Campaign status string: active | strain_<side> | collapse_<side> | won | lost. */
export function campaignStatusFor(posture: TheaterPosture, playerSide: Side): string {
  if (posture.capitulated) {
    return posture.capitulated === playerSide ? "lost" : "won";
  }
  const phases: Array<{ side: Side; phase: SidePhase; days: number }> = [
    { side: "allied", phase: sidePhase(posture.allied), days: posture.allied.stressDays },
    { side: "axis", phase: sidePhase(posture.axis), days: posture.axis.stressDays }
  ];
  const rank: Record<SidePhase, number> = { steady: 0, strain: 1, collapse: 2 };
  const worst = phases.sort((a, b) => rank[b.phase] - rank[a.phase] || b.days - a.days)[0];
  return worst.phase === "steady" ? "active" : `${worst.phase}_${worst.side}`;
}

export function isTerminalStatus(status: string): boolean {
  return status === "won" || status === "lost";
}
