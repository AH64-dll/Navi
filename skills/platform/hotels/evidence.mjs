import { createHash } from 'node:crypto';
import { cancellationIssue } from './cancellation.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const usage = 'Usage: node evidence.mjs evidence-input.json /absolute/output-directory';
if (process.argv[2] === '--help') {
    console.log(`${usage}
Input JSON:
{"sources":["complete-response.json"],"facts":[{"subject":"Payment requirement","status":"supported","source_ids":["quo_x"],"conclusion":"Card guarantee","evidence_refs":[{"source_id":"quo_x","path":"/quote/selected_rate/payment_interpretation/requirement","value":"payment_guarantee"}]}]}
Source paths are relative to the input file or absolute. Sources must be saved complete quote/selected_rate or rates/rate_options responses; {"quotes":[...]} and structured wrappers are accepted.
Every fact requires a nonempty subject, status (supported, unconfirmed, conflicting), and source_ids found in those files.
Supported facts require a nonempty conclusion and evidence_refs. Each ref cites one of that fact's source_ids, a JSON Pointer into that record in the ORIGINAL file root (including /structured when present), and the exact scalar value: string, number, boolean or null. A quote ID covers its quote, a rate ID only its rate, and a rates-result ID its full result. IDs shared across records or files are ambiguous; cite a unique quote/result ID instead.
Unconfirmed and conflicting facts receive canonical uncertainty conclusions. Any supplied conclusion or evidence_refs are discarded from the normalized output and retained only in the audit input.
Optional summary_subjects selects exact, unique fact subjects for a concise answer, in display order. Each subject must match exactly one fact. Include material caveats in the selected facts; selection does not rewrite them. Omit to include all facts.
Outputs: answer.txt (literal selected conclusions for plain-text channels), answer.md (the same conclusions escaped for Markdown channels), evidence.md (all facts: Subject | Conclusion | Status), evidence.json (normalized facts and checked references), and audit/ containing exact source bytes plus the original input. Report answer.txt's text and transfer one archive of the output directory that excludes audit/input-*.json; that input keeps unnormalized claims for debugging only.
Validation errors reject missing/unknown source IDs, malformed source records/status/pointers, ambiguous references, non-scalar values, or values differing from the original source before output is written.
This checks declared-status consistency and cited values, not semantic truth or applicability. Subjects remain model-written and must name a neutral topic, not assert an entitlement. Supported facts citing a contradictory cancellation timeline are rejected; use conflicting status and preserve the source. The verifier owns whether every other supported claim follows from its evidence.`);
    process.exit(0);
}
const [input, output, ...extra] = process.argv.slice(2);
if (!input || !output || extra.length || !isAbsolute(output)) throw new Error(usage);
const inputBytes = readFileSync(input);
const manifest = JSON.parse(inputBytes);
if (!Array.isArray(manifest.sources) || manifest.sources.length === 0) throw new Error('sources must be a nonempty array of complete quote or rates response paths');
if (!Array.isArray(manifest.facts) || manifest.facts.length === 0) throw new Error('facts must be a nonempty array');
const sources = manifest.sources.map(loadSource);
const byId = new Map();
for (const source of sources) {
    for (const { id, prefix } of source.records) {
        const candidates = byId.get(id) ?? [];
        if (!candidates.some(candidate => candidate.file === source.file && candidate.prefix === prefix)) candidates.push({ ...source, prefix });
        byId.set(id, candidates);
    }
}
const facts = manifest.facts.map(normalizeFact);
const summary = manifest.summary_subjects === undefined ? facts : selectSummary(manifest.summary_subjects);
const normalized = { sources: sources.map(({ file, ids, bytes }) => ({ file, sha256: hash(bytes), ids })), facts, summary_subjects: summary.map(fact => fact.subject) };
const table = ['| Subject | Conclusion | Status |', '|---|---|---|', ...facts.map(fact => `| ${[fact.subject, fact.conclusion, fact.status].map(cell).join(' | ')} |`)].join('\n') + '\n';
const answer = summary.map(fact => `• ${fact.subject}: ${fact.conclusion}`).join('\n\n') + '\n';
mkdirSync(join(output, 'audit'), { recursive: true });
for (const source of sources) writeFileSync(join(output, source.file), source.bytes);
writeFileSync(join(output, 'audit', `input-${hash(inputBytes)}.json`), inputBytes);
writeFileSync(join(output, 'evidence.json'), JSON.stringify(normalized, null, 2) + '\n');
writeFileSync(join(output, 'evidence.md'), table);
writeFileSync(join(output, 'answer.txt'), answer);
writeFileSync(join(output, 'answer.md'), summary.map(fact => `• ${markdownText(fact.subject)}: ${markdownText(fact.conclusion)}`).join('\n\n') + '\n');
console.log(`Wrote ${join(output, 'answer.txt')}, ${join(output, 'answer.md')}, ${join(output, 'evidence.md')} and ${join(output, 'evidence.json')}. Report the text of ${join(output, 'answer.txt')} and transfer one archive of ${output} that excludes audit/input-*.json; audit/input-${hash(inputBytes)}.json keeps the unnormalized input for debugging only.`);

function selectSummary(subjects) {
    if (!Array.isArray(subjects) || !subjects.length || subjects.some(subject => !nonempty(subject)) || new Set(subjects).size !== subjects.length) throw new Error('summary_subjects must contain unique, nonempty fact subjects');
    return subjects.map(subject => {
        const matches = facts.filter(fact => fact.subject === subject);
        if (matches.length !== 1) throw new Error(`Summary subject ${subject} must match exactly one fact`);
        return matches[0];
    });
}

