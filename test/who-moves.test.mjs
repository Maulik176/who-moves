// Who Moves? test suite. Runs offline once `prepare` has installed the two SDK versions
// (CI: ./ci/check.sh, or `node skills/flagsmith-who-moves/scripts/who-moves.mjs prepare ...`).
//   node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(ROOT, 'skills/flagsmith-who-moves/scripts/who-moves.mjs');
const EVAL = path.join(ROOT, 'skills/flagsmith-who-moves/scripts/evaluate.cjs');
const SDK_CACHE = path.join(ROOT, 'examples/editor-app/.who-moves/sdk');
if (!fs.existsSync(path.join(SDK_CACHE, 'flagsmith-nodejs@8.1.0')) || !fs.existsSync(path.join(SDK_CACHE, 'flagsmith-nodejs@8.1.1')))
  throw new Error("The test suite runs offline against flagsmith-nodejs 8.1.0 and 8.1.1. Install them once with `npm run ci` (or `node skills/flagsmith-who-moves/scripts/who-moves.mjs prepare --config examples/editor-app/who-moves.json --base example-base --head example-head`).");
const lockAt = (ref) => execFileSync('git', ['show', `${ref}:examples/editor-app/package-lock.json`], { cwd: ROOT, encoding: 'utf8' });
const LOCK_810 = lockAt('example-base');
const LOCK_811 = lockAt('example-head');

const fstate = (name, id, enabled, value) => ({
  multivariate_feature_state_values: [], feature_state_value: value, id, featurestate_uuid: `00000000-0000-4000-8000-00000000000${id}`,
  feature: { name, type: 'STANDARD', id }, feature_segment: null, enabled,
});
const cond = (property_, value) => ({ operator: 'EQUAL', property_, value });
function documentWith({ flags, segments, orgName = 'Test Org', identityOverrides = [] }) {
  return {
    api_key: 'synthetic', id: 1, segment_overrides: [], identity_overrides: identityOverrides,
    project: { name: 'Test project', id: 1, hide_disabled_flags: false, organisation: { feature_analytics: false, name: orgName, id: 1, persist_trait_data: true, stop_serving_flags: false }, segments },
    feature_states: flags,
  };
}
const nested = (a, b) => [{ type: 'ANY', conditions: [], rules: [{ type: 'ALL', conditions: [a], rules: [] }, { type: 'ALL', conditions: [b], rules: [] }] }];
const flat = (a, b) => [{ type: 'ANY', conditions: [a, b], rules: [] }];
const segment = (name, id, rules, overrides) => ({ name, id, rules, feature_states: overrides });

function makeApp({ doc, fixtures, flags, lockBase = LOCK_810, lockHead = LOCK_811, snapshotText }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'who-moves-test-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test'); git('config', 'commit.gpgsign', 'false'); git('config', 'tag.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), lockBase);
  git('add', '-A'); git('commit', '-q', '-m', 'base'); git('tag', 'pr-base');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), lockHead);
  git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'head'); git('tag', 'pr-head');
  fs.mkdirSync(path.join(dir, 'who-moves'));
  fs.writeFileSync(path.join(dir, 'snapshot.json'), snapshotText ?? JSON.stringify(doc));
  fs.writeFileSync(path.join(dir, 'who-moves/fixtures.json'), JSON.stringify(fixtures));
  fs.writeFileSync(path.join(dir, 'who-moves.json'), JSON.stringify({ lockfile: 'package-lock.json', snapshot: 'snapshot.json', fixtures: 'who-moves/fixtures.json', flags }));
  fs.mkdirSync(path.join(dir, '.who-moves'));
  fs.cpSync(SDK_CACHE, path.join(dir, '.who-moves/sdk'), { recursive: true });
  return dir;
}

function run(dir, cmd, extra = []) {
  const r = spawnSync(process.execPath, [TOOL, cmd, '--config', path.join(dir, 'who-moves.json'), '--base', 'pr-base', '--head', 'pr-head', '--offline', ...extra], { cwd: dir, encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* text output */ }
  return { code: r.status, json, out: r.stdout };
}

const FOUR = [
  { id: 'school-only', traits: { plan: 'education', joined_waitlist: 'no' } },
  { id: 'waitlist-only', traits: { plan: 'free', joined_waitlist: 'yes' } },
  { id: 'both', traits: { plan: 'education', joined_waitlist: 'yes' } },
  { id: 'neither', traits: { plan: 'free', joined_waitlist: 'no' } },
];
const canonical = () => documentWith({
  flags: [fstate('editor_beta', 1, false, 'offline-value')],
  segments: [segment('regular_segment', 1, nested(cond('plan', 'education'), cond('joined_waitlist', 'yes')), [{ ...fstate('editor_beta', 1, true, 'segment_override'), django_id: 81027 }])],
});

test('A1: the released upgrade moves exactly school-only and waitlist-only', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  const r = run(dir, 'replay');
  assert.equal(r.code, 0);
  assert.equal(r.json.state, 'review_required');
  assert.deepEqual(r.json.changed.map((c) => c.fixture).sort(), ['school-only', 'waitlist-only']);
  assert.deepEqual(r.json.unchanged_controls.map((c) => [c.fixture, c.stays]), [['both', 'ON ("segment_override")'], ['neither', 'OFF ("offline-value")']]);
  assert.match(r.json.summary, /changed for 2 of 4 synthetic customers/);
});

test('generic path: a different flag, rule and traits, with a no-change control flag', () => {
  const doc = documentWith({
    flags: [fstate('pricing_v2', 7, false, null), fstate('dark_checkout', 8, false, null)],
    segments: [
      segment('emerging_markets', 4, nested(cond('country', 'IN'), cond('country', 'BR')), [fstate('pricing_v2', 7, true, null)]),
      segment('flat_control', 5, flat(cond('country', 'IN'), cond('country', 'BR')), [fstate('dark_checkout', 8, true, null)]),
    ],
  });
  const fixtures = [{ id: 'mumbai', traits: { country: 'IN' } }, { id: 'sao-paulo', traits: { country: 'BR' } }, { id: 'berlin', traits: { country: 'DE' } }];
  const r = run(makeApp({ doc, fixtures, flags: ['pricing_v2', 'dark_checkout'] }), 'replay');
  assert.equal(r.code, 0);
  assert.deepEqual(r.json.changed.map((c) => `${c.fixture}/${c.flag}`).sort(), ['mumbai/pricing_v2', 'sao-paulo/pricing_v2']);
  assert.ok(!r.json.changed.some((c) => c.flag === 'dark_checkout'), 'flat ANY rule is a no-change control');
  assert.match(r.json.summary, /`dark_checkout`: no differences observed across these 3 fixtures/);
});

