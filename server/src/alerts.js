const quiet = 10 * 60_000;
const maxLines = 15;

const clean = (text) => text.replace(/[`\r\n]/g, ' ').slice(0, 100);

export class Alerts {
  #lines = [];
  #sent = new Map();
  #timer = null;

  constructor(url = '', delay = 5000) {
    Object.assign(this, { url, delay });
  }

  add(kind, playerId, reason) {
    if (!this.url) return;
    const now = Date.now();
    for (const [key, time] of this.#sent) if (now - time > quiet) this.#sent.delete(key);
    const key = `${kind}.${playerId}`;
    if (this.#sent.has(key)) return;
    this.#sent.set(key, now);
    this.#lines.push(`${kind}: ${clean(playerId)} (${clean(reason)})`);
    this.#timer ??= setTimeout(() => this.#send(), this.delay).unref();
  }

  async #send() {
    this.#timer = null;
    const lines = this.#lines.splice(0);
    const more = lines.length - maxLines;
    const text = lines.slice(0, maxLines).join('\n') + (more > 0 ? `\nand ${more} more` : '');
    try {
      const { ok, status } = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: `\`\`\`\n${text}\n\`\`\``, allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(8000),
      });
      if (!ok) console.error(JSON.stringify({ event: 'alert_failed', status }));
    } catch (error) {
      console.error(JSON.stringify({ event: 'alert_failed', reason: error.name }));
    }
  }
}
