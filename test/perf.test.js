'use strict';

// Regression test performa Sprint Ready — node:test stdlib saja.
// Latar: pemuatan tabel backlog 500 item sempat ~60 detik (10 Des 2026).
// Pengukuran lokal (bench /tmp/bench-perf.js, 500 backlog + 500 done):
//   - loop estimasi (500 item tanpa poin × 500 done): ~2,5 dtk, karena
//     teks yang sama di-tokenize sekali per pasangan target×done.
//   - duplikat O(n²) dihitung DUA kali (assessBacklog + service).
//   - done diambil sampai 500 (5 halaman) padahal estimasi cuma butuh
//     3 bukti teratas.
// Perbaikan yang diuji di sini:
//   (a) tokenCache per pemanggilan assessBacklog (teks unik 1x tokenize),
//   (b) options.pairs — service menghitung duplikat sekali lalu
//       memberikannya ke assessBacklog,
//   (c) riwayat done dibatasi 100 terbaru (MAX_DONE_ISSUES).
// Test ini menegaskan STRUKTUR perbaikan (jumlah halaman, isi cache,
// pasangan yang dipakai) — bukan waktu mentah, supaya tidak flaky.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const engine = require('../src/engine');
const { assessBacklog, findDuplicates, suggestEstimate } = engine;
const jira = require('../src/jira');
const service = require('../src/service');
const { toJiraJson } = require('./fake-jira');
const fixture = require('./fixtures/demo-issues.json');

const NOW = fixture.now;

// --- Data sintetis: 500 backlog + 500 done, repetitif ala PLAT ------------
const TEMPLATES = [
  ['Notifications upgrade for platform links', 'Upgrade the notification service so platform links open the new notification center with deep links and read receipts.'],
  ['Update login flow for mobile app', 'Revise the mobile login flow to support passkeys, biometric fallback and single sign-on for enterprise customers.'],
  ['Migrate user settings to new preferences store', 'Move user settings from the legacy table to the new preferences store with migration backfill and rollback plan.'],
  ['Add export to CSV for reports dashboard', 'Add an export button to the reports dashboard that downloads the current filtered view as a CSV file.'],
  ['Fix pagination on search results page', 'Search results pagination drops the last page when filters change; fix the cursor handling and add regression coverage.'],
  ['Improve onboarding checklist for new teams', 'Rewrite the onboarding checklist so new teams finish setup in under ten minutes with guided steps.'],
  ['Refactor billing service retry logic', 'Refactor the billing service retry logic with exponential backoff and a dead letter queue for failed charges.'],
  ['Add dark mode support to admin console', 'Add dark mode to the admin console, respecting the system preference and persisting the choice per user.'],
  ['Audit logging for permission changes', 'Record an audit log entry every time a permission changes, including actor, target and previous value.'],
  ['Cache project metadata in memory', 'Cache project metadata in memory with a five minute TTL to reduce database load on the project page.'],
];
// Template yang TIDAK mirip apa pun di backlog — buat done tua (indeks >= 100).
const UNRELATED = [
  ['Translate help center articles to French', 'Translate the help center articles into French with review by a native speaker before publishing.'],
  ['Order office supplies for the Berlin team', 'Order notebooks, pens and monitors for the Berlin office before the end of the quarter.'],
  ['Plan the company offsite in Lisbon', 'Book flights and a venue for the company offsite in Lisbon, including dietary requirements.'],
  ['Renew the domain registration', 'Renew the company domain registration for three years and update the billing contact.'],
  ['Water the office plants schedule', 'Set up a watering schedule for the office plants with a rotating roster of volunteers.'],
  ['Fix the squeaky front door hinge', 'Replace the hinge on the front door which has been squeaking since the renovation.'],
  ['Archive old marketing brochures', 'Archive printed marketing brochures from before the rebrand into labeled storage boxes.'],
  ['Book a taxi for the airport run', 'Book a taxi to the airport for the visiting partners arriving on Thursday morning.'],
  ['Replace the broken coffee machine', 'The office coffee machine stopped working; get quotes for a replacement by Friday.'],
  ['Organize the team photo album', 'Collect team photos from the last year into a shared album for the anniversary wall.'],
];

function issueLike(key, status, summary, description, withPoints) {
  return {
    key,
    summary,
    description,
    status,
    components: ['Platform'],
    labels: ['backend'],
    links: [],
    created: '2026-06-01T10:00:00.000Z',
    updated: '2025-01-01T10:00:00.000Z',
    resolved: status === 'Done' ? '2026-11-20T10:00:00.000Z' : null,
    storyPoints: withPoints ? 3 : undefined,
    acceptanceCriteria: undefined,
  };
}

