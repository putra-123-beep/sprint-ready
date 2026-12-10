'use strict';

// Unit test engine Sprint Ready — node:test stdlib saja, tanpa dependency baru.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  tokenize,
  jaccard,
  textSimilarity,
  scoreReadiness,
  suggestEstimate,
  median,
  findDuplicates,
  classifyStale,
  findStale,
  checkDependencies,
  proposeSprint,
  velocityFromHistory,
  assessBacklog,
} = require('../src/engine');

const fixture = require('./fixtures/demo-issues.json');

const NOW = fixture.now;
const done = fixture.issues.filter((i) => i.status === 'Done');
const backlog = fixture.issues.filter((i) => i.status !== 'Done');
const byKey = (key) => fixture.issues.find((i) => i.key === key);

describe('text / similarity', () => {
  it('tokenize: lowercase, buang tanda baca & stopword', () => {
    assert.deepEqual(tokenize('The Quick, brown Fox!'), ['quick', 'brown', 'fox']);
    assert.deepEqual(tokenize(''), []);
    assert.deepEqual(tokenize(null), []);
  });

  it('jaccard: identik = 1, disjoint = 0, sebagian = 0.5', () => {
    assert.equal(jaccard(['a', 'b'], ['a', 'b']), 1);
    assert.equal(jaccard(['a'], ['b']), 0);
    assert.equal(jaccard(['a', 'b'], ['b', 'c']), 1 / 3);
    assert.equal(jaccard([], []), 0);
  });

  it('textSimilarity: kalimat hampir sama tinggi, tidak terkait rendah', () => {
    assert.ok(textSimilarity('Fix login redirect loop on mobile', 'Fix login redirect loop on iOS') > 0.6);
    assert.ok(textSimilarity('Add password reset via email', 'Rewrite search index builder') < 0.1);
  });
});

describe('estimate (saran story point dari riwayat)', () => {
  it('SR-7 (reset via SMS) -> 5 poin, 7 hari, bukti SR-1 (sim 0.72), medium', () => {
    const r = suggestEstimate(byKey('SR-7'), done);
    assert.equal(r.suggestedPoints, 5);
    assert.equal(r.suggestedCycleDays, 7);
    assert.equal(r.confidence, 'medium');
    assert.equal(r.evidence.length, 1);
    assert.equal(r.evidence[0].key, 'SR-1');
    assert.equal(r.evidence[0].similarity, 0.72);
    assert.equal(r.evidence[0].storyPoints, 5);
  });

  it('SR-19 (2FA) -> 5 poin, 8 hari, 2 bukti (SR-1, SR-2), medium', () => {
    const r = suggestEstimate(byKey('SR-19'), done);
    assert.equal(r.suggestedPoints, 5);
    assert.equal(r.suggestedCycleDays, 8);
    assert.equal(r.confidence, 'medium');
    assert.deepEqual(r.evidence.map((e) => e.key), ['SR-1', 'SR-2']);
    assert.equal(r.pointsSpread, 0);
  });

  it('SR-18 (topik unik) -> null, confidence none, tidak ngarang angka', () => {
    const r = suggestEstimate(byKey('SR-18'), done);
    assert.equal(r.suggestedPoints, null);
    assert.equal(r.suggestedCycleDays, null);
    assert.equal(r.confidence, 'none');
    assert.deepEqual(r.evidence, []);
    assert.match(r.reason, /No similar completed issues/);
  });

  // Aturan lama "Done tanpa tanggal resolved diabaikan" DIBATALKAN
  // (temuan 1, 10 Des 2026): di simplified workflow, Done sering tetap
  // ber-Resolution "Unresolved" sehingga resolutiondate null — menolaknya
  // mematikan estimasi. Yang tetap diabaikan: tanpa story point.
  // SR-98 (tanpa resolved, tapi Done + ber-poin) kini dipakai dengan
  // cycle dari updated (cycleApproximate: true).
  it('abaikan issue Done tanpa story point; Done tanpa tanggal resolved tetap dipakai', () => {
    const extra = [
      { ...byKey('SR-1'), key: 'SR-99', storyPoints: null },
      { ...byKey('SR-1'), key: 'SR-98', resolved: null },
    ];
    const r = suggestEstimate(byKey('SR-7'), [...done, ...extra]);
    assert.equal(r.evidence.length, 2);
    assert.deepEqual(r.evidence.map((e) => e.key), ['SR-1', 'SR-98']);
    assert.equal(r.evidence[0].cycleApproximate, false);
    assert.equal(r.evidence[1].cycleApproximate, true);
    assert.equal(r.evidence[1].cycleDays, 7);
  });

  it('median: ganjil ambil tengah, genap rata-rata dua tengah', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([7, 9]), 8);
    assert.equal(median([5]), 5);
    assert.equal(median([]), null);
  });
});

