import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Refused, badRequest } from './errors.js';
import { Limiter } from './store.js';

const maxBody = 65_536;

function same(given, expected) {
  if (typeof given !== 'string' || !expected) return false;
  const digest = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBody) throw new Refused(413, 'too_large');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw badRequest('body is not JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('body is not an object');
  }
  return body;
}

export function createApp(service, config, log = service.log) {
  const limiter = new Limiter(60, 60_000, service.clock);

  const player = (request) => {
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    return service.auth(scheme === 'Bearer' ? token : '');
  };
  const admin = (request) => {
    if (!same(request.headers['x-admin-key'], config.adminKey)) throw new Refused(403, 'forbidden');
  };

  const routes = {
    'POST /v1/challenge': () => service.challenge(),
    'POST /v1/login': async (request) => service.login(await readBody(request)),
    'POST /v1/dev-login': async (request) => {
      if (!same(request.headers['x-dev-key'], config.devKey)) throw new Refused(403, 'forbidden');
      return service.devLogin(await readBody(request));
    },
    'POST /v1/beat': async (request) => service.beat(player(request), await readBody(request)),
    'POST /v1/ticket': (request) => service.ticket(player(request)),
    'POST /v1/players': async (request) => {
      player(request);
      return service.dead((await readBody(request)).ids);
    },
    'POST /v1/report': async (request) =>
      service.report(player(request), await readBody(request)),
    'POST /v1/claim': async (request) =>
      service.claim(player(request), (await readBody(request)).id),
    'POST /v1/admin/ban': async (request) => {
      admin(request);
      return service.ban(await readBody(request));
    },
    'POST /v1/admin/unban': async (request) => {
      admin(request);
      return service.unban(await readBody(request));
    },
  };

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

    const route = routes[`${request.method} ${url.pathname}`];
    if (!route) throw new Refused(404, 'not_found');
    if (!limiter.allow(getIp(request))) throw new Refused(429, 'busy');
    return route(request);
  }

  const timer = setInterval(() => {
    service.sweep();
    limiter.hits.sweep();
  }, 60_000);
  timer.unref();

  return createServer(async (request, response) => {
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
