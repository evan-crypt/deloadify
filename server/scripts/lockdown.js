import { PlayFab } from '../src/playfab.js';

const blocked = [
  'LoginWithAndroidDeviceID',
  'LoginWithApple',
  'LoginWithBattleNet',
  'LoginWithCustomID',
  'LoginWithEmailAddress',
  'LoginWithFacebook',
  'LoginWithFacebookInstantGamesId',
  'LoginWithGameCenter',
  'LoginWithGoogleAccount',
  'LoginWithGooglePlayGamesServices',
  'LoginWithIOSDeviceID',
  'LoginWithKongregate',
  'LoginWithNintendoServiceAccount',
  'LoginWithNintendoSwitchDeviceId',
  'LoginWithOpenIdConnect',
  'LoginWithPlayFab',
  'LoginWithPSN',
  'LoginWithSteam',
  'LoginWithTwitch',
  'LoginWithXbox',
  'RegisterPlayFabUser',
  'AddUserVirtualCurrency',
  'SubtractUserVirtualCurrency',
  'UpdatePlayerStatistics',
];

const { PLAYFAB_TITLE_ID: titleId, PLAYFAB_SECRET: playfabSecret } = process.env;
if (!titleId || !playfabSecret) {
  console.error('Run npm run setup first, so server/.env has your PlayFab details.');
  process.exit(1);
}

const playfab = new PlayFab({ titleId, playfabSecret }, process.env.PLAYFAB_URL);
const name = (api) => `pfrn:api--/Client/${api}`;
const denies = (policy, resource) =>
  policy.Statements.some((rule) => rule.Resource === resource && rule.Effect === 'Deny');

const before = await playfab.call('/Admin/GetPolicy', { PolicyName: 'ApiPolicy' });
const missing = blocked.filter((api) => !denies(before, name(api)));

if (missing.length) {
  const result = await playfab.call('/Admin/UpdatePolicy', {
    PolicyName: 'ApiPolicy',
    PolicyVersion: before.PolicyVersion,
    OverwritePolicy: false,
    Statements: missing.map((api) => ({
      Resource: name(api),
      Action: '*',
      Effect: 'Deny',
      Principal: '*',
      Comment: 'Deloadify',
    })),
  });
  for (const warning of result.Warnings ?? []) console.warn(`PlayFab warning: ${warning}`);
}

const after = await playfab.call('/Admin/GetPolicy', { PolicyName: 'ApiPolicy' });
const open = blocked.filter((api) => !denies(after, name(api)));
const lost = before.Statements.filter(
  (old) => !after.Statements.some((rule) => rule.Resource === old.Resource && rule.Effect === old.Effect),
);

if (open.length || lost.length) {
  if (open.length) console.error(`Still open: ${open.join(', ')}`);
  if (lost.length) console.error(`Old rules now missing:\n${JSON.stringify(lost, null, 2)}`);
  process.exit(1);
}
console.log(`Done. ${blocked.length} client APIs are blocked (${missing.length} added now).`);
