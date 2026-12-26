import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { Alerts } from '../src/alerts.js';
import { createApp } from '../src/app.js';
import { bind } from '../src/checks.js';
import { readConfig } from '../src/config.js';
import { History } from '../src/history.js';
import { Meta } from '../src/meta.js';
import { PlayFab } from '../src/playfab.js';
import { Service } from '../src/service.js';

export const cert = 'ab'.repeat(32);
export const env = {
  META_APP_ID: '123456',
  META_APP_SECRET: 'meta-secret',
  PACKAGE_ID: 'com.studio.game',
  CERT_SHA256: cert.toUpperCase().match(/../g).join(':'),
  PLAYFAB_TITLE_ID: 'ABCDE',
  PLAYFAB_SECRET: 'playfab-secret',
  JWT_SECRET: 'j'.repeat(64),
  PHOTON_KEY: 'p'.repeat(64),
  ADMIN_KEY: 'a'.repeat(64),
  DEV_KEY: 'd'.repeat(64),
  CONTENT_KEY: 'c'.repeat(64),
};
export const clean = {
  v: 3,
  scanned: true,
  traced: false,
  root: [],
  hooks: [],
  libs: [],
  exec: [],
  patched: [],
  drill: ['map', 'thread'],
  rules: [],
  files: [],
};

const makeKey = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const showKey = ({ publicKey }) => publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

const servers = [];

export async function listen(server) {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

export function stopAll() {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
}

function fakeMeta(state) {
  return createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => {
      const url = new URL(request.url, 'http://meta');
      const reply = (body, status = 200) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      if (state.metaDown) return reply({}, 500);
      if (url.pathname === '/user_nonce_validate') {
        return reply({ is_valid: new URLSearchParams(text).get('nonce') === 'good-proof' });
      }
      if (url.pathname === '/platform_integrity/verify') {
        const token = url.searchParams.get('token');
        if (token === 'forged') return reply({ data: [{ message: 'invalid signature' }] });
        return reply({ data: [{ message: 'success', claims: token }] });
      }
      if (state.noDeviceBans) return reply({ error: { message: 'no access' } }, 400);
      state.deviceBans.push(Object.fromEntries(url.searchParams));
      return reply({ message: 'Success', ban_id: 'ban-1' });
    });
  });
}

function fakePlayFab(state) {
  return createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => {
      const body = JSON.parse(text);
      const reply = (data) => response.end(JSON.stringify({ code: 200, data }));
      const refuse = (error) => response.end(JSON.stringify({ code: 400, error }));
      if (state.playfabDown) return refuse('ServiceUnavailable');
      if (request.headers['x-secretkey'] !== env.PLAYFAB_SECRET) return refuse('NotAuthorized');
      switch (request.url) {
        case '/Server/LoginWithServerCustomId': {
          const id = `PF-${body.ServerCustomId}`;
          if (state.banned.has(id)) return refuse('AccountBanned');
          return reply({
            PlayFabId: id,
            SessionTicket: `ticket-${id}`,
            EntityToken: { EntityToken: 'et', Entity: { Id: 'e1', Type: 'title_player_account' } },
          });
        }
        case '/Server/GetUserInternalData': {
          const key = body.Keys[0];
          const value = state.data[body.PlayFabId]?.[key];
          return reply({ Data: value === undefined ? {} : { [key]: { Value: value } } });
        }
        case '/Server/UpdateUserInternalData':
          state.data[body.PlayFabId] = { ...state.data[body.PlayFabId], ...body.Data };
          return reply({ DataVersion: 1 });
        case '/Server/AddUserVirtualCurrency':
          state.balance += body.Amount;
          return reply({ Balance: state.balance });
        case '/Server/BanUsers':
          state.banned.add(body.Bans[0].PlayFabId);
          return reply({ BanData: [] });
        case '/Server/GetUserBans':
          return reply({ BanData: state.banned.has(body.PlayFabId) ? [{ Active: true }] : [{ Active: false }] });
        case '/Server/RevokeAllBansForUser':
          state.banned.delete(body.PlayFabId);
          return reply({ BanData: [] });
        case '/Server/GetTitleInternalData':
          return reply({ Data: { ...state.title } });
        case '/Server/SetTitleInternalData':
          state.title[body.Key] = body.Value;
          return reply({});
        case '/Admin/GetPolicy':
          return reply({ PolicyVersion: state.policy.length, Statements: state.policy });
        case '/Admin/UpdatePolicy':
          state.policy = body.OverwritePolicy ? body.Statements : [...state.policy, ...body.Statements];
          return reply({ Statements: state.policy });
        default:
          return refuse('NotFound');
      }
    });
  });
}

