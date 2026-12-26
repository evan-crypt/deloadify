import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readConfig, readRewards } from '../src/config.js';
import { History } from '../src/history.js';
import { sign, verify } from '../src/jwt.js';
import { clean, env, listen, start, stopAll } from './helpers.js';

const hour = 3_600_000;
const admin = { 'x-admin-key': env.ADMIN_KEY };
const run = promisify(execFile);

after(stopAll);

test('a clean headset logs in and joins Photon once per ticket', async () => {
  const app = await start();
  const { status, body } = await app.login();
  assert.equal(status, 200);
  assert.equal(body.playfab.id, 'PF-meta-42');
  assert.ok(body.beatEvery >= 360 && body.beatEvery <= 720);

  const { ticket } = (await app.post('/v1/ticket', {}, app.bearer(body.token))).body;
  assert.deepEqual(await app.photon(ticket), { ResultCode: 1, UserId: 'PF-meta-42' });
  assert.equal((await app.photon(ticket)).ResultCode, 2);
});

test('Photon refuses wrong keys, game tokens and late tickets', async () => {
  const app = await start();
  const { token } = (await app.login()).body;
  const { ticket } = (await app.post('/v1/ticket', {}, app.bearer(token))).body;
  assert.equal((await app.photon(ticket, 'wrong')).ResultCode, 3);
  assert.equal((await app.photon(token)).ResultCode, 2);
  assert.equal((await app.photon('')).ResultCode, 2);
  app.state.now += 61_000;
  assert.equal((await app.photon(ticket)).ResultCode, 2);
});

const badClaims = {
  'rooted device': (c) => (c.device_state.device_integrity_state = 'Basic'),
  'unlocked bootloader': (c) => (c.device_state.device_integrity_state = 'NotTrusted'),
  'missing device state': (c) => delete c.device_state,
  'missing device id': (c) => delete c.device_state.unique_id,
  'sideloaded app': (c) => (c.app_state.app_integrity_state = 'NotRecognized'),
  'wrong signature': (c) => (c.app_state.package_cert_sha256_digest = ['cd'.repeat(32)]),
  'wrong package': (c) => (c.app_state.package_id = 'com.other.game'),
  'wrong nonce': (c) => (c.request_details.nonce = 'x'.repeat(64)),
  'old attestation': (c) => (c.request_details.timestamp -= 301),
  'expired attestation': (c) => (c.request_details.exp = c.request_details.timestamp),
  'missing timestamps': (c) => (c.request_details = { nonce: c.request_details.nonce }),
};
for (const [name, edit] of Object.entries(badClaims)) {
  test(`login refuses: ${name}`, async () => {
    const app = await start();
    assert.deepEqual(await app.login({ edit }), { status: 403, body: { error: 'rejected' } });
  });
}

const badReports = {
  'su found': { ...clean, root: ['/system/xbin/su'] },
  'frida found': { ...clean, hooks: ['frida-agent-64.so'] },
  'injected library': { ...clean, libs: ['/data/local/tmp/mod.so'] },
  'changed game code': { ...clean, patched: ['/data/app/x/base.apk'] },
  'injected code memory': { ...clean, exec: ['unnamed memory'] },
  'scan that misses a decoy': { ...clean, drill: ['thread'] },
  'scan from an older request': { ...clean, code: 'a1b2c3d4e5f6' },
  'debugger attached': { ...clean, traced: true },
  'scan failed': { ...clean, scanned: false },
  'missing hooks list': { ...clean, hooks: undefined },
  'empty report': {},
  'null report': 'null',
  'broken report': '{',
};
for (const [name, report] of Object.entries(badReports)) {
  test(`login refuses: ${name}`, async () => {
    const app = await start();
    assert.equal((await app.login({ report })).status, 403);
  });
}

test('a report or user changed after attestation is refused', async () => {
  const app = await start();
  const dirty = await app.proof({ report: { ...clean, root: ['/sbin/su'] } });
  dirty.report = JSON.stringify(clean);
  assert.equal((await app.post('/v1/login', dirty)).status, 403);

  const other = await app.proof();
  other.userId = '43';
  assert.equal((await app.post('/v1/login', other)).status, 403);
});

