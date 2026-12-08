import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const moduleOrder = Object.freeze(['ui.js', 'api.js', 'dropdown.js', 'capture-view.js', 'main.js']);
const names = ['index.html', 'app/styles.css', ...moduleOrder.map(name => `app/${name}`)];

function wrapModule(source, name, loaded) {
  const exports = [];
  source = source.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+['"]\.\/([\w-]+\.js)['"];?[^\S\n]*/gm,
    (_, bindings, dependency) => {
      if (!loaded.has(dependency)) throw new Error(`${name} depends on unloaded module ${dependency}`);
      const destructuring = bindings.trim().replace(/\s+as\s+/g, ': ');
      return `\nconst { ${destructuring} } = __spModules[${JSON.stringify(dependency)}];`;
    }
  ).replace(/^(\s*)export\s+((?:async\s+)?function|const)\s+([\w$]+)/gm, (_, indent, kind, binding) => {
    exports.push(binding);
    return `${indent}${kind} ${binding}`;
  });
  return `__spModules[${JSON.stringify(name)}] = (() => {\n${source}\nreturn { ${exports.join(', ')} };\n})();`;
}

function inlineElement(html, marker, element, content) {
  if (html.split(marker).length !== 2) throw new Error(`Expected one ${marker} marker`);
  const escaped = content.replace(new RegExp(`</${element}`, 'gi'), match => match.replace('/', '\\/'));
  return html.replace(marker, () => `<${element}>\n${escaped}\n</${element}>`);
}

export function createUiBundle({ directory = root } = {}) {
  const files = names.map(name => path.join(directory, name));
  let cache;
  return async function bundle(preload = '') {
    const stamps = await Promise.all(files.map(async file => {
      const info = await stat(file);
      return `${info.mtimeMs}:${info.size}`;
    }));
    const key = stamps.join('|');
    if (cache?.key === key && cache.preload === preload) return cache.html;
    const [template, styles, ...sources] = await Promise.all(files.map(file => readFile(file, 'utf8')));
    const loaded = new Set();
    const modules = sources.map((source, index) => {
      const name = moduleOrder[index];
      const wrapped = wrapModule(source, name, loaded);
      loaded.add(name);
      return wrapped;
    });
    const script = `(() => {\n'use strict';\nconst __spModules = Object.create(null);\n${modules.join('\n')}\n})();`;
    const page = preload ? inlineElement(template, '<!-- sp:preload -->', 'script', preload) :
      template.replace('<!-- sp:preload -->', '');
    const html = inlineElement(inlineElement(page, '<!-- sp:styles -->', 'style', styles),
      '<!-- sp:app -->', 'script', script);
    cache = { key, html, preload };
    return html;
  };
}
