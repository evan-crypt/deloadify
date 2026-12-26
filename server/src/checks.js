import { createHash } from 'node:crypto';
import { Refused, reject } from './errors.js';

const maxAge = 300;

export function bind(nonce, userId, report, key) {
  return createHash('sha384').update(`${nonce}.${userId}.${report}.${key}`).digest('base64url');
}

function isOlder(version, minimum) {
  const have = String(version).split('.').map((part) => parseInt(part, 10) || 0);
  const need = minimum.split('.').map(Number);
  for (let i = 0; i < Math.max(have.length, need.length); i += 1) {
    const difference = (have[i] ?? 0) - (need[i] ?? 0);
    if (difference) return difference < 0;
  }
  return false;
}

const chunk = 1_048_576;
const findings = ['root', 'hooks', 'libs', 'exec', 'patched'];

export function checkFiles(files, expected, seeds) {
  const problems = [];
  for (const [name, { size, hashes }] of Object.entries(expected)) {
    const file = files.find((item) => item?.name === name);
    if (!file) problems.push(`files: ${name} is missing`);
    else if (
      file.size !== size ||
      !Array.isArray(file.hashes) ||
      !seeds.every((seed, i) => file.hashes[i] === hashes[seed % Math.ceil(size / chunk)])
    ) {
      problems.push(`files: ${name} was changed`);
    }
  }
  for (const file of files) {
    if (!Object.hasOwn(expected, file?.name)) problems.push(`files: ${String(file?.name).slice(0, 80)} is extra`);
  }
  return problems;
}

export function readReport(text, { drill, seeds, rules }, expected) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return ['report is not JSON'];
  }
  if (report?.v !== 3 || ![...findings, 'drill', 'rules', 'files'].every((name) => Array.isArray(report[name]))) {
    return ['report is incomplete'];
  }
  const problems = [];
  if (report.scanned !== true) problems.push('device scan did not finish');
  if (report.traced !== false) problems.push('debugger attached');
  if (report.code !== drill) problems.push('scan is for another request');
  for (const name of ['map', 'thread']) {
    if (!report.drill.includes(name)) problems.push(`scan missed the ${name} decoy`);
  }
  for (const name of findings) {
    if (report[name].length) {
      problems.push(`${name}: ${report[name].slice(0, 5).map(String).join(', ')}`);
    }
  }
  for (const [rule, mode] of Object.entries(rules)) {
    if (mode === 'block' && report.rules.includes(rule)) problems.push(`rule: ${rule}`);
  }
  if (expected) problems.push(...checkFiles(report.files, expected, seeds));
  return problems;
}

export function readHits(text, rules) {
  const hits = JSON.parse(text)?.rules;
  return Object.keys(rules).filter((rule) => rules[rule] === 'watch' && hits?.includes?.(rule));
}

export function checkClaims(claims, nonce, config, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  const request = claims.request_details ?? {};
  const app = claims.app_state ?? {};
  const device = claims.device_state ?? {};

  if (request.nonce !== nonce) throw reject('attestation is for another request');
  if (!(request.exp > seconds)) throw reject('attestation expired');
  if (!(Math.abs(seconds - request.timestamp) <= maxAge)) throw reject('attestation is old');

  if (claims.device_ban?.is_banned) throw new Refused(403, 'banned', 'device ban');
  if (device.device_integrity_state !== 'Advanced') {
    throw reject(`device integrity is ${device.device_integrity_state}`);
  }
  if (typeof device.unique_id !== 'string' || !device.unique_id) {
    throw reject('device id missing');
  }

  if (app.package_id !== config.packageId) throw reject(`package is ${app.package_id}`);
  const certs = [app.package_cert_sha256_digest ?? []].flat().map((c) => String(c).toLowerCase());
  if (!certs.some((cert) => config.certs.includes(cert))) {
    throw reject(`signed with ${certs.join(', ') || 'no certificate'}`);
  }
  if (app.app_integrity_state !== 'StoreRecognized' && !config.allowSideload) {
    throw reject(`app integrity is ${app.app_integrity_state}`);
  }
  if (config.minVersion && isOlder(app.version, config.minVersion)) {
    throw new Refused(403, 'outdated', `version ${app.version}`);
  }
  return { deviceId: device.unique_id, version: String(app.version) };
}
