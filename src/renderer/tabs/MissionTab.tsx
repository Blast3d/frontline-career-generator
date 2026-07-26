import React, { useContext, useEffect, useMemo, useState } from "react";
import { call, MissionDraft, fmtDate, pct } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip, Bar, ErrorBox } from "../ui.js";
import type { ValidationIssue } from "../../core/mission/export/validate.js";
import type { ExportResult } from "../../core/mission/export/exporter.js";
import { flightPositionLabel, type FlightPosition } from "../../core/campaign/career.js";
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
  pilots: Array<{
    id: string; name: string; rankId: string; skill: number; fatigue: number;
    sorties: number; victories: number; groundVictories: number;
    missionSuccesses: number; careerPoints: number; equipmentMerit: number; isAce: boolean;
    flightPosition: FlightPosition; isPlayerPersona: boolean;
  }>;
  aircraft: Array<{
    id: string; marking: string; condition: number; typeId: string;
    typeName: string; meritRequired: number;
  }>;
  payloadsByType: Record<string, Array<{
    id: number; name: string; kind: string; meritRequired: number;
  }>>;
  requestedPayloadKind: string;
}

const STEPS = ["Situation", "Orders", "Route", "Crew & Loadout", "Briefing", "Export", "Fly"];

function payloadKindCompatible(actual: string, requested: string): boolean {
  if (requested === "mixed") return ["mixed", "rockets", "bombs"].includes(actual);
  if (requested === "rockets") return ["rockets", "mixed"].includes(actual);
  if (requested === "bombs") return ["bombs", "mixed"].includes(actual);
  return actual === requested;
}

