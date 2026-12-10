'use strict';

// Regression test: dua celah deteksi "completed work" yang ketahuan saat
// pembuatan data demo proyek SRD (10 Des 2026).
//
// TEMUAN 1 — Done tanpa Resolution tidak terhitung riwayat.
// Di proyek team-managed (simplified workflow), issue Done sering tetap
// ber-Resolution "Unresolved" sehingga resolutiondate-nya null. Kode lama
// mensyaratkan `d.resolved` di filter bukti estimasi (estimate.js) —
// akibatnya 6 issue Done SRD-1..SRD-6 (ber-story point) semuanya terbuang
// dan semua estimasi menampilkan "No similar completed work", sampai
// Resolution diubah jadi "Done" lewat automation rule. Yang menentukan
// "selesai" harusnya statusCategory Done, BUKAN Resolution; cycle time
// pakai resolved kalau ada, kalau tidak updated (proksi jujur, ditandai
// cycleApproximate: true), terakhir created.
// TEMUAN 2 — Velocity tetap null padahal ada sprint tertutup.
// SRD Sprint 1 tertutup berisi SRD-1..SRD-6 (total 28 pts) tapi tab
// Sprint plan tetap "No velocity history". Jalur Agile fetchVelocity
// belum pernah terbukti jalan live dan try/catch-nya menelan semua
// kegagalan jadi null tanpa jejak. Perbaikan: pertahankan jalur Agile,
// tambah fallback JQL lewat field Sprint di issue Done (search terbukti
// jalan di semua proyek) + console.warn diagnostik di tiap cabang gagal.
// Skenario utama file ini GAGAL di kode lama dan LOLOS sesudah perbaikan.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { suggestEstimate } = require('../src/engine');
const jira = require('../src/jira');
const service = require('../src/service');

const NOW = '2026-12-10T09:00:00.000Z';

// --- Temuan 1, level engine ----------------------------------------------
// Target SRD-7 mirip SRD-1 (pola yang sama dengan fixture SR-1/SR-7:
// kemiripan teks ~0,72, di atas threshold 0,25).
const TARGET = {
  key: 'SRD-7',
  summary: 'Add password reset via SMS',
  description: 'Users can reset their password using an SMS code.',
  components: [],
  labels: [],
};

function doneIssue(overrides = {}) {
  return {
    key: 'SRD-1',
    summary: 'Add password reset via email',
    description: 'Users can reset their password using an email link.',
    status: 'Done',
    storyPoints: 5,
    created: '2026-11-02T09:00:00.000Z',
    resolved: '2026-11-09T15:00:00.000Z',
    updated: '2026-11-09T15:00:00.000Z',
    components: [],
    labels: [],
    ...overrides,
  };
}

describe('temuan 1: Done tanpa Resolution tetap jadi bukti estimasi', () => {
  it('Done + resolutiondate null + updated ada -> dipakai, cycle dari updated', () => {
    const r = suggestEstimate(TARGET, [doneIssue({ resolved: null })]);
    assert.equal(r.suggestedPoints, 5);
    assert.equal(r.confidence, 'medium');
    assert.equal(r.evidence.length, 1);
    assert.equal(r.evidence[0].key, 'SRD-1');
    // created 02 Nov -> updated 09 Nov = 7 hari.
    assert.equal(r.evidence[0].cycleDays, 7);
    assert.equal(r.suggestedCycleDays, 7);
    assert.equal(r.evidence[0].cycleApproximate, true);
  });

  it('Done + resolutiondate ada -> cycle dari resolved, bukan approximate', () => {
    const r = suggestEstimate(TARGET, [doneIssue()]);
    assert.equal(r.suggestedPoints, 5);
    assert.equal(r.evidence[0].cycleDays, 7);
    assert.equal(r.evidence[0].cycleApproximate, false);
  });

  it('tidak ada done sama sekali -> null + none, jangan mengarang angka', () => {
    const r = suggestEstimate(TARGET, []);
    assert.equal(r.suggestedPoints, null);
    assert.equal(r.confidence, 'none');
    assert.deepEqual(r.evidence, []);
  });

  it('Done tanpa story point -> bukan bukti (tetap null)', () => {
    const r = suggestEstimate(TARGET, [doneIssue({ storyPoints: null })]);
    assert.equal(r.suggestedPoints, null);
    assert.equal(r.confidence, 'none');
  });
});

