import path from 'node:path';
import { createApp } from './src/app.js';
import { openStore } from './src/store.js';

const MB = 1024 * 1024;
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';

const store = openStore(path.resolve(process.env.DATA_DIR ?? 'data'));
const app = createApp({
  store,
  maxFileBytes: Number(process.env.MAX_FILE_MB ?? 50) * MB,
  maxTotalBytes: Number(process.env.MAX_TOTAL_MB ?? 2048) * MB,
});

store.sweep();
const sweeper = setInterval(() => store.sweep(), 60 * 1000);

const server = app.listen(port, host, (err) => {
  if (err) {
    console.error(`Could not start on port ${port}: ${err.message}`);
    process.exit(1);
  }
  console.log(`File Cloakroom is open at http://localhost:${port}`);
});

function stop() {
  clearInterval(sweeper);
  server.close(() => {
    store.close();
    process.exit(0);
  });
  server.closeIdleConnections();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