describe('readiness scoring', () => {
  it('SR-17 siap penuh -> 100, band ready', () => {
    const r = scoreReadiness(byKey('SR-17'), { ageDays: 1, blockedBy: [], duplicateOf: [] });
    assert.equal(r.score, 100);
    assert.equal(r.band, 'ready');
    assert.ok(r.checks.every((c) => c.passed));
  });

  it('SR-8 tanpa AC & tanpa estimasi -> 45, band not-ready', () => {
    const r = scoreReadiness(byKey('SR-8'), { ageDays: 1, blockedBy: [], duplicateOf: [] });
    assert.equal(r.score, 45);
    assert.equal(r.band, 'not-ready');
    const failed = r.checks.filter((c) => !c.passed).map((c) => c.id);
    assert.deepEqual(failed, ['acceptance-criteria', 'estimate']);
  });

  it('SR-14 basi + tanpa AC + tanpa estimasi -> 35', () => {
    const r = scoreReadiness(byKey('SR-14'), { ageDays: 100, blockedBy: [], duplicateOf: [] });
    assert.equal(r.score, 35);
    assert.equal(r.band, 'not-ready');
    const fresh = r.checks.find((c) => c.id === 'fresh');
    assert.equal(fresh.reason, 'Last updated 100 days ago');
  });

  it('SR-15 diblokir -> cek no-blocker gagal, alasan menyebut SR-8', () => {
    const r = scoreReadiness(byKey('SR-15'), { ageDays: 3, blockedBy: [{ key: 'SR-8' }], duplicateOf: [] });
    assert.equal(r.score, 80);
    const blocker = r.checks.find((c) => c.id === 'no-blocker');
    assert.equal(blocker.passed, false);
    assert.match(blocker.reason, /SR-8/);
  });

  it('SR-10 duplikat -> cek not-duplicate gagal, alasan menyebut SR-9', () => {
    const r = scoreReadiness(byKey('SR-10'), { ageDays: 1, blockedBy: [], duplicateOf: [{ key: 'SR-9', similarity: 0.82 }] });
    assert.equal(r.score, 55);
    const dup = r.checks.find((c) => c.id === 'not-duplicate');
    assert.equal(dup.passed, false);
    assert.match(dup.reason, /SR-9/);
  });
});

describe('duplicate detection', () => {
  it('fixture: tepat 2 pasangan duplikat, similarity > 0.7', () => {
    const pairs = findDuplicates(backlog);
    assert.equal(pairs.length, 2);
    assert.deepEqual(pairs.map((p) => [p.a, p.b]), [['SR-9', 'SR-10'], ['SR-12', 'SR-13']]);
    assert.equal(pairs[0].similarity, 0.8);
    assert.equal(pairs[1].similarity, 0.8);
    assert.ok(pairs[0].sharedTokens.includes('safari'));
  });

  it('threshold 0.9 -> tidak ada pasangan', () => {
    assert.deepEqual(findDuplicates(backlog, { threshold: 0.9 }), []);
  });

  it('daftar kosong -> []', () => {
    assert.deepEqual(findDuplicates([]), []);
  });
});

describe('stale detection', () => {
  it('band 30/60/90 hari dari fixture', () => {
    assert.deepEqual(classifyStale(byKey('SR-14'), NOW), { ageDays: 100, band: 'critical' });
    assert.deepEqual(classifyStale(byKey('SR-20'), NOW), { ageDays: 66, band: 'stale' });
    assert.deepEqual(classifyStale(byKey('SR-11'), NOW), { ageDays: 35, band: 'aging' });
    assert.deepEqual(classifyStale(byKey('SR-17'), NOW), { ageDays: 1, band: 'fresh' });
  });

  it('findStale: hanya SR-14 & SR-20, urut tertua dulu', () => {
    assert.deepEqual(findStale(backlog, NOW).map((x) => x.key), ['SR-14', 'SR-20']);
  });

  it('tanpa tanggal updated -> band unknown, ageDays null', () => {
    assert.deepEqual(classifyStale({ key: 'X-1' }, NOW), { ageDays: null, band: 'unknown' });
  });
});

