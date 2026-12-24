import { createHash } from 'node:crypto';

const key = 'dl_devices';
const idLife = 30 * 24 * 3_600_000;

function short(deviceId) {
  return createHash('sha256').update(deviceId).digest('base64url').slice(0, 16);
}

export class Devices {
  #bans = null;

  constructor(playfab, locks, clock) {
    Object.assign(this, { playfab, locks, clock });
  }

  async #load() {
    if (this.#bans) return;
    const saved = JSON.parse((await this.playfab.readTitle(key)) || '{}');
    this.#bans ??= new Map(Object.entries(saved));
  }

  async isBanned(deviceId) {
    await this.#load();
    return (this.#bans.get(short(deviceId)) ?? 0) > this.clock();
  }

  #save(change) {
    return this.locks.run(key, async () => {
      await this.#load();
      const next = new Map([...this.#bans].filter(([, until]) => until > this.clock()));
      change(next);
      await this.playfab.writeTitle(key, JSON.stringify(Object.fromEntries(next)));
      this.#bans = next;
    });
  }

  ban(deviceId, hours) {
    const life = hours ? Math.min(hours * 3_600_000, idLife) : idLife;
    return this.#save((bans) => bans.set(short(deviceId), this.clock() + life));
  }

  unban(deviceId) {
    return this.#save((bans) => bans.delete(short(deviceId)));
  }
}
