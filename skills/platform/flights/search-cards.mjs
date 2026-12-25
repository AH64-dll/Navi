// Searches a trip, picks the options, renders their cards, writes the report that goes with them (the pick and why, for the parent to write the user's message from) and, given the parent's agent id, sends both, in one call, so a task agent sends cards without reading the rest of the flights skill first or spending a model turn between the cards and the send.
// Usage: node /skills/platform/flights/search-cards.mjs --body '<request body>' [--body '<the same trip on another date or from another airport>' ...] [--later '<what else the user asked about>'] [--price-first] [--ok '<odd hours the user said are fine>'] [--airline 'UA,AS'] [--not-via 'US,ORD'] [--refundable] [--after /tmp/cards*.json] [--send-to <parent's agent id>]
//        node /skills/platform/flights/search-cards.mjs --offers /tmp/offers.json[,more.json] [the same flags]
//        node /skills/platform/flights/search-cards.mjs --body '<request body>' --shortlist [the same flags], then --offers <the files it names> --choose off_1,off_2 [the same flags]: the options worth weighing, for the agent to choose the cards by the user's own words.
// Each --body is one search with only the user's own time windows; this adds the skill's normal hours. Up to searchSlots bodies are searched before the cards, and the report names --later and any bodies past them as not searched yet. --airline, --not-via and --refundable keep to what the user asked that a search body can't carry.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { askHost, hostFrom, hostResults, hostState, nextHost, thenHost } from './host.mjs';
import { clock, layovers, maxOptions, picksFrom, planCards, shownOptions } from './cards.mjs';
import { renderCards, saveCards } from './render-cards.mjs';
import { cardRows, chooseOffers, connectingPlaces, currencyOf, dayOf, exitIfGateBlocked, flagValues, loadSearch, loneMessageToWrite, loneReason, messagePicks, messageToWrite, money, normalHours, oddHourReasons, optionKey, optionNumbersLine, pickLine, readCardSet, shortlist, stopWords, takeoffDay, tripWords } from './search.mjs';

// Searches before the first cards, all at once: the sandbox's tools daemon runs four calls at a time (sandbox-runtime/src/tools/daemon/worker.rs), and a flexible Thanksgiving ask on staging (2026-10-06) ran 16 searches and sent no cards for ten minutes.
const searchSlots = 4;
const usage = `Usage: search-cards.mjs --body '<request body>' [--body '<another date or airport>' ...] [--later '<what else the user asked about>'] [--price-first] [--ok '<reason>,...'] [--airline '<airline codes>'] [--not-via '<country or airport codes>'] [--refundable] [--after <the trip's cards files>] [--send-to <your parent's agent id>], or --offers <search.json[,more.json]> in place of --body; --shortlist in place of --send-to prints the options worth weighing, and --choose <offer ids> with --offers draws the ones you chose; --ok takes ${oddHourReasons.join(', ')}`;
// What --send-to takes: an agent id, the only recipient tools agent_message send has for a task agent's parent.
const agentIdPattern = /^agent-[0-9A-HJKMNP-TV-Z]{26}$/;

