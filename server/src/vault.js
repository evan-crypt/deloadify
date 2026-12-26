import { createCipheriv, createHmac, randomBytes } from 'node:crypto';

const hmac = (key, text) => createHmac('sha256', key).update(text).digest();

export function getKey(secret, version) {
  return secret ? hmac(secret, `vault.${version}`).toString('hex') : '';
}

export function lock(key, name, data) {
  const secret = Buffer.from(key, 'hex');
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', hmac(secret, 'lock'), iv);
  const body = Buffer.concat([iv, cipher.update(data), cipher.final()]);
  const mac = createHmac('sha256', hmac(secret, 'check')).update(`${name}\n`).update(body).digest();
  return Buffer.concat([mac, body]);
}
