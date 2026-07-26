import React, { useContext, useEffect, useMemo, useState } from "react";
import { call, MissionDraft, fmtDate, pct } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip, Bar, ErrorBox } from "../ui.js";
import type { ValidationIssue } from "../../core/mission/export/validate.js";
import type { ExportResult } from "../../core/mission/export/exporter.js";
import {
  altitudeFromDisplay,
  altitudeToDisplay,
  formatAltitude,
  formatDistance,
  formatTemperature,
  speedFromDisplay,
  speedToDisplay
} from "../../core/util/units.js";

interface CrewOpts {
  pilots: Array<{ id: string; name: string; skill: number; fatigue: number; isPlayerPersona: boolean }>;
  aircraft: Array<{ id: string; marking: string; condition: number; typeId: string }>;
  payloads: Array<{ id: number; name: string; kind: string }>;
}

const STEPS = ["Situation", "Orders", "Route", "Crew & Loadout", "Briefing", "Export", "Fly"];

export function MissionTab() {
  const shell = useContext(ShellCtx);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<MissionDraft | null>(shell.dash?.draft ?? null);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; kind: string }>>([]);
  const [crewOpts, setCrewOpts] = useState<CrewOpts | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [exported, setExported] = useState<ExportResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [force, setForce] = useState("");
  const [rerolls, setRerolls] = useState(0);

  useEffect(() => { void call<typeof templates>("mission.templates").then(setTemplates).catch(() => {}); }, []);
  useEffect(() => { setDraft(shell.dash?.draft ?? null); }, [shell.dash]);
  useEffect(() => {
    if (draft && (step === 3)) void call<CrewOpts>("mission.crewOptions").then(setCrewOpts).catch((e) => setErr((e as Error).message));
  }, [draft?.id, step]);
  useEffect(() => {
    if (draft?.status === "exported") setStep(6);
  }, [draft?.id]);

  const wrap = (fn: () => Promise<void>) => async () => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const generate = wrap(async () => {
    const next = rerolls + (draft ? 1 : 0);
    setRerolls(next);
    const d = await call<MissionDraft>("mission.generate", { forceTemplateId: force || undefined, reroll: next });
    setDraft(d); setExported(null); setIssues(null);
    await shell.reload();
    setStep(1);
  });

  const savePlan = wrap(async () => {
    if (!draft) return;
    const d = await call<MissionDraft>("mission.updatePlan", { missionId: draft.id, plan: draft.plan });
    setDraft(d);
    await shell.reload();
  });

  const doExport = wrap(async () => {
    if (!draft) return;
    await call<MissionDraft>("mission.updatePlan", { missionId: draft.id, plan: draft.plan });
    const out = await call<{ issues: ValidationIssue[]; exported: ExportResult | null }>("mission.export", { missionId: draft.id });
    setIssues(out.issues);
    setExported(out.exported);
    await shell.reload();
    if (out.exported) setStep(6);
  });

  const setPlan = (mut: (p: MissionDraft["plan"]) => void) => {
    if (!draft) return;
    const next = { ...draft, plan: structuredClone(draft.plan) };
    mut(next.plan);
    setDraft(next);
  };

  const dash = shell.dash;
  if (!dash) return null;
  const units = dash.camp.prefs.unitSystem;
  const imperial = units === "imperial";
  const board = dash.boards.find((b) => b.squadron.id === (draft?.squadronId ?? dash.boards[0]?.squadron.id));
  const homePopulation = draft?.plan.airfieldPopulations?.find(
    (field) => field.airfieldId === draft.plan.homeField.id
  );
  const enemyFieldActivity = homePopulation
    ? (draft?.plan.airfieldPopulations ?? []).filter((field) => field.side !== homePopulation.side)
    : [];

  return (
    <div>
      <h2 className="screen">Mission planning — {fmtDate(dash.camp.currentDate)}</h2>
      <div className="steps">
        {STEPS.map((s, i) => {
          const locked = i >= 1 && !draft;
          return (
            <div key={s}
              className={"step" + (i === step ? " active" : "") + (i < step ? " done" : "") + (locked ? " locked" : "")}
              onClick={() => !locked && setStep(i)}>
              {i + 1}. {s}
            </div>
          );
        })}
      </div>
      <ErrorBox msg={err} />

      {step === 0 && (
        <div className="cols c2">
          <Panel title="Squadron status">
            {board ? (
              <div className="kv">
                <span className="k">Unit</span><span>{board.squadron.name}</span>
                <span className="k">Field</span><span>{board.airfieldName}</span>
                <span className="k">Aircraft</span><span className="mono">{board.ready} serviceable · {board.damaged + board.repair} in the shop · {board.destroyed} lost</span>
                <span className="k">Pilots</span><span className="mono">{board.activePilots} fit to fly</span>
                <span className="k">Morale</span><span><Bar v={board.morale} warnBelow={0.5} badBelow={0.3} /> {pct(board.morale)}</span>
              </div>
            ) : <span className="dim">No squadron.</span>}
            <div className="btnrow" style={{ marginTop: 12 }}>
              <button className="btn primary" onClick={() => setStep(1)}>Request orders</button>
            </div>
          </Panel>
          <Panel title="How the day is decided">
            <p className="dim small">
              Orders weigh your unit's role, the state of the front, the weather, serviceable aircraft and pilot
              fatigue. You will see the reasoning, and you can override the mission type or reroll before anything
              is written to the game.
            </p>
          </Panel>
        </div>
      )}

      {step === 1 && (
        <div className="cols c21">
          <Panel title="Orders" right={draft ? <Chip kind="info">{draft.templateName}</Chip> : undefined}>
            {!draft && <p className="dim">No orders yet — request them below.</p>}
            {draft && (
              <div className="kv">
                <span className="k">Mission</span><span>{draft.templateName}</span>
                <span className="k">Target</span><span>{draft.plan.target.description}</span>
                <span className="k">Take-off</span><span>{draft.plan.timeHHMM}</span>
                <span className="k">Weather</span><span>{draft.plan.weather.entry.name}, base {formatAltitude(draft.plan.weather.ceilingM, units)}, vis {formatDistance(draft.plan.weather.visibilityM, units)}, {formatTemperature(draft.plan.weather.temperature, units)}</span>
                <span className="k">Est. duration</span><span>{draft.plan.estFlightMin} min</span>
                {homePopulation && (
                  <>
                    <span className="k">Home field state</span>
                    <span>{homePopulation.state.replaceAll("_", " ")}</span>
                    <span className="k">Airfield activity</span>
                    <span>
                      {homePopulation.staticAircraft.length} parked aircraft · {homePopulation.support.length} support objects · {homePopulation.approachAaaPairs * 2} approach guns
                    </span>
                    <span className="k">Enemy field activity</span>
                    <span>
                      {enemyFieldActivity.length} populated fields · {enemyFieldActivity.reduce((sum, field) => sum + field.staticAircraft.length, 0)} parked aircraft · {enemyFieldActivity.reduce((sum, field) => sum + field.approachAaaPairs * 2, 0)} approach guns
                    </span>
                  </>
                )}
              </div>
            )}
            <div className="btnrow" style={{ marginTop: 12 }}>
              <select style={{ width: 260 }} value={force} onChange={(e) => setForce(e.target.value)}>
                <option value="">Staff's choice (recommended)</option>
                {templates.map((t) => <option key={t.id} value={t.id}>Request: {t.name}</option>)}
              </select>
              <button className="btn primary" onClick={generate} disabled={busy}>{draft ? "Reroll orders" : "Request orders"}</button>
              {draft && <button className="btn" onClick={() => setStep(2)}>Accept & plan route</button>}
            </div>
          </Panel>
          <Panel title="Why this mission">
            {draft ? (
              <ul className="rationale small">
                {draft.rationale.map((r, i) => (
                  <li key={i}>
                    <Chip kind={r.effect === 0 ? "bad" : r.effect > 1 ? "ok" : r.effect < 1 ? "warn" : "info"}>
                      {r.effect === 0 ? "ruled out" : r.effect > 1 ? "favors" : r.effect < 1 ? "weighs against" : "noted"}
                    </Chip>{" "}
                    <b>{r.factor}.</b> {r.detail}
                  </li>
                ))}
              </ul>
            ) : <span className="dim small">The staff's reasoning will appear here.</span>}
          </Panel>
        </div>
      )}

      {step === 2 && draft && (
        <div>
          <Panel title="Route" right={<button className="btn sm" onClick={() => shell.go("map")}>Open tactical map to drag waypoints</button>}>
            <table className="grid">
              <thead><tr><th>#</th><th>Leg</th><th>Alt ({imperial ? "ft" : "m"})</th><th>Speed ({imperial ? "mph" : "km/h"})</th><th></th></tr></thead>
              <tbody>
                {draft.plan.waypoints.map((w, i) => (
                  <tr key={i}>
                    <td className="mono">{i + 1}</td>
                    <td>{w.label} <span className="dim small">({w.action})</span></td>
                    <td style={{ width: 110 }}>
                      <input type="number" value={Math.round(altitudeToDisplay(w.altM, units))}
                        min={imperial ? 300 : 100} max={imperial ? 30000 : 9000} step={imperial ? 100 : 50}
                        onChange={(e) => setPlan((p) => { p.waypoints[i].altM = Math.round(altitudeFromDisplay(Number(e.target.value), units)); })} />
                    </td>
                    <td style={{ width: 110 }}>
                      <input type="number" value={Math.round(speedToDisplay(w.speedKph, units))}
                        min={imperial ? 90 : 150} max={imperial ? 400 : 650} step={imperial ? 5 : 10}
                        onChange={(e) => setPlan((p) => { p.waypoints[i].speedKph = Math.round(speedFromDisplay(Number(e.target.value), units)); })} />
                    </td>
                    <td>
                      {w.action !== "start" && w.action !== "land" && draft.plan.waypoints.length > 3 && (
                        <button className="btn sm ghost" onClick={() => setPlan((p) => { p.waypoints.splice(i, 1); })}>remove</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="btnrow" style={{ marginTop: 10 }}>
              <button className="btn" onClick={savePlan} disabled={busy}>Save route</button>
              <button className="btn primary" onClick={async () => { await savePlan(); setStep(3); }} disabled={busy}>Save & assign crew</button>
              <label className="checkline small dim" style={{ marginLeft: 12 }}>
                <input type="checkbox" checked={draft.plan.airStart}
                  onChange={(e) => setPlan((p) => { p.airStart = e.target.checked; })} /> Air start (recommended)
              </label>
            </div>
          </Panel>
        </div>
      )}

      {step === 3 && draft && (
        <Panel title="Crew & loadout" right={<Chip kind="info">{draft.plan.crew.length} aircraft</Chip>}>
          {!crewOpts ? <span className="dim">Loading roster…</span> : (
            <div>
              <table className="grid">
                <thead><tr><th>Seat</th><th>Pilot</th><th>Aircraft</th><th>Player</th><th></th></tr></thead>
                <tbody>
                  {draft.plan.crew.map((c, i) => (
                    <tr key={i}>
                      <td className="mono">{i + 1}</td>
                      <td>
                        <select value={c.pilotId} onChange={(e) => setPlan((p) => {
                          const pl = crewOpts.pilots.find((x) => x.id === e.target.value)!;
                          p.crew[i].pilotId = pl.id; p.crew[i].pilotName = pl.name;
                        })}>
                          {crewOpts.pilots.map((pl) => (
                            <option key={pl.id} value={pl.id}
                              disabled={draft.plan.crew.some((cc, j) => j !== i && cc.pilotId === pl.id)}>
                              {pl.name} · skill {pct(pl.skill)} · fatigue {pct(pl.fatigue)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select value={c.aircraftId} onChange={(e) => setPlan((p) => {
                          const ac = crewOpts.aircraft.find((x) => x.id === e.target.value)!;
                          p.crew[i].aircraftId = ac.id; p.crew[i].marking = ac.marking;
                        })}>
                          {crewOpts.aircraft.map((ac) => (
                            <option key={ac.id} value={ac.id}
                              disabled={draft.plan.crew.some((cc, j) => j !== i && cc.aircraftId === ac.id)}>
                              "{ac.marking}" · condition {pct(ac.condition)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input type="checkbox" checked={c.isPlayerSeat}
                          onChange={() => setPlan((p) => { p.crew.forEach((cc, j) => cc.isPlayerSeat = j === i); })} />
                      </td>
                      <td>
                        {draft.plan.crew.length > 1 && (
                          <button className="btn sm ghost" onClick={() => setPlan((p) => { p.crew.splice(i, 1); })}>remove</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="btnrow" style={{ marginTop: 10 }}>
                {draft.plan.crew.length < Math.min(crewOpts.pilots.length, crewOpts.aircraft.length, 8) && (
                  <button className="btn sm" onClick={() => setPlan((p) => {
                    const usedP = new Set(p.crew.map((c) => c.pilotId));
                    const usedA = new Set(p.crew.map((c) => c.aircraftId));
                    const pl = crewOpts.pilots.find((x) => !usedP.has(x.id));
                    const ac = crewOpts.aircraft.find((x) => !usedA.has(x.id));
                    if (pl && ac) p.crew.push({ pilotId: pl.id, pilotName: pl.name, aircraftId: ac.id, marking: ac.marking, payloadId: p.crew[0]?.payloadId ?? crewOpts.payloads[0]?.id ?? 0, isPlayerSeat: false });
                  })}>Add wingman</button>
                )}
                <label className="f" style={{ margin: 0, minWidth: 260 }}>
                  <span>Flight payload</span>
                  <select value={draft.plan.crew[0]?.payloadId ?? 0}
                    onChange={(e) => setPlan((p) => { p.crew.forEach((c) => c.payloadId = Number(e.target.value)); })}>
                    {crewOpts.payloads.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
                  </select>
                </label>
              </div>
              <div className="btnrow" style={{ marginTop: 12 }}>
                <button className="btn primary" onClick={async () => { await savePlan(); setStep(4); }} disabled={busy}>Save & review briefing</button>
              </div>
            </div>
          )}
        </Panel>
      )}

      {step === 4 && draft && (
        <div className="cols c21">
          <Panel title="Operations order" flush>
            <div className="paperdoc">{draft.briefing}</div>
          </Panel>
          <Panel title="Proceed">
            <p className="dim small">If the order reads right, export it into the game's mission folder.</p>
            <div className="btnrow"><button className="btn primary" onClick={() => setStep(5)}>To export</button></div>
          </Panel>
        </div>
      )}

      {step === 5 && draft && (
        <Panel title="Export to IL-2">
          <p className="dim small">
            Writes <span className="mono">{`FCG_…_T${String(draft.turn).padStart(3, "0")}`}</span> mission and language files into
            <span className="mono"> data\Missions\FrontlineCareerGenerator</span>. A career backup is taken first.
          </p>
          {issues && issues.map((i, k) => (
            <div key={k} className={i.level === "error" ? "error" : "notice"} style={{ marginBottom: 6 }}>
              <b className="small" style={{ textTransform: "uppercase" }}>{i.level}</b> — {i.message}
            </div>
          ))}
          <div className="btnrow">
            <button className="btn primary" onClick={doExport} disabled={busy}>Export mission</button>
          </div>
        </Panel>
      )}

      {step === 6 && draft && (
        <div className="cols c21">
          <Panel title="Fly it">
            {exported || draft.status === "exported" ? (
              <div>
                <div className="success">Mission is in the game{exported ? `: ${exported.missionPath}` : "."}</div>
                {exported && exported.resaver.attempted && (
                  <div className={exported.resaver.ok ? "notice" : "error"}>
                    Resaver: {exported.resaver.ok ? "compiled binary version for faster loading." : exported.resaver.output}
                  </div>
                )}
                <ol className="small">
                  <li>Launch IL-2 Sturmovik: Great Battles.</li>
                  <li>Go to <b>Missions</b>, folder <b>FrontlineCareerGenerator</b>{dash.camp.mode !== "single" ? " (host: Multiplayer → Cooperative works too)" : ""}.</li>
                  <li>Fly the sortie titled “{draft.templateName} — {fmtDate(draft.date)}”. Land (or end the mission) so logs are written.</li>
                  <li>Come back here and open the <b>After-Action</b> tab for the debrief.</li>
                </ol>
                <div className="btnrow">
                  <button className="btn primary" onClick={() => shell.go("aar")}>I've flown it — debrief</button>
                  {exported && <button className="btn sm" onClick={() => call("app.openPath", { path: exported.missionPath.replace(/[\\/][^\\/]+$/, "") })}>Open mission folder</button>}
                  {dash.camp.mode !== "single" && (
                    <button className="btn sm brass" onClick={wrap(async () => {
                      const p = await call<string | null>("mission.exportCoop", { missionId: draft.id });
                      if (p) setErr(null);
                    })}>Build coop package…</button>
                  )}
                </div>
              </div>
            ) : (
              <p className="dim">Export the mission first (step 6).</p>
            )}
          </Panel>
          <Panel title="Scrub option">
            <p className="dim small">Weathered out or out of time? You can stand the flight down — the world still moves.</p>
            <button className="btn" onClick={wrap(async () => { await call("campaign.passTime"); await shell.reload(); setStep(0); setDraft(null); })}>Stand down & pass the day</button>
          </Panel>
        </div>
      )}
    </div>
  );
}
