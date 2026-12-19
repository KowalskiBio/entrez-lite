'use strict';

// Multiple sequence alignment, in the browser and through EBI's web services.
//
// The in-browser aligner is a classic progressive one: k-mer distances, a UPGMA guide
// tree, then profile-to-profile Gotoh alignment (affine gaps) from the leaves up. It is
// fine for a few dozen sequences of a few thousand residues; EBI's Clustal Omega and
// MAFFT do better on bigger or more divergent sets.

const MSA_LIMITS = { maxSeqs: 100, maxCells: 60_000_000 };

const PROT_ALPHABET = 'ARNDCQEGHILKMFPSTWYVX';
const DNA_ALPHABET = 'ACGTN';

// BLOSUM62 for ARNDCQEGHILKMFPSTWYV; X scores -1 against everything.
const BLOSUM62 = [
  [4, -1, -2, -2, 0, -1, -1, 0, -2, -1, -1, -1, -1, -2, -1, 1, 0, -3, -2, 0],
  [-1, 5, 0, -2, -3, 1, 0, -2, 0, -3, -2, 2, -1, -3, -2, -1, -1, -3, -2, -3],
  [-2, 0, 6, 1, -3, 0, 0, 0, 1, -3, -3, 0, -2, -3, -2, 1, 0, -4, -2, -3],
  [-2, -2, 1, 6, -3, 0, 2, -1, -1, -3, -4, -1, -3, -3, -1, 0, -1, -4, -3, -3],
  [0, -3, -3, -3, 9, -3, -4, -3, -3, -1, -1, -3, -1, -2, -3, -1, -1, -2, -2, -1],
  [-1, 1, 0, 0, -3, 5, 2, -2, 0, -3, -2, 1, 0, -3, -1, 0, -1, -2, -1, -2],
  [-1, 0, 0, 2, -4, 2, 5, -2, 0, -3, -3, 1, -2, -3, -1, 0, -1, -3, -2, -2],
  [0, -2, 0, -1, -3, -2, -2, 6, -2, -4, -4, -2, -3, -3, -2, 0, -2, -2, -3, -3],
  [-2, 0, 1, -1, -3, 0, 0, -2, 8, -3, -3, -1, -2, -1, -2, -1, -2, -2, 2, -3],
  [-1, -3, -3, -3, -1, -3, -3, -4, -3, 4, 2, -3, 1, 0, -3, -2, -1, -3, -1, 3],
  [-1, -2, -3, -4, -1, -2, -3, -4, -3, 2, 4, -2, 2, 0, -3, -2, -1, -2, -1, 1],
  [-1, 2, 0, -1, -3, 1, 1, -2, -1, -3, -2, 5, -1, -3, -1, 0, -1, -3, -2, -2],
  [-1, -1, -2, -3, -1, 0, -2, -3, -2, 1, 2, -1, 5, 0, -2, -1, -1, -1, -1, 1],
  [-2, -3, -3, -3, -2, -3, -3, -3, -1, 0, 0, -3, 0, 6, -4, -2, -2, 1, 3, -1],
  [-1, -2, -2, -1, -3, -1, -1, -2, -2, -3, -3, -1, -2, -4, 7, -1, -1, -4, -3, -2],
  [1, -1, 1, 0, -1, 0, 0, 0, -1, -2, -2, 0, -1, -2, -1, 4, 1, -3, -2, -2],
  [0, -1, 0, -1, -1, -1, -1, -2, -2, -1, -1, -1, -1, -2, -1, 1, 5, -2, -2, 0],
  [-3, -3, -4, -4, -2, -2, -3, -2, -2, -3, -2, -3, -1, 1, -4, -3, -2, 11, 2, -3],
  [-2, -2, -2, -3, -2, -1, -2, -3, 2, -1, -1, -2, -1, 3, -3, -2, -2, 2, 7, -1],
  [0, -3, -3, -3, -1, -2, -2, -3, -3, 3, 1, -2, 1, -1, -2, -2, 0, -3, -1, 4],
];

function scoring(type) {
  if (type === 'protein') {
    const k = PROT_ALPHABET.length;
    const m = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => (a === k - 1 || b === k - 1 ? -1 : BLOSUM62[a][b])));
    return { alphabet: PROT_ALPHABET, matrix: m, open: -11, ext: -1, unknown: k - 1 };
  }
  const k = DNA_ALPHABET.length;
  const m = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => (a === k - 1 || b === k - 1 ? 0 : a === b ? 5 : -4)));
  return { alphabet: DNA_ALPHABET, matrix: m, open: -16, ext: -2, unknown: k - 1 };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// Residue letters only; a stop codon or digits and spaces are dropped.
