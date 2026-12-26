import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Alerts } from './alerts.js';
import { bind, checkClaims, readHits, readReport } from './checks.js';
import { Devices } from './devices.js';
import { Refused, badRequest, expired, reject } from './errors.js';
import { History } from './history.js';
import { sign, verify } from './jwt.js';
import { checkSign, readKey } from './keys.js';
import { Rooms } from './rooms.js';
import { Staff } from './staff.js';
import { ExpiringMap, Locks } from './store.js';
import { getKey } from './vault.js';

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
const moveLife = 10 * minute;
const day = 24 * 60 * minute;
const queueLife = 90 * day;
const clipLife = 30 * day;
const recheckLife = 3 * minute;
const awakeLife = 4 * minute;
const forever = 100 * 365 * day;

function need(value, name, max) {
  if (typeof value !== 'string' || !value || value.length > max) {
    throw badRequest(`${name} is missing or too long`);
  }
  return value;
}

export class Service {
  constructor({ config, meta, playfab, rewards, history, alerts = new Alerts(), clock = Date.now, log = () => {} }) {
    history ??= new History('', clock);
    Object.assign(this, { config, meta, playfab, rewards, history, alerts, clock, log });
    this.started = clock();
    this.nonces = new ExpiringMap(clock);
    this.sessions = history.map('sessions', true);
    this.players = history.map('players', true);
    this.awake = history.map('awake', true);
    this.bans = history.map('bans');
    this.used = history.map('used');
    this.strikes = history.map('strikes');
    this.accounts = history.map('accounts');
    this.reports = history.map('reports');
    this.suspended = history.map('suspended');
    this.calls = new ExpiringMap(clock);
    this.ids = history.map('ids');
    this.queue = history.map('queue');
    this.moves = history.map('moves');
    this.clips = history.map('clips');
    this.rechecks = history.map('rechecks');
    this.staff = new Staff(history);
    this.rooms = new Rooms(history.map('places'), (id) => this.isDead(id));
    this.locks = new Locks();
    this.devices = new Devices(playfab, this.locks, clock);
  }

  sweep() {
    for (const value of Object.values(this)) {
      if (value instanceof ExpiringMap) value.sweep();
    }
    this.rooms.places.sweep();
    this.history.beat();
    this.history.prune();
  }

  challenge() {
    if (this.nonces.size >= maxNonces) throw new Refused(429, 'busy');
    const nonce = randomBytes(32).toString('base64url');
    const drill = randomBytes(6).toString('hex');
    const seeds = Array.from({ length: 8 }, () => randomInt(2 ** 31 - 1));
    const rules = this.staff.rules();
    this.nonces.set(nonce, { drill, seeds, rules }, nonceLife);
    return { nonce, drill, seeds, rules: Object.keys(rules).join('\n') };
  }

