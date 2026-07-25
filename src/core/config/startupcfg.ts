/** IL-2 GB data/startup.cfg is an INI-like file with blocks:
 *    [KEY = system]
 *        mission_text_log = 1
 *        text_log_folder = "_MissionLogs\"
 *    [END]
 *  We parse just enough to read/patch keys inside [KEY = system] while leaving every
 *  other byte of the user's file untouched. */

export interface StartupCfg {
  missionTextLog: number | null;
  textLogFolder: string | null;
  binLogFolder: string | null;
}

const SYSTEM_OPEN = /^\s*\[\s*KEY\s*=\s*system\s*\]\s*$/i;
const BLOCK_END = /^\s*\[\s*END\s*\]\s*$/i;

function keyLine(line: string): { key: string; value: string } | null {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (!m) return null;
  return { key: m[1].toLowerCase(), value: m[2] };
}

function unquote(v: string): string {
  return v.replace(/^"(.*)"$/s, "$1");
}

export function parseStartupCfg(text: string): StartupCfg {
  const out: StartupCfg = { missionTextLog: null, textLogFolder: null, binLogFolder: null };
  let inSystem = false;
  for (const line of text.split(/\r?\n/)) {
    if (SYSTEM_OPEN.test(line)) { inSystem = true; continue; }
    if (BLOCK_END.test(line)) { inSystem = false; continue; }
    if (!inSystem) continue;
    const kv = keyLine(line);
    if (!kv) continue;
    if (kv.key === "mission_text_log") out.missionTextLog = Number(unquote(kv.value));
    if (kv.key === "text_log_folder") out.textLogFolder = unquote(kv.value);
    if (kv.key === "bin_log_folder") out.binLogFolder = unquote(kv.value);
  }
  return out;
}

/** Sets keys inside [KEY = system]; creates the block if the file lacks it. Returns
 *  the patched text. Existing formatting, comments and unrelated keys survive. */
export function setSystemKeys(text: string, updates: Record<string, string | number>): string {
  const lines = text.split(/\r?\n/);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const wanted = new Map(Object.entries(updates).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const done = new Set<string>();
  let systemStart = -1;
  let systemEnd = -1;
  let inSystem = false;

  for (let i = 0; i < lines.length; i++) {
    if (SYSTEM_OPEN.test(lines[i])) { inSystem = true; systemStart = i; continue; }
    if (inSystem && BLOCK_END.test(lines[i])) { inSystem = false; systemEnd = i; continue; }
    if (!inSystem) continue;
    const kv = keyLine(lines[i]);
    if (kv && wanted.has(kv.key)) {
      const indent = lines[i].match(/^\s*/)?.[0] ?? "\t";
      lines[i] = `${indent}${kv.key} = ${wanted.get(kv.key)}`;
      done.add(kv.key);
    }
  }

  const missing = [...wanted.keys()].filter((k) => !done.has(k));
  if (missing.length) {
    if (systemStart >= 0 && systemEnd > systemStart) {
      const inserts = missing.map((k) => `\t${k} = ${wanted.get(k)}`);
      lines.splice(systemEnd, 0, ...inserts);
    } else {
      lines.push("[KEY = system]", ...missing.map((k) => `\t${k} = ${wanted.get(k)}`), "[END]");
    }
  }
  return lines.join(eol);
}
