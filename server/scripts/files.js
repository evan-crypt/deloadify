import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';

const chunk = 1_048_576;
const [version, ...paths] = process.argv.slice(2);
const { SERVER_URL: server, ADMIN_KEY: key } = process.env;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!version || !paths.length) fail('Usage: npm run files -- 1.4.0 main.1.com.studio.game.obb');
if (!server || !key) fail('Add SERVER_URL and ADMIN_KEY to server/.env first.');

async function read(path) {
  const hashes = [];
  let size = 0;
  let hash = createHash('sha256');
  for await (let data of createReadStream(path, { highWaterMark: chunk })) {
    while (data.length) {
      const part = data.subarray(0, chunk - (size % chunk));
      hash.update(part);
      size += part.length;
      data = data.subarray(part.length);
      if (size % chunk === 0) {
        hashes.push(hash.digest('base64'));
        hash = createHash('sha256');
      }
    }
  }
  if (size % chunk) hashes.push(hash.digest('base64'));
  return { size, hashes };
}

const files = {};
for (const path of paths) files[basename(path)] = await read(path);
const response = await fetch(new URL('/v1/admin/files', server), {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-admin-key': key },
  body: JSON.stringify({ version, files }),
});
const reply = await response.json();
if (!response.ok) fail(`Failed (${response.status}): ${reply.error}`);
console.log(`Saved ${paths.length} file(s) for version ${version}.`);