function cleanResidues(seq, type) {
  const s = String(seq).toUpperCase().replace(/[^A-Z]/g, '');
  return type === 'dna' ? s.replace(/U/g, 'T') : s;
}

// Distance from shared k-mers: 0 for identical content, 1 for nothing in common.
function kmerDistances(seqs, type) {
  const k = type === 'protein' ? 3 : 6;
  const sets = seqs.map((s) => {
    const set = new Set();
    for (let i = 0; i + k <= s.length; i++) set.add(s.slice(i, i + k));
    return set;
  });
  const n = seqs.length;
  const d = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let shared = 0;
      const [small, big] = sets[i].size <= sets[j].size ? [sets[i], sets[j]] : [sets[j], sets[i]];
      for (const x of small) if (big.has(x)) shared++;
      const denom = Math.max(1, small.size);
      d[i][j] = d[j][i] = 1 - shared / denom;
    }
  }
  return d;
}

// UPGMA order: [{ a, b }] where a and b are cluster ids; leaves are 0..n-1.
function guideOrder(dist) {
  const n = dist.length;
  const clusters = new Map();
  for (let i = 0; i < n; i++) clusters.set(i, 1);
  const D = new Map();
  const key = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) D.set(key(i, j), dist[i][j]);
  const steps = [];
  let next = n;
  while (clusters.size > 1) {
    let best = null;
    let bd = Infinity;
    const ids = [...clusters.keys()];
    for (let x = 0; x < ids.length; x++) {
      for (let y = x + 1; y < ids.length; y++) {
        const v = D.get(key(ids[x], ids[y]));
        if (v < bd) { bd = v; best = [ids[x], ids[y]]; }
      }
    }
    const [a, b] = best;
    const na = clusters.get(a);
    const nb = clusters.get(b);
    for (const c of ids) {
      if (c === a || c === b) continue;
      D.set(key(next, c), (D.get(key(a, c)) * na + D.get(key(b, c)) * nb) / (na + nb));
    }
    clusters.delete(a);
    clusters.delete(b);
    clusters.set(next, na + nb);
    steps.push({ a, b, id: next });
    next++;
  }
  return steps;
}

// Column residue counts over the alphabet, as fractions of the sequences in the group.
function profileOf(rows, sc) {
  const L = rows[0].length;
  const k = sc.alphabet.length;
  const index = new Int8Array(128).fill(sc.unknown);
  for (let i = 0; i < k; i++) index[sc.alphabet.charCodeAt(i)] = i;
  const freq = new Float32Array(L * k);
  const w = 1 / rows.length;
  for (const r of rows) {
    for (let c = 0; c < L; c++) {
      const ch = r.charCodeAt(c);
      if (ch === 45) continue;
      freq[c * k + (ch < 128 ? index[ch] : sc.unknown)] += w;
    }
  }
  return { L, k, freq };
}

