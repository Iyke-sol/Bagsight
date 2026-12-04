import { createApp } from './app.js';
import { config } from './config/env.js';
import { disconnectDb } from './db/client.js';
import { logger } from './lib/logger.js';
import { liveStream } from './services/coingecko/ws.js';
import { startBackgroundWorkers, stopBackgroundWorkers } from './workers/scheduler.js';

const app = createApp();

const server = app.listen(config.PORT, config.HOST, () => {
  logger.info(
    {
      host: config.HOST,
      port: config.PORT,
      env: config.NODE_ENV,
      coingeckoConfigured: config.coingeckoConfigured,
      databaseConfigured: config.databaseConfigured,
      llmConfigured: config.llmConfigured,
    },
    'LONG TAIL backend listening',
  );

  liveStream.start();
  startBackgroundWorkers();
});

const shutdown = async (signal: string) => {
  logger.info({ signal }, 'Shutting down LONG TAIL backend');
  stopBackgroundWorkers();
  liveStream.stop();
  server.close(async () => {
    await disconnectDb();
    process.exit(0);
  });
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
