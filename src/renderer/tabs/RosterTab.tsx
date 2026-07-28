import React, { useContext, useEffect, useMemo, useState } from "react";
import { call, pct } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Bar, Chip, statusChip } from "../ui.js";
import type { PilotRow } from "../../core/campaign/state.js";
import type { PilotHistoryRecord } from "../../core/campaign/history.js";
import { flightPositionLabel } from "../../core/campaign/career.js";
import { equipmentMerit } from "../../core/campaign/equipment.js";

type RosterPilot = PilotRow & { history: PilotHistoryRecord[] };

export function RosterTab() {
  const shell = useContext(ShellCtx);
  const [pilots, setPilots] = useState<RosterPilot[]>([]);
  const [q, setQ] = useState("");
  const [sqFilter, setSqFilter] = useState("");
  const [status, setStatus] = useState("");
  const [sel, setSel] = useState<RosterPilot | null>(null);

  useEffect(() => {
    void call<RosterPilot[]>("campaign.roster", {}).then(setPilots).catch(() => {});
  }, [shell.dash?.camp.turn]);

  const squads = shell.dash?.boards ?? [];
  const list = useMemo(() => pilots.filter((p) =>
    (!q || p.name.toLowerCase().includes(q.toLowerCase())) &&
    (!sqFilter || p.squadronId === sqFilter) &&
    (!status || p.status === status)
  ), [pilots, q, sqFilter, status]);

  return (
    <div>
      <h2 className="screen">Personnel roster</h2>
      <div className="cols c21">
        <Panel title={`Pilots (${list.length})`} flush right={
          <div className="btnrow">
            <input type="text" placeholder="Search name…" style={{ width: 160 }} value={q} onChange={(e) => setQ(e.target.value)} />
            <select value={sqFilter} onChange={(e) => setSqFilter(e.target.value)} style={{ width: 150 }}>
              <option value="">All squadrons</option>
              {squads.map((b) => <option key={b.squadron.id} value={b.squadron.id}>{b.squadron.code}</option>)}
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 120 }}>
              <option value="">Any status</option>
              {["active", "wounded", "leave", "kia", "mia", "pow", "transferred"].map((s) => <option key={s}>{s}</option>)}
            </select>
          </div>
        }>
          <div style={{ maxHeight: 560, overflow: "auto" }}>
            <table className="grid">
              <thead><tr><th>Name</th><th>Unit</th><th>Rank</th><th>Position</th><th>Status</th><th>Sorties</th><th>Victories</th><th>Fatigue</th></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id} className={sel?.id === p.id ? "sel" : ""} onClick={() => setSel(p)} style={{ cursor: "pointer" }}>
                    <td>
                      {p.isPlayer ? <b>{p.name} ★</b> : p.name}
                      {p.isAce && <> <Chip kind="warn">ACE</Chip></>}
                    </td>
                    <td className="small dim">{squads.find((b) => b.squadron.id === p.squadronId)?.squadron.code ?? p.squadronId}</td>
                    <td className="small mono">{p.rankId}</td>
                    <td className="small">{flightPositionLabel(p.flightPosition)}</td>
                    <td>{statusChip(p.status)}</td>
                    <td className="mono">{p.sorties}</td>
                    <td className="mono">{p.victories}{p.groundVictories ? ` +${p.groundVictories}g` : ""}</td>
                    <td><Bar v={p.fatigue} warnAbove={0.55} badAbove={0.8} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Dossier">
          {!sel ? <span className="dim">Select a pilot.</span> : (
            <div>
              <div className="kv">
                <span className="k">Name</span><span>{sel.name}{sel.isPlayer ? " (you)" : ""}</span>
                <span className="k">Combat distinction</span>
                <span>{sel.isAce ? <Chip kind="warn">ACE</Chip> : "Not yet an ace"}</span>
                {sel.aceSince && <><span className="k">Ace since</span><span className="small">{sel.aceSince}</span></>}
                <span className="k">Rank</span><span className="mono small">{sel.rankId}</span>
                <span className="k">Flight position</span><span>{flightPositionLabel(sel.flightPosition)}</span>
                <span className="k">Status</span><span>{statusChip(sel.status)}</span>
                <span className="k">Skill</span><span><Bar v={sel.skill} /> {pct(sel.skill)}</span>
                <span className="k">Fatigue</span><span><Bar v={sel.fatigue} warnAbove={0.55} badAbove={0.8} /> {pct(sel.fatigue)}</span>
                <span className="k">Sorties</span><span className="mono">{sel.sorties}</span>
                <span className="k">Simulated sorties</span><span className="mono">{sel.simulatedSorties}</span>
                <span className="k">Mission successes</span><span className="mono">{sel.missionSuccesses}</span>
                <span className="k">Lead sorties</span><span className="mono">{sel.leadSorties}</span>
                <span className="k">Career points</span><span className="mono">{sel.careerPoints}</span>
                <span className="k">Equipment merit</span><span className="mono">{equipmentMerit(sel)}</span>
                <span className="k">Integrity strikes</span><span className="mono">{sel.integrityStrikes}</span>
                <span className="k">Victories</span><span className="mono">{sel.victories} air · {sel.groundVictories} ground · {sel.claimsDenied} denied</span>
                <span className="k">Wounds</span><span className="mono">{sel.wounds}</span>
                <span className="k">Awards</span><span className="small">{sel.awards.length ? sel.awards.join(", ") : "—"}</span>
                <span className="k">Joined</span><span className="small">{sel.joinedDate}</span>
              </div>
              {sel.aceRef && <p className="small dim" style={{ marginTop: 8 }}>Historical pilot record.</p>}
              <h3 style={{ marginTop: 16 }}>Service history</h3>
              {!sel.history.length ? (
                <p className="small dim">No campaign history entries recorded yet.</p>
              ) : (
                <div style={{ maxHeight: 250, overflow: "auto" }}>
                  {sel.history.map((entry) => (
                    <div key={entry.id} style={{ marginBottom: 10 }}>
                      <div className="small">
                        <span className="mono">{entry.date}</span>
                        {" · "}
                        <b>{entry.kind.replaceAll("_", " ")}</b>
                        {" · "}
                        <span className="dim">{entry.source}</span>
                      </div>
                      <div className="small">{entry.summary}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
