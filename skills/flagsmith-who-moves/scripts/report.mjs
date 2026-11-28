// Report renderers: a Markdown summary for PR comments / GitHub step summaries, and JUnit XML for CI dashboards.
// Both take the same input as the JSON output, plus every row from the evidence report, and stay bounded in size.

export const MARKER = '<!-- who-moves-report -->';
const MAX_ROWS = 50;

const ICON = { passed: '✅', no_change: '✅', no_sdk_change: '✅', sdk_added: '✅', review_required: '❌', inconclusive: '⚠️' };
const STATUS = {
  met: '✅ matches the decision',
  control: 'unchanged',
  unreviewed: '❌ moved, not reviewed',
  unmet: '❌ differs from the decision',
  stale_review: '❌ review was for another SDK pair',
  error: '❌ new SDK throws',
  moved: 'moved',
  unchanged: 'unchanged',
};
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const code = (s) => '`' + String(s).replace(/`/g, "'") + '`';

// rows: [{ fixture, flag, before, after, status, why }] with before/after already rendered as text.
export function toMarkdown({ title, state, summary, sdkLine, rows, notes = [], replay }) {
  const failing = rows.filter((r) => r.status.startsWith('❌') || ['unreviewed', 'unmet', 'stale_review', 'error', 'moved'].includes(r.status));
  const quiet = rows.filter((r) => !failing.includes(r));
  const table = (list) => [
    '| Fixture | Flag | Before | After | Status |',
    '|---|---|---|---|---|',
    ...list.slice(0, MAX_ROWS).map((r) => `| ${cell(r.fixture)} | ${cell(r.flag)} | ${cell(r.before)} | ${cell(r.after)} | ${cell(STATUS[r.status] || r.status)}${r.why && !['control', 'unchanged', 'unreviewed'].includes(r.status) ? `: ${cell(r.why)}` : ''} |`),
    ...(list.length > MAX_ROWS ? [`| … | ${list.length - MAX_ROWS} more rows in the evidence file | | | |`] : []),
  ];
  const out = [MARKER, `### ${ICON[state] || ''} ${title} · ${cell(sdkLine)} · ${state.replace(/_/g, ' ')}`.replace(/ +/g, ' '), '', summary, ''];
  if (failing.length) out.push(...table(failing), '');
  if (quiet.length) out.push(`<details><summary>${quiet.length} other check${quiet.length === 1 ? '' : 's'}</summary>`, '', ...table(quiet), '', '</details>', '');
  for (const n of notes) out.push(n, '');
  if (replay) out.push(`Reproduce: ${code(replay)}`, '');
  return out.join('\n').trimEnd() + '\n';
}

const xml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// One testcase per fixture x flag; failing statuses become <failure>, an inconclusive run one <error>.
export function toJUnit({ suite, state, summary, rows }) {
  const bad = new Set(['unreviewed', 'unmet', 'stale_review', 'error']);
  const cases = rows.map((r) =>
    bad.has(r.status)
      ? `    <testcase classname="${xml(r.flag)}" name="${xml(r.fixture)}"><failure type="${xml(r.status)}" message="${xml(r.why)}">${xml(`${r.before} -> ${r.after}`)}</failure></testcase>`
      : `    <testcase classname="${xml(r.flag)}" name="${xml(r.fixture)}"/>`,
  );
  if (state === 'inconclusive') cases.push(`    <testcase classname="who-moves" name="run"><error type="inconclusive" message="${xml(summary)}"/></testcase>`);
  const failures = rows.filter((r) => bad.has(r.status)).length;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="who-moves" tests="${cases.length}" failures="${failures}" errors="${state === 'inconclusive' ? 1 : 0}">`,
    `  <testsuite name="${xml(suite)}" tests="${cases.length}" failures="${failures}" errors="${state === 'inconclusive' ? 1 : 0}">`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}
