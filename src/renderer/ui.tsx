import React from "react";

export function Panel(props: { title: string; right?: React.ReactNode; children: React.ReactNode; flush?: boolean }) {
  return (
    <div className={"panel" + (props.flush ? " flush" : "")}>
      <div className="hd">
        <h3>{props.title}</h3>
        {props.right}
      </div>
      <div className="bd">{props.children}</div>
    </div>
  );
}

export function Chip(props: { kind?: "ok" | "warn" | "bad" | "info"; children: React.ReactNode }) {
  return <span className={"chip " + (props.kind ?? "")}>{props.children}</span>;
}

export function Bar(props: {
  v: number;
  warnBelow?: number;
  badBelow?: number;
  warnAbove?: number;
  badAbove?: number;
}) {
  const cls = props.badAbove !== undefined && props.v > props.badAbove ? "bad"
    : props.warnAbove !== undefined && props.v > props.warnAbove ? "warn"
    : props.badBelow !== undefined && props.v < props.badBelow ? "bad"
    : props.warnBelow !== undefined && props.v < props.warnBelow ? "warn" : "";
  return (
    <span className={"bar " + cls} style={{ display: "inline-block", width: 70, verticalAlign: "middle" }}>
      <i style={{ width: `${Math.round(Math.max(0, Math.min(1, props.v)) * 100)}%` }} />
    </span>
  );
}

export function ErrorBox(props: { msg: string | null }) {
  if (!props.msg) return null;
  return <div className="error">{props.msg}</div>;
}

export function statusChip(status: string): React.ReactNode {
  const map: Record<string, "ok" | "warn" | "bad" | "info"> = {
    active: "ok", ready: "ok", wounded: "warn", leave: "warn", damaged: "warn", repair: "warn",
    kia: "bad", mia: "bad", pow: "bad", destroyed: "bad", transferred: "info", withdrawn: "info"
  };
  return <Chip kind={map[status] ?? "info"}>{status}</Chip>;
}
