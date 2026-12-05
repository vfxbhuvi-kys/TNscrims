import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { build, transform } from 'esbuild';

const supabaseUrl = process.env.SUPABASE_URL?.trim();
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error(
    'Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in the build environment before running npm run build.'
  );
}

await build({
  entryPoints: [path.resolve('src', 'app.ts')],
  bundle: true,
  minify: true,
  legalComments: 'linked',
  platform: 'browser',
  target: 'es2020',
  outfile: path.resolve('public', 'js', 'app.js'),
  define: {
    __SUPABASE_URL__: JSON.stringify(supabaseUrl),
    __SUPABASE_PUBLISHABLE_KEY__: JSON.stringify(supabasePublishableKey)
  }
});

// Minify the shipped stylesheet with the already-installed esbuild dependency.
const cssPath = path.resolve('public', 'css', 'styles.css');
const cssSource = await readFile(cssPath, 'utf8');
const minifiedCss = await transform(cssSource, { loader: 'css', minify: true, target: 'es2020' });
await writeFile(cssPath, minifiedCss.code);
