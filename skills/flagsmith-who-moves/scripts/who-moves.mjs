#!/usr/bin/env node
// Who Moves? — which synthetic customers does a Flagsmith Node SDK upgrade move, and is that intended?
//
//   versions  --config F --base REF --head REF       SDK versions from the two lockfiles (git show)
//   prepare   --config F --base REF --head REF       install both pinned SDKs into .who-moves/sdk (network)
//   capture   --environment NAME --out FILE          read-only export via `flagsmith environment document`
//   replay    --config F --base REF --head REF       evaluate every fixture x flag on both SDKs, offline
//   decide    --config F --fixture ID --flag NAME --expect on|off [--value V] --reason TEXT [--reviewer NAME]
//                                                    record a HUMAN decision for one fixture x flag
//   check     --config F --base REF --head REF       replay + enforce reviewed expectations (CI entry point)
//   fixtures  --config F --out FILE [--include-overrides] [--dry-run]
//                                                    generate synthetic fixtures from the snapshot's segment rules
//
// replay/check evaluate every flag in the snapshot unless the config's "flags" (or --flags a,b) narrows
// them, for each fixture plus one environment-level row (@environment, no identity). An SDK that throws
// is recorded as an observation: ERROR -> ON on the old SDK is a reviewable move, an error on the new
// SDK always fails. If the SDK version is the same at both refs there is nothing to compare (exit 0).
//
// Every command prints ONE compact JSON object (or readable text with --format text).
// Exit codes: 0 passed/ok · 1 usage error · 2 review required · 3 inconclusive (a promised check could not run).

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { generateFixtures } from './generate.mjs';
import { LOCKFILES, SUPPORTED, lockKind, sdkFromLockfile } from './lockfiles.mjs';
import { toJUnit, toMarkdown } from './report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXIT = { ok: 0, usage: 1, review: 2, inconclusive: 3 };
const ENV_ROW = '@environment'; // the environment-level evaluation (no identity); fixture ids can't start with @
const LIST_LIMIT = 40; // text output lists at most this many rows per section; the evidence file has all of them
const SMALL_RUN = 12; // runs with at most this many checks also list their unchanged rows

class Inconclusive extends Error {
  constructor(reason, details = {}) {
    super(reason);
    this.details = details;
  }
}
class Usage extends Error {}

// ------------------------------------------------------------------ args, output

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new Usage(`unexpected argument: ${a}`);
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) opts[key] = true;
    else {
      opts[key] = next;
      i++;
    }
  }
  return { cmd, opts };
}

let FORMAT = 'json';
function emit(payload, code, text) {
  if (FORMAT === 'text' && text) process.stdout.write(text.endsWith('\n') ? text : text + '\n');
  else process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(code);
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const short = (h) => h.slice(0, 12);
const onoff = (o) => (!o ? '?' : o.error ? 'ERROR' : !o.present ? 'MISSING' : o.enabled ? 'ON' : 'OFF');
const show = (o) => (!o || o.error || !o.present ? onoff(o) : o.value === null || o.value === undefined ? onoff(o) : `${onoff(o)} (${JSON.stringify(o.value)})`);
const same = (a, b) => JSON.stringify(pick(a)) === JSON.stringify(pick(b));
function pick(o) {
  if (!o) return null;
  if (o.error) return { error: true };
  if (!o.present) return { present: false };
  return { present: true, enabled: o.enabled, value: o.value ?? null };
}

// ------------------------------------------------------------------ config + inputs

function loadConfig(file) {
  if (!file) throw new Usage('--config <who-moves.json> is required');
  const cfgPath = path.resolve(file);
  if (!fs.existsSync(cfgPath)) throw new Usage(`config not found: ${file}`);
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const dir = path.dirname(cfgPath);
  const at = (p) => (p ? path.resolve(dir, p) : null);
  return {
    path: cfgPath,
    dir,
    lockfile: cfg.lockfile || null, // null = auto-detect npm, pnpm or yarn at each ref
    snapshot: at(cfg.snapshot),
    fixtures: (Array.isArray(cfg.fixtures) ? cfg.fixtures : cfg.fixtures ? [cfg.fixtures] : []).map(at), // one or more files, merged
    expectations: at(cfg.expectations || 'who-moves/expectations.json'),
    flags: Array.isArray(cfg.flags) && cfg.flags.length ? cfg.flags : null, // null = every flag in the snapshot
    work: path.join(dir, '.who-moves'),
  };
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    throw new Inconclusive(`git ${args.join(' ')} failed: ${(e.stderr || e.message).toString().trim().split('\n')[0]}`);
  }
}

// Where each side's SDK comes from: the lockfile at a git ref (default), an explicit pkg@version,
// or a local checkout of the SDK (for SDK maintainers testing a branch before a release).
function lockfileAt(cfg, ref, prefix) {
  if (cfg.lockfile) return path.posix.normalize(path.posix.join(prefix, cfg.lockfile));
  // Auto-detect: the config's directory first, then each parent up to the repo root (monorepos).
  const parts = prefix.split('/').filter(Boolean);
  for (let i = parts.length; i >= 0; i--) {
    const dir = parts.slice(0, i).join('/');
    for (const name of LOCKFILES) {
      const candidate = dir ? `${dir}/${name}` : name;
      try {
        execFileSync('git', ['cat-file', '-e', `${ref}:${candidate}`], { cwd: cfg.dir, stdio: 'ignore' });
        return candidate;
      } catch {
        /* not at this ref */
      }
    }
  }
  throw new Inconclusive(`no lockfile (${LOCKFILES.join(', ')}) found at ${ref}; set "lockfile" in the config or pass --before-sdk/--after-sdk`);
}

function sideFromLockfile(cfg, ref) {
  const prefix = git(['rev-parse', '--show-prefix'], cfg.dir).trim().replace(/\/$/, '');
  const commit = git(['rev-parse', '--short=12', `${ref}^{commit}`], cfg.dir).trim();
  const lockPath = lockfileAt(cfg, commit, prefix);
  const kind = lockKind(lockPath);
  if (!kind) throw new Inconclusive(`unsupported lockfile ${lockPath}: use ${LOCKFILES.join(', ')}`);
  const text = git(['show', `${commit}:${lockPath}`], cfg.dir);
  const importer = path.posix.relative(path.posix.dirname(lockPath) === '.' ? '' : path.posix.dirname(lockPath), prefix) || '.';
  let found;
  try {
    const manifest = kind === 'yarn' ? git(['show', `${commit}:${prefix ? `${prefix}/` : ''}package.json`], cfg.dir) : null;
    found = sdkFromLockfile(kind, text, { importer, manifest });
  } catch (e) {
    if (e instanceof Inconclusive) throw e;
    throw new Inconclusive(`${lockPath} at ${ref} could not be read: ${e.message}`);
  }
  if (found.length === 0) throw new Inconclusive(`no Flagsmith Node SDK (${SUPPORTED.join(' or ')}) is a direct dependency at ${ref} (${lockPath})`);
  if (found.length > 1) throw new Inconclusive(`more than one Flagsmith Node SDK is a direct dependency at ${ref}; can't tell which one the app uses`, { found });
  return { source: 'lockfile', ref, commit, lockfile: lockPath, ...found[0], label: found[0].version };
}

