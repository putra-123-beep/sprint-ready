'use strict';

// Unit test service + klien Jira Sprint Ready — node:test stdlib saja.
// Semua panggilan Jira di-fake: fixture demo-issues diubah ke bentuk JSON
// Jira REST API v3 (ADF description, statusCategory, issuelinks, custom
// field story point + acceptance criteria), lalu dicek round-trip-nya.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const service = require('../src/service');
const jira = require('../src/jira');
const fixture = require('./fixtures/demo-issues.json');

const NOW = fixture.now;
const byKey = (key) => fixture.issues.find((i) => i.key === key);

// --- Bentuk JSON Jira REST API v3 dari satu issue fixture ------------------
function toJiraJson(issue) {
  return {
    key: issue.key,
    fields: {
      summary: issue.summary,
      description: {
        type: 'doc',
        version: 1,
        content: [{
          type: 'paragraph',
          content: [{ type: 'text', text: issue.description }],
        }],
      },
      status: {
        name: issue.status,
        statusCategory: { key: issue.status === 'Done' ? 'done' : 'new' },
      },
      components: (issue.components || []).map((name) => ({ name })),
      labels: issue.labels || [],
      issuelinks: (issue.links || []).map((l) => (l.type === 'blocked by'
        ? { type: { name: 'Blocks' }, inwardIssue: { key: l.key } }
        : { type: { name: 'Blocks' }, outwardIssue: { key: l.key } })),
      created: issue.created,
      updated: issue.updated,
      resolutiondate: issue.resolved,
      customfield_10016: issue.storyPoints !== undefined ? issue.storyPoints : null,
      customfield_10099: issue.acceptanceCriteria !== undefined ? issue.acceptanceCriteria : null,
    },
  };
}

// --- Fake request Jira ------------------------------------------------------
function makeFake({ boards = [{ id: 1, name: 'SR board' }] } = {}) {
  const calls = [];
  const jiraIssues = fixture.issues.map(toJiraJson);
  // Anggota sprint per id (dicatat saat POST .../sprint/{id}/issue, dibaca
  // saat GET .../sprint/{id}/issue) — dipakai verifikasi addIssuesToSprint.
  const sprintMembers = new Map();
  async function request(method, path, body) {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/rest/api/3/field') {
      return [
        { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
        { id: 'customfield_10099', name: 'Acceptance Criteria', schema: { type: 'string' } },
        { id: 'summary', name: 'Summary', schema: { type: 'string' } },
      ];
    }
    // Editmeta HARUS dicek sebelum GET issue biasa: path-nya juga diawali
    // '/rest/api/3/issue/'. Fixture ini hanya punya satu field story point
    // (customfield_10016) dan field itu bisa diedit di issue.
    if (method === 'GET' && path.includes('/editmeta')) {
      return {
        fields: {
          summary: { required: false, schema: { type: 'string' } },
          customfield_10016: { required: false, schema: { type: 'number' } },
          customfield_10099: { required: false, schema: { type: 'string' } },
        },
      };
    }
    if (method === 'POST' && path === '/rest/api/3/search/jql') {
      let list = jiraIssues;
      if (body.jql.includes('statusCategory != Done')) {
        list = jiraIssues.filter((i) => i.fields.status.statusCategory.key !== 'done');
      }
      if (body.jql.includes('statusCategory = Done')) {
        list = jiraIssues.filter((i) => i.fields.status.statusCategory.key === 'done');
      }
      return { issues: list, isLast: true };
    }
    if (method === 'GET' && path.startsWith('/rest/api/3/issue/')) {
      const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('?')[0]);
      const found = jiraIssues.find((i) => i.key === key);
      if (!found) throw new Error(`Jira GET ${path} failed (404)`);
      return found;
    }
    if (method === 'GET' && path.startsWith('/rest/agile/1.0/board?')) {
      return { values: boards };
    }
    if (method === 'GET' && path.includes('/sprint?state=closed')) {
      return { values: [
        { id: 10, name: 'Sprint 1', state: 'closed' },
        { id: 11, name: 'Sprint 2', state: 'closed' },
      ] };
    }
    if (method === 'GET' && path.includes('/sprint?state=active,future')) {
      return { values: [{ id: 20, name: 'Sprint 3', state: 'future' }] };
    }
    if (method === 'GET' && path.includes('/sprint/10/issue')) {
      return { issues: jiraIssues.slice(0, 6) }; // SR-1..SR-6 Done: 5+5+3+8+3+3 = 27
    }
    if (method === 'GET' && path.includes('/sprint/11/issue')) {
      return { issues: jiraIssues.slice(0, 3) }; // SR-1..SR-3 Done: 5+5+3 = 13
    }
    // GET isi sprint lain (verifikasi addIssuesToSprint): kembalikan issue
    // yang tercatat lewat POST ke sprint itu (di bawah).
    if (method === 'GET' && /\/sprint\/\d+\/issue/.test(path)) {
      const sprintId = path.match(/\/sprint\/(\d+)\/issue/)[1];
      const keys = sprintMembers.get(sprintId) || [];
      return {
        issues: keys.map((k) => {
          const found = jiraIssues.find((i) => i.key === k);
          return found || { key: k, fields: { status: { statusCategory: { key: 'new' } } } };
        }),
      };
    }
    // PUT issue: PERSISTEN — ubah store supaya GET berikutnya (verifikasi
    // applyEstimate) membaca nilai yang baru ditulis, seperti API asli.
    if (method === 'PUT' && path.startsWith('/rest/api/3/issue/')) {
      const key = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('?')[0]);
      const found = jiraIssues.find((i) => i.key === key);
      if (found && body && body.fields) Object.assign(found.fields, body.fields);
      return null;
    }
    // POST tambah issue ke sprint: catat anggotanya (lihat GET di atas).
    if (method === 'POST' && path.endsWith('/issue')) {
      const sprintId = (path.match(/\/sprint\/(\d+)\/issue/) || [])[1];
      if (sprintId && body && Array.isArray(body.issues)) {
        const cur = sprintMembers.get(sprintId) || [];
        for (const k of body.issues) if (!cur.includes(k)) cur.push(k);
        sprintMembers.set(sprintId, cur);
      }
      return null;
    }
    if (method === 'POST' && path === '/rest/agile/1.0/sprint') {
      return { id: 21, name: 'Sprint Ready 2026-12-10', state: 'future' };
    }
    throw new Error(`unexpected request ${method} ${path}`);
  }
  return { request, calls };
}

