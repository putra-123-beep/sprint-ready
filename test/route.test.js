'use strict';

// Regression test validator `route` Atlassian — node:test stdlib saja.
// Bug yang dicegah (E2E ronde 2, 10 Des 2026, 3/3 permukaan gagal):
// src/forge-jira.js memanggil `route`${path}`` dengan path STRING UTUH
// sebagai satu nilai interpolasi. Validator `route` (lihat
// node_modules/@forge/api/out/safeUrl.js -> escapeParameter) menolak nilai
// interpolasi mode path yang mengandung '/', '\\', '..', '?' atau '#',
// jadi panggilan Jira pertama (discoverFields, GET /rest/api/3/field)
// langsung melempar "Disallowing path manipulation attempt" dan semua
// permukaan (project page, issue panel, Rovo Chat) mati.
//
// Perbaikan: buildRoute() memecah path per segmen — '/' jadi fragmen
// literal template, tiap segmen jadi satu interpolasi yang divalidasi.
// Test ini memakai `route` ASLI dari @forge/api (require di proses ini
// TIDAK di-stub seperti test/backend.test.js), jadi kalau bentuk path
// yang dibangun adapter melanggar validator, test ini yang menangkapnya.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildRoute } = require('../src/forge-jira');
const { fetchIssuesByJql } = require('../src/jira');

// Semua pola path yang dipakai src/jira.js (nilai realistis, incl. PLAT).
// Tiap pola harus lolos validator DAN menghasilkan route yang identik
// dengan path masukannya (perilaku request tidak berubah).
const PATH_PATTERNS = [
  '/rest/api/3/field',
  '/rest/api/3/search/jql',
  '/rest/api/3/issue/PLAT-33255?fields=summary,description,status,components,labels,issuelinks,created,updated,resolutiondate,customfield_10016,customfield_10099',
  '/rest/agile/1.0/board?projectKeyOrId=PLAT&maxResults=5',
  '/rest/agile/1.0/board/1/sprint?state=closed&maxResults=5',
  '/rest/agile/1.0/sprint/10/issue?fields=status,customfield_10016&maxResults=100',
  '/rest/agile/1.0/board/1/sprint?state=active,future&maxResults=10',
  '/rest/agile/1.0/sprint',
  '/rest/agile/1.0/sprint/20/issue',
  '/rest/api/3/issue/PLAT-1',
];

describe('buildRoute: semua pola path Jira lolos validator route asli', () => {
  for (const path of PATH_PATTERNS) {
    it(`tidak throw + identik: ${path.slice(0, 60)}${path.length > 60 ? '...' : ''}`, () => {
      const r = buildRoute(path);
      assert.equal(r.value, path);
    });
  }

  it('issueKey di-encodeURIComponent dulu: slash jadi %2F, satu segmen, tidak throw', () => {
    const r = buildRoute(`/rest/api/3/issue/${encodeURIComponent('A/B')}`);
    assert.equal(r.value, '/rest/api/3/issue/A%2FB');
  });

  it('segmen ".." tetap ditolak validator (path traversal tidak lolos)', () => {
    assert.throws(
      () => buildRoute('/rest/api/3/issue/../x'),
      /Disallowing path manipulation attempt/,
    );
  });

  it('segmen "%2e%2e" (encoded ..) tetap ditolak validator', () => {
    assert.throws(
      () => buildRoute('/rest/api/3/issue/%2e%2e/x'),
      /Disallowing path manipulation attempt/,
    );
  });

  it('backslash di segmen tetap ditolak validator', () => {
    assert.throws(
      () => buildRoute('/rest/api/3/issue/a\\b'),
      /Disallowing path manipulation attempt/,
    );
  });

  it('path bukan absolut ditolak dengan pesan jelas (bukan pesan route)', () => {
    assert.throws(
      () => buildRoute('rest/api/3/field'),
      /must be an absolute path/,
    );
  });
});

// Paginasi fetchIssuesByJql: backlog besar (PLAT 4.641 item) harus diambil
// halaman demi halaman (PAGE_SIZE 100, cap MAX_ISSUES 500) — bukan cuma
// halaman pertama lalu diam. Fake 3 halaman: 100 + 100 + 100 item.
describe('fetchIssuesByJql: paginasi nextPageToken benar-benar jalan', () => {
  const rawIssue = (key) => ({
    key,
    fields: {
      summary: `Issue ${key}`,
      description: 'desc',
      status: { name: 'To Do', statusCategory: { key: 'new' } },
      components: [],
      labels: [],
      issuelinks: [],
      created: '2026-12-01T00:00:00.000Z',
      updated: '2026-12-02T00:00:00.000Z',
      resolutiondate: null,
    },
  });

  it('3 halaman 100 item -> 300 issue, nextPageToken diteruskan tiap halaman', async () => {
    const calls = [];
    const pages = [
      { issues: Array.from({ length: 100 }, (_, i) => rawIssue(`P-${i + 1}`)), isLast: false, nextPageToken: 't1' },
      { issues: Array.from({ length: 100 }, (_, i) => rawIssue(`P-${i + 101}`)), isLast: false, nextPageToken: 't2' },
      { issues: Array.from({ length: 100 }, (_, i) => rawIssue(`P-${i + 201}`)), isLast: true },
    ];
    let pageIndex = 0;
    async function request(method, path, body) {
      calls.push({ method, path, body });
      assert.equal(method, 'POST');
      assert.equal(path, '/rest/api/3/search/jql');
      return pages[pageIndex++];
    }
    const fieldIds = { storyPoints: null, acceptanceCriteria: null };
    const all = await fetchIssuesByJql(request, 'project = P ORDER BY rank ASC', fieldIds);
    assert.equal(calls.length, 3);
    assert.equal(calls[1].body.nextPageToken, 't1');
    assert.equal(calls[2].body.nextPageToken, 't2');
    assert.equal(all.length, 300);
    assert.equal(all[0].key, 'P-1');
    assert.equal(all[299].key, 'P-300');
  });
});