const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
function sideFromSpec(spec, otherPackage) {
  const s = String(spec);
  if (/^[./~]/.test(s) || (fs.existsSync(s) && fs.statSync(s).isDirectory())) {
    const dir = path.resolve(s.replace(/^~(?=$|\/)/, process.env.HOME || '~'));
    const pj = path.join(dir, 'package.json');
    if (!fs.existsSync(pj)) throw new Inconclusive(`local SDK ${s}: no package.json`);
    const meta = JSON.parse(fs.readFileSync(pj, 'utf8'));
    if (!SUPPORTED.includes(meta.name)) throw new Inconclusive(`local SDK ${s} is ${meta.name}, not ${SUPPORTED.join(' or ')}`);
    let rev = '';
    try {
      const out = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      // Only the SDK checkout's own commit counts, not a repo that happens to contain the directory.
      if (fs.realpathSync(out(['rev-parse', '--show-toplevel'])) === fs.realpathSync(dir)) rev = out(['rev-parse', '--short=7', 'HEAD']);
    } catch {
      /* not a git checkout */
    }
    return { source: 'local', ref: s, commit: null, dependency: meta.name, package: meta.name, version: meta.version, path: dir, label: `${meta.version}+local${rev ? `.${rev}` : ''}` };
  }
  const at = s.lastIndexOf('@');
  const pkg = at > 0 ? s.slice(0, at) : otherPackage || null;
  const version = at > 0 ? s.slice(at + 1) : s;
  if (!EXACT.test(version)) throw new Usage(`SDK spec ${s}: give an exact version (8.1.1), pkg@version (@flagsmith/nodejs@9.5.0) or a path to a local SDK checkout`);
  const name = pkg || (Number(version.split('.')[0]) >= 9 ? '@flagsmith/nodejs' : 'flagsmith-nodejs');
  if (!SUPPORTED.includes(name)) throw new Usage(`SDK spec ${s}: package must be ${SUPPORTED.join(' or ')}`);
  return { source: 'explicit', ref: `${name}@${version}`, commit: null, dependency: name, package: name, version, label: version };
}

function versionsFor(cfg, opts) {
  const base = opts.base || process.env.WHO_MOVES_BASE;
  const head = opts.head || process.env.WHO_MOVES_HEAD;
  const beforeSpec = opts['before-sdk'];
  const afterSpec = opts['after-sdk'];
  if ((!beforeSpec && !base) || (!afterSpec && !head))
    throw new Usage('give --base <ref> and --head <ref> (or WHO_MOVES_BASE / WHO_MOVES_HEAD), or --before-sdk / --after-sdk');
  const fromRef = (ref) => sideFromLockfile(cfg, ref);
  let after = afterSpec ? null : fromRef(head);
  let before = null;
  if (!beforeSpec) {
    try {
      before = fromRef(base);
    } catch (e) {
      // The app (or its Flagsmith SDK) is new in this change: there is no "before" to compare with.
      if (e instanceof Inconclusive && after && /^no (lockfile|Flagsmith Node SDK)/.test(e.message)) return { added: true, after, base, reason: e.message, lockfile: after.lockfile };
      throw e;
    }
  }
  if (!before) before = sideFromSpec(beforeSpec, after && after.package);
  if (!after) after = sideFromSpec(afterSpec, before.package);
  const sdk_args = [...(beforeSpec ? ['--before-sdk', String(beforeSpec)] : []), ...(afterSpec ? ['--after-sdk', String(afterSpec)] : [])];
  return {
    lockfile: after.lockfile || before.lockfile || null,
    before,
    after,
    sdk_args,
    changed: before.package !== after.package || before.label !== after.label || (before.path || '') !== (after.path || ''),
  };
}

const sideRef = (s) => (s.commit ? `${s.ref}(${s.commit})` : s.ref);
const sdkLine = (sdk) => (sdk.before_package && sdk.before_package !== sdk.package ? `${sdk.before_package} ${sdk.before} -> ${sdk.package} ${sdk.after}` : `${sdk.package} ${sdk.before} -> ${sdk.after}`);

function loadSnapshot(file, flags) {
  if (!file) throw new Inconclusive('no snapshot configured: set "snapshot" in the config or pass --snapshot');
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    throw new Inconclusive(`snapshot is unreadable: ${path.basename(file)}`);
  }
  if (!buf.length) throw new Inconclusive('snapshot is empty');
  let doc;
  try {
    doc = JSON.parse(buf);
  } catch {
    throw new Inconclusive('snapshot is not valid JSON (expected a Flagsmith environment document)');
  }
  if (!Array.isArray(doc.feature_states) || !doc.project)
    throw new Inconclusive('snapshot is not a Flagsmith environment document (no feature_states / project)');
  const names = [...new Set(doc.feature_states.map((fs_) => fs_.feature && fs_.feature.name).filter(Boolean))].sort();
  if (!names.length) throw new Inconclusive('the snapshot has no flags (feature_states is empty)');
  if (!flags) return { sha256: sha(buf), names, selected: names };
  const missing = flags.filter((f) => !names.includes(f));
  if (missing.length) throw new Inconclusive(`requested flag(s) not in the snapshot: ${missing.join(', ')}`, { available: names.slice(0, 20) });
  return { sha256: sha(buf), names, selected: flags };
}

function readFixtureFile(file) {
  if (!fs.existsSync(file)) throw new Inconclusive(`fixtures file is missing: ${path.basename(file)}`);
  let list;
  try {
    list = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Inconclusive(`fixtures file is not valid JSON: ${path.basename(file)}`);
  }
  if (!Array.isArray(list)) throw new Inconclusive(`fixtures file must be a JSON list: ${path.basename(file)}`);
  return list;
}

