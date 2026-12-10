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

module.exports = { tokenize, jaccard, textSimilarity };
