import { describe, it, expect } from "vitest";
import { parseStartupCfg, setSystemKeys } from "../src/core/config/startupcfg.js";

const SAMPLE = `[KEY = graphics]
\tfullscreen = 1
[END]

[KEY = system]
\tmission_text_log = 0
\tgamma = 1.0
[END]
`;

describe("startup.cfg", () => {
  it("parses mission_text_log and folders", () => {
    const cfg = parseStartupCfg(`[KEY = system]\n\tmission_text_log = 1\n\ttext_log_folder = "logs\\\\text\\\\"\n[END]\n`);
    expect(cfg.missionTextLog).toBe(1);
    expect(cfg.textLogFolder).toContain("logs");
  });

  it("flips the flag in place without touching other keys", () => {
    const out = setSystemKeys(SAMPLE, { mission_text_log: "1" });
    expect(out).toContain("mission_text_log = 1");
    expect(out).toContain("gamma = 1.0");
    expect(out).toContain("fullscreen = 1");
    expect(parseStartupCfg(out).missionTextLog).toBe(1);
  });

  it("inserts the key when missing, creating the system block if needed", () => {
    const out = setSystemKeys(`[KEY = graphics]\n\tfullscreen = 1\n[END]\n`, { mission_text_log: "1" });
    const cfg = parseStartupCfg(out);
    expect(cfg.missionTextLog).toBe(1);
  });
});
