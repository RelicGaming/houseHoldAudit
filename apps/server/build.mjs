// Bundles the server entry points into dist/. Workspace code (@hha/shared) is bundled in;
// npm dependencies stay external and are installed in the runtime image.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

await build({
  entryPoints: [
    'src/server.ts',
    'src/migrate.ts',
    'src/seed.ts',
    'src/verify-audit.ts',
    'src/reset-two-factor.ts',
  ],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external: Object.keys(pkg.dependencies),
  define: { 'process.env.APP_VERSION': JSON.stringify(pkg.version) },
  logLevel: 'info',
});
