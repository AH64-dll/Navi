// The main agent's trip sheet before a trip's first flight search. Run bare, it prints where to look for each detail a search needs, with the user's travel preferences about flying; run with the filled sheet on stdin, it prints the one question about what's still open or the brief to delegate. The user is asked only what nothing they said, their preferences or their calendar answers, and asked it once.
// Usage: node /skills/platform/flights/trip-sheet.mjs [--memory <preferences dir>], then the same with the sheet on stdin:
// {"words": "<the user's messages about this trip>", "urgent": false, "searchNow": false, "asked": false, "known": {"from": {"value": "SFO", "said": "from SFO"}}}
// Exits 2, saying why on stderr, when the sheet can't be read.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { andList } from './search.mjs';

// What a search needs, in the order a question names them. Core details can't be guessed. Shaping details have a default the search can run with, but each was behind a share of the requests for a new search after the first cards (card refinement review, Oct 8–14, 2026: times 9.2% of searchers, nonstop 7.3%, flexible dates 6.3%, a return 3.2%), so they're asked when nothing settles them. Defaults go without asking.
const details = [
    { key: 'from', kind: 'core', ask: "where you're flying from" },
    { key: 'to', kind: 'core', ask: "where you're flying to" },
    { key: 'dates', kind: 'core', ask: 'which day you want to leave' },
    { key: 'times', kind: 'shape', ask: 'any time you need to leave or land by', assume: 'any time inside normal hours' },
    { key: 'return', kind: 'shape', ask: 'whether you need a return flight and when', assume: 'one-way' },
    { key: 'stops', kind: 'shape', ask: 'whether it has to be nonstop', assume: 'nonstop first, with stops where they save real money' },
    { key: 'flexible', kind: 'shape', ask: 'whether your dates can move a day or two', assume: 'the dates as given' },
    { key: 'travellers', kind: 'default', assume: 'one adult (a baby rides on a lap)' },
    { key: 'cabin', kind: 'default', assume: 'economy' },
];
const keys = details.map((detail) => detail.key);

// Where to look for each detail, named outright: dev runs (2026-10-15) skipped "fill it from memory" until the preference lines were printed here, and asked about times until a meeting they must reach was named as settling them.
const template = `Fill this from what you already know, then run this again with it on stdin. Check all three before leaving a detail open:
- their messages in this chat, earlier ones too: a meeting they mentioned, why they're going, who's coming;
- their travel preferences, listed below from /memory/knowledge/preferences: home airport, early flights or red-eyes, layovers, airlines;
- their calendar on the travel days, when it's connected: \`tools google-calendar search --start-date YYYY-MM-DD --end-date YYYY-MM-DD\`, for an event at the destination or one at home they must be back for.
{
  "words": "<their messages about this trip, word for word, oldest first, earlier ones included>",
  "urgent": <true when they're leaving within hours, stranded or in a rush>,
  "searchNow": <true only when they said to skip questions: "just search", "whatever, show me">,
  "asked": <true when they've already answered your question about this trip>,
  "known": {"<detail>": {"value": "<what it is>", "said": "<the words that settle it: theirs, a preference line or a calendar event>"}}
}
What settles each detail:
- from, to: the places they named; from can be the home airport in their preferences.
- dates: the day they named. "next Friday" is the nearest Friday; a date already past isn't settled ("Want me to look at today instead?").
- times: a time they gave ("after work", "land by 6"), or one they must be somewhere: a 2pm meeting there settles "land by about noon". A preference against early flights or red-eyes settles that end.
- return: a return day they gave, "one-way", or a calendar event back home.
- stops: "nonstop" or "stops are fine" from them.
- flexible: whether the dates can move, from them.
- travellers, cabin: who's going and the cabin, when they said; otherwise one adult in economy.
A guess, a default or what most people want isn't settled: leave that detail out.`;

