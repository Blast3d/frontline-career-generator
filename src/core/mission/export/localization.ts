import fs from "node:fs";

/** IL-2 GB localized-string files are UTF-16LE with BOM, one `index:text` per line.
 *  The game ships chs/eng/fra/ger/pol/rus/spa alongside every mission. We write the
 *  same English strings into every language so the mission is readable everywhere;
 *  data-pack authors can localize later. */
export const LANGS = ["chs", "eng", "fra", "ger", "pol", "rus", "spa"] as const;

export function writeLanguageFiles(basePathNoExt: string, strings: string[]): string[] {
  const body = strings.map((s, i) => `${i}:${s}`).join("\r\n") + "\r\n";
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, "utf16le")]);
  const written: string[] = [];
  for (const lang of LANGS) {
    const p = `${basePathNoExt}.${lang}`;
    fs.writeFileSync(p, buf);
    written.push(p);
  }
  return written;
}