function parseArgs(argv) {
    const args = { bodies: [], dir: '/tmp', outDir: '/downloads/flights', priceFirst: false, allowed: new Set(), asked: { airlines: new Set(), notVia: new Set(), refundable: false } };
    for (let i = 0; i < argv.length; i++) {
        const value = () => {
            if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value. ${usage}`);
            return argv[++i];
        };
        if (argv[i] === '--body') args.bodies.push(value());
        else if (argv[i] === '--offers') args.offers = value().split(',');
        else if (argv[i] === '--price-first') args.priceFirst = true;
        else if (argv[i] === '--ok') args.allowed = allowedHours(value());
        else if (argv[i] === '--later') args.later = value();
        else if (argv[i] === '--airline') args.asked.airlines = codes(value(), '--airline', /^[A-Z0-9]{2}$/, "IATA airline codes, such as 'UA' or 'BA,AA'");
        else if (argv[i] === '--not-via') args.asked.notVia = codes(value(), '--not-via', /^[A-Z]{2,3}$/, "two-letter country codes and three-letter airport codes, such as 'US' or 'ORD,MDW'");
        else if (argv[i] === '--refundable') args.asked.refundable = true;
        else if (argv[i] === '--shortlist') args.shortlist = true;
        else if (argv[i] === '--choose') {
            args.choose = [...new Set(value().split(',').map((id) => id.trim()).filter(Boolean))];
            if (!args.choose.length) throw new Error('--choose takes the offer ids you chose from the shortlist, comma-separated');
        }
        else if (argv[i] === '--send-to') {
            args.sendTo = value();
            if (!agentIdPattern.test(args.sendTo)) throw new Error(`--send-to takes your parent's agent id, such as agent-01M4AFFA28Y1XT2KQ9E9VW6N7M, not "${args.sendTo}"`);
        }
        else if (argv[i] === '--out-dir') args.outDir = value();
        else if (argv[i] === '--dir') args.dir = value();
        else if (argv[i] === '--after') {
            args.after = flagValues(argv.slice(i), '--after');
            i += args.after.length;
        }
        // The server tool's --refine: every cards file of the trip in --dir, as the shell expands /tmp/cards*.json.
        else if (argv[i] === '--after-trip') args.afterTrip = true;
        else throw new Error(`unknown argument ${argv[i]}. ${usage}`);
    }
    if (args.afterTrip) args.after = readdirSync(args.dir).filter((name) => /^cards(-\d+)?\.json$/.test(name)).toSorted().map((name) => path.join(args.dir, name));
    if (args.afterTrip && !args.after.length) throw new Error(`refine needs this trip's cards in ${args.dir}, and there are none: run it without refine for the trip's first cards`);
    if (!args.bodies.length === !args.offers) throw new Error(usage);
    if (args.shortlist && (args.choose || args.sendTo)) throw new Error('--shortlist prints the options to choose from and sends nothing: run it without --choose and --send-to, then run --offers with --choose and --send-to');
    if (args.choose && !args.offers) throw new Error('--choose takes offers from the searches a --shortlist run named: pass those files with --offers in place of --body');
    return args;
}

// A flag's comma-separated codes, upper-cased, each of the shape it takes.
function codes(value, flag, shape, takes) {
    const list = value.split(',').map((code) => code.trim().toUpperCase()).filter(Boolean);
    const wrong = list.find((code) => !shape.test(code));
    if (!list.length || wrong) throw new Error(`${flag} takes ${takes}, comma-separated${wrong ? `, not "${wrong}"` : ''}`);
    return new Set(list);
}

// --ok's odd hours, each one of the reasons the reader gives a flight outside normal hours.
function allowedHours(value) {
    const reasons = value.split(',').map((reason) => reason.trim());
    const unknown = reasons.find((reason) => !oddHourReasons.includes(reason));
    if (unknown) throw new Error(`--ok can't take "${unknown}": it takes reasons from ${oddHourReasons.join(', ')}, comma-separated`);
    return new Set(reasons);
}

// Options are weighed against each other slice by slice, so one run's searches are all one kind of trip.
const sameKindOfTrip = 'must be the same kind of trip: for a round trip, search each date and airport as a round trip (two slices), never as one-ways beside it.';

// One request per --body, each with the economy cabin unless it names one: Duffel passes the cabin to each airline, which its search guide says brings results faster.
function requests(bodies) {
    const parsed = bodies.map((body) => {
        let request;
        try {
            request = JSON.parse(body);
        } catch (error) {
            throw new Error(`--body is not JSON: ${error.message}`);
        }
        if (!Array.isArray(request?.data?.slices) || !request.data.slices.length || !Array.isArray(request.data.passengers)) throw new Error('--body needs {"data": {"slices": [...], "passengers": [...]}}, as tools flights search takes it');
        request.data.cabin_class ??= 'economy';
        return request;
    });
    if (new Set(parsed.map((request) => request.data.slices.length)).size > 1) throw new Error(`Every --body ${sameKindOfTrip}`);
    return parsed;
}

// The request with the flights skill's normal hours on every slice the user gave no time for, or undefined when every slice has the user's own.
function withNormalHours(request) {
    const open = (slice) => !slice.departure_time && !slice.arrival_time;
    if (!request.data.slices.some(open)) return undefined;
    const normal = structuredClone(request);
    for (const slice of normal.data.slices.filter(open)) Object.assign(slice, { departure_time: normalHours, arrival_time: normalHours });
    return normal;
}

// Files named past any this conversation already holds, so a refinement never overwrites the search an earlier card came from.
function nextNumber(dir, pattern) {
    const taken = readdirSync(dir).map((name) => name.match(pattern)?.[1]).filter(Boolean).map(Number);
    return Math.max(0, ...taken) + 1;
}