function loadFixtures(files) {
  if (!files.length) throw new Inconclusive('no fixtures file configured: set "fixtures" in the config (run `fixtures --out` to generate one)');
  const list = [];
  const from = new Map();
  for (const file of files)
    for (const f of readFixtureFile(file)) {
      if (!f || typeof f.id !== 'string' || !f.id) throw new Inconclusive('every fixture needs a string "id"');
      if (f.id.startsWith('@')) throw new Inconclusive(`fixture id ${f.id}: ids starting with @ are reserved (${ENV_ROW} is the environment-level row)`);
      if (from.has(f.id)) throw new Inconclusive(`duplicate fixture id: ${f.id} (${[from.get(f.id), path.basename(file)].join(' and ')})`);
      from.set(f.id, path.basename(file));
      if (f.traits && typeof f.traits !== 'object') throw new Inconclusive(`fixture ${f.id}: "traits" must be an object`);
      list.push({ id: f.id, traits: f.traits || {} });
    }
  if (list.length === 0) throw new Inconclusive('no fixtures: add at least one synthetic identity');
  return { list, sha256: sha(JSON.stringify(list)) };
}

// ------------------------------------------------------------------ SDK install + offline evaluation

function sdkDir(cfg, pkg, version) {
  return path.join(cfg.work, 'sdk', `${pkg.replace('/', '__')}@${version}`);
}

function cleanEnv() {
  // No credentials reach npm or the evaluator.
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^FLAGSMITH|TOKEN|SECRET|API_KEY|PASSWORD/i.test(k)) env[k] = v;
  return env;
}

// The directory the evaluator requires for one side: a local checkout as-is, or a pinned install.
function sdkEntry(cfg, side, offline) {
  if (side.source !== 'local') return ensureSdk(cfg, side.package, side.version, offline);
  try {
    createRequire(import.meta.url).resolve(side.path);
  } catch {
    throw new Inconclusive(`local SDK ${side.ref} can't be loaded: build it first (npm ci && npm run build in that checkout)`);
  }
  return side.path;
}

function ensureSdk(cfg, pkg, version, offline) {
  const dir = sdkDir(cfg, pkg, version);
  const entry = path.join(dir, 'node_modules', pkg);
  const pj = path.join(entry, 'package.json');
  if (fs.existsSync(pj) && JSON.parse(fs.readFileSync(pj, 'utf8')).version === version) return entry;
  if (offline) throw new Inconclusive(`${pkg}@${version} is not installed and --offline was given; run \`prepare\` first`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}\n');
  const r = spawnSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--omit=dev', `${pkg}@${version}`], {
    cwd: dir,
    env: cleanEnv(),
    encoding: 'utf8',
  });
  if (r.status !== 0 || !fs.existsSync(pj)) throw new Inconclusive(`could not install ${pkg}@${version}: ${(r.stderr || '').trim().split('\n').slice(-1)[0]}`);
  const got = JSON.parse(fs.readFileSync(pj, 'utf8')).version;
  if (got !== version) throw new Inconclusive(`installed ${pkg}@${got}, expected ${version}`);
  return entry;
}

function evaluate(entry, snapshot, fixtures, flags) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'evaluate.cjs')], {
    input: JSON.stringify({ sdkEntry: entry, snapshot, fixtures, flags, envRow: ENV_ROW }),
    env: cleanEnv(),
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
  let out;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    throw new Inconclusive(`evaluator crashed: ${(r.stderr || r.stdout || '').trim().split('\n')[0]}`);
  }
  if (out.fatal) throw new Inconclusive(`evaluator failed to load the SDK or snapshot: ${out.fatal}`);
  if (out.networkAttempts && out.networkAttempts.length)
    throw new Inconclusive(`the SDK tried to use the network during offline replay (${out.networkAttempts.join(', ')})`);
  return out;
}

function resolveSnapshot(cfg, opts) {
  if (opts.snapshot) return path.resolve(opts.snapshot);
  if (!opts['snapshot-ref']) return cfg.snapshot;
  if (!cfg.snapshot) throw new Inconclusive('--snapshot-ref needs "snapshot" in the config');
  // The committed snapshot as it was at a given ref (e.g. the PR head), not the working tree.
  const prefix = git(['rev-parse', '--show-prefix'], cfg.dir).trim();
  const rel = path.posix.join(prefix, path.relative(cfg.dir, cfg.snapshot).split(path.sep).join('/'));
  const text = git(['show', `${opts['snapshot-ref']}:${rel}`], cfg.dir);
  fs.mkdirSync(cfg.work, { recursive: true });
  const file = path.join(cfg.work, 'snapshot-at-ref.json');
  fs.writeFileSync(file, text);
  return file;
}

