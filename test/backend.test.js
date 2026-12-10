'use strict';

// Regression test backend Forge Sprint Ready — node:test stdlib saja.
// Bug yang dicegah (keduanya membuat SEMUA permukaan gagal di uji E2E
// 10 Des 2026: project page, issue panel, dan Rovo Chat):
//  1. src/forge-jira.js memakai template tag `route` tanpa meng-import-nya
//     dari @forge/api -> `ReferenceError: route is not defined` di setiap
//     panggilan Jira (Rovo mati; semua action lewat adapter ini).
//  2. src/resolvers.js `new Resolver()` dengan require('@forge/resolver')
//     v2 -> `TypeError: Resolver is not a constructor` saat modul dimuat
//     (project page + issue panel mati — keduanya memakai resolver ini).
//
// @forge/api di-stub lewat require.cache SEBELUM src/forge-jira dan
// src/resolvers di-require, supaya handler resolver bisa diuji end-to-end
// (resolver -> service -> forge-jira -> Jira fake) tanpa runtime Forge.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeFake } = require('./fake-jira');

// --- Stub @forge/api -------------------------------------------------------
// requestJira asli menerima (routeTag, { method, headers, body }) dan
// mengembalikan Response fetch-like. Stub `route`: template tag yang
// mengembalikan string path apa adanya. Stub requestJira: meneruskan ke
// fake Jira fixture dan membungkus hasilnya seperti fetch Response.
const apiPath = require.resolve('@forge/api');
let recordedCalls = [];
const { request: fakeRequest } = makeFake();

async function stubRequestJira(url, opts) {
  const method = opts.method;
  const path = String(url);
  const body = opts.body ? JSON.parse(opts.body) : undefined;
  recordedCalls.push({ method, path, body });
  const res = await fakeRequest(method, path, body);
  if (res === null) {
    return { ok: true, status: 204, text: async () => '' };
  }
  return {
    ok: true,
    status: 200,
    json: async () => res,
    text: async () => JSON.stringify(res),
  };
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

// Baru di-require SETELAH stub terpasang. Kalau tidak, require memuat
// @forge/api asli dan pemanggilan requestJira gagal di luar runtime Forge.
// Kalau salah satu dari dua bug di atas kambuh, baris ini sendiri yang
// melempar (ReferenceError route / Resolver is not a constructor) dan
// seluruh file test ini gagal dimuat.
const { requestJira } = require('../src/forge-jira');
const resolvers = require('../src/resolvers');

// Panggil handler resolver seperti Forge memanggilnya: getDefinitions()
// mengembalikan fn({ call: { functionKey, payload, jobId }, context }).
function invoke(functionKey, payload) {
  return resolvers.handler({
    call: { functionKey, payload, jobId: 'test-job' },
    context: {},
  });
}

describe('forge-jira: requestJira membangun path dengan benar', () => {
  it('GET /rest/api/3/field: tanpa ReferenceError route, path + method diteruskan', async () => {
    recordedCalls = [];
    const fields = await requestJira('GET', '/rest/api/3/field');
    assert.equal(recordedCalls.length, 1);
    assert.equal(recordedCalls[0].method, 'GET');
    assert.equal(recordedCalls[0].path, '/rest/api/3/field');
    assert.equal(fields[0].id, 'customfield_10016');
  });

  it('path dengan interpolasi (issue key + query) diteruskan utuh', async () => {
    recordedCalls = [];
    await requestJira('GET', '/rest/api/3/issue/SR-7?fields=summary');
    assert.equal(recordedCalls.length, 1);
    assert.equal(recordedCalls[0].path, '/rest/api/3/issue/SR-7?fields=summary');
  });

  it('POST dengan body: body di-JSON-kan, path + method benar', async () => {
    recordedCalls = [];
    await requestJira('POST', '/rest/api/3/search/jql', {
      jql: 'project = SR',
      fields: ['summary'],
      maxResults: 100,
    });
    assert.equal(recordedCalls.length, 1);
    assert.equal(recordedCalls[0].method, 'POST');
    assert.equal(recordedCalls[0].path, '/rest/api/3/search/jql');
    assert.equal(recordedCalls[0].body.jql, 'project = SR');
  });
});

describe('resolvers: handler + 5 route terdefinisi', () => {
  it('modul bisa di-require dan handler adalah function', () => {
    assert.equal(typeof resolvers.handler, 'function');
  });

  it('getProjectData: 14 item backlog proyek SR', async () => {
    const r = await invoke('getProjectData', { projectKey: 'SR' });
    assert.equal(r.projectKey, 'SR');
    assert.equal(r.total, 14);
    assert.equal(r.items.find((i) => i.key === 'SR-9').readiness.score, 100);
  });

  it('getSprintPlan: kapasitas 21 -> 20 poin, 5 item', async () => {
    const r = await invoke('getSprintPlan', { projectKey: 'SR', capacity: 21 });
    assert.equal(r.capacity, 21);
    assert.equal(r.totalPoints, 20);
    assert.deepEqual(r.planned.map((p) => p.key), ['SR-9', 'SR-12', 'SR-17', 'SR-11', 'SR-20']);
  });

  it('getIssueData: SR-8 -> 45, not-ready', async () => {
    const r = await invoke('getIssueData', { issueKey: 'SR-8' });
    assert.equal(r.key, 'SR-8');
    assert.equal(r.readiness.score, 45);
    assert.equal(r.readiness.band, 'not-ready');
  });

  it('applyEstimate: SR-7 5 pts -> PUT tercatat, hasil dikembalikan', async () => {
    recordedCalls = [];
    const r = await invoke('applyEstimate', { issueKey: 'SR-7', points: 5 });
    assert.deepEqual(r, {
      issueKey: 'SR-7', points: 5, fieldId: 'customfield_10016', cleared: [],
    });
    const put = recordedCalls.find((c) => c.method === 'PUT');
    assert.equal(put.path, '/rest/api/3/issue/SR-7');
    assert.deepEqual(put.body, { fields: { customfield_10016: 5 } });
  });

  it('addToSprint: SR [SR-9, SR-12] -> sprint future 20', async () => {
    const r = await invoke('addToSprint', { projectKey: 'SR', issueKeys: ['SR-9', 'SR-12'] });
    assert.equal(r.sprintId, 20);
    assert.equal(r.sprintName, 'Sprint 3');
    assert.deepEqual(r.moved, ['SR-9', 'SR-12']);
  });

  it('functionKey tidak dikenal -> error, bukan hasil kosong', async () => {
    await assert.rejects(
      invoke('noSuchRoute', {}),
      /has no definition for 'noSuchRoute'/,
    );
  });
});
