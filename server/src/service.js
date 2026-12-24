import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { bind, checkClaims, readReport } from './checks.js';
import { Devices } from './devices.js';
import { Refused, badRequest, expired, reject } from './errors.js';
import { sign, verify } from './jwt.js';
import { ExpiringMap, Locks } from './store.js';

const minute = 60_000;
const nonceLife = 2 * minute;
const sessionLife = 15 * minute;
const devLife = 12 * 60 * minute;
const ticketLife = minute;
const beatRange = [360, 721];
const strikeLife = 60 * minute;
const maxStrikes = 5;
const maxAccounts = 5;
const reportLife = 10 * minute;
const suspendLife = 30 * minute;
const maxNonces = 100_000;

function need(value, name, max) {
  if (typeof value !== 'string' || !value || value.length > max) {
    throw badRequest(`${name} is missing or too long`);
  }
  return value;
}

export class Service {
  constructor({ config, meta, playfab, rewards, clock = Date.now, log = () => {} }) {
    Object.assign(this, { config, meta, playfab, rewards, clock, log });
    this.started = clock();
    this.nonces = new ExpiringMap(clock);
    this.sessions = new ExpiringMap(clock);
    this.players = new ExpiringMap(clock);
    this.used = new ExpiringMap(clock);
    this.strikes = new ExpiringMap(clock);
    this.accounts = new ExpiringMap(clock);
    this.reports = new ExpiringMap(clock);
    this.suspended = new ExpiringMap(clock);
    this.locks = new Locks();
    this.devices = new Devices(playfab, this.locks, clock);
  }

  sweep() {
    for (const value of Object.values(this)) {
      if (value instanceof ExpiringMap) value.sweep();
    }
  }

  challenge() {
    if (this.nonces.size >= maxNonces) throw new Refused(429, 'busy');
    const nonce = randomBytes(32).toString('base64url');
    const drill = randomBytes(6).toString('hex');
    this.nonces.set(nonce, drill, nonceLife);
    return { nonce, drill };
  }

  async #inspect(body, userId) {
    const nonce = need(body.nonce, 'nonce', 64);
    const report = need(body.report, 'report', 8192);
    const attestation = need(body.attestation, 'attestation', 32768);
    const drill = this.nonces.take(nonce);
    if (!drill) throw expired('nonce is unknown or already used');

