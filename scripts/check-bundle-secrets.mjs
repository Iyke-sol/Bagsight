import fs from 'node:fs';
import path from 'node:path';

/**
 * Security audit script: scans the compiled `web/dist` bundle to ensure no
 * API keys, private env values, database URLs, or direct CoinGecko Pro API calls
 * ever leak into client assets.
 */
const distDir = path.resolve(process.cwd(), 'web', 'dist');

if (!fs.existsSync(distDir)) {
  console.error('web/dist does not exist. Run `npm run build` first.');
  process.exit(1);
}

const forbiddenPatterns = [
  { name: 'Direct browser call to pro-api.coingecko.com', regex: /https:\/\/pro-api\.coingecko\.com/i },
  { name: 'Direct browser WebSocket to stream.coingecko.com', regex: /wss:\/\/stream\.coingecko\.com/i },
  { name: 'CoinGecko Pro query param key', regex: /x_cg_pro_api_key=/i },
  { name: 'CoinGecko Pro header assignment', regex: /["']x-cg-pro-api-key["']\s*:/i },
  { name: 'CoinGecko key token (CG-...)', regex: /\bCG-[A-Za-z0-9]{16,}\b/ },
  { name: 'OpenAI/LLM key token (sk-...)', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'PostgreSQL connection URL', regex: /postgres(?:ql)?:\/\/[^\s"']+/i },
  { name: 'Env assignment of COINGECKO_API_KEY', regex: /COINGECKO_API_KEY\s*[:=]\s*["'][A-Za-z0-9_-]{8,}["']/ },
  { name: 'Env assignment of LLM_API_KEY', regex: /LLM_API_KEY\s*[:=]\s*["'][A-Za-z0-9_-]{8,}["']/ },
  { name: 'Env assignment of SESSION_SECRET', regex: /SESSION_SECRET\s*[:=]\s*["'][^"']{8,}["']/ },
];

for (const envKey of ['COINGECKO_API_KEY', 'LLM_API_KEY', 'SESSION_SECRET', 'DATABASE_URL']) {
  const val = process.env[envKey];
  if (val && val.length >= 8) {
    forbiddenPatterns.push({
      name: `Runtime env value of ${envKey}`,
      regex: new RegExp(val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    });
  }
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) files.push(...walk(full));
    else if (/\.(js|mjs|css|html|json|map)$/i.test(e.name)) files.push(full);
  }
  return files;
}

const files = walk(distDir);
let violations = 0;

for (const file of files) {
  const content = fs.readFileSync(file, 'utf8');
  for (const p of forbiddenPatterns) {
    if (p.regex.test(content)) {
      console.error(`[FAIL] ${p.name} detected in ${path.relative(process.cwd(), file)}`);
      violations++;
    }
  }
}

if (violations > 0) {
  console.error(`\nBundle secret audit failed with ${violations} violation(s).`);
  process.exit(1);
}

console.log(`[PASS] Scanned ${files.length} built frontend asset(s) in web/dist — 0 secret patterns or direct upstream keys found.`);
