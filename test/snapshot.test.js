'use strict';
// 가짜 노션·가짜 Cloud Storage로 서버를 실제로 띄워, 꺼졌다 켜진 뒤 지난 결과가 먼저 나오는지 확인한다.
const assert = require('assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const KEY = 'snapshot-test-key-1234';
let object = null, writes = 0, calls = 0, gcsDown = false, notionDelay = 0, notionDown = false;
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
const listen = (fn) => new Promise((r) => { const s = http.createServer(fn).listen(0, '127.0.0.1', () => r(s)); });
const base = (s) => `http://127.0.0.1:${s.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const gcs = await listen(async (req, res) => {
    const b = await body(req);
    calls++;
    if (req.url.startsWith('/computeMetadata')) return res.end('{"access_token":"t","expires_in":3600}');
    if (gcsDown) { res.writeHead(500); return res.end(); }
    assert.strictEqual(req.headers.authorization, 'Bearer t');
    if (req.method === 'POST') { object = b; writes++; return res.end('{}'); }
    if (!object) { res.writeHead(404); return res.end(); }
    res.end(object);
  });
  const names = ['학생', '학원', '시작일', '종료일', '학생 이름', '급여 연결', '수업일', '변동유형', '학원 이름', '1회 시간', '급여 적용상태'];
  const notion = await listen(async (req, res) => {
    calls++;
    await body(req);
    await sleep(notionDelay);
    if (notionDown) { res.writeHead(400); return res.end('{}'); }
    res.end(JSON.stringify(req.url.includes('/query') ? { results: [], has_more: false } : { properties: Object.fromEntries(names.map((n) => [n, { id: n }])) }));
  });
  let child, port = 18000 + (process.pid % 2000);
  const start = async (bucket = 'b') => {
    port++;
    child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { stdio: 'ignore', env: { ...process.env, PORT: port, DASHBOARD_KEY: KEY, NOTION_TOKEN: 'x', NOTION_BASE: base(notion), GCS_BASE: base(gcs), METADATA_BASE: base(gcs), SNAPSHOT_BUCKET: bucket } });
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/ping`); return; } catch (e) { await sleep(30); } }
    throw new Error('서버가 켜지지 않음');
  };
  const stop = () => new Promise((r) => { child.once('exit', r); child.kill(); });
  const get = async (q = '') => { const t = Date.now(); const r = await fetch(`http://127.0.0.1:${port}/api/data?key=${KEY}${q}`); return { status: r.status, ms: Date.now() - t, d: await r.json() }; };
  try {
    // 1. 저장분이 없으면 노션을 읽고 저장한다
    await start();
    await sleep(200);
    assert.strictEqual(calls, 0); // 요청이 오기 전에는 아무것도 읽지 않는다
    assert.strictEqual((await get()).status, 200);
    assert.strictEqual(writes, 1);
    assert.ok(!object.includes(KEY));
    await stop();
    // 2. 꺼졌다 켜지면, 노션이 느려도 지난 결과가 먼저 나오고 이어서 최신 값으로 바뀐다(파일도 덮어쓴다)
    const old = JSON.parse(object);
    old.at -= 24 * 3600 * 1000;
    object = JSON.stringify(old);
    notionDelay = 700;
    await start();
    const a = await get();
    assert.ok(a.ms < 600, `지난 결과가 늦음: ${a.ms}ms`);
    assert.strictEqual(a.d.updatedAt, new Date(old.at).toISOString());
    assert.strictEqual(a.d.refreshing, true);
    const b = await get('&refresh=1');
    assert.ok(Date.parse(b.d.updatedAt) > old.at + 1000);
    assert.strictEqual(JSON.parse(object).at, Date.parse(b.d.updatedAt));
    await stop();
    // 3. 노션 읽기에 실패하면 저장분을 덮어쓰지 않고 지난 결과를 보여 준다
    notionDelay = 0; notionDown = true;
    const kept = object;
    await start();
    const c = await get('&refresh=1');
    assert.strictEqual(object, kept);
    assert.strictEqual(c.d.stale, true);
    await stop();
    // 저장분 읽기가 한 번 실패해도 다음 요청에서 다시 읽는다
    gcsDown = true;
    await start();
    assert.strictEqual((await get()).status, 502);
    gcsDown = false;
    const r = await get();
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.updatedAt, new Date(JSON.parse(kept).at).toISOString());
    await stop();
    // 4. 저장 공간이 고장 나거나 형식이 다른 파일이어도 대시보드는 동작한다
    notionDown = false; gcsDown = true;
    await start();
    assert.strictEqual((await get()).status, 200);
    await stop();
    gcsDown = false; object = '{"version":0,"at":1,"data":{}}';
    await start();
    assert.ok((await get()).d.headcount);
    await stop();
    // 5. SNAPSHOT_BUCKET이 없으면 저장하지 않는다
    const n = writes;
    await start('');
    assert.strictEqual((await get()).status, 200);
    await stop();
    assert.strictEqual(writes, n);
    console.log('snapshot tests passed');
  } finally {
    if (child.exitCode === null) child.kill();
    gcs.close(); notion.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
