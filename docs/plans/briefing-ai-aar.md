# Briefing Landmarks, AI Attack Geometry, and AAR Crew Matching

Canonical implementation plan for the next agent pass. Cursor mirror:
`C:\Users\jacob\.cursor\plans\briefing_ai_aar_plan_8f3c2a91.plan.md`

## Defaults (use these unless the user overrides)

1. Landmark v1: curated `briefName` / phrase overrides + nearest-town fallback + airfield + grid.
2. AI wingmen absent from SP logs: **warn-only**, no invented takeoff/kill credit; improve diagnostics/copy.
3. Defer `MCU_CMD_Attack` trial until AttackArea + ~10 km IP is stable.

## Implementation order

1. **AAR crew-match debug** (`aar-crew-match-debug`)
2. **Landmark phrases** (`landmark-phrases`)
3. **AI IP / AttackArea policy** (`attack-mcu-geometry`)

## Todo checklist

- [ ] `aar-crew-match-debug` — Harden log plane→crew matching; structured unmatched reasons; Carl Perry–class cases
- [ ] `landmark-phrases` — Phrase library; all briefing `{target}` / intercept descriptions player-facing
- [ ] `attack-mcu-geometry` — Last nav WP ~10 km short; AttackArea policy; ForceComplete egress; anti-circle regressions

---

## 1. Landmark phrase library

### Problem

Briefings show backend jargon, e.g.:

> Signals … near Enemy bomber corridor to Bridge crossing 05 strategic area (1013).

Built from `Enemy bomber corridor to ${site.name} strategic area` where `site.name` is inventory text like `Bridge crossing 05`.

### Approach

Keep sim IDs/coords as truth. Resolve a separate player phrase.

| Layer | Example |
|---|---|
| Truth | `rh_bridge_05`, kinds, x/y/z |
| Phrase | `the Meuse crossing west of Liège` |

**Data:** optional `briefName` / `briefHint` on `strategic_locations.json`, or `location_phrases.json`.

**Fallback:** nearest `maps[].towns[]` → nearest airfield → grid only.

**API sketch:**

```ts
resolveLocationPhrase(world, { mapId, x, z, kind?, strategicLocationId?, role })
→ { short, phrase, grid, source: "curated" | "nearest_town" | "airfield" | "grid" }
```

**Wire:** intercept defended-target description in `plan.ts`; other strike/escort/assault descriptions; `buildBriefing` `{target}` must only see resolved phrases.

Never use the words “strategic area” in player text.

---

## 2. AttackArea vs Attack, 10 km IP, anti-circling

### MCU lookup

| MCU | Role |
|---|---|
| `MCU_CMD_Attack` | Attack a **specific object** (target link → entity). Defer for v1. |
| `MCU_CMD_AttackArea` | Attack air / ground objects / area in radius for `Time`. Current FCG path. Flags: AttackAir, AttackGround, AttackGTargets. |

FCG today: AttackArea only; ground strikes use entity Targets + `AttackGTargets=1`.

### Geometry policy

```text
… → IP / last nav WP (~10 km short of target)
     → triggers AttackArea
     → bingo Type 9 + timeout → ForceComplete + deactivate attack timers
     → lateral egress (not through target)
     → RTB guard cancels pending attack/patrol/cover timers
     → approach → Land
```

- Last **navigation** waypoint ≈ 10 km before target on attack axis.
- Do not continue a route waypoint straight through the bullseye while attack is active.
- Reconcile existing 8–12 km approach validation with IP ≈ 10 km; closer “final” points must not become through-target flyovers.
- Never trigger AttackArea and next WP in the same tick. ForceComplete → short timer → egress.
- Waypoint Area for aircraft ~200 m (editor manual) to avoid hunting/circling.

### Circling causes to guard

- WP Area too small
- AttackArea never ForceCompleted
- Attack ordered over/past target
- Tiny patrol orbits without egress (partially fixed already)

### References

- IL-2 Mission Editor manual (Attack / AttackArea / ForceComplete / waypoint Area)
- Forum: leave AttackArea → next WP
- Forum: AttackArea priorities
- Update 4.003 AI circle / bomb fixes
- PWCG notes: `../PWCGCampaign-master/AI AGENT INFO.txt` (read-only)

---

## 3. AAR unmatched crew (“Carl Perry”)

### Symptom

`Some flight aircraft could not be matched in this log set: Carl Perry. Unmatched crew received no takeoff credit.`

From `src/core/logs/aar.ts`: unmatched crew → `tookOff: false` + `unmatchedNote`.

### Current match

```ts
obj.name.startsWith(slot.pilotName) && obj.name.includes(slot.marking)
// AType:10 fallback: pp.name.startsWith(slot.pilotName)
```

Export writes Plane Name as `` `${pilotName} ${marking}` `` (space).
AAR comment/tests still mention ` — ` (em dash). Align one canonical formatter.

### Investigate in order

1. AI wingman absent from imported SP log (warning correct; improve UX)
2. Name/marking format drift / truncation / ascii scrubbing
3. Match too strict/loose
4. Wrong/partial log set or trim cutting spawn lines
5. Air-start credit only applies after a successful name match

### Fix steps

1. Reproduce with real `.Mission` Plane Name vs log `NAME=` lines when available
2. Structured per-seat diagnostics: `absent` | `name_mismatch` | `marking_mismatch` | `ambiguous`
3. Canonical export+AAR+test identity formatter; accept legacy separators when parsing
4. Warn-only for absent wingmen (default); do not invent kills
5. Regressions: round-trip names, legacy separators, player-only multi-crew, coop merge

### Likely files

- `src/core/logs/aar.ts`
- `src/core/mission/export/missionfile.ts`
- AAR UI / `service.ts` for diagnostics display
- `tests/aar.test.ts`

---

## Verification

- Briefings use landmark phrases, not `Bridge crossing NN strategic area`
- Escort/strike/intercept: last nav WP ~10 km short; AttackArea ends via bingo/timeout ForceComplete; no through-target continuation
- AAR: export names match logs; unmatched seats show precise reason; no silent false takeoff credit
- `npm run typecheck`, `npm test`, `npm run build`
- Prefer focused tests while iterating; full suite before declaring done
