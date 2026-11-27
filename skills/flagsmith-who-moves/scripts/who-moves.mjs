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
//
// Every command prints ONE compact JSON object (or readable text with --format text).
// Exit codes: 0 passed/ok · 1 usage error · 2 review required · 3 inconclusive (a promised check could not run).

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SUPPORTED = ['flagsmith-nodejs', '@flagsmith/nodejs'];
const EXIT = { ok: 0, usage: 1, review: 2, inconclusive: 3 };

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
    lockfile: cfg.lockfile || 'package-lock.json',
    snapshot: at(cfg.snapshot),
    fixtures: at(cfg.fixtures),
    expectations: at(cfg.expectations || 'who-moves/expectations.json'),
    flags: cfg.flags || [],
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

function resolveSdk(lockText, ref) {
  let lock;
  try {
    lock = JSON.parse(lockText);
  } catch {
    throw new Inconclusive(`package-lock.json at ${ref} is not valid JSON`);
  }
  const found = [];
  if (lock.packages) {
    // lockfile v2/v3: direct deps are listed on the root package
    const root = lock.packages[''] || {};
    const direct = { ...(root.dependencies || {}), ...(root.devDependencies || {}), ...(root.optionalDependencies || {}) };
    for (const dep of Object.keys(direct)) {
      const entry = lock.packages[`node_modules/${dep}`];
      if (!entry) continue;
      const name = entry.name || dep; // npm aliases record the real package name
      if (SUPPORTED.includes(name)) found.push({ dependency: dep, package: name, version: entry.version });
    }
  } else if (lock.dependencies) {
    // lockfile v1
    for (const [dep, entry] of Object.entries(lock.dependencies)) {
      const m = /^npm:(.+)@([^@]+)$/.exec(entry.version || '');
      const name = m ? m[1] : dep;
      if (SUPPORTED.includes(name)) found.push({ dependency: dep, package: name, version: m ? m[2] : entry.version });
    }
  }
  if (found.length === 0) throw new Inconclusive(`no Flagsmith Node SDK (${SUPPORTED.join(' or ')}) is a direct dependency at ${ref}`);
  if (found.length > 1) throw new Inconclusive(`more than one Flagsmith Node SDK is a direct dependency at ${ref}; can't tell which one the app uses`, { found });
  return found[0];
}

function versionsFor(cfg, base, head) {
  if (!base || !head) throw new Usage('--base <ref> and --head <ref> are required (or set WHO_MOVES_BASE / WHO_MOVES_HEAD)');
  const prefix = git(['rev-parse', '--show-prefix'], cfg.dir).trim();
  const lockPath = path.posix.join(prefix, cfg.lockfile);
  const sides = {};
  for (const [side, ref] of [['before', base], ['after', head]]) {
    const commit = git(['rev-parse', '--short=12', `${ref}^{commit}`], cfg.dir).trim();
    const text = git(['show', `${commit}:${lockPath}`], cfg.dir);
    sides[side] = { ref, commit, ...resolveSdk(text, ref) };
  }
  if (sides.before.package !== sides.after.package)
    throw new Inconclusive(`the SDK package itself changed (${sides.before.package} -> ${sides.after.package}); compare those separately`);
  return { lockfile: lockPath, ...sides, changed: sides.before.version !== sides.after.version };
}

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
  const names = new Set(doc.feature_states.map((fs_) => fs_.feature && fs_.feature.name));
  const missing = flags.filter((f) => !names.has(f));
  if (missing.length) throw new Inconclusive(`requested flag(s) not in the snapshot: ${missing.join(', ')}`, { available: [...names].slice(0, 20) });
  return { sha256: sha(buf), flagsInSnapshot: names.size };
}