  #record(kind, playerId, reason) {
    this.history.add(kind, playerId, reason);
    if (kind !== 'rule') this.alerts.add(kind, playerId, reason);
  }

  #note(kind, userId, reason) {
    this.#record(kind, this.ids.get(userId) ?? `meta-${userId}`, reason);
  }

  async #checkHeadset(attestation, hash, userId) {
    const { claims, error } = await this.meta.readToken(attestation);
    try {
      if (error) throw reject(`attestation: ${error}`);
      return checkClaims(claims, hash, this.config, this.clock());
    } catch (problem) {
      if (problem.code === 'rejected') this.#note('headset', userId, problem.message);
      throw problem;
    }
  }

  async #inspect(body, userId) {
    const nonce = need(body.nonce, 'nonce', 64);
    const report = need(body.report, 'report', 8192);
    const attestation = need(body.attestation, 'attestation', 32768);
    const key = readKey(need(body.key, 'key', 256));
    const asked = this.nonces.take(nonce);
    if (!asked) throw expired('nonce is unknown or already used');

    const hash = bind(nonce, userId, report, key);
    const { deviceId, version } = await this.#checkHeadset(attestation, hash, userId);
    if (await this.devices.isBanned(deviceId)) {
      this.#note('evasion', userId, 'used a banned headset');
      throw new Refused(403, 'banned', 'headset ban');
    }
    const problems = readReport(report, asked, this.staff.files.get(version));
    if (problems[0] !== 'report is not JSON') {
      for (const rule of readHits(report, asked.rules)) this.#note('rule', userId, `watched rule: ${rule}`);
    }
    this.#judge(problems, deviceId, userId);
    this.#countAccount(deviceId, userId);
    return { deviceId, key, version };
  }

  #judge(problems, deviceId, userId) {
    if (problems.length) this.#note('scan', userId, problems.join('; '));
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
    const users = this.accounts.get(deviceId) ?? [];
    if (!users.includes(userId)) {
      if (users.length >= maxAccounts) throw reject('too many accounts on one headset');
      users.push(userId);
    }
    this.accounts.set(deviceId, users, day);
  }

  #open(session, life) {
    const old = this.players.get(session.playerId);
    if (old && old !== session.id) this.sessions.delete(old);
    this.sessions.set(session.id, session, life);
    this.players.set(session.playerId, session.id, life);
    this.awake.set(session.playerId, true, session.dev ? life : awakeLife);
    this.rechecks.delete(session.playerId);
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
    this.awake.delete(playerId);
  }

  #checkBan(...keys) {
    if (keys.some((key) => this.bans.get(key))) throw new Refused(403, 'banned', 'on the ban list');
  }

  async login(body) {
    const userId = need(body.userId, 'userId', 32);
    const proof = need(body.proof, 'proof', 512);
    if (!/^[1-9]\d*$/.test(userId)) throw badRequest('userId is not a Meta user ID');

    if (!(await this.meta.checkUser(userId, proof))) throw reject('Meta user proof is invalid');
    this.#checkBan(`user.${userId}`);
    const { deviceId, key, version } = await this.#inspect(body, userId);

    const account = await this.playfab.login(`meta-${userId}`);
    this.#checkBan(`player.${account.id}`);
    this.ids.set(userId, account.id, queueLife);
    if (this.suspended.get(account.id) || this.suspended.get(deviceId)) throw new Refused(403, 'suspended');
    await this.playfab.write(account.id, { dl_device: deviceId, dl_user: userId });
    this.history.count('login');
    const session = { id: randomUUID(), playerId: account.id, userId, deviceId, key };
    const vault = getKey(this.config.contentKey, version);
    return { ...this.#open(session, sessionLife), playfab: account, vault };
  }

  async devLogin(body) {
    const name = need(body.name, 'name', 32);
    if (!/^[\w-]+$/.test(name)) throw badRequest('name has unsupported characters');
    const account = await this.playfab.login(`dev-${name}`);
    const session = { id: randomUUID(), playerId: account.id, dev: true };
    const vault = getKey(this.config.contentKey, need(body.version, 'version', 32));
    return { ...this.#open(session, devLife), playfab: account, vault };
  }

  auth(token, call) {
    const claims = verify(token, 'game', this.config.jwtSecret, this.clock());
    const session = claims && this.sessions.get(claims.sid);
    if (!session) throw expired('no active session');
    if (!session.dev) this.#checkCall(session, token, call);
    return session;
  }

  #checkCall(session, token, { path, id, sign: signature, text }) {
    const valid = /^[\w-]{16,64}$/.test(id ?? '');
    if (!valid || !checkSign(session.key, [path, id, token, text].join('\n'), signature)) {
      throw expired('request is not signed by this headset');
    }
    const used = `${session.id}.${id}`;
    if (this.calls.get(used)) throw expired('request was already used');
    this.calls.set(used, true, sessionLife);
  }

  async beat(session, body) {
    if (session.dev) return this.#open(session, devLife);
    let proof;
    try {
      proof = await this.#inspect(body, session.userId);
    } catch (error) {
      if (error.status === 403) this.#close(session.playerId);
      throw error;
    }
    if (proof.deviceId !== session.deviceId || proof.key !== session.key) {
      this.#close(session.playerId);
      throw expired('headset or key changed');
    }
    if (await this.#isBanned(session)) {
      this.#close(session.playerId);
      throw new Refused(403, 'banned', 'banned while playing');
    }
    if (!this.sessions.get(session.id)) throw expired('session closed');
    return this.#open(session, sessionLife);
  }

  async #isBanned({ playerId, userId }) {
    if (this.bans.get(`player.${playerId}`) || this.bans.get(`user.${userId}`)) return true;
    try {
      return await this.playfab.isBanned(playerId);
    } catch (error) {
      this.log({ event: 'ban_check_skipped', playerId, reason: error.message });
      return false;
    }
  }

  ping(session) {
    if (!session.dev) this.awake.set(session.playerId, true, awakeLife);
    return { recheck: Boolean(this.rechecks.get(session.playerId)) };
  }

  hook(name, body) {
    this.hooked = true;
    const { UserId: playerId } = body;
    const entered = name === 'join' || name === 'create';
    if (entered && (typeof playerId !== 'string' || !playerId || this.isDead(playerId))) {
      const id = String(playerId || 'unknown').slice(0, 64);
      this.#record('intruder', id, 'entered Photon without an active Deloadify session');
    }
    return this.rooms.hook(name, body);
  }

  ticket(session) {
    const claims = { sub: session.playerId, sid: session.id };
    const { jwtSecret } = this.config;
    return { ticket: sign(claims, 'photon', ticketLife / 1000, jwtSecret, this.clock()) };
  }

  photon(ticket) {
    const claims = verify(ticket, 'photon', this.config.jwtSecret, this.clock());
    if (!claims || !this.sessions.get(claims.sid) || this.isDead(claims.sub) || this.used.get(claims.jti)) return null;
    this.used.set(claims.jti, true, ticketLife);
    return claims.sub;
  }

  isDead(id) {
    if (this.awake.get(id)) return false;
    return this.history.known || this.clock() - this.started >= sessionLife;
  }

  dead(ids) {
    const valid = Array.isArray(ids) && ids.length <= 100 && ids.every((id) => typeof id === 'string');
    if (!valid) throw badRequest('ids must be a list of up to 100 player IDs');
    return { dead: ids.filter((id) => this.isDead(id)) };
  }

  move(session, body) {
    const place = this.rooms.find(session.playerId);
    const room = place ?? `named/${need(body.room, 'room', 256)}`;
    if (!this.dead(body.ids).dead.length) return { room: '' };
    let next = this.moves.get(room);
    if (!next) {
      next = randomUUID();
      this.moves.set(room, next, moveLife);
      this.log({ event: 'room_moved', room });
    }
    return { room: next };
  }

  report(session, body) {
    const playerId = need(body.playerId, 'playerId', 32);
    const kind = need(body.kind, 'kind', 16);
    if (!/^[a-z]+$/.test(kind)) throw badRequest('kind must be lowercase letters');
    if (playerId === session.playerId || !this.players.get(playerId)) return { ok: true };

    const place = this.rooms.find(session.playerId);
    const counted = Boolean(place) && place === this.rooms.find(playerId);
    if (place && !counted) return { ok: true };

    const key = counted ? playerId : `unproven.${playerId}`;
    const reporters = this.reports.get(key) ?? [];
    const reporter = session.deviceId ?? session.playerId;
    if (reporters.includes(reporter)) return { ok: true };
    reporters.push(reporter);
    this.reports.set(key, reporters, reportLife);
    const count = reporters.length;
    this.log({ event: 'player_report', playerId, kind, from: session.playerId, count, counted });
    if (!counted) return { ok: true };

    this.#saveClip(playerId, kind, session.playerId, body.points);
    this.#record('report', playerId, `${kind} from ${session.playerId}`);
    const limit = this.config.reportsToKick;
    if (limit && count >= limit) this.#suspend(playerId, 'reported by roommates');
    return { ok: true };
  }

  #saveClip(playerId, kind, from, points) {
    const valid = Array.isArray(points) && points.length >= 8 && points.length <= 400;
    if (!valid || points.length % 4 || !points.every(Number.isFinite)) return;
    const clips = this.clips.get(playerId) ?? [];
    clips.unshift({ time: this.clock(), kind, from, points });
    this.clips.set(playerId, clips.slice(0, 5), clipLife);
  }

  showClips(body) {
    return { clips: this.clips.get(need(body.playerId, 'playerId', 32)) ?? [] };
  }

  kick(body) {
    const playerId = need(body.playerId, 'playerId', 32);
    this.#suspend(playerId, 'kicked by staff');
    return { kicked: true };
  }

  recheck(body) {
    const playerId = need(body.playerId, 'playerId', 32);
    const id = this.players.get(playerId);
    const session = this.sessions.get(id);
    if (!session || session.dev) return { online: false };
    this.sessions.set(id, session, recheckLife);
    this.players.set(playerId, id, recheckLife);
    this.rechecks.set(playerId, true, recheckLife);
    return { online: true };
  }

  roommates(session, body) {
    return { ...this.dead(body.ids), recheck: Boolean(this.rechecks.get(session.playerId)) };
  }

  #suspend(playerId, reason) {
    const session = this.sessions.get(this.players.get(playerId));
    this.log({ event: 'player_suspended', playerId });
    this.#record('suspended', playerId, reason);
    this.suspended.set(playerId, true, suspendLife);
    if (session?.deviceId) this.suspended.set(session.deviceId, true, suspendLife);
    this.reports.delete(playerId);
    this.#close(playerId);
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
    if (body.later) {
      this.queue.set(playerId, { playerId, reason, hours, device: body.device !== false }, queueLife);
      return { queued: true };
    }

    const session = this.sessions.get(this.players.get(playerId));
    const life = hours ? hours * 60 * minute : forever;
    this.bans.set(`player.${playerId}`, reason, life);
    const known = session?.userId ?? this.ids.entries().find(([, id]) => id === playerId)?.[0];
    if (known) this.bans.set(`user.${known}`, reason, life);
    this.#close(playerId);

    await this.playfab.ban(playerId, hours, reason);
    const userId = known ?? (await this.playfab.read(playerId, 'dl_user'));
    if (userId) this.bans.set(`user.${userId}`, reason, life);
    this.queue.delete(playerId);
    this.history.count('banned');
    if (body.device === false) return { banned: true };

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

  async wave() {
    const banned = [];
    const failed = [];
    for (const [playerId, ban] of this.queue.entries()) {
      try {
        await this.ban(ban);
        banned.push(playerId);
      } catch (error) {
        this.log({ event: 'ban_failed', playerId, reason: error.message });
        failed.push(playerId);
      }
    }
    return { banned, failed };
  }

  async warnings() {
    const { config } = this;
    const list = [
      [config.allowSideload, 'ALLOW_SIDELOAD is on, so sideloaded copies are accepted.'],
      [config.watchOnly, 'SCAN_MODE is watch, so failed scans are only logged.'],
      [config.devKey, 'DEV_KEY is set, so Editor login works without attestation.'],
      [!config.dataDir, 'No volume is attached, so bans and rules here are lost on restart.'],
      [!config.reportsToKick, 'REPORTS_TO_KICK is off, so reports never suspend anyone.'],
      [!this.hooked, 'No Photon webhook has arrived since the last restart.'],
      [
        this.history.counts().some(({ kind }) => kind === 'intruder'),
        'Someone entered Photon without Deloadify in the last 14 days. Turn off anonymous clients.',
      ],
    ];
    try {
      const open = !(await this.playfab.isLocked());
      list.push([open, 'PlayFab client logins are open. Run npm run lockdown.']);
    } catch (error) {
      list.push([true, `PlayFab rules could not be checked: ${error.message}`]);
    }
    return list.filter(([wrong]) => wrong).map(([, text]) => text);
  }

  review() {
    const queued = new Set(this.queue.entries().map(([id]) => id));
    const players = this.history.review().map((player) => ({
      ...player,
      online: Boolean(this.players.get(player.playerId)),
      clips: this.clips.get(player.playerId)?.length ?? 0,
      queued: queued.has(player.playerId),
    }));
    return { players, queued: queued.size, online: this.players.entries().length, counts: this.history.counts() };
  }

  async unban(body) {
    const playerId = need(body.playerId, 'playerId', 32);
    await this.playfab.unban(playerId);
    const userId = await this.playfab.read(playerId, 'dl_user');
    this.bans.delete(`player.${playerId}`);
    this.bans.delete(`user.${userId}`);
    this.suspended.delete(playerId);
    this.queue.delete(playerId);
    const deviceId = await this.playfab.read(playerId, 'dl_device');
    if (deviceId) {
      await this.devices.unban(deviceId);
      this.strikes.delete(deviceId);
      this.suspended.delete(deviceId);
    }
    if (body.banId) await this.meta.unbanDevice(need(body.banId, 'banId', 64));
    return { unbanned: true };
  }
}
