const fs = require('node:fs');
const path = require('node:path');

function parse(text) {
    const lines = text.trim().split(/\r?\n/);
    if (!/^\d+\s+\d+$/.test(lines[0].trim())) throw Error('invalid dimensions');
    const [w, h] = lines[0].trim().split(/\s+/).map(Number);
    if (w < 1 || h < 1 || w > 70 || h > 70 || lines.length !== 1 + h + w) {
        throw Error('invalid puzzle size');
    }
    const clues = lines.slice(1).map((line, i) => {
        const value = line.trim();
        if (value === '0') return [];
        if (!/^[1-9]\d*(?:[ \t]+[1-9]\d*)*$/.test(value)) throw Error('invalid clue');
        const runs = value.split(/\s+/).map(Number);
        if (runs.reduce((sum, n) => sum + n + 1, -1) > (i < h ? w : h)) {
            throw Error('clue exceeds line length');
        }
        return runs;
    });
    return { w, h, clues };
}

function solve({ w, h, clues }, limit, seed, radius = 0, mode = 0) {
    const cells = new Uint8Array(w * h); // unknown, empty, filled
    const lines = clues.map((runs, i) => {
        const ids = i < h
            ? Int32Array.from({ length: w }, (_, x) => i * w + x)
            : Int32Array.from({ length: h }, (_, y) => y * w + i - h);
        const probability = new Float64Array(ids.length);
        const offsets = [0];
        for (const run of runs) offsets.push(offsets.at(-1) + run + 1);
        const slack = ids.length - Math.max(0, offsets.at(-1) - 1);
        return { ids, runs, probability, offsets, slack, cache: new Map() };
    });
    const trail = [];
    const unknown = Uint8Array.from(lines, line => line.ids.length);
    const dirty = new Uint8Array(lines.length);
    const queue = [];
    const forward = new Float64Array(37 * 71);
    const backward = new Float64Array(forward.length);
    const end = new Int16Array(71);
    const diff = new Float64Array(71);
    const empty = new Float64Array(71);
    let work = 0;
    let best = cells.slice();
    let bestSize = 0;
    let capped = false;

    function enqueue(line) {
        if (dirty[line]) return;
        dirty[line] = 1;
        queue.push(line);
    }

    function set(id, value, source = -1) {
        cells[id] = value;
        trail.push(id);
        const row = (id / w) | 0;
        const col = h + id % w;
        unknown[row]--;
        unknown[col]--;
        if (row !== source) enqueue(row);
        if (col !== source) enqueue(col);
    }

    // Count paths through (runs placed, cells consumed). A block edge consumes
    // its following separator as well, except after the last block.
    function update(i) {
        const { ids, runs, probability, offsets, slack, cache } = lines[i];
        const n = ids.length;
        const m = runs.length;
        const stride = n + 1;
        const size = (m + 1) * stride;
        work += n;
        if (unknown[i] === 0) {
            let j = 0;
            let run = 0;
            for (let x = 0; x <= n; x++) {
                if (x < n && cells[ids[x]] === 2) run++;
                else if (run) {
                    if (runs[j++] !== run) return false;
                    run = 0;
                }
            }
            return j === m;
        }
        let key = '';
        for (let x = 0; x < n; x += 7) {
            let code = 0;
            for (let k = x; k < n && k < x + 7; k++) code = code * 3 + cells[ids[k]];
            key += String.fromCharCode(code);
        }
        const previous = cache.get(key);
        if (previous !== undefined) {
            if (previous === false) return false;
            for (let x = 0; x < n; x++) {
                const p = probability[x] = previous[x];
                if (!cells[ids[x]] && (p === 0 || p === 1)) set(ids[x], p + 1, i);
            }
            return true;
        }
        work += (m + 1) * (slack + 1);
        end[n] = n;
        for (let x = n - 1; x >= 0; x--) end[x] = cells[ids[x]] === 1 ? x : end[x + 1];
        backward.fill(0, 0, size);
        backward[size - 1] = 1;
        for (let j = m; j >= 0; j--) {
            const base = j * stride;
            const len = runs[j];
            const sep = j + 1 < m ? 1 : 0;
            for (let x = (j === m ? n - 1 : offsets[j] + slack); x >= (j === m ? Math.max(0, offsets[j] - 1) : offsets[j]); x--) {
                let count = x < n && cells[ids[x]] !== 2 ? backward[base + x + 1] : 0;
                const y = x + len;
                if (j < m && y + sep <= n && y <= end[x] && (!sep || cells[ids[y]] !== 2)) {
                    count += backward[base + stride + y + sep];
                }
                backward[base + x] = count;
            }
        }
        const total = backward[0];
        if (cache.size >= 1200) cache.clear();
        if (total === 0) {
            cache.set(key, false);
            return false;
        }
        forward.fill(0, 0, size);
        diff.fill(0, 0, stride);
        empty.fill(0, 0, stride);
        forward[0] = 1;
        for (let j = 0; j <= m; j++) {
            const base = j * stride;
            const len = runs[j];
            const sep = j + 1 < m ? 1 : 0;
            for (let x = j === m ? Math.max(0, offsets[j] - 1) : offsets[j]; x < n && (j === m || x <= offsets[j] + slack); x++) {
                const prefix = forward[base + x];
                if (!prefix) continue;
                if (cells[ids[x]] !== 2 && backward[base + x + 1]) {
                    forward[base + x + 1] += prefix;
                    empty[x] += prefix * backward[base + x + 1];
                }
                const y = x + len;
                const dest = base + stride + y + sep;
                if (j < m && y + sep <= n && y <= end[x] && (!sep || cells[ids[y]] !== 2) && backward[dest]) {
                    forward[dest] += prefix;
                    const count = prefix * backward[dest];
                    // Difference array tracks support using integer edge counts,
                    // so floating-point cancellation cannot erase rare placements.
                    diff[x]++;
                    diff[y]--;
                    if (sep) empty[y] += count;
                }
            }
        }
        const result = new Float64Array(n);
        let occupied = 0;
        for (let x = 0; x < n; x++) {
            occupied += diff[x];
            probability[x] = result[x] = !occupied ? 0 : !empty[x] ? 1 : Math.max(1e-12, Math.min(1 - 1e-12, 1 - empty[x] / total));
            if (!cells[ids[x]]) {
                if (!occupied) set(ids[x], 1, i);
                else if (empty[x] === 0) set(ids[x], 2, i);
            }
        }
        cache.set(key, result);
        return true;
    }

    function propagate() {
        for (let read = 0; read < queue.length; read++) {
            if (work >= limit) {
                capped = true;
                return false;
            }
            const i = queue[read];
            dirty[i] = 0;
            if (!update(i)) return false;
        }
        queue.length = 0;
        return true;
    }

    function restore(mark) {
        while (trail.length > mark) {
            const id = trail.pop();
            cells[id] = 0;
            unknown[(id / w) | 0]++;
            unknown[h + id % w]++;
        }
        queue.length = 0;
        dirty.fill(0);
    }

    const first = new Uint8Array(cells.length);
    const messages = lines.map(({ ids }) => new Float64Array(ids.length).fill(0.5));
    const zero = new Float64Array(71);
    const one = new Float64Array(71);
    const products = new Float64Array(71);
    const startMass = new Float64Array(71);
    const stopMass = new Float64Array(71);

    // Exchange soft row/column evidence. These weighted counts rank guesses only;
    // all deductions still come from the exact propagator or from failed probes.
    function beliefs(rounds) {
        for (let t = 0; t < rounds && work < limit; t++) {
            for (let i = 0; i < lines.length; i++) {
                if (unknown[i] === 0) continue;
                const { ids, runs, offsets, slack } = lines[i];
                const n = ids.length;
                const m = runs.length;
                const stride = n + 1;
                const size = (m + 1) * stride;
                work += 2 * (m + 1) * (slack + 1) + n;
                products[0] = 1;
                for (let x = 0; x < n; x++) {
                    const incoming = i < h ? messages[h + x][i] : messages[x][i - h];
                    const p = Math.min(0.94, Math.max(0.06, incoming));
                    one[x] = cells[ids[x]] ? 1 : p;
                    zero[x] = cells[ids[x]] ? 1 : 1 - p;
                    products[x + 1] = products[x] * one[x];
                }
                end[n] = n;
                for (let x = n - 1; x >= 0; x--) end[x] = cells[ids[x]] === 1 ? x : end[x + 1];
                backward.fill(0, 0, size);
                backward[size - 1] = 1;
                for (let j = m; j >= 0; j--) {
                    const base = j * stride;
                    const sep = j + 1 < m ? 1 : 0;
                    const lo = j === m ? Math.max(0, offsets[j] - 1) : offsets[j];
                    const hi = j === m ? n - 1 : offsets[j] + slack;
                    for (let x = hi; x >= lo; x--) {
                        let count = x < n && cells[ids[x]] !== 2 ? zero[x] * backward[base + x + 1] : 0;
                        const y = x + runs[j];
                        if (j < m && y + sep <= n && y <= end[x] && (!sep || cells[ids[y]] !== 2)) {
                            count += backward[base + stride + y + sep] *
                                (products[y] / products[x]) * (sep ? zero[y] : 1);
                        }
                        backward[base + x] = count;
                    }
                }
                if (!backward[0]) continue;
                forward.fill(0, 0, size);
                startMass.fill(0, 0, stride);
                stopMass.fill(0, 0, stride);
                forward[0] = 1;
                for (let j = 0; j < m; j++) {
                    const base = j * stride;
                    const sep = j + 1 < m ? 1 : 0;
                    for (let x = offsets[j]; x <= offsets[j] + slack; x++) {
                        const prefix = forward[base + x];
                        if (!prefix) continue;
                        if (x < n && cells[ids[x]] !== 2) forward[base + x + 1] += prefix * zero[x];
                        const y = x + runs[j];
                        if (y + sep <= n && y <= end[x] && (!sep || cells[ids[y]] !== 2)) {
                            const dest = base + stride + y + sep;
                            const value = prefix * (products[y] / products[x]) * (sep ? zero[y] : 1);
                            forward[dest] += value;
                            const mass = value * backward[dest];
                            startMass[x] += mass;
                            stopMass[y] += mass;
                        }
                    }
                }
                let filled = 0;
                const total = backward[0];
                for (let x = 0; x < n; x++) {
                    filled += startMass[x] - stopMass[x];
                    if (cells[ids[x]]) continue;
                    const a = Math.max(0, filled) / one[x];
                    const b = Math.max(0, total - filled) / zero[x];
                    const probability = Math.min(0.995, Math.max(0.005, a / (a + b)));
                    const damping = mode === 1 ? 0.38 : 0.55;
                    messages[i][x] = damping * probability + (mode === 1 ? 0.62 : 0.45) * messages[i][x];
                }
            }
        }
    }
    let picks = 0;
    function pick() {
        // v1b: belief propagation with far fewer rounds (first 12/16, then 2).
        // Full rounds (36/48) cost 72% of wall time; the probing in pick()
        // compensates for noisier rankings.
        if (mode === 1) beliefs(picks++ === 0 ? 16 : 2);
        else if (picks++ % 3 === 0) beliefs(picks === 1 ? 12 : 2);
        // Top-K selection without allocating one object per unknown cell and
        // without a full sort. Insertion keeps equal scores in scan order,
        // the same order a stable sort by score would give.
        const K = 12;
        const topId = new Int32Array(K);
        const topScore = new Float64Array(K);
        const topValue = new Uint8Array(K);
        let topN = 0;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const id = y * w + x;
                if (cells[id]) continue;
                const a = mode === 2 ? lines[y].probability[x] : messages[y][x];
                const b = mode === 2 ? lines[h + x].probability[y] : messages[h + x][y];
                const score = Math.abs(a + b - 1) + 0.35 * Math.abs(a - b);
                const value = a + b >= 1 ? 2 : 1;
                if (topN < K) {
                    let j = topN++;
                    while (j > 0 && topScore[j - 1] < score) {
                        topId[j] = topId[j - 1]; topScore[j] = topScore[j - 1]; topValue[j] = topValue[j - 1];
                        j--;
                    }
                    topId[j] = id; topScore[j] = score; topValue[j] = value;
                } else if (score > topScore[K - 1]) {
                    let j = K - 1;
                    while (j > 0 && topScore[j - 1] < score) {
                        topId[j] = topId[j - 1]; topScore[j] = topScore[j - 1]; topValue[j] = topValue[j - 1];
                        j--;
                    }
                    topId[j] = id; topScore[j] = score; topValue[j] = value;
                }
            }
        }
        work += cells.length * 3;
        const mark = trail.length;
        let choice = { id: topId[0], score: topScore[0], value: topValue[0] };
        let impact = -1;
        const count = Math.min(topN, mark < cells.length * 0.8 ? 12 : 8);
        for (let i = 0; i < count && !capped; i++) {
            const id = topId[i];
            const value = topValue[i];
            set(id, value);
            const ok = propagate();
            if (!ok) {
                restore(mark);
                return { id, value: 3 - value, forced: true };
            }
            const steps = trail.length - mark;
            first.fill(0);
            for (let k = mark; k < trail.length; k++) first[trail[k]] = cells[trail[k]];
            restore(mark);
            set(id, 3 - value);
            const other = propagate();
            if (!other) {
                restore(mark);
                return { id, value, forced: true };
            }
            const shared = [];
            for (let k = mark; k < trail.length; k++) {
                const cell = trail[k];
                if (first[cell] === cells[cell]) shared.push([cell, cells[cell]]);
            }
            const quality = topScore[i] + 0.015 * Math.log1p(Math.min(steps, trail.length - mark));
            restore(mark);
            if (shared.length) {
                for (const [cell, state] of shared) set(cell, state);
                return { id: -1, forced: true };
            }
            if (quality > impact) {
                impact = quality;
                choice = { id: topId[i], score: topScore[i], value: topValue[i] };
            }
        }
        return choice;
    }

    // Iterative depth-first search avoids call stack limits; the trail is the undo log.
    const branches = [];
    // Temporarily reopen a neighborhood around the unknown cells of a near-complete grid.
    if (seed) {
        const distance = new Uint16Array(cells.length).fill(255);
        const frontier = [];
        for (let id = 0; id < seed.length; id++) {
            if (!seed[id]) {
                distance[id] = 0;
                frontier.push(id);
            }
        }
        for (let i = 0; i < frontier.length; i++) {
            const id = frontier[i];
            if (distance[id] >= radius) continue;
            const adjacent = [];
            if (id % w > 0) adjacent.push(id - 1);
            if (id % w < w - 1) adjacent.push(id + 1);
            if (id >= w) adjacent.push(id - w);
            if (id + w < cells.length) adjacent.push(id + w);
            for (const next of adjacent) {
                if (distance[next] !== 255) continue;
                distance[next] = distance[id] + 1;
                frontier.push(next);
            }
        }
        for (let id = 0; id < cells.length; id++) {
            if (seed[id] && distance[id] > radius) set(id, seed[id]);
        }
    }
    for (let i = 0; i < lines.length; i++) enqueue(i);
    while (!capped) {
        if (propagate()) {
            if (trail.length > bestSize) {
                bestSize = trail.length;
                best = cells.slice();
            }
            if (trail.length === cells.length) return { grid: cells, solved: true, work };
            const { id, value, forced } = pick();
            if (capped) break;
            if (!forced) branches.push({ id, value, mark: trail.length });
            if (id >= 0) set(id, value);
            continue;
        }
        if (capped || branches.length === 0) break;
        let branch = branches.pop();
        while (branch && branch.value === 0) branch = branches.pop();
        if (!branch) break;
        restore(branch.mark);
        set(branch.id, 3 - branch.value);
        branch.value = 0;
        branches.push(branch);
    }
    return { grid: best, solved: false, work };
}

