/** Canonical crew aircraft identity shared by the mission exporter, AAR log
 *  matching, and tests. The exporter writes each Plane Name as
 *  "<pilot> <marking>" (then ASCII-scrubs it for the .Mission file); earlier
 *  builds wrote "<pilot> — <marking>". Matching folds both sides the same way
 *  so legacy separators, diacritic loss, and whitespace drift still match. */

export function crewPlaneName(pilotName: string, marking: string): string {
  return `${pilotName} ${marking}`;
}

/** Fold a name for comparison: strip diacritics and non-ASCII (mirroring the
 *  exporter's ascii() scrub), treat dash runs — including legacy " — "
 *  separators — as spaces, lower-case, and collapse whitespace. */
export function foldCrewName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[-\u2010-\u2015]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Match quality of a log NAME against a crew slot:
 *  - "full": pilot name at a token boundary plus the marking as a whole token,
 *    or a log-side truncation of the canonical "<pilot> <marking>" name.
 *  - "name_only": pilot name matches but the marking token does not.
 *  - "marking_only": marking token present but the pilot name differs.
 *  - "none": neither matches. */
export type CrewNameMatch = "full" | "name_only" | "marking_only" | "none";

export function matchCrewName(logName: string, pilotName: string, marking: string): CrewNameMatch {
  const log = foldCrewName(logName);
  const pilot = foldCrewName(pilotName);
  const mark = foldCrewName(marking);
  if (!log || !pilot) return "none";
  const nameHit = log === pilot || log.startsWith(`${pilot} `);
  const markHit = mark.length > 0 && log.split(" ").includes(mark);
  if (nameHit && markHit) return "full";
  // Tolerate log-side truncation of the canonical name (marking cut off).
  const canonical = foldCrewName(crewPlaneName(pilotName, marking));
  if (canonical.startsWith(log) && log.length >= pilot.length) return "full";
  if (nameHit) return "name_only";
  if (markHit) return "marking_only";
  return "none";
}
