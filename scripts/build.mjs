import path from 'node:path';
import { build } from 'esbuild';

await build({
  entryPoints: [path.resolve('src', 'app.ts')],
  bundle: true,
  minify: true,
  legalComments: 'linked',
  platform: 'browser',
  target: 'es2020',
  outfile: path.resolve('public', 'js', 'app.js'),
  define: {
    __SUPABASE_URL__: JSON.stringify(process.env.SUPABASE_URL || ''),
    __SUPABASE_PUBLISHABLE_KEY__: JSON.stringify(process.env.SUPABASE_PUBLISHABLE_KEY || '')
  }
});
