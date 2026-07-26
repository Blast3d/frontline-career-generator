import React, { useContext, useState } from "react";
import { call, fmtDate, pct } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip, Bar, ErrorBox } from "../ui.js";
import { formatDistance } from "../../core/util/units.js";

const SERVICE_SHORT: Record<string, string> = { vvs: "VVS", usaaf: "USAAF", raf: "RAF", luftwaffe: "LW" };

export function CampaignTab() {
  const shell = useContext(ShellCtx);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = shell.dash;
  if (!d) return null;
  const p = d.persona as Record<string, unknown> | null;

  const passTime = async () => {
    setBusy(true); setErr(null);
    try {
      await call("campaign.passTime");
      await shell.reload();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div>
      <h2 className="screen">Operations Room — {fmtDate(d.camp.currentDate)}</h2>
      <ErrorBox msg={err} />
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
                <p className="dim">No orders drafted for {fmtDate(d.camp.currentDate)} yet.</p>
                <div className="btnrow">
                  <button className="btn primary" onClick={() => shell.go("mission")}>Plan the next mission</button>
                  <button className="btn" onClick={passTime} disabled={busy}>Pass a day (world moves on)</button>
                </div>
              </div>
            )}
          </Panel>

          <Panel title="Squadrons in sector" flush>
            <table className="grid">
              <thead>
                <tr><th>Unit</th><th>Side</th><th>Type</th><th>Field</th><th>Serviceable</th><th>Pilots</th><th>Morale</th></tr>
              </thead>
              <tbody>
                {d.boards.map((b) => (
                  <tr key={b.squadron.id}>
                    <td><b>{b.squadron.code}</b> <span className="dim small">{b.squadron.name}</span></td>
                    <td><Chip kind={b.squadron.side === "allied" ? "ok" : "bad"}>{SERVICE_SHORT[b.squadron.service] ?? b.squadron.side}</Chip></td>
                    <td className="small">{b.typeName}</td>
                    <td className="small">{b.airfieldName}</td>
                    <td className="mono">{b.ready} <span className="dim small">rdy</span> / {b.damaged + b.repair} <span className="dim small">shop</span></td>
                    <td className="mono">{b.activePilots}</td>
                    <td><Bar v={b.morale} warnBelow={0.5} badBelow={0.3} /></td>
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
                <span className="k">Name</span><span>{String(p.name)}</span>
                <span className="k">Rank</span><span className="mono small">{String(p.rank_id)}</span>
                <span className="k">Status</span><span>{String(p.status)}</span>
                <span className="k">Sorties</span><span className="mono">{Number(p.sorties)}</span>
                <span className="k">Victories</span><span className="mono">{Number(p.victories)} air · {Number(p.ground_victories)} ground</span>
                <span className="k">Fatigue</span><span><Bar v={Number(p.fatigue)} /> {pct(Number(p.fatigue))}</span>
                <span className="k">Awards</span><span className="small">{(JSON.parse(String(p.awards_json || "[]")) as string[]).join(", ") || "—"}</span>
              </div>
            ) : <span className="dim">No persona found.</span>}
          </Panel>
          <Panel title="Supply & front">
            <div className="kv">
              <span className="k">Allied supply</span><span><Bar v={d.camp.supplyAllied} warnBelow={0.5} /> {pct(d.camp.supplyAllied)}</span>
              <span className="k">Axis supply</span><span><Bar v={d.camp.supplyAxis} warnBelow={0.5} /> {pct(d.camp.supplyAxis)}</span>
              <span className="k">Front drift</span><span className="mono">{formatDistance(d.camp.frontShiftM, d.camp.prefs.unitSystem)} vs. historical line</span>
            </div>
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
