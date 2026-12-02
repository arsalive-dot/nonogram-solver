// Nonogram solver: exact line solving (overlap of earliest/latest placements),
// worklist propagation, probing, and backtracking search with deterministic
// work budgets (node/probe counters only, never the wall clock, so two runs
// write identical bytes).
//
// Input:  /input/<id>/puzzle.txt  ("W H", then H row clues, then W column clues;
//         a clue of "0" means an empty line)
// Output: /output/<id>/solution.txt ('#' filled, '.' empty, one line per row)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

export type Clue = number[];

export function parsePuzzle(text: string): { w: number; h: number; rows: Clue[]; cols: Clue[] } {
  const lines = text.trim().split('\n');
  const [w, h] = lines[0].split(' ').map(Number);
  const clue = (l: string): Clue => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return { w, h, rows: lines.slice(1, 1 + h).map(clue), cols: lines.slice(1 + h, 1 + h + w).map(clue) };
}

// Module-level scratch for the line solver, reused across calls so the hot
// loop allocates nothing. Single-threaded, and solveLine is never re-entered.
const SCRATCH_N = 128;
const SCRATCH_K = 64;
const SCRATCH_STRIDE = SCRATCH_N + 1;
const scratchF = new Int32Array((SCRATCH_K + 1) * SCRATCH_STRIDE);
const scratchG = new Int32Array((SCRATCH_K + 1) * SCRATCH_STRIDE);
const scratchS = new Int32Array((SCRATCH_K + 1) * SCRATCH_STRIDE);
const scratchEp = new Int32Array(SCRATCH_N + 1);
const scratchDiff = new Int32Array(SCRATCH_N + 1);

// f[b][i]: ways (capped at `cap`) to place the first b blocks inside the first
// i cells with cell i-1 empty (or i == 0); g[b][i]: the same without the
// cell i-1 empty requirement (the last block may end at i-1).
// Writes into scratchF/scratchG at stride SCRATCH_STRIDE.
function prefixTables(cells: Int8Array, clue: Clue, cap: number): void {
  const n = cells.length;
  const k = clue.length;
  const ep = scratchEp;
  for (let j = 0; j < n; j++) ep[j + 1] = ep[j] + (cells[j] === EMPTY ? 1 : 0);
  const f = scratchF;
  const g = scratchG;
  const W = SCRATCH_STRIDE;
  for (let b = 0; b <= k; b++) {
    f[b * W] = 0;
    g[b * W] = 0;
  }
  f[0] = 1;
  g[0] = 1;
  for (let i = 1; i <= n; i++) {
    const v = cells[i - 1] !== FILLED ? 1 : 0;
    f[i] = v ? f[i - 1] : 0;
    g[i] = v ? g[i - 1] : 0;
  }
  for (let b = 1; b <= k; b++) {
    const len = clue[b - 1];
    const base = b * W;
    const prevF = (b - 1) * W;
    for (let i = 0; i <= n; i++) {
      // f: cell i-1 empty, block b-1 ends at i-2 (cell i-1 is its separator).
      let fv = 0;
      if (i > 0 && cells[i - 1] !== FILLED) {
        fv += f[base + i - 1];
        const s = i - 1 - len;
        if (s >= 0 && ep[s + len] - ep[s] === 0) fv += f[prevF + s];
      }
      f[base + i] = fv > cap ? cap : fv;
      // g: cell i-1 empty, or block b-1 ends at i-1.
      let gv = 0;
      if (i > 0 && cells[i - 1] !== FILLED) gv += g[base + i - 1];
      const s = i - len;
      if (s >= 0 && ep[s + len] - ep[s] === 0) gv += f[prevF + s];
      g[base + i] = gv > cap ? cap : gv;
    }
  }
}