// Runs one tools flights search into its file, without holding tens of MB in memory.
function search(request, file) {
    const out = openSync(file, 'w');
    return new Promise((resolve) => {
        const child = spawn('tools', ['flights', 'search', '--json', '--body', JSON.stringify(request)], { stdio: ['ignore', out, 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('error', (error) => resolve({ file, status: 1, message: `tools flights search could not run: ${error.message}` }));
        child.on('close', (status) => {
            closeSync(out);
            resolve({ file, status, message: stderr.trim() });
        });
    });
}

// A refund with no fee, the only one the skill's words (search.mjs's refundRule.free, cards.mjs's policy) call refundable; a rule or fee the airline didn't give isn't one.
const freeRefund = (condition) => Boolean(condition?.allowed && condition.penalty_amount != null && !Number(condition.penalty_amount));

// Whether an offer keeps to what the user asked that a search body can't carry: sold by an airline they named, connecting in no country or airport they ruled out, and refundable when they asked for that.
function fitsAsked(offer, { airlines, notVia, refundable }) {
    if (airlines.size && !airlines.has(offer.owner.iata_code)) return false;
    if (refundable && !freeRefund(offer.conditions?.refund_before_departure)) return false;
    const ruledOut = (place) => [place.iata_code, place.iata_city_code, place.iata_country_code].some((code) => notVia.has(code));
    // Most runs rule out nowhere, so they skip walking every slice of thousands of offers.
    return !notVia.size || !offer.slices.some((slice) => connectingPlaces(slice).some(ruledOut));
}

// Where a search's user windows are kept beside its file, so a later --offers run of the same file keeps to them too.
const windowsFile = (file) => file.replace(/\.json$/, '.windows.json');

// A search this run made, with the user's windows, which it saves beside the search's file when there are some.
function searchedWithWindows(file, windows) {
    if (windows) writeFileSync(windowsFile(file), JSON.stringify(windows));
    return { ...loadSearch(file), windows };
}

// The user windows saved beside a search file, or undefined for a search without them or one the agent ran itself.
function savedWindows(file) {
    return existsSync(windowsFile(file)) ? JSON.parse(readFileSync(windowsFile(file), 'utf8')) : undefined;
}

// A window whose ends are one time, as agents give a flight they're finding again, which tools flights search widens 30 minutes each way within the day (server/agent/tools/integrations/duffel/search_request.go), so the cards keep to the window it searched.
function searchedWindow(window) {
    if (!window?.from || window.from !== window.to) return window;
    const [hours, minutes] = window.from.split(':').map(Number);
    const hhmm = (at) => `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
    return { from: hhmm(Math.max(hours * 60 + minutes - 30, 0)), to: hhmm(Math.min(hours * 60 + minutes + 30, 23 * 60 + 59)) };
}

// The time windows the user gave each slice of a --body, as searched, or undefined when they gave none.
function userWindows(request) {
    const windows = request.data.slices.map((slice) => ({ departure: searchedWindow(slice.departure_time), arrival: searchedWindow(slice.arrival_time) }));
    return windows.some((window) => window.departure || window.arrival) ? windows : undefined;
}

// Whether a local time's clock is inside a window the user gave.
const withinClock = (iso, window) => !window || ((!window.from || iso.slice(11, 16) >= window.from) && (!window.to || iso.slice(11, 16) <= window.to));
// Where a slice lands, by local time.
const landingOf = (offer, s) => offer.slices[s].segments.at(-1).arriving_at;
// A slice's arrival window and the day it takes off, which every search of the run with that window and day shares.
const landingKey = (offer, s, window) => `${s} ${takeoffDay(offer.slices[s])} ${window.from}-${window.to}`;

// The last day each arrival window counts on, by landingKey, across every search of the run: the day the slice takes off (or the day before, across the date line) when any offer the user would take lands inside the window by then, else the first later day one does, as overnight to Europe. A landing inside the clock on a later day misses the user's time, as a Saturday 9:50 AM landing did for "arrive by 3:30pm Friday" (prod, 2026-10-11); counting the run as one keeps one airport's search from settling on the next morning while another's flights land in time.
function landingCutoffs(searches, asked) {
    const landed = new Map();
    for (const search of searches.filter((search) => search.windows)) {
        const taken = search.offers.filter((offer) => fitsAsked(offer, asked) && offer.slices.every((slice, s) => withinClock(slice.segments[0].departing_at, search.windows[s].departure)));
        for (const offer of taken) {
            search.windows.forEach((window, s) => {
                if (!window.arrival || !withinClock(landingOf(offer, s), window.arrival)) return;
                const key = landingKey(offer, s, window.arrival);
                landed.set(key, [...(landed.get(key) ?? []), landingOf(offer, s).slice(0, 10)]);
            });
        }
    }
    return new Map([...landed].map(([key, days]) => {
        const takeoff = key.split(' ')[1];
        return [key, days.some((day) => day <= takeoff) ? takeoff : days.toSorted()[0]];
    }));
}

// Whether every slice takes off and lands, by the local clock as Duffel compares them, inside the windows the user gave it, landing by its window's last day. Duffel's test mode returns flights outside a search's windows (an 11:32 PM landing for "arrive before 2pm", dev 2026-10-07), so the cards never take its word for it.
function insideWindows(offer, windows, cutoffs) {
    return offer.slices.every((slice, s) => withinClock(slice.segments[0].departing_at, windows[s].departure) && (!windows[s].arrival || (withinClock(landingOf(offer, s), windows[s].arrival) && landingOf(offer, s).slice(0, 10) <= cutoffs.get(landingKey(offer, s, windows[s].arrival)))));
}

// The searches with only the offers that keep to what the user asked, the times they gave included, so the options chosen and every claim the cards' rows make count the same offers. Offers the trip's cards already show stay, since a refinement reads its earlier cards from them. A search the user asked nothing of stays as it is.
function keptToAsked(searches, asked, shownIds) {
    const constrained = asked.airlines.size || asked.notVia.size || asked.refundable;
    const cutoffs = landingCutoffs(searches, asked);
    const kept = (offer, windows) => shownIds.has(offer.id) || (fitsAsked(offer, asked) && (!windows || insideWindows(offer, windows, cutoffs)));
    return searches.map((search) => (!constrained && !search.windows ? search : { ...search, offers: search.offers.filter((offer) => kept(offer, search.windows)) }));
}

// What the user asked that no offer kept to, for the agent.
function askedWords({ airlines, notVia, refundable }) {
    return [airlines.size && `sold by ${[...airlines].join(' or ')}`, notVia.size && `connecting nowhere in ${[...notVia].join(', ')}`, refundable && 'listed as refundable with no fee'].filter(Boolean).join(', ');
}

// A search left for later, for the agent's notes.
function tripLabel(request) {
    const { slices, passengers } = request.data;
    return `${slices.map((slice) => `${slice.origin}-${slice.destination} ${slice.departure_date}`).join(', ')}, ${passengers.length} traveler${passengers.length > 1 ? 's' : ''}`;
}

// Each search of the first searchSlots bodies, by its trip: with the skill's normal hours where the user gave no time, beside the same trip with only the user's windows, for what normal hours cost, while slots last, most likely trip first. A trip without a slot left searches with only the user's windows, never normal hours alone: the cards keep to normal hours from each row's outside_hours either way, and a route most flights take overnight still finds them.
function searchPlan(args, trips) {
    const first = nextNumber(args.dir, /^search-(\d+)(?:-any)?\.json$/);
    let spare = searchSlots - trips.length;
    return trips.flatMap((request, trip) => {
        const [file, any] = [`search-${first + trip}.json`, `search-${first + trip}-any.json`].map((name) => path.join(args.dir, name));
        const normal = !args.priceFirst && withNormalHours(request);
        if (!normal) return [{ request, file, trip }];
        if (spare-- <= 0) return [{ request, file: any, trip }];
        return [{ request: normal, file, trip }, { request, file: any, trip }];
    });
}

// Searches the bodies, reading each search as it lands while the others still run. A trip whose every search failed is left for later with those past the slots, named for the parent's notes; what each failed search said is for this agent alone, since the parent can't take its next steps.
async function searchAll(args) {
    const all = requests(args.bodies);
    const now = all.slice(0, searchSlots);
    const searched = args.host ? hostSearches(args, now) : await Promise.all(searchPlan(args, now).map(({ request, file, trip }) => search(request, file).then((result) => ({ ...result, trip }))));
    const results = searched.map((result) => (result.status === 0 ? { ...result, search: searchedWithWindows(result.file, userWindows(now[result.trip])) } : result));
    results.forEach((result) => exitIfGateBlocked(result.status, 'tools flights search'));
    const found = results.filter((result) => result.status === 0);
    if (!found.length) {
        console.log(results[0].message || 'tools flights search failed without a message: search in the browser, as the flights skill\'s In the browser says.');
        process.exit(1);
    }
    const covered = new Set(found.map((result) => result.trip));
    const failures = results.filter((result) => result.status !== 0).map((result) => `A search of ${tripLabel(now[result.trip])} failed: ${result.message || 'no message'}`);
    return { searches: found.map((result) => result.search), later: all.slice(searchSlots).map(tripLabel), failed: now.filter((_, trip) => !covered.has(trip)).map(tripLabel), failures, trips: covered.size };
}

// The searches as the server tool ran them: the first round plans them, keeps the plan and asks for them; the next reads what each found. The plan is kept, not planned again, since the files it names now exist and would move the next free number on.
function hostSearches(args, now) {
    const results = hostResults(args.host);
    if (!results) {
        const plan = searchPlan(args, now);
        askHost(args.host, plan.map(({ request, file }, i) => ({ id: String(i), tool: 'flight_search', arguments: { body: request }, save: file })), plan.map(({ file, trip }) => ({ file, trip })));
    }
    return hostState(args.host).map(({ file, trip }, i) => {
        const result = results.get(String(i));
        // The CLI printed a failed call's text this way on stderr, which the search's message was.
        return result?.ok ? { file, trip, status: 0, message: '' } : { file, trip, status: 1, message: `tools flights search failed: ${result?.message ?? 'no result'}` };
    });
}

// Saved searches, as --offers names them, counting each trip they asked for once.
function savedSearches(files) {
    const searches = files.map((file) => ({ ...loadSearch(file), windows: savedWindows(file) }));
    if (new Set(searches.flatMap((search) => search.offers.map((offer) => offer.slices.length))).size > 1) throw new Error(`Every --offers file ${sameKindOfTrip}`);
    return { searches, later: [], failed: [], failures: [], trips: new Set(searches.map((search) => search.trip)).size };
}

// The trip so far: this run's searches with those its earlier cards came from, and the options those cards already show.
function tripSoFar(shownFiles, searches) {
    if (!shownFiles.length) return { searches, shown: new Set() };
    const earlier = readCardSet(shownFiles, searches);
    const offerById = new Map(earlier.searches.flatMap((search) => search.offers.map((offer) => [offer.id, offer])));
    return { searches: earlier.searches, shown: new Set(earlier.renders.flatMap((render) => render.options.map((entry) => optionKey(offerById.get(entry.id))))) };
}

// How many options one send's cards hold, at most 9.
const cardsLimit = (offers) => Math.min(maxOptions(offers[0].slices.length), 9);

// How many options a trip's cards show: 6, or up to 9 across several searched dates or airports, within what one send's cards hold.
function optionCount(offers, trips) {
    return Math.min(cardsLimit(offers), Math.max(6, 2 * trips));
}

// How many options a shortlist lists, best first.
const shortlistSize = 15;

// One option of the shortlist, for the agent to weigh against the user's words: each way's times, length, stops with each change of plane's wait as the cards word it, and why it's outside normal hours, then the price, bags and fare rules.
function shortlistLine(row, offer) {
    const slices = row.slices.map((slice, s) => `${slice.route} ${dayOf(slice)} ${clock(slice.depart_local, slice.depart_local)}-${clock(slice.arrive_local, slice.depart_local)}, ${slice.duration ?? 'length not given'}, ${stopWords(slice.stops)}${slice.stops ? ` (${layovers(offer.slices[s])})` : ''}${slice.outside_hours.length ? `, ${slice.outside_hours.join(', ')}` : ''}`);
    const bags = [...new Set(row.slices.map((slice) => slice.bags || 'none included'))].join(' / ');
    return `${row.id} ${row.airline}: ${slices.join('; ')}; ${money(row.price, currencyOf(row), true)}; bags ${bags}${[row.change, row.refund].filter(Boolean).map((rule) => `; ${rule}`).join('')}`;
}

// The shortlist and the step after it: the agent chooses the cards from it by what the user said, then draws them from the same searches, naming what wasn't searched as the report with the cards would.
function shortlistReport(args, rows, offers, { searches, later, failed, failures }) {
    const offerOf = (id) => offers.find((offer) => offer.id === id);
    const files = searches.map((search) => search.file).join(',');
    const unsearched = [...later, ...failed];
    return [
        `Shortlist from ${files}, best first as the cards' pick weighs price, stops, length, hours, waits, bags and fare rules; left out are the same airline's options at least 2 hours slower than one here and no better on the rest, and those past the first ${shortlistSize}:`,
        ...rows.map((row) => shortlistLine(row, offerOf(row.id))),
        ...unsearched.map((label) => `Search not run: ${label}.`),
        ...failures,
        `Next: choose the ones that fit what the user said and what you know of them, as the flights skill's Present options as cards step 1 says (one for a flight they named, up to ${cardsLimit(offers)}), and run \`${thisCommand(args)} --offers ${files} --choose <their offer ids, comma-separated>\` with this run's other flags and --send-to${unsearched.length ? ", and --later naming what wasn't searched yet as the user would" : ''}. It draws them as this trip's cards and writes the report.`,
    ].join('\n');
}

// The offers the agent chose from a shortlist: each one among these searches' offers that keep to what the user asked, each a different flight, none already on the trip's cards, and no more than one message's cards hold.
function chosenOffers(ids, offers, shown) {
    const byId = new Map(offers.map((offer) => [offer.id, offer]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) throw new Error(`--choose names ${missing.join(', ')}, not among these searches' offers that keep to what the user asked: choose from the shortlist of the same files and flags`);
    const keys = ids.map((id) => optionKey(byId.get(id)));
    if (new Set(keys).size < keys.length) throw new Error('--choose names one flight twice, as two fares or two airlines\' numbers for it: choose one offer per flight from the shortlist');
    const onCards = ids.filter((id, i) => shown.has(keys[i]));
    if (onCards.length) throw new Error(`--choose names ${onCards.join(', ')}, already on this trip's cards: choose options the user hasn't seen`);
    if (ids.length > cardsLimit(offers)) throw new Error(`--choose takes at most ${cardsLimit(offers)} options, as many as one send's cards hold`);
    return { ids };
}

// Renders the picked offers as this trip's cards, numbered on from first, and saves the cards file: cards.json for a new trip, whose earlier refinements it clears, or the next cards-<n>.json.
function render(args, searches, ids, first) {
    const wanted = new Set(ids);
    const sources = new Map(searches.flatMap((search) => search.offers.filter((offer) => wanted.has(offer.id)).map((offer) => [offer.id, { offer, offerRequestId: search.offerRequestId, file: search.file }])));
    const loaded = picksFrom(sources, { offers: ids }, first);
    const cards = renderCards(loaded, planCards(loaded), args.outDir);
    return { file: saveCards(args.dir, cards, Boolean(args.after)), cards };
}

// One line per option, for the agent: what it flies, its price and what it holds on the cards.
function optionLine(row) {
    const slices = row.slices.map((slice) => `${slice.route} ${dayOf(slice)} ${clock(slice.depart_local, slice.depart_local)}-${clock(slice.arrive_local, slice.depart_local)}, ${stopWords(slice.stops)}${slice.outside_hours.length ? ` (${slice.outside_hours.join(', ')})` : ''}`);
    return `#${row.option} ${row.airline}: ${slices.join('; ')}; ${money(row.price, currencyOf(row), true)}${row.facts.length ? `. ${row.facts.join('; ')}` : ''}`;
}

// The facts the parent writes the user's message with the cards from: the pick and why, or why a lone option, whose card has no number, is the one, and what the user asked about that wasn't searched yet. The cards show every option's times, stops, airports and price, so nothing else goes with them: no caveat and no second pick (a product decision, 2026-10-14).
function cardsFacts(newest, tripRows, { priceFirst, allowed, later, offerOf }) {
    const pick = newest.length === 1 ? `Why this one: ${loneReason(newest[0])}` : pickLine(messagePicks(newest, tripRows, { priceFirst, allowed, offerOf }));
    return [pick, later && `Not searched yet: ${later}`].filter(Boolean);
}

// How the agent runs this command again: the server tool for a run it started, else the script.
const thisCommand = (args) => (args.host ? 'tools flights search-cards' : 'node /skills/platform/flights/search-cards.mjs');

// The tools call that sends the report, on stdin, and its cards to the parent.
const sendArgs = (to, attachments) => ['agent_message', 'send', '--to', to, '--attachments', attachments, '--message-stdin'];

// That call as the agent runs it.
const sendCommand = ({ to, attachments, report }) => `tools ${sendArgs(to ?? "<your parent's agent id>", `"${attachments}"`).join(' ')}${report ? ` < ${report}` : ''}`;

// The step after this command: send the report, unless it still needs a line only the agent can write, or the user's details make a lone option's report the pick reply.
function nextStep(send) {
    const lone = send.loneWithBooking ? "If you already hold every traveler's details from earlier in this conversation, the report also does the pick reply's work, as the flights skill's Present options as cards says: add the pick reply's facts after the Why this one line, and change the Message to write line to give those facts too and ask only the decision still open. Otherwise: " : '';
    return `Next: ${lone}${sendStep(send)} Never hold the cards for a browser comparison; once they're sent, check Google Flights or the airline's site only for an airline the user asked for that isn't on them.`;
}

// How the report reaches the parent: as this run wrote it, or after the agent's own Pick or Not searched yet line.
function sendStep({ attachments, report, to, unnamedLater, chosen, lone }) {
    const unsearched = 'a "Not searched yet:" line after the Pick or Why this one line, naming the dates or airports the Search not run notes list, as the user said them';
    const sendEdited = `Send it with its cards now, before anything else and without opening the cards: \`${sendCommand({ to, attachments })}\` with the whole report on stdin in a quoted heredoc.`;
    if (chosen && !lone) return `You chose these options, so the Pick line names the score's pick among them: when the user's words make another of them the one, change the Pick line to that option, with why in their terms ("Pick: #3, lands before their 6pm dinner")${unnamedLater ? `, and add ${unsearched}` : ''}. ${sendEdited}`;
    if (unnamedLater) return `Add ${unsearched}. ${sendEdited}`;
    return `Send it now, before anything else and without opening the cards, which are drawn from the searches as listed above: \`${sendCommand({ to, attachments, report })}\`.`;
}

// Sends the report with its cards to the parent once, through the same tools agent_message send the agent would run, so no model turn sits between the cards and the parent. The parent is the only recipient the platform takes from a task agent.
function sendToParent({ to, attachments, report }) {
    const sent = spawnSync('tools', sendArgs(to, attachments), { input: readFileSync(report), encoding: 'utf8' });
    const said = [sent.stdout, sent.stderr].map((text) => (text ?? '').trim()).filter(Boolean).join('\n');
    return { ok: sent.status === 0, said: said || sent.error?.message || `tools agent_message send exited with ${sent.status}` };
}

// Prints what this run drew, then the step after it: sent to the parent when --send-to names it and the report is complete, else the step that sends it. What it drew is printed before the send, so a run cut short there still shows it. A failed send exits 1, so the agent sees it.
function deliver(printed, send, host) {
    if (!send.to || send.unnamedLater || send.loneWithBooking || send.chosen) {
        console.log([...printed, nextStep(send)].join('\n'));
        nextHost(host, 'send', sendParams(send));
        return;
    }
    console.log(printed.join('\n'));
    if (host) {
        // The server tool sends it once this script is done, and says how it went.
        thenHost(host, { id: 'send', tool: 'send_agent_message', arguments: { to: send.to, attachments: send.attachments.split(','), message: readFileSync(send.report, 'utf8').trim() } });
        nextHost(host, 'send', sendParams(send));
        return;
    }
    const sent = sendToParent(send);
    if (!sent.ok) {
        console.log(notSentLines(send, sent.said).join('\n'));
        process.exitCode = 1;
        return;
    }
    console.log(sentLines(sent.said).join('\n'));
}

// The send step, for the server tool to compose.
const sendParams = (send) => ({ attachments: send.attachments.split(','), chosen: send.chosen, lone: send.lone, unnamed_later: send.unnamedLater, lone_with_booking: send.loneWithBooking });

// What a send printed: sent, or not and the step that sends it.
const sentLines = (said) => [`Sent to your parent with its cards: ${said}`, "Next: hold until the user replies: the report is complete as sent, so send your parent nothing more about these cards. Check Google Flights or the airline's site only for an airline the user asked for that isn't on the cards."];
const notSentLines = (send, said) => [`Not sent: ${said}`, `Next: once what that says is fixed, send the report: \`${sendCommand(send)}\`, without opening the cards.`];

async function main() {
    const argv = process.argv.slice(2);
    const host = hostFrom(argv);
    const args = { ...parseArgs(argv), host };
    const shown = args.after ? shownOptions(args.after) : { last: 0, files: [] };
    const { asked } = args;
    const shownIds = new Set(shown.files.flatMap((file) => JSON.parse(readFileSync(file, 'utf8')).options.map((entry) => entry.id)));
    // Each search is read once and handed on, since one can be tens of MB.
    const searched = args.offers ? savedSearches(args.offers) : await searchAll(args);
    const found = searched.searches.flatMap((search) => search.offers);
    const files = searched.searches.map((search) => search.file).join(', ');
    if (!found.length) {
        nextHost(args.host, 'no_offers');
        console.log(`No offers in ${files}.\nNext: native search doesn't cover every airline or route, so search Google Flights in the browser, as the flights skill's In the browser says, before saying there are no flights.`);
        return;
    }
    const searches = keptToAsked(searched.searches, asked, shownIds);
    const offers = searches.flatMap((search) => search.offers);
    if (!offers.length) {
        const airlineMissing = asked.airlines.size && !found.some((offer) => asked.airlines.has(offer.owner.iata_code));
        const next = airlineMissing
            ? "native search doesn't sell every airline, so search the airline's site or Google Flights in the browser, as the flights skill's In the browser says, before saying it has no flights"
            : "report to your parent that no flight found fits that, and the one thing you'd relax to find some, for it to tell the user";
        const asks = [askedWords(asked), searched.searches.some((search) => search.windows) && 'inside the times asked for'].filter(Boolean).join(', ');
        nextHost(args.host, 'none_fit', { airline_missing: Boolean(airlineMissing) });
        console.log(`None of the ${found.length} offers in ${files} is ${asks}; no cards were drawn or sent.\nNext: ${next}.`);
        return;
    }
    const trip = tripSoFar(shown.files, searches);
    const earlier = trip.searches.filter((search) => !searches.includes(search)).flatMap((search) => search.offers);
    const searchOfOffer = new Map(searches.flatMap((search) => search.offers.map((offer) => [offer.id, search.trip])));
    const searchOf = (offer) => searchOfOffer.get(offer.id);
    const nothingNew = `Every option these searches found is already on this trip's cards, numbered up to #${shown.last}.\nNext: send no cards; report to your parent, for it to tell the user, that the search found nothing new beyond the options already sent.`;
    if (args.shortlist) {
        const listed = shortlist(offers, { size: shortlistSize, allowed: args.allowed, shown: trip.shown, earlier, searchOf });
        if (listed.length) nextHost(args.host, 'shortlist', { files: searched.searches.map((search) => search.file), cards_limit: cardsLimit(offers), unsearched: searched.later.length + searched.failed.length > 0 });
        else nextHost(args.host, 'nothing_new');
        console.log(listed.length ? shortlistReport(args, listed, offers, searched) : nothingNew);
        return;
    }
    const { ids } = args.choose ? chosenOffers(args.choose, offers, trip.shown) : chooseOffers(offers, { count: optionCount(offers, searched.trips), priceFirst: args.priceFirst, allowed: args.allowed, shown: trip.shown, earlier, searchOf });
    if (!ids.length) {
        nextHost(args.host, 'nothing_new');
        console.log(nothingNew);
        return;
    }
    const rendered = render(args, searches, ids, shown.last + 1);
    const cardSet = readCardSet([...shown.files, rendered.file], trip.searches);
    const rows = cardRows(cardSet, args.allowed);
    const newest = rows.filter((row) => cardSet.newest.options.some((entry) => entry.option === row.option));
    const numbers = rows.map((row) => row.option);
    // How a booking here is paid, from the searches' own text; none when the user doesn't book here, and the task agent books a pick on the airline's site.
    const terms = [...new Set(cardSet.searches.flatMap((search) => search.terms))];
    const held = `I hold the searches and cards files for the user's pick and the booking${terms.length ? '' : ", which I make on the airline's site with their card, a real booking"}.`;
    const notes = [held, ...[...searched.later, ...searched.failed].map((label) => `Search not run: ${label}.`), optionNumbersLine(Math.min(...numbers), Math.max(...numbers), `(${tripWords(cardSet)})`)];
    const report = path.join(args.dir, 'cards-message.txt');
    const offerOf = (id) => offers.find((offer) => offer.id === id);
    const reportText = ['Cards for the user', ...cardsFacts(newest, rows, { priceFirst: args.priceFirst, allowed: args.allowed, later: args.later, offerOf }), newest.length === 1 ? loneMessageToWrite : messageToWrite, '', 'Notes for you:', ...notes.map((note) => `- ${note}`)].join('\n');
    writeFileSync(report, `${reportText}\n`);
    const send = { attachments: rendered.cards.attachments, report, to: args.sendTo, unnamedLater: searched.failed.length > 0 || (searched.later.length > 0 && !args.later), lone: newest.length === 1, loneWithBooking: newest.length === 1 && terms.length > 0, chosen: Boolean(args.choose) };
    deliver([`Cards: ${send.attachments} (options ${newest[0].option}-${newest.at(-1).option}, listed in ${rendered.file})`, ...newest.map(optionLine), ...terms, '', reportText, '', ...searched.failures], send, args.host);
}

main().catch((error) => {
    console.error(error.message);
    process.exit(2);
});
