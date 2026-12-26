import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { readConfig } from '../src/config.js';

const file = new URL('../.env', import.meta.url);
const questions = [
  ['META_APP_ID', 'Meta App ID'],
  ['META_APP_SECRET', 'Meta App Secret'],
  ['PACKAGE_ID', 'Package name (com.studio.game)'],
  ['CERT_SHA256', 'Keystore SHA-256 fingerprint'],
  ['PLAYFAB_TITLE_ID', 'PlayFab Title ID'],
  ['PLAYFAB_SECRET', 'PlayFab secret key'],
];

if (existsSync(file)) {
  console.error('server/.env already exists. Delete it first if you want to start over.');
  process.exit(1);
}

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const lines = prompt[Symbol.asyncIterator]();
const values = {};
for (const [name, label] of questions) {
  process.stdout.write(`${label}: `);
  values[name] = ((await lines.next()).value ?? '').trim();
}
prompt.close();

for (const name of ['JWT_SECRET', 'PHOTON_KEY', 'ADMIN_KEY', 'DEV_KEY', 'CONTENT_KEY']) {
  values[name] = randomBytes(32).toString('hex');
}
values.ALLOW_SIDELOAD = 'true';
values.SCAN_MODE = 'watch';

try {
  readConfig(values);
} catch (error) {
  console.error(`\n${error.message}\n\nNothing was saved. Run npm run setup again.`);
  process.exit(1);
}

const text = Object.entries(values).map(([name, value]) => `${name}=${value}`).join('\n');
writeFileSync(file, `${text}\n`, { mode: 0o600 });
console.log(`\nSaved to server/.env. Paste this into the Railway Raw Editor:\n\n${text}\n`);