test('a proof works once and expires', async () => {
  const app = await start();
  const proof = await app.proof();
  assert.equal((await app.post('/v1/login', proof)).status, 200);
  assert.equal((await app.post('/v1/login', proof)).status, 401);
  const late = await app.proof();
  app.state.now += 121_000;
  assert.equal((await app.post('/v1/login', late)).status, 401);
});

test('forged attestation and wrong user proof are refused', async () => {
  const app = await start();
  assert.equal((await app.post('/v1/login', { ...(await app.proof()), attestation: 'forged' })).status, 403);
  assert.equal((await app.post('/v1/login', { ...(await app.proof()), proof: 'bad' })).status, 403);
  assert.equal((await app.login({ userId: '0' })).status, 400);
});

test('nobody gets in while Meta is down', async () => {
  const app = await start();
  app.state.metaDown = true;
  assert.equal((await app.login()).status, 503);
});

test('sideload mode still checks the certificate', async () => {
  const app = await start({ ALLOW_SIDELOAD: 'true' });
  assert.equal((await app.login({ edit: badClaims['sideloaded app'] })).status, 200);
  assert.equal((await app.login({ edit: badClaims['wrong signature'] })).status, 403);
});

test('old versions are told to update', async () => {
  const app = await start({ MIN_VERSION: '1.10' });
  assert.equal((await app.login()).body.error, 'outdated');
  const edit = (c) => (c.app_state.version = '1.10.0');
  assert.equal((await app.login({ edit })).status, 200);
});

test('a recheck extends the session and a dirty one ends it', async () => {
  const app = await start();
  let { token } = (await app.login()).body;
  app.state.now += 10 * 60_000;
  const beat = await app.post('/v1/beat', await app.proof(), app.bearer(token));
  assert.equal(beat.status, 200);
  app.state.now += 10 * 60_000;
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 401);
  token = beat.body.token;
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 200);

  const dirty = await app.proof({ report: { ...clean, hooks: ['frida'] } });
  assert.equal((await app.post('/v1/beat', dirty, app.bearer(token))).status, 403);
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 401);
});

test('repeated failed scans lock the headset for an hour', async () => {
  const app = await start();
  const dirty = { ...clean, hooks: ['frida-agent-64.so'] };
  for (let i = 0; i < 5; i += 1) assert.equal((await app.login({ report: dirty })).status, 403);
  assert.equal((await app.login()).status, 403);
  assert.equal((await app.login({ device: 'device-2', userId: '7' })).status, 200);
  app.state.now += hour + 1;
  assert.equal((await app.login()).status, 200);
});

test('watch mode logs scan problems but still enforces attestation', async () => {
  const app = await start({ SCAN_MODE: 'watch' });
  assert.equal((await app.login({ report: { ...clean, exec: ['unnamed memory'] } })).status, 200);
  assert.match(app.state.logs[0].reason, /exec: unnamed memory/);
  assert.equal((await app.login({ edit: badClaims['rooted device'] })).status, 403);
});

test('one headset can use five accounts a day', async () => {
  const app = await start();
  for (const userId of ['1', '2', '3', '4', '5', '1']) {
    assert.equal((await app.login({ userId })).status, 200);
  }
  assert.equal((await app.login({ userId: '6' })).status, 403);
});

test('a headset ban follows new accounts and survives a restart', async () => {
  const app = await start();
  app.state.noDeviceBans = true;
  await app.login();
  const ban = { playerId: 'PF-meta-42', reason: 'cheating', device: true };
  const reply = (await app.post('/v1/admin/ban', ban, admin)).body;
  assert.equal(reply.device, 'banned');
  assert.match(reply.meta, /not banned/);
  assert.equal((await app.login({ userId: '99' })).body.error, 'banned');

  const next = await start();
  next.state.title = app.state.title;
  assert.equal((await next.login({ userId: '99' })).body.error, 'banned');
  await app.post('/v1/admin/unban', { playerId: 'PF-meta-42' }, admin);
  assert.equal((await app.login({ userId: '99' })).status, 200);
});

