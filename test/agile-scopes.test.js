'use strict';

// Regression test ronde 5 bug Approve 10 Des 2026 — scope Agile.
//
// AKAR MASALAH (Forge logs 13:37 WIB, diverifikasi parent):
//   "Agile board config lookup failed for SRD (Authentication Required)
//    — board rule skipped"
//   "Agile estimate endpoint failed for SRD-7 (field customfield_10031):
//    Authentication Required"
// Sementara SEMUA panggilan /rest/api/3/* jalan normal. Penyebabnya
// BUKAN client yang berbeda — semua panggilan, termasuk Agile, lewat
// jalur terautentikasi yang sama (api.asUser().requestJira via
// forge-jira.js; tidak ada fetch mentah di kode). Penyebabnya adalah
// SCOPE: manifest hanya mendeklarasikan classic scopes
// (read:jira-work + write:jira-work), sedangkan Jira Software REST API
// TIDAK mendukung classic scopes sama sekali:
//
//   "Jira Software doesn't support classic scopes. Use granular scopes
//    instead." — developer.atlassian.com/platform/forge/manifest-
//    reference/scopes-product-jsw/
//   "All the Jira Software REST API endpoints require Granular scopes as
//    the Classic scopes are not supported for it."
//   (developer.atlassian.com/cloud/jira/software/rest/introduction/)
//
// Tanpa scope granular, token app ditolak di SEMUA endpoint
// /rest/agile/1.0/* dengan 401 — persis gejala live: aturan board tidak
// pernah jalan (tidak satu pun baris "(board)" di logs) dan endpoint
// estimasi gagal auth.
//
// Scope yang WAJIB ada (satu per endpoint yang dipakai app, dipetakan
// dari dokumentasi resmi Atlassian — JANGAN tambah scope di luar ini
// tanpa kebutuhan, lihat AGENTS.md "Minimise the amount of scopes"):
//   - read:board-scope:jira-software — Get all boards
//     (GET /rest/agile/1.0/board)
//   - read:board-scope.admin:jira-software — Get board configuration
//     (GET /rest/agile/1.0/board/{boardId}/configuration)
//   - read:project:jira — dibutuhkan bersama kedua endpoint board di atas
//   - read:sprint:jira-software — Get all sprints, Get issues for sprint
//     (GET /rest/agile/1.0/board/{boardId}/sprint,
//      GET /rest/agile/1.0/sprint/{sprintId}/issue)
//   - write:sprint:jira-software — Create sprint, Move issues to sprint
//     (POST /rest/agile/1.0/sprint,
//      POST /rest/agile/1.0/sprint/{sprintId}/issue)
//   - write:issue:jira-software — Update issue estimation
//     (PUT /rest/agile/1.0/issue/{issueIdOrKey}/estimation)
//     ("Rank and estimate issues": update issue estimates)
//   - read:issue-details:jira — WAJIB BERSAMA write:issue:jira-software
//     untuk endpoint estimasi di atas. OpenAPI spec resmi
//     (swagger.v3.json, operasi estimateIssueForBoard) mencantumkan
//     security: ["write:issue:jira-software", "read:issue-details:jira"]
//     — token HANYA diterbitkan kalau app punya KEDUA scope itu.
//     Ronde 6 (10 Des 2026): manifest ee9b15f tidak punya scope kedua
//     ini, sehingga Forge runtime menolak mengeluarkan token dan
//     requestJira melempar "Authentication Required" — padahal board
//     config GET (yang hanya butuh read scope) jalan normal. Bukti di
//     Forge logs 13:50 WIB.
//
// Tes ini GAGAL di manifest cb3be66 (hanya classic scopes) dan LOLOS
// sesudah ronde 5; GAGAL LAGI di manifest ee9b15f (tanpa
// read:issue-details:jira) dan LOLOS sesudah ronde 6. Parser YAML di
// sini sengaja sederhana (bukan lib eksternal): blok `scopes:` di
// manifest hanya berisi daftar `- scope` + komentar, jadi parser baris
// sudah cukup.
// Jalankan: npm test   (node --test test/)

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Scope granular Jira Software yang WAJIB dideklarasikan app ini.
const REQUIRED_GRANULAR_SCOPES = [
  'read:board-scope:jira-software',
  'read:board-scope.admin:jira-software',
  'read:project:jira',
  'read:sprint:jira-software',
  'write:sprint:jira-software',
  'write:issue:jira-software',
  // Ronde 6: endpoint estimasi butuh scope ini JUGA (bersama
  // write:issue:jira-software) — tanpanya token tidak diterbitkan.
  'read:issue-details:jira',
];

// Classic scopes yang TETAP dibutuhkan panggilan /rest/api/3/*.
const REQUIRED_CLASSIC_SCOPES = [
  'read:jira-work',
  'write:jira-work',
];

// Ambil daftar scope dari blok `scopes:` di manifest.yml.
// Berhenti di baris pertama setelah blok yang bukan item daftar dan
// bukan komentar/baris kosong (mis. kunci `app:` berikutnya).
function readManifestScopes() {
  const text = fs.readFileSync(
    path.join(__dirname, '..', 'manifest.yml'), 'utf8');
  const lines = text.split(/\r?\n/);
  const scopes = [];
  let inScopes = false;
  for (const line of lines) {
    if (!inScopes) {
      if (/^\s*scopes:\s*$/.test(line)) inScopes = true;
      continue;
    }
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
    const m = line.match(/^\s*-\s*([A-Za-z0-9:._-]+)\s*$/);
    if (m) {
      scopes.push(m[1]);
      continue;
    }
    break;
  }
  assert.ok(scopes.length > 0, 'manifest.yml: blok scopes: kosong atau tidak ditemukan');
  return scopes;
}

describe('manifest: scope granular Jira Software untuk endpoint Agile', () => {
  it('mendeklarasikan SEMUA scope granular yang dipakai endpoint Agile', () => {
    const scopes = readManifestScopes();
    for (const scope of REQUIRED_GRANULAR_SCOPES) {
      assert.ok(scopes.includes(scope),
        `manifest.yml: scope ${scope} WAJIB ada — tanpanya endpoint Agile`
        + ' ditolak 401 "Authentication Required" (Jira Software tidak'
        + ' mendukung classic scopes)');
    }
  });

  it('classic scopes untuk /rest/api/3/* tetap ada', () => {
    const scopes = readManifestScopes();
    for (const scope of REQUIRED_CLASSIC_SCOPES) {
      assert.ok(scopes.includes(scope),
        `manifest.yml: scope ${scope} harus tetap ada untuk panggilan platform API`);
    }
  });

  it('tidak ada scope yang duplikat', () => {
    const scopes = readManifestScopes();
    assert.equal(new Set(scopes).size, scopes.length,
      `manifest.yml: scope duplikat: ${scopes.join(', ')}`);
  });
});