// Backlog: 500 item tanpa story point (kasus terburuk buat estimasi).
// Done: 100 pertama berbagi template dengan backlog (bukti relevan),
// 400 sisanya template tak terkait (bukti yang tidak akan menang).
function buildBigData() {
  const backlog = Array.from({ length: 500 }, (_, i) => {
    const [s, d] = TEMPLATES[i % TEMPLATES.length];
    return issueLike(`PLAT-${10000 + i}`, 'To Do', s, d, false);
  });
  const done = Array.from({ length: 500 }, (_, i) => {
    if (i < 100) {
      const [s, d] = TEMPLATES[i % TEMPLATES.length];
      return issueLike(`PLAT-${20000 + i}`, 'Done', s, d, true);
    }
    const [s, d] = UNRELATED[i % UNRELATED.length];
    return issueLike(`PLAT-${20000 + i}`, 'Done', s, d, true);
  });
  return { backlog, done };
}

// Fake Jira dengan paginasi nyata (100/halaman, nextPageToken) + pencatat
// panggilan, supaya jumlah halaman yang diminta bisa ditegaskan.
function makePaginatingFake(backlog, done) {
  const calls = [];
  const backlogJson = backlog.map(toJiraJson);
  const doneJson = done.map(toJiraJson);
  async function request(method, path, body) {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/rest/api/3/field') {
      return [
        { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
        { id: 'customfield_10099', name: 'Acceptance Criteria', schema: { type: 'string' } },
      ];
    }
    if (method === 'POST' && path === '/rest/api/3/search/jql') {
      const isBacklog = body.jql.includes('statusCategory != Done');
      const list = isBacklog ? backlogJson : doneJson;
      const start = body.nextPageToken ? Number(body.nextPageToken) : 0;
      const slice = list.slice(start, start + 100);
      const next = start + 100 < list.length ? String(start + 100) : null;
      return { issues: slice, isLast: !next, nextPageToken: next };
    }
    throw new Error(`unexpected request ${method} ${path}`);
  }
  return { request, calls };
}

const doneSearchCalls = (calls) => calls.filter(
  (c) => c.method === 'POST' && c.path === '/rest/api/3/search/jql'
    && c.body.jql.includes('statusCategory = Done'),
).length;
const backlogSearchCalls = (calls) => calls.filter(
  (c) => c.method === 'POST' && c.path === '/rest/api/3/search/jql'
    && c.body.jql.includes('statusCategory != Done'),
).length;

describe('perf: riwayat done dibatasi 100 terbaru', () => {
  it('fetchBacklog: done 500 tersedia -> hanya 100 diambil, 1 halaman; backlog tetap 500 (5 halaman)', async () => {
    const { backlog, done } = buildBigData();
    const fake = makePaginatingFake(backlog, done);
    const res = await jira.fetchBacklog(fake.request, 'PLAT');
    assert.equal(res.backlog.length, 500);
    assert.equal(res.done.length, 100);
    assert.equal(backlogSearchCalls(fake.calls), 5);
    assert.equal(doneSearchCalls(fake.calls), 1);
  });

  it('fetchIssuesByJql: parameter maxItems dihormati', async () => {
    const { backlog } = buildBigData();
    const fake = makePaginatingFake(backlog, []);
    const fieldIds = { storyPoints: 'customfield_10016', storyPointCandidates: ['customfield_10016'], acceptanceCriteria: null };
    // JQL backlog (fake memilih daftar berdasarkan 'statusCategory != Done').
    const jql = 'project = PLAT AND statusCategory != Done ORDER BY rank ASC';
    const all = await jira.fetchIssuesByJql(fake.request, jql, fieldIds, 100);
    assert.equal(all.length, 100);
    assert.equal(fake.calls.filter((c) => c.method === 'POST').length, 1);
    const allDefault = await jira.fetchIssuesByJql(fake.request, jql, fieldIds);
    assert.equal(allDefault.length, 500);
  });

  it('estimasi tetap ketemu bukti di 100 Done terbaru', async () => {
    const { backlog, done } = buildBigData();
    const fake = makePaginatingFake(backlog, done);
    const res = await service.getBacklogReadiness(fake.request, { projectKey: 'PLAT', now: NOW });
    assert.equal(res.total, 500);
    // Item backlog tanpa poin harus tetap dapat saran dari Done terbaru
    // yang template-nya sama (bukan null karena cap 100).
    const withEstimate = res.items.filter((i) => i.estimate && i.estimate.suggestedPoints !== null);
    assert.ok(withEstimate.length > 0, 'tidak ada satu pun estimasi dari 100 Done terbaru');
  });
});