function verified(grid, { w, h, clues }) {
    return clues.every((runs, i) => {
        const row = i < h;
        let length = 0;
        let j = 0;
        const n = row ? w : h;
        for (let x = 0; x <= n; x++) {
            if (x < n && grid[row ? i * w + x : x * w + i - h] === 2) length++;
            else if (length) {
                if (runs[j++] !== length) return false;
                length = 0;
            }
        }
        return j === runs.length;
    });
}

function render(grid, { w, h }) {
    let result = '';
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) result += grid[y * w + x] === 2 ? '#' : '.';
        result += '\n';
    }
    return result;
}

function countKnown(grid) {
    let count = 0;
    for (const value of grid) count += value !== 0;
    return count;
}

function solvePuzzle(puzzle, shared = { remaining: 500_000_000 }) {
    const { w, h, clues } = puzzle;
    const area = w * h;
    const filled = clues.slice(0, h).reduce(
        (sum, runs) => sum + runs.reduce((total, run) => total + run, 0), 0);
    const sparse = filled < area / 4;
    const large = area > 2500;
    // v2: total work budget recalibrated to wall time. Measured on this machine
    // the solver runs at ~13-16M work units per CPU-second on hard puzzles, so
    // 500M units worst-case is ~35s of CPU, safely inside the 60s wall budget.
    // (GPT's 1.35B could exceed 60s of CPU on a hard set and time out = 0.)
    const budget = Math.max(0, Math.min(large ? 200_000_000 : 50_000_000, shared.remaining - (shared.reserved ?? 0)));
    let spent = 0;
    let result;

    function attempt(problem, cap, seed, radius, mode, transposed = false) {
        if (spent >= budget && result) return;
        const candidate = solve(problem, Math.min(cap, budget - spent), seed, radius, mode);
        spent += candidate.work;
        if (transposed) {
            const original = new Uint8Array(area);
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) original[y * w + x] = candidate.grid[x * h + y];
            }
            candidate.grid = original;
        }
        if (candidate.solved || !result || countKnown(candidate.grid) > countKnown(result.grid)) {
            result = candidate;
        }
    }

    function repair() {
        if (result.solved || countKnown(result.grid) < area * 0.85) return;
        const seed = result.grid;
        for (const radius of [2, 4, 7, 11, 18]) {
            attempt(puzzle, 5_000_000, seed, radius, 0);
            if (result.solved) return;
        }
    }

    attempt(puzzle, large ? 95_000_000 : area > 900 ? 26_000_000 : 4_000_000, undefined, 0, sparse ? 2 : 0);
    if (!result.solved && area > 900) {
        repair();
        if (!result.solved) {
            const transposed = { w: h, h: w, clues: clues.slice(h).concat(clues.slice(0, h)) };
            attempt(transposed, large ? 65_000_000 : 15_000_000, undefined, 0, sparse ? 1 : 0, true);
            repair();
        }
        if (!result.solved) {
            attempt(puzzle, budget - spent, undefined, 0, 1);
        }
    }
    shared.remaining -= spent;
    return result;
}