// Exact line solve: force every cell that has the same value in all placements
// consistent with the known cells. Mutates `cells` in place.
// Returns -1 on contradiction, 0 when nothing changed, 1 when cells were forced.
export function solveLine(cells: Int8Array, clue: Clue): number {
  const n = cells.length;
  const k = clue.length;
  if (k === 0) {
    let changed = 0;
    for (let j = 0; j < n; j++) {
      if (cells[j] === FILLED) return -1;
      if (cells[j] === UNKNOWN) { cells[j] = EMPTY; changed = 1; }
    }
    return changed;
  }
  const CAP = 2;
  prefixTables(cells, clue, CAP);
  const W = SCRATCH_STRIDE;
  const f = scratchF;
  const g = scratchG;
  const s = scratchS;
  const ep = scratchEp;
  const total = g[k * W + n];
  if (total === 0) return -1;
  // s[b][i]: ways (capped) to place blocks b..k-1 inside cells [i..n),
  // the cells before the first placed block empty.
  for (let b = 0; b <= k; b++) s[b * W + n] = 0;
  s[k * W + n] = 1;
  for (let i = n - 1; i >= 0; i--) s[k * W + i] = cells[i] !== FILLED ? s[k * W + i + 1] : 0;
  for (let b = k - 1; b >= 0; b--) {
    const len = clue[b];
    const base = b * W;
    const next = (b + 1) * W;
    for (let i = n - 1; i >= 0; i--) {
      let v = cells[i] !== FILLED ? s[base + i + 1] : 0;
      if (i + len <= n && ep[i + len] - ep[i] === 0 && (i + len >= n || cells[i + len] !== FILLED)) {
        const after = i + len + 1;
        v += after > n ? (b + 1 === k ? 1 : 0) : s[next + after];
      }
      s[base + i] = v > CAP ? CAP : v;
    }
  }
  // A cell can be filled exactly when some block has a feasible start covering it.
  const diff = scratchDiff;
  for (let j = 0; j <= n; j++) diff[j] = 0;
  for (let b = 0; b < k; b++) {
    const len = clue[b];
    const base = b * W;
    const next = (b + 1) * W;
    for (let st = 0; st + len <= n; st++) {
      if (f[base + st] === 0) continue;
      if (ep[st + len] - ep[st] !== 0) continue;
      if (st + len < n && cells[st + len] === FILLED) continue;
      const after = st + len + 1;
      const suf = after > n ? (b + 1 === k ? 1 : 0) : s[next + after];
      if (suf === 0) continue;
      diff[st]++;
      diff[st + len]--;
    }
  }
  let changed = 0;
  let cover = 0;
  for (let j = 0; j < n; j++) {
    cover += diff[j];
    if (cells[j] !== UNKNOWN) continue;
    const canFill = cover > 0;
    let canEmpty = false;
    for (let b = 0; b <= k; b++) {
      if (g[b * W + j] > 0 && s[b * W + j + 1] > 0) { canEmpty = true; break; }
    }
    if (!canFill && !canEmpty) return -1; // unreachable while total > 0
    if (!canEmpty) { cells[j] = FILLED; changed = 1; }
    else if (!canFill) { cells[j] = EMPTY; changed = 1; }
  }
  return changed;
}

// Number of placements of `clue` consistent with `cells`, capped at `cap`.
export function countPlacements(cells: Int8Array, clue: Clue, cap: number): number {
  const n = cells.length;
  const k = clue.length;
  if (k === 0) {
    for (let j = 0; j < n; j++) if (cells[j] === FILLED) return 0;
    return 1;
  }
  prefixTables(cells, clue, cap);
  return scratchG[k * SCRATCH_STRIDE + n];
}

// Sample one placement of `clue` consistent with the known cells in `cells`,
// choosing each block's start uniformly among the feasible ones (seeded `rand`).
// Returns the block starts, or null when no placement exists.
export function samplePlacement(cells: Int8Array, clue: Clue, rand: () => number): number[] | null {
  const n = cells.length;
  const k = clue.length;
  if (k === 0) {
    for (let j = 0; j < n; j++) if (cells[j] === FILLED) return null;
    return [];
  }
  const CAP = 2;
  prefixTables(cells, clue, CAP);
  const W = SCRATCH_STRIDE;
  const f = scratchF;
  const g = scratchG;
  const s = scratchS;
  const ep = scratchEp;
  if (g[k * W + n] === 0) return null;
  for (let b = 0; b <= k; b++) s[b * W + n] = 0;
  s[k * W + n] = 1;
  for (let i = n - 1; i >= 0; i--) s[k * W + i] = cells[i] !== FILLED ? s[k * W + i + 1] : 0;
  for (let b = k - 1; b >= 0; b--) {
    const len = clue[b];
    const base = b * W;
    const next = (b + 1) * W;
    for (let i = n - 1; i >= 0; i--) {
      let v = cells[i] !== FILLED ? s[base + i + 1] : 0;
      if (i + len <= n && ep[i + len] - ep[i] === 0 && (i + len >= n || cells[i + len] !== FILLED)) {
        const after = i + len + 1;
        v += after > n ? (b + 1 === k ? 1 : 0) : s[next + after];
      }
      s[base + i] = v > CAP ? CAP : v;
    }
  }
  const starts: number[] = [];
  let pos = 0;
  for (let b = 0; b < k; b++) {
    const len = clue[b];
    const feasible: number[] = [];
    for (let st = pos; st + len <= n; st++) {
      let ok = true;
      for (let j = pos; j < st; j++) {
        if (cells[j] === FILLED) { ok = false; break; }
      }
      if (!ok) break;
      if (ep[st + len] - ep[st] !== 0) continue;
      if (st + len < n && cells[st + len] === FILLED) continue;
      if (f[b * W + st] === 0) continue;
      const after = st + len + 1;
      const suf = after > n ? (b + 1 === k ? 1 : 0) : s[(b + 1) * W + after];
      if (suf === 0) continue;
      feasible.push(st);
    }
    if (feasible.length === 0) return null;
    const pick = feasible[Math.floor(rand() * feasible.length)];
    starts.push(pick);
    pos = pick + len + 1;
  }
  for (let j = pos; j < n; j++) if (cells[j] === FILLED) return null;
  return starts;
}

