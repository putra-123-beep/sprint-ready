'use strict';

// Sanity-check deteksi duplikat (engine).
// Di uji E2E ronde 3 (10 Des 2026), project page PLAT menampilkan
// "8667 duplicate pair(s)" untuk 500 item backlog. Angka sebesar itu
// terlihat mencurigakan, jadi test ini menegaskan penghitungannya benar:
// tiap pasangan tak-berurutan dihitung TEPAT SATU KALI (loop i < j —
// tanpa pasangan-dengan-diri-sendiri, tanpa hitung dua arah), dan
// pasangan hanya terbentuk kalau kemiripan teksnya memang di atas
// threshold. Kalau 8.667 itu legitimate, penyebabnya adalah data demo
// yang sangat repetitif (template yang sama berulang-ulang), bukan bug
// penghitungan — dan test kedua di bawah membuktikan pola itu: 20 item
// nyaris identik menghasilkan tepat C(20,2) = 190 pasangan.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { findDuplicates } = require('../src/engine/duplicates');
const { textSimilarity } = require('../src/engine/text');

function issue(key, summary, description = '') {
  return { key, summary, description };
}

describe('findDuplicates: pasangan dihitung tepat satu kali', () => {
  it('20 item nyaris identik -> tepat C(20,2) = 190 pasangan, tanpa self-pair', () => {
    const items = Array.from({ length: 20 }, (_, i) =>
      issue(`PLAT-${i}`, `Update platform documentation page ${i}`, 'Platform documentation update for the platform service.'));
    const pairs = findDuplicates(items);
    assert.equal(pairs.length, 190);
    const seen = new Set();
    for (const p of pairs) {
      assert.notEqual(p.a, p.b, 'self-pair tidak boleh ada');
      const k = [p.a, p.b].sort().join('|');
      assert.ok(!seen.has(k), `pasangan ${k} terhitung dua kali`);
      seen.add(k);
      assert.ok(p.similarity >= 0.45 && p.similarity <= 1);
    }
    assert.equal(seen.size, 190);
  });

  it('item yang sama persis -> similarity 1.0, satu pasangan', () => {
    const pairs = findDuplicates([
      issue('A-1', 'Fix login flow', 'Users cannot log in.'),
      issue('A-2', 'Fix login flow', 'Users cannot log in.'),
    ]);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].similarity, 1);
  });

  it('item yang hanya berbagi kata generik -> 0 pasangan (bukan duplikat)', () => {
    // Setelah stopword dibuang, tokennya {update, system} vs
    // {update, platform} vs {fix, system}: Jaccard 1/3 = 0,33 < 0,45.
    const pairs = findDuplicates([
      issue('B-1', 'Update the system'),
      issue('B-2', 'Update the platform'),
      issue('B-3', 'Fix the system'),
    ]);
    assert.equal(pairs.length, 0);
  });

  it('daftar kosong / satu item -> 0 pasangan', () => {
    assert.deepEqual(findDuplicates([]), []);
    assert.deepEqual(findDuplicates([issue('C-1', 'Do a thing')]), []);
  });

  it('threshold dihormati: kemiripan di bawah 0,45 tidak jadi pasangan', () => {
    const a = 'Add dark mode to settings page';
    const b = 'Add dark mode to profile page';
    // Token: {add, dark, mode, settings, page} vs {add, dark, mode,
    // profile, page} -> Jaccard 4/6 = 0,67 -> pasangan.
    assert.ok(textSimilarity(a, b) > 0.45);
    assert.equal(findDuplicates([issue('D-1', a), issue('D-2', b)]).length, 1);
    const c = 'Rewrite search index builder from scratch';
    // vs a: token bersama cuma {add? tidak} -> Jaccard rendah.
    assert.ok(textSimilarity(a, c) < 0.45);
    assert.equal(findDuplicates([issue('D-1', a), issue('D-3', c)]).length, 0);
  });
});