function replayCore(cfg, opts) {
  const versions = versionsFor(cfg, opts);
  if (versions.added) return { added: versions };
  // Same SDK on both sides: no evaluation can differ, so don't install or replay anything.
  if (!versions.changed) return { noChange: versions };
  const snapFile = resolveSnapshot(cfg, opts);
  const cliFlags = typeof opts.flags === 'string' ? opts.flags.split(',').map((s) => s.trim()).filter(Boolean) : null;
  if (opts.flags !== undefined && !(cliFlags && cliFlags.length)) throw new Usage('--flags needs a comma-separated list of flag names');
  const flagsMode = cliFlags ? 'cli' : cfg.flags ? 'config' : 'all';
  const snapshot = loadSnapshot(snapFile, cliFlags || cfg.flags);
  const flags = snapshot.selected;
  const fixtures = loadFixtures(cfg.fixtures);
  const offline = Boolean(opts.offline);
  const before = evaluate(sdkEntry(cfg, versions.before, offline), snapFile, fixtures.list, flags);
  const after = evaluate(sdkEntry(cfg, versions.after, offline), snapFile, fixtures.list, flags);

  // One row per fixture x flag, plus the environment-level row. Errors are observations:
  // `before`/`after` compare as {error: true}; the SDK's message is kept next to them.
  const rows = [];
  for (const id of [...fixtures.list.map((f) => f.id), ENV_ROW])
    for (const flag of flags) {
      const b = before.observations[id] && before.observations[id][flag];
      const a = after.observations[id] && after.observations[id][flag];
      if (!b || !a) throw new Inconclusive(`the evaluator returned no result for ${id} x ${flag}`);
      rows.push({
        fixture: id,
        flag,
        before: pick(b),
        after: pick(a),
        ...(b.error ? { before_error: b.error } : {}),
        ...(a.error ? { after_error: a.error } : {}),
        reason_after: a.reason || null,
        changed: !same(b, a),
      });
    }

  const report = {
    tool: 'who-moves',
    created_at: new Date().toISOString(),
    mode: opts.snapshot ? 'snapshot (--snapshot)' : opts['snapshot-ref'] ? `snapshot (committed at ${opts['snapshot-ref']})` : 'snapshot (config)',
    sdk: { package: versions.after.package, before_package: versions.before.package, before: versions.before.label, after: versions.after.label, changed: versions.changed, sources: [versions.before.source, versions.after.source] },
    refs: { base: versions.before.ref, base_commit: versions.before.commit, head: versions.after.ref, head_commit: versions.after.commit, lockfile: versions.lockfile },
    sdk_args: versions.sdk_args,
    snapshot: { file: path.relative(cfg.dir, snapFile), sha256: snapshot.sha256 },
    fixtures: { count: fixtures.list.length, sha256: fixtures.sha256 },
    flags,
    flags_mode: flagsMode,
    flags_in_snapshot: snapshot.names,
    fixture_ids: [...fixtures.list.map((f) => f.id), ENV_ROW],
    snapshot_args: opts.snapshot ? ['--snapshot', String(opts.snapshot)] : opts['snapshot-ref'] ? ['--snapshot-ref', String(opts['snapshot-ref'])] : [],
    rows,
  };
  fs.mkdirSync(cfg.work, { recursive: true });
  const reportPath = path.join(cfg.work, 'last-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  return { report, reportPath };
}

const isEnv = (r) => r.fixture === ENV_ROW;
const crashed = (r) => Boolean(r.after && r.after.error); // the new SDK threw for this row
const moved = (r) => r.changed && !crashed(r);
// Column widths follow the longest fixture id and flag name in the run (bounded), so rows stay aligned.
const W = { fixture: 16, flag: 14 };
function fitColumns(rows) {
  W.fixture = Math.min(40, Math.max(16, ...rows.map((r) => r.fixture.length)));
  W.flag = Math.min(32, Math.max(14, ...rows.map((r) => r.flag.length)));
}
const col = (r) => `${r.fixture.padEnd(W.fixture)} ${r.flag.padEnd(W.flag)}`;
function names(ids, max = 5) {
  const shown = ids.slice(0, max);
  if (ids.length > max) return `${shown.join(', ')} and ${ids.length - max} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0];
}
// Text output stays a predictable size: long sections are cut, the evidence file has every row.
function capped(lines, evidence) {
  return lines.length <= LIST_LIMIT ? lines : [...lines.slice(0, LIST_LIMIT), `  ... ${lines.length - LIST_LIMIT} more in ${evidence}`];
}
const flagsLabel = (report) =>
  report.flags_mode === 'all' ? `all ${report.flags.length} flag${report.flags.length === 1 ? '' : 's'} in the snapshot` : `flags: ${names(report.flags, 10)}`;

function summarize(report) {
  const parts = [];
  const quiet = [];
  const n = report.fixtures.count;
  for (const flag of report.flags) {
    const rows = report.rows.filter((r) => r.flag === flag && moved(r));
    if (!rows.length) {
      if (!report.rows.some((r) => r.flag === flag && crashed(r))) quiet.push(flag);
      continue;
    }
    const people = rows.filter((r) => !isEnv(r));
    const env = rows.find(isEnv);
    const groups = {};
    for (const r of people) (groups[`${show(r.before)} to ${show(r.after)}`] ||= []).push(r.fixture);
    const desc = Object.entries(groups).map(([k, ids]) => `${names(ids)} went from ${k}`);
    if (env) desc.push(`the environment default went from ${show(env.before)} to ${show(env.after)}`);
    const who = people.length ? `${people.length} of ${n} synthetic customers${env ? ' and the environment default' : ''}` : 'the environment default';
    parts.push(`\`${flag}\` changed for ${who}. ${desc.join('; ')}.`);
  }
  const crashes = report.rows.filter(crashed);
  if (crashes.length) {
    const ids = [...new Set(crashes.map((r) => r.fixture))];
    parts.push(`${report.sdk.package} ${report.sdk.after} throws for ${names(ids)}: ${crashes[0].after_error}.`);
  }
  if (quiet.length)
    parts.push(quiet.length <= 3 ? `${quiet.map((f) => `\`${f}\``).join(', ')}: no differences observed across these ${n} fixtures.` : `${quiet.length} other flags: no differences observed across these ${n} fixtures.`);
  return parts.join(' ');
}

// The script as the reader can type it: relative when it lives in this checkout, else the skill's own path.
function toolPath() {
  const rel = path.relative(process.cwd(), path.join(HERE, 'who-moves.mjs'));
  return rel && !rel.startsWith('..') ? rel : '<skill>/scripts/who-moves.mjs';
}

const replayCommand = (cfg, report) =>
  [
    `node ${toolPath()} check`,
    `--config ${path.relative(process.cwd(), cfg.path)}`,
    ...(report.refs.base_commit ? [`--base ${report.refs.base}`] : []),
    ...(report.refs.head_commit ? [`--head ${report.refs.head}`] : []),
    ...(report.sdk_args && report.sdk_args.length ? [report.sdk_args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')] : []),
    ...(report.snapshot_args.length ? [report.snapshot_args.join(' ')] : []),
    ...(report.flags_mode === 'cli' ? [`--flags ${report.flags.join(',')}`] : []),
  ].join(' ');

// Every reviewed fixture x flag must still be evaluated. If a fixture was removed or a flag deselected,
// the reviewer's decision is no longer being checked: that's inconclusive, never a pass.
function unevaluatedReviews(report, exp) {
  const evaluated = new Set(report.rows.map((r) => `${r.fixture}\u0000${r.flag}`));
  const fixtureIds = new Set(report.fixture_ids);
  const flags = new Set(report.flags);
  const inSnapshot = new Set(report.flags_in_snapshot || report.flags);
  const flagWhy = (f) => (!inSnapshot.has(f) ? 'flag is no longer in the snapshot' : report.flags_mode === 'cli' ? 'flag is not in --flags' : 'flag is no longer selected in the config');
  return exp.expectations
    .filter((e) => !evaluated.has(`${e.fixture}\u0000${e.flag}`))
    .map((e) => ({
      fixture: e.fixture,
      flag: e.flag,
      decision: e.decision,
      why: [!fixtureIds.has(e.fixture) && 'fixture is no longer in the fixtures file', !flags.has(e.flag) && flagWhy(e.flag)].filter(Boolean).join(' and '),
    }));
}

// ------------------------------------------------------------------ expectations (human decisions)

function loadExpectations(file) {
  if (!fs.existsSync(file)) return { schema: 1, expectations: [] };
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(data.expectations)) throw new Inconclusive('expectations file has no "expectations" list');
  return data;
}

function evaluateExpectations(report, exp) {
  const results = [];
  const byKey = new Map(exp.expectations.map((e) => [`${e.fixture}\u0000${e.flag}`, e]));
  for (const r of report.rows) {
    const e = byKey.get(`${r.fixture}\u0000${r.flag}`);
    const obs = r.after;
    // A crash on the new SDK can't be reviewed away: no expectation covers it.
    if (crashed(r)) {
      results.push({ ...r, status: 'error', ...(e ? { expectation: e } : {}), why: `${report.sdk.package} ${report.sdk.after} throws: ${r.after_error}` });
      continue;
    }
    if (!e) {
      results.push(r.changed ? { ...r, status: 'unreviewed', why: `moved ${show(r.before)} -> ${show(r.after)} and nobody has reviewed it` } : { ...r, status: 'control' });
      continue;
    }
    const wantEnabled = e.expect.enabled;
    const valueOk = !('value' in e.expect) || JSON.stringify(e.expect.value) === JSON.stringify(obs.value ?? null);
    const met = obs.present && obs.enabled === wantEnabled && valueOk;
    const rc = e.reviewed_change;
    const stale = r.changed && rc && (rc.before !== report.sdk.before || rc.after !== report.sdk.after || (rc.package && rc.package !== report.sdk.package));
    if (stale) results.push({ ...r, status: 'stale_review', expectation: e, why: `review covered ${rc.before} -> ${rc.after}, this run is ${report.sdk.before} -> ${report.sdk.after}` });
    else if (met) results.push({ ...r, status: 'met', expectation: e });
    else results.push({ ...r, status: 'unmet', expectation: e, why: `is ${show(obs)}, reviewer expects ${wantEnabled ? 'ON' : 'OFF'}${'value' in e.expect ? ` (${JSON.stringify(e.expect.value)})` : ''} (${e.decision})` });
  }
  return results;
}

// ------------------------------------------------------------------ commands

function cmdVersions(opts) {
  const cfg = loadConfig(opts.config);
  const v = versionsFor(cfg, opts);
  if (v.added) return sdkAdded(opts, v);
  const line = sdkLine({ package: v.after.package, before_package: v.before.package, before: v.before.label, after: v.after.label });
  const summary = v.changed ? `${line} (${sideRef(v.before)} -> ${sideRef(v.after)}${v.lockfile ? `, ${v.lockfile}` : ''})` : `the Flagsmith SDK did not change: ${v.before.package} ${v.before.label} at both ${sideRef(v.before)} and ${sideRef(v.after)}`;
  emit({ state: 'ok', summary, ...v }, EXIT.ok, summary);
}

function cmdPrepare(opts) {
  const cfg = loadConfig(opts.config);
  const v = versionsFor(cfg, opts);
  if (v.added) return sdkAdded(opts, v);
  const installed = [v.before, v.after].map((s) => path.relative(cfg.dir, sdkEntry(cfg, s, false)) || '.');
  emit({ state: 'ok', summary: `ready: ${v.before.package} ${v.before.label} and ${v.after.package} ${v.after.label}`, installed }, EXIT.ok, `prepared ${installed.join(', ')}`);
}

function cmdFixtures(opts) {
  const cfg = loadConfig(opts.config);
  const dry = Boolean(opts['dry-run']);
  if (!dry && (!opts.out || opts.out === true)) throw new Usage('fixtures needs --out <file> (or --dry-run to print coverage only)');
  const out = dry ? null : path.resolve(String(opts.out));
  const snapFile = resolveSnapshot(cfg, opts);
  loadSnapshot(snapFile, null);
  const doc = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
  const includeOverrides = Boolean(opts['include-overrides']);
  const { fixtures, coverage } = generateFixtures(doc, { includeOverrides });
  // Ids the human already wrote win: never generate a second fixture with the same id.
  const own = new Set();
  for (const file of cfg.fixtures) if (fs.existsSync(file) && (!out || !fs.existsSync(out) || fs.realpathSync(file) !== fs.realpathSync(out))) for (const f of readFixtureFile(file)) f && own.add(f.id);
  const fresh = fixtures.filter((f) => !own.has(f.id));
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(fresh, null, 2) + '\n');
  }
  const c = coverage.conditions;
  const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p)); // macOS: /var is /private/var
  const rel = out ? path.relative(real(cfg.dir), real(out)) : null;
  const listed = out && cfg.fixtures.some((f) => real(f) === real(out));
  const notes = [
    `${dry ? 'would generate' : 'generated'} ${fresh.length} fixtures for ${coverage.segments_with_overrides} segment(s) that override flags: ${c.covered} of ${c.total} conditions covered${c.sampled ? `, ${c.sampled} percentage split(s) sampled` : ''}${c.not_generated ? `, ${c.not_generated} not generated (see gaps)` : ''}.`,
    coverage.identity_overrides.count && !includeOverrides
      ? `${coverage.identity_overrides.count} identity override(s) left out: their identifiers can be real customers. Pass --include-overrides to add them (the file then contains those identifiers).`
      : '',
    fresh.length ? 'Trait values come from your segment rules; read the file before committing it.' : '',
    rel && !listed ? `Add "${rel}" to "fixtures" in ${path.basename(cfg.path)} to use it.` : '',
  ].filter(Boolean);
  const summary = notes.join(' ');
  const payload = { state: 'ok', summary, ...(out ? { file: path.relative(process.cwd(), out) } : {}), fixtures: fresh.length, kept_from_your_files: fixtures.length - fresh.length, coverage: { ...coverage, gaps: coverage.gaps.slice(0, 20) } };
  const text = [
    ...capped(fresh.map((f) => `  ${f.id.padEnd(40)} ${f.covers}`), payload.file || 'the generated list'),
    ...coverage.gaps.slice(0, LIST_LIMIT).map((g) => `  not generated: ${g.segment}: ${g.condition} (${g.why})`),
    summary,
  ].join('\n');
  emit(payload, EXIT.ok, text);
}

function cmdCapture(opts) {
  const env = opts.environment;
  const out = opts.out;
  if (!env || !out) throw new Usage('capture needs --environment <name|client key> and --out <file>');
  // Read-only: the only Flagsmith call is `environment document`.
  const r = spawnSync('flagsmith', ['environment', 'document', String(env)], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, FLAGSMITH_NO_INPUT: '1' } });
  if (r.error) throw new Inconclusive('flagsmith CLI not found (install: brew install Flagsmith/tap/flagsmith)');
  if (r.status !== 0) throw new Inconclusive(`flagsmith environment document failed: ${(r.stderr || '').trim().split('\n')[0]}`);
  if (!r.stdout.trim()) throw new Inconclusive('flagsmith environment document returned nothing');
  let doc;
  try {
    doc = JSON.parse(r.stdout);
  } catch {
    throw new Inconclusive('export is not valid JSON');
  }
  if (!Array.isArray(doc.feature_states) || !doc.project) throw new Inconclusive('export is not an environment document');
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, r.stdout, { mode: 0o600 });
  const meta = {
    state: 'ok',
    mode: 'live capture (flagsmith environment document)',
    environment: env,
    file: out,
    sha256: short(sha(Buffer.from(r.stdout))),
    bytes: Buffer.byteLength(r.stdout),
    flags: doc.feature_states.length,
    segments: (doc.project.segments || []).length,
    identity_overrides: (doc.identity_overrides || []).length,
  };
  emit(meta, EXIT.ok, `captured ${meta.flags} flags, ${meta.segments} segments from ${env} -> ${out} (sha256 ${meta.sha256}); keep this file private`);
}

// --markdown / --junit: the same result as a PR comment or a CI test report, written next to stdout.
function writeReports(opts, { state, summary, sdk, rows, replay, notes }) {
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, text);
  };
  if (typeof opts.markdown === 'string') write(opts.markdown, toMarkdown({ title: 'Who Moves?', state, summary, sdkLine: sdk, rows, notes, replay }));
  if (typeof opts.junit === 'string') write(opts.junit, toJUnit({ suite: `who-moves ${sdk}`, state, summary, rows }));
}
const rowView = (r, status, why) => ({ fixture: r.fixture, flag: r.flag, before: show(r.before), after: crashed(r) ? `ERROR: ${r.after_error}` : show(r.after), status, why });

function emitNoSdkChange(v) {
  const summary = `nothing to check: ${v.before.package} is ${v.before.label} at both ${sideRef(v.before)} and ${sideRef(v.after)}`;
  emit({ state: 'no_sdk_change', summary, sdk: `${v.before.package} ${v.before.label}`, lockfile: v.lockfile }, EXIT.ok, summary);
}
function sdkAdded(opts, v) {
  const summary = `nothing to compare: ${v.after.package} ${v.after.label} at ${sideRef(v.after)} is new (base: ${v.reason})`;
  writeReports(opts, { state: 'sdk_added', summary, sdk: `${v.after.package} ${v.after.label}`, rows: [] });
  emit({ state: 'sdk_added', summary, sdk: `${v.after.package} ${v.after.label}`, lockfile: v.lockfile }, EXIT.ok, summary);
}
function noSdkChange(opts, v) {
  writeReports(opts, { state: 'no_sdk_change', summary: `nothing to check: ${v.before.package} is ${v.before.label} at both refs`, sdk: `${v.before.package} ${v.before.label}`, rows: [] });
  emitNoSdkChange(v);
}

function cmdReplay(opts) {
  const cfg = loadConfig(opts.config);
  const res = replayCore(cfg, opts);
  if (res.added) return sdkAdded(opts, res.added);
  if (res.noChange) return noSdkChange(opts, res.noChange);
  const { report, reportPath } = res;
  fitColumns(report.rows);
  const evidence = path.relative(process.cwd(), reportPath);
  const changed = report.rows.filter(moved);
  const errors = report.rows.filter(crashed);
  const unchanged = report.rows.filter((r) => !r.changed && !crashed(r));
  const summary =
    summarize(report) +
    (changed.length ? ' Awaiting release-owner decision.' : '') +
    (errors.length ? ` An error on ${report.sdk.after} can't be accepted: \`check\` fails until the document or the SDK is fixed.` : '');
  const payload = {
    state: changed.length || errors.length ? 'review_required' : 'no_change',
    summary,
    sdk: sdkLine(report.sdk),
    refs: `${sideRef({ ref: report.refs.base, commit: report.refs.base_commit })} -> ${sideRef({ ref: report.refs.head, commit: report.refs.head_commit })}`,
    snapshot: `${report.snapshot.file} sha256:${short(report.snapshot.sha256)}`,
    fixtures: report.fixtures.count,
    flags: report.flags.slice(0, 20),
    flags_total: report.flags.length,
    flags_mode: report.flags_mode,
    changed: changed.slice(0, 20).map((r) => ({ fixture: r.fixture, flag: r.flag, before: show(r.before), after: show(r.after), why: r.reason_after, ...(r.before_error ? { before_error: r.before_error } : {}) })),
    errors_after: errors.slice(0, 10).map((r) => ({ fixture: r.fixture, flag: r.flag, before: show(r.before), error: r.after_error })),
    unchanged_controls: unchanged.filter((r) => !isEnv(r)).slice(0, 6).map((r) => ({ fixture: r.fixture, flag: r.flag, stays: show(r.after) })),
    counts: { checks: report.rows.length, changed: changed.length, errors: errors.length, unchanged: unchanged.length },
    evidence,
  };
  const text = [
    `Who Moves? ${payload.sdk} · ${payload.refs}`,
    `snapshot ${payload.snapshot} · ${payload.fixtures} fixtures + ${ENV_ROW} · ${flagsLabel(report)}`,
    ...capped(errors.map((r) => `  ERROR     ${col(r)} ${show(r.before)} -> ${r.after_error}`), evidence),
    ...capped(changed.map((r) => `  MOVED     ${col(r)} ${show(r.before)} -> ${show(r.after)}`), evidence),
    ...(report.rows.length <= SMALL_RUN ? unchanged.map((r) => `  unchanged ${col(r)} ${show(r.after)}`) : [`  ${unchanged.length} unchanged checks (every row: ${evidence})`]),
    summary,
  ].join('\n');
  writeReports(opts, {
    state: payload.state,
    summary,
    sdk: payload.sdk,
    rows: report.rows.map((r) => rowView(r, crashed(r) ? 'error' : r.changed ? 'moved' : 'unchanged', crashed(r) ? r.after_error : r.reason_after)),
    notes: changed.length ? ['Ask the release owner, for each moved row, whether to keep the new outcome or hold the old one, then record it with `decide`.'] : [],
  });
  emit(payload, EXIT.ok, text);
}