// Enumerate placements (block start lists) consistent with `cells`, up to `cap`.
export function enumPlacements(cells: Int8Array, clue: Clue, cap: number): number[][] {
  const n = cells.length;
  const k = clue.length;
  const out: number[][] = [];
  const starts: number[] = [];
  const rec = (b: number, s: number): void => {
    if (out.length >= cap) return;
    if (b === k) {
      for (let j = s; j < n; j++) if (cells[j] === FILLED) return;
      out.push([...starts]);
      return;
    }
    const len = clue[b];
    for (let t = s; t + len <= n; t++) {
      let ok = true;
      for (let j = s; j < t; j++) {
        if (cells[j] === FILLED) { ok = false; break; }
      }
      if (!ok) break;
      for (let j = t; j < t + len; j++) {
        if (cells[j] === EMPTY) { ok = false; break; }
      }
      if (!ok) continue;
      if (t + len < n && cells[t + len] === FILLED) continue;
      if (t > 0 && cells[t - 1] === FILLED) continue;
      starts.push(t);
      rec(b + 1, t + len + 1);
      starts.pop();
      if (out.length >= cap) return;
    }
  };
  rec(0, 0);
  return out;
}

// Deterministic work budgets, shared across the whole set.
export interface Budget {
  nodes: number;
  probes: number;
}

const MAX_PROBE_ROUNDS = 3;
const MAX_PROBES_PER_PUZZLE = 1500;
const MAX_NODES_PER_PUZZLE = 600;

export class Puzzle {
  w: number;
  h: number;
  rows: Clue[];
  cols: Clue[];
  grid: Int8Array;
  queue: number[] = [];
  inQ: Uint8Array;
  lineBuf: Int8Array;
  prevBuf: Int8Array;
  budget: Budget;
  nodesStart: number;

  constructor(p: { w: number; h: number; rows: Clue[]; cols: Clue[] }, budget: Budget) {
    this.w = p.w;
    this.h = p.h;
    this.rows = p.rows;
    this.cols = p.cols;
    this.grid = new Int8Array(p.w * p.h);
    this.inQ = new Uint8Array(p.h + p.w);
    const m = Math.max(p.w, p.h);
    this.lineBuf = new Int8Array(m);
    this.prevBuf = new Int8Array(m);
    this.budget = budget;
    this.nodesStart = budget.nodes;
  }

  lineCount(): number {
    return this.h + this.w;
  }

  clueOf(li: number): Clue {
    return li < this.h ? this.rows[li] : this.cols[li - this.h];
  }

  enqueue(li: number): void {
    if (!this.inQ[li]) {
      this.inQ[li] = 1;
      this.queue.push(li);
    }
  }

  clearQueue(): void {
    this.queue.length = 0;
    this.inQ.fill(0);
  }

  // Extract line li into lineBuf (length n) and keep a copy in prevBuf.
  extract(li: number): number {
    let n: number;
    if (li < this.h) {
      n = this.w;
      const base = li * this.w;
      for (let j = 0; j < n; j++) this.lineBuf[j] = this.grid[base + j];
    } else {
      const x = li - this.h;
      n = this.h;
      for (let j = 0; j < n; j++) this.lineBuf[j] = this.grid[j * this.w + x];
    }
    for (let j = 0; j < n; j++) this.prevBuf[j] = this.lineBuf[j];
    return n;
  }