// Every preferences file under dir, with its text, excluding trusted-people.
function preferenceFiles(dir) {
    if (!existsSync(dir)) return [];
    return readdirSync(dir).map((name) => path.join(dir, name)).flatMap((file) => (statSync(file).isDirectory() ? (path.basename(file) === 'trusted-people' ? [] : preferenceFiles(file)) : file.endsWith('.md') ? [{ file, text: readFileSync(file, 'utf8') }] : []));
}

// The preference lines about flying, the flights skill's own memory grep, printed with the sheet so the agent fills it from memory it may not have read.
const travelWords = /flight|flies|fly|airline|airport|nonstop|non-stop|layover|connecting|red-?eye|frequent flyer|loyalty|status|mileage|miles|points|cabin|economy|business class|first class|premium|seat|bag|morning|evening|night|early|late/i;
function travelLines(files) {
    return files.flatMap(({ file, text }) => text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n').filter((line) => travelWords.test(line)).map((line) => `${path.basename(file)}: ${line.trim()}`));
}

// The sheet as given, or why it can't be read.
function readSheet(input) {
    let sheet;
    try {
        sheet = JSON.parse(input);
    } catch (error) {
        throw new Error(`the sheet on stdin is not JSON: ${error.message}\n\n${template}`);
    }
    if (typeof sheet?.words !== 'string' || !sheet.words.trim()) throw new Error(`the sheet needs "words", the user's messages about this trip word for word\n\n${template}`);
    const unknown = Object.keys(sheet.known ?? {}).filter((key) => !keys.includes(key));
    if (unknown.length) throw new Error(`"known" takes only ${keys.join(', ')}, not ${unknown.join(', ')}`);
    return sheet;
}

// The question about what the sheet leaves open, or the brief to delegate. A detail is settled by a value with the words that settle it. Core details are always asked when open; shaping ones only before the user's first answer, and never when the trip is urgent or they said to search now: an agent that asked again what an answer left open (dev, 2026-10-15) got no reply and sent no cards.
function decide(sheet) {
    const settled = new Map(Object.entries(sheet.known ?? {}).filter(([, claim]) => String(claim?.value ?? '').trim() && String(claim?.said ?? '').trim()));
    const open = details.filter((detail) => !settled.has(detail.key));
    const asking = open.filter((detail) => detail.kind === 'core' || (detail.kind === 'shape' && !sheet.urgent && !sheet.searchNow && !sheet.asked));
    if (asking.length) return [`Ask: Before I search, can you tell me ${andList(asking.map((detail) => detail.ask))}?`, 'Next: reply with the Ask line now, in the language the user writes in, and delegate nothing yet. When they answer, run this again with their answer added to "words" and "asked": true.'].join('\n');
    const known = details.filter((detail) => settled.has(detail.key)).map((detail) => `${detail.key} ${settled.get(detail.key).value} ("${settled.get(detail.key).said}")`);
    const assumed = open.filter((detail) => detail.assume).map((detail) => `${detail.key}: ${detail.assume}`);
    const brief = [`Flight search. The user's words: "${sheet.words.trim()}"`, known.length && `Settled: ${known.join('; ')}.`, assumed.length && `Assumed until they say otherwise: ${assumed.join('; ')}.`, sheet.urgent && "It's urgent: search now."].filter(Boolean).join('\n');
    return [`Brief:\n${brief}`, 'Next: `tasks delegate` the search now with the Brief as its task, without asking the user anything first.'].join('\n');
}

function main() {
    const argv = process.argv.slice(2);
    const memoryAt = argv.indexOf('--memory');
    const memoryDir = memoryAt >= 0 ? argv[memoryAt + 1] : '/memory/knowledge/preferences';
    const input = process.stdin.isTTY ? '' : readFileSync(0, 'utf8');
    if (input.trim()) {
        console.log(decide(readSheet(input)));
        return;
    }
    const lines = travelLines(preferenceFiles(memoryDir));
    console.log([template, '', lines.length ? `What their preferences say about flying:\n${lines.join('\n')}` : 'Their preferences say nothing about flying.'].join('\n'));
}

try {
    main();
} catch (error) {
    console.error(error.message);
    process.exit(2);
}
