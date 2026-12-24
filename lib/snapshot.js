'use strict';
// 마지막 집계 결과를 Cloud Storage의 파일 하나에 덮어써 둔다(서버가 꺼져도 지난 화면을 바로 보여 주기 위해).
// SNAPSHOT_BUCKET이 없으면 아무 일도 하지 않는다. 읽기·쓰기에 실패해도 대시보드는 계속 동작한다.
const BUCKET = process.env.SNAPSHOT_BUCKET;
const OBJECT = 'dashboard.json';
const GCS = process.env.GCS_BASE || 'https://storage.googleapis.com';
const META = process.env.METADATA_BASE || 'http://metadata.google.internal';
const VERSION = 2; // 집계 결과의 형식이 바뀌면 올린다(이전 형식의 파일은 읽지 않는다)

let token = null; // { value, until }
async function auth() {
  if (!token || Date.now() > token.until) {
    const r = await fetch(`${META}/computeMetadata/v1/instance/service-accounts/default/token`, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(`토큰 ${r.status}`);
    const t = await r.json();
    token = { value: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
  }
  return { Authorization: `Bearer ${token.value}` };
}

async function read() {
  if (!BUCKET) return null;
  try {
    const r = await fetch(`${GCS}/storage/v1/b/${BUCKET}/o/${OBJECT}?alt=media`, { headers: await auth(), signal: AbortSignal.timeout(5000) });
    if (r.status === 404) return null; // 아직 저장한 적 없음
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const s = await r.json();
    return s.version === VERSION && s.data && Number.isFinite(s.at) ? { data: s.data, at: s.at } : null;
  } catch (e) {
    console.error('snapshot read failed:', e.message);
    return null;
  }
}

async function write({ data, at }) {
  if (!BUCKET) return;
  try {
    const r = await fetch(`${GCS}/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${OBJECT}`, {
      method: 'POST',
      headers: { ...(await auth()), 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: VERSION, at, data }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    console.error('snapshot write failed:', e.message);
  }
}

module.exports = { read, write };