test('reports from enough different headsets suspend a player', async () => {
  const app = await start({ REPORTS_TO_KICK: '2' });
  const join = async (id) => (await app.login({ userId: id, device: `device-${id}` })).body.token;
  const [cheater, first, second] = [await join('1'), await join('2'), await join('3')];
  const report = (token) =>
    app.post('/v1/report', { playerId: 'PF-meta-1', kind: 'speed' }, app.bearer(token));
  await report(first);
  await report(second);
  await app.hook('join', 'PF-meta-1', 'other');
  await app.hook('join', 'PF-meta-2');
  await app.hook('join', 'PF-meta-3');
  await report(first);
  await report(second);
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(cheater))).status, 200);
  await app.hook('join', 'PF-meta-1');
  await report(cheater);
  await report(first);
  await report(first);
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(cheater))).status, 200);
  await report(second);
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(cheater))).status, 401);
  assert.equal((await app.login({ userId: '1', device: 'device-1' })).body.error, 'suspended');
  assert.equal((await app.login({ userId: '9', device: 'device-1' })).body.error, 'suspended');
  app.state.now += 31 * 60_000;
  assert.equal((await app.login({ userId: '1', device: 'device-1' })).status, 200);
});

test('a second login replaces the first', async () => {
  const app = await start();
  const first = (await app.login()).body.token;
  await app.login();
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(first))).status, 401);
});

test('players without rechecks are listed as dead after the start grace', async () => {
  const app = await start();
  const ids = { ids: ['PF-meta-42', 'PF-meta-7'] };
  let { token } = (await app.login()).body;
  assert.deepEqual((await app.post('/v1/players', ids, app.bearer(token))).body, { dead: [], recheck: false });
  app.state.now += 16 * 60_000;
  ({ token } = (await app.login()).body);
  assert.deepEqual((await app.post('/v1/players', ids, app.bearer(token))).body, { dead: ['PF-meta-7'], recheck: false });
});

test('rewards pay once per period, even in parallel', async () => {
  const app = await start();
  const { token } = (await app.login()).body;
  const claim = () => app.post('/v1/claim', { id: 'daily', amount: 9999 }, app.bearer(token));
  const statuses = (await Promise.all([claim(), claim(), claim()])).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409, 409]);
  assert.equal(app.state.balance, 100);
  for (const id of ['__proto__', 'constructor', 'weekly', 5]) {
    assert.equal((await app.post('/v1/claim', { id }, app.bearer(token))).status, 400);
  }
  app.state.now += 24 * hour;
  const fresh = (await app.login()).body.token;
  assert.equal((await app.post('/v1/claim', { id: 'daily' }, app.bearer(fresh))).body.balance, 200);
});

test('a ban ends the session, blocks login and can be undone', async () => {
  const app = await start();
  const { token } = (await app.login()).body;
  const ban = { playerId: 'PF-meta-42', reason: 'cheating', hours: 2, device: true };
  assert.equal((await app.post('/v1/admin/ban', ban)).status, 403);
  assert.equal((await app.post('/v1/admin/ban', ban, admin)).body.banId, 'ban-1');
  assert.equal(app.state.deviceBans[0].unique_id, 'device-1');
  assert.equal(app.state.deviceBans[0].remaining_time_in_minute, '120');
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 401);
  assert.equal((await app.login()).body.error, 'banned');
  await app.post('/v1/admin/unban', { playerId: 'PF-meta-42', banId: 'ban-1' }, admin);
  assert.equal((await app.login()).status, 200);
});

test('editor login needs DEV_KEY and is off without it', async () => {
  const app = await start();
  const dev = (key) => app.post('/v1/dev-login', { name: 'sam', version: '1.2.0' }, { 'x-dev-key': key });
  assert.equal((await dev(env.DEV_KEY)).body.playfab.id, 'PF-dev-sam');
  assert.equal((await dev('wrong')).status, 403);
  const live = await start({ DEV_KEY: '' });
  assert.equal((await live.post('/v1/dev-login', { name: 'sam', version: '1.2.0' }, { 'x-dev-key': '' })).status, 403);
});

