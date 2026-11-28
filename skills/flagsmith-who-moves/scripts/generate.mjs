// Fixture generation: synthetic identities derived from a Flagsmith environment document's segment rules.
//
// For every segment that overrides at least one flag, and for every condition in it, one identity that
// satisfies ONLY that condition, plus one that satisfies all of them at once, plus one global identity
// with no traits. That is exactly the shape that catches rule-combination changes (ANY vs ALL, NONE,
// nesting): an SDK that combines child rules differently moves the "only this condition" identities.
//
// Identity overrides are keyed by real identifiers, which in a live capture can be real customers.
// They are only turned into fixtures with includeOverrides, and the caller must say so.

const TRAITS_DOT = /^\$\.identity\.traits\.(.+)$/;
const TRAITS_BRACKET = /^\$\.identity\.traits\['(.+)'\]$/;
const SPLIT_SAMPLES = 4;

function traitName(property) {
  if (typeof property !== 'string' || !property) return null;
  if (!property.startsWith('$.')) return property;
  const m = TRAITS_DOT.exec(property) || TRAITS_BRACKET.exec(property);
  return m ? m[1] : null; // other $. paths read the evaluation context, not a trait
}

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4]] : null;
}
const semverUp = ([a, b, c]) => `${a}.${b}.${c + 1}`;
function semverDown([a, b, c]) {
  if (c > 0) return `${a}.${b}.${c - 1}`;
  if (b > 0) return `${a}.${b - 1}.0`;
  if (a > 0) return `${a - 1}.0.0`;
  return null;
}

export const describe = (c) => `${c.property_ ?? c.property ?? '(identity)'} ${c.operator} ${c.value ?? ''}`.trim();

// A trait value that makes the condition true on the Flagsmith engine, or why there is none.
export function satisfy(c) {
  const op = c.operator;
  const raw = c.value === null || c.value === undefined ? '' : String(c.value);
  if (op === 'PERCENTAGE_SPLIT') return { split: true };
  const name = traitName(c.property_ ?? c.property);
  if (!name) return { ok: false, why: `${c.property_ ?? c.property ?? 'no property'} is not an identity trait` };
  const one = (value) => ({ ok: true, name, traits: { [name]: value }, value });
  const isSemver = raw.endsWith(':semver');
  const sem = isSemver ? parseSemver(raw.slice(0, -':semver'.length)) : null;
  if (isSemver && !sem) return { ok: false, why: `unreadable semver value ${raw}` };
  const num = Number(raw);
  const isNum = raw.trim() !== '' && Number.isFinite(num);
  switch (op) {
    case 'EQUAL':
      return one(sem ? raw.slice(0, -':semver'.length) : raw);
    case 'NOT_EQUAL':
      return one(sem ? semverUp(sem) : isNum ? num + 1 : `not-${raw}`);
    case 'CONTAINS':
      return one(raw);
    case 'NOT_CONTAINS':
      return one(raw.includes('-') ? '+' : '-');
    case 'GREATER_THAN':
      return sem ? one(semverUp(sem)) : isNum ? one(num + 1) : { ok: false, why: `GREATER_THAN needs a number or semver, got ${raw}` };
    case 'GREATER_THAN_INCLUSIVE':
      return sem ? one(raw.slice(0, -':semver'.length)) : isNum ? one(num) : { ok: false, why: `GREATER_THAN_INCLUSIVE needs a number or semver, got ${raw}` };
    case 'LESS_THAN': {
      if (sem) {
        const down = semverDown(sem);
        return down ? one(down) : { ok: false, why: `nothing is below ${raw}` };
      }
      return isNum ? one(num - 1) : { ok: false, why: `LESS_THAN needs a number or semver, got ${raw}` };
    }
    case 'LESS_THAN_INCLUSIVE':
      return sem ? one(raw.slice(0, -':semver'.length)) : isNum ? one(num) : { ok: false, why: `LESS_THAN_INCLUSIVE needs a number or semver, got ${raw}` };
    case 'IN': {
      const first = raw.split(',').map((s) => s.trim()).find(Boolean);
      return first !== undefined ? one(first) : { ok: false, why: 'IN with an empty list' };
    }
    case 'IS_SET':
      return one('set');
    case 'IS_NOT_SET':
      return { ok: true, name, traits: {}, value: '(not set)' };
    case 'MODULO': {
      const [d, r] = raw.split('|').map(Number);
      return Number.isFinite(d) && Number.isFinite(r) && d !== 0 ? one(r) : { ok: false, why: `MODULO needs "divisor|remainder", got ${raw}` };
    }
    case 'REGEX': {
      let re;
      try {
        re = new RegExp(raw);
      } catch {
        return { ok: false, why: `invalid regex ${raw}` };
      }
      const literal = raw.replace(/^\^/, '').replace(/\$$/, '').replace(/\\(.)/g, '$1');
      const found = [literal, 'a', '1', 'test@example.com', 'x'].find((s) => re.test(s));
      return found !== undefined ? one(found) : { ok: false, why: `no simple value matches /${raw}/; add a fixture by hand` };
    }
    default:
      return { ok: false, why: `unsupported operator ${op}` };
  }
}

function leaves(rules, out = []) {
  for (const r of rules || []) {
    for (const c of r.conditions || []) out.push(c);
    leaves(r.rules, out);
  }
  return out;
}

const slug = (s) =>
  String(s)
    .replace(/[^A-Za-z0-9_.@-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'x';

export function generateFixtures(doc, { includeOverrides = false } = {}) {
  const fixtures = [];
  const seen = new Set();
  const add = (id, traits, covers) => {
    let uid = id;
    for (let n = 2; seen.has(uid); n++) uid = `${id}-${n}`;
    seen.add(uid);
    fixtures.push({ id: uid, traits, covers });
  };
  const gaps = [];
  const skipped = [];
  let total = 0;
  let covered = 0;
  let sampled = 0;

  add('no-traits', {}, 'an identity with no traits');
  const segments = [...(doc.project.segments || [])].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  for (const seg of segments) {
    if (!(seg.feature_states || []).length) {
      skipped.push(seg.name);
      continue;
    }
    const conds = leaves(seg.rules);
    const parts = [];
    let split = false;
    for (const c of conds) {
      total++;
      const s = satisfy(c);
      if (s.split) {
        split = true;
        sampled++;
        continue;
      }
      if (!s.ok) {
        gaps.push({ segment: seg.name, condition: describe(c), why: s.why });
        continue;
      }
      covered++;
      parts.push(s);
      add(`${slug(seg.name)}.${slug(s.name)}=${slug(s.value)}`, s.traits, `${seg.name}: only ${describe(c)}`);
    }
    if (parts.length > 1) add(`${slug(seg.name)}.all`, Object.assign({}, ...parts.map((p) => p.traits)), `${seg.name}: every condition at once`);
    if (split) for (let i = 1; i <= SPLIT_SAMPLES; i++) add(`${slug(seg.name)}.split-sample-${i}`, Object.assign({}, ...parts.map((p) => p.traits)), `${seg.name}: percentage split sample ${i}`);
  }

  const overrides = (doc.identity_overrides || []).map((o) => o && o.identifier).filter(Boolean);
  if (includeOverrides) for (const id of overrides) if (!seen.has(id)) add(id, {}, 'identity override');

  return {
    fixtures,
    coverage: {
      segments_with_overrides: segments.length - skipped.length,
      segments_skipped: skipped.length,
      conditions: { total, covered, sampled, not_generated: gaps.length },
      gaps,
      identity_overrides: { count: overrides.length, included: includeOverrides && overrides.length > 0 },
    },
  };
}