describe('jira: normalisasi JSON Jira -> engine', () => {
  it('adfToText: teks dari dokumen ADF bertingkat', () => {
    const adf = {
      type: 'doc', version: 1,
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }] },
      ],
    };
    const text = jira.adfToText(adf);
    assert.match(text, /Title/);
    assert.match(text, /Hello world/);
    assert.match(text, /one/);
    assert.equal(jira.adfToText(null), '');
    assert.equal(jira.adfToText('plain'), 'plain');
  });

  it('normalizeIssue: Done dari statusCategory, story point & AC dari custom field', () => {
    const n = jira.normalizeIssue(toJiraJson(byKey('SR-1')),
      { storyPoints: 'customfield_10016', acceptanceCriteria: 'customfield_10099' });
    assert.equal(n.key, 'SR-1');
    assert.equal(n.status, 'Done');
    assert.equal(n.storyPoints, 5);
    assert.equal(n.acceptanceCriteria, 'Reset link expires after 1 hour; link works once.');
    assert.equal(n.description, 'Users can request a password reset link sent to their email and set a new password.');
    assert.deepEqual(n.components, ['auth']);
    assert.deepEqual(n.labels, ['security']);
    assert.equal(n.resolved, '2026-11-09T15:00:00.000Z');
  });

  it('normalizeIssue: link Blocks inward = blocked by, tanpa story point = null', () => {
    const n = jira.normalizeIssue(toJiraJson(byKey('SR-15')),
      { storyPoints: 'customfield_10016', acceptanceCriteria: 'customfield_10099' });
    assert.equal(n.status, 'To Do');
    assert.equal(n.storyPoints, 13);
    assert.deepEqual(n.links, [{ type: 'blocked by', key: 'SR-8' }]);
    const n7 = jira.normalizeIssue(toJiraJson(byKey('SR-7')),
      { storyPoints: 'customfield_10016', acceptanceCriteria: 'customfield_10099' });
    assert.equal(n7.storyPoints, null);
  });

  it('discoverFields: story point + AC ditemukan dari daftar field', async () => {
    const { request } = makeFake();
    const ids = await jira.discoverFields(request);
    assert.deepEqual(ids, {
      storyPoints: 'customfield_10016',
      storyPointCandidates: ['customfield_10016'],
      storyPointCandidateNames: { customfield_10016: 'story point estimate' },
      acceptanceCriteria: 'customfield_10099',
      sprintField: null,
    });
  });
});

