const find = (id) => document.getElementById(id);

function make(tag, text = '', parent = null) {
  const item = document.createElement(tag);
  item.textContent = text;
  parent?.append(item);
  return item;
}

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

function addButton(parent, text, job) {
  const button = make('button', text, parent);
  button.onclick = () => run(job);
  return button;
}

async function change(path, body, text) {
  await send(path, body);
  await show();
  return text;
}

function askBan(playerId, later) {
  const reason = prompt(`Reason for banning ${playerId}:`);
  if (!reason) return '';
  return change('ban', { playerId, reason, device: true, later }, later ? 'Queued.' : 'Banned.');
}

function draw(player) {
  const card = make('article', '', find('players'));
  make('h2', `${player.playerId} (score ${player.score})`, card);
  const notes = [player.online && 'online', player.queued && 'in next ban wave'].filter(Boolean);
  if (notes.length) make('p', notes.join(', '), card);
  const list = make('ul', '', card);
  for (const { time, kind, reason } of player.events) {
    make('li', `${new Date(time).toLocaleString()} ${kind}: ${reason}`, list);
  }
  if (player.playerId.startsWith('meta-')) return;
  const actions = make('div', '', card);
  actions.className = 'actions';
  addButton(actions, 'Ban now', () => askBan(player.playerId, false)).className = 'danger';
  addButton(actions, 'Add to ban wave', () => askBan(player.playerId, true));
  addButton(actions, 'Clear bans', () => change('unban', { playerId: player.playerId }, 'Cleared.'));
}

async function show() {
  const { players, queued } = await send('review');
  find('players').replaceChildren();
  players.forEach(draw);
  find('wave').hidden = !queued;
  find('wave').textContent = `Ban ${queued} queued now`;
  return players.length ? '' : 'No problems in the last 30 days.';
}

find('open').onsubmit = (event) => {
  event.preventDefault();
  run(show);
};
find('wave').onclick = () =>
  run(async () => {
    if (!confirm('Ban everyone in the queue?')) return '';
    const { banned, failed } = await send('wave');
    await show();
    return `Banned ${banned.length}, failed ${failed.length}.`;
  });
