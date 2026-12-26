import { drawClip, drawCounts, make } from './view.js';

const find = (id) => document.getElementById(id);
const when = (time) => new Date(time).toLocaleString();

async function send(path, body = {}) {
  const response = await fetch(`/v1/admin/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-key': find('key').value.trim() },
    body: JSON.stringify(body),
  });
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error);
  return reply;
}

async function run(job) {
  try {
    find('status').textContent = 'Working...';
    find('status').textContent = (await job()) ?? '';
  } catch (error) {
    find('status').textContent = `Failed: ${error.message}`;
  }
}

function addButton(parent, text, job, danger = false) {
  const button = make('button', text, parent);
  if (danger) button.className = 'danger';
  button.onclick = () => run(job);
}

async function change(path, body, text) {
  await send(path, body);
  await show();
  return text;
}

function askBan(playerId, extra, text) {
  const reason = prompt(`Reason for banning ${playerId}:`);
  return reason ? change('ban', { playerId, reason, ...extra }, text) : '';
}

function drawActions(card, playerId) {
  const actions = make('div', '', card);
  actions.className = 'actions';
  const add = (text, job, danger) => addButton(actions, text, job, danger);
  add('Recheck now', async () => {
    const { online } = await send('recheck', { playerId });
    return online ? 'They must pass a new check within 3 minutes.' : 'That player is offline.';
  });
  add('Kick for 30 minutes', () => change('kick', { playerId }, 'Kicked.'));
  add('Ban for 24 hours', () => askBan(playerId, { hours: 24 }, 'Banned for 24 hours.'));
  add('Add to ban wave', () => askBan(playerId, { device: true, later: true }, 'Queued.'));
  add('Ban forever', () => askBan(playerId, { device: true }, 'Banned.'), true);
  add('Clear bans', () => change('unban', { playerId }, 'Cleared.'));
}

function drawPlayer(player, role) {
  const { playerId } = player;
  const card = make('article', '', find('players'));
  make('h3', `${playerId} (score ${player.score})`, card);
  const notes = [player.online && 'online', player.queued && 'in next ban wave'].filter(Boolean);
  if (notes.length) make('p', notes.join(', '), card);
  const list = make('ul', '', card);
  for (const { time, kind, reason } of player.events) make('li', `${when(time)} ${kind}: ${reason}`, list);
  if (player.clips) {
    const box = make('div', '', card);
    addButton(box, `Show ${player.clips} clip(s)`, async () => {
      const { clips } = await send('clips', { playerId });
      box.replaceChildren();
      clips.forEach((clip) => drawClip(box, clip));
    });
  }
  if (role !== 'viewer' && !playerId.startsWith('meta-')) drawActions(card, playerId);
}

function drawList(id, items, text, remove) {
  find(id).replaceChildren();
  for (const item of items) {
    const line = make('li', text(item), find(id));
    if (remove) addButton(line, 'Remove', () => change(...remove(item), 'Removed.'));
  }
}

async function showSettings() {
  const { rules, people, files, actions, warnings } = await send('settings');
  drawList('warnings', warnings.length ? warnings : ['Nothing found.'], (text) => text);
  drawList('rules', Object.entries(rules), ([rule, mode]) => `${rule} (${mode})`, ([rule]) => [
    'rule',
    { rule, mode: 'off' },
  ]);
  drawList('people', people, ({ name, role }) => `${name} (${role})`, ({ name }) => [
    'person',
    { name, role: 'off' },
  ]);
  drawList('files', files, ({ version, names }) => `${version}: ${names.join(', ')}`, ({ version }) => [
    'files',
    { version, files: null },
  ]);
  drawList('actions', actions, ({ time, name, action, detail }) => `${when(time)} ${name} ${action} ${detail}`);
}

async function show() {
  const { role, players, queued, online, counts } = await send('review');
  find('board').hidden = false;
  find('online').textContent = `${online} online, ${queued} waiting for a ban wave`;
  drawCounts(find('counts'), counts);
  find('players').replaceChildren();
  players.forEach((player) => drawPlayer(player, role));
  if (!players.length) make('p', 'No problems in the last 30 days.', find('players'));
  find('wave').hidden = !queued || role === 'viewer';
  find('wave').textContent = `Ban ${queued} queued now`;
  find('settings').hidden = role !== 'owner';
  if (role === 'owner') await showSettings();
}

const onSend = (id, job) => {
  find(id).onsubmit = (event) => {
    event.preventDefault();
    run(() => job(Object.fromEntries(new FormData(event.target))));
  };
};
onSend('open', show);
onSend('rule', (rule) => change('rule', rule, 'Saved.'));
onSend('person', async (person) => {
  const { key } = await send('person', person);
  find('new-key').textContent = `Key for ${person.name}, shown once: ${key}`;
  await show();
});
find('wave').onclick = () =>
  run(async () => {
    if (!confirm('Ban everyone in the queue?')) return '';
    const { banned, failed } = await send('wave');
    await show();
    return `Banned ${banned.length}, failed ${failed.length}.`;
  });
