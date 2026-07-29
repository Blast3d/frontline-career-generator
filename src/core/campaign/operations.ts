import type { Side } from "../data/types.js";
import type { SideResources } from "./logistics.js";
import type { TheaterLogisticsProfile } from "./theater.js";
import { theaterBaseline } from "./theater.js";

/** Operational turn score layered on top of the existing mission score: it
 *  reads the turn's sortie balance, loss exchange, logistics vs baseline, and
 *  front pressure, names a winner, and converts the margin into a winner
 *  regen bonus and loser surcharge. Player sorties feed the ledger through a
 *  capped contribution and alone cannot flip a theater. */

export interface OperationalComponent {
  key: string;
  label: string;
  allied: number;
  axis: number;
}

export interface OperationalAssessment {
  turn: number;
  date: string;
  days: number;
  scores: Record<Side, number>;
  winner: Side | null;
  margin: number;
  components: OperationalComponent[];
  summary: string[];
}

export interface OperationalTurnInput {
  turn: number;
  date: string;
  days: number;
  activity: Record<Side, { sorties: number; losses: number }>;
  /** Front movement this turn in km, positive = toward axis (allied gain). */
  frontShiftKm: number;
  stocks: Record<Side, SideResources>;
  profile: TheaterLogisticsProfile;
  /** The player's mission score this turn, if a mission was debriefed. */
  playerMissionScore?: number | null;
  playerSide?: Side;
}

const WINNER_MARGIN = 3;

function stockAverage(stocks: SideResources): number {
  return (stocks.supply + stocks.fuel + stocks.munitions) / 3;
}

export function assessOperationalTurn(input: OperationalTurnInput): OperationalAssessment {
  const totalSorties = Math.max(1, input.activity.allied.sorties + input.activity.axis.sorties);
  const sortieBalance = (side: Side): number =>
    ((input.activity[side].sorties - input.activity[side === "allied" ? "axis" : "allied"].sorties) /
      totalSorties) * 8;
  const lossExchange = (side: Side): number => {
    const enemy: Side = side === "allied" ? "axis" : "allied";
    return Math.max(-8, Math.min(8,
      (input.activity[enemy].losses - input.activity[side].losses) * 1.5
    ));
  };
  const logisticsVsBaseline = (side: Side): number => {
    const baseline = theaterBaseline(input.profile, side, input.date);
    const baselineAvg = (baseline.supply + baseline.fuel + baseline.munitions) / 3;
    return Math.max(-10, Math.min(10, (stockAverage(input.stocks[side]) - baselineAvg) * 25));
  };
  const frontPressure = (side: Side): number => {
    const gainKm = side === "allied" ? input.frontShiftKm : -input.frontShiftKm;
    return Math.max(-6, Math.min(6, gainKm * 1.5));
  };
  const playerContribution = (side: Side): number => {
    if (input.playerMissionScore === undefined || input.playerMissionScore === null) return 0;
    if (input.playerSide !== side) return 0;
    return Math.max(-3, Math.min(3, input.playerMissionScore / 10));
  };

  const components: OperationalComponent[] = [
    { key: "sorties", label: "Sortie balance", allied: sortieBalance("allied"), axis: sortieBalance("axis") },
    { key: "losses", label: "Loss exchange", allied: lossExchange("allied"), axis: lossExchange("axis") },
    { key: "logistics", label: "Logistics vs baseline", allied: logisticsVsBaseline("allied"), axis: logisticsVsBaseline("axis") },
    { key: "front", label: "Front pressure", allied: frontPressure("allied"), axis: frontPressure("axis") },
    { key: "player", label: "Player sortie", allied: playerContribution("allied"), axis: playerContribution("axis") }
  ];
  const scores: Record<Side, number> = {
    allied: Math.round(components.reduce((sum, component) => sum + component.allied, 0) * 10) / 10,
    axis: Math.round(components.reduce((sum, component) => sum + component.axis, 0) * 10) / 10
  };
  const margin = Math.abs(scores.allied - scores.axis);
  const winner: Side | null = margin >= WINNER_MARGIN
    ? (scores.allied > scores.axis ? "allied" : "axis")
    : null;

  const winnerName = winner === "allied" ? "Allied" : "Axis";
  const summary = [
    winner
      ? `${winnerName} forces hold the operational initiative (margin ${margin.toFixed(1)}).`
      : "The sector is contested; neither side holds a clear operational edge.",
    `Sorties ${input.activity.allied.sorties}:${input.activity.axis.sorties} (Allied:Axis), ` +
      `losses ${input.activity.allied.losses}:${input.activity.axis.losses}.`,
    input.frontShiftKm !== 0
      ? `The front moved ${Math.abs(input.frontShiftKm).toFixed(1)} km ${input.frontShiftKm > 0 ? "toward Axis" : "toward Allied"} territory.`
      : "The front line held."
  ];

  return { turn: input.turn, date: input.date, days: input.days, scores, winner, margin, components, summary };
}

export interface OperationalPressureDelta {
  supply: number;
  fuel: number;
  munitions: number;
  momentum: number;
}

/** Winner logistics bonus and loser surcharge, scaled per calendar day so a
 *  7-day turn applies the same total pressure as seven 1-day turns. */
export function operationalPressureDeltas(
  assessment: OperationalAssessment
): Record<Side, OperationalPressureDelta> {
  const none: OperationalPressureDelta = { supply: 0, fuel: 0, munitions: 0, momentum: 0 };
  if (!assessment.winner) return { allied: { ...none }, axis: { ...none } };
  const loser: Side = assessment.winner === "allied" ? "axis" : "allied";
  const perDay = Math.min(0.006, 0.0015 + assessment.margin * 0.0003);
  const total = perDay * assessment.days;
  const deltas: Record<Side, OperationalPressureDelta> = {
    allied: { ...none },
    axis: { ...none }
  };
  deltas[assessment.winner] = {
    supply: total,
    fuel: total * 0.8,
    munitions: total * 0.8,
    momentum: Math.min(0.05, 0.012 * assessment.days)
  };
  deltas[loser] = {
    supply: -total * 0.6,
    fuel: -total * 0.5,
    munitions: -total * 0.5,
    momentum: -Math.min(0.05, 0.012 * assessment.days)
  };
  return deltas;
}
