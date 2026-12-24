import { offline } from './errors.js';
import { send } from './upstream.js';

const forever = 52560000;

export class Meta {
  constructor(config, base = 'https://graph.oculus.com') {
    this.base = base;
    this.access = `OC|${config.metaAppId}|${config.metaSecret}`;
  }

  async checkUser(userId, nonce) {
    const { status, body } = await send('Meta', `${this.base}/user_nonce_validate`, {
      method: 'POST',
      body: new URLSearchParams({ access_token: this.access, nonce, user_id: userId }),
    });
    if (status === 401 || body.error?.code === 190) {
      throw offline('Meta refused META_APP_ID / META_APP_SECRET');
    }
    return status === 200 && body.is_valid === true;
  }

  async readToken(token) {
    const query = new URLSearchParams({ token, access_token: this.access });
    const { status, body } = await send(
      'Meta',
      `${this.base}/platform_integrity/verify?${query}`,
    );
    const result = body.data?.[0];
    if (status !== 200 || result?.message !== 'success') {
      return { error: result?.message ?? body.error?.message ?? `status ${status}` };
    }
    try {
      return { claims: JSON.parse(Buffer.from(result.claims, 'base64url').toString('utf8')) };
    } catch {
      return { error: 'unreadable claims' };
    }
  }

  async #ban(params) {
    const query = new URLSearchParams({
      method: 'POST',
      ...params,
      access_token: this.access,
    });
    const { body } = await send(
      'Meta',
      `${this.base}/platform_integrity/device_ban?${query}`,
      { method: 'POST' },
    );
    if (body.message !== 'Success') {
      throw new Error(body.error?.message ?? 'device ban refused');
    }
    return body.ban_id;
  }

  banDevice(deviceId, hours) {
    const minutes = hours ? Math.min(Math.ceil(hours * 60), forever) : forever;
    return this.#ban({
      unique_id: deviceId,
      is_banned: 'true',
      remaining_time_in_minute: String(minutes),
    });
  }

  unbanDevice(banId) {
    return this.#ban({ ban_id: banId, is_banned: 'false', remaining_time_in_minute: '0' });
  }
}
