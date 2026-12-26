import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ExpiringMap } from './store.js';

const life = 30 * 24 * 3_600_000;
const weights = { suspended: 40, scan: 25, headset: 15, report: 10 };

class SavedMap extends ExpiringMap {
  constructor(db, name, clock) {
    super(clock);
    this.name = name;
    const rows = db.prepare('SELECT key, value, until FROM items WHERE map = ?').all(name);
    for (const { key, value, until } of rows) super.set(key, JSON.parse(value), until - clock());
    this.save = db.prepare('INSERT OR REPLACE INTO items (map, key, value, until) VALUES (?, ?, ?, ?)');
    this.drop = db.prepare('DELETE FROM items WHERE map = ? AND key = ?');
  }

  set(key, value, ms) {
    super.set(key, value, ms);
    this.save.run(this.name, key, JSON.stringify(value), this.clock() + ms);
  }

  delete(key) {
    super.delete(key);
    this.drop.run(this.name, key);
  }
}

export class History {
  constructor(folder = '', clock = Date.now) {
    this.clock = clock;
    const file = folder ? join(folder, 'deloadify.db') : ':memory:';
    try {
      this.db = new DatabaseSync(file);
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS items (
          map TEXT, key TEXT, value TEXT, until INTEGER, PRIMARY KEY (map, key)
        );
        CREATE TABLE IF NOT EXISTS events (
          time INTEGER, kind TEXT, player TEXT, reason TEXT
        );
        CREATE INDEX IF NOT EXISTS event_players ON events (player, time);
      `);
    } catch (error) {
      throw new Error(`Cannot write to ${file}: ${error.message}`);
    }
    this.insert = this.db.prepare('INSERT INTO events VALUES (?, ?, ?, ?)');
  }

  map(name) {
    return new SavedMap(this.db, name, this.clock);
  }

  add(kind, playerId, reason) {
    this.insert.run(this.clock(), kind, playerId, reason.slice(0, 500));
  }

  prune() {
    this.db.prepare('DELETE FROM events WHERE time < ?').run(this.clock() - life);
  }

  review(limit = 100) {
    const scores = Object.entries(weights)
      .map(([kind, weight]) => `WHEN '${kind}' THEN ${weight}`)
      .join(' ');
    const rows = this.db
      .prepare(
        `SELECT player AS playerId, MIN(100, SUM(CASE kind ${scores} ELSE 0 END)) AS score,
          MAX(time) AS lastSeen FROM events WHERE time >= ?
          GROUP BY player ORDER BY score DESC, lastSeen DESC LIMIT ?`,
      )
      .all(this.clock() - life, limit);
    const recent = this.db.prepare(
      'SELECT time, kind, reason FROM events WHERE player = ? ORDER BY time DESC LIMIT 5',
    );
    return rows.map((row) => ({ ...row, events: recent.all(row.playerId) }));
  }

  close() {
    this.db.close();
  }
}