describe('service: getBacklogReadiness', () => {
  it('14 item backlog, duplikat 2 pasang, stale 2 item, SR-9 readiness 100', async () => {
    const { request } = makeFake();
    const r = await service.getBacklogReadiness(request, { projectKey: 'SR', now: NOW });
    assert.equal(r.projectKey, 'SR');
    assert.equal(r.total, 14);
    assert.equal(r.counts.ready + r.counts['almost-ready'] + r.counts['needs-work'] + r.counts['not-ready'], 14);
    assert.deepEqual(r.duplicates.map((p) => [p.a, p.b]), [['SR-9', 'SR-10'], ['SR-12', 'SR-13']]);
    assert.deepEqual(r.stale.map((s) => s.key), ['SR-14', 'SR-20']);
    const sr9 = r.items.find((i) => i.key === 'SR-9');
    assert.equal(sr9.readiness.score, 100);
    assert.equal(sr9.readiness.band, 'ready');
    const sr7 = r.items.find((i) => i.key === 'SR-7');
    assert.equal(sr7.estimate.suggestedPoints, 5);
    assert.equal(sr7.estimate.evidence[0].key, 'SR-1');
  });

  it('projectKey kosong -> error, bukan hasil kosong', async () => {
    const { request } = makeFake();
    await assert.rejects(
      service.getBacklogReadiness(request, { projectKey: ' ', now: NOW }),
      /projectKey is required/,
    );
  });
});

describe('service: suggestEstimateFor', () => {
  it('SR-7 -> 5 poin, bukti SR-1, currentPoints null', async () => {
    const { request } = makeFake();
    const r = await service.suggestEstimateFor(request, { issueKey: 'SR-7', now: NOW });
    assert.equal(r.issueKey, 'SR-7');
    assert.equal(r.currentPoints, null);
    assert.equal(r.estimate.suggestedPoints, 5);
    assert.equal(r.estimate.evidence[0].key, 'SR-1');
  });

  it('SR-17 sudah punya estimasi -> estimate null, currentPoints 2', async () => {
    const { request } = makeFake();
    const r = await service.suggestEstimateFor(request, { issueKey: 'SR-17', now: NOW });
    assert.equal(r.currentPoints, 2);
    assert.equal(r.estimate, null);
  });

  it('issue tidak ada -> error Jira 404 diteruskan', async () => {
    const { request } = makeFake();
    await assert.rejects(
      service.suggestEstimateFor(request, { issueKey: 'SR-999', now: NOW }),
      /404/,
    );
  });
});

describe('service: findDuplicatesIn + proposeSprintFor', () => {
  it('duplikat 2 pasang + stale SR-14 & SR-20', async () => {
    const { request } = makeFake();
    const r = await service.findDuplicatesIn(request, { projectKey: 'sr', now: NOW });
    assert.equal(r.projectKey, 'SR'); // project key dinormalisasi ke huruf besar
    assert.equal(r.pairs.length, 2);
    assert.deepEqual(r.stale.map((s) => s.key), ['SR-14', 'SR-20']);
    assert.equal(r.total, 14);
  });

  it('kapasitas 21 -> rencana 20 poin, 5 item, deferred beralasan', async () => {
    const { request } = makeFake();
    const r = await service.proposeSprintFor(request, { projectKey: 'SR', capacity: 21, now: NOW });
    assert.equal(r.capacity, 21);
    assert.equal(r.totalPoints, 20);
    assert.deepEqual(r.planned.map((p) => p.key), ['SR-9', 'SR-12', 'SR-17', 'SR-11', 'SR-20']);
    assert.ok(r.deferred.find((d) => d.key === 'SR-15' && /Blocked by SR-8/.test(d.reason)));
    assert.ok(r.deferred.find((d) => d.key === 'SR-7' && /No story point/.test(d.reason)));
  });

  it('tanpa kapasitas -> velocity dari sprint tertutup: median(27, 13) = 20', async () => {
    const { request } = makeFake();
    const r = await service.proposeSprintFor(request, { projectKey: 'SR', now: NOW });
    assert.equal(r.capacity, 20);
    assert.equal(r.velocityUsed, 20);
    assert.equal(r.totalPoints, 20);
    assert.deepEqual(r.planned.map((p) => p.key), ['SR-9', 'SR-12', 'SR-17', 'SR-11', 'SR-20']);
  });
});

