'use strict';

// Adapter produksi: ubah api.asUser().requestJira menjadi fungsi
// request(method, path, body) yang dipakai src/jira.js.
// Dipakai .asUser() (bukan .asApp()) supaya Jira sendiri yang memeriksa
// hak akses user atas proyek/issue yang diminta.

const api = require('@forge/api');
// `route` adalah named export (template tag) dari @forge/api — WAJIB
// di-import eksplisit. Tanpa ini setiap pemanggilan Jira gagal dengan
// `ReferenceError: route is not defined` (bug E2E: Rovo + semua permukaan
// yang memanggil Jira lewat adapter ini).
const { route } = api;

async function requestJira(method, path, body) {
  const res = await api.asUser().requestJira(route`${path}`, {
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

module.exports = { requestJira };