describe('dependency / blocker check', () => {
  it('SR-15 diblokir SR-8 (satu proyek, belum selesai)', () => {
    const d = checkDependencies(byKey('SR-15'), fixture.issues);
    assert.equal(d.isBlocked, true);
    assert.equal(d.crossProject, false);
    assert.deepEqual(d.blockedBy.map((b) => b.key), ['SR-8']);
    assert.equal(d.blockedBy[0].status, 'To Do');
  });

  it('SR-16 diblokir HR-42 (lintas proyek, key tidak ada di daftar)', () => {
    const d = checkDependencies(byKey('SR-16'), fixture.issues);
    assert.equal(d.isBlocked, true);
    assert.equal(d.crossProject, true);
    assert.equal(d.blockedBy[0].exists, false);
    assert.equal(d.blockedBy[0].status, null);
  });

  it('SR-17 tidak diblokir', () => {
    const d = checkDependencies(byKey('SR-17'), fixture.issues);
    assert.equal(d.isBlocked, false);
    assert.deepEqual(d.blockedBy, []);
  });

  it('blocker yang sudah Done tidak menghalangi', () => {
    const issue = { ...byKey('SR-15'), links: [{ type: 'blocked by', key: 'SR-1' }] };
    const d = checkDependencies(issue, fixture.issues);
    assert.equal(d.isBlocked, false);
  });
});

describe('sprint plan', () => {
  const assessed = () => assessBacklog(backlog, done, NOW);

  it('velocityHistory [21,18,24] -> kapasitas 21 (median); rencana 20 poin', () => {
    assert.equal(velocityFromHistory([21, 18, 24]), 21);
    const plan = proposeSprint(assessed(), { velocityHistory: fixture.velocityHistory });
    assert.equal(plan.capacity, 21);
    assert.equal(plan.totalPoints, 20);
    assert.deepEqual(plan.planned.map((p) => p.key), ['SR-9', 'SR-12', 'SR-17', 'SR-11', 'SR-20']);
    assert.ok(plan.deferred.find((d) => d.key === 'SR-15' && /Blocked by SR-8/.test(d.reason)));
    assert.ok(plan.deferred.find((d) => d.key === 'SR-7' && /No story point/.test(d.reason)));
    assert.ok(plan.deferred.find((d) => d.key === 'SR-10' && /duplicate/.test(d.reason)));
  });

  it('kapasitas 0 -> tidak ada yang masuk sprint', () => {
    const plan = proposeSprint(assessed(), { capacity: 0 });
    assert.deepEqual(plan.planned, []);
    assert.equal(plan.totalPoints, 0);
    assert.equal(plan.deferred.length, backlog.length);
  });

  it('tanpa velocity & tanpa kapasitas -> capacity null, semua deferred', () => {
    const plan = proposeSprint(assessed(), {});
    assert.equal(plan.capacity, null);
    assert.deepEqual(plan.planned, []);
    assert.ok(plan.deferred.every((d) => /No capacity/.test(d.reason)));
  });

  it('backlog kosong -> rencana kosong, bukan error', () => {
    const plan = proposeSprint([], { capacity: 10 });
    assert.deepEqual(plan, { planned: [], totalPoints: 0, capacity: 10, velocityUsed: null, deferred: [] });
  });
});

describe('assessBacklog (end-to-end engine)', () => {
  it('14 item backlog dinilai lengkap: readiness + estimasi + stale + dependency', () => {
    const results = assessBacklog(backlog, done, NOW);
    assert.equal(results.length, 14);
    const sr7 = results.find((r) => r.key === 'SR-7');
    assert.equal(sr7.readiness.score, 75);
    assert.equal(sr7.readiness.band, 'almost-ready');
    assert.equal(sr7.estimate.suggestedPoints, 5);
    const sr9 = results.find((r) => r.key === 'SR-9');
    assert.equal(sr9.readiness.score, 100);
    const sr10 = results.find((r) => r.key === 'SR-10');
    assert.deepEqual(sr10.duplicateOf.map((d) => d.key), ['SR-9']);
    const sr18 = results.find((r) => r.key === 'SR-18');
    assert.equal(sr18.estimate.confidence, 'none');
    const sr16 = results.find((r) => r.key === 'SR-16');
    assert.equal(sr16.dependencies.crossProject, true);
  });

  it('backlog kosong -> []', () => {
    assert.deepEqual(assessBacklog([], done, NOW), []);
  });

  it('item yang sudah punya estimasi tidak disarankan ulang (estimate null)', () => {
    const results = assessBacklog(backlog, done, NOW);
    assert.equal(results.find((r) => r.key === 'SR-17').estimate, null);
  });
});