test('value-only change: enabled stays on, the served value moves', () => {
  const doc = documentWith({
    flags: [fstate('checkout_theme', 3, true, 'classic')],
    segments: [segment('beta_testers', 6, nested(cond('tier', 'gold'), cond('tester', 'yes')), [fstate('checkout_theme', 3, true, 'modern')])],
  });
  const fixtures = [{ id: 'gold', traits: { tier: 'gold', tester: 'no' } }, { id: 'plain', traits: { tier: 'silver', tester: 'no' } }];
  const r = run(makeApp({ doc, fixtures, flags: ['checkout_theme'] }), 'replay');
  assert.deepEqual(r.json.changed, [{ fixture: 'gold', flag: 'checkout_theme', before: 'ON ("classic")', after: 'ON ("modern")', why: 'TARGETING_MATCH; segment=beta_testers' }]);
});

test('review loop: unreviewed -> held stays red -> stale review is re-opened', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  assert.equal(run(dir, 'check').code, 2, 'unreviewed change fails');
  run(dir, 'replay');
  const decide = (fixture, expect, reason) => spawnSync(process.execPath, [TOOL, 'decide', '--config', path.join(dir, 'who-moves.json'), '--fixture', fixture, '--flag', 'editor_beta', '--expect', expect, '--reason', reason], { encoding: 'utf8' });
  assert.equal(decide('school-only', 'on', 'allow').status, 0);
  assert.equal(decide('waitlist-only', 'off', 'hold').status, 0);
  assert.equal(decide('both', 'on', 'keep').status, 0);
  assert.equal(decide('neither', 'off', 'keep').status, 0);
  const held = run(dir, 'check');
  assert.equal(held.code, 2);
  assert.deepEqual(held.json.failing.map((f) => [f.fixture, f.status]), [['waitlist-only', 'unmet']]);
  // A review of a different version pair does not cover this one.
  const expFile = path.join(dir, 'who-moves/expectations.json');
  const exp = JSON.parse(fs.readFileSync(expFile, 'utf8'));
  exp.expectations.find((e) => e.fixture === 'school-only').reviewed_change.before = '8.0.0';
  fs.writeFileSync(expFile, JSON.stringify(exp));
  const stale = run(dir, 'check');
  assert.ok(stale.json.failing.some((f) => f.fixture === 'school-only' && f.status === 'stale_review'));
});

test('decide refuses to run without a reason or a prior replay', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  const noReplay = spawnSync(process.execPath, [TOOL, 'decide', '--config', path.join(dir, 'who-moves.json'), '--fixture', 'both', '--flag', 'editor_beta', '--expect', 'on', '--reason', 'x'], { encoding: 'utf8' });
  assert.equal(noReplay.status, 3);
  run(dir, 'replay');
  const noReason = spawnSync(process.execPath, [TOOL, 'decide', '--config', path.join(dir, 'who-moves.json'), '--fixture', 'both', '--flag', 'editor_beta', '--expect', 'on'], { encoding: 'utf8' });
  assert.equal(noReason.status, 1);
});

test('A4: incomplete evidence is inconclusive (exit 3), never a pass', async (t) => {
  const cases = {
    'empty fixtures': { doc: canonical(), fixtures: [], flags: ['editor_beta'], expect: /no fixtures/ },
    'unreadable document': { snapshotText: '{not json', fixtures: FOUR, flags: ['editor_beta'], expect: /not valid JSON/ },
    'requested flag missing': { doc: canonical(), fixtures: FOUR, flags: ['editor_betta'], expect: /not in the snapshot: editor_betta/ },
    'SDK not in lockfile': { doc: canonical(), fixtures: FOUR, flags: ['editor_beta'], lockHead: JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: {} } } }), expect: /no Flagsmith Node SDK/ },
  };
  for (const [name, c] of Object.entries(cases)) {
    await t.test(name, () => {
      const r = run(makeApp(c), 'check');
      assert.equal(r.code, 3, `${name}: ${r.out}`);
      assert.equal(r.json.state, 'inconclusive');
      assert.match(r.json.reason, c.expect);
    });
  }
  await t.test('SDK version not installed offline', () => {
    const lock = JSON.parse(LOCK_811);
    lock.packages['node_modules/flagsmith-nodejs'].version = '8.0.2';
    const r = run(makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'], lockHead: JSON.stringify(lock) }), 'check');
    assert.equal(r.code, 3);
    assert.match(r.json.reason, /not installed and --offline/);
  });
});

test('A5: a private marker in unused capture fields never reaches output or tracked artifacts', () => {
  const MARKER = 'PRIVATE-MARKER-7f3a91';
  const doc = canonical();
  doc.project.organisation.name = MARKER;
  doc.identity_overrides = [{ identifier: `${MARKER}@example.com`, identity_features: [] }];
  const dir = makeApp({ doc, fixtures: FOUR, flags: ['editor_beta'] });
  const outputs = [run(dir, 'replay').out];
  run(dir, 'replay');
  spawnSync(process.execPath, [TOOL, 'decide', '--config', path.join(dir, 'who-moves.json'), '--fixture', 'both', '--flag', 'editor_beta', '--expect', 'on', '--reason', 'keep'], { encoding: 'utf8' });
  outputs.push(run(dir, 'check').out, run(dir, 'check', ['--format', 'text']).out);
  for (const o of outputs) assert.ok(!o.includes(MARKER), 'marker leaked into command output');
  assert.ok(!fs.readFileSync(path.join(dir, 'who-moves/expectations.json'), 'utf8').includes(MARKER), 'marker leaked into expectations');
  assert.ok(!fs.readFileSync(path.join(dir, '.who-moves/last-report.json'), 'utf8').includes(MARKER), 'marker leaked into the evidence report');
});

