const stayLife = 24 * 3_600_000;
const leftLife = 2 * 60_000;

export class Rooms {
  constructor(places, isDead) {
    Object.assign(this, { places, isDead });
  }

  find(playerId) {
    return this.places.get(playerId);
  }

  hook(name, body) {
    const { UserId: playerId } = body;
    if (name === 'before') {
      if (!playerId || this.isDead(playerId)) return { ResultCode: 1, Message: 'Login required' };
      return { ResultCode: 0 };
    }
    if (typeof playerId !== 'string' || !playerId) return { ResultCode: 0 };
    const room = [body.AppId, body.AppVersion, body.Region, body.GameId].join('/');
    if (name === 'leave') {
      if (this.find(playerId) === room) this.places.set(playerId, room, leftLife);
    } else {
      this.places.set(playerId, room, stayLife);
    }
    return { ResultCode: 0 };
  }
}
