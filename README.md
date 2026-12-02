# Nonogram Solver

Run `node main.ts` with Node.js 22.18 or later. By default the solver reads
`/input/iNNN/puzzle.txt` and writes `/output/iNNN/solution.txt`. For local runs,
pass input and output directories in that order, or set `MAKEFUN_INPUT_DIR`
and `MAKEFUN_OUTPUT_DIR`. No dependencies or build step are needed.

The solver propagates exact line constraints, uses weighted row and column
messages to prioritize guesses, and searches with two-way probing and
backtracking. If a nearly complete search stalls, it can reopen cells around
unresolved regions. Fixed work limits make the output reproducible. If search
runs out of work, the solver writes a correctly formatted best-effort grid
that may violate clues and receive zero points.

The kit's official local grader awarded **1,000,000/1,000,000** on the ten
practice puzzles using its process driver, compared with **200,000** for
line-guess 1.0.0. The solver's two practice outputs were byte-identical.

