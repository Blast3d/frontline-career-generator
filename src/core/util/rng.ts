/** Deterministic seeded RNG (FNV-1a hash + mulberry32). Every campaign turn derives
 *  its RNG from hash(campaignSeed, turnIndex, purpose) so results are reproducible. */

export function hashSeed(...parts: Array<string | number>): number {
  let h = 2166136261 >>> 0;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= 0x9e3779b9;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export class Rng {
  private a: number;
  constructor(seed: number) {
    this.a = seed >>> 0;
  }
  /** [0,1) */
  float(): number {
    this.a |= 0;
    this.a = (this.a + 0x6d2b79f5) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** integer in [min,max] inclusive */
  int(min: number, max: number): number {
    return min + Math.floor(this.float() * (max - min + 1));
  }
  range(min: number, max: number): number {
    return min + this.float() * (max - min);
  }
  chance(p: number): boolean {
    return this.float() < p;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.float() * arr.length)];
  }
  /** weighted pick; weights need not sum to 1 */
  weighted<T>(items: ReadonlyArray<{ item: T; weight: number }>): T {
    const total = items.reduce((s, i) => s + Math.max(0, i.weight), 0);
    if (total <= 0) return items[0].item;
    let r = this.float() * total;
    for (const it of items) {
      r -= Math.max(0, it.weight);
      if (r <= 0) return it.item;
    }
    return items[items.length - 1].item;
  }
  /** rough normal via sum of 3 uniforms, centered 0, sd ~0.5 */
  gauss(): number {
    return (this.float() + this.float() + this.float()) / 1.5 - 1;
  }
  shuffle<T>(arr: T[]): T[] {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  fork(...parts: Array<string | number>): Rng {
    return new Rng(hashSeed(this.a, ...parts));
  }
}

export function rngFor(campaignSeed: number, turn: number, purpose: string): Rng {
  return new Rng(hashSeed(campaignSeed, turn, purpose));
}
