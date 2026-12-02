# Nonogram Solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/arsalive-dot/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/arsalive-dot/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

## The entry

A nonogram (paint-by-numbers) solver for the make.fun bounty "Build the best
nonogram solver, 2 December 2026". One program, `main.ts`, answers a whole set
of 10 puzzles in a single run: it reads each `puzzle.txt` (width and height,
then the block lengths of every row and every column) and writes the solved
grid to `solution.txt` (`#` filled, `.` empty, one line per row).

## How it works

- **Exact line solving.** For each row and column, a dynamic program counts
  the placements consistent with the cells already known and forces every
  cell that has the same value in all of them. Lines are re-solved from a
  worklist until the grid reaches a fixed point.
- **Probing.** For each cell still unknown, both values are tried with full
  propagation; a value that leads to a contradiction forces the other one.
- **Backtracking search.** If probing stalls, the solver branches on the
  most constrained line — trying each of its few placements, or a single
  cell's two values — with propagation after every guess.
- **Deterministic budgets.** Search is bounded by fixed node and probe
  counters per puzzle (never the wall clock), so two runs write byte-identical
  output. A puzzle the search cannot finish is still answered with its
  partial grid, so every instance is always answered in the stated format.

On the kit's practice set it solves 5 of the 10 puzzles (score 500,000),
against 200,000 for the house baseline, in under 4 seconds on one CPU.

Run it:

```sh
node main.ts
```

It reads `$MAKEFUN_INPUT_DIR` (default `/input`) and writes to
`$MAKEFUN_OUTPUT_DIR` (default `/output`), one `solution.txt` per instance.

## About

This is an entry for the make.fun bounty "Build the best nonogram solver,
2 December 2026" — write one program that answers every instance of a drawn
set of nonogram puzzles. Entries are scored by the make.fun checker on
[make.fun](https://make.fun/bounty/nonogram-solver-01-run-20261202).