// --- Temuan 1 + 2, level service (skenario SRD live) -----------------------
// Fake meniru proyek SRD: 6 Done (resolutiondate null, sprint tertutup
// SRD Sprint 1) + 1 backlog SRD-7. Jalur Agile dibuat gagal (tidak ada
// board) supaya fallback JQL yang diuji.
const SRD_FIELDS = [
  { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
  {
    id: 'customfield_10020',
    name: 'Sprint',
    schema: { type: 'array', custom: 'com.atlassian.greenhopper.service.sprint.Sprint' },
  },
  { id: 'summary', name: 'Summary', schema: { type: 'string' } },
];

const SRD_SPRINT = {
  id: 1,
  state: 'closed',
  name: 'SRD Sprint 1',
  startDate: '2026-12-09T00:00:00.000Z',
  endDate: '2026-12-10T00:00:00.000Z',
  completeDate: '2026-12-10T10:30:00.000Z',
  boardId: 1,
};

function srdDoneJson(key, summary, pts, created, updated, sprint = SRD_SPRINT) {
  return {
    key,
    fields: {
      summary,
      description: {
        type: 'doc',
        version: 1,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: summary }] }],
      },
      status: { name: 'Done', statusCategory: { key: 'done' } },
      components: [],
      labels: [],
      issuelinks: [],
      created,
      updated,
      resolutiondate: null,
      customfield_10016: pts,
      customfield_10020: sprint,
    },
  };
}

function srdBacklogJson() {
  return {
    key: 'SRD-7',
    fields: {
      summary: 'Add password reset via SMS',
      description: {
        type: 'doc',
        version: 1,
        content: [{
          type: 'paragraph',
          content: [{ type: 'text', text: 'Users can reset their password using an SMS code.' }],
        }],
      },
      status: { name: 'To Do', statusCategory: { key: 'new' } },
      components: [],
      labels: [],
      issuelinks: [],
      created: '2026-12-01T09:00:00.000Z',
      updated: '2026-12-08T09:00:00.000Z',
      resolutiondate: null,
      customfield_10016: null,
      customfield_10020: null,
    },
  };
}

function makeSrdRequest({ boards = [], sprintState = 'closed' } = {}) {
  // SRD-1..SRD-6 Done: 5, 3, 2, 5, 8, 5 = 28 pts.
  const points = [5, 3, 2, 5, 8, 5];
  const sprint = sprintState === 'closed' ? SRD_SPRINT : { ...SRD_SPRINT, state: sprintState };
  const done = points.map((pts, i) => srdDoneJson(
    `SRD-${i + 1}`,
    `Done work ${i + 1} password reset via email`,
    pts,
    '2026-11-02T09:00:00.000Z',
    '2026-11-09T15:00:00.000Z',
    sprint,
  ));
  // SRD-1 dibuat mirip SRD-7 supaya jadi bukti estimasi.
  done[0].fields.summary = 'Add password reset via email';
  done[0].fields.description = {
    type: 'doc',
    version: 1,
    content: [{
      type: 'paragraph',
      content: [{ type: 'text', text: 'Users can reset their password using an email link.' }],
    }],
  };
  const backlog = [srdBacklogJson()];
  const calls = [];
  return {
    calls,
    request: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'GET' && path === '/rest/api/3/field') return SRD_FIELDS;
      if (method === 'GET' && path.startsWith('/rest/api/3/issue/')) {
        const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('?')[0]);
        const found = [...backlog, ...done].find((i) => i.key === key);
        if (!found) throw new Error(`issue ${key} not found`);
        return found;
      }
      if (method === 'POST' && path === '/rest/api/3/search/jql') {
        if (body.jql.includes('statusCategory != Done')) return { issues: backlog, isLast: true };
        if (body.jql.includes('statusCategory = Done')) return { issues: done, isLast: true };
        return { issues: [...backlog, ...done], isLast: true };
      }
      if (method === 'GET' && path.startsWith('/rest/agile/1.0/board?')) {
        return { values: boards };
      }
      if (method === 'GET' && path.includes('/sprint?state=closed')) {
        return { values: [] };
      }
      throw new Error(`unexpected request ${method} ${path}`);
    },
  };
}