test('JWTs refuse changes, other algorithms, audiences and secrets', () => {
  const token = sign({ sub: 'a' }, 'game', 60, 'secret', 0);
  const [head, body, mac] = token.split('.');
  const swap = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.equal(verify(token, 'game', 'secret', 0).sub, 'a');
  assert.equal(verify(token, 'photon', 'secret', 0), null);
  assert.equal(verify(token, 'game', 'other', 0), null);
  assert.equal(verify(token, 'game', 'secret', 60_000), null);
  assert.equal(verify(`${head}.${swap({ sub: 'b' })}.${mac}`, 'game', 'secret', 0), null);
  assert.equal(verify(`${swap({ alg: 'none' })}.${body}.`, 'game', 'secret', 0), null);
});

test('bad requests, floods and secrets are handled', async () => {
  const app = await start();
  const raw = await fetch(`${app.url}/v1/login`, { method: 'POST', body: '{' });
  assert.equal(raw.status, 400);
  const big = await fetch(`${app.url}/v1/login`, { method: 'POST', body: 'x'.repeat(70_000) });
  assert.equal(big.status, 413);
  assert.equal((await fetch(`${app.url}/nope`)).status, 404);
  let last;
  for (let i = 0; i < 121; i += 1) last = await app.post('/v1/challenge');
  assert.equal(last.status, 429);
  await app.photon('secret-ticket', 'secret-key');
  assert.doesNotMatch(JSON.stringify(app.state.logs), /secret-/);
});

test('config lists every problem', () => {
  assert.throws(() => readConfig({ JWT_SECRET: 'short' }), /META_APP_ID is missing[\s\S]*JWT_SECRET must be/);
  assert.ok(readRewards().daily);
});

test('lockdown blocks client APIs and keeps old rules', async () => {
  const app = await start();
  const old = { Resource: 'pfrn:api--*', Effect: 'Allow', Action: '*', Principal: '*' };
  app.state.policy = [old];
  const script = new URL('../scripts/lockdown.js', import.meta.url).pathname;
  const options = { env: { ...process.env, ...env, PLAYFAB_URL: app.state.playfabUrl } };
  assert.match((await run('node', [script], options)).stdout, /160 blocked now/);
  assert.match((await run('node', [script], options)).stdout, /\(0 blocked now, 0 reopened/);
  assert.deepEqual(app.state.policy[0], old);
  assert.equal(app.state.policy.length, 161);
  const shut = { ...app.state.policy[1], Resource: 'pfrn:api--/Client/GetTime' };
  app.state.policy.push(shut);
  assert.match((await run('node', [script], options)).stdout, /1 reopened/);
  assert.deepEqual(app.state.policy[0], old);
  assert.equal(app.state.policy.length, 161);
});

test('requests need a fresh signature from the same headset', async () => {
  const app = await start();
  const { token } = (await app.login()).body;
  const auth = app.bearer(token);
  const send = async (headers, body = '{}', path = '/v1/ticket') =>
    (await fetch(app.url + path, { method: 'POST', headers: { ...auth, ...headers }, body })).status;
  assert.equal(await send({}), 401);
  assert.equal(await send({ 'x-call': 'a'.repeat(20), 'x-sign': 'nope' }), 401);

  const thief = await start();

  const signed = await app.sign('/v1/ticket', token);
  assert.equal(await send(signed, '{"a":1}'), 401);
  assert.equal(await send(signed, '{}', '/v1/claim'), 401);
  assert.equal(await send(await thief.sign('/v1/ticket', token)), 401);
  assert.equal(await send(signed), 200);
  assert.equal(await send(signed), 401);
});

test('a swapped or broken key is refused', async () => {
  const app = await start();
  const other = await (await start()).proof();
  assert.equal((await app.post('/v1/login', { ...(await app.proof()), key: other.key })).status, 403);
  assert.equal((await app.post('/v1/login', { ...(await app.proof()), key: 'abc' })).status, 400);
  assert.equal((await app.post('/v1/login', { ...(await app.proof()), key: undefined })).status, 400);
});

test('Photon webhooks need the key and keep dead players out', async () => {
  const app = await start();
  await app.login();
  assert.equal(await app.hook('before', 'PF-meta-42', 'lobby', 'wrong'), 3);
  assert.equal(await app.hook('before', 'PF-meta-7'), 0);
  app.state.now += 16 * 60_000;
  assert.equal(await app.hook('before', 'PF-meta-42'), 1);
  await app.login();
  assert.equal(await app.hook('before', 'PF-meta-42'), 0);
  assert.equal(await app.hook('close', undefined), 0);
});

test('honest players move to the same secret room', async () => {
  const app = await start();
  app.state.now += 16 * 60_000;
  const join = async (id) => (await app.login({ userId: id, device: `device-${id}` })).body.token;
  const [first, second] = [await join('1'), await join('2')];
  const move = async (token, ids) =>
    (await app.post('/v1/move', { room: 'lobby', ids }, app.bearer(token))).body.room;
  assert.equal(await move(first, ['PF-meta-2']), '');
  const room = await move(first, ['PF-meta-9']);
  assert.match(room, /^[0-9a-f-]{36}$/);
  assert.equal(await move(second, ['PF-meta-9']), room);
  await app.hook('join', 'PF-meta-2', 'elsewhere');
  assert.notEqual(await move(second, ['PF-meta-9']), room);
});

test('sessions, strikes and history survive a restart', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'deloadify-'));
  try {
    const app = await start({ DATA_DIR: folder });
    await app.login();
    for (let i = 0; i < 5; i += 1) {
      await app.login({ report: { ...clean, hooks: ['frida'] }, device: 'device-9', userId: '9' });
    }
    app.service.history.close();
    const next = await start({ DATA_DIR: folder });
    assert.ok(next.service.players.get('PF-meta-42'));
    assert.equal((await next.login({ device: 'device-9', userId: '9' })).status, 403);
    const { players } = (await next.post('/v1/admin/review', {}, admin)).body;
    assert.equal(players[0].playerId, 'meta-9');
    assert.equal(players[0].score, 100);
    next.service.history.close();
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('failed scans cannot be blamed on another account', async () => {
  const app = await start();
  const dirty = await app.proof({ report: { ...clean, hooks: ['frida'] } });
  await app.post('/v1/login', { ...dirty, proof: 'bad' });
  assert.deepEqual((await app.post('/v1/admin/review', {}, admin)).body.players, []);
});

test('a ban wave bans everyone in the queue', async () => {
  const app = await start();
  const { token } = (await app.login()).body;
  const ban = { playerId: 'PF-meta-42', reason: 'cheating', later: true };
  assert.deepEqual((await app.post('/v1/admin/ban', ban, admin)).body, { queued: true });
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 200);
  assert.equal((await app.post('/v1/admin/wave')).status, 403);
  assert.deepEqual((await app.post('/v1/admin/wave', {}, admin)).body, {
    banned: ['PF-meta-42'],
    failed: [],
  });
  assert.equal((await app.login()).body.error, 'banned');
  assert.deepEqual((await app.post('/v1/admin/wave', {}, admin)).body, { banned: [], failed: [] });
});

