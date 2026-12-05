import path from 'node:path';
import { existsSync } from 'node:fs';
import { context } from 'esbuild';

for (const envFile of ['.env.development.local', '.env.local', '.env']) {
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

const port = Number(process.env.PORT) || 3000;
const supabaseUrl = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
const supabasePublishableKey = (
  process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
)?.trim();
const canBundle = Boolean(supabaseUrl && supabasePublishableKey);

if (!canBundle) {
  console.warn(
    '[dev] SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY are not set; serving the committed public/js/app.js without live rebuilds.'
  );
}

// write: false keeps dev bundles in memory so the committed production bundle is never overwritten.
const ctx = await context(
  canBundle
    ? {
        entryPoints: [path.resolve('src', 'app.ts')],
        bundle: true,
        sourcemap: true,
        platform: 'browser',
        target: 'es2020',
        outfile: path.resolve('public', 'js', 'app.js'),
        write: false,
        define: {
          __SUPABASE_URL__: JSON.stringify(supabaseUrl),
          __SUPABASE_PUBLISHABLE_KEY__: JSON.stringify(supabasePublishableKey)
        }
      }
    : { entryPoints: [], write: false }
);

if (canBundle) await ctx.watch();

const { port: listeningPort } = await ctx.serve({ servedir: 'public', host: '0.0.0.0', port });
console.log(`[dev] Serving public/ at http://localhost:${listeningPort}`);
