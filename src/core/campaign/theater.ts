import type { Side } from "../data/types.js";
import { cmpIso } from "../util/dates.js";
import type { SideResources } from "./logistics.js";

/** Theater logistics model: each map carries dated stock baselines per side and
 *  a mean-reverting daily update. Pass-time days pull stocks toward the current
 *  baseline instead of letting sortie burn starve both coalitions to the floor;
 *  quiet weeks settle near baseline, intense weeks dip and recover. World-event
 *  supplyDelta shocks and mission-score impacts still move stocks directly. */

export interface TheaterStockBaseline {
  supply: number;
  fuel: number;
  munitions: number;
}

export interface TheaterPhase {
  /** ISO date this phase begins (inclusive). Phases must be sorted ascending. */
  from: string;
  baseline: Record<Side, TheaterStockBaseline>;
}

export interface TheaterLogisticsProfile {
  mapId: string;
  /** Historical window the campaign is expected to resolve inside. */
  window: { start: string; end: string };
  /** Daily updates never push a stock below this on their own. */
  softFloor: number;
  ceiling: number;
  /** Fraction of the gap to baseline recovered per calendar day. */
  recoveryRate: number;
  /** Scales sortie/loss burn for the theater. */
  burnScale: number;
  /** Which side may capitulate on this map, and the earliest eligible date. */
  capitulation: Record<Side, { eligibleFrom: string } | null>;
  phases: TheaterPhase[];
}

const GENERIC_PROFILE: TheaterLogisticsProfile = {
  mapId: "generic",
  window: { start: "1941-01-01", end: "1945-05-08" },
  softFloor: 0.08,
  ceiling: 1,
  recoveryRate: 0.1,
  burnScale: 1,
  capitulation: { allied: null, axis: null },
  phases: [{
    from: "1941-01-01",
    baseline: {
      allied: { supply: 0.6, fuel: 0.62, munitions: 0.6 },
      axis: { supply: 0.6, fuel: 0.62, munitions: 0.6 }
    }
  }]
};

const THEATER_LOGISTICS: Record<string, TheaterLogisticsProfile> = {
  stalingrad: {
    mapId: "stalingrad",
    window: { start: "1942-09-01", end: "1943-02-02" },
    softFloor: 0.08,
    ceiling: 1,
    recoveryRate: 0.1,
    burnScale: 1,
    capitulation: { allied: null, axis: { eligibleFrom: "1943-01-10" } },
    phases: [
      {
        from: "1942-09-01",
        baseline: {
          allied: { supply: 0.62, fuel: 0.64, munitions: 0.62 },
          axis: { supply: 0.58, fuel: 0.6, munitions: 0.62 }
        }
      },
      {
        from: "1942-11-19",
        baseline: {
          allied: { supply: 0.66, fuel: 0.66, munitions: 0.66 },
          axis: { supply: 0.5, fuel: 0.52, munitions: 0.54 }
        }
      },
      {
        from: "1942-12-16",
        baseline: {
          allied: { supply: 0.68, fuel: 0.68, munitions: 0.68 },
          axis: { supply: 0.36, fuel: 0.38, munitions: 0.42 }
        }
      },
      {
        from: "1943-01-10",
        baseline: {
          allied: { supply: 0.72, fuel: 0.7, munitions: 0.7 },
          axis: { supply: 0.22, fuel: 0.24, munitions: 0.28 }
        }
      }
    ]
  },
  rheinland: {
    mapId: "rheinland",
    window: { start: "1944-09-17", end: "1945-04-30" },
    softFloor: 0.08,
    ceiling: 1,
    recoveryRate: 0.1,
    burnScale: 1,
    capitulation: { allied: null, axis: { eligibleFrom: "1945-03-07" } },
    phases: [
      {
        from: "1944-09-01",
        baseline: {
          allied: { supply: 0.7, fuel: 0.72, munitions: 0.7 },
          axis: { supply: 0.52, fuel: 0.5, munitions: 0.55 }
        }
      },
      {
        from: "1944-12-16",
        baseline: {
          allied: { supply: 0.64, fuel: 0.66, munitions: 0.64 },
          axis: { supply: 0.56, fuel: 0.55, munitions: 0.58 }
        }
      },
      {
        from: "1945-01-15",
        baseline: {
          allied: { supply: 0.72, fuel: 0.72, munitions: 0.7 },
          axis: { supply: 0.44, fuel: 0.42, munitions: 0.46 }
        }
      },
      {
        from: "1945-03-01",
        baseline: {
          allied: { supply: 0.76, fuel: 0.76, munitions: 0.74 },
          axis: { supply: 0.28, fuel: 0.26, munitions: 0.32 }
        }
      }
    ]
  }
};

export function theaterLogisticsProfile(mapId: string): TheaterLogisticsProfile {
  return THEATER_LOGISTICS[mapId] ?? { ...GENERIC_PROFILE, mapId };
}

export function theaterBaseline(
  profile: TheaterLogisticsProfile,
  side: Side,
  date: string
): TheaterStockBaseline {
  let current = profile.phases[0];
  for (const phase of profile.phases) {
    if (cmpIso(phase.from, date) <= 0) current = phase;
    else break;
  }
  return current.baseline[side];
}

export interface DailyTheaterInput {
  profile: TheaterLogisticsProfile;
  side: Side;
  date: string;
  current: SideResources;
  /** This side's sorties and losses for the single calendar day. */
  sorties: number;
  losses: number;
  /** This side's share of the day's front movement in km (positive = gaining). */
  pressureKm: number;
  /** Small daily supply/fuel/munitions noise, already rolled by the caller. */
  noise: TheaterStockBaseline;
}

/** One calendar day of theater economics for one side:
 *  target = baseline + momentum bias; regen = (target - current) * recoveryRate;
 *  burn = f(sorties, losses); next = clamp(current + regen - burn + noise).
 *  Daily updates never push a stock below the soft floor on their own, but a
 *  stock already below it recovers gradually instead of snapping up. */
export function dailyTheaterUpdate(input: DailyTheaterInput): SideResources {
  const { profile, current } = input;
  const baseline = theaterBaseline(profile, input.side, input.date);
  const momentumBias = current.momentum * 0.05;
  const pressureEffect = Math.max(-2.5, Math.min(2.5, input.pressureKm)) * 0.004;
  const burn = (perSortie: number, perLoss: number): number =>
    (input.sorties * perSortie + input.losses * perLoss) * profile.burnScale;
  const next = (currentValue: number, target: number, dayBurn: number, noise: number): number => {
    const regen = (Math.min(profile.ceiling, target) - currentValue) * profile.recoveryRate;
    const floor = Math.min(currentValue, profile.softFloor);
    return Math.max(floor, Math.min(profile.ceiling, currentValue + regen - dayBurn + noise));
  };
  const supply = next(
    current.supply,
    baseline.supply + momentumBias,
    burn(0.0001, 0.0022),
    input.noise.supply
  );
  const fuel = next(
    current.fuel,
    baseline.fuel + momentumBias,
    burn(0.0002, 0.001),
    input.noise.fuel
  );
  const munitions = next(
    current.munitions,
    baseline.munitions + momentumBias,
    burn(0.00015, 0.0006),
    input.noise.munitions
  );
  const momentum = Math.max(-1, Math.min(1,
    current.momentum * 0.95 +
    pressureEffect * 0.9 -
    input.losses * 0.005 +
    (input.sorties > 0 ? 0.0005 : -0.001)
  ));
  return { supply, fuel, munitions, momentum };
}
