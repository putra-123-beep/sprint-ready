'use strict';

const { tokenizeCached, jaccard } = require('./text');

const round2 = (n) => Math.round(n * 100) / 100;

// Deteksi duplikat antar item backlog: Jaccard atas token
// (summary + description). Threshold default 0.45 — di atas itu dua item
// hampir pasti membicarakan hal yang sama; di bawah itu cuma topik mirip.
// Mengembalikan pasangan (a, b) + similarity + token bersama sebagai bukti.
function findDuplicates(issues, options = {}) {
  const { threshold = 0.45 } = options;
  // tokenCache (opsional, dari assessBacklog): tiap teks unik hanya
  // di-tokenize sekali selama satu pemanggilan assessBacklog.
  const docs = (issues || []).map((it) => ({
    key: it.key,
    tokens: new Set(tokenizeCached(`${it.summary || ''} ${it.description || ''}`, options.tokenCache)),
  }));
  const pairs = [];
  for (let i = 0; i < docs.length; i++) {
    for (let j = i + 1; j < docs.length; j++) {
      const similarity = jaccard(docs[i].tokens, docs[j].tokens);
      if (similarity >= threshold) {
        const shared = [...docs[i].tokens].filter((t) => docs[j].tokens.has(t));
        pairs.push({
          a: docs[i].key,
          b: docs[j].key,
          similarity: round2(similarity),
          sharedTokens: shared.slice(0, 8),
        });
      }
    }
  }
  return pairs.sort((x, y) => y.similarity - x.similarity);
}

module.exports = { findDuplicates };
