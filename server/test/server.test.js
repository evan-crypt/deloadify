import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { readConfig, readRewards } from '../src/config.js';
import { sign, verify } from '../src/jwt.js';
import { clean, env, start, stopAll } from './helpers.js';

const hour = 3_600_000;
const admin = { 'x-admin-key': env.ADMIN_KEY };
const run = promisify(execFile);

after(stopAll);

test('a clean headset logs in and joins Photon once per ticket', async () => {
  const app = await start();
  const { status, body } = await app.login();
  assert.equal(status, 200);
  assert.equal(body.playfab.id, 'PF-meta-42');
  assert.equal(body.beatEvery, 600);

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
  assert.deepEqual((await app.post('/v1/players', ids, app.bearer(token))).body, { dead: [] });
  app.state.now += 16 * 60_000;
  ({ token } = (await app.login()).body);
  assert.deepEqual((await app.post('/v1/players', ids, app.bearer(token))).body, { dead: ['PF-meta-7'] });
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
  const dev = (key) => app.post('/v1/dev-login', { name: 'sam' }, { 'x-dev-key': key });
  assert.equal((await dev(env.DEV_KEY)).body.playfab.id, 'PF-dev-sam');
  assert.equal((await dev('wrong')).status, 403);
  const live = await start({ DEV_KEY: '' });
  assert.equal((await live.post('/v1/dev-login', { name: 'sam' }, { 'x-dev-key': '' })).status, 403);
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
  for (let i = 0; i < 61; i += 1) last = await app.post('/v1/challenge');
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
  assert.match((await run('node', [script], options)).stdout, /24 added now/);
  assert.match((await run('node', [script], options)).stdout, /0 added now/);
  assert.deepEqual(app.state.policy[0], old);
  assert.equal(app.state.policy.length, 25);
});
