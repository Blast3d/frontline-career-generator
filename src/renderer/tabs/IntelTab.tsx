import React, { useContext, useEffect, useMemo, useState } from "react";
import { call } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip } from "../ui.js";

export function IntelTab() {
  const shell = useContext(ShellCtx);
  const [events, setEvents] = useState<Array<Record<string, unknown>>>([]);
  const [claims, setClaims] = useState<Array<Record<string, unknown>>>([]);
  const [kind, setKind] = useState("");

  useEffect(() => {
    void call<typeof events>("campaign.events").then(setEvents).catch(() => {});
    void call<typeof claims>("campaign.claims").then(setClaims).catch(() => {});
  }, [shell.dash?.camp.turn]);

  const kinds = useMemo(() => [...new Set(events.map((e) => String(e.kind)))], [events]);
  const list = events.filter((e) => !kind || e.kind === kind);

  return (
    <div>
      <h2 className="screen">Intelligence & signals</h2>
      <div className="cols c21">
        <Panel title={`Signals log (${list.length})`} right={
          <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 140 }}>
            <option value="">All kinds</option>
            {kinds.map((k) => <option key={k}>{k}</option>)}
          </select>
        }>
          <div style={{ maxHeight: 600, overflow: "auto" }}>
            {list.length === 0 && <span className="dim">Nothing on the wire yet.</span>}
            {list.map((e) => (
              <div key={String(e.id)} className={"evt " + String(e.kind)}>
                <div className="d">{String(e.date)} · turn {String(e.turn)} · {String(e.kind)}</div>
                <div className="t">{String(e.title)}</div>
                {e.body ? <div className="small">{String(e.body)}</div> : null}
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Claims record">
          <div style={{ maxHeight: 600, overflow: "auto" }}>
            {claims.length === 0 && <span className="dim small">No claims filed yet.</span>}
            {claims.map((c) => (
              <div key={String(c.id)} style={{ marginBottom: 8 }}>
                <Chip kind={c.status === "confirmed" ? "ok" : "bad"}>{String(c.status)}</Chip>{" "}
                <b>{String(c.pilot_name)}</b> — {String(c.kind)} claim, {String(c.target)}
                <div className="dim small">{String(c.notes ?? "")}</div>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}