export async function start(extra = {}) {
  const state = {
    now: Date.parse('2026-01-01T00:00:00Z'),
    metaDown: false,
    banned: new Set(),
    deviceBans: [],
    data: {},
    title: {},
    balance: 0,
    policy: [],
    logs: [],
  };
  const pair = makeKey();
  const config = readConfig({ ...env, ...extra });
  const metaUrl = await listen(fakeMeta(state));
  state.playfabUrl = await listen(fakePlayFab(state));
  const service = new Service({
    config,
    meta: new Meta(config, metaUrl),
    alerts: new Alerts(extra.alertTo, 10),
    playfab: new PlayFab(config, state.playfabUrl),
    rewards: { daily: { currency: 'CO', amount: 100, hours: 24 } },
    history: new History(config.dataDir, () => state.now),
    clock: () => state.now,
    log: (line) => state.logs.push(line),
  });
  const url = await listen(createApp(service, config));

  function signCall(path, token, body = '{}') {
    const id = randomUUID();
    const text = Buffer.from([path, id, token, body].join('\n'));
    return { 'x-call': id, 'x-sign': sign('sha256', text, pair.privateKey).toString('base64') };
  }

  async function post(path, body = {}, headers = {}) {
    const token = headers.authorization?.split(' ')[1];
    if (token && !headers['x-sign']) {
      headers = { ...signCall(path, token, JSON.stringify(body)), ...headers };
    }
    const response = await fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async function proof({ report = clean, userId = '42', device = 'device-1', edit = () => {}, answer = () => ({}) } = {}) {
    const key = showKey(pair);
    const asked = (await post('/v1/challenge')).body;
    const { nonce, drill } = asked;
    const text = typeof report === 'string' ? report : JSON.stringify({ code: drill, ...report, ...answer(asked) });
    const seconds = Math.floor(state.now / 1000);
    const claims = {
      request_details: { nonce: bind(nonce, userId, text, key), timestamp: seconds, exp: seconds + 86400 },
      app_state: {
        app_integrity_state: 'StoreRecognized',
        package_cert_sha256_digest: [cert],
        package_id: env.PACKAGE_ID,
        version: '1.2.0',
      },
      device_state: { device_integrity_state: 'Advanced', unique_id: device },
    };
    edit(claims);
    const attestation = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return { nonce, report: text, attestation, userId, key, proof: 'good-proof' };
  }

  const login = async (options) => post('/v1/login', await proof(options));
  const bearer = (token) => ({ authorization: `Bearer ${token}` });
  const photon = async (ticket, key = env.PHOTON_KEY) => {
    const query = new URLSearchParams({ ticket, key });
    return (await fetch(`${url}/v1/photon?${query}`)).json();
  };
  const hook = async (name, playerId, room = 'lobby', key = env.PHOTON_KEY) => {
    const response = await fetch(`${url}/v1/hook/${name}`, {
      method: 'POST',
      headers: { 'x-key': key },
      body: JSON.stringify({ AppId: 'app', AppVersion: '1', Region: 'eu', GameId: room, UserId: playerId }),
    });
    return (await response.json()).ResultCode;
  };
  return { state, url, service, sign: signCall, hook, post, proof, login, bearer, photon };
}