function cmdDecide(opts) {
  const cfg = loadConfig(opts.config);
  const { fixture, flag, expect, reason } = opts;
  if (!fixture || !flag || !['on', 'off'].includes(expect)) throw new Usage('decide needs --fixture ID --flag NAME --expect on|off');
  if (!reason || reason === true) throw new Usage('decide needs --reason "<what the reviewer decided and why>"');
  const reportPath = path.join(cfg.work, 'last-report.json');
  if (!fs.existsSync(reportPath)) throw new Inconclusive('no replay to decide on; run `replay` first so the decision is bound to what was observed');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const row = report.rows.find((r) => r.fixture === fixture && r.flag === flag);
  if (!row) throw new Inconclusive(`fixture ${fixture} x flag ${flag} was not in the last replay`);
  if (row.after.error)
    throw new Usage(
      `${fixture} x ${flag}: ${report.sdk.package} ${report.sdk.after} throws (${row.after_error}). A crash on the new SDK can't be accepted or held; fix the environment document or report the SDK bug, then replay again.`,
    );
  const want = expect === 'on';
  const decision = !row.changed ? 'control' : row.after.enabled === want ? 'accepted' : 'held';
  const entry = {
    fixture,
    flag,
    expect: { enabled: want, ...(opts.value !== undefined ? { value: opts.value } : {}) },
    decision,
    reason: String(reason),
    reviewer: opts.reviewer ? String(opts.reviewer) : 'reviewer',
    decided_at: new Date().toISOString(),
    reviewed_change: { package: report.sdk.package, before: report.sdk.before, after: report.sdk.after, observed_before: row.before, observed_after: row.after, snapshot_sha256: short(report.snapshot.sha256), fixtures_sha256: short(report.fixtures.sha256) },
  };
  const exp = loadExpectations(cfg.expectations);
  exp.expectations = exp.expectations.filter((e) => !(e.fixture === fixture && e.flag === flag));
  exp.expectations.push(entry);
  exp.expectations.sort((a, b) => (a.flag + a.fixture).localeCompare(b.flag + b.fixture));
  fs.mkdirSync(path.dirname(cfg.expectations), { recursive: true });
  fs.writeFileSync(cfg.expectations, JSON.stringify(exp, null, 2) + '\n');
  const summary = `${fixture} / ${flag}: expect ${want ? 'ON' : 'OFF'} (${decision})`;
  emit({ state: 'recorded', summary, file: path.relative(process.cwd(), cfg.expectations) }, EXIT.ok, summary);
}

