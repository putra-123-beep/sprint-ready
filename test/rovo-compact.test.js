'use strict';

// Regression test: response action Rovo HARUS ringkas.
// Bug E2E ronde 3 (10 Des 2026): project page + issue panel berhasil
// memuat 500 item backlog, tapi action Rovo `getBacklogReadiness` GAGAL
// error 500 — padahal datanya sama. Penyebab: ukuran response. Hasil
// penuh service untuk 500 item + 8.667 pasangan duplikat + 500 stale
// berukuran ~2 MB JSON (diukur dengan data sintetis: 10 MB untuk 48.150
// pasangan), jauh di atas batas platform Rovo; jalur UI Kit (resolver)
// menerimanya tanpa masalah. Estimasi satu issue (payload kecil)
// berhasil lewat Rovo di ronde yang sama.
//
// Karena itu test ini menegaskan: ketiga action berdaftar panjang
// mengembalikan RINGKASAN (hitungan lengkap + daftar teratas yang
// dibatasi) dengan JSON < 64 KB, SEMENTARA service.getBacklogReadiness
// (dipakai resolver UI) tetap mengembalikan data penuh.
//
// @forge/api di-stub lewat require.cache SEBELUM src/actions di-require
// (pola yang sama dengan test/backend.test.js).
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { toJiraJson } = require('./fake-jira');
const service = require('../src/service');

const NOW = '2026-12-10T09:00:00.000Z';

// 60 item backlog dengan summary templated (5 pola x 12 varian) —
// sengaja repetitif seperti data demo PLAT, supaya pasangan duplikatnya
// ratusan. Semua stale (updated 2025-01-01), tanpa story point, tanpa AC.
const TEMPLATES = [
  'Update documentation for platform API',
  'Improve performance of platform service',
  'Add support for platform integration',
  'Fix platform login flow',
  'Update platform dashboard view',
];
const issues = Array.from({ length: 60 }, (_, i) => ({
  key: `PLAT-${33000 + i}`,
  summary: `${TEMPLATES[i % 5]} ${i % 12}`,
  description: `Platform work item number ${i} for the platform service integration.`,
  status: 'To Do',
  components: ['Platform'],
  labels: ['platform'],
  links: [],
  created: '2024-01-01T00:00:00.000Z',
  updated: '2025-01-01T00:00:00.000Z',
  resolved: undefined,
  storyPoints: undefined,
  acceptanceCriteria: undefined,
}));
const jiraIssues = issues.map(toJiraJson);

function makeRequest() {
  return async (method, path, body) => {
    if (method === 'GET' && path === '/rest/api/3/field') {
      return [
        { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
        { id: 'customfield_10099', name: 'Acceptance Criteria', schema: { type: 'string' } },
      ];
    }
    if (method === 'POST' && path === '/rest/api/3/search/jql') {
      const list = body.jql.includes('statusCategory = Done') ? [] : jiraIssues;
      return { issues: list, isLast: true };
    }
    if (method === 'GET' && path.startsWith('/rest/api/3/issue/')) {
      const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('?')[0]);
      return jiraIssues.find((i) => i.key === key);
    }
    if (method === 'GET' && path.startsWith('/rest/agile/1.0/board?')) {
      return { values: [] }; // tidak ada board -> velocity null
    }
    throw new Error(`unexpected request ${method} ${path}`);
  };
}

// --- Stub @forge/api (pola test/backend.test.js) --------------------------
const apiPath = require.resolve('@forge/api');
const fakeRequest = makeRequest();
async function stubRequestJira(url, opts) {
  const res = await fakeRequest(opts.method, String(url), opts.body ? JSON.parse(opts.body) : undefined);
  if (res === null) return { ok: true, status: 204, text: async () => '' };
  return { ok: true, status: 200, json: async () => res, text: async () => JSON.stringify(res) };
}
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    asUser: () => ({ requestJira: stubRequestJira }),
    route: (strings, ...values) =>
      strings.reduce((acc, s, i) => acc + s + (values[i] ?? ''), ''),
  },
};

const actions = require('../src/actions');

const jsonBytes = (v) => Buffer.byteLength(JSON.stringify(v));

