# Theater Logistics, Deeper Scoring, Timescale, and Capitulation

Canonical plan for Claude Code / Fable 5. Cursor mirror:
`C:\Users\jacob\.cursor\plans\theater_logistics_scoring_7c1e4b22.plan.md`

## Defaults (use unless user overrides)

- Keep existing **mission score** as the sortie base (`logistics.ts` / README scoring reference).
- Theater stocks **mean-revert toward baselines** — do not let pass-time starve both sides to ~2%.
- Winning operational pressure grants **winner regen/efficiency bonus** and **loser surcharge**.
- Capitulation is a **phased, historically gated** collapse — not 10–20 sorties or 100 straight wins.
- `daysPerTurn` 1–7 stays; weekly turns must be **economically equivalent per calendar day**.
- Soft floors + baselines; after capitulation **lock combat exports**, keep roster/history readable.

## Implementation order

1. `diagnose-pass-time-drain`
2. `timescale-prefs`
3. `deepen-campaign-scoring`
4. `capitulation-victory`
5. `verify-logistics-scoring`

## Todo checklist

- [ ] Fix symmetric pass-time supply collapse (baselines, floors, regen vs sortie burn)
- [ ] Prove 1-day vs 7-day turn parity over the same calendar span
- [ ] Add operational turn score + winner logistics bonus on existing mission score base
- [ ] Add strain → collapse → capitulation with historical gates
- [ ] Regressions + typecheck + full test + build

---

## Root cause

In `turn.ts`, each pass-time day:

1. Every squadron flies off-screen (`simulateSquadronDay`) → sorties/losses both sides.
2. `applyDailyLogistics` applies tiny regen (~+1.2% supply) minus sortie/loss burn.
3. With many squadrons, **burn > regen for both coalitions**, so bars fall together.
4. Floor ~0.02 prevents recovery to a healthy theater. No winner/loser split on idle days.

Mission AAR impacts are already somewhat asymmetric; pass-time is not.

---

## 1. Theater logistics model

Mean-reverting daily update:

```text
target = baseline(map, side, date) + eventBias + momentum*k
regen  = (target - current) * recoveryRate
burn   = f(sorties, losses) * burnScale
bonus  = winnerShare or -loserShare   // from turn operational pressure
next   = clamp(current + regen - burn + bonus, softFloor, ceiling)
```

Quiet weeks ≈ baseline. Intense weeks dip; **winner recovers**, loser rations.

Add theater profile data (JSON or `theaterProfiles`) with dated baselines / soft floors / recovery rates for Stalingrad and Rheinland. Keep existing world-event `supplyDelta` as shocks.

Primary files: `turn.ts`, `logistics.ts`, theater profile data, Settings preview.

---

## 2. Deeper scoring (mission score as base)

| Layer | Role |
|---|---|
| Mission score | Existing debrief components (unchanged core) |
| Operational turn score | Sortie balance, losses, logistics vs baseline, front pressure |
| Winner logistics bonus | Efficiency/regen to winning side; surcharge to loser |
| Career points | Keep current pilot progression |

Show a short **Sector Assessment** on Campaign tab after each turn.

Player sorties feed the ledger but alone cannot flip a theater.

---

## 3. Timescale

`daysPerTurn` already 1–7. Requirements:

- Economics computed **per calendar day** inside the day loop
- UI: “Turn length: 1 day … 1 week” + estimated turns to cover theater window
- Events/intel decay remain calendar-correct
- Audit repair/replacements so weekly turns neither skip nor double-charge recovery

Shorter wars = fewer sittings across the **same historical dates**, not faster collapse.

---

## 4. Capitulation

Phases: **Strain → Collapse → Capitulation**.

Requires all of:

- Historical eligibility window for that map/side
- Sustained multi-metric stress for N timescale-scaled weeks (stocks below softFloor, bad momentum, frozen replacements, front threshold, grounded viability)
- Not triggerable by ~100 player wins while enemy baselines still hold

Campaign status: `active` | `strain_*` | `collapse_*` | `won` | `lost`. Journal + dashboard banner; lock further combat exports on terminal states.

Theater length:

- Stalingrad / Rheinland stay historically paced
- “Several years” = multi-module career arcs where data exists, not one map inventing 1941–45

---

## Verification

- Pass 60 days with no/mixed player missions: both sides near baseline, not both collapsed
- Winner week: winner stocks recover faster than loser
- 7×1-day ≈ one 7-day turn within tolerance
- 100 player successes alone cannot capitulate enemy before gate + sustained strain
- Mission debrief math still matches current sortie scoring reference
- `npm run typecheck`, `npm test`, `npm run build`

## Likely files

- `src/core/campaign/turn.ts`
- `src/core/campaign/logistics.ts`
- `src/core/campaign/create.ts`, `state.ts`
- `src/core/db/migrations.ts`
- `src/core/config/theaterProfiles.ts` + `resources/data/base/*`
- `src/renderer/tabs/CampaignTab.tsx`, `SettingsTab.tsx`
- `tests/logistics.test.ts`, `tests/turn.test.ts`, new theater logistics tests
