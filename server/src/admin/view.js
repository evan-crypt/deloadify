const size = 300;

export function make(tag, text = '', parent = null) {
  const item = document.createElement(tag);
  item.textContent = text;
  parent?.append(item);
  return item;
}

export function drawCounts(table, counts) {
  table.replaceChildren();
  const kinds = [...new Set(counts.map(({ kind }) => kind))];
  const days = [...new Set(counts.map(({ day }) => day))].reverse();
  const head = make('tr', '', table);
  ['Day', ...kinds].forEach((name) => make('th', name, head));
  for (const day of days) {
    const row = make('tr', '', table);
    make('th', day, row);
    for (const kind of kinds) {
      make('td', counts.find((item) => item.day === day && item.kind === kind)?.count ?? 0, row);
    }
  }
}

function readPath(points) {
  const path = [];
  for (let i = 0; i < points.length; i += 4) {
    path.push({ x: points[i], y: points[i + 1], z: points[i + 2], time: points[i + 3] });
  }
  return path;
}

function fit(path, across, up) {
  const range = (name) => {
    const values = path.map((point) => point[name]);
    return [Math.min(...values), Math.max(...values)];
  };
  const [left, right] = range(across);
  const [low, high] = range(up);
  const scale = (size - 40) / Math.max(right - left, high - low, 1);
  return (point) => [
    size / 2 + (point[across] - (left + right) / 2) * scale,
    size / 2 - (point[up] - (low + high) / 2) * scale,
  ];
}

function drawPath(brush, offset, title, path, place, now) {
  const seen = path.filter(({ time }) => time <= now);
  brush.save();
  brush.translate(offset, 0);
  brush.fillText(title, 8, 16);
  brush.beginPath();
  seen.forEach((point) => brush.lineTo(...place(point)));
  brush.stroke();
  brush.beginPath();
  brush.arc(...place(seen.at(-1) ?? path[0]), 5, 0, 7);
  brush.fill();
  brush.restore();
}

export function drawClip(parent, clip) {
  const path = readPath(clip.points);
  const length = path.at(-1).time;
  const box = make('figure', '', parent);
  const text = `${clip.kind}, seen by ${clip.from}, ${new Date(clip.time).toLocaleString()}`;
  make('figcaption', text, box);
  const canvas = make('canvas', '', box);
  canvas.width = size * 2;
  canvas.height = size;
  const brush = canvas.getContext('2d');
  const views = [
    ['From above', fit(path, 'x', 'z')],
    ['From the side', fit(path, 'x', 'y')],
  ];
  const show = (now) => {
    brush.clearRect(0, 0, canvas.width, canvas.height);
    brush.font = '14px system-ui';
    brush.fillStyle = brush.strokeStyle = '#d9480f';
    views.forEach(([title, place], i) => drawPath(brush, i * size, title, path, place, now));
  };
  show(length);
  make('button', 'Play', box).onclick = () => {
    const start = performance.now();
    const tick = () => {
      const now = (performance.now() - start) / 1000;
      show(now);
      if (now < length) requestAnimationFrame(tick);
    };
    tick();
  };
}