export function MissionTab() {
  const shell = useContext(ShellCtx);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<MissionDraft | null>(shell.dash?.draft ?? null);
  const [templates, setTemplates] = useState<Array<{
    id: string; name: string; kind: string; requestable: boolean;
  }>>([]);
  const [crewOpts, setCrewOpts] = useState<CrewOpts | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [exported, setExported] = useState<ExportResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestedTemplate, setRequestedTemplate] = useState("");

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

  const permissions = shell.dash?.missionPermissions;
  const canEdit = permissions?.canEdit ?? false;
  const canRequest = permissions?.canRequest ?? false;
  const isCommander = permissions?.authority === "squadron_command";

  const generate = wrap(async () => {
    const d = await call<MissionDraft>("mission.generate", {
      requestedTemplateId: canRequest && requestedTemplate ? requestedTemplate : undefined
    });
    setDraft(d);
    setCrewOpts(null);
    setExported(null);
    setIssues(null);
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
    if (canEdit) {
      await call<MissionDraft>("mission.updatePlan", { missionId: draft.id, plan: draft.plan });
    }
    const out = await call<{ issues: ValidationIssue[]; exported: ExportResult | null }>("mission.export", { missionId: draft.id });
    setIssues(out.issues);
    setExported(out.exported);
    await shell.reload();
    if (out.exported) setStep(6);
  });

  const setPlan = (mut: (p: MissionDraft["plan"]) => void) => {
    if (!draft || !canEdit) return;
    const next = { ...draft, plan: structuredClone(draft.plan) };
    mut(next.plan);
    setDraft(next);
  };

  const dash = shell.dash;
  if (!dash) return null;
  const units = dash.camp.prefs.unitSystem;
  const imperial = units === "imperial";
  const requestableTemplates = templates.filter((template) => template.requestable);
  const authorizedPayloads = (typeId: string, merit: number) =>
    (crewOpts?.payloadsByType[typeId] ?? []).filter((payload) =>
      payload.meritRequired <= merit &&
      payloadKindCompatible(payload.kind, crewOpts?.requestedPayloadKind ?? "guns")
    );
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
              <button className="btn primary" onClick={() => setStep(1)}>
                {canRequest ? "Open operations board" : "Report for orders"}
              </button>
            </div>
          </Panel>
          <Panel title={flightPositionLabel(permissions?.position ?? "wingman")}>
            <p className="dim small">
              {permissions?.authority === "orders_only"
                ? "Operations assigns your sortie. Earn an element or flight appointment before requesting a mission profile."
                : permissions?.authority === "limited_request"
                  ? "You may submit a limited mission request. Operations can deny it when weather, supplies, or current priorities intervene."
                  : permissions?.authority === "flight_request"
                    ? "You may request any role-compatible profile. Operations still makes the final assignment."
                    : "Squadron command may select any available profile and alter the route, crew, aircraft, and authorized loadouts."}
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
              {canRequest && (
                <select
                  style={{ width: 280 }}
                  value={requestedTemplate}
                  onChange={(event) => setRequestedTemplate(event.target.value)}
                >
                  <option value="">{isCommander ? "Operations recommendation" : "No specific request"}</option>
                  {requestableTemplates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {isCommander ? "Select" : "Request"}: {template.name}
                    </option>
                  ))}
                </select>
              )}
              {(!draft || canRequest) && (
                <button className="btn primary" onClick={generate} disabled={busy}>
                  {draft
                    ? isCommander ? "Issue new orders" : "Submit another request"
                    : isCommander ? "Issue orders" : canRequest ? "Submit request" : "Receive orders"}
                </button>
              )}
              {draft && (
                <button className="btn" onClick={() => setStep(2)}>
                  {canEdit ? "Accept & plan route" : "Acknowledge & review route"}
                </button>
              )}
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
          <Panel
            title="Route"
            right={
              <button className="btn sm" onClick={() => shell.go("map")}>
                {canEdit ? "Open tactical map editor" : "Open tactical map"}
              </button>
            }
          >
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
                        disabled={!canEdit}
                        onChange={(e) => setPlan((p) => { p.waypoints[i].altM = Math.round(altitudeFromDisplay(Number(e.target.value), units)); })} />
                    </td>
                    <td style={{ width: 110 }}>
                      <input type="number" value={Math.round(speedToDisplay(w.speedKph, units))}
                        min={imperial ? 90 : 150} max={imperial ? 400 : 650} step={imperial ? 5 : 10}
                        disabled={!canEdit}
                        onChange={(e) => setPlan((p) => { p.waypoints[i].speedKph = Math.round(speedFromDisplay(Number(e.target.value), units)); })} />
                    </td>
                    <td>
                      {canEdit && w.action !== "start" && w.action !== "land" && draft.plan.waypoints.length > 3 && (
                        <button className="btn sm ghost" onClick={() => setPlan((p) => { p.waypoints.splice(i, 1); })}>remove</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="btnrow" style={{ marginTop: 10 }}>
              {canEdit ? (
                <>
                  <button className="btn" onClick={savePlan} disabled={busy}>Save route</button>
                  <button className="btn primary" onClick={async () => { await savePlan(); setStep(3); }} disabled={busy}>Save & assign crew</button>
                  <label className="checkline small dim" style={{ marginLeft: 12 }}>
                    <input type="checkbox" checked={draft.plan.airStart}
                      onChange={(e) => setPlan((p) => { p.airStart = e.target.checked; })} /> Air start
                  </label>
                </>
              ) : (
                <button className="btn primary" onClick={() => setStep(3)}>Review assigned crew</button>
              )}
            </div>
          </Panel>
        </div>
      )}

      {step === 3 && draft && (
        <Panel title="Crew & loadout" right={<Chip kind="info">{draft.plan.crew.length} aircraft</Chip>}>
          {!crewOpts ? <span className="dim">Loading roster…</span> : (
            <div>
              <table className="grid">
                <thead><tr><th>Seat</th><th>Role</th><th>Pilot</th><th>Aircraft</th><th>Loadout</th><th>Player</th><th></th></tr></thead>
                <tbody>
                  {draft.plan.crew.map((slot, index) => {
                    const pilot = crewOpts.pilots.find((candidate) => candidate.id === slot.pilotId);
                    const aircraft = crewOpts.aircraft.find((candidate) => candidate.id === slot.aircraftId);
                    const typeId = slot.aircraftTypeId ?? aircraft?.typeId ?? draft.plan.aircraftTypeId;
                    const payloads = authorizedPayloads(typeId, pilot?.equipmentMerit ?? 0);
                    return (
                      <tr key={index}>
                        <td className="mono">{index + 1}</td>
                        <td className="small">{index === 0 ? "Flight lead" : index === 2 ? "Element lead" : "Wingman"}</td>
                        <td>
                          <select disabled={!canEdit} value={slot.pilotId} onChange={(event) => setPlan((plan) => {
                            const selectedPilot = crewOpts.pilots.find((candidate) => candidate.id === event.target.value)!;
                            const usedAircraft = new Set(
                              plan.crew.filter((_, crewIndex) => crewIndex !== index).map((crewSlot) => crewSlot.aircraftId)
                            );
                            let selectedAircraft = crewOpts.aircraft.find((candidate) => candidate.id === plan.crew[index].aircraftId);
                            if (
                              !selectedAircraft ||
                              selectedAircraft.meritRequired > selectedPilot.equipmentMerit ||
                              authorizedPayloads(
                                selectedAircraft.typeId,
                                selectedPilot.equipmentMerit
                              ).length === 0
                            ) {
                              selectedAircraft = crewOpts.aircraft.find((candidate) =>
                                !usedAircraft.has(candidate.id) &&
                                candidate.meritRequired <= selectedPilot.equipmentMerit &&
                                authorizedPayloads(
                                  candidate.typeId,
                                  selectedPilot.equipmentMerit
                                ).length > 0
                              );
                            }
                            plan.crew[index].pilotId = selectedPilot.id;
                            plan.crew[index].pilotName = selectedPilot.name;
                            plan.crew[index].flightPosition = selectedPilot.flightPosition;
                            if (selectedAircraft) {
                              plan.crew[index].aircraftId = selectedAircraft.id;
                              plan.crew[index].aircraftTypeId = selectedAircraft.typeId;
                              plan.crew[index].marking = selectedAircraft.marking;
                              const choices = authorizedPayloads(selectedAircraft.typeId, selectedPilot.equipmentMerit);
                              if (!choices.some((payload) => payload.id === plan.crew[index].payloadId)) {
                                plan.crew[index].payloadId = choices[0]?.id ?? 0;
                              }
                            }
                          })}>
                            {crewOpts.pilots.map((candidate) => {
                              const usedAircraft = new Set(
                                draft.plan.crew
                                  .filter((_, crewIndex) => crewIndex !== index)
                                  .map((crewSlot) => crewSlot.aircraftId)
                              );
                              const hasAuthorizedAircraft = crewOpts.aircraft.some((aircraftOption) =>
                                !usedAircraft.has(aircraftOption.id) &&
                                aircraftOption.meritRequired <= candidate.equipmentMerit &&
                                authorizedPayloads(
                                  aircraftOption.typeId,
                                  candidate.equipmentMerit
                                ).length > 0
                              );
                              const alreadyAssigned = draft.plan.crew.some((crewSlot, crewIndex) =>
                                crewIndex !== index && crewSlot.pilotId === candidate.id
                              );
                              return (
                                <option
                                  key={candidate.id}
                                  value={candidate.id}
                                  disabled={alreadyAssigned || !hasAuthorizedAircraft}
                                >
                                  {candidate.name}{candidate.isAce ? " · ACE" : ""} · {flightPositionLabel(candidate.flightPosition)} · merit {candidate.equipmentMerit}
                                </option>
                              );
                            })}
                          </select>
                        </td>
                        <td>
                          <select disabled={!canEdit} value={slot.aircraftId} onChange={(event) => setPlan((plan) => {
                            const selectedAircraft = crewOpts.aircraft.find((candidate) => candidate.id === event.target.value)!;
                            const selectedPilot = crewOpts.pilots.find((candidate) => candidate.id === plan.crew[index].pilotId)!;
                            plan.crew[index].aircraftId = selectedAircraft.id;
                            plan.crew[index].aircraftTypeId = selectedAircraft.typeId;
                            plan.crew[index].marking = selectedAircraft.marking;
                            const choices = authorizedPayloads(selectedAircraft.typeId, selectedPilot.equipmentMerit);
                            if (!choices.some((payload) => payload.id === plan.crew[index].payloadId)) {
                              plan.crew[index].payloadId = choices[0]?.id ?? 0;
                            }
                          })}>
                            {crewOpts.aircraft.map((candidate) => (
                              <option key={candidate.id} value={candidate.id}
                                disabled={
                                  candidate.meritRequired > (pilot?.equipmentMerit ?? 0) ||
                                  authorizedPayloads(
                                    candidate.typeId,
                                    pilot?.equipmentMerit ?? 0
                                  ).length === 0 ||
                                  draft.plan.crew.some((crewSlot, crewIndex) =>
                                    crewIndex !== index && crewSlot.aircraftId === candidate.id
                                  )
                                }>
                                {candidate.typeName} "{candidate.marking}" · condition {pct(candidate.condition)}
                                {candidate.meritRequired ? ` · merit ${candidate.meritRequired}` : ""}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <select
                            disabled={!canEdit}
                            value={slot.payloadId}
                            onChange={(event) => setPlan((plan) => {
                              plan.crew[index].payloadId = Number(event.target.value);
                            })}
                          >
                            {payloads.map((payload) => (
                              <option key={payload.id} value={payload.id}>
                                {payload.name}{payload.meritRequired ? ` · merit ${payload.meritRequired}` : ""}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input type="checkbox" disabled={!canEdit} checked={slot.isPlayerSeat}
                            onChange={() => setPlan((plan) => {
                              plan.crew.forEach((crewSlot, crewIndex) => {
                                crewSlot.isPlayerSeat = crewIndex === index;
                              });
                            })} />
                        </td>
                        <td>
                          {canEdit && draft.plan.crew.length > 1 && (
                            <button className="btn sm ghost" onClick={() => setPlan((plan) => {
                              plan.crew.splice(index, 1);
                            })}>remove</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="btnrow" style={{ marginTop: 10 }}>
                {canEdit && draft.plan.crew.length < Math.min(crewOpts.pilots.length, crewOpts.aircraft.length, 8) && (
                  <button className="btn sm" onClick={() => setPlan((plan) => {
                    const usedPilots = new Set(plan.crew.map((slot) => slot.pilotId));
                    const usedAircraft = new Set(plan.crew.map((slot) => slot.aircraftId));
                    const pair = crewOpts.pilots
                      .filter((candidate) => !usedPilots.has(candidate.id))
                      .map((pilotOption) => ({
                        pilotOption,
                        aircraftOption: crewOpts.aircraft.find((candidate) =>
                          !usedAircraft.has(candidate.id) &&
                          candidate.meritRequired <= pilotOption.equipmentMerit &&
                          authorizedPayloads(
                            candidate.typeId,
                            pilotOption.equipmentMerit
                          ).length > 0
                        )
                      }))
                      .find((candidate) => candidate.aircraftOption);
                    if (pair?.aircraftOption) {
                      const payload = authorizedPayloads(
                        pair.aircraftOption.typeId,
                        pair.pilotOption.equipmentMerit
                      )[0];
                      plan.crew.push({
                        pilotId: pair.pilotOption.id,
                        pilotName: pair.pilotOption.name,
                        aircraftId: pair.aircraftOption.id,
                        aircraftTypeId: pair.aircraftOption.typeId,
                        marking: pair.aircraftOption.marking,
                        payloadId: payload?.id ?? 0,
                        isPlayerSeat: false,
                        flightPosition: pair.pilotOption.flightPosition
                      });
                    }
                  })}>Add wingman</button>
                )}
              </div>
              <div className="btnrow" style={{ marginTop: 12 }}>
                <button
                  className="btn primary"
                  onClick={canEdit ? async () => { await savePlan(); setStep(4); } : () => setStep(4)}
                  disabled={busy}
                >
                  {canEdit ? "Save & review briefing" : "Review briefing"}
                </button>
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
