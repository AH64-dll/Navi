import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cancellationDeadline, cancellationIssue, compareAmounts } from './cancellation.mjs';
import { askHost, hostCall, hostFrom, nextHost } from './host.mjs';

const usage = `Usage:
  research.mjs search --body '<tools hotels search body>' [--near "<address or place>" [--radius <km>]] [--rank price|review|distance] [--hotels 8] [--per-hotel 4] [--refundable] [--max-total <stay total>] [--out /tmp/hotel-research]
  research.mjs quote <rate ID>... [--out /tmp/hotel-research] [--archive /downloads/hotel-research.tgz]
search runs one hotel search (geocoding --near into the body's location within --radius, default 5 km), reads rates for the top --hotels properties in parallel and lists their rate options.
quote quotes the chosen rates in parallel and archives the complete quotes with candidates.json, the option-to-source mapping.
Every complete response is saved in --out, named by source ID and observation time. Refund columns screen the source's own tiers; they are unverified until verification.`;
// The tools CLI's exit status for a call its help gate held back (EXIT_GATE_BLOCKED in sandbox-runtime/src/tools/mod.rs).
const exitGateBlocked = 3;
const helpActions = ['maps.geocode', 'hotels.search', 'hotels.rates', 'hotels.quote'];
// At most this many provider reads in flight, keeping one search within the provider limits the skill asks for.
const concurrency = 5;