const FAILING = ['error', 'unmet', 'unreviewed', 'stale_review'];
const LABEL = { met: 'ok  ', control: 'ok  ', unmet: 'FAIL', unreviewed: 'FAIL', stale_review: 'FAIL', error: 'FAIL' };

function cmdCheck(opts) {
  const cfg = loadConfig(opts.config);
  const res = replayCore(cfg, opts);
  if (res.added) return sdkAdded(opts, res.added);
  if (res.noChange) return noSdkChange(opts, res.noChange);
  const { report, reportPath } = res;
  const evidence = path.relative(process.cwd(), reportPath);
  const exp = loadExpectations(cfg.expectations);
  const results = evaluateExpectations(report, exp);
  fitColumns(report.rows);
  const bad = results.filter((r) => FAILING.includes(r.status));
  const header = `Who Moves? check · ${sdkLine(report.sdk)} · snapshot ${short(report.snapshot.sha256)} · ${report.fixtures.count} fixtures + ${ENV_ROW} · ${flagsLabel(report)}`;

  const lost = unevaluatedReviews(report, exp);
  if (lost.length) {
    const summary = `inconclusive: ${lost.length} reviewed decision(s) were not checked: ${lost.map((m) => `${m.fixture}/${m.flag} (${m.decision}) ${m.why}`).join('; ')}. Restore the fixture or flag, or have the reviewer remove the expectation in a reviewed commit.`;
    const payload = {
      state: 'inconclusive',
      summary,
      unevaluated_reviews: lost,
      also_failing: bad.slice(0, 20).map((r) => ({ fixture: r.fixture, flag: r.flag, status: r.status, why: r.why })),
      evidence,
      replay: replayCommand(cfg, report),
    };
    const text = [
      header,
      ...capped(lost.map((m) => `  MISSING ${col(m)} reviewed (${m.decision}) but not evaluated: ${m.why}`), evidence),
      `RESULT: ${summary}`,
      `replay: ${payload.replay}`,
    ].join('\n');
    writeReports(opts, {
      state: 'inconclusive',
      summary,
      sdk: sdkLine(report.sdk),
      rows: [...lost.map((m) => ({ fixture: m.fixture, flag: m.flag, before: '', after: 'not evaluated', status: 'unmet', why: `reviewed (${m.decision}) but ${m.why}` })), ...results.map((r) => rowView(r, r.status, r.why))],
      replay: payload.replay,
    });
    emit(payload, EXIT.inconclusive, text);
  }
  const state = bad.length ? 'review_required' : 'passed';
  const met = results.filter((r) => r.status === 'met');
  const controls = results.filter((r) => r.status === 'control');
  const listed = bad.slice(0, 5).map((r) => `${r.fixture}/${r.flag} ${r.why}`);
  const summary =
    state === 'passed'
      ? `passed: all ${results.length} fixture x flag checks match reviewed expectations (${met.length} reviewed, ${controls.length} unchanged control${controls.length === 1 ? "" : "s"}) on ${report.sdk.package} ${report.sdk.after}`
      : `review required: ${listed.join('; ')}${bad.length > listed.length ? `; and ${bad.length - listed.length} more` : ''}`;
  const payload = {
    state,
    summary,
    sdk: sdkLine(report.sdk),
    snapshot_sha256: short(report.snapshot.sha256),
    fixtures: report.fixtures.count,
    flags_total: report.flags.length,
    failing: bad.slice(0, 20).map((r) => ({ fixture: r.fixture, flag: r.flag, status: r.status, why: r.why })),
    counts: { checks: results.length, met: met.length, controls: controls.length, failing: bad.length },
    evidence,
    replay: replayCommand(cfg, report),
  };
  const line = (r) => `  ${LABEL[r.status]} ${col(r)} ${show(r.before)} -> ${show(r.after)}  ${r.status === 'met' ? `(${r.expectation.decision})` : r.status === 'control' ? '(unchanged)' : r.why}`;
  const rows =
    results.length <= SMALL_RUN
      ? results.map(line)
      : [...capped(bad.map(line), evidence), ...capped(met.map(line), evidence), `  ok   ${controls.length} unchanged controls (every row: ${evidence})`];
  const text = [header, ...rows, `RESULT: ${summary}`, `replay: ${payload.replay}`].join('\n');
  writeReports(opts, {
    state,
    summary,
    sdk: payload.sdk,
    rows: results.map((r) => rowView(r, r.status, r.status === 'met' ? r.expectation.decision : r.why)),
    replay: payload.replay,
    notes: bad.length
      ? ['To clear a ❌: record the release owner\'s decision with `decide` (an unreviewed move), or correct the targeting or the app so the delivered outcome matches the decision. Never edit `expectations.json` by hand to make it pass.']
      : [],
  });
  emit(payload, state === 'passed' ? EXIT.ok : EXIT.review, text);
}