  // Write lineBuf back; enqueue every crossing line whose cell changed.
  writeBack(li: number, n: number): void {
    if (li < this.h) {
      const base = li * this.w;
      for (let j = 0; j < n; j++) {
        if (this.lineBuf[j] !== this.prevBuf[j]) {
          this.grid[base + j] = this.lineBuf[j];
          this.enqueue(this.h + j);
        }
      }
    } else {
      const x = li - this.h;
      for (let j = 0; j < n; j++) {
        if (this.lineBuf[j] !== this.prevBuf[j]) {
          this.grid[j * this.w + x] = this.lineBuf[j];
          this.enqueue(j);
        }
      }
    }
  }

  solveLineIdx(li: number): boolean {
    const n = this.extract(li);
    const view = this.lineBuf.subarray(0, n);
    if (solveLine(view, this.clueOf(li)) < 0) return false;
    this.writeBack(li, n);
    return true;
  }

  // Drain the worklist. Leaves the queue empty on return.
  propagate(): boolean {
    while (this.queue.length > 0) {
      const li = this.queue.pop()!;
      this.inQ[li] = 0;
      if (!this.solveLineIdx(li)) {
        this.clearQueue();
        return false;
      }
    }
    return true;
  }

  isSolved(): boolean {
    for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) return false;
    return true;
  }

  unknownCount(): number {
    let c = 0;
    for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) c++;
    return c;
  }

  // Verify every row/column clue against the current grid.
  verify(): boolean {
    const clueOf = (cells: number[]): number[] => {
      const out: number[] = [];
      let run = 0;
      for (const c of cells) {
        if (c === FILLED) run++;
        else if (run > 0) { out.push(run); run = 0; }
      }
      if (run > 0) out.push(run);
      return out;
    };
    const same = (a: number[], b: number[]): boolean =>
      a.length === b.length && a.every((v, i) => v === b[i]);
    for (let y = 0; y < this.h; y++) {
      const row: number[] = [];
      for (let x = 0; x < this.w; x++) row.push(this.grid[y * this.w + x]);
      if (!same(clueOf(row), this.rows[y])) return false;
    }
    for (let x = 0; x < this.w; x++) {
      const col: number[] = [];
      for (let y = 0; y < this.h; y++) col.push(this.grid[y * this.w + x]);
      if (!same(clueOf(col), this.cols[x])) return false;
    }
    return true;
  }

  forceCell(x: number, y: number, v: number): void {
    const idx = y * this.w + x;
    if (this.grid[idx] === v) return;
    this.grid[idx] = v;
    this.enqueue(y);
    this.enqueue(this.h + x);
  }

  // Try value v at (x,y) on a scratch copy of the grid.
  // 'solved' keeps the trial grid, 'contradiction'/'partial' restore the old one.
  tryValue(x: number, y: number, v: number): string {
    this.budget.probes++;
    const saved = this.grid.slice();
    this.clearQueue();
    this.forceCell(x, y, v);
    if (!this.propagate()) {
      this.grid.set(saved);
      return 'contradiction';
    }
    if (this.isSolved()) return 'solved';
    this.grid.set(saved);
    return 'partial';
  }

  probeAll(): boolean {
    for (let round = 0; round < MAX_PROBE_ROUNDS; round++) {
      let changed = false;
      for (let y = 0; y < this.h; y++) {
        for (let x = 0; x < this.w; x++) {
          if (this.grid[y * this.w + x] !== UNKNOWN) continue;
          if (this.budget.probes >= MAX_PROBES_PER_PUZZLE) return false;
          const r1 = this.tryValue(x, y, FILLED);
          if (r1 === 'solved') return true;
          if (r1 === 'contradiction') {
            this.clearQueue();
            this.forceCell(x, y, EMPTY);
            if (!this.propagate()) return false;
            changed = true;
            if (this.isSolved()) return true;
            continue;
          }
          if (this.budget.probes >= MAX_PROBES_PER_PUZZLE) return false;
          const r2 = this.tryValue(x, y, EMPTY);
          if (r2 === 'solved') return true;
          if (r2 === 'contradiction') {
            this.clearQueue();
            this.forceCell(x, y, FILLED);
            if (!this.propagate()) return false;
            changed = true;
            if (this.isSolved()) return true;
          }
        }
      }
      if (!changed) break;
    }
    return this.isSolved();
  }

  lineUnknowns(li: number): number {
    let c = 0;
    if (li < this.h) {
      const base = li * this.w;
      for (let j = 0; j < this.w; j++) if (this.grid[base + j] === UNKNOWN) c++;
    } else {
      const x = li - this.h;
      for (let j = 0; j < this.h; j++) if (this.grid[j * this.w + x] === UNKNOWN) c++;
    }
    return c;
  }

  firstUnknownInLine(li: number): [number, number] {
    if (li < this.h) {
      const base = li * this.w;
      for (let j = 0; j < this.w; j++) {
        if (this.grid[base + j] === UNKNOWN) return [j, li];
      }
    } else {
      const x = li - this.h;
      for (let j = 0; j < this.h; j++) {
        if (this.grid[j * this.w + x] === UNKNOWN) return [x, j];
      }
    }
    return [-1, -1];
  }

  // Assign a whole line from a placement (block starts), enqueueing crossings.
  applyPlacement(li: number, starts: number[]): boolean {
    const clue = this.clueOf(li);
    const n = li < this.h ? this.w : this.h;
    const filled = new Uint8Array(n);
    for (let b = 0; b < clue.length; b++) {
      for (let j = starts[b]; j < starts[b] + clue[b]; j++) filled[j] = 1;
    }
    for (let j = 0; j < n; j++) {
      const v = filled[j] ? FILLED : EMPTY;
      if (li < this.h) {
        const idx = li * this.w + j;
        if (this.grid[idx] !== UNKNOWN && this.grid[idx] !== v) return false;
        if (this.grid[idx] === UNKNOWN) this.forceCell(j, li, v);
      } else {
        const x = li - this.h;
        const idx = j * this.w + x;
        if (this.grid[idx] !== UNKNOWN && this.grid[idx] !== v) return false;
        if (this.grid[idx] === UNKNOWN) this.forceCell(x, j, v);
      }
    }
    return true;
  }

  dfs(): boolean {
    this.budget.nodes++;
    if (this.budget.nodes - this.nodesStart > MAX_NODES_PER_PUZZLE) return false;
    if (!this.propagate()) return false;
    if (this.isSolved()) return true;
    // Branch on the line with the fewest unknown cells.
    let bestLi = -1;
    let bestUnk = Infinity;
    for (let li = 0; li < this.lineCount(); li++) {
      const u = this.lineUnknowns(li);
      if (u > 0 && u < bestUnk) { bestUnk = u; bestLi = li; }
    }
    if (bestLi < 0) return false;
    const n = this.extract(bestLi);
    const cells = this.lineBuf.subarray(0, n);
    const clue = this.clueOf(bestLi);
    const cnt = countPlacements(cells, clue, 5);
    if (cnt >= 2 && cnt <= 4) {
      const placements = enumPlacements(cells, clue, 4);
      for (const starts of placements) {
        const saved = this.grid.slice();
        this.clearQueue();
        if (this.applyPlacement(bestLi, starts) && this.dfs()) return true;
        this.grid.set(saved);
      }
      return false;
    }
    const [x, y] = this.firstUnknownInLine(bestLi);
    if (x < 0) return false;
    for (const v of [FILLED, EMPTY]) {
      const saved = this.grid.slice();
      this.clearQueue();
      this.forceCell(x, y, v);
      if (this.dfs()) return true;
      this.grid.set(saved);
    }
    return false;
  }

  solve(): boolean {
    for (let li = 0; li < this.lineCount(); li++) this.enqueue(li);
    if (!this.propagate()) return false;
    if (this.isSolved()) return true;
    if (this.probeAll()) return true;
    this.clearQueue();
    return this.dfs();
  }

  gridText(): string {
    const lines: string[] = [];
    for (let y = 0; y < this.h; y++) {
      let s = '';
      for (let x = 0; x < this.w; x++) s += this.grid[y * this.w + x] === FILLED ? '#' : '.';
      lines.push(s);
    }
    return lines.join('\n') + '\n';
  }
}

import { fileURLToPath } from 'node:url';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const id of readdirSync(I).sort()) {
    const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    // Fresh deterministic work budget per puzzle, so one hard puzzle cannot
    // starve the rest of the set.
    const budget: Budget = { nodes: 0, probes: 0 };
    const solver = new Puzzle(puzzle, budget);
    solver.solve();
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), solver.gridText());
  }
}
