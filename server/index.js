import { VERSION } from '../core/app-info.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const { app, attach, close } = createApp(config);

const server = app.listen(config.port, config.host, (error) => {
  if (error) throw error;
  console.log(`Coax ${VERSION} listening on port ${config.port}`);
  console.log('Crossplay relay is at /relay');
  console.log(config.navidromeUrl
    ? `Locked to the Navidrome server at ${config.navidromeUrl}`
    : config.allowedServers.length
      ? `Accepting these Navidrome servers: ${config.allowedServers.join(', ')}`
      : 'Accepting any public Navidrome server (private addresses are refused)');
});

attach(server);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(() => {
      close();
      process.exit(0);
    });
    // Do not wait for someone's half-played song.
    server.closeAllConnections();
  });
}
