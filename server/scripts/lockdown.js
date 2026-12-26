import { readFileSync } from 'node:fs';
import { PlayFab } from '../src/playfab.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const apis = read('./playfab-apis.json');
const allowed = read('../playfab-allow.json');

const wrong = allowed.filter((api) => !apis.includes(api) || /^(LoginWith|Register)/.test(api));
if (wrong.length) {
  console.error(`playfab-allow.json can't contain: ${wrong.join(', ')}`);
  process.exit(1);
}
const blocked = apis.filter((api) => !allowed.includes(api));

const { PLAYFAB_TITLE_ID: titleId, PLAYFAB_SECRET: playfabSecret } = process.env;
if (!titleId || !playfabSecret) {
  console.error('Run npm run setup first, so server/.env has your PlayFab details.');
  process.exit(1);
}

const playfab = new PlayFab({ titleId, playfabSecret }, process.env.PLAYFAB_URL);
const name = (api) => `pfrn:api--/Client/${api}`;
const allowedNames = new Set(allowed.map(name));
const denies = (policy, resource) =>
  policy.Statements.some((rule) => rule.Resource === resource && rule.Effect === 'Deny');
const isStale = (rule) =>
  rule.Comment === 'Deloadify' && rule.Effect === 'Deny' && allowedNames.has(rule.Resource);

const before = await playfab.call('/Admin/GetPolicy', { PolicyName: 'ApiPolicy' });
const kept = before.Statements.filter((rule) => !isStale(rule));
const reopened = before.Statements.length - kept.length;
const added = blocked
  .filter((api) => !denies(before, name(api)))
  .map((api) => ({
    Resource: name(api),
    Action: '*',
    Effect: 'Deny',
    Principal: '*',
    Comment: 'Deloadify',
  }));

if (added.length || reopened) {
  const result = await playfab.call('/Admin/UpdatePolicy', {
    PolicyName: 'ApiPolicy',
    PolicyVersion: before.PolicyVersion,
    OverwritePolicy: reopened > 0,
    Statements: reopened ? [...kept, ...added] : added,
  });
  for (const warning of result.Warnings ?? []) console.warn(`PlayFab warning: ${warning}`);
}

const after = await playfab.call('/Admin/GetPolicy', { PolicyName: 'ApiPolicy' });
const open = blocked.filter((api) => !denies(after, name(api)));
const lost = kept.filter(
  (old) => !after.Statements.some((rule) => rule.Resource === old.Resource && rule.Effect === old.Effect),
);

if (open.length || lost.length) {
  if (open.length) console.error(`Still open: ${open.join(', ')}`);
  if (lost.length) console.error(`Old rules now missing:\n${JSON.stringify(lost, null, 2)}`);
  process.exit(1);
}
console.log(
  `Done. ${blocked.length} client APIs are blocked and ${allowed.length} allowed ` +
    `(${added.length} blocked now, ${reopened} reopened).`,
);