// ------------------------------------------------------------------ main

const VERSION = '1.0.0';
const OPT = {
  config: 'FILE     who-moves.json (paths inside it are relative to it)',
  base: 'REF      git ref whose lockfile gives the "before" SDK (or WHO_MOVES_BASE)',
  head: 'REF      git ref whose lockfile gives the "after" SDK (or WHO_MOVES_HEAD)',
  'before-sdk': 'SPEC     instead of --base: 8.1.0, pkg@version, or a path to a local SDK checkout',
  'after-sdk': 'SPEC     instead of --head: same forms as --before-sdk',
  snapshot: 'FILE     environment document to replay (default: "snapshot" in the config)',
  'snapshot-ref': 'REF      replay the config\'s snapshot as committed at REF, not the working tree',
  flags: 'A,B      only these flags (default: "flags" in the config, else every flag)',
  offline: '         never install: fail as inconclusive if an SDK is missing (CI)',
  format: 'json|text  output (default json: one object on stdout)',
  environment: 'KEY      Flagsmith environment name or client key',
  out: 'FILE     where to write',
  'include-overrides': '         also turn identity-override identifiers into fixtures (may be real customers)',
  'dry-run': '         print what would be generated, write nothing',
  fixture: 'ID       fixture id (or @environment)',
  flag: 'NAME     flag name',
  expect: 'on|off   the outcome the reviewer wants',
  value: 'V        also require this value',
  reason: 'TEXT     the reviewer\'s own words (required)',
  reviewer: 'NAME     who decided',
  markdown: 'FILE     also write the result as Markdown (PR comment / job summary)',
  junit: 'FILE     also write the result as JUnit XML (one test case per fixture x flag)',
  help: '         show this help',
};
const SIDES = ['config', 'base', 'head', 'before-sdk', 'after-sdk'];
const SNAP = ['snapshot', 'snapshot-ref'];
const COMMANDS = {
  versions: { about: 'Show the SDK on each side (lockfile at each ref, or --before-sdk/--after-sdk). No network.', opts: SIDES },
  prepare: { about: 'Install both pinned SDKs into .who-moves/sdk (needs the npm registry). Run once before --offline.', opts: SIDES },
  capture: { about: 'Read-only export of one environment with `flagsmith environment document`; written chmod 600. Keep it private.', opts: ['environment', 'out'] },
  fixtures: { about: 'Generate synthetic fixtures from the snapshot\'s segment rules, with a coverage report.', opts: ['config', ...SNAP, 'out', 'include-overrides', 'dry-run'] },
  replay: { about: 'Evaluate every fixture x flag (plus @environment) on both SDKs, offline, and show who moves.', opts: [...SIDES, ...SNAP, 'flags', 'offline', 'markdown', 'junit'] },
  decide: { about: 'Record ONE human decision for a fixture x flag from the last replay. Never decide for the human.', opts: ['config', 'fixture', 'flag', 'expect', 'value', 'reason', 'reviewer'] },
  check: { about: 'Replay, then enforce the recorded decisions. The CI entry point.', opts: [...SIDES, ...SNAP, 'flags', 'offline', 'markdown', 'junit'] },
};
const EXITS = 'Exit codes: 0 passed/ok · 1 usage error · 2 review required · 3 inconclusive (a promised check could not run).';

