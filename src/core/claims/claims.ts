import { Db } from "../db/database.js";
import { Rng } from "../util/rng.js";
import { newId } from "../util/id.js";
import { appendPilotHistory } from "../campaign/history.js";

/** Victory-claim adjudication, in the period spirit: you only get what you claim,
 *  claims need corroboration, and over-claiming past what the wing saw gets denied.
 *
 *  Confirmation chance =
 *    base 0.45
 *    +0.35 if the combat log verified the kill (AType:3 with the claimant as attacker)
 *    +0.15 if at least one other flight member survived to witness
 *    -0.30 for each earlier unverified claim by the same pilot (over-claiming)
 *  clamped to [0.03, 0.98]; ground claims are easier to verify (+0.1). */

export interface ClaimInput {
  pilotId: string;
  kind: "air" | "ground";
  target: string;
  logVerified: boolean;
}

export interface AdjudicatedClaim extends ClaimInput {
  id: string;
  status: "confirmed" | "denied";
  notes: string;
}

export type ClaimWitnesses = number | ((claim: ClaimInput) => number);

export function adjudicateClaims(
  claims: ClaimInput[],
  witnesses: ClaimWitnesses,
  rng: Rng
): AdjudicatedClaim[] {
  const out: AdjudicatedClaim[] = [];
  const overclaimCount = new Map<string, number>();
  for (const c of claims) {
    const witnessCount = Math.max(
      0,
      typeof witnesses === "function" ? witnesses(c) : witnesses
    );
    let p = 0.45;
    const notes: string[] = [];
    if (c.logVerified) {
      p += 0.35;
      notes.push("corroborated by the combat log");
    } else {
      const prior = overclaimCount.get(c.pilotId) ?? 0;
      p -= 0.3 * prior;
      overclaimCount.set(c.pilotId, prior + 1);
      if (prior > 0) notes.push("no corroboration for repeated claim");
    }
    if (witnessCount > 0) {
      p += 0.15;
      notes.push(`${witnessCount} witness${witnessCount > 1 ? "es" : ""} in the flight`);
    } else {
      notes.push("no surviving witnesses");
    }
    if (c.kind === "ground") p += 0.1;
    p = Math.max(0.03, Math.min(0.98, p));
    const confirmed = rng.chance(p);
    out.push({
      ...c,
      id: newId("clm"),
      status: confirmed ? "confirmed" : "denied",
      notes: notes.join("; ")
    });
  }
  return out;
}

export function persistClaims(db: Db, campaignId: string, missionId: string, claims: AdjudicatedClaim[]): void {
  const mission = db.get(
    "SELECT date, turn FROM missions WHERE id=? AND campaign_id=?",
    [missionId, campaignId]
  );
  for (const c of claims) {
    db.run(
      `INSERT INTO claims (id, campaign_id, mission_id, pilot_id, kind, target, log_verified, status, notes)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [c.id, campaignId, missionId, c.pilotId, c.kind, c.target, c.logVerified ? 1 : 0, c.status, c.notes]
    );
    if (c.status === "confirmed") {
      db.run(
        c.kind === "air"
          ? "UPDATE pilots SET victories=victories+1, career_points=career_points+5 WHERE id=?"
          : "UPDATE pilots SET ground_victories=ground_victories+1, career_points=career_points+1 WHERE id=?",
        [c.pilotId]
      );
      const pilot = db.get(
        "SELECT squadron_id FROM pilots WHERE id=? AND campaign_id=?",
        [c.pilotId, campaignId]
      );
      if (mission && pilot) {
        appendPilotHistory(db, {
          campaignId,
          pilotId: c.pilotId,
          squadronId: String(pilot.squadron_id),
          missionId,
          date: String(mission.date),
          turn: Number(mission.turn),
          kind: "victory",
          source: "flown",
          summary: `${c.kind === "air" ? "Aerial" : "Ground"} victory confirmed: ${c.target}.`,
          details: {
            victoryKind: c.kind,
            target: c.target,
            logVerified: c.logVerified,
            claimId: c.id
          }
        });
      }
    } else {
      db.run("UPDATE pilots SET claims_denied = claims_denied + 1 WHERE id=?", [c.pilotId]);
    }
  }
}
