import { parseArgs } from 'node:util';

const usage = `Usage:
  npm run ban -- PLAYER_ID --reason "Speed hacks" [--hours 24] [--device]
  npm run ban -- PLAYER_ID --undo [--ban-id BAN_ID]`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    reason: { type: 'string' },
    hours: { type: 'string', default: '0' },
    device: { type: 'boolean', default: false },
    undo: { type: 'boolean', default: false },
    'ban-id': { type: 'string' },
  },
});

const { SERVER_URL: server, ADMIN_KEY: key } = process.env;
if (!server || !key) fail('Add SERVER_URL and ADMIN_KEY to server/.env first.');

const [playerId] = positionals;
if (!playerId || (!values.undo && !values.reason)) fail(usage);

const body = values.undo
  ? { playerId, banId: values['ban-id'] }
  : { playerId, reason: values.reason, hours: Number(values.hours), device: values.device };

const response = await fetch(new URL(`/v1/admin/${values.undo ? 'unban' : 'ban'}`, server), {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-admin-key': key },
  body: JSON.stringify(body),
});
const reply = await response.json();
if (!response.ok) fail(`Failed (${response.status}): ${reply.error}`);
console.log(reply);
