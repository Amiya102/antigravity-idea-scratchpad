import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, rmdir, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
const sidecar = path.join('sidecars', 'idea_scratchpad');
const files = ['plugin.json', 'logo.svg', 'README.md', 'mcp_config.json', ...['sidecar.json', 'server.mjs', 'index.html']
  .map(name => path.join(sidecar, name))];
const managed = ['mcp', ...['app', 'lib'].map(name => path.join(sidecar, name))];
let target = process.env.ANTIGRAVITY_PLUGIN_TARGET || path.join(os.homedir(), '.gemini', 'config', 'plugins', 'idea-scratchpad');
let dryRun = false;

async function inspect(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

function isInside(root, item) {
  const relative = path.relative(root, item);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

function overlapsSource(root, target) {
  return isInside(target, root) ||
    ['mcp', 'mcp-src', 'node_modules', sidecar, 'scripts', 'skills', 'test'].some(directory => isInside(path.join(root, directory), target));
}

async function retiredLauncherFiles(root) {
  const manifest = path.join(root, 'plugin.json');
  if (!(await inspect(manifest))?.isFile()) return [];
  if (JSON.parse(await readFile(manifest, 'utf8')).name !== 'idea-scratchpad') return [];
  const names = ['launch-scratchpad.cmd'];
  if ((await inspect(path.join(root, 'desktop')))?.isDirectory()) {
    names.push(...['launcher.mjs', 'toolbar.mjs', 'toolbar.css'].map(name => path.join('desktop', name)));
  }
  const found = [];
  for (const name of names) {
    if ((await inspect(path.join(root, name)))?.isFile()) found.push(name);
  }
  return found;
}

async function ensureDirectory(directory) {
  const info = await inspect(directory);
  if (info && !info.isDirectory()) throw new Error(`Expected a directory at ${directory}`);
  if (!info) await mkdir(directory);
}

async function copyRegularFile(from, to) {
  const current = await inspect(to);
  if (current && !current.isFile()) throw new Error(`Expected a regular file at ${to}`);
  await copyFile(from, to);
}

async function removeStale(root, file) {
  if (!isInside(root, file) || file === root) throw new Error(`Invalid stale path ${file}`);
  const info = await lstat(file);
  if (!info.isDirectory()) {
    await unlink(file);
    return;
  }
  const resolved = await realpath(file);
  if (!isInside(root, resolved) || resolved === root) throw new Error(`Invalid stale directory ${resolved}`);
  for (const name of await readdir(file)) await removeStale(root, path.join(file, name));
  await rmdir(file);
}

async function syncDirectory(from, to, root) {
  await ensureDirectory(to);
  const entries = await readdir(from, { withFileTypes: true });
  const expected = new Set(entries.map(entry => entry.name));
  for (const name of await readdir(to)) {
    if (!expected.has(name)) await removeStale(root, path.join(to, name));
  }
  for (const entry of entries) {
    const sourcePath = path.join(from, entry.name);
    const targetPath = path.join(to, entry.name);
    if (entry.isDirectory()) await syncDirectory(sourcePath, targetPath, root);
    else if (entry.isFile()) await copyRegularFile(sourcePath, targetPath);
    else throw new Error(`Unsupported source entry ${sourcePath}`);
  }
}

async function install() {
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--target' && args[index + 1] && !args[index + 1].startsWith('--')) {
      target = args[++index];
    } else {
      throw new Error('Usage: node scripts/install.mjs [--dry-run] [--target <directory>]');
    }
  }
  target = path.resolve(target);
  const plan = [...files, ...managed.map(directory => directory + path.sep)];
  if (dryRun) {
    for (const name of await retiredLauncherFiles(target)) plan.push('remove ' + name);
    console.log(`[install] Dry run → ${target}\n${plan.map(file => `  ${file}`).join('\n')}`);
    return;
  }
  if (overlapsSource(path.resolve(source), target)) {
    throw new Error('Choose an install target separate from the plugin source files.');
  }
  for (const file of ['mcp/app.html', 'mcp/server.mjs']) {
    const info = await stat(path.join(source, file)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info?.isFile()) throw new Error(`Missing ${file}. Run node scripts/build-mcp.mjs first.`);
  }
  await mkdir(target, { recursive: true });
  const root = await realpath(target);
  const sourceRoot = await realpath(source);
  if (overlapsSource(sourceRoot, root)) {
    throw new Error('Choose an install target separate from the plugin source files.');
  }
  const marker = path.join(root, '.update-in-progress');
  const handle = await open(marker, 'wx');
  try {
    await handle.close();
    const retired = await retiredLauncherFiles(root);
    await ensureDirectory(path.join(root, 'sidecars'));
    await ensureDirectory(path.join(root, sidecar));
    for (const file of files) await copyRegularFile(path.join(source, file), path.join(root, file));
    for (const directory of managed) await syncDirectory(path.join(source, directory), path.join(root, directory), root);
    for (const name of retired) await unlink(path.join(root, name));
    const oldDesktop = path.join(root, 'desktop');
    if (retired.length && (await inspect(oldDesktop))?.isDirectory() && !(await readdir(oldDesktop)).length) {
      await rmdir(oldDesktop);
    }
  } finally {
    await unlink(marker);
  }
  console.log(`[install] Installed → ${root}`);
}

install().catch(error => {
  console.error('[install]', error.message);
  process.exitCode = 1;
});
