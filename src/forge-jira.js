'use strict';

// Adapter produksi: ubah api.asUser().requestJira menjadi fungsi
// request(method, path, body) yang dipakai src/jira.js.
// Dipakai .asUser() (bukan .asApp()) supaya Jira sendiri yang memeriksa
// hak akses user atas proyek/issue yang diminta.

const api = require('@forge/api');
// `route` adalah named export (template tag) dari @forge/api — WAJIB
// di-import eksplisit. Tanpa ini setiap pemanggilan Jira gagal dengan
// `ReferenceError: route is not defined` (bug E2E ronde 1: Rovo + semua
// permukaan yang memanggil Jira lewat adapter ini).
const { route } = api;

// ---- Validator `route`: aturan sebenarnya (node_modules/@forge/api/out/safeUrl.js)
// `route` adalah template tag: fragmen literal template DITERUSKAN VERBATIM
// tanpa validasi, tapi tiap NILAI INTERPOLASI divalidasi escapeParameter():
//   - mode path (sebelum '?'/'#' di template): nilai TIDAK BOLEH mengandung
//     '/', '\\', '..' (termasuk varian encode '.%2e', '%2e.', '%2e%2e', dst),
//     '?' atau '#' — kalau ada, melempar
//     "Disallowing path manipulation attempt".
//   - mode query (sesudah '?'/'#' di fragmen template): nilai di-encodeURIComponent.
// Karena itu `route`${path}`` SELALU gagal kalau path mengandung '/' —
// seluruh path jadi satu nilai interpolasi mode path (bug E2E ronde 2:
// semua permukaan gagal di panggilan Jira pertama, discoverFields).
// Yang diizinkan: literal statis di template + nilai dinamis sebagai SATU
// interpolasi per segmen, mis. route`/rest/api/3/issue/${issueKey}`.
//
// buildRoute(path) mengubah path string jadi ReadonlyRoute yang lolos
// validator TANPA mengubah path yang dikirim: pemisah '/' jadi fragmen
// literal template, tiap segmen jadi satu interpolasi yang divalidasi
// `route` (segmen '..' atau '%2e%2e' tetap ditolak). Query string (sesudah
// '?') diteruskan verbatim sebagai fragmen terakhir — nilainya sudah
// di-encodeURIComponent di src/jira.js, jadi encode ulang justru merusak
// (double-encoding). Fragmen literal tidak divalidasi, tapi di sini fragmen
// HANYA berisi '/' dan query yang sudah di-encode — bukan nilai mentah user.
function buildRoute(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new Error(`Jira path must be an absolute path string, got: ${String(path).slice(0, 80)}`);
  }
  const qIndex = path.indexOf('?');
  const pathPart = qIndex === -1 ? path : path.slice(0, qIndex);
  const queryPart = qIndex === -1 ? '' : path.slice(qIndex);
  const segments = pathPart.slice(1).split('/');
  // strings.length harus = segments.length + 1: '/' di depan tiap segmen,
  // lalu fragmen terakhir (query verbatim, atau '' kalau tanpa query).
  const strings = segments.map(() => '/');
  strings.push(queryPart);
  return route(strings, ...segments);
}

async function requestJira(method, path, body) {
  const res = await api.asUser().requestJira(buildRoute(path), {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Jira ${method} ${path} failed (${res.status}): ${String(text).slice(0, 200)}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

module.exports = { requestJira, buildRoute };
