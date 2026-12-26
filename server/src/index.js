import { Alerts } from './alerts.js';
import { createApp } from './app.js';
import { readConfig, readRewards } from './config.js';
import { History } from './history.js';
import { Meta } from './meta.js';
import { PlayFab } from './playfab.js';
import { Service } from './service.js';

let config;
let rewards;
let history;
try {
  config = readConfig(process.env);
  rewards = readRewards();
  history = new History(config.dataDir);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const service = new Service({
  config,
  rewards,
  history,
  alerts: new Alerts(config.alertUrl),
  meta: new Meta(config),
  playfab: new PlayFab(config),
  log: (line) => console.log(JSON.stringify(line)),
});
const server = createApp(service, config);

server.listen(config.port, () => {
  console.log(`Deloadify is listening on port ${config.port}`);
  if (!config.dataDir) console.warn('No volume: strikes and sessions are lost on restart');
  if (config.allowSideload) console.warn('ALLOW_SIDELOAD is on: turn it off before release');
  if (config.watchOnly) console.warn('SCAN_MODE is watch: set it to block before release');
  if (config.devKey) console.warn('DEV_KEY is set: remove it before release');
});

process.on('SIGTERM', () => {
  server.close(() => {
    history.close();
    process.exit(0);
  });
});
