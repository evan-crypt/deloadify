import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getKey, lock } from '../src/vault.js';

const [version, folder, ...paths] = process.argv.slice(2);
const { CONTENT_KEY: secret } = process.env;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!paths.length) fail('Usage: npm run lock -- 1.4.0 PROJECT/Assets/StreamingAssets/Deloadify FILE...');
if (!secret || secret.length < 32) fail('Add a CONTENT_KEY of at least 32 characters to server/.env first.');

mkdirSync(folder, { recursive: true });
for (const path of paths) {
  const name = basename(path);
  writeFileSync(join(folder, `${name}.lock`), lock(getKey(secret, version), name, readFileSync(path)));
  console.log(`Locked ${name} for version ${version}`);
}