describe('temuan 1: service SRD — estimasi muncul walau Resolution Unresolved', () => {
  it('SRD-7 -> 5 pts, bukti SRD-1, cycle approximate', async () => {
    const fake = makeSrdRequest();
    const r = await service.suggestEstimateFor(fake.request, { issueKey: 'SRD-7', now: NOW });
    assert.equal(r.issueKey, 'SRD-7');
    assert.ok(r.estimate, 'estimasi harus ada, bukan null');
    assert.equal(r.estimate.suggestedPoints, 5);
    assert.equal(r.estimate.evidence[0].key, 'SRD-1');
    assert.equal(r.estimate.evidence[0].cycleApproximate, true);
  });
});

describe('temuan 2: velocity fallback JQL dari field Sprint', () => {
  it('Agile tanpa board -> fallback JQL: median([28]) = 28', async () => {
    const fake = makeSrdRequest({ boards: [] });
    assert.equal(await jira.fetchVelocity(fake.request, 'SRD'), 28);
  });

  it('sprint plan SRD tanpa kapasitas -> velocity 28 dipakai', async () => {
    const fake = makeSrdRequest({ boards: [] });
    const r = await service.proposeSprintFor(fake.request, { projectKey: 'SRD', now: NOW });
    assert.equal(r.velocityUsed, 28);
    assert.equal(r.capacity, 28);
  });

  it('sprint masih active (belum tertutup) -> bukan velocity, null', async () => {
    const fake = makeSrdRequest({ boards: [], sprintState: 'active' });
    assert.equal(await jira.fetchVelocity(fake.request, 'SRD'), null);
  });

  it('tidak ada field Sprint di site -> fallback tidak jalan, null', async () => {
    const fake = makeSrdRequest({ boards: [] });
    const noSprintRequest = async (method, path, body) => {
      if (method === 'GET' && path === '/rest/api/3/field') {
        return SRD_FIELDS.filter((f) => f.id !== 'customfield_10020');
      }
      return fake.request(method, path, body);
    };
    assert.equal(await jira.fetchVelocity(noSprintRequest, 'SRD'), null);
  });
});

describe('jira: parse field Sprint', () => {
  it('normalizeIssue membaca sprint object + array', async () => {
    const fake = makeSrdRequest();
    const ids = await jira.discoverFields(fake.request);
    assert.equal(ids.sprintField, 'customfield_10020');
    const raw = srdDoneJson('SRD-1', 'x', 5, '2026-11-02T09:00:00.000Z', '2026-11-09T15:00:00.000Z');
    assert.deepEqual(jira.normalizeIssue(raw, ids).sprint, {
      id: 1,
      name: 'SRD Sprint 1',
      state: 'closed',
      completeDate: '2026-12-10T10:30:00.000Z',
      endDate: '2026-12-10T00:00:00.000Z',
    });
    raw.fields.customfield_10020 = [{ ...SRD_SPRINT, state: 'active' }, SRD_SPRINT];
    assert.equal(jira.normalizeIssue(raw, ids).sprint.state, 'closed');
    raw.fields.customfield_10020 = null;
    assert.equal(jira.normalizeIssue(raw, ids).sprint, null);
  });

  it('discoverFields tanpa field Sprint -> sprintField null, bukan crash', async () => {
    const fake = makeSrdRequest();
    const noSprintRequest = async (method, path, body) => {
      if (method === 'GET' && path === '/rest/api/3/field') {
        return SRD_FIELDS.filter((f) => f.id !== 'customfield_10020');
      }
      return fake.request(method, path, body);
    };
    const ids = await jira.discoverFields(noSprintRequest);
    assert.equal(ids.sprintField, null);
  });
});
