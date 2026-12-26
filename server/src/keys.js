import { createPublicKey, verify } from 'node:crypto';
import { badRequest } from './errors.js';

function load(text) {
  return createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' });
}

export function readKey(text) {
  let curve;
  try {
    curve = load(text).asymmetricKeyDetails?.namedCurve;
  } catch {
    curve = null;
  }
  if (curve !== 'prime256v1') throw badRequest('key is not a P-256 public key');
  return text;
}

export function checkSign(key, message, signature) {
  if (typeof signature !== 'string' || !signature) return false;
  return verify('sha256', Buffer.from(message), load(key), Buffer.from(signature, 'base64'));
}