test('the review page loads without showing data', async () => {
  const app = await start();
  const page = await fetch(`${app.url}/admin`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await app.post('/v1/admin/review')).status, 403);
});

test('live rules watch first and block when told to', async () => {
  const app = await start();
  const setRule = (mode, rule = 'libcheatmenu') => app.post('/v1/admin/rule', { rule, mode }, admin);
  assert.equal((await setRule('watch', 'a|b\nc')).status, 400);
  await setRule('watch');
  assert.equal((await app.post('/v1/challenge')).body.rules, 'libcheatmenu');
  const report = { ...clean, rules: ['libcheatmenu'] };
  assert.equal((await app.login({ report })).status, 200);
  const { players } = (await app.post('/v1/admin/review', {}, admin)).body;
  assert.match(players[0].events[0].reason, /libcheatmenu/);
  await setRule('block');
  assert.equal((await app.login({ report })).status, 403);
  await setRule('off');
  assert.equal((await app.login({ report })).status, 200);
});

test('changed, missing and extra game files are refused', async () => {
  const app = await start();
  const folder = mkdtempSync(join(tmpdir(), 'deloadify-'));
  const chunk = 1_048_576;
  const data = randomBytes(chunk * 2 + 500);
  const path = join(folder, 'main.1.obb');
  writeFileSync(path, data);
  const script = new URL('../scripts/files.js', import.meta.url).pathname;
  const options = { env: { ...process.env, SERVER_URL: app.url, ADMIN_KEY: env.ADMIN_KEY } };
  await run('node', [script, '1.2.0', path], options);
  rmSync(folder, { recursive: true });

  const check = (content, name = 'main.1.obb') => ({ seeds }) => {
    const hashes = seeds.map((seed) => {
      const at = (seed % Math.ceil(content.length / chunk)) * chunk;
      return createHash('sha256').update(content.subarray(at, at + chunk)).digest('base64');
    });
    return { files: [{ name, size: content.length, hashes }] };
  };
  assert.equal((await app.login({ answer: check(data) })).status, 200);
  assert.equal((await app.login()).status, 403);
  assert.equal((await app.login({ answer: check(randomBytes(data.length)) })).status, 403);
  const extra = (asked) => ({ files: [...check(data)(asked).files, ...check(data, 'x.obb')(asked).files] });
  assert.equal((await app.login({ answer: extra })).status, 403);
  const other = (claims) => (claims.app_state.version = '1.3.0');
  assert.equal((await app.login({ edit: other, device: 'device-2' })).status, 200);
});