function parseArgs(argv) {
    const [command, ...rest] = argv;
    if (command !== 'search' && command !== 'quote') throw new Error(usage);
    const args = { command, out: '/tmp/hotel-research', archive: '/downloads/hotel-research.tgz', rank: 'price', hotels: 8, perHotel: 4, refundable: false, rateIds: [] };
    for (let i = 0; i < rest.length; i++) {
        const value = () => {
            if (i + 1 >= rest.length) throw new Error(`${rest[i]} needs a value. ${usage}`);
            return rest[++i];
        };
        const count = () => {
            const n = Number(value());
            if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${rest[i - 1]} must be a positive whole number`);
            return n;
        };
        if (rest[i] === '--body') args.body = JSON.parse(value());
        else if (rest[i] === '--near') args.near = value();
        else if (rest[i] === '--radius') args.radius = count();
        else if (rest[i] === '--rank') args.rank = value();
        else if (rest[i] === '--hotels') args.hotels = count();
        else if (rest[i] === '--per-hotel') args.perHotel = count();
        else if (rest[i] === '--refundable') args.refundable = true;
        else if (rest[i] === '--max-total') args.maxTotal = value();
        else if (rest[i] === '--out') args.out = value();
        else if (rest[i] === '--archive') args.archive = value();
        else if (command === 'quote' && /^rat_\w+$/.test(rest[i])) args.rateIds.push(rest[i]);
        else throw new Error(`Unexpected argument ${rest[i]}. ${usage}`);
    }
    if (command === 'search') {
        if (!args.body || typeof args.body !== 'object' || Array.isArray(args.body)) throw new Error('search needs --body, the tools hotels search body');
        if (!['price', 'review', 'distance'].includes(args.rank)) throw new Error('--rank must be price, review or distance');
        if (args.maxTotal !== undefined && !/^\d+(?:\.\d+)?$/.test(args.maxTotal)) throw new Error('--max-total must be an amount such as 150 or 150.00');
        if (!args.near && !args.body.location && !args.body.accommodation) throw new Error('search needs --near or a location in --body');
        if (args.radius !== undefined && !args.near) throw new Error('--radius applies to --near; put the radius in the body\'s location otherwise');
    }
    if (command === 'quote' && args.rateIds.length === 0) throw new Error('quote needs at least one rate ID from search');
    if (!process.env.TZ) throw new Error('TZ must contain the user’s IANA timezone');
    return args;
}

// Run by the server tool (tools hotels research), every call goes through it.
let host;

// Each tools command this script runs, as the server tool's call of the same tool.
const hostCalls = {
    'maps geocode': (args) => ['maps_geocode', { address: args[3] }],
    'hotels search': (args) => ['hotel_search', { body: JSON.parse(args[3]) }],
    'hotels rates': (args) => ['hotel_rates', { id: args[3] }],
    'hotels quote': (args) => ['hotel_quote', { id: args[3] }],
};

function tools(args) {
    if (host) return hostCall(host, ...hostCalls[args.slice(0, 2).join(' ')](args));
    return new Promise((resolve, reject) => {
        const child = spawn('tools', [...args, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
        const out = [], err = [];
        child.stdout.on('data', chunk => out.push(chunk));
        child.stderr.on('data', chunk => err.push(chunk));
        child.on('error', reject);
        child.on('close', status => {
            const stdout = Buffer.concat(out);
            if (status === exitGateBlocked) return reject(Object.assign(new Error(`tools ${args.slice(0, 2).join(' ')} needs its help read first`), { gated: true }));
            if (status !== 0) return reject(new Error([stdout.toString('utf8'), Buffer.concat(err).toString('utf8')].map(text => text.trim()).filter(Boolean).join('\n') || `tools ${args.slice(0, 2).join(' ')} exited ${status}`));
            resolve({ bytes: stdout, data: JSON.parse(stdout.toString('utf8')) });
        });
    });
}

// Settles every read so one failed hotel doesn't hide the rest, except a help-gate block, which stops the whole command. Under the server tool, every read it hasn't made yet is collected before the round asks for them.
async function pooled(items, run) {
    const results = new Array(items.length);
    let next = 0, gated, needsHost;
    const worker = async () => {
        while (next < items.length && !gated) {
            const i = next++;
            try {
                results[i] = { status: 'fulfilled', value: await run(items[i]) };
            } catch (reason) {
                results[i] = { status: 'rejected', reason };
                if (reason.gated) gated = reason;
                if (reason.needsHost) needsHost = reason;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    if (gated) throw gated;
    if (needsHost) throw needsHost;
    return results;
}

function save(out, id, observedAt, bytes) {
    const name = `${id}-${observedAt.replace(/[^0-9TZ]/g, '')}.json`;
    writeFileSync(join(out, name), bytes);
    return name;
}

const firstLine = error => error.message.split('\n')[0];

const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: process.env.TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

// Screens the source's own tiers against the total the user would pay; the verifier owns the refund conclusion.
function refundScreen(timeline, total, currency, now) {
    if (timeline == null) return { full: false, label: 'refund terms not stated' };
    if (cancellationIssue(timeline)) return { full: false, label: 'conflicting refund tiers' };
    if (timeline.length === 0) return { full: false, label: 'no refund tier listed' };
    const open = timeline.filter(tier => cancellationDeadline(tier.before) > now && tier.currency === currency);
    const full = open.filter(tier => compareAmounts(tier.refund_amount, total) >= 0).map(tier => cancellationDeadline(tier.before));
    if (full.length > 0) return { full: true, label: `full refund until ${dateFormat.format(Math.max(...full))}` };
    return { full: false, label: open.some(tier => compareAmounts(tier.refund_amount, '0') > 0) ? 'partial refund only' : 'no refund left' };
}

function money(amount, currency) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(amount)) + (currency === 'USD' ? '' : ` ${currency}`);
}

function distanceKm(from, to) {
    const rad = degrees => degrees * Math.PI / 180;
    const a = Math.sin(rad(to.latitude - from.latitude) / 2) ** 2 + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(rad(to.longitude - from.longitude) / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(a));
}

const payment = { full_prepayment: 'pay now', deposit: 'deposit', payment_guarantee: 'pay at hotel' };

// One rate's terms; a quote passes its own authoritative total and due-at-hotel amount instead of the rate's.
function terms(rate, priced, now) {
    const due = priced.due_at_accommodation_amount && compareAmounts(priced.due_at_accommodation_amount, '0') > 0 ? ` + ${money(priced.due_at_accommodation_amount, priced.due_at_accommodation_currency)} at hotel` : '';
    return `${money(priced.total_amount, priced.total_currency)}${due} · ${rate.room_name.trim()} · ${rate.board_type} · ${payment[rate.payment_interpretation.requirement]} · ${refundScreen(rate.cancellation_timeline, priced.total_amount, priced.total_currency, now).label}`;
}

function hotelLine(n, result, km) {
    const { accommodation } = result;
    const stars = accommodation.rating ? ` ${accommodation.rating}★` : '';
    const reviews = accommodation.review_score ? ` ${accommodation.review_score}/10${accommodation.review_count ? ` (${accommodation.review_count} reviews)` : ''}` : '';
    return `${n}. ${accommodation.name}${stars}${reviews}${km === undefined ? '' : ` · ${km.toFixed(1)} km`} · ${result.id}`;
}

async function search(args) {
    const body = structuredClone(args.body);
    if (args.near) {
        const { data } = await tools(['maps', 'geocode', '--address', args.near]);
        const location = data.results?.[0]?.location;
        if (!location) throw new Error(`No coordinates found for ${args.near}; pass a more specific --near`);
        body.location = { geographic_coordinates: { latitude: location.lat, longitude: location.lng }, radius: args.radius ?? 5 };
    }
    if (args.refundable) body.free_cancellation_only = true;
    const center = body.location?.geographic_coordinates;
    const found = await tools(['hotels', 'search', '--body', JSON.stringify(body)]);
    save(args.out, 'search', found.data.created_at, found.bytes);
    const results = found.data.results.map(result => ({ result, km: center && distanceKm(center, result.accommodation.location.geographic_coordinates) }));
    const order = {
        price: (a, b) => compareAmounts(a.result.cheapest_rate_total_amount, b.result.cheapest_rate_total_amount),
        review: (a, b) => (b.result.accommodation.review_score ?? -1) - (a.result.accommodation.review_score ?? -1),
        distance: (a, b) => (a.km ?? Infinity) - (b.km ?? Infinity),
    }[args.rank];
    const withinBudget = amount => args.maxTotal === undefined || compareAmounts(amount, args.maxTotal) <= 0;
    const ranked = results.filter(({ result }) => withinBudget(result.cheapest_rate_total_amount)).sort(order).slice(0, args.hotels);
    const now = Date.now();
    const rated = await pooled(ranked, async ({ result }) => {
        const rates = await tools(['hotels', 'rates', '--id', result.id]);
        save(args.out, result.id, rates.data.observed_at, rates.bytes);
        return rates.data;
    });
    const lines = [`${found.data.results.length} hotels found; rates for the top ${ranked.length} by ${args.rank}${args.maxTotal === undefined ? '' : ` at or under ${args.maxTotal}`}${args.refundable ? ', full-refund rates only' : ''}:`];
    ranked.forEach(({ result, km }, i) => {
        lines.push(hotelLine(i + 1, result, km));
        const outcome = rated[i];
        if (outcome.status === 'rejected') return lines.push(`   rates failed: ${firstLine(outcome.reason)}`);
        const options = outcome.value.rate_options
            .filter(rate => withinBudget(rate.total_amount))
            .filter(rate => !args.refundable || refundScreen(rate.cancellation_timeline, rate.total_amount, rate.total_currency, now).full)
            .sort((a, b) => compareAmounts(a.total_amount, b.total_amount));
        if (options.length === 0) return lines.push('   no rate matches');
        for (const rate of options.slice(0, args.perHotel)) lines.push(`   ${rate.id} · ${terms(rate, rate, now)}`);
        if (options.length > args.perHotel) lines.push(`   ${options.length - args.perHotel} more matching rates in the saved response`);
    });
    lines.push(host ? `Complete responses are in ${args.out}.` : `Complete responses are in ${args.out}. Next: pick the rates worth comparing and run research.mjs quote with their IDs.`);
    nextHost(host, 'searched');
    return lines.join('\n');
}

async function quote(args) {
    const now = Date.now();
    const quoted = await pooled(args.rateIds, async rateId => {
        const result = await tools(['hotels', 'quote', '--id', rateId]);
        return { quote: result.data.quote, file: save(args.out, result.data.quote.id, result.data.quote.observed_at, result.bytes) };
    });
    const candidates = [];
    const lines = [];
    quoted.forEach((outcome, i) => {
        if (outcome.status === 'rejected') return lines.push(`${args.rateIds[i]}  quote failed: ${firstLine(outcome.reason)}`);
        const { quote: current, file } = outcome.value;
        const option = candidates.length + 1;
        candidates.push({ option, hotel: current.accommodation.name, room: current.selected_rate.room_name, rate_id: args.rateIds[i], quote_id: current.id, source: file });
        lines.push(`${option}. ${current.accommodation.name} · ${terms(current.selected_rate, current, now)} · ${current.id}`);
    });
    if (candidates.length === 0) throw new Error(`no rate could be quoted, so nothing was archived:\n${lines.join('\n')}`);
    writeFileSync(join(args.out, 'candidates.json'), JSON.stringify(candidates, null, 2) + '\n');
    mkdirSync(dirname(args.archive), { recursive: true });
    const tar = spawnSync('tar', ['-czf', args.archive, '-C', args.out, 'candidates.json', ...candidates.map(candidate => candidate.source)], { encoding: 'utf8' });
    if (tar.status !== 0) throw new Error(`Archiving failed: ${tar.stderr.trim()}`);
    nextHost(host, 'quoted');
    lines.push(`Archived ${candidates.length} complete quotes and candidates.json in ${args.archive}. These candidates are unverified: report them with that archive.`);
    return lines.join('\n');
}

async function main() {
    const argv = process.argv.slice(2);
    if (argv.length === 0 || argv.some(arg => arg === '--help' || arg === '-h')) {
        console.log(usage);
        return;
    }
    let args;
    try {
        host = hostFrom(argv);
        args = parseArgs(argv);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 2;
        return;
    }
    mkdirSync(args.out, { recursive: true });
    try {
        console.log(await (args.command === 'search' ? search(args) : quote(args)));
    } catch (error) {
        if (error.needsHost) askHost(host);
        if (error.gated) {
            const help = spawnSync('tools', ['help', ...helpActions], { encoding: 'utf8' });
            console.log([help.stdout.trim(), `Not run yet: these tools commands run only once their help has been read in an earlier step; it is printed above, so run the same command again.`].join('\n'));
            process.exitCode = exitGateBlocked;
            return;
        }
        console.log(`Research failed: ${error.message}`);
        process.exitCode = 1;
    }
}

await main();
