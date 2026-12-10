'use strict';

// Tokenisasi ringan untuk kemiripan teks: lowercase, buang tanda baca,
// buang stopword umum. Murni, tanpa dependensi.
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with',
  'by', 'is', 'are', 'was', 'were', 'it', 'its', 'as', 'at', 'from', 'into',
  'user', 'users',
]);

function tokenize(text) {
  if (!text) return [];
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, ' ')
    .split(/[\s-]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

// Jaccard: |A ∩ B| / |A ∪ B|. 0 kalau kedua himpunan kosong.
function jaccard(a, b) {
  const setA = a instanceof Set ? a : new Set(a);
  const setB = b instanceof Set ? b : new Set(b);
  if (setA.size === 0 && setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  return inter / (setA.size + setB.size - inter);
}

function textSimilarity(a, b) {
  return jaccard(tokenize(a), tokenize(b));
}

// Tokenisasi dengan cache per pemanggilan (Map teks -> array token).
// assessBacklog menilai ratusan item backlog terhadap ratusan issue
// selesai: tanpa cache, teks yang sama di-tokenize sekali per pasangan
// target×done (500×500 = 250 ribu tokenisasi untuk teks yang sama
// berulang-ulang) — itu yang membuat loop estimasi ~2,5 detik. Dengan
// cache, tiap teks unik hanya di-tokenize sekali (~1000 teks unik).
// Cache dilewatkan lewat options (lihat engine/index.js), hidup hanya
// selama satu pemanggilan assessBacklog — tidak ada state global, dan
// fungsi tetap murni: input sama -> output sama. Array token yang
// di-cache tidak boleh dimutasi pemanggil (jaccard/findDuplicates
// selalu menyalinnya ke Set baru).
function tokenizeCached(text, cache) {
  if (!cache) return tokenize(text);
  const key = String(text || '');
  let tokens = cache.get(key);
  if (!tokens) {
    tokens = tokenize(key);
    cache.set(key, tokens);
  }
  return tokens;
}

module.exports = { tokenize, tokenizeCached, jaccard, textSimilarity };
