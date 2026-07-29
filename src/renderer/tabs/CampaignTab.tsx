import React, { useContext, useState } from "react";
import { call, fmtDate, pct } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip, Bar, ErrorBox } from "../ui.js";
import { formatDistance } from "../../core/util/units.js";
import { equipmentMerit } from "../../core/campaign/equipment.js";

const SERVICE_SHORT: Record<string, string> = { vvs: "VVS", usaaf: "USAAF", raf: "RAF", luftwaffe: "LW" };

export function CampaignTab() {
  const shell = useContext(ShellCtx);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = shell.dash;
  if (!d) return null;
  const p = d.persona as Record<string, unknown> | null;
  const flightPosition = String(p?.flight_position ?? "wingman").replaceAll("_", " ");
  const isAce = Number(p?.is_ace ?? 0) === 1;
  const merit = p
    ? equipmentMerit({
        careerPoints: Number(p.career_points),
        victories: Number(p.victories),
        groundVictories: Number(p.ground_victories),
        missionSuccesses: Number(p.mission_successes)
      })
    : 0;
  const momentum = (value: number) =>
    `${value >= 0 ? "+" : ""}${Math.round(value * 100)}%`;

  const passTime = async () => {
    setBusy(true); setErr(null);
    try {
      await call("campaign.passTime");
      await shell.reload();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const status = d.camp.status;
  const concluded = status === "won" || status === "lost";
  const statusBanner = status !== "active" ? (
    <div className={concluded ? (status === "won" ? "success" : "error") : "notice"}>
      {status === "won" && <b>Victory. The enemy war effort in this sector has capitulated. Combat missions are stood down; the roster and journal remain open.</b>}
      {status === "lost" && <b>Defeat. Your side's war effort in this sector has collapsed. Combat missions are stood down; the roster and journal remain open.</b>}
      {!concluded && (
        <b>
          {status.startsWith("collapse_") ? "Theater collapse: " : "Theater strain: "}
          the {status.endsWith("_allied") ? "Allied" : "Axis"} war effort has been failing on several fronts
          ({status.endsWith("_allied") ? d.camp.theaterPosture.allied.stressDays : d.camp.theaterPosture.axis.stressDays} days under sustained stress).
        </b>
      )}
    </div>
  ) : null;

  return (
    <div>
      <h2 className="screen">Operations Room — {fmtDate(d.camp.currentDate)}</h2>
      <ErrorBox msg={err} />
      {statusBanner}
      <div className="cols c21">
        <div>
          <Panel title="Next sortie" right={d.draft ? <Chip kind={d.draft.status === "exported" ? "warn" : "info"}>{d.draft.status}</Chip> : undefined}>
            {d.draft ? (
              <div>
                <div className="kv">
                  <span className="k">Orders</span><span>{d.draft.templateName}</span>
                  <span className="k">Target</span><span>{d.draft.plan.target.description}</span>
                  <span className="k">Take-off</span><span>{d.draft.plan.timeHHMM} · {d.draft.plan.weather.entry.name}</span>
                </div>
                <div className="btnrow" style={{ marginTop: 10 }}>
                  <button className="btn primary" onClick={() => shell.go("mission")}>
                    {d.draft.status === "exported" ? "Mission is in the game — fly it, then debrief" : "Continue planning"}
                  </button>
                  {d.draft.status === "exported" && <button className="btn" onClick={() => shell.go("aar")}>Go to debrief</button>}
                </div>
              </div>
            ) : (
              <div>
                {d.readiness.grounded ? (
                  <div className="notice">
                    <b>Grounded.</b> {d.readiness.reason}
                  </div>
                ) : (
                  <p className="dim">No orders drafted for {fmtDate(d.camp.currentDate)} yet.</p>
                )}
                <div className="btnrow">
                  {!d.readiness.grounded && !concluded && (
                    <button className="btn primary" onClick={() => shell.go("mission")}>Plan the next mission</button>
                  )}
                  {!concluded && (
                    <button className={d.readiness.grounded ? "btn primary" : "btn"} onClick={passTime} disabled={busy}>
                      Pass a day (world moves on)
                    </button>
                  )}
                </div>
              </div>
            )}
          </Panel>

          <Panel title="Squadrons in sector" flush>
            <table className="grid">
              <thead>
                <tr><th>Unit</th><th>Side</th><th>Type</th><th>Field</th><th>Strength</th><th>Pilots</th><th>Morale</th></tr>
              </thead>
              <tbody>
                {d.boards.map((b) => (
                  <tr key={b.squadron.id}>
                    <td><b>{b.squadron.code}</b> <span className="dim small">{b.squadron.name}</span></td>
                    <td><Chip kind={b.squadron.side === "allied" ? "ok" : "bad"}>{SERVICE_SHORT[b.squadron.service] ?? b.squadron.side}</Chip></td>
                    <td className="small">{b.typeName}</td>
                    <td className="small">{b.airfieldName}</td>
                    <td className="mono">
                      {b.friendly
                        ? <>{b.ready} <span className="dim small">rdy</span> / {(b.damaged ?? 0) + (b.repair ?? 0)} <span className="dim small">shop</span></>
                        : b.strength}
                    </td>
                    <td className="mono">{b.activePilots ?? "?"}</td>
                    <td>{b.morale === null ? "?" : <Bar v={b.morale} warnBelow={0.5} badBelow={0.3} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        </div>

        <div>
          <Panel title="Your pilot">
            {p ? (
              <div className="kv">
                <span className="k">Name</span>
                <span>{String(p.name)} {isAce && <Chip kind="warn">ACE</Chip>}</span>
                <span className="k">Rank</span><span className="mono small">{String(p.rank_id)}</span>
                <span className="k">Status</span><span>{String(p.status)}</span>
                <span className="k">Flight position</span><span style={{ textTransform: "capitalize" }}>{flightPosition}</span>
                <span className="k">Sorties</span><span className="mono">{Number(p.sorties)}</span>
                <span className="k">Career points</span><span className="mono">{Number(p.career_points)}</span>
                <span className="k">Equipment merit</span><span className="mono">{merit}</span>
                <span className="k">Integrity strikes</span><span className="mono">{Number(p.integrity_strikes)}</span>
                <span className="k">Mission successes</span><span className="mono">{Number(p.mission_successes)}</span>
                <span className="k">Flight lead sorties</span><span className="mono">{Number(p.lead_sorties)}</span>
                <span className="k">Victories</span><span className="mono">{Number(p.victories)} air · {Number(p.ground_victories)} ground</span>
                <span className="k">Fatigue</span><span><Bar v={Number(p.fatigue)} warnAbove={0.55} badAbove={0.8} /> {pct(Number(p.fatigue))}</span>
                <span className="k">Awards</span><span className="small">{(JSON.parse(String(p.awards_json || "[]")) as string[]).join(", ") || "—"}</span>
              </div>
            ) : <span className="dim">No persona found.</span>}
          </Panel>
          {d.camp.lastAssessment && (
            <Panel title="Sector assessment" right={
              <Chip kind={d.camp.lastAssessment.winner === null ? "info" : "warn"}>
                {d.camp.lastAssessment.winner === null
                  ? "contested"
                  : `${d.camp.lastAssessment.winner === "allied" ? "Allied" : "Axis"} initiative`}
              </Chip>
            }>
              {d.camp.lastAssessment.summary.map((line, index) => (
                <div key={index} className="small">{line}</div>
              ))}
              <div className="small dim" style={{ marginTop: 6 }}>
                Operational score: Allied {d.camp.lastAssessment.scores.allied.toFixed(1)} ·{" "}
                Axis {d.camp.lastAssessment.scores.axis.toFixed(1)}. The winning side recovers
                stocks faster; the losing side rations.
              </div>
            </Panel>
          )}
          <Panel title="Logistics & front">
            <div className="kv">
              <span className="k">Allied supply</span><span><Bar v={d.camp.supplyAllied} warnBelow={0.5} /> {pct(d.camp.supplyAllied)}</span>
              <span className="k">Allied fuel</span><span><Bar v={d.camp.fuelAllied} warnBelow={0.35} /> {pct(d.camp.fuelAllied)}</span>
              <span className="k">Allied munitions</span><span><Bar v={d.camp.munitionsAllied} warnBelow={0.35} /> {pct(d.camp.munitionsAllied)}</span>
              <span className="k">Allied momentum</span><span className="mono">{momentum(d.camp.logisticsMomentumAllied)}</span>
              <span className="k">Axis supply</span><span><Bar v={d.camp.supplyAxis} warnBelow={0.5} /> {pct(d.camp.supplyAxis)}</span>
              <span className="k">Axis fuel</span><span><Bar v={d.camp.fuelAxis} warnBelow={0.35} /> {pct(d.camp.fuelAxis)}</span>
              <span className="k">Axis munitions</span><span><Bar v={d.camp.munitionsAxis} warnBelow={0.35} /> {pct(d.camp.munitionsAxis)}</span>
              <span className="k">Axis momentum</span><span className="mono">{momentum(d.camp.logisticsMomentumAxis)}</span>
              <span className="k">Squadron morale</span><span><Bar v={d.readiness.squadronMorale} warnBelow={0.45} /> {pct(d.readiness.squadronMorale)}</span>
              <span className="k">Operational viability</span>
              <span className="small" style={{ textTransform: "capitalize" }}>
                {d.readiness.operationalViability?.state.replaceAll("_", " ") ?? "unknown"} ·{" "}
                {d.readiness.operationalViability?.sortieCapacity ?? 0} crews/airframes ready
              </span>
              {d.readiness.operationalViability?.conversion && (
                <>
                  <span className="k">Aircraft conversion</span>
                  <span className="small">
                    {d.readiness.operationalViability.conversion.fromTypeIds.join(", ")} →{" "}
                    {d.readiness.operationalViability.conversion.toTypeIds.join(", ")} · minimum period through{" "}
                    {d.readiness.operationalViability.conversion.expectedEndDate}
                  </span>
                </>
              )}
              <span className="k">Home field service</span>
              <span className="small">{d.readiness.fieldService.label.replace("FIELD SERVICE | ", "")}</span>
              <span className="k">Repair queue</span>
              <span className="small">
                {d.readiness.aircraftInRepair} aircraft
                {d.readiness.nextRepairEta ? `, next ETA ${d.readiness.nextRepairEta}` : ""}
              </span>
              <span className="k">Front drift</span><span className="mono">{formatDistance(d.camp.frontShiftM, d.camp.prefs.unitSystem)} vs. historical line</span>
            </div>
            <p className="dim small" style={{ marginTop: 8 }}>
              {d.readiness.fieldService.description}
            </p>
            {d.replacements.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div className="small dim" style={{ marginBottom: 4 }}>Inbound squadron replacements</div>
                {d.replacements.slice(0, 6).map((replacement) => (
                  <div className="small" key={replacement.id}>
                    <b style={{ textTransform: "capitalize" }}>{replacement.kind}</b>
                    {replacement.type_id ? ` ${replacement.type_id}` : ""} · {replacement.stage} · ETA {replacement.eta_date}
                  </div>
                ))}
              </div>
            )}
          </Panel>
          <Panel title="Latest signals">
            {d.events.length === 0 && <span className="dim">Quiet so far.</span>}
            {d.events.map((e) => (
              <div key={String(e.id)} className={"evt " + String(e.kind)}>
                <div className="d">{String(e.date)} · {String(e.kind)}</div>
                <div className="t">{String(e.title)}</div>
              </div>
            ))}
          </Panel>
        </div>
      </div>
    </div>
  );
}
