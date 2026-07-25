let counter = 0;
/** Sortable unique id: time base + counter + random suffix. */
export function newId(prefix: string): string {
  counter = (counter + 1) % 46656;
  const t = Date.now().toString(36);
  const c = counter.toString(36).padStart(3, "0");
  const r = Math.floor(Math.random() * 46656).toString(36).padStart(3, "0");
  return `${prefix}_${t}${c}${r}`;
}