// Align two groups of already-aligned rows. Leading and trailing gaps are free, so a
// fragment lines up with the part of a longer sequence it belongs to.
async function alignGroups(rowsA, rowsB, sc, isCancelled) {
  const pa = profileOf(rowsA, sc);
  const pb = profileOf(rowsB, sc);
  const n = pa.L;
  const m = pb.L;
  if ((n + 1) * (m + 1) > MSA_LIMITS.maxCells) throw new Error('These sequences are too long to align in the browser. Use an EBI service, or pick shorter sequences.');
  const k = pa.k;
  // sA[i][b]: how well column i of A pairs with residue b.
  const sA = new Float32Array(n * k);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < k; a++) {
      const f = pa.freq[i * k + a];
      if (!f) continue;
      for (let b = 0; b < k; b++) sA[i * k + b] += f * sc.matrix[a][b];
    }
  }
  // Sparse residue lists of B's columns.
  const bIdx = [];
  const bVal = [];
  for (let j = 0; j < m; j++) {
    const ix = [];
    const vl = [];
    for (let b = 0; b < k; b++) { const f = pb.freq[j * k + b]; if (f) { ix.push(b); vl.push(f); } }
    bIdx.push(ix);
    bVal.push(vl);
  }

  const NEG = -1e9;
  const { open, ext } = sc;
  const W = m + 1;
  const tb = new Uint8Array((n + 1) * W); // 2 bits each: predecessor state of M, X, Y
  let pM = new Float32Array(W); let pX = new Float32Array(W).fill(NEG); let pY = new Float32Array(W).fill(NEG);
  let cM = new Float32Array(W); let cX = new Float32Array(W); let cY = new Float32Array(W);
  // Row 0: free start. M = 0 means "nothing aligned yet".
  let bestScore = NEG; let bestI = 0; let bestJ = 0; let bestState = 0;
  const consider = (i, j, M, X, Y) => {
    if (M >= X && M >= Y) { if (M > bestScore) { bestScore = M; bestI = i; bestJ = j; bestState = 0; } }
    else if (X >= Y) { if (X > bestScore) { bestScore = X; bestI = i; bestJ = j; bestState = 1; } }
    else if (Y > bestScore) { bestScore = Y; bestI = i; bestJ = j; bestState = 2; }
  };
  for (let i = 1; i <= n; i++) {
    cM[0] = 0; cX[0] = NEG; cY[0] = NEG;
    const row = i * W;
    for (let j = 1; j <= m; j++) {
      let s = 0;
      const ix = bIdx[j - 1]; const vl = bVal[j - 1]; const base = (i - 1) * k;
      for (let t = 0; t < ix.length; t++) s += vl[t] * sA[base + ix[t]];
      // M: pair column i with column j.
      let pm = pM[j - 1]; let ps = 0;
      if (pX[j - 1] > pm) { pm = pX[j - 1]; ps = 1; }
      if (pY[j - 1] > pm) { pm = pY[j - 1]; ps = 2; }
      const M = pm + s;
      // X: column i of A against a gap in B.
      let x = pM[j] + open; let xs = 0;
      if (pX[j] + ext > x) { x = pX[j] + ext; xs = 1; }
      if (pY[j] + open > x) { x = pY[j] + open; xs = 2; }
      // Y: column j of B against a gap in A.
      let y = cM[j - 1] + open; let ys = 0;
      if (cY[j - 1] + ext > y) { y = cY[j - 1] + ext; ys = 1; }
      if (cX[j - 1] + open > y) { y = cX[j - 1] + open; ys = 2; }
      cM[j] = M; cX[j] = x; cY[j] = y;
      tb[row + j] = ps | (xs << 2) | (ys << 4);
      if (i === n || j === m) consider(i, j, M, x, y);
    }
    [pM, cM] = [cM, pM]; [pX, cX] = [cX, pX]; [pY, cY] = [cY, pY];
    if (i % 64 === 0) { await tick(); if (isCancelled?.()) throw new Error('Cancelled'); }
  }

  // Trace back from the best end cell; what lies beyond it is a free end gap.
  const ops = []; // 'M' both, 'X' only A, 'Y' only B, in reverse
  for (let i = n; i > bestI; i--) ops.push('X');
  for (let j = m; j > bestJ; j--) ops.push('Y');
  let i = bestI; let j = bestJ; let st = bestState;
  while (i > 0 && j > 0) {
    const code = tb[i * W + j];
    if (st === 0) { ops.push('M'); st = code & 3; i--; j--; }
    else if (st === 1) { ops.push('X'); st = (code >> 2) & 3; i--; }
    else { ops.push('Y'); st = (code >> 4) & 3; j--; }
  }
  while (i > 0) { ops.push('X'); i--; }
  while (j > 0) { ops.push('Y'); j--; }
  ops.reverse();

  const build = (rows, which) => rows.map((r) => {
    const out = [];
    let c = 0;
    for (const op of ops) {
      if (op === 'M' || op === which) out.push(r[c++]);
      else out.push('-');
    }
    return out.join('');
  });
  return [build(rowsA, 'X'), build(rowsB, 'Y')];
}

// records: [{ header, seq }]. type: 'protein' | 'dna'. Returns records with gapped seqs,
// in the input order.
async function alignSequences(records, type, { onProgress, isCancelled } = {}) {
  if (records.length < 2) throw new Error('Select at least two sequences to align.');
  if (records.length > MSA_LIMITS.maxSeqs) throw new Error(`The in-browser aligner takes up to ${MSA_LIMITS.maxSeqs} sequences; use an EBI service for more.`);
  const seqs = records.map((r) => cleanResidues(r.seq, type));
  const empty = seqs.findIndex((s) => !s.length);
  if (empty >= 0) throw new Error(`${records[empty].header.split(/\s/)[0]} has no sequence.`);
  const sc = scoring(type);
  const steps = guideOrder(kmerDistances(seqs, type));
  const groups = new Map(seqs.map((s, i) => [i, { members: [i], rows: [s] }]));
  let done = 0;
  for (const { a, b, id } of steps) {
    const A = groups.get(a); const B = groups.get(b);
    const [ra, rb] = await alignGroups(A.rows, B.rows, sc, isCancelled);
    groups.set(id, { members: [...A.members, ...B.members], rows: [...ra, ...rb] });
    groups.delete(a); groups.delete(b);
    onProgress?.(++done, steps.length);
    await tick();
    if (isCancelled?.()) throw new Error('Cancelled');
  }
  const [{ members, rows }] = groups.values();
  const out = new Array(records.length);
  members.forEach((idx, r) => { out[idx] = { header: records[idx].header, seq: rows[r] }; });
  return out;
}

