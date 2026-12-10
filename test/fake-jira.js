'use strict';

// Fake Jira bersama buat test Sprint Ready — node:test stdlib saja.
// Fixture demo-issues diubah ke bentuk JSON Jira REST API v3 (ADF
// description, statusCategory, issuelinks, custom field story point +
// acceptance criteria), lalu dicek round-trip-nya.
// Dipakai test/handlers.test.js (service + klien Jira) dan
// test/backend.test.js (adapter forge-jira + handler resolver).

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
// request(method, path, body) -> JSON Jira. Mencatat semua panggilan di
// `calls` supaya test bisa menegaskan path/method/body yang dikirim.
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

module.exports = { fixture, NOW, byKey, toJiraJson, makeFake };
