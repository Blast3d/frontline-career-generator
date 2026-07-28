import React, { useContext, useEffect, useMemo, useState } from "react";
import { call, type IntelPictureDto } from "../api.js";
import { ShellCtx } from "../App.js";
import { Panel, Chip } from "../ui.js";

export function IntelTab() {
  const shell = useContext(ShellCtx);
  const [events, setEvents] = useState<Array<Record<string, unknown>>>([]);
  const [claims, setClaims] = useState<Array<Record<string, unknown>>>([]);
  const [picture, setPicture] = useState<IntelPictureDto | null>(null);
  const [kind, setKind] = useState("");

  useEffect(() => {
    void call<typeof events>("campaign.events").then(setEvents).catch(() => {});
    void call<typeof claims>("campaign.claims").then(setClaims).catch(() => {});
    void call<IntelPictureDto>("campaign.intel").then(setPicture).catch(() => {});
  }, [shell.dash?.camp.turn, shell.dash?.camp.currentDate]);

  const kinds = useMemo(() => [...new Set(events.map((e) => String(e.kind)))], [events]);
  const list = events.filter((e) => !kind || e.kind === kind);
  const orderOfBattle = picture?.subjects.filter(
    (subject) => subject.subjectType === "squadron"
  ) ?? [];
  const ageLabel = (ageDays: number | null) =>
    ageDays === null ? "age unknown" : ageDays === 0 ? "today" : `${ageDays}d old`;
  const fieldAssessment = (field: {
    source: string | null;
    confidence: number;
    ageDays: number | null;
  }) => field.source
    ? `${Math.round(field.confidence * 100)}% · ${field.source} · ${ageLabel(field.ageDays)}`
    : "no report";

  return (
    <div>
      <h2 className="screen">Intelligence & signals</h2>
      <Panel title={`Discovered order of battle (${orderOfBattle.length})`}>
        <table className="grid">
          <thead>
            <tr>
              <th>Unit</th><th>Affiliation</th><th>Base</th><th>Type</th>
              <th>Strength</th><th>Aces</th><th>Assessment</th>
            </tr>
          </thead>
          <tbody>
            {orderOfBattle.map((subject) => (
              <tr key={subject.subjectId}>
                <td>
                  <b>{subject.identity.code ?? subject.identity.name}</b>{" "}
                  <span className="dim small">{subject.identity.name}</span>
                </td>
                <td><Chip kind={subject.friendly ? "ok" : "bad"}>{subject.friendly ? "friendly" : "enemy"}</Chip></td>
                <td className="small">
                  <div>{subject.base.display}</div>
                  <div className="dim">{fieldAssessment(subject.base)}</div>
                </td>
                <td className="small">
                  <div>{subject.aircraftType.display}</div>
                  <div className="dim">{fieldAssessment(subject.aircraftType)}</div>
                </td>
                <td className="small">
                  <div className="mono">{subject.strength.display}</div>
                  <div className="dim">{fieldAssessment(subject.strength)}</div>
                </td>
                <td className="small">
                  <div>{subject.aces.display}</div>
                  <div className="dim">{fieldAssessment(subject.aces)}</div>
                </td>
                <td className="small">
                  {Math.round(subject.confidence * 100)}% · {subject.source} · {ageLabel(subject.ageDays)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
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