// '*' fully conserved, ':' at least 80% of rows agree, '.' at least 60%.
function conservation(aligned) {
  const L = aligned[0].seq.length;
  let out = '';
  for (let c = 0; c < L; c++) {
    const counts = {};
    for (const r of aligned) counts[r.seq[c]] = (counts[r.seq[c]] || 0) + 1;
    const [ch, n] = Object.entries(counts).sort((x, y) => y[1] - x[1])[0];
    out += ch === '-' ? ' ' : n === aligned.length ? '*' : n / aligned.length >= 0.8 ? ':' : n / aligned.length >= 0.6 ? '.' : ' ';
  }
  return out;
}

// Names safe for the Clustal format: no spaces, at most 30 characters, unique.
function alignmentNames(aligned) {
  const seen = new Map();
  return aligned.map((r) => {
    let name = (r.header.split(/\s+/)[0] || 'seq').replace(/[^\w.|:-]/g, '_').slice(0, 30);
    const n = seen.get(name) || 0;
    seen.set(name, n + 1);
    return n ? `${name.slice(0, 27)}_${n + 1}` : name;
  });
}

function toClustal(aligned, width = 60) {
  const names = alignmentNames(aligned);
  const pad = Math.max(...names.map((n) => n.length)) + 2;
  const cons = conservation(aligned);
  const L = aligned[0].seq.length;
  let out = 'CLUSTAL multiple sequence alignment\n\n\n';
  for (let s = 0; s < L; s += width) {
    aligned.forEach((r, i) => { out += names[i].padEnd(pad) + r.seq.slice(s, s + width) + '\n'; });
    out += ' '.repeat(pad) + cons.slice(s, s + width) + '\n\n';
  }
  return out;
}

// --- EBI web services --------------------------------------------------------

const EBI = 'https://www.ebi.ac.uk/Tools/services/rest';
const EBI_TOOLS = { clustalo: 'Clustal Omega', mafft: 'MAFFT' };

// Sends the sequences to EBI, waits for the job, and returns the aligned records.
async function ebiAlign(tool, fasta, type, email, { onStatus, isCancelled } = {}) {
  if (!/^\S+@\S+\.\S+$/.test(email || '')) throw new Error('EBI asks for an email address with each job.');
  const body = new URLSearchParams({ email, sequence: fasta, stype: type, title: 'Entrez Lite' });
  if (tool === 'clustalo') body.set('outfmt', 'fa'); else body.set('format', 'fasta');
  const run = await fetch(`${EBI}/${tool}/run`, { method: 'POST', body });
  const jobId = (await run.text()).trim();
  if (!run.ok) throw new Error(`EBI rejected the job: ${jobId.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 200)}`);
  for (let tries = 0; tries < 200; tries++) {
    if (isCancelled?.()) throw new Error('Cancelled');
    await new Promise((r) => setTimeout(r, tries < 3 ? 2000 : 5000));
    const status = (await (await fetch(`${EBI}/${tool}/status/${jobId}`)).text()).trim();
    onStatus?.(status.toLowerCase(), jobId);
    if (status === 'FINISHED') {
      const types = await (await fetch(`${EBI}/${tool}/resulttypes/${jobId}`)).text();
      const ids = [...types.matchAll(/<identifier>([^<]+)<\/identifier>/g)].map((x) => x[1]);
      const pick = ids.find((x) => /^aln-fa/.test(x)) || ids.find((x) => /fa/.test(x)) || 'aln-fasta';
      const res = await fetch(`${EBI}/${tool}/result/${jobId}/${pick}`);
      if (!res.ok) throw new Error('EBI finished the job but the alignment could not be read.');
      return parseAlignedFasta(await res.text());
    }
    if (status !== 'RUNNING' && status !== 'QUEUED' && status !== 'PENDING') throw new Error(`EBI job ${jobId} ended with status ${status}.`);
  }
  throw new Error(`EBI job ${jobId} is still running; try again later.`);
}

function parseAlignedFasta(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('>')) out.push({ header: line.slice(1).trim(), seq: '' });
    else if (out.length) out[out.length - 1].seq += line.trim();
  }
  return out.filter((r) => r.seq);
}
