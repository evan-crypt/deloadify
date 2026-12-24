import { offline } from './errors.js';

export async function send(service, url, options = {}) {
  let response;
  let body;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
    body = await response.json();
  } catch (error) {
    throw offline(`${service} request failed: ${error.name}`);
  }
  if (response.status >= 500 || response.status === 429) {
    throw offline(`${service} returned ${response.status}`);
  }
  return { status: response.status, body };
}
