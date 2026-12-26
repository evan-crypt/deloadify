import { createHash, randomBytes } from 'node:crypto';
import { badRequest } from './errors.js';

const forever = 100 * 365 * 24 * 3_600_000;
const roles = ['viewer', 'moderator', 'owner'];
const maxRules = 50;

const hash = (key) => createHash('sha256').update(key).digest('hex');

export const canUse = (role, needed) => roles.indexOf(role) >= roles.indexOf(needed);

export class Staff {
  constructor(history) {
    this.history = history;
    this.people = history.map('people');
    this.found = history.map('rules');
    this.files = history.map('files');
  }

  find(key) {
    if (typeof key !== 'string' || !key) return null;
    const wanted = hash(key);
    const match = this.people.entries().find(([, person]) => person.hash === wanted);
    return match ? { name: match[0], role: match[1].role } : null;
  }

  rules() {
    return Object.fromEntries(this.found.entries());
  }

  setRule({ rule, mode }) {
    if (typeof rule !== 'string' || !/^[\x21-\x7b\x7d\x7e]{4,80}$/.test(rule)) {
      throw badRequest('rule must be 4 to 80 characters without spaces or |');
    }
    if (mode === 'off') {
      this.found.delete(rule);
      return { saved: true };
    }
    if (!['watch', 'block'].includes(mode)) throw badRequest('mode must be watch, block or off');
    if (!this.found.get(rule) && this.found.entries().length >= maxRules) throw badRequest('too many rules');
    this.found.set(rule, mode, forever);
    return { saved: true };
  }

  setPerson({ name, role }) {
    if (typeof name !== 'string' || !/^[\w-]{2,32}$/.test(name) || name === 'owner') {
      throw badRequest('name must be 2 to 32 letters or numbers');
    }
    if (role === 'off') {
      this.people.delete(name);
      return { saved: true };
    }
    if (!roles.includes(role)) throw badRequest('role must be viewer, moderator, owner or off');
    const key = randomBytes(32).toString('hex');
    this.people.set(name, { role, hash: hash(key) }, forever);
    return { key };
  }

  setFiles({ version, files }) {
    if (typeof version !== 'string' || !/^[\w.-]{1,32}$/.test(version)) throw badRequest('version is wrong');
    if (files === null) {
      this.files.delete(version);
      return { saved: true };
    }
    const valid =
      files &&
      typeof files === 'object' &&
      Object.entries(files).every(
        ([name, file]) =>
          name.endsWith('.obb') &&
          file?.size > 0 &&
          Array.isArray(file.hashes) &&
          file.hashes.length === Math.ceil(file.size / 1_048_576) &&
          file.hashes.every((text) => typeof text === 'string' && text.length === 44),
      );
    if (!valid || !Object.keys(files).length) throw badRequest('files are not valid');
    this.files.set(version, files, forever);
    return { saved: true };
  }

  show() {
    return {
      rules: this.rules(),
      people: this.people.entries().map(([name, { role }]) => ({ name, role })),
      files: this.files.entries().map(([version, files]) => ({ version, names: Object.keys(files) })),
      actions: this.history.actions(),
    };
  }
}
