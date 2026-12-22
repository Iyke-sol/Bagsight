// Vercel build: sync the database schema (production only), then build the server and web app.
import { execSync } from 'node:child_process';

const run = (cmd, env = process.env) => execSync(cmd, { stdio: 'inherit', env });

// Schema changes need a direct connection. Neon provides one as DATABASE_URL_UNPOOLED.
const directUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (process.env.VERCEL_ENV === 'production' && directUrl) {
  run('npm run db:push --workspace server -- --skip-generate', { ...process.env, DATABASE_URL: directUrl });
} else {
  console.log('Skipping database schema sync (not a production build, or DATABASE_URL is not set).');
}

run('npm run build');
run('npm run audit:secrets');