function helpText(name) {
  const tool = 'node who-moves.mjs';
  if (!name)
    return [
      `Who Moves? ${VERSION}: which synthetic customers a Flagsmith SDK upgrade moves, and is that intended?`,
      '',
      `Usage: ${tool} <command> [options]       ${tool} <command> --help`,
      '',
      ...Object.entries(COMMANDS).map(([n, c]) => `  ${n.padEnd(9)} ${c.about}`),
      '',
      'Typical review: versions -> (capture) -> fixtures -> replay -> ask the human -> decide -> check.',
      EXITS,
    ].join('\n');
  const c = COMMANDS[name];
  return [`${tool} ${name} [options]`, '', c.about, '', ...[...c.opts, 'format', 'help'].map((o) => `  --${o.padEnd(18)} ${OPT[o]}`), '', EXITS].join('\n');
}

const argv = process.argv.slice(2);
if (!argv.length || ['help', '--help', '-h'].includes(argv[0])) {
  process.stdout.write(helpText(COMMANDS[argv[1]] ? argv[1] : null) + '\n');
  process.exit(EXIT.ok);
}
if (argv[0] === '--version') {
  process.stdout.write(`${VERSION}\n`);
  process.exit(EXIT.ok);
}
const { cmd, opts } = (() => {
  try {
    return parseArgs(argv);
  } catch (e) {
    process.stdout.write(JSON.stringify({ state: 'usage_error', error: e.message }) + '\n');
    process.exit(EXIT.usage);
  }
})();
FORMAT = opts.format === 'text' ? 'text' : 'json';
const handlers = { versions: cmdVersions, prepare: cmdPrepare, capture: cmdCapture, fixtures: cmdFixtures, replay: cmdReplay, decide: cmdDecide, check: cmdCheck };
try {
  if (!handlers[cmd]) throw new Usage(`unknown command "${cmd}". Commands: ${Object.keys(handlers).join(', ')} (or --help)`);
  if (opts.help) {
    process.stdout.write(helpText(cmd) + '\n');
    process.exit(EXIT.ok);
  }
  const allowed = new Set([...COMMANDS[cmd].opts, 'format']);
  const unknown = Object.keys(opts).filter((k) => !allowed.has(k));
  if (unknown.length) throw new Usage(`unknown option${unknown.length > 1 ? 's' : ''} for ${cmd}: ${unknown.map((k) => `--${k}`).join(', ')}. Run \`${cmd} --help\`.`);
  if (opts.format !== undefined && !['json', 'text'].includes(opts.format)) throw new Usage('--format must be json or text');
  handlers[cmd](opts);
} catch (e) {
  if (e instanceof Inconclusive)
    emit({ state: 'inconclusive', reason: e.message, ...(Object.keys(e.details).length ? { details: e.details } : {}) }, EXIT.inconclusive, `INCONCLUSIVE: ${e.message}`);
  else if (e instanceof Usage) emit({ state: 'usage_error', error: e.message }, EXIT.usage, `usage error: ${e.message}`);
  else emit({ state: 'inconclusive', reason: `unexpected error: ${e.message}` }, EXIT.inconclusive, `INCONCLUSIVE: unexpected error: ${e.message}`);
}