    const { claims, error } = await this.meta.readToken(attestation);
    if (error) throw reject(`attestation: ${error}`);
    const deviceId = checkClaims(claims, bind(nonce, userId, report), this.config, this.clock());
    if (await this.devices.isBanned(deviceId)) throw new Refused(403, 'banned', 'headset ban');
    this.#judge(readReport(report, drill), deviceId, userId);
    this.#countAccount(deviceId, userId);
    return deviceId;
  }

  #judge(problems, deviceId, userId) {
    if (this.config.watchOnly) {
      if (problems.length) {
        this.log({ event: 'suspicious', userId, reason: problems.join('; ') });
      }
      return;
    }
    const strikes = this.strikes.get(deviceId) ?? 0;
    if (problems.length) {
      this.strikes.set(deviceId, strikes + 1, strikeLife);
      throw reject(problems.join('; '));
    }
    if (strikes >= maxStrikes) throw reject('locked after repeated failed scans');
  }

  #countAccount(deviceId, userId) {
    const users = this.accounts.get(deviceId) ?? new Set();
    if (!users.has(userId) && users.size >= maxAccounts) {
      throw reject('too many accounts on one headset');
    }
    users.add(userId);
    this.accounts.set(deviceId, users, 24 * 60 * minute);
  }

  #open(session, life) {
    const old = this.players.get(session.playerId);
    if (old && old !== session.id) this.sessions.delete(old);
    this.sessions.set(session.id, session, life);
    this.players.set(session.playerId, session.id, life);
    return {
      token: sign(
        { sub: session.playerId, sid: session.id },
        'game',
        life / 1000,
        this.config.jwtSecret,
        this.clock(),
      ),
      beatEvery: session.dev ? 0 : randomInt(...beatRange),
    };
  }

  #close(playerId) {
    const id = this.players.take(playerId);
    if (id) this.sessions.delete(id);
  }

  async login(body) {
    const userId = need(body.userId, 'userId', 32);
    const proof = need(body.proof, 'proof', 512);
    if (!/^[1-9]\d*$/.test(userId)) throw badRequest('userId is not a Meta user ID');

    const deviceId = await this.#inspect(body, userId);
    if (!(await this.meta.checkUser(userId, proof))) throw reject('Meta user proof is invalid');

    const account = await this.playfab.login(`meta-${userId}`);
    if (this.suspended.get(account.id)) throw new Refused(403, 'suspended');
    await this.playfab.write(account.id, { dl_device: deviceId });
    const session = { id: randomUUID(), playerId: account.id, userId, deviceId };
    return { ...this.#open(session, sessionLife), playfab: account };
  }

  async devLogin(body) {
    const name = need(body.name, 'name', 32);
    if (!/^[\w-]+$/.test(name)) throw badRequest('name has unsupported characters');
    const account = await this.playfab.login(`dev-${name}`);
    const session = { id: randomUUID(), playerId: account.id, dev: true };
    return { ...this.#open(session, devLife), playfab: account };
  }

  auth(token) {
    const claims = verify(token, 'game', this.config.jwtSecret, this.clock());
    const session = claims && this.sessions.get(claims.sid);
    if (!session) throw expired('no active session');
    return session;
  }

  async beat(session, body) {
    if (session.dev) return this.#open(session, devLife);
    let deviceId;
    try {
      deviceId = await this.#inspect(body, session.userId);
    } catch (error) {
      if (error.status === 403) this.#close(session.playerId);
      throw error;
    }
    if (deviceId !== session.deviceId) {
      this.#close(session.playerId);
      throw expired('device changed');
    }
    if (!this.sessions.get(session.id)) throw expired('session closed');
    return this.#open(session, sessionLife);
  }

  ticket(session) {
    const claims = { sub: session.playerId, sid: session.id };
    const { jwtSecret } = this.config;
    return { ticket: sign(claims, 'photon', ticketLife / 1000, jwtSecret, this.clock()) };
  }

  photon(ticket) {
    const claims = verify(ticket, 'photon', this.config.jwtSecret, this.clock());
    if (!claims || !this.sessions.get(claims.sid) || this.used.get(claims.jti)) return null;
    this.used.set(claims.jti, true, ticketLife);
    return claims.sub;
  }

  dead(ids) {
    const valid = Array.isArray(ids) && ids.length <= 100 && ids.every((id) => typeof id === 'string');
    if (!valid) throw badRequest('ids must be a list of up to 100 player IDs');
    if (this.clock() - this.started < sessionLife) return { dead: [] };
    return { dead: ids.filter((id) => !this.players.get(id)) };
  }

  report(session, body) {
    const playerId = need(body.playerId, 'playerId', 32);
    const kind = need(body.kind, 'kind', 16);
    if (!/^[a-z]+$/.test(kind)) throw badRequest('kind must be lowercase letters');
    if (playerId === session.playerId || !this.players.get(playerId)) return { ok: true };

    const reporters = this.reports.get(playerId) ?? new Set();
    const reporter = session.deviceId ?? session.playerId;
    if (reporters.has(reporter)) return { ok: true };
    reporters.add(reporter);
    this.reports.set(playerId, reporters, reportLife);
    this.log({ event: 'player_report', playerId, kind, from: session.playerId, count: reporters.size });

    const limit = this.config.reportsToKick;
    if (limit && reporters.size >= limit) {
      this.log({ event: 'player_suspended', playerId });
      this.suspended.set(playerId, true, suspendLife);
      this.reports.delete(playerId);
      this.#close(playerId);
    }
    return { ok: true };
  }

  claim(session, id) {
    if (typeof id !== 'string' || !Object.hasOwn(this.rewards, id)) {
      throw badRequest('unknown reward');
    }
    const reward = this.rewards[id];
    const key = `dl_claim_${id}`;
    const { playerId } = session;

    return this.locks.run(playerId, async () => {
      const last = Number((await this.playfab.read(playerId, key)) ?? 0);
      const readyAt = last + reward.hours * 60 * minute;
      if (this.clock() < readyAt) throw new Refused(409, 'not_ready');

      await this.playfab.write(playerId, { [key]: String(this.clock()) });
      try {
        const balance = await this.playfab.pay(playerId, reward.currency, reward.amount);
        return { currency: reward.currency, amount: reward.amount, balance };
      } catch (error) {
        console.error(JSON.stringify({ event: 'reward_unpaid', playerId, id }));
        throw error;
      }
    });
  }

  async ban(body) {
    const playerId = need(body.playerId, 'playerId', 32);
    const reason = need(body.reason, 'reason', 140);
    const hours = body.hours ?? 0;
    if (!Number.isInteger(hours) || hours < 0) throw badRequest('hours must be 0 or more');

    await this.playfab.ban(playerId, hours, reason);
    this.#close(playerId);
    if (!body.device) return { banned: true };

    const deviceId = await this.playfab.read(playerId, 'dl_device');
    if (!deviceId) return { banned: true, device: 'no headset on record' };
    await this.devices.ban(deviceId, hours);
    try {
      const banId = await this.meta.banDevice(deviceId, hours);
      return { banned: true, device: 'banned', meta: 'banned', banId };
    } catch (error) {
      return { banned: true, device: 'banned', meta: `not banned: ${error.message}` };
    }
  }

  async unban(body) {
    const playerId = need(body.playerId, 'playerId', 32);
    await this.playfab.unban(playerId);
    this.suspended.delete(playerId);
    const deviceId = await this.playfab.read(playerId, 'dl_device');
    if (deviceId) {
      await this.devices.unban(deviceId);
      this.strikes.delete(deviceId);
    }
    if (body.banId) await this.meta.unbanDevice(need(body.banId, 'banId', 64));
    return { unbanned: true };
  }
}
