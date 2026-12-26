import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Refused, badRequest } from './errors.js';
import { canUse } from './staff.js';
import { Limiter } from './store.js';

const maxBody = 65_536;
const maxFiles = 8_388_608;
const hooks = ['before', 'create', 'join', 'leave', 'close'];

const load = (name, type) => ({ type, text: readFileSync(new URL(`admin/${name}`, import.meta.url)) });
const pages = {
  '/admin': load('index.html', 'text/html; charset=utf-8'),
  '/admin/view.js': load('view.js', 'text/javascript; charset=utf-8'),
  '/admin/page.js': load('page.js', 'text/javascript; charset=utf-8'),
  '/admin/page.css': load('page.css', 'text/css; charset=utf-8'),
};

function same(given, expected) {
  if (typeof given !== 'string' || !expected) return false;
  const digest = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

const hide = ({ files, ...rest }) => (files ? { ...rest, files: Object.keys(files) } : rest);

async function readBody(request, limit = maxBody) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Refused(413, 'too_large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    throw badRequest('body is not JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('body is not an object');
  }
  return { body, text };
}

export function createApp(service, config, log = service.log) {
  const limiter = new Limiter(120, 60_000, service.clock);

  const player = ({ request, path, text }) => {
    const { headers } = request;
    const [scheme, token] = (headers.authorization ?? '').split(' ');
    const call = { path, text, id: headers['x-call'], sign: headers['x-sign'] };
    return service.auth(scheme === 'Bearer' ? token : '', call);
  };
  const findStaff = ({ headers }) => {
    const key = headers['x-admin-key'];
    return same(key, config.adminKey) ? { name: 'owner', role: 'owner' } : service.staff.find(key);
  };
  const staff = (role, job) => async (call) => {
    const person = findStaff(call.request);
    if (!person || !canUse(person.role, role)) throw new Refused(403, 'forbidden');
    const reply = await job(call.body, person);
    const action = call.path.slice('/v1/admin/'.length);
    if (role !== 'viewer' && action !== 'settings') service.history.act(person.name, action, hide(call.body));
    return reply;
  };

  const routes = {
    '/v1/challenge': () => service.challenge(),
    '/v1/login': ({ body }) => service.login(body),
    '/v1/dev-login': ({ request, body }) => {
      if (!same(request.headers['x-dev-key'], config.devKey)) throw new Refused(403, 'forbidden');
      return service.devLogin(body);
    },
    '/v1/beat': (call) => service.beat(player(call), call.body),
    '/v1/ping': (call) => service.ping(player(call)),
    '/v1/ticket': (call) => service.ticket(player(call)),
    '/v1/players': (call) => service.roommates(player(call), call.body),
    '/v1/move': (call) => service.move(player(call), call.body),
    '/v1/report': (call) => service.report(player(call), call.body),
    '/v1/claim': (call) => service.claim(player(call), call.body.id),
    '/v1/admin/ban': staff('moderator', (body) => service.ban(body)),
    '/v1/admin/unban': staff('moderator', (body) => service.unban(body)),
    '/v1/admin/wave': staff('moderator', () => service.wave()),
    '/v1/admin/kick': staff('moderator', (body) => service.kick(body)),
    '/v1/admin/recheck': staff('moderator', (body) => service.recheck(body)),
    '/v1/admin/review': staff('viewer', (_, { role }) => ({ role, ...service.review() })),
    '/v1/admin/clips': staff('viewer', (body) => service.showClips(body)),
    '/v1/admin/rule': staff('owner', (body) => service.staff.setRule(body)),
    '/v1/admin/person': staff('owner', (body) => service.staff.setPerson(body)),
    '/v1/admin/files': staff('owner', (body) => service.staff.setFiles(body)),
    '/v1/admin/settings': staff('owner', async () => ({
      ...service.staff.show(),
      warnings: await service.warnings(),
    })),
  };

  async function hook(request, name) {
    if (!same(request.headers['x-key'], config.photonKey)) {
      log({ event: 'photon_refused', reason: 'webhook X-Key does not match PHOTON_KEY' });
      return { ResultCode: 3, Message: 'Not configured' };
    }
    return service.hook(name, (await readBody(request)).body);
  }

  function photon(query) {
    if (!same(query.get('key'), config.photonKey)) {
      log({ event: 'photon_refused', reason: 'key does not match PHOTON_KEY' });
      return { ResultCode: 3, Message: 'Not configured' };
    }
    const playerId = service.photon(query.get('ticket'));
    if (!playerId) return { ResultCode: 2, Message: 'Login required' };
    return { ResultCode: 1, UserId: playerId };
  }

  function getIp(request) {
    const real = config.trustProxy && request.headers['x-real-ip'];
    return real || request.socket.remoteAddress;
  }

  async function handle(request) {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/health') return { ok: true };
    if (url.pathname === '/v1/photon') return photon(url.searchParams);

    const name = url.pathname.match(/^\/v1\/hook\/(\w+)$/)?.[1];
    if (request.method === 'POST' && hooks.includes(name)) return hook(request, name);

    const path = url.pathname;
    const route = request.method === 'POST' && Object.hasOwn(routes, path) && routes[path];
    if (!route) throw new Refused(404, 'not_found');
    if (!limiter.allow(getIp(request))) throw new Refused(429, 'busy');
    const big = path === '/v1/admin/files' && findStaff(request)?.role === 'owner';
    return route({ request, path, ...(await readBody(request, big ? maxFiles : maxBody)) });
  }

  const timer = setInterval(() => {
    service.sweep();
    limiter.hits.sweep();
  }, 60_000);
  timer.unref();

  return createServer(async (request, response) => {
    const page = request.method === 'GET' && pages[request.url];
    if (page) {
      response.writeHead(200, {
        'content-type': page.type,
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        'x-content-type-options': 'nosniff',
      });
      response.end(page.text);
      return;
    }
    let status = 200;
    let reply;
    try {
      reply = await handle(request);
    } catch (error) {
      const known = error instanceof Refused;
      status = known ? error.status : 500;
      reply = { error: known ? error.code : 'server_error' };
      const path = request.url.split('?')[0];
      if (status !== 404) {
        log({ event: 'refused', path, status, reason: known ? error.message : error.stack });
      }
    }
    response.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(reply));
  });
}
