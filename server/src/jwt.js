import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const issuer = 'deloadify';
const header = encode({ alg: 'HS256', typ: 'JWT' });

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function mac(text, secret) {
  return createHmac('sha256', secret).update(text).digest();
}

export function sign(claims, audience, seconds, secret, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const payload = {
    ...claims,
    iss: issuer,
    aud: audience,
    jti: randomUUID(),
    iat,
    exp: iat + seconds,
  };
  const text = `${header}.${encode(payload)}`;
  return `${text}.${mac(text, secret).toString('base64url')}`;
}

export function verify(token, audience, secret, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== header) return null;

  const expected = mac(`${parts[0]}.${parts[1]}`, secret);
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (claims.iss !== issuer || claims.aud !== audience) return null;
  if (claims.exp <= Math.floor(now / 1000)) return null;
  return claims;
}