test('staff keys only allow what their role allows', async () => {
  const app = await start();
  await app.login();
  const add = async (name, role) =>
    ({ 'x-admin-key': (await app.post('/v1/admin/person', { name, role }, admin)).body.key });
  const [viewer, moderator] = [await add('vic', 'viewer'), await add('mo', 'moderator')];
  const ask = async (path, key, body = { playerId: 'PF-meta-42' }) =>
    (await app.post(`/v1/admin/${path}`, body, key)).status;
  assert.equal(await ask('review', viewer), 200);
  assert.equal(await ask('kick', viewer), 403);
  assert.equal(await ask('kick', moderator), 200);
  assert.equal((await app.login()).body.error, 'suspended');
  for (const path of ['rule', 'person', 'files', 'settings']) assert.equal(await ask(path, moderator), 403);
  const { actions, people } = (await app.post('/v1/admin/settings', {}, admin)).body;
  assert.ok(actions.some((item) => item.name === 'mo' && item.action === 'kick'));
  assert.deepEqual(Object.keys(people[0]).sort(), ['name', 'role']);
  await app.post('/v1/admin/person', { name: 'mo', role: 'off' }, admin);
  assert.equal(await ask('review', moderator), 403);
});

test('a forced recheck must be answered within three minutes', async () => {
  const app = await start();
  let { token } = (await app.login()).body;
  const ask = async () => (await app.post('/v1/players', { ids: [] }, app.bearer(token))).body.recheck;
  assert.equal(await ask(), false);
  await app.post('/v1/admin/recheck', { playerId: 'PF-meta-42' }, admin);
  assert.equal(await ask(), true);
  ({ token } = (await app.post('/v1/beat', await app.proof(), app.bearer(token))).body);
  assert.equal(await ask(), false);
  await app.post('/v1/admin/recheck', { playerId: 'PF-meta-42' }, admin);
  app.state.now += 181_000;
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 401);
});

test('reports keep a valid movement clip', async () => {
  const app = await start();
  const tokens = [];
  for (const id of ['1', '2', '3']) {
    tokens.push((await app.login({ userId: id, device: `device-${id}` })).body.token);
    await app.hook('join', `PF-meta-${id}`);
  }
  const report = (token, points) =>
    app.post('/v1/report', { playerId: 'PF-meta-1', kind: 'speed', points }, app.bearer(token));
  await report(tokens[1], [0, 0, 0, 0, 9, 0, 0, 0.1]);
  await report(tokens[2], [0, 0, 'x', 0, 9, 0, 0, 0.1]);
  const { clips } = (await app.post('/v1/admin/clips', { playerId: 'PF-meta-1' }, admin)).body;
  assert.equal(clips.length, 1);
  assert.equal(clips[0].from, 'PF-meta-2');
});

test('alerts are grouped and cannot break out of their block', async () => {
  const got = [];
  const url = await listen(
    createServer(async (request, response) => {
      let text = '';
      for await (const part of request) text += part;
      got.push(JSON.parse(text));
      response.writeHead(204).end();
    }),
  );
  const app = await start({ alertTo: url });
  const report = { ...clean, hooks: ['```@everyone'] };
  await app.login({ report });
  await app.login({ report });
  for (let i = 0; i < 100 && !got.length; i += 1) await sleep(10);
  assert.equal(got.length, 1);
  assert.match(got[0].content, /scan: meta-42/);
  assert.equal(got[0].content.split('```').length, 3);
  assert.deepEqual(got[0].allowed_mentions, { parse: [] });
});