function loadSource(path) {
    if (typeof path !== 'string' || !path.trim()) throw new Error('Each source must be a nonempty file path');
    const bytes = readFileSync(resolve(dirname(resolve(input)), path));
    const original = JSON.parse(bytes);
    const data = original.structured ?? original;
    const root = original.structured == null ? '' : '/structured';
    const entries = Array.isArray(data.quotes) ? data.quotes.map((record, i) => ({ record, prefix: `${root}/quotes/${i}` })) : data.quote ? [{ record: data.quote, prefix: `${root}/quote` }] : Array.isArray(data.rate_options) ? [{ record: data, prefix: root }] : [];
    if (entries.length === 0) throw new Error(`Source ${path} must contain complete quote/selected_rate or rates/rate_options records; search estimates are not accepted`);
    const records = [];
    const cancellationConflicts = [];
    for (const { record, prefix } of entries) {
        const rates = record.selected_rate ? [record.selected_rate] : record.rate_options;
        if (!nonempty(record.id) || !nonempty(record.accommodation?.id) || !record.check_in_date || !record.check_out_date || !record.observed_at || !Array.isArray(record.guests) || !Number.isInteger(record.rooms) || record.rooms < 1 || !Array.isArray(rates) || rates.length === 0 || rates.some(rate => !nonempty(rate.id))) throw new Error(`Source ${path} is missing quote/rate identity, stay or freshness fields`);
        records.push({ id: record.id, prefix });
        for (const [i, rate] of rates.entries()) {
            const ratePrefix = record.selected_rate ? `${prefix}/selected_rate` : `${prefix}/rate_options/${i}`;
            records.push({ id: rate.id, prefix: ratePrefix });
            const issue = cancellationIssue(rate.cancellation_timeline);
            if (issue) cancellationConflicts.push({ prefix: `${ratePrefix}/cancellation_timeline`, issue });
        }
    }
    return { original, bytes, file: `audit/source-${hash(bytes)}.json`, ids: [...new Set(records.map(record => record.id))], records, cancellationConflicts };
}

function normalizeFact(fact, index) {
    const label = `Fact ${index + 1}`;
    if (!fact || !nonempty(fact.subject)) throw new Error(`${label} requires a nonempty subject`);
    if (!['supported', 'unconfirmed', 'conflicting'].includes(fact.status)) throw new Error(`${label} status must be supported, unconfirmed or conflicting`);
    if (!Array.isArray(fact.source_ids) || fact.source_ids.length === 0 || fact.source_ids.some(id => !nonempty(id) || !byId.has(id))) throw new Error(`${label} requires source_ids found in the supplied quote/rates files`);
    const normalized = { subject: fact.subject, status: fact.status, source_ids: [...new Set(fact.source_ids)] };
    if (normalized.source_ids.some(id => byId.get(id).length !== 1)) throw new Error(`${label} source_id occurs in multiple records or files; use an unambiguous quote or result ID`);
    if (fact.status !== 'supported') return { ...normalized, conclusion: fact.status === 'unconfirmed' ? 'Not confirmed by the supplied evidence.' : 'Conflicting supplied evidence; not confirmed.' };
    if (!nonempty(fact.conclusion) || !Array.isArray(fact.evidence_refs) || fact.evidence_refs.length === 0) throw new Error(`${label} supported facts require a nonempty conclusion and evidence_refs`);
    const evidenceRefs = fact.evidence_refs.map(ref => {
        if (!ref || !normalized.source_ids.includes(ref.source_id)) throw new Error(`${label} evidence_ref source_id must be in its source_ids`);
        const candidates = byId.get(ref.source_id);
        if (!(ref.value === null || ['string', 'boolean'].includes(typeof ref.value) || typeof ref.value === 'number' && Number.isFinite(ref.value))) throw new Error(`${label} evidence_ref value must be a JSON scalar (string, number, boolean or null)`);
        const actual = pointer(candidates[0].original, ref.path, label);
        if (ref.path !== candidates[0].prefix && !ref.path.startsWith(`${candidates[0].prefix}/`)) throw new Error(`${label} evidence_ref ${ref.path} is outside record ${ref.source_id} at ${candidates[0].prefix || '/'}`);
        if (!isDeepStrictEqual(actual, ref.value)) throw new Error(`${label} evidence_ref ${ref.path} does not equal the value in source ${ref.source_id}`);
        const conflict = candidates[0].cancellationConflicts.find(item => ref.path === item.prefix || ref.path.startsWith(`${item.prefix}/`));
        if (conflict) throw new Error(`${label} cannot support a claim from contradictory cancellation terms: ${conflict.issue}`);
        return { source_id: ref.source_id, path: ref.path, value: ref.value };
    });
    return { ...normalized, conclusion: fact.conclusion, evidence_refs: evidenceRefs };
}

function pointer(root, path, label) {
    if (typeof path !== 'string' || path !== '' && !path.startsWith('/') || /~(?![01])/u.test(path)) throw new Error(`${label} evidence_ref path must be a JSON Pointer into the original file root`);
    let value = root;
    for (const token of path === '' ? [] : path.slice(1).split('/')) {
        const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
        if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new Error(`${label} evidence_ref path ${path} does not exist in the original source`);
        value = value[key];
    }
    return value;
}

function nonempty(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function hash(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

function cell(value) {
    return markdownText(value).replaceAll('|', '\\|');
}

function markdownText(value) {
    const text = value.replaceAll('\r', ' ').replaceAll('\n', ' ');
    // GFM linkifies decoded text, so URL-like cells need literal code spans.
    if (/https?:|www\.|@/i.test(text)) {
        const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length)) + 1);
        return `${fence} ${text} ${fence}`;
    }
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '|': '&#124;' };
    return text.replace(/[&<>|\\`*_{}\[\]()#+.!:~-]/g, character => entities[character] ?? `&#${character.codePointAt(0)};`);
}