test('A5: the evaluator blocks network access and reports the attempt', () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'who-moves-fake-sdk-'));
  fs.writeFileSync(path.join(fake, 'package.json'), JSON.stringify({ name: 'fake-sdk', version: '0.0.0', main: 'index.js' }));
  fs.writeFileSync(path.join(fake, 'index.js'), `
    class LocalFileHandler { constructor(p) { this.p = p; } }
    class Flagsmith { async getIdentityFlags() { try { await fetch('https://api.flagsmith.com/api/v1/flags/'); } catch (e) {} try { require('node:https').get('https://example.com'); } catch (e) {} return { allFlags: () => [] }; } }
    module.exports = { Flagsmith, LocalFileHandler };`);
  const r = spawnSync(process.execPath, [EVAL], { input: JSON.stringify({ sdkEntry: fake, snapshot: '/dev/null', fixtures: [{ id: 'x', traits: {} }], flags: ['f'] }), encoding: 'utf8', env: {} });
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.networkAttempts, ['fetch', 'https.get']);
});

// ---- Coverage must not disappear silently (false-pass regression, found in review of a0e1fb1) ----

const decideAll = (dir, flag, answers) => {
  for (const [fixture, expect] of answers) {
    const r = spawnSync(process.execPath, [TOOL, 'decide', '--config', path.join(dir, 'who-moves.json'), '--fixture', fixture, '--flag', flag, '--expect', expect, '--reason', 'reviewed'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout);
  }
};
const CANONICAL_DECISIONS = [['school-only', 'on'], ['waitlist-only', 'off'], ['both', 'on'], ['neither', 'off']];
const corrected = () => {
  const doc = canonical();
  doc.project.segments[0].rules[0].rules = doc.project.segments[0].rules[0].rules.filter((r) => r.conditions[0].property_ !== 'joined_waitlist');
  return doc;
};

test('held decision on the original upgrade still fails with exit 2', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  run(dir, 'replay');
  decideAll(dir, 'editor_beta', CANONICAL_DECISIONS);
  const r = run(dir, 'check');
  assert.equal(r.code, 2);
  assert.deepEqual(r.json.failing.map((f) => f.fixture), ['waitlist-only']);
});

test('corrected targeting satisfies every reviewed decision: exit 0', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  run(dir, 'replay');
  decideAll(dir, 'editor_beta', CANONICAL_DECISIONS);
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(corrected()));
  const r = run(dir, 'check');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.json.state, 'passed');
});

test('removing a reviewed fixture is inconclusive (exit 3) and names the pair, never a pass', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  run(dir, 'replay');
  decideAll(dir, 'editor_beta', CANONICAL_DECISIONS);
  const expBefore = fs.readFileSync(path.join(dir, 'who-moves/expectations.json'), 'utf8');
  fs.writeFileSync(path.join(dir, 'who-moves/fixtures.json'), JSON.stringify(FOUR.filter((f) => f.id !== 'waitlist-only')));
  const r = run(dir, 'check');
  assert.equal(r.code, 3, r.out);
  assert.equal(r.json.state, 'inconclusive');
  assert.deepEqual(r.json.unevaluated_reviews.map((m) => [m.fixture, m.flag, m.decision]), [['waitlist-only', 'editor_beta', 'held']]);
  assert.match(r.json.unevaluated_reviews[0].why, /fixture is no longer in the fixtures file/);
  assert.match(r.json.summary, /waitlist-only\/editor_beta \(held\)/);
  assert.equal(fs.readFileSync(path.join(dir, 'who-moves/expectations.json'), 'utf8'), expBefore, 'the reviewer\'s expectation is never deleted');
  // ...even when every remaining pair would pass on the corrected targeting
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(corrected()));
  assert.equal(run(dir, 'check').code, 3);
});

test('deselecting a reviewed flag is inconclusive (exit 3) and names the pair', () => {
  const doc = canonical();
  doc.feature_states.push(fstate('editor_theme', 2, true, 'classic'));
  doc.project.segments[0].feature_states.push(fstate('editor_theme', 2, true, 'modern'));
  const dir = makeApp({ doc, fixtures: FOUR, flags: ['editor_beta', 'editor_theme'] });
  run(dir, 'replay');
  decideAll(dir, 'editor_beta', CANONICAL_DECISIONS);
  decideAll(dir, 'editor_theme', [['school-only', 'on'], ['waitlist-only', 'on'], ['both', 'on'], ['neither', 'on']]);
  const cfgFile = path.join(dir, 'who-moves.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, flags: ['editor_theme'] }));
  const r = run(dir, 'check');
  assert.equal(r.code, 3, r.out);
  assert.deepEqual(r.json.unevaluated_reviews.map((m) => m.fixture).sort(), ['both', 'neither', 'school-only', 'waitlist-only']);
  assert.ok(r.json.unevaluated_reviews.every((m) => m.flag === 'editor_beta' && /flag is no longer selected/.test(m.why)));
});

test('the printed replay command reproduces the run (keeps --snapshot-ref)', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('add', '-A'); git('commit', '-q', '-m', 'snapshot');
  const r = run(dir, 'check', ['--snapshot-ref', 'HEAD']);
  assert.match(r.json.replay, /--snapshot-ref HEAD$/);
});

// ---- v2: errors are observations, every flag by default, an environment-level row ----