test('a ban holds without PlayFab and covers the Meta account and headset', async () => {
  const app = await start();
  const { token } = (await app.login()).body;
  app.state.playfabDown = true;
  const ban = { playerId: 'PF-meta-42', reason: 'cheating' };
  assert.equal((await app.post('/v1/admin/ban', ban, admin)).status, 503);
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 401);
  assert.equal((await app.login({ device: 'device-2' })).body.error, 'banned');
  app.state.playfabDown = false;
  app.state.banned.clear();
  assert.equal((await app.login({ device: 'device-2' })).body.error, 'banned');

  await app.post('/v1/admin/ban', ban, admin);
  assert.equal((await app.login({ userId: '77' })).body.error, 'banned');
  const { players } = (await app.post('/v1/admin/review', {}, admin)).body;
  assert.equal(players[0].events[0].kind, 'evasion');
  await app.post('/v1/admin/unban', { playerId: 'PF-meta-42' }, admin);
  assert.equal((await app.login()).status, 200);
});

test('a ban made in PlayFab ends the session at the next recheck', async () => {
  const app = await start();
  const { token } = (await app.login()).body;
  app.state.banned.add('PF-meta-42');
  const beat = await app.post('/v1/beat', await app.proof(), app.bearer(token));
  assert.equal(beat.body.error, 'banned');
  assert.equal((await app.post('/v1/ticket', {}, app.bearer(token))).status, 401);
});

test('stopping Deloadify during play is noticed within minutes', async () => {
  const app = await start();
  app.state.now += 16 * 60_000;
  const { token } = (await app.login()).body;
  const { ticket } = (await app.post('/v1/ticket', {}, app.bearer(token))).body;
  app.state.now += 3 * 60_000;
  assert.equal((await app.post('/v1/ping', {}, app.bearer(token))).status, 200);
  app.state.now += 3 * 60_000;
  assert.equal(await app.hook('before', 'PF-meta-42'), 0);
  app.state.now += 2 * 60_000;
  assert.equal(await app.hook('before', 'PF-meta-42'), 1);
  assert.equal((await app.photon(ticket)).ResultCode, 2);
  assert.equal((await app.post('/v1/ping', {}, app.bearer(token))).status, 200);
  assert.equal(await app.hook('before', 'PF-meta-42'), 0);
});

test('players who enter Photon without Deloadify are flagged', async () => {
  const app = await start();
  app.state.now += 16 * 60_000;
  await app.hook('create', 'made-up');
  await app.hook('create', undefined);
  const { players } = (await app.post('/v1/admin/review', {}, admin)).body;
  assert.deepEqual(players.map((player) => player.playerId).sort(), ['made-up', 'unknown']);
  const { warnings } = (await app.post('/v1/admin/settings', {}, admin)).body;
  assert.match(warnings.join(), /DEV_KEY[\s\S]*without Deloadify[\s\S]*npm run lockdown/);
});

test('a restart keeps real players and trusts nobody else', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'deloadify-'));
  try {
    const app = await start({ DATA_DIR: folder });
    await app.login();
    app.service.history.close();
    for (const minutes of [20, 21, 45]) {
      const file = new History(folder, () => app.state.now + minutes * 60_000);
      assert.equal(file.map('awake', true).get('PF-meta-42'), true);
      file.close();
    }
    const next = await start({ DATA_DIR: folder });
    assert.equal(await next.hook('before', 'PF-meta-42'), 0);
    assert.equal(await next.hook('before', 'made-up'), 1);
    next.service.history.close();
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('the vault key depends on the attested version', async () => {
  const app = await start();
  const { vault } = (await app.login()).body;
  assert.match(vault, /^[0-9a-f]{64}$/);
  const edit = (claims) => (claims.app_state.version = '1.3.0');
  assert.notEqual((await app.login({ edit })).body.vault, vault);
  const none = await start({ CONTENT_KEY: '' });
  assert.equal((await none.login()).body.vault, '');
});
