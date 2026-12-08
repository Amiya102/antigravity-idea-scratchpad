import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const local = pathname => new URL(pathname, root);

export async function writeAppHtml(script, styles) {
  const [template, sidecar] = await Promise.all([
    readFile(local('mcp-src/app/template.html'), 'utf8'),
    readFile(local('sidecars/idea_scratchpad/index.html'), 'utf8')
  ]);
  const body = sidecar.match(/<body>([\s\S]*?)<\/body>/)[1]
    .replace('<!-- sp:preload -->', '').replace('<!-- sp:app -->', '');
  const html = template
    .replace('<!-- sp:editor -->', () => body.trim())
    .replace('<!-- sp:styles -->', () => `<style>\n${styles.replace(/<\/style/gi, '<\\/style')}\n</style>`)
    .replace('<!-- sp:app -->', () => `<script>\n${script.replace(/<\/script/gi, '<\\/script')}\n</script>`);
  const size = Buffer.byteLength(html);
  if (size >= 2 * 1024 * 1024) throw new Error(`Bundled MCP HTML is too large (${size} bytes)`);
  await mkdir(local('mcp/'), { recursive: true });
  await writeFile(local('mcp/app.html'), html);
  console.log(`[build-mcp] mcp/app.html (${size} bytes)`);
}

async function buildMcp() {
  const common = { absWorkingDir: fileURLToPath(root), bundle: true, logLevel: 'silent' };
  const [client, css, server] = await Promise.all([
    build({ ...common, entryPoints: ['mcp-src/app/main.js'], platform: 'browser', format: 'iife',
      target: 'es2022', minify: true, write: false }),
    build({ ...common, entryPoints: ['mcp-src/app/styles.css'], platform: 'browser', minify: true, write: false }),
    build({ ...common, entryPoints: ['mcp-src/server.mjs'], outfile: 'mcp/server.mjs', platform: 'node',
      format: 'esm', target: 'node22', external: ['../sidecars/idea_scratchpad/lib/store.mjs', 'node:*'],
      banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
      minify: true, write: false })
  ]);
  await writeAppHtml(client.outputFiles[0].text, css.outputFiles[0].text);
  await writeFile(local('mcp/server.mjs'), server.outputFiles[0].contents);
  console.log('[build-mcp] mcp/server.mjs');
}

if (import.meta.main) await buildMcp();