// A multivariate identity override whose variants carry no ids: flagsmith-nodejs 8.1.0 throws for every
// evaluation of such a document (BigInt variant priority, fixed in 8.1.1 by Flagsmith/flagsmith-nodejs-client#279).
const mvDoc = () => {
  const mv = (green, red) => [
    { percentage_allocation: green, multivariate_feature_option: { value: 'green' }, mv_fs_value_uuid: 'aaaaaaaa-0000-4000-8000-000000000001' },
    { percentage_allocation: red, multivariate_feature_option: { value: 'red' }, mv_fs_value_uuid: 'aaaaaaaa-0000-4000-8000-000000000002' },
  ];
  const button = { ...fstate('checkout_button', 2, true, 'blue'), feature: { name: 'checkout_button', type: 'MULTIVARIATE', id: 2 }, multivariate_feature_state_values: mv(50, 50) };
  const override = {
    identifier: 'qa-tester', identity_uuid: '11111111-1111-4111-8111-111111111111', environment_api_key: 'synthetic',
    identity_features: [{ feature: { id: 2, name: 'checkout_button', type: 'MULTIVARIATE' }, featurestate_uuid: '22222222-2222-4222-8222-222222222222', feature_state_value: 'blue', enabled: true, feature_segment: null, multivariate_feature_state_values: mv(0, 100) }],
  };
  return documentWith({ flags: [button], segments: [], identityOverrides: [override] });
};
const MV_FIXTURES = [{ id: 'qa-tester', traits: {} }, { id: 'u42', traits: { plan: 'free' } }];

test('an old SDK that throws is a reviewable move (ERROR -> ON), not an inconclusive run', () => {
  const dir = makeApp({ doc: mvDoc(), fixtures: MV_FIXTURES });
  const r = run(dir, 'replay');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.json.state, 'review_required');
  assert.deepEqual(r.json.changed.map((c) => [c.fixture, c.before]), [['qa-tester', 'ERROR'], ['u42', 'ERROR'], ['@environment', 'ERROR']]);
  assert.equal(r.json.changed[0].after, 'ON ("red")', 'the 100% override variant is served on 8.1.1');
  assert.match(r.json.changed[0].before_error, /BigInt/, 'the SDK error keeps its cause');
  assert.equal(run(dir, 'check').code, 2, 'unreviewed until someone accepts it');
  decideAll(dir, 'checkout_button', [['qa-tester', 'on'], ['u42', 'on'], ['@environment', 'on']]);
  const ok = run(dir, 'check');
  assert.equal(ok.code, 0, ok.out);
  assert.equal(ok.json.counts.met, 3);
});

test('an error on the new SDK always fails and cannot be accepted (downgrade 8.1.1 -> 8.1.0)', () => {
  const dir = makeApp({ doc: mvDoc(), fixtures: MV_FIXTURES, lockBase: LOCK_811, lockHead: LOCK_810 });
  const r = run(dir, 'replay');
  assert.equal(r.json.state, 'review_required');
  assert.equal(r.json.counts.errors, 3);
  assert.match(r.json.summary, /flagsmith-nodejs 8\.1\.0 throws for qa-tester, u42 and @environment/);
  const c = run(dir, 'check');
  assert.equal(c.code, 2);
  assert.ok(c.json.failing.every((f) => f.status === 'error'), c.out);
  const d = spawnSync(process.execPath, [TOOL, 'decide', '--config', path.join(dir, 'who-moves.json'), '--fixture', 'u42', '--flag', 'checkout_button', '--expect', 'on', '--reason', 'ship it'], { encoding: 'utf8' });
  assert.equal(d.status, 1, 'decide refuses');
  assert.match(JSON.parse(d.stdout).error, /can't be accepted or held/);
});

test('every flag in the snapshot is evaluated when the config names none; --flags narrows', () => {
  const doc = documentWith({
    flags: [fstate('pricing_v2', 7, false, null), fstate('dark_checkout', 8, false, null)],
    segments: [segment('emerging_markets', 4, nested(cond('country', 'IN'), cond('country', 'BR')), [fstate('pricing_v2', 7, true, null)])],
  });
  const dir = makeApp({ doc, fixtures: [{ id: 'mumbai', traits: { country: 'IN' } }, { id: 'berlin', traits: { country: 'DE' } }] });
  const all = run(dir, 'replay');
  assert.equal(all.json.flags_mode, 'all');
  assert.deepEqual(all.json.flags, ['dark_checkout', 'pricing_v2']);
  assert.equal(all.json.counts.checks, 6, '2 fixtures + @environment, x 2 flags');
  const one = run(dir, 'replay', ['--flags', 'pricing_v2']);
  assert.deepEqual(one.json.flags, ['pricing_v2']);
  assert.equal(run(dir, 'replay', ['--flags', 'nope']).code, 3);
});

test('the environment-level row is checked like any fixture', () => {
  const doc = canonical();
  doc.feature_states[0].enabled = true; // environment default ON
  const dir = makeApp({ doc, fixtures: FOUR, flags: ['editor_beta'] });
  const r = run(dir, 'replay');
  assert.equal(r.json.counts.checks, 5);
  assert.ok(!r.json.changed.some((c) => c.fixture === '@environment'), 'an environment default does not depend on segment rules');
  const rep = JSON.parse(fs.readFileSync(path.join(dir, '.who-moves/last-report.json'), 'utf8'));
  assert.deepEqual(rep.rows.find((x) => x.fixture === '@environment').after, { present: true, enabled: true, value: 'offline-value' });
});

test('same SDK version at both refs: nothing to check, exit 0, nothing installed', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'], lockBase: LOCK_811, lockHead: LOCK_811 });
  fs.rmSync(path.join(dir, '.who-moves/sdk'), { recursive: true });
  for (const cmd of ['replay', 'check']) {
    const r = run(dir, cmd);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.json.state, 'no_sdk_change');
    assert.match(r.json.summary, /flagsmith-nodejs is 8\.1\.1 at both/);
  }
  assert.ok(!fs.existsSync(path.join(dir, '.who-moves/sdk')));
});

test('fixture ids starting with @ are reserved', () => {
  const r = run(makeApp({ doc: canonical(), fixtures: [{ id: '@environment', traits: {} }], flags: ['editor_beta'] }), 'check');
  assert.equal(r.code, 3);
  assert.match(r.json.reason, /reserved/);
});

