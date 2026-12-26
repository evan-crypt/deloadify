import { readFileSync } from 'node:fs';

const required = [
  'META_APP_ID',
  'META_APP_SECRET',
  'PACKAGE_ID',
  'CERT_SHA256',
  'PLAYFAB_TITLE_ID',
  'PLAYFAB_SECRET',
  'JWT_SECRET',
  'PHOTON_KEY',
  'ADMIN_KEY',
];

const secrets = ['JWT_SECRET', 'PHOTON_KEY', 'ADMIN_KEY', 'DEV_KEY', 'CONTENT_KEY'];

function readCerts(value) {
  return value
    .split(',')
    .map((cert) => cert.replace(/[:\s]/g, '').toLowerCase())
    .filter(Boolean);
}

export function readRewards(file = new URL('../rewards.json', import.meta.url)) {
  const rewards = JSON.parse(readFileSync(file, 'utf8'));
  for (const [id, reward] of Object.entries(rewards)) {
    const valid =
      /^[a-z0-9_-]{1,32}$/.test(id) &&
      /^[A-Z0-9]{2}$/.test(reward.currency) &&
      Number.isInteger(reward.amount) &&
      reward.amount > 0 &&
      reward.hours > 0;
    if (!valid) throw new Error(`rewards.json: "${id}" is not a valid reward`);
  }
  return rewards;
}

export function readConfig(env) {
  const value = (name) => (env[name] ?? '').trim();
  const problems = required
    .filter((name) => !value(name))
    .map((name) => `${name} is missing`);

  for (const name of secrets) {
    if (value(name) && value(name).length < 32) {
      problems.push(`${name} must be at least 32 characters`);
    }
  }

  const certs = readCerts(value('CERT_SHA256'));
  if (certs.some((cert) => !/^[0-9a-f]{64}$/.test(cert))) {
    problems.push('CERT_SHA256 must be a SHA-256 fingerprint (64 hex characters)');
  }
  if (value('META_APP_ID') && !/^\d+$/.test(value('META_APP_ID'))) {
    problems.push('META_APP_ID must be a number');
  }
  if (value('PLAYFAB_TITLE_ID') && !/^[0-9A-Za-z]+$/.test(value('PLAYFAB_TITLE_ID'))) {
    problems.push('PLAYFAB_TITLE_ID must be only the ID, for example 1A2B3');
  }
  if (value('MIN_VERSION') && !/^\d+(\.\d+)*$/.test(value('MIN_VERSION'))) {
    problems.push('MIN_VERSION must look like 1.4.0');
  }
  if (value('SCAN_MODE') && !['watch', 'block'].includes(value('SCAN_MODE'))) {
    problems.push('SCAN_MODE must be watch or block');
  }
  if (value('REPORTS_TO_KICK') && !/^\d+$/.test(value('REPORTS_TO_KICK'))) {
    problems.push('REPORTS_TO_KICK must be a whole number');
  }
  if (value('ALERT_URL') && !/^https:\/\//.test(value('ALERT_URL'))) {
    problems.push('ALERT_URL must start with https://');
  }
  if (problems.length) {
    throw new Error(`Fix these variables:\n  - ${problems.join('\n  - ')}`);
  }

  return {
    port: Number(value('PORT') || 8080),
    metaAppId: value('META_APP_ID'),
    metaSecret: value('META_APP_SECRET'),
    packageId: value('PACKAGE_ID'),
    certs,
    allowSideload: value('ALLOW_SIDELOAD') === 'true',
    watchOnly: value('SCAN_MODE') === 'watch',
    reportsToKick: Number(value('REPORTS_TO_KICK') || 0),
    minVersion: value('MIN_VERSION'),
    titleId: value('PLAYFAB_TITLE_ID'),
    playfabSecret: value('PLAYFAB_SECRET'),
    jwtSecret: value('JWT_SECRET'),
    photonKey: value('PHOTON_KEY'),
    adminKey: value('ADMIN_KEY'),
    devKey: value('DEV_KEY'),
    contentKey: value('CONTENT_KEY'),
    alertUrl: value('ALERT_URL'),
    dataDir: value('DATA_DIR') || value('RAILWAY_VOLUME_MOUNT_PATH'),
    trustProxy: Boolean(env.RAILWAY_ENVIRONMENT_ID) || value('TRUST_PROXY') === 'true',
  };
}