describe('Rovo getBacklogReadiness: ringkasan padat, bukan tabel penuh', () => {
  it('hitungan lengkap, daftar dibatasi, JSON < 64 KB', async () => {
    const r = await actions.getBacklogReadiness({ projectKey: 'PLAT' });
    assert.equal(r.total, 60);
    assert.equal(r.counts['not-ready'], 60);
    assert.ok(r.duplicateCount > 100, `expected many duplicate pairs, got ${r.duplicateCount}`);
    assert.equal(r.staleCount, 60);
    assert.ok(r.leastReady.length <= 10, `leastReady ${r.leastReady.length} > 10`);
    assert.ok(r.topDuplicates.length <= 10);
    assert.ok(r.topStale.length <= 10);
    assert.ok(!('items' in r), 'full items list must not be in the Rovo response');
    assert.ok(!('duplicates' in r), 'full duplicates list must not be in the Rovo response');
    assert.ok(!('stale' in r), 'full stale list must not be in the Rovo response');
    assert.ok(jsonBytes(r) < 65536, `Rovo response ${jsonBytes(r)} bytes >= 64 KB`);
    // Item paling tidak-ready membawa alasan + flags, bukan data mentah.
    // Semua item di sini skor 20 (duplikat juga) atau 35 — keduanya
    // 'not-ready' — jadi yang teratas harus yang paling rendah, dan
    // alasannya selalu menyebut AC + estimasi yang hilang. (Umur hari
    // TIDAK di-assert persis: actions memakai tanggal hari ini, bukan
    // tanggal fixture — yang penting polanya 'Last updated N days ago'.)
    assert.ok(r.leastReady[0].readiness <= 35);
    assert.ok(r.leastReady.every((i) => i.readiness <= 35));
    for (let k = 1; k < r.leastReady.length; k++) {
      assert.ok(r.leastReady[k].readiness >= r.leastReady[k - 1].readiness);
    }
    for (const item of r.leastReady) {
      assert.ok(item.missing.includes('No acceptance criteria'));
      assert.ok(item.missing.includes('No story point estimate'));
      assert.ok(item.missing.some((m) => /^Last updated \d+ days ago$/.test(m)));
    }
  });

  it('service.getBacklogReadiness tetap mengembalikan data penuh buat UI', async () => {
    const full = await service.getBacklogReadiness(makeRequest(), { projectKey: 'PLAT', now: NOW });
    assert.equal(full.total, 60);
    assert.equal(full.items.length, 60);
    assert.ok(full.duplicates.length > 100);
    assert.equal(full.stale.length, 60);
  });
});

describe('Rovo findDuplicates: pasangan dibatasi 10 + hitungan', () => {
  it('JSON < 64 KB walau pasangan duplikat ratusan', async () => {
    const r = await actions.findDuplicates({ projectKey: 'PLAT' });
    assert.equal(r.total, 60);
    assert.ok(r.duplicateCount > 100);
    assert.ok(r.pairs.length <= 10);
    assert.equal(r.staleCount, 60);
    assert.ok(r.stale.length <= 10);
    assert.ok(jsonBytes(r) < 65536, `Rovo response ${jsonBytes(r)} bytes >= 64 KB`);
  });
});

describe('Rovo proposeSprint: deferred dibatasi 10 + hitungan', () => {
  it('tanpa kapasitas: 0 planned, 60 deferred -> 10 teratas + count', async () => {
    const r = await actions.proposeSprint({ projectKey: 'PLAT' });
    assert.equal(r.capacity, null);
    assert.equal(r.plannedCount, 0);
    assert.equal(r.deferredCount, 60);
    assert.ok(r.deferred.length <= 10);
    assert.ok(jsonBytes(r) < 65536);
  });

  it('kapasitas 20: planned + deferred tetap terbatas', async () => {
    const r = await actions.proposeSprint({ projectKey: 'PLAT', capacity: 20 });
    assert.equal(r.capacity, 20);
    assert.equal(r.plannedCount + r.deferredCount, 60);
    assert.ok(r.planned.length <= 25);
    assert.ok(r.deferred.length <= 10);
    assert.ok(jsonBytes(r) < 65536);
  });
});

describe('Rovo suggestEstimate: hasil kecil, tidak diringkas', () => {
  it('satu issue tanpa story point -> estimate + JSON kecil', async () => {
    const r = await actions.suggestEstimate({ issueKey: 'PLAT-33000' });
    assert.equal(r.issueKey, 'PLAT-33000');
    assert.equal(r.currentPoints, null);
    assert.ok(r.estimate);
    assert.ok(jsonBytes(r) < 65536);
  });
});
