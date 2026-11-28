// Which Flagsmith Node SDK does a project pin? Read from npm, pnpm or yarn lockfiles as committed at a git ref.
//
// Every resolver returns the direct dependencies that are a supported SDK package:
//   [{ dependency, package, version }]
// `dependency` is the name in package.json (it differs from `package` for npm aliases).

export const SUPPORTED = ['flagsmith-nodejs', '@flagsmith/nodejs'];
export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];

export function lockKind(file) {
  const base = file.split('/').pop();
  if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') return 'npm';
  if (base === 'pnpm-lock.yaml') return 'pnpm';
  if (base === 'yarn.lock') return 'yarn';
  return null;
}

// "npm:@flagsmith/nodejs@9.5.0" or "@flagsmith/nodejs@9.5.0" -> { name, spec }
function splitAlias(s) {
  const v = String(s).replace(/^npm:/, '');
  const at = v.lastIndexOf('@');
  return at > 0 ? { name: v.slice(0, at), spec: v.slice(at + 1) } : null;
}

// ---- npm (lockfile v1-v3, including workspaces) ----
function fromNpm(text, importer) {
  const lock = JSON.parse(text);
  const found = [];
  if (lock.packages) {
    const key = importer === '.' ? '' : importer;
    const root = lock.packages[key] || {};
    const direct = { ...(root.dependencies || {}), ...(root.devDependencies || {}), ...(root.optionalDependencies || {}) };
    for (const dep of Object.keys(direct)) {
      const entry = lock.packages[key ? `${key}/node_modules/${dep}` : `node_modules/${dep}`] || lock.packages[`node_modules/${dep}`];
      if (!entry) continue;
      const name = entry.name || dep; // npm aliases record the real package name
      if (SUPPORTED.includes(name)) found.push({ dependency: dep, package: name, version: entry.version });
    }
  } else if (lock.dependencies) {
    for (const [dep, entry] of Object.entries(lock.dependencies)) {
      const alias = /^npm:/.test(entry.version || '') ? splitAlias(entry.version) : null;
      const name = alias ? alias.name : dep;
      if (SUPPORTED.includes(name)) found.push({ dependency: dep, package: name, version: alias ? alias.spec : entry.version });
    }
  }
  return found;
}

// ---- pnpm (lockfile 5.x-9.x) ----
// A small reader for the subset of YAML that pnpm writes: nested "key: value" maps. Sequences and
// block scalars are skipped. Enough for importers/dependencies; not a general YAML parser.
export function parseSimpleYaml(text) {
  const root = {};
  const stack = [{ indent: -1, node: root }];
  const unquote = (s) => s.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#') || raw.trim().startsWith('- ')) continue;
    const indent = raw.length - raw.trimStart().length;
    const m = /^((?:'[^']*'|"[^"]*"|[^:'"]+)+?):(?:\s+(.*))?$/.exec(raw.trim());
    if (!m) continue;
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    const key = unquote(m[1].trim());
    if (m[2] === undefined || m[2] === '') {
      parent[key] = {};
      stack.push({ indent, node: parent[key] });
    } else parent[key] = unquote(m[2].trim());
  }
  return root;
}

function fromPnpm(text, importer) {
  const lock = parseSimpleYaml(text);
  const found = [];
  const section = lock.importers ? lock.importers[importer] || {} : lock; // 5.x single project: top level
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies'])
    for (const [dep, v] of Object.entries(section[group] || {})) {
      let version = typeof v === 'string' ? v : v && v.version;
      if (!version) continue;
      version = String(version).replace(/\(.*$/, ''); // peer suffix: 8.1.1(foo@1.0.0)
      const alias = splitAlias(version);
      const name = alias ? alias.name : dep;
      if (SUPPORTED.includes(name)) found.push({ dependency: dep, package: name, version: alias ? alias.spec : version });
    }
  return found;
}

// ---- yarn (classic v1 and berry) ----
function fromYarn(text, manifest) {
  const pkg = JSON.parse(manifest);
  const direct = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
  // header descriptors -> version
  const blocks = new Map();
  let headers = null;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.startsWith('#')) continue;
    if (!/^\s/.test(raw) && raw.trimEnd().endsWith(':')) {
      headers = raw
        .trimEnd()
        .slice(0, -1)
        .split(/,\s*/)
        .map((h) => h.trim().replace(/^"(.*)"$/, '$1'));
      continue;
    }
    const m = /^\s+version:?\s+"?([^"\s]+)"?\s*$/.exec(raw);
    if (m && headers) {
      for (const h of headers) blocks.set(h, m[1]);
      headers = null;
    }
  }
  const found = [];
  for (const [dep, range] of Object.entries(direct)) {
    const alias = /^npm:/.test(range) ? splitAlias(range) : null;
    const name = alias ? alias.name : dep;
    if (!SUPPORTED.includes(name)) continue;
    const version = blocks.get(`${dep}@${range}`) ?? blocks.get(`${dep}@npm:${range}`) ?? (alias ? blocks.get(`${dep}@npm:${alias.name}@${alias.spec}`) : undefined);
    if (version) found.push({ dependency: dep, package: name, version });
  }
  return found;
}

export function sdkFromLockfile(kind, text, { importer = '.', manifest = null } = {}) {
  if (kind === 'npm') return fromNpm(text, importer);
  if (kind === 'pnpm') return fromPnpm(text, importer);
  if (kind === 'yarn') {
    if (!manifest) throw new Error('yarn.lock needs the package.json at the same ref');
    return fromYarn(text, manifest);
  }
  throw new Error(`unsupported lockfile kind ${kind}`);
}
