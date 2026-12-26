import { parseArgs } from 'node:util';

const usage = `Usage:
  npm run ban -- PLAYER_ID --reason "Speed hacks" [--hours 24] [--account-only] [--later]
  npm run ban -- PLAYER_ID --undo [--ban-id BAN_ID]
  npm run ban -- --wave`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    reason: { type: 'string' },
    hours: { type: 'string', default: '0' },
    device: { type: 'boolean', default: true },
    'account-only': { type: 'boolean', default: false },
    later: { type: 'boolean', default: false },
    wave: { type: 'boolean', default: false },
    undo: { type: 'boolean', default: false },
    'ban-id': { type: 'string' },
  },
});

const { SERVER_URL: server, ADMIN_KEY: key } = process.env;
if (!server || !key) fail('Add SERVER_URL and ADMIN_KEY to server/.env first.');

const [playerId] = positionals;
if (!values.wave && (!playerId || (!values.undo && !values.reason))) fail(usage);

let path = 'ban';
let body = {
  playerId,
  reason: values.reason,
  hours: Number(values.hours),
  device: !values['account-only'],
  later: values.later,
};
if (values.undo) [path, body] = ['unban', { playerId, banId: values['ban-id'] }];
if (values.wave) [path, body] = ['wave', {}];

const response = await fetch(new URL(`/v1/admin/${path}`, server), {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-admin-key': key },
  body: JSON.stringify(body),
});
const reply = await response.json();
if (!response.ok) fail(`Failed (${response.status}): ${reply.error}`);
console.log(reply);