describe('perf: duplikat dihitung sekali (options.pairs)', () => {
  const items = [
    { key: 'A-1', summary: 'Fix login redirect loop', description: 'Login redirects in a loop on mobile browsers.', status: 'To Do', storyPoints: 3, components: [], labels: [], links: [], created: '2026-06-01T10:00:00.000Z', updated: NOW, resolved: null },
    { key: 'A-2', summary: 'Fix login redirect loop', description: 'Login redirects in a loop on mobile browsers.', status: 'To Do', storyPoints: null, components: [], labels: [], links: [], created: '2026-06-01T10:00:00.000Z', updated: NOW, resolved: null },
    { key: 'A-3', summary: 'Water the office plants', description: 'Set up a watering schedule for the office plants.', status: 'To Do', storyPoints: null, components: [], labels: [], links: [], created: '2026-06-01T10:00:00.000Z', updated: NOW, resolved: null },
  ];

  it('pairs: [] -> tidak ada yang ditandai duplikat meski teks identik', () => {
    const assessed = assessBacklog(items, [], NOW, { pairs: [] });
    for (const a of assessed) assert.deepEqual(a.duplicateOf, []);
  });

  it('pairs buatan dipakai apa adanya (bukan dihitung ulang)', () => {
    const assessed = assessBacklog(items, [], NOW, {
      pairs: [{ a: 'A-3', b: 'A-1', similarity: 0.99, sharedTokens: [] }],
    });
    const a1 = assessed.find((a) => a.key === 'A-1');
    const a2 = assessed.find((a) => a.key === 'A-2');
    assert.deepEqual(a1.duplicateOf, [{ key: 'A-3', similarity: 0.99 }]);
    assert.deepEqual(a2.duplicateOf, []);
  });

  it('service.getBacklogReadiness: duplicates == satu kali findDuplicates(backlog)', async () => {
    const { backlog, done } = buildBigData();
    const fake = makePaginatingFake(backlog, done);
    const { backlog: normalized } = await jira.fetchBacklog(fake.request, 'PLAT');
    const expected = findDuplicates(normalized);
    const fake2 = makePaginatingFake(backlog, done);
    const res = await service.getBacklogReadiness(fake2.request, { projectKey: 'PLAT', now: NOW });
    assert.deepEqual(res.duplicates, expected);
    // duplicateOf tiap item konsisten dengan pasangan yang sama itu.
    const flagged = res.items.filter((i) => i.duplicateOf.length > 0);
    const pairedB = new Set(expected.map((p) => p.b));
    assert.equal(flagged.length, pairedB.size);
  });
});

describe('perf: tokenCache — teks unik hanya di-tokenize sekali, hasil identik', () => {
  it('suggestEstimate: hasil dengan cache == tanpa cache (fixture SR-7)', () => {
    const done = fixture.issues.filter((i) => i.status === 'Done');
    const target = fixture.issues.find((i) => i.key === 'SR-7');
    const plain = suggestEstimate(target, done);
    const cached = suggestEstimate(target, done, { tokenCache: new Map() });
    assert.deepEqual(cached, plain);
    assert.equal(plain.suggestedPoints, 5);
  });

  it('assessBacklog: cache terisi sejumlah teks unik saja, hasil identik', () => {
    const done = Array.from({ length: 20 }, (_, i) => {
      const [s, d] = TEMPLATES[i % 2];
      return issueLike(`D-${i}`, 'Done', s, d, true);
    });
    const backlog = Array.from({ length: 20 }, (_, i) => {
      const [s, d] = TEMPLATES[i % 2];
      return issueLike(`B-${i}`, 'To Do', s, d, false);
    });
    const cache = new Map();
    const withCache = assessBacklog(backlog, done, NOW, { tokenCache: cache });
    const withoutCache = assessBacklog(backlog, done, NOW);
    assert.deepEqual(withCache, withoutCache);
    // Hanya 2 teks unik ("summary + description" dari 2 template),
    // meski ada 40 issue dan 20×20 = 400 pasangan yang dinilai.
    assert.equal(cache.size, 2);
  });
});
