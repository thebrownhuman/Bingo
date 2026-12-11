'use strict';
/**
 * Mergeable latency histogram: log buckets with ~2% relative error from
 * 0.01 ms up to about 10 minutes. Workers send theirs to the runner as JSON.
 */
const BASE_MS = 0.01;
const RATIO = 1.02;
const LOG_RATIO = Math.log(RATIO);
const SIZE = 1000;

class Hist {
  constructor() {
    this.counts = new Map(); // bucket -> count (sparse)
    this.n = 0;
    this.sum = 0;
    this.max = 0;
  }

  add(ms) {
    const v = Number.isFinite(ms) && ms > 0 ? ms : 0;
    const i = v <= BASE_MS ? 0 : Math.min(SIZE - 1, Math.ceil(Math.log(v / BASE_MS) / LOG_RATIO));
    this.counts.set(i, (this.counts.get(i) || 0) + 1);
    this.n += 1;
    this.sum += v;
    if (v > this.max) this.max = v;
  }

  merge(other) {
    const o = other instanceof Hist ? other : Hist.from(other);
    for (const [i, c] of o.counts) this.counts.set(i, (this.counts.get(i) || 0) + c);
    this.n += o.n;
    this.sum += o.sum;
    if (o.max > this.max) this.max = o.max;
    return this;
  }

  pct(p) {
    if (this.n === 0) return null;
    const target = Math.max(1, Math.ceil((p / 100) * this.n));
    const keys = [...this.counts.keys()].sort((a, b) => a - b);
    let seen = 0;
    for (const i of keys) {
      seen += this.counts.get(i);
      if (seen >= target) return Math.min(BASE_MS * Math.pow(RATIO, i), this.max);
    }
    return this.max;
  }

  summary() {
    if (this.n === 0) return { n: 0 };
    const r = (x) => Math.round(x * 100) / 100;
    return { n: this.n, mean: r(this.sum / this.n), p50: r(this.pct(50)), p95: r(this.pct(95)), p99: r(this.pct(99)), max: r(this.max) };
  }

  toJSON() {
    return { counts: [...this.counts.entries()], n: this.n, sum: this.sum, max: this.max };
  }

  static from(obj) {
    const h = new Hist();
    if (!obj) return h;
    h.counts = new Map(obj.counts);
    h.n = obj.n;
    h.sum = obj.sum;
    h.max = obj.max;
    return h;
  }
}

module.exports = { Hist };