describe('service: getIssueReadiness', () => {
  it('SR-8 -> 45, not-ready, cek gagal AC + estimasi', async () => {
    const { request } = makeFake();
    const r = await service.getIssueReadiness(request, { issueKey: 'SR-8', now: NOW });
    assert.equal(r.key, 'SR-8');
    assert.equal(r.readiness.score, 45);
    assert.equal(r.readiness.band, 'not-ready');
    assert.deepEqual(
      r.readiness.checks.filter((c) => !c.passed).map((c) => c.id),
      ['acceptance-criteria', 'estimate'],
    );
  });

  it('SR-10 duplikat SR-9, SR-15 diblokir SR-8', async () => {
    const { request } = makeFake();
    const r10 = await service.getIssueReadiness(request, { issueKey: 'SR-10', now: NOW });
    assert.deepEqual(r10.duplicateOf.map((d) => d.key), ['SR-9']);
    const r15 = await service.getIssueReadiness(request, { issueKey: 'SR-15', now: NOW });
    assert.equal(r15.dependencies.isBlocked, true);
    assert.deepEqual(r15.dependencies.unresolvedBlockers.map((b) => b.key), ['SR-8']);
  });
});

describe('jira: tulis (human gate)', () => {
  it('applyEstimate: PUT ke field story point yang ditemukan, kembalikan hasil', async () => {
    const { request, calls } = makeFake();
    const r = await service.applyEstimate(request, 'SR-7', 5);
    assert.deepEqual(r, {
      issueKey: 'SR-7', points: 5, fieldId: 'customfield_10016', cleared: [],
    });
    const put = calls.find((c) => c.method === 'PUT');
    assert.equal(put.path, '/rest/api/3/issue/SR-7');
    assert.deepEqual(put.body, { fields: { customfield_10016: 5 } });
  });

  it('applyEstimate: poin tidak valid (0, -1, 101, string) -> error, tanpa PUT', async () => {
    const { request, calls } = makeFake();
    for (const bad of [0, -1, 101, '5', null, NaN]) {
      await assert.rejects(service.applyEstimate(request, 'SR-7', bad), /points must be/);
    }
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 0);
  });

  it('applyEstimate: field story point tidak ada di site -> error jelas', async () => {
    const { request } = makeFake();
    // Fake tanpa field story point: timpa discover lewat request tiruan.
    const noSpRequest = async (method, path, body) => {
      if (method === 'GET' && path === '/rest/api/3/field') {
        return [{ id: 'summary', name: 'Summary', schema: { type: 'string' } }];
      }
      return request(method, path, body);
    };
    await assert.rejects(
      service.applyEstimate(noSpRequest, 'SR-7', 5),
      /Story point field not found/,
    );
  });

  it('addIssuesToSprint: pakai sprint future, POST daftar issue', async () => {
    const { request, calls } = makeFake();
    const r = await service.addIssuesToSprint(request, 'SR', ['SR-9', 'SR-12']);
    assert.equal(r.sprintId, 20);
    assert.equal(r.sprintName, 'Sprint 3');
    assert.deepEqual(r.moved, ['SR-9', 'SR-12']);
    const post = calls.find((c) => c.method === 'POST' && c.path.includes('/sprint/20/issue'));
    assert.deepEqual(post.body, { issues: ['SR-9', 'SR-12'] });
  });

  it('addIssuesToSprint: tanpa sprint -> buat sprint baru lalu isi', async () => {
    const fake = makeFake();
    const noSprintRequest = async (method, path, body) => {
      if (method === 'GET' && path.includes('/sprint?state=active,future')) {
        return { values: [] };
      }
      return fake.request(method, path, body);
    };
    const r = await service.addIssuesToSprint(noSprintRequest, 'SR', ['SR-9']);
    assert.equal(r.sprintId, 21);
    assert.match(r.sprintName, /^Sprint Ready /);
    assert.deepEqual(r.moved, ['SR-9']);
  });

  it('addIssuesToSprint: daftar kosong -> error, tanpa panggilan tulis', async () => {
    const { request, calls } = makeFake();
    await assert.rejects(service.addIssuesToSprint(request, 'SR', []), /non-empty array/);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  });
});

describe('jira: fetchVelocity', () => {
  it('median sprint tertutup (27, 13) = 20', async () => {
    const { request } = makeFake();
    assert.equal(await jira.fetchVelocity(request, 'SR'), 20);
  });

  it('tidak ada board -> null, bukan error', async () => {
    const { request } = makeFake({ boards: [] });
    assert.equal(await jira.fetchVelocity(request, 'SR'), null);
  });
});
