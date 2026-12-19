'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'js', 'msa.js'), 'utf8');
const ctx = vm.createContext({ setTimeout: (fn) => queueMicrotask(fn), URLSearchParams, console });
const m = vm.runInContext(`${SOURCE}\n;({ alignSequences, conservation, toClustal, scoring, parseAlignedFasta })`, ctx);
const plain = (v) => structuredClone(v);

test('BLOSUM62 is symmetric', () => {
  const { matrix } = m.scoring('protein');
  for (let a = 0; a < 20; a++) for (let b = 0; b < 20; b++) assert.equal(matrix[a][b], matrix[b][a]);
});

test('proteins line up, an insertion becomes a gap, a fragment is not penalised for its ends', async () => {
  const base = 'MKTAYIAKQRQISFVKSHFSRQLEERLGLIEVQ';
  const out = plain(await m.alignSequences([
    { header: 'a', seq: base },
    { header: 'b', seq: base.replace('SFVK', 'SFAVK') },
    { header: 'c', seq: 'TAYIAKQRQISFVKSHFSRQLEE' },
  ], 'protein'));
  assert.equal(new Set(out.map((r) => r.seq.length)).size, 1);
  assert.deepEqual(out.map((r) => r.header), ['a', 'b', 'c']);
  assert.equal(out[0].seq.replace(/-/g, ''), base);
  assert.equal(out[2].seq.replace(/-/g, ''), 'TAYIAKQRQISFVKSHFSRQLEE');
  assert.match(out[2].seq, /^--TAYIAK/);
  assert.match(out[0].seq, /SF-VK/);
});

test('nucleotides align too, with U read as T', async () => {
  const out = plain(await m.alignSequences([
    { header: 'x', seq: 'ATGAAACCCGGGTTTAAATAG' },
    { header: 'y', seq: 'AUGAAACCGGGUUUAAAUAG' },
  ], 'dna'));
  assert.equal(out[0].seq.length, out[1].seq.length);
  assert.equal(out[1].seq.replace(/-/g, ''), 'ATGAAACCGGGTTTAAATAG');
});

test('fewer than two sequences, or an empty one, is refused', async () => {
  await assert.rejects(m.alignSequences([{ header: 'a', seq: 'MK' }], 'protein'), /at least two/);
  await assert.rejects(m.alignSequences([{ header: 'a', seq: 'MK' }, { header: 'b', seq: '123' }], 'protein'), /no sequence/);
});

test('Clustal output has names, blocks and a conservation line', async () => {
  const out = await m.alignSequences([{ header: 'a one', seq: 'MKTAYIAK' }, { header: 'b', seq: 'MKTAYIAK' }], 'protein');
  const text = m.toClustal(plain(out));
  assert.match(text, /^CLUSTAL/);
  assert.match(text, /a +MKTAYIAK/);
  assert.match(text, /\*{8}/);
});

test('aligned FASTA from EBI is parsed', () => {
  assert.deepEqual(plain(m.parseAlignedFasta('>a x\nMK-T\nAA\n>b\nMKQTAA\n')), [{ header: 'a x', seq: 'MK-TAA' }, { header: 'b', seq: 'MKQTAA' }]);
});

test('thirty sequences of 800 residues align in reasonable time', async () => {
  const rnd = (n) => Array.from({ length: n }, () => 'ACDEFGHIKLMNPQRSTVWY'[Math.floor(Math.random() * 20)]).join('');
  const base = rnd(800);
  const seqs = Array.from({ length: 30 }, (_, i) => ({ header: `s${i}`, seq: base.split('').map((c) => (Math.random() < 0.15 ? 'A' : c)).join('') }));
  const t = Date.now();
  const out = plain(await m.alignSequences(seqs, 'protein'));
  assert.ok(Date.now() - t < 20000);
  assert.equal(new Set(out.map((r) => r.seq.length)).size, 1);
});