function loadFixtures(file) {
  if (!file || !fs.existsSync(file)) throw new Inconclusive('fixtures file is missing');
  let list;
  try {
    list = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Inconclusive('fixtures file is not valid JSON');
  }
  if (!Array.isArray(list) || list.length === 0) throw new Inconclusive('no fixtures: add at least one synthetic identity');
  const ids = new Set();
  for (const f of list) {
    if (!f || typeof f.id !== 'string' || !f.id) throw new Inconclusive('every fixture needs a string "id"');
    if (ids.has(f.id)) throw new Inconclusive(`duplicate fixture id: ${f.id}`);
    ids.add(f.id);
    if (f.traits && typeof f.traits !== 'object') throw new Inconclusive(`fixture ${f.id}: "traits" must be an object`);
  }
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
    input: JSON.stringify({ sdkEntry: entry, snapshot, fixtures, flags }),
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

function replayCore(cfg, opts) {
  const base = opts.base || process.env.WHO_MOVES_BASE;
  const head = opts.head || process.env.WHO_MOVES_HEAD;
  const versions = versionsFor(cfg, base, head);
  let snapFile = opts.snapshot ? path.resolve(opts.snapshot) : cfg.snapshot;
  if (opts['snapshot-ref']) {
    // The committed snapshot as it was at a given ref (e.g. the PR head), not the working tree.
    const prefix = git(['rev-parse', '--show-prefix'], cfg.dir).trim();
    const rel = path.posix.join(prefix, path.relative(cfg.dir, cfg.snapshot).split(path.sep).join('/'));
    const text = git(['show', `${opts['snapshot-ref']}:${rel}`], cfg.dir);
    fs.mkdirSync(cfg.work, { recursive: true });
    snapFile = path.join(cfg.work, 'snapshot-at-ref.json');
    fs.writeFileSync(snapFile, text);
  }
  if (!cfg.flags.length) throw new Inconclusive('no flags selected: set "flags" in the config');
  const snapshot = loadSnapshot(snapFile, cfg.flags);
  const fixtures = loadFixtures(cfg.fixtures);
  const offline = Boolean(opts.offline);
  const before = evaluate(ensureSdk(cfg, versions.before.package, versions.before.version, offline), snapFile, fixtures.list, cfg.flags);
  const after = evaluate(ensureSdk(cfg, versions.after.package, versions.after.version, offline), snapFile, fixtures.list, cfg.flags);

  const rows = [];
  for (const f of fixtures.list)
    for (const flag of cfg.flags) {
      const b = before.observations[f.id][flag];
      const a = after.observations[f.id][flag];
      rows.push({ fixture: f.id, flag, before: pick(b), after: pick(a), reason_after: a && a.reason, changed: !same(b, a), failed: Boolean((b && b.error) || (a && a.error)) });
    }
  const failed = rows.filter((r) => r.failed);
  if (failed.length) throw new Inconclusive(`evaluation failed for ${failed.length} fixture x flag check(s)`, { first: failed[0] });

  const report = {
    tool: 'who-moves',
    created_at: new Date().toISOString(),
    mode: opts.snapshot ? 'snapshot (--snapshot)' : opts['snapshot-ref'] ? `snapshot (committed at ${opts['snapshot-ref']})` : 'snapshot (config)',
    sdk: { package: versions.before.package, before: versions.before.version, after: versions.after.version, changed: versions.changed },
    refs: { base: versions.before.ref, base_commit: versions.before.commit, head: versions.after.ref, head_commit: versions.after.commit, lockfile: versions.lockfile },
    snapshot: { file: path.relative(cfg.dir, snapFile), sha256: snapshot.sha256 },
    fixtures: { count: fixtures.list.length, sha256: fixtures.sha256 },
    flags: cfg.flags,
    fixture_ids: fixtures.list.map((f) => f.id),
    snapshot_args: opts.snapshot ? ['--snapshot', String(opts.snapshot)] : opts['snapshot-ref'] ? ['--snapshot-ref', String(opts['snapshot-ref'])] : [],
    rows,
  };
  fs.mkdirSync(cfg.work, { recursive: true });
  const reportPath = path.join(cfg.work, 'last-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  return { report, reportPath };
}

function summarize(report) {
  const lines = [];
  const n = report.fixtures.count;
  for (const flag of report.flags) {
    const rows = report.rows.filter((r) => r.flag === flag);
    const moved = rows.filter((r) => r.changed);
    if (!moved.length) lines.push(`\`${flag}\`: no differences observed across these ${n} fixtures.`);
    else {
      const groups = {};
      for (const r of moved) (groups[`${show(r.before)} to ${show(r.after)}`] ||= []).push(r.fixture);
      const desc = Object.entries(groups).map(([k, ids]) => `${ids.join(' and ')} went from ${k}`).join('; ');
      lines.push(`\`${flag}\` changed for ${moved.length} of ${n} synthetic customers. ${desc}.`);
    }
  }
  return lines.join(' ');
}

const replayCommand = (cfg, report) =>
  [`node ${path.relative(process.cwd(), path.join(HERE, 'who-moves.mjs')) || 'who-moves.mjs'} check`, `--config ${path.relative(process.cwd(), cfg.path)}`, `--base ${report.refs.base}`, `--head ${report.refs.head}`, ...(report.snapshot_args.length ? [report.snapshot_args.join(' ')] : [])].join(' ');

// Every reviewed fixture x flag must still be evaluated. If a fixture was removed or a flag deselected,
// the reviewer's decision is no longer being checked: that's inconclusive, never a pass.
function unevaluatedReviews(report, exp) {
  const evaluated = new Set(report.rows.map((r) => `${r.fixture}\u0000${r.flag}`));
  const fixtureIds = new Set(report.fixture_ids);
  const flags = new Set(report.flags);
  return exp.expectations
    .filter((e) => !evaluated.has(`${e.fixture}\u0000${e.flag}`))
    .map((e) => ({
      fixture: e.fixture,
      flag: e.flag,
      decision: e.decision,
      why: [!fixtureIds.has(e.fixture) && 'fixture is no longer in the fixtures file', !flags.has(e.flag) && 'flag is no longer selected in the config'].filter(Boolean).join(' and '),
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
    if (!e) {
      results.push(r.changed ? { ...r, status: 'unreviewed', why: `moved ${show(r.before)} -> ${show(r.after)} and nobody has reviewed it` } : { ...r, status: 'control' });
      continue;
    }
    const wantEnabled = e.expect.enabled;
    const valueOk = !('value' in e.expect) || JSON.stringify(e.expect.value) === JSON.stringify(obs.value ?? null);
    const met = obs.present && obs.enabled === wantEnabled && valueOk;
    const rc = e.reviewed_change;
    const stale = r.changed && rc && (rc.before !== report.sdk.before || rc.after !== report.sdk.after);
    if (stale) results.push({ ...r, status: 'stale_review', expectation: e, why: `review covered ${rc.before} -> ${rc.after}, this run is ${report.sdk.before} -> ${report.sdk.after}` });
    else if (met) results.push({ ...r, status: 'met', expectation: e });
    else results.push({ ...r, status: 'unmet', expectation: e, why: `is ${show(obs)}, reviewer expects ${wantEnabled ? 'ON' : 'OFF'}${'value' in e.expect ? ` (${JSON.stringify(e.expect.value)})` : ''} (${e.decision})` });
  }
  return results;
}

// ------------------------------------------------------------------ commands

function cmdVersions(opts) {
  const cfg = loadConfig(opts.config);
  const v = versionsFor(cfg, opts.base || process.env.WHO_MOVES_BASE, opts.head || process.env.WHO_MOVES_HEAD);
  const summary = v.changed
    ? `${v.before.package} ${v.before.version} -> ${v.after.version} (${v.lockfile}, ${v.before.ref}..${v.after.ref})`
    : `the Flagsmith SDK did not change: ${v.before.package} ${v.before.version} at both refs`;
  emit({ state: 'ok', summary, ...v }, EXIT.ok, summary);
}

function cmdPrepare(opts) {
  const cfg = loadConfig(opts.config);
  const v = versionsFor(cfg, opts.base || process.env.WHO_MOVES_BASE, opts.head || process.env.WHO_MOVES_HEAD);
  const installed = [v.before, v.after].map((s) => path.relative(cfg.dir, ensureSdk(cfg, s.package, s.version, false)));
  emit({ state: 'ok', summary: `installed ${v.before.package} ${v.before.version} and ${v.after.version}`, installed }, EXIT.ok, `prepared ${installed.join(', ')}`);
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

function cmdReplay(opts) {
  const cfg = loadConfig(opts.config);
  const { report, reportPath } = replayCore(cfg, opts);
  const changed = report.rows.filter((r) => r.changed);
  const unchanged = report.rows.filter((r) => !r.changed);
  const summary = summarize(report) + (changed.length ? ' Awaiting release-owner decision.' : '');
  const payload = {
    state: changed.length ? 'review_required' : 'no_change',
    summary,
    sdk: `${report.sdk.package} ${report.sdk.before} -> ${report.sdk.after}`,
    refs: `${report.refs.base}(${report.refs.base_commit}) -> ${report.refs.head}(${report.refs.head_commit})`,
    snapshot: `${report.snapshot.file} sha256:${short(report.snapshot.sha256)}`,
    fixtures: report.fixtures.count,
    flags: report.flags,
    changed: changed.slice(0, 20).map((r) => ({ fixture: r.fixture, flag: r.flag, before: show(r.before), after: show(r.after), why: r.reason_after })),
    unchanged_controls: unchanged.slice(0, 6).map((r) => ({ fixture: r.fixture, flag: r.flag, stays: show(r.after) })),
    counts: { checks: report.rows.length, changed: changed.length, unchanged: unchanged.length, failed: 0 },
    evidence: path.relative(process.cwd(), reportPath),
  };
  const text = [
    `Who Moves? ${payload.sdk} · ${payload.refs}`,
    `snapshot ${payload.snapshot} · ${payload.fixtures} fixtures · flags: ${report.flags.join(', ')}`,
    ...changed.map((r) => `  MOVED     ${r.fixture.padEnd(16)} ${r.flag.padEnd(14)} ${show(r.before)} -> ${show(r.after)}`),
    ...unchanged.map((r) => `  unchanged ${r.fixture.padEnd(16)} ${r.flag.padEnd(14)} ${show(r.after)}`),
    summary,
  ].join('\n');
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

function cmdCheck(opts) {
  const cfg = loadConfig(opts.config);
  const { report, reportPath } = replayCore(cfg, opts);
  const exp = loadExpectations(cfg.expectations);
  const results = evaluateExpectations(report, exp);
  const bad = results.filter((r) => ['unmet', 'unreviewed', 'stale_review'].includes(r.status));

  const lost = unevaluatedReviews(report, exp);
  if (lost.length) {
    const summary = `inconclusive: ${lost.length} reviewed decision(s) were not checked: ${lost.map((m) => `${m.fixture}/${m.flag} (${m.decision}) ${m.why}`).join('; ')}. Restore the fixture or flag, or have the reviewer remove the expectation in a reviewed commit.`;
    const payload = {
      state: 'inconclusive',
      summary,
      unevaluated_reviews: lost,
      also_failing: bad.map((r) => ({ fixture: r.fixture, flag: r.flag, status: r.status, why: r.why })),
      evidence: path.relative(process.cwd(), reportPath),
      replay: replayCommand(cfg, report),
    };
    const text = [
      `Who Moves? check · ${report.sdk.package} ${report.sdk.before} -> ${report.sdk.after} · snapshot ${short(report.snapshot.sha256)} · ${report.fixtures.count} fixtures`,
      ...lost.map((m) => `  MISSING ${m.fixture.padEnd(16)} ${m.flag.padEnd(14)} reviewed (${m.decision}) but not evaluated: ${m.why}`),
      `RESULT: ${summary}`,
      `replay: ${payload.replay}`,
    ].join('\n');
    emit(payload, EXIT.inconclusive, text);
  }
  const state = bad.length ? 'review_required' : 'passed';
  const label = { met: 'ok  ', control: 'ok  ', unmet: 'FAIL', unreviewed: 'FAIL', stale_review: 'FAIL' };
  const summary =
    state === 'passed'
      ? `passed: all ${results.length} fixture x flag checks match reviewed expectations (${results.filter((r) => r.status === 'met').length} reviewed, ${results.filter((r) => r.status === 'control').length} unchanged controls) on ${report.sdk.package} ${report.sdk.after}`
      : `review required: ${bad.map((r) => `${r.fixture}/${r.flag} ${r.why}`).join('; ')}`;
  const payload = {
    state,
    summary,
    sdk: `${report.sdk.package} ${report.sdk.before} -> ${report.sdk.after}`,
    snapshot_sha256: short(report.snapshot.sha256),
    fixtures: report.fixtures.count,
    failing: bad.map((r) => ({ fixture: r.fixture, flag: r.flag, status: r.status, why: r.why })),
    counts: { checks: results.length, met: results.filter((r) => r.status === 'met').length, controls: results.filter((r) => r.status === 'control').length, failing: bad.length },
    evidence: path.relative(process.cwd(), reportPath),
    replay: replayCommand(cfg, report),
  };
  const text = [
    `Who Moves? check · ${payload.sdk} · snapshot ${payload.snapshot_sha256} · ${payload.fixtures} fixtures`,
    ...results.map((r) => `  ${label[r.status]} ${r.fixture.padEnd(16)} ${r.flag.padEnd(14)} ${show(r.before)} -> ${show(r.after)}  ${r.status === 'met' ? `(${r.expectation.decision})` : r.status === 'control' ? '(unchanged)' : r.why}`),
    `RESULT: ${summary}`,
    `replay: ${payload.replay}`,
  ].join('\n');
  emit(payload, state === 'passed' ? EXIT.ok : EXIT.review, text);
}

// ------------------------------------------------------------------ main

const { cmd, opts } = (() => {
  try {
    return parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stdout.write(JSON.stringify({ state: 'usage_error', error: e.message }) + '\n');
    process.exit(EXIT.usage);
  }
})();
FORMAT = opts.format === 'text' ? 'text' : 'json';
const handlers = { versions: cmdVersions, prepare: cmdPrepare, capture: cmdCapture, replay: cmdReplay, decide: cmdDecide, check: cmdCheck };
try {
  if (!handlers[cmd]) throw new Usage(`unknown command "${cmd ?? ''}". Commands: ${Object.keys(handlers).join(', ')}`);
  handlers[cmd](opts);
} catch (e) {
  if (e instanceof Inconclusive)
    emit({ state: 'inconclusive', reason: e.message, ...(Object.keys(e.details).length ? { details: e.details } : {}) }, EXIT.inconclusive, `INCONCLUSIVE: ${e.message}`);
  else if (e instanceof Usage) emit({ state: 'usage_error', error: e.message }, EXIT.usage, `usage error: ${e.message}`);
  else emit({ state: 'inconclusive', reason: `unexpected error: ${e.message}` }, EXIT.inconclusive, `INCONCLUSIVE: unexpected error: ${e.message}`);
}
