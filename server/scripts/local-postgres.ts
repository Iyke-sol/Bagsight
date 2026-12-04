import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

/**
 * Local development helper: starts a real PostgreSQL instance in `server/.pgdata`
 * on port 5433 when neither Docker nor a system Postgres installation is present.
 *
 * Usage:
 *   npm run db:local --workspace server
 */
const dataDir = path.resolve(process.cwd(), '.pgdata');
const port = Number(process.env.LOCAL_PG_PORT ?? 5433);
const user = 'postgres';
const password = process.env.LOCAL_PG_PASSWORD ?? 'postgres';
const dbName = 'longtail';

async function main() {
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user,
    password,
    port,
    persistent: true,
    onLog: () => undefined,
    onError: (msg) => console.error('[pg]', msg),
  });

  await pg.initialise().catch(() => {
    // Already initialised on disk — safe to proceed.
  });
  await pg.start();
  await pg.createDatabase(dbName).catch(() => {
    // Database already exists.
  });

  const url = `postgresql://${user}:${password}@127.0.0.1:${port}/${dbName}?schema=public`;
  console.log('\n==============================================================');
  console.log('LONG TAIL — Embedded PostgreSQL running');
  console.log(`DATABASE_URL=${url}`);
  console.log('Keep this terminal open, set DATABASE_URL in server/.env, and run:');
  console.log('  npm run db:push --workspace server');
  console.log('==============================================================\n');

  const shutdown = async () => {
    console.log('\nStopping embedded PostgreSQL...');
    await pg.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start embedded PostgreSQL:', err);
  process.exit(1);
});
