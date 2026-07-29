import React, { useContext, useEffect, useState } from "react";
import { call, fmtDate } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip, ErrorBox } from "../ui.js";
import type { AarSummary } from "../../core/logs/aar.js";
import type { AdjudicatedClaim, ClaimInput } from "../../core/claims/claims.js";
import type { TurnReport } from "../../core/campaign/turn.js";
import type { MissionScoreReport } from "../../core/campaign/logistics.js";
import type { DisciplineReport } from "../../core/campaign/discipline.js";

interface Candidates {
  logDir: string;
  candidates: Array<{ key: string; missionFile: string; files: string[]; hash: string; matchesDraft: boolean; alreadyImported: boolean }>;
}

export function AarTab() {
  const shell = useContext(ShellCtx);
  const draft = shell.dash?.draft ?? null;
  const [cands, setCands] = useState<Candidates | null>(null);
  const [chosen, setChosen] = useState<string[][]>([]);
  const [aar, setAar] = useState<AarSummary | null>(null);
  const [claims, setClaims] = useState<ClaimInput[]>([]);
  const [result, setResult] = useState<{
    claims: AdjudicatedClaim[];
    score: MissionScoreReport;
    discipline: DisciplineReport[];
    turn: TurnReport;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const disciplinaryScore = result?.score.breakdown.some(
    (component) => component.key === "unauthorized-configuration"
  ) ?? false;

  const scan = async () => {
    setErr(null);
    try { setCands(await call<Candidates>("aar.candidates")); }
    catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { void scan(); }, [shell.dash?.camp.turn]);

  const toggle = (files: string[]) => {
    const key = files.join("|");
    setChosen((c) => c.some((g) => g.join("|") === key) ? c.filter((g) => g.join("|") !== key) : [...c, files]);
    setAar(null); setResult(null);
  };

  const addManual = async () => {
    const files = await call<string[]>("aar.pickManual");
    if (files.length) { setChosen((c) => [...c, files]); setAar(null); }
  };

  const preview = async () => {
    if (!draft) return;
    setBusy(true); setErr(null);
    try {
      const a = await call<AarSummary>("aar.preview", { missionId: draft.id, fileGroups: chosen });
      setAar(a);
      const auto: ClaimInput[] = [];
      for (const c of a.crew) {
        for (const k of c.airKills) auto.push({ pilotId: c.pilotId, kind: "air", target: k.targetType, logVerified: true });
        for (const k of c.groundKills) auto.push({ pilotId: c.pilotId, kind: "ground", target: k.targetType, logVerified: true });
      }
      setClaims(auto);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const submit = async () => {
    if (!draft) return;
    setBusy(true); setErr(null);
    try {
      const out = await call<{
        aar: AarSummary;
        claims: AdjudicatedClaim[];
        score: MissionScoreReport;
        discipline: DisciplineReport[];
        turn: TurnReport;
      }>("aar.import", {
        missionId: draft.id, fileGroups: chosen, claims
      });
      setResult({
        claims: out.claims,
        score: out.score,
        discipline: out.discipline,
        turn: out.turn
      });
      setAar(out.aar);
      await shell.reload();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div>
      <h2 className="screen">After-action & debrief</h2>
      <ErrorBox msg={err} />

      {result && (
        <Panel title="Debrief complete">
          <div className="success">The sortie is on the record. The world has moved to {fmtDate(result.turn.date)}.</div>
          <div style={{ margin: "10px 0" }}>
            <Chip kind={result.score.score >= 5 ? "ok" : result.score.score < -4 ? "bad" : "warn"}>
              {result.score.grade}
            </Chip>
            <b className="mono" style={{ marginLeft: 8 }}>Operational score {result.score.score}</b>
            <span className="dim small" style={{ marginLeft: 8 }}>
              {disciplinaryScore
                ? "fixed disciplinary score · morale multipliers not applied"
                : `raw ${result.score.rawScore} · morale ${Math.round(result.score.morale * 100)}% · gains x${result.score.positiveMultiplier.toFixed(2)} · penalties x${result.score.penaltyMultiplier.toFixed(2)}`}
            </span>
          </div>
          {result.score.breakdown.map((component) => (
            <div className="small" key={component.key}>
              <span className="mono" style={{ display: "inline-block", width: 34, color: component.points >= 0 ? "var(--ok)" : "var(--signal)" }}>
                {component.points >= 0 ? "+" : ""}{component.points}
              </span>
              <b>{component.label}</b> <span className="dim">· {component.detail}</span>
            </div>
          ))}
          {result.score.summary.map((line) => <div className="small dim" key={line}>{line}</div>)}
          {result.discipline.map((report) => (
            <div className="error" style={{ marginTop: 8 }} key={`${report.pilotId}-${report.strikeNumber}`}>
              <b>Disciplinary strike {report.strikeNumber}.</b> {report.summary}
            </div>
          ))}
          {result.claims.length > 0 && (
            <div style={{ margin: "8px 0" }}>
              {result.claims.map((c) => (
                <div key={c.id}><Chip kind={c.status === "confirmed" ? "ok" : "bad"}>{c.status}</Chip> {c.kind} claim — {c.target} <span className="dim small">({c.notes})</span></div>
              ))}
            </div>
          )}
          {result.turn.headlines.map((h, i) => <div key={i} className="evt world"><div className="t">{h}</div></div>)}
          {result.turn.squadronNotes.slice(0, 8).map((h, i) => <div key={i} className="small dim">• {h}</div>)}
          <div className="btnrow" style={{ marginTop: 10 }}>
            <button className="btn primary" onClick={() => shell.go("campaign")}>Back to the operations room</button>
          </div>
        </Panel>
      )}

      {!result && !draft && (
        <Panel title="No mission awaiting debrief">
          <p className="dim">Plan and export a mission first. Once flown, its combat logs will be matched here.</p>
        </Panel>
      )}

      {!result && draft && (
        <div className="cols c21">
          <div>
            <Panel title="1 · Combat logs" right={<button className="btn sm" onClick={scan}>Rescan</button>}>
              <p className="dim small">
                Watching <span className="mono">{cands?.logDir ?? "…"}</span> for
                <span className="mono"> missionReport(…)</span> files. Fly with mission logging on (see Diagnostics), then rescan.
              </p>
              {cands && cands.candidates.length === 0 && <div className="notice">No log sets found yet.</div>}
              {cands?.candidates.map((c) => {
                const key = c.files.join("|");
                const on = chosen.some((g) => g.join("|") === key);
                return (
                  <div key={c.key} className="checkline">
                    <input type="checkbox" checked={on} onChange={() => toggle(c.files)} disabled={c.alreadyImported} />
                    <span className="mono small">{c.key}</span>
                    {c.matchesDraft && <Chip kind="ok">matches this mission</Chip>}
                    {c.alreadyImported && <Chip kind="info">already imported</Chip>}
                    {!c.matchesDraft && c.missionFile && <span className="dim small">{c.missionFile.split(/[\\/]/).pop()}</span>}
                  </div>
                );
              })}
              <div className="btnrow" style={{ marginTop: 8 }}>
                <button className="btn sm" onClick={addManual}>Add log files manually (coop players' logs)…</button>
                <button className="btn primary" onClick={preview} disabled={busy || chosen.length === 0}>Read the logs</button>
              </div>
            </Panel>

            {aar && (
              <Panel title="2 · What the logs show" right={<Chip kind="info">{aar.durationMin} min mission log</Chip>}>
                {aar.unmatchedNote && <div className="error">{aar.unmatchedNote}</div>}
                {(aar.crewMatchDiagnostics ?? []).map((d) => (
                  <div key={d.pilotId} className="small dim">• {d.pilotName} ({d.marking}): {d.detail}</div>
                ))}
                <table className="grid">
                  <thead><tr><th>Pilot</th><th>Flight</th><th>Aircraft</th><th>Scored</th></tr></thead>
                  <tbody>
                    {aar.crew.map((c) => (
                      <tr key={c.pilotId}>
                        <td>{c.isPlayerSeat ? <b>{c.pilotName} ★</b> : c.pilotName}</td>
                        <td className="small">
                          {c.pilotDied ? <Chip kind="bad">killed</Chip>
                            : c.bailedOut ? <Chip kind={c.bailedOverEnemy ? "bad" : "warn"}>{c.bailedOverEnemy ? "bailed — enemy side" : "bailed — friendly side"}</Chip>
                            : c.landed ? <Chip kind="ok">landed</Chip>
                            : c.tookOff ? <Chip kind="warn">airborne, no landing logged</Chip> : <Chip kind="info">did not fly</Chip>}
                        </td>
                        <td className="small">
                          {c.planeLost ? <Chip kind="bad">lost</Chip> : c.planeDamaged > 0.15 ? <Chip kind="warn">damaged {Math.round(c.planeDamaged * 100)}%</Chip> : <Chip kind="ok">sound</Chip>}
                        </td>
                        <td className="small">{[...c.airKills.map((k) => k.targetType), ...c.groundKills.map((k) => `${k.targetType} (grd)`)].join(", ") || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {(aar.loadoutIntegrity ?? []).map((check) => (
                  <div
                    key={check.pilotId}
                    className={check.status === "mismatch" ? "error" : "notice"}
                    style={{ marginTop: 8 }}
                  >
                    <Chip kind={check.status === "verified" ? "ok" : check.status === "mismatch" ? "bad" : "warn"}>
                      {check.status}
                    </Chip>{" "}
                    <b>{check.pilotName} configuration</b>
                    {check.status === "verified" && " matches the exported aircraft, payload, weapon mask, and fuel order."}
                    {check.status === "unverified" && " could not be verified from this log set; no integrity penalty will be applied."}
                    {check.violations.map((violation) => (
                      <div className="small" key={violation.field}>
                        {violation.field.replaceAll("_", " ")}: ordered {violation.expected}, logged {violation.observed}
                      </div>
                    ))}
                  </div>
                ))}
                {aar.friendlyEvents.length > 0 && <div className="notice" style={{ marginTop: 8 }}>{aar.friendlyEvents.join(" ")}</div>}
              </Panel>
            )}
          </div>

          <div>
            <Panel title="3 · File claims">
              {!aar ? <span className="dim small">Read the logs first — verified kills are pre-filled.</span> : (
                <div>
                  {claims.map((c, i) => (
                    <div key={i} className="checkline">
                      <Chip kind={c.logVerified ? "ok" : "warn"}>{c.logVerified ? "log-verified" : "unverified"}</Chip>
                      <span className="small">{aar.crew.find((x) => x.pilotId === c.pilotId)?.pilotName}</span>
                      <select value={c.kind} onChange={(e) => setClaims(claims.map((x, j) => j === i ? { ...x, kind: e.target.value as "air" | "ground" } : x))} style={{ width: 84 }}>
                        <option value="air">air</option><option value="ground">ground</option>
                      </select>
                      <input type="text" value={c.target} style={{ flex: 1 }}
                        onChange={(e) => setClaims(claims.map((x, j) => j === i ? { ...x, target: e.target.value } : x))} />
                      <button className="btn sm ghost" onClick={() => setClaims(claims.filter((_, j) => j !== i))}>×</button>
                    </div>
                  ))}
                  <div className="btnrow" style={{ marginTop: 6 }}>
                    <button className="btn sm" onClick={() => {
                      const p = aar.crew.find((c) => c.isPlayerSeat) ?? aar.crew[0];
                      if (p) setClaims([...claims, { pilotId: p.pilotId, kind: "air", target: "enemy aircraft", logVerified: false }]);
                    }}>Add manual claim</button>
                  </div>
                  <p className="dim small" style={{ marginTop: 8 }}>
                    Unverified claims need witnesses and luck; over-claiming gets denied. Denials go on the record.
                  </p>
                  <div className="btnrow">
                    <button className="btn primary" onClick={submit} disabled={busy}>Submit debrief & advance the war</button>
                  </div>
                </div>
              )}
            </Panel>
            <Panel title="Coop note">
              <p className="dim small">
                Hosting friends? Import every player's log set together (tick several, or add files manually) — kills and
                fates merge into one debrief before the turn resolves.
              </p>
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
