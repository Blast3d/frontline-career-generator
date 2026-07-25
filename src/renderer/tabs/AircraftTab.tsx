import React, { useContext, useEffect, useMemo, useState } from "react";
import { call, pct } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Bar, statusChip } from "../ui.js";
import type { AircraftRow } from "../../core/campaign/state.js";

export function AircraftTab() {
  const shell = useContext(ShellCtx);
  const [rows, setRows] = useState<AircraftRow[]>([]);
  const [sq, setSq] = useState("");

  useEffect(() => {
    void call<AircraftRow[]>("campaign.aircraft", {}).then(setRows).catch(() => {});
  }, [shell.dash?.camp.turn]);

  const boards = shell.dash?.boards ?? [];
  const list = useMemo(() => rows.filter((r) => !sq || r.squadronId === sq), [rows, sq]);
  const counts = useMemo(() => {
    const c = { ready: 0, damaged: 0, repair: 0, destroyed: 0, withdrawn: 0 } as Record<string, number>;
    for (const r of list) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [list]);

  return (
    <div>
      <h2 className="screen">Aircraft inventory</h2>
      <Panel title={`Airframes (${list.length})`} flush right={
        <div className="btnrow">
          <span className="small dim">{counts.ready ?? 0} ready · {(counts.damaged ?? 0) + (counts.repair ?? 0)} in shop · {counts.destroyed ?? 0} lost</span>
          <select value={sq} onChange={(e) => setSq(e.target.value)} style={{ width: 170 }}>
            <option value="">All squadrons</option>
            {boards.map((b) => <option key={b.squadron.id} value={b.squadron.id}>{b.squadron.code}</option>)}
          </select>
        </div>
      }>
        <div style={{ maxHeight: 600, overflow: "auto" }}>
          <table className="grid">
            <thead><tr><th>Marking</th><th>Unit</th><th>Type</th><th>Status</th><th>Condition</th><th>Hours</th><th>Back on line</th></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td className="mono"><b>"{r.marking}"</b></td>
                  <td className="small dim">{boards.find((b) => b.squadron.id === r.squadronId)?.squadron.code ?? r.squadronId}</td>
                  <td className="small">{r.typeId}</td>
                  <td>{statusChip(r.status)}</td>
                  <td><Bar v={r.condition} warnBelow={0.8} badBelow={0.45} /> <span className="mono small">{pct(r.condition)}</span></td>
                  <td className="mono">{r.hours.toFixed(1)}</td>
                  <td className="small dim">{r.status === "repair" ? (r.repairUntil ?? "—") : r.status === "ready" ? "on the line" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <p className="dim small">
        Damaged machines are assessed and move into repair; write-offs trigger depot requests. Replacements arrive
        from the factory pipeline on the timelines shown in Intel signals — faster when your side's supply is healthy.
      </p>
    </div>
  );
}