test('output stays small on a large environment: 60 flags, every row in the evidence file', () => {
  const flags = Array.from({ length: 60 }, (_, i) => ({
    ...fstate(`flag_${String(i).padStart(2, '0')}`, 100 + i, i % 2 === 0, null),
    featurestate_uuid: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`,
  }));
  const dir = makeApp({ doc: documentWith({ flags, segments: [] }), fixtures: FOUR });
  const text = run(dir, 'replay', ['--format', 'text']).out.trim().split('\n');
  assert.ok(text.length <= 5, `text output has ${text.length} lines`);
  assert.match(text.at(-1), /60 other flags: no differences observed/);
  const json = run(dir, 'replay');
  assert.equal(json.json.flags.length, 20);
  assert.equal(json.json.flags_total, 60);
  assert.ok(json.out.length < 4000, `JSON output is ${json.out.length} bytes`);
  const rep = JSON.parse(fs.readFileSync(path.join(dir, '.who-moves/last-report.json'), 'utf8'));
  assert.equal(rep.rows.length, 300);
  const check = run(dir, 'check', ['--format', 'text']).out.trim().split('\n');
  assert.ok(check.length <= 5, `check output has ${check.length} lines`);
});

// ---- fixture generation from segment rules ----

const genRun = (dir, extra = []) => {
  const r = spawnSync(process.execPath, [TOOL, 'fixtures', '--config', path.join(dir, 'who-moves.json'), ...extra], { cwd: dir, encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* text */ }
  return { code: r.status, json, out: r.stdout };
};
const useFixtures = (dir, files) => {
  const cfgFile = path.join(dir, 'who-moves.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')), fixtures: files }));
};

test('generated fixtures find the #266 move on their own: only-condition identities move, the rest stay', () => {
  const dir = makeApp({ doc: canonical(), fixtures: [{ id: 'placeholder', traits: {} }], flags: ['editor_beta'] });
  const g = genRun(dir, ['--out', 'who-moves/generated.json']);
  assert.equal(g.code, 0, g.out);
  assert.deepEqual(g.json.coverage.conditions, { total: 2, covered: 2, sampled: 0, not_generated: 0 });
  assert.match(g.json.summary, /Add "who-moves\/generated.json" to "fixtures"/);
  useFixtures(dir, ['who-moves/generated.json']);
  const r = run(dir, 'replay');
  assert.deepEqual(r.json.changed.map((c) => c.fixture).sort(), ['regular_segment.joined_waitlist=yes', 'regular_segment.plan=education']);
  assert.deepEqual(r.json.unchanged_controls.map((c) => c.fixture), ['no-traits', 'regular_segment.all']);
});

test('generated trait values satisfy every supported operator on the real SDK', () => {
  const ops = [
    ['EQUAL', 'plan', 'pro'], ['NOT_EQUAL', 'plan', 'free'], ['CONTAINS', 'email', '@corp.example'], ['NOT_CONTAINS', 'email', '@gmail'],
    ['GREATER_THAN', 'seats', '50'], ['GREATER_THAN_INCLUSIVE', 'seats', '10'], ['LESS_THAN', 'age_days', '7'], ['LESS_THAN_INCLUSIVE', 'age_days', '30'],
    ['IN', 'country', 'IN,BR,MX'], ['IS_SET', 'beta_opt_in', null], ['IS_NOT_SET', 'churned_at', null], ['MODULO', 'user_num', '4|1'],
    ['REGEX', 'email', '.*@corp\\.example$'], ['GREATER_THAN', 'app_version', '2.4.0:semver'], ['LESS_THAN', 'app_version', '3.0.0:semver'],
    ['EQUAL', '$.identity.traits.region', 'eu'],
  ];
  const flags = ops.map((_, i) => ({ ...fstate(`f_${i}`, 200 + i, false, null), featurestate_uuid: `00000000-0000-4000-8000-${String(200 + i).padStart(12, '0')}` }));
  const segments = ops.map(([op, prop, value], i) => segment(`s${i}_${op.toLowerCase()}`, 300 + i, [{ type: 'ALL', conditions: [{ operator: op, property_: prop, value }], rules: [] }], [{ ...flags[i], enabled: true }]));
  const dir = makeApp({ doc: documentWith({ flags, segments }), fixtures: [{ id: 'placeholder', traits: {} }] });
  const g = genRun(dir, ['--out', 'gen.json']);
  assert.equal(g.json.coverage.conditions.covered, ops.length, g.out);
  useFixtures(dir, ['gen.json']);
  run(dir, 'replay');
  const rep = JSON.parse(fs.readFileSync(path.join(dir, '.who-moves/last-report.json'), 'utf8'));
  ops.forEach(([op], i) => {
    const fixture = JSON.parse(fs.readFileSync(path.join(dir, 'gen.json'), 'utf8')).find((f) => f.id.startsWith(`s${i}_`));
    const row = rep.rows.find((r) => r.fixture === fixture.id && r.flag === `f_${i}`);
    assert.equal(row.after.enabled, true, `${op}: ${fixture.id} ${JSON.stringify(fixture.traits)} should be in its segment`);
  });
});

test('conditions it cannot satisfy are listed as gaps, never guessed', () => {
  const segs = [
    segment('impossible_regex', 1, [{ type: 'ALL', conditions: [{ operator: 'REGEX', property_: 'code', value: '^(?!a)b{3}c$' }], rules: [] }], [fstate('editor_beta', 1, true, null)]),
    segment('context_path', 2, [{ type: 'ALL', conditions: [{ operator: 'EQUAL', property_: '$.environment.name', value: 'Staging' }], rules: [] }], [fstate('editor_beta', 1, true, null)]),
    segment('unused', 3, [{ type: 'ALL', conditions: [cond('plan', 'x')], rules: [] }], []),
  ];
  const dir = makeApp({ doc: documentWith({ flags: [fstate('editor_beta', 1, false, null)], segments: segs }), fixtures: FOUR });
  const g = genRun(dir, ['--dry-run']);
  assert.equal(g.code, 0);
  assert.deepEqual(g.json.coverage.gaps.map((x) => x.segment), ['impossible_regex', 'context_path']);
  assert.equal(g.json.coverage.segments_skipped, 1, 'a segment that overrides no flag is skipped');
  assert.ok(!fs.existsSync(path.join(dir, 'gen.json')));
});

test('identity override identifiers stay out unless asked for', () => {
  const MARKER = 'PRIVATE-MARKER-c41d';
  const doc = canonical();
  doc.identity_overrides = [{ identifier: `${MARKER}@example.com`, identity_features: [] }];
  const dir = makeApp({ doc, fixtures: FOUR, flags: ['editor_beta'] });
  const g = genRun(dir, ['--out', 'gen.json']);
  assert.ok(!g.out.includes(MARKER) && !fs.readFileSync(path.join(dir, 'gen.json'), 'utf8').includes(MARKER));
  assert.match(g.json.summary, /1 identity override\(s\) left out/);
  const withIds = genRun(dir, ['--out', 'gen.json', '--include-overrides']);
  assert.ok(fs.readFileSync(path.join(dir, 'gen.json'), 'utf8').includes(MARKER));
  assert.equal(withIds.json.coverage.identity_overrides.included, true);
});

test('fixtures: --out is required, ids you wrote win, duplicates across files are inconclusive', () => {
  const dir = makeApp({ doc: canonical(), fixtures: [{ id: 'no-traits', traits: { plan: 'free' } }], flags: ['editor_beta'] });
  assert.equal(genRun(dir).code, 1);
  const g = genRun(dir, ['--out', 'gen.json']);
  assert.equal(g.json.kept_from_your_files, 1);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, 'gen.json'), 'utf8')).some((f) => f.id === 'no-traits'));
  useFixtures(dir, ['who-moves/fixtures.json', 'gen.json']);
  assert.equal(run(dir, 'replay').json.fixtures, 4, 'files are merged');
  fs.writeFileSync(path.join(dir, 'gen.json'), JSON.stringify([{ id: 'no-traits', traits: {} }]));
  const dup = run(dir, 'replay');
  assert.equal(dup.code, 3);
  assert.match(dup.json.reason, /duplicate fixture id: no-traits \(fixtures.json and gen.json\)/);
});

// ---- version sources: pnpm, yarn, npm workspaces, explicit versions, a local SDK checkout ----

function makeLockApp({ base, head, appDir = '.', doc = canonical(), fixtures = FOUR, flags = ['editor_beta'] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'who-moves-lock-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test'); git('config', 'commit.gpgsign', 'false'); git('config', 'tag.gpgsign', 'false');
  const write = (files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
  write(base); git('add', '-A'); git('commit', '-q', '-m', 'base'); git('tag', 'pr-base');
  write(head); git('add', '-A'); git('commit', '-q', '-m', 'head'); git('tag', 'pr-head');
  const app = path.join(dir, appDir);
  write({ [path.join(appDir, 'snapshot.json')]: JSON.stringify(doc), [path.join(appDir, 'fixtures.json')]: JSON.stringify(fixtures), [path.join(appDir, 'who-moves.json')]: JSON.stringify({ snapshot: 'snapshot.json', fixtures: 'fixtures.json', flags }) });
  fs.cpSync(SDK_CACHE, path.join(app, '.who-moves/sdk'), { recursive: true });
  return app;
}
const pnpm9 = (importers) => `lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n\nimporters:\n\n${importers}\npackages:\n\n  flagsmith-nodejs@8.1.1:\n    resolution: {integrity: sha512-abc}\n    engines: {node: '>=18'}\n`;
const pnpmImporter = (key, v) => `  ${key}:\n    dependencies:\n      flagsmith-nodejs:\n        specifier: ^${v}\n        version: ${v}(peer@1.0.0)\n`;
const versionsOf = (dir, extra = ['--base', 'pr-base', '--head', 'pr-head']) => {
  const r = spawnSync(process.execPath, [TOOL, 'versions', '--config', path.join(dir, 'who-moves.json'), ...extra], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, json: JSON.parse(r.stdout) };
};

test('pnpm lockfile (v9, peer suffix) is auto-detected and replayed', () => {
  const dir = makeLockApp({ base: { 'pnpm-lock.yaml': pnpm9(pnpmImporter('.', '8.1.0')) }, head: { 'pnpm-lock.yaml': pnpm9(pnpmImporter('.', '8.1.1')) } });
  const v = versionsOf(dir);
  assert.equal(v.code, 0, JSON.stringify(v.json));
  assert.deepEqual([v.json.before.version, v.json.after.version, v.json.lockfile], ['8.1.0', '8.1.1', 'pnpm-lock.yaml']);
  const r = run(dir, 'replay');
  assert.deepEqual(r.json.changed.map((c) => c.fixture).sort(), ['school-only', 'waitlist-only']);
});

test('pnpm monorepo: the root lockfile is found and the app is its own importer', () => {
  const lock = (v) => pnpm9(`  .:\n    devDependencies:\n      typescript:\n        specifier: ^5\n        version: 5.4.0\n\n${pnpmImporter('packages/app', v)}`);
  const dir = makeLockApp({ appDir: 'packages/app', base: { 'pnpm-lock.yaml': lock('8.1.0') }, head: { 'pnpm-lock.yaml': lock('8.1.1') } });
  const v = versionsOf(dir);
  assert.deepEqual([v.json.before.version, v.json.after.version, v.json.lockfile], ['8.1.0', '8.1.1', 'pnpm-lock.yaml']);
});

test('pnpm 5.x lockfile without importers', () => {
  const lock = (v) => `lockfileVersion: 5.4\n\nspecifiers:\n  flagsmith-nodejs: ^${v}\n\ndependencies:\n  flagsmith-nodejs: ${v}\n\npackages:\n\n  /flagsmith-nodejs/${v}:\n    resolution: {integrity: sha512-x}\n`;
  const dir = makeLockApp({ base: { 'pnpm-lock.yaml': lock('8.1.0') }, head: { 'pnpm-lock.yaml': lock('8.1.1') } });
  assert.deepEqual([versionsOf(dir).json.before.version, versionsOf(dir).json.after.version], ['8.1.0', '8.1.1']);
});

test('yarn classic and yarn berry lockfiles, matched through package.json ranges', () => {
  const classic = (v) => `# yarn lockfile v1\n\n\nflagsmith-nodejs@^${v}:\n  version "${v}"\n  resolved "https://registry.yarnpkg.com/flagsmith-nodejs/-/flagsmith-nodejs-${v}.tgz"\n  dependencies:\n    semver "^7.0.0"\n\nsemver@^7.0.0:\n  version "7.6.0"\n`;
  const berry = (v) => `__metadata:\n  version: 8\n  cacheKey: 10c0\n\n"flagsmith-nodejs@npm:^${v}":\n  version: ${v}\n  resolution: "flagsmith-nodejs@npm:${v}"\n`;
  const manifest = (v) => JSON.stringify({ name: 'app', dependencies: { 'flagsmith-nodejs': `^${v}` } });
  for (const lock of [classic, berry]) {
    const dir = makeLockApp({ base: { 'yarn.lock': lock('8.1.0'), 'package.json': manifest('8.1.0') }, head: { 'yarn.lock': lock('8.1.1'), 'package.json': manifest('8.1.1') } });
    const v = versionsOf(dir);
    assert.deepEqual([v.json.before.version, v.json.after.version, v.json.lockfile], ['8.1.0', '8.1.1', 'yarn.lock']);
  }
});

test('npm workspaces: the app package entry in the root package-lock.json', () => {
  const lock = (v) => JSON.stringify({ lockfileVersion: 3, packages: { '': { workspaces: ['packages/*'] }, 'packages/app': { dependencies: { 'flagsmith-nodejs': v } }, 'node_modules/flagsmith-nodejs': { version: v }, 'node_modules/app': { resolved: 'packages/app', link: true } } });
  const dir = makeLockApp({ appDir: 'packages/app', base: { 'package-lock.json': lock('8.1.0') }, head: { 'package-lock.json': lock('8.1.1') } });
  assert.deepEqual([versionsOf(dir).json.before.version, versionsOf(dir).json.after.version], ['8.1.0', '8.1.1']);
});

test('explicit versions need no git refs: a what-if before anyone opens a PR', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  fs.rmSync(path.join(dir, '.git'), { recursive: true });
  const r = spawnSync(process.execPath, [TOOL, 'replay', '--config', path.join(dir, 'who-moves.json'), '--before-sdk', '8.1.0', '--after-sdk', 'flagsmith-nodejs@8.1.1', '--offline'], { cwd: dir, encoding: 'utf8' });
  const j = JSON.parse(r.stdout);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(j.refs, 'flagsmith-nodejs@8.1.0 -> flagsmith-nodejs@8.1.1');
  assert.deepEqual(j.changed.map((c) => c.fixture).sort(), ['school-only', 'waitlist-only']);
  const bad = spawnSync(process.execPath, [TOOL, 'replay', '--config', path.join(dir, 'who-moves.json'), '--before-sdk', '^8.1.0', '--after-sdk', '8.1.1'], { cwd: dir, encoding: 'utf8' });
  assert.equal(bad.status, 1, 'ranges are refused');
  const v = versionsOf(dir, ['--before-sdk', 'flagsmith-nodejs@8.1.2', '--after-sdk', '@flagsmith/nodejs@9.5.0']);
  assert.match(v.json.summary, /flagsmith-nodejs 8\.1\.2 -> @flagsmith\/nodejs 9\.5\.0/);
});

test('a local SDK checkout (maintainers): labelled +local, and its review does not cover the published release', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  const local = path.join(SDK_CACHE, 'flagsmith-nodejs@8.1.1/node_modules/flagsmith-nodejs');
  const r = run(dir, 'replay', ['--after-sdk', local]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.json.sdk, /8\.1\.0 -> 8\.1\.1\+local$/);
  assert.deepEqual(r.json.changed.map((c) => c.fixture).sort(), ['school-only', 'waitlist-only']);
  decideAll(dir, 'editor_beta', [['school-only', 'on'], ['waitlist-only', 'on']]);
  assert.equal(run(dir, 'check', ['--after-sdk', local]).code, 0);
  const published = run(dir, 'check');
  assert.equal(published.code, 2);
  assert.ok(published.json.failing.every((f) => f.status === 'stale_review'), published.out);
  const notSdk = run(dir, 'replay', ['--after-sdk', path.join(ROOT, 'examples/editor-app')]);
  assert.equal(notSdk.code, 3);
});

// ---- CLI contract ----

test('CLI: --help per command, --version, misspelled options and bad values are usage errors', () => {
  const cli = (...a) => spawnSync(process.execPath, [TOOL, ...a], { encoding: 'utf8' });
  const top = cli('--help');
  assert.equal(top.status, 0);
  for (const c of ['versions', 'prepare', 'capture', 'fixtures', 'replay', 'decide', 'check']) assert.match(top.stdout, new RegExp(`^  ${c} `, 'm'));
  const sub = cli('check', '--help');
  assert.equal(sub.status, 0);
  assert.match(sub.stdout, /--before-sdk/);
  assert.ok(!/--reason/.test(sub.stdout), 'only the options of that command');
  assert.match(cli('help', 'decide').stdout, /--reason/);
  assert.match(cli('--version').stdout, /^\d+\.\d+\.\d+/);
  const typo = cli('replay', '--config', 'x.json', '--snapshotref', 'HEAD');
  assert.equal(typo.status, 1);
  assert.match(JSON.parse(typo.stdout).error, /unknown option for replay: --snapshotref/);
  assert.equal(cli('replay', '--config', 'x.json', '--format', 'yaml').status, 1);
  assert.equal(cli('deploy').status, 1);
});

// ---- reports: Markdown (PR comment) and JUnit ----

test('check writes a Markdown PR comment and JUnit XML naming the failing pair', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  run(dir, 'replay');
  decideAll(dir, 'editor_beta', CANONICAL_DECISIONS);
  const md = path.join(dir, 'out/report.md');
  const xmlFile = path.join(dir, 'out/report.xml');
  const r = run(dir, 'check', ['--markdown', md, '--junit', xmlFile]);
  assert.equal(r.code, 2);
  const text = fs.readFileSync(md, 'utf8');
  assert.ok(text.startsWith('<!-- who-moves-report -->'), 'marker lets the action update one comment');
  assert.match(text, /### ❌ Who Moves\? · flagsmith-nodejs 8\.1\.0 -> 8\.1\.1 · review required/);
  assert.match(text, /\| waitlist-only \| editor_beta \| OFF \("offline-value"\) \| ON \("segment_override"\) \| ❌ differs from the decision/);
  assert.match(text, /<details><summary>4 other checks<\/summary>/);
  const xml = fs.readFileSync(xmlFile, 'utf8');
  assert.match(xml, /<testsuites name="who-moves" tests="5" failures="1" errors="0">/);
  assert.match(xml, /<testcase classname="editor_beta" name="waitlist-only"><failure type="unmet" message="is ON \(&quot;segment_override&quot;\), reviewer expects OFF \(held\)">/);
});

test('reports for replay, an inconclusive check and no SDK change', () => {
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'] });
  const md = path.join(dir, 'r.md');
  run(dir, 'replay', ['--markdown', md]);
  assert.match(fs.readFileSync(md, 'utf8'), /\| school-only \| editor_beta \| OFF \("offline-value"\) \| ON \("segment_override"\) \| moved/);
  decideAll(dir, 'editor_beta', CANONICAL_DECISIONS);
  fs.writeFileSync(path.join(dir, 'who-moves/fixtures.json'), JSON.stringify(FOUR.filter((f) => f.id !== 'waitlist-only')));
  const xmlFile = path.join(dir, 'r.xml');
  assert.equal(run(dir, 'check', ['--junit', xmlFile]).code, 3);
  assert.match(fs.readFileSync(xmlFile, 'utf8'), /errors="1"/);
  const same = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'], lockBase: LOCK_811, lockHead: LOCK_811 });
  run(same, 'check', ['--markdown', path.join(same, 'n.md')]);
  assert.match(fs.readFileSync(path.join(same, 'n.md'), 'utf8'), /✅ Who Moves\? · flagsmith-nodejs 8\.1\.1 · no sdk change/);
});

test('large runs keep the PR comment bounded', () => {
  const flags = Array.from({ length: 30 }, (_, i) => ({ ...fstate(`flag_${i}`, 100 + i, false, null), featurestate_uuid: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}` }));
  const dir = makeApp({ doc: documentWith({ flags, segments: [] }), fixtures: FOUR });
  const md = path.join(dir, 'r.md');
  run(dir, 'check', ['--markdown', md]);
  const text = fs.readFileSync(md, 'utf8');
  assert.match(text, /100 more rows in the evidence file/);
  assert.ok(text.length < 12000, `comment is ${text.length} chars`);
});

test('an app or SDK that is new in the PR has nothing to compare: sdk_added, exit 0', () => {
  const noSdk = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: {} } } });
  const dir = makeApp({ doc: canonical(), fixtures: FOUR, flags: ['editor_beta'], lockBase: noSdk });
  for (const cmd of ['versions', 'replay', 'check']) {
    const r = cmd === 'versions' ? versionsOf(dir) : run(dir, cmd);
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.state, 'sdk_added');
  }
  const lockfileless = makeLockApp({ base: { 'README.md': 'no app yet' }, head: { 'package-lock.json': LOCK_811 } });
  assert.equal(run(lockfileless, 'check').json.state, 'sdk_added');
});

// ---- the skill itself: Agent Skills spec, links, and commands that really exist ----

test('SKILL.md follows the Agent Skills spec and every command it shows is real', () => {
  const dir = path.join(ROOT, 'skills/flagsmith-who-moves');
  const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, 'YAML frontmatter');
  const top = Object.fromEntries(m[1].split('\n').filter((l) => /^[a-z-]+:/.test(l)).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
  const allowed = new Set(['name', 'description', 'license', 'allowed-tools', 'metadata', 'compatibility']);
  assert.deepEqual(Object.keys(top).filter((k) => !allowed.has(k)), [], 'only spec keys');
  assert.match(top.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(top.name.length <= 64);
  assert.equal(top.name, path.basename(dir), 'name matches the folder');
  assert.ok(top.description.length > 0 && top.description.length <= 1024, `description is ${top.description.length} chars`);
  assert.ok(!/[<>]/.test(top.description), 'no angle brackets in the description');
  assert.ok(!/: | #/.test(top.description), 'description is a valid plain YAML scalar');
  assert.ok(top.compatibility.length <= 500);
  assert.ok(text.split('\n').length < 500, 'SKILL.md under 500 lines');
  const skillMds = execFileSync('find', [dir, '-name', 'SKILL.md', '-not', '-path', '*/node_modules/*'], { encoding: 'utf8' }).trim().split('\n');
  assert.equal(skillMds.length, 1, 'exactly one SKILL.md');
  // relative links resolve
  for (const [, link] of text.matchAll(/\]\(((?!https?:)[^)#]+)\)/g)) assert.ok(fs.existsSync(path.join(dir, link)), `link ${link} exists`);
  // every `node W <command> --option` shown is a real command and option (docs can't drift from the CLI)
  const seen = new Set();
  for (const [, cmd, rest] of text.matchAll(/node W ([a-z]+)((?: (?:--[a-z-]+|<[^>]*>|[^\s`|]+))*)/g)) {
    seen.add(cmd);
    const help = spawnSync(process.execPath, [TOOL, cmd, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0, `command ${cmd} exists`);
    for (const [opt] of rest.matchAll(/--[a-z-]+/g)) assert.ok(opt === '--help' || help.stdout.includes(`  ${opt} `), `${cmd} supports ${opt}`);
  }
  assert.deepEqual([...seen].sort(), ['capture', 'check', 'decide', 'fixtures', 'replay', 'versions'], 'the commands the skill teaches');
});