function main(input, output) {
    const instances = [];
    const ids = fs.readdirSync(input).filter(id => /^i\d{3}$/.test(id)).sort();
    for (const id of ids) {
        try {
            const puzzle = parse(fs.readFileSync(path.join(input, id, 'puzzle.txt'), 'utf8'));
            const area = puzzle.w * puzzle.h;
            const reserve = area <= 900 ? 4_000_000 : area <= 2500 ? 26_000_000 : 90_000_000;
            instances.push({ id, puzzle, reserve });
        } catch (error) {
            console.error(id + ': ' + error.message);
        }
    }
    const shared = {
        remaining: 500_000_000,
        reserved: instances.reduce((sum, entry) => sum + entry.reserve, 0),
    };
    for (const { id, puzzle, reserve } of instances) {
        shared.reserved -= reserve;
        try {
            const { grid, solved } = solvePuzzle(puzzle, shared);
            if (!solved || !verified(grid, puzzle)) console.error(id + ': no verified solution');
            const directory = path.join(output, id);
            fs.mkdirSync(directory, { recursive: true });
            fs.writeFileSync(path.join(directory, 'solution.txt'), render(grid, puzzle));
        } catch (error) {
            console.error(id + ': ' + error.message);
        }
    }
}

if (require.main === module) main(process.argv[2] ?? process.env.MAKEFUN_INPUT_DIR ?? '/input', process.argv[3] ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
module.exports = { parse, solve, solvePuzzle, verified, render };

