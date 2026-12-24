import { Refused, offline } from './errors.js';
import { send } from './upstream.js';

export class PlayFab {
  constructor(config, base = `https://${config.titleId}.playfabapi.com`) {
    this.base = base;
    this.secret = config.playfabSecret;
  }

  async call(path, body) {
    const { body: reply } = await send('PlayFab', `${this.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-secretkey': this.secret },
      body: JSON.stringify(body),
    });
    if (reply.code === 200) return reply.data;
    if (reply.error === 'AccountBanned') throw new Refused(403, 'banned');
    throw offline(`PlayFab ${path}: ${reply.error ?? 'unknown'} ${reply.errorMessage ?? ''}`);
  }

  async login(customId) {
    const data = await this.call('/Server/LoginWithServerCustomId', {
      ServerCustomId: customId,
      CreateAccount: true,
    });
    return {
      id: data.PlayFabId,
      ticket: data.SessionTicket,
      entityId: data.EntityToken?.Entity?.Id ?? '',
      entityType: data.EntityToken?.Entity?.Type ?? '',
      entityToken: data.EntityToken?.EntityToken ?? '',
    };
  }

  async read(id, key) {
    const data = await this.call('/Server/GetUserInternalData', { PlayFabId: id, Keys: [key] });
    return data.Data?.[key]?.Value;
  }

  write(id, values) {
    return this.call('/Server/UpdateUserInternalData', { PlayFabId: id, Data: values });
  }

  async pay(id, currency, amount) {
    const data = await this.call('/Server/AddUserVirtualCurrency', {
      PlayFabId: id,
      VirtualCurrency: currency,
      Amount: amount,
    });
    return data.Balance;
  }

  async readTitle(key) {
    const data = await this.call('/Server/GetTitleInternalData', { Keys: [key] });
    return data.Data?.[key];
  }

  writeTitle(key, value) {
    return this.call('/Server/SetTitleInternalData', { Key: key, Value: value });
  }

  ban(id, hours, reason) {
    const ban = { PlayFabId: id, Reason: reason };
    if (hours) ban.DurationInHours = hours;
    return this.call('/Server/BanUsers', { Bans: [ban] });
  }

  unban(id) {
    return this.call('/Server/RevokeAllBansForUser', { PlayFabId: id });
  }
}
