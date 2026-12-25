// One price watch check: compares the flight Google Flights shows today with the price the user last heard and, only for a drop worth telling them, checks once whether Duffel sells the same flights at or below it, draws the card they book from and writes the alert. Duffel counts every search against the bookings it makes and each user's searches are capped, so a check that finds no drop spends none.
// Usage: node /skills/platform/flights/price-watch.mjs --passengers '[{"type":"adult"}]' --cabin economy [--was '412 USD'] [--under '350 USD'] [--cheapest] <<'EOF'
//        {"airline":"JetBlue","carrier":"B6","slices":[{"from":"San Francisco","to":"New York","legs":[{"flight":"B6 1623","from":"SFO","departs":"2026-11-12T08:05","to":"JFK","arrives":"2026-11-12T16:40"}]}],"fare":"Blue Basic","bags":"Carry-on only","total":"356","currency":"USD"}
//        EOF
// stdin is the watched flight as Google Flights shows it today, or with --cheapest the cheapest that fits: the airline and its 2-character code, one slice per direction or leg, each with the places as people say them and one leg per flight (its flight, its airports' IATA codes and local departure and arrival as YYYY-MM-DDTHH:MM), then the fare and bags when the page names them, and the total for everyone with its currency.
// --passengers and --cabin are the watch's travellers and cabin, as tools flights search takes them. --was is the price the user last heard for this watch, which its schedule's prompt carries; leave it out on the watch's first check, which says what it starts from. --under is the price they asked to hear about, when they gave one.
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askHost, hostFrom, hostResults, nextHost } from './host.mjs';
import { browserSearch, checkedCardOption, isRoundTripOption } from './browser-options.mjs';
import { picksFrom, planCards } from './cards.mjs';
import { renderCards, saveCards } from './render-cards.mjs';
import { andList, exitIfGateBlocked, loadSearch, money, monthDay, searchPlaces, spokenTime } from './search.mjs';

const usage = "Usage: price-watch.mjs --passengers '<travellers as tools flights search takes them>' --cabin <economy|premium_economy|business|first> [--was '<amount> <currency>'] [--under '<amount> <currency>'] [--cheapest], with the flight on stdin as the usage line in price-watch.mjs gives it";
// A drop worth telling the user: at least this share of the price they last heard, so the few dollars fares move from day to day never reach them.
const dropShare = 0.05;
// Google Flights is where every check reads the price.
const site = 'Google Flights';
const cabins = ['economy', 'premium_economy', 'business', 'first'];

// An amount in hundredths, compared as whole numbers.
const cents = (amount) => Math.round(Number(amount) * 100);
const hasCents = (amount) => !/^\d+(\.0+)?$/.test(String(amount));
const shown = (amount, currency) => money(amount, currency, hasCents(amount));

// '412 USD', a price with its currency, as --was and --under take it.
function price(value, flag) {
    const match = /^(\d+(?:\.\d+)?) ([A-Z]{3})$/.exec(String(value).trim());
    if (!match) throw new Error(`${flag} takes an amount and its currency, such as '412 USD', not "${value}"`);
    return { amount: match[1], currency: match[2] };
}

function parseArgs(argv) {
    const args = { dir: '/tmp', outDir: '/downloads/flights', cheapest: false };
    for (let i = 0; i < argv.length; i++) {
        const value = () => {
            if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value. ${usage}`);
            return argv[++i];
        };
        if (argv[i] === '--passengers') args.passengers = travellers(value());
        else if (argv[i] === '--cabin') args.cabin = value();
        else if (argv[i] === '--was') args.was = price(value(), '--was');
        else if (argv[i] === '--under') args.under = price(value(), '--under');
        else if (argv[i] === '--cheapest') args.cheapest = true;
        else if (argv[i] === '--dir') args.dir = value();
        else if (argv[i] === '--out-dir') args.outDir = value();
        else throw new Error(`unknown argument ${argv[i]}. ${usage}`);
    }
    if (!args.passengers || !cabins.includes(args.cabin)) throw new Error(usage);
    return args;
}

// The watch's travellers as tools flights search takes them: {"type": "adult"}, or a child's or infant's {"age": 8}, at most 9 in one booking.
function travellers(value) {
    let passengers;
    try {
        passengers = JSON.parse(value);
    } catch {
        throw new Error(`--passengers is not JSON: ${value}`);
    }
    const valid = (passenger) => (passenger?.type === 'adult' && passenger.age === undefined) || (passenger?.type === undefined && Number.isInteger(passenger?.age) && passenger.age >= 0 && passenger.age < 18);
    if (!Array.isArray(passengers) || !passengers.length || passengers.length > 9 || !passengers.every(valid)) throw new Error('--passengers takes a JSON array of 1 to 9 travellers, each {"type": "adult"} or a child\'s or infant\'s {"age": 8}');
    return passengers;
}

// Whether the price is a drop to tell the user: under their own price when they gave one, the first time it gets there, and otherwise at least dropShare below the price they last heard. Without --was it is the watch's first check, which tells them only when the price is already under theirs.
export function dropVerdict(total, { was, under }) {
    const now = cents(total);
    const bar = under && cents(under.amount);
    if (!was) return { tell: Boolean(bar) && now <= bar };
    const enough = Math.floor(cents(was.amount) * (1 - dropShare));
    // Above their price, a drop to tell is their price itself until they've heard one under it.
    if (bar && now > bar) return { tell: false, needs: cents(was.amount) > bar ? bar : enough };
    if (bar && cents(was.amount) > bar) return { tell: true };
    return { tell: now <= enough, needs: enough };
}

// The one Duffel search for the flights that dropped: the same airports, days and travellers, each slice taking off at its first flight's minute, which tools flights search widens 30 minutes each way, and no more connections than the flights make. Fields as Duffel's create offer request reference gives them (https://duffel.com/docs/api/v2/offer-requests/create-offer-request).
function duffelBody(option, { passengers, cabin }) {
    const slices = option.slices.map((slice) => {
        const [first, last] = [slice.legs[0], slice.legs.at(-1)];
        const minute = first.departs.slice(11, 16);
        return { origin: first.from, destination: last.to, departure_date: first.departs.slice(0, 10), departure_time: { from: minute, to: minute } };
    });
    return { data: { slices, passengers, cabin_class: cabin, max_connections: Math.max(...option.slices.map((slice) => slice.legs.length - 1)) } };
}

// Whether a Duffel offer flies exactly the checked option's flights: the same flights in each slice, each by its airline code and number, as sold or as flown, on the same local day. The search's takeoff window finds them; the minute isn't compared, since an airline's schedule can move a flight's time without making it another flight.
function fliesOption(offer, option) {
    if (offer.slices.length !== option.slices.length) return false;
    return option.slices.every((slice, s) => {
        const segments = offer.slices[s].segments;
        return segments.length === slice.legs.length && slice.legs.every((leg, l) => {
            const segment = segments[l];
            const sold = segment.marketing_carrier.iata_code === leg.carrier && Number(segment.marketing_carrier_flight_number) === Number(leg.number);
            const flown = segment.operating_carrier?.iata_code === leg.carrier && Number(segment.operating_carrier_flight_number) === Number(leg.number);
            return (sold || flown) && segment.departing_at.slice(0, 10) === leg.departs.slice(0, 10);
        });
    });
}

// What the Duffel search says about the drop, from its offers alone: matched when its cheapest offer for these flights, in the drop's currency, costs no more than the drop at the precision the site printed it (a whole-dollar price compares Duffel's rounded to the dollar); pricier when it costs more; uncompared when Duffel prices them only in another currency; missing when no offer flies them.
export function duffelMatch(option, offers) {
    const flying = offers.filter((offer) => fliesOption(offer, option));
    if (!flying.length) return { outcome: 'missing' };
    const comparable = flying.filter((offer) => offer.total_currency === option.currency);
    const byPrice = (a, b) => cents(a.total_amount) - cents(b.total_amount) || a.id.localeCompare(b.id);
    if (!comparable.length) return { outcome: 'uncompared', offer: flying.toSorted(byPrice)[0] };
    const offer = comparable.toSorted(byPrice)[0];
    const atPrecision = hasCents(option.total) ? cents(offer.total_amount) : Math.round(Number(offer.total_amount)) * 100;
    return { outcome: atPrecision <= cents(option.total) ? 'matched' : 'pricier', offer };
}

// The note for the parent, which also records how the alert went: FlightHelpers.CardsSent reads the word after "Duffel" (server/agent/tools/integrations/duffel/cards.go).
function matchNote({ outcome, offer }, option) {
    const fare = offer && money(offer.total_amount, offer.total_currency, true);
    if (outcome === 'matched') return `Price watch alert: Duffel matched: it sells these flights for ${fare}, at or below the drop, so the card is its offer, and a yes books it as a pick from these cards.`;
    const why = { pricier: `its lowest fare for these flights is ${fare}, above the drop`, uncompared: `it prices these flights in ${offer?.total_currency}, not ${option.currency}`, missing: "it doesn't sell these flights", unchecked: "its search didn't run" }[outcome];
    return `Price watch alert: Duffel ${outcome}: ${why}, so the card is Google Flights' option, and a yes books it on the airline's site.`;
}

const day = (iso) => monthDay(iso.slice(0, 10));
const possessive = (name) => (name.endsWith('s') ? `${name}'` : `${name}'s`);
const legsWord = (slice) => (slice.legs.length === 1 ? 'nonstop' : `flight with ${slice.legs.length === 2 ? 'one stop' : `${slice.legs.length - 1} stops`}`);

// The trip as the user says it: "to New York on Nov 12", "to New York, Nov 12 to 19", "to Paris on Nov 12 and Rome on Nov 15".
function tripWords(option) {
    const [out, back] = option.slices;
    if (isRoundTripOption(option)) return `to ${out.to}, ${day(out.legs[0].departs)} to ${day(back.legs[0].departs)}`;
    return `to ${andList(option.slices.map((slice) => `${slice.to} on ${day(slice.legs[0].departs)}`))}`;
}

// The watched flights as the user says them: "JetBlue's nonstop to New York on Nov 12", "JetBlue's round trip to New York, Nov 12 to 19".
function flightWords(option) {
    const kind = option.slices.length === 1 ? legsWord(option.slices[0]) : isRoundTripOption(option) ? 'round trip' : 'flights';
    return `${possessive(option.airline)} ${kind} ${tripWords(option)}`;
}

// The cheapest flight as one clause: "JetBlue's nonstop at 8:05am".
const cheapestWords = (option) => `${possessive(option.airline)} ${option.slices.length === 1 ? legsWord(option.slices[0]) : 'flights'} at ${spokenTime(option.slices[0].legs[0].departs)}`;

// The alert's facts, in the figures the checks printed: what dropped, from what to what, and Duffel's price when its card shows another figure (the price a yes books at, for a user who books here). Main writes the message from them.
function alertFacts(option, { was, under, cheapest }, card) {
    const now = shown(option.total, option.currency);
    const cardPrice = card && cents(card.offer.total_amount) !== cents(option.total) && money(card.offer.total_amount, card.offer.total_currency, true);
    return [
        cheapest ? `Watched: the cheapest flight ${tripWords(option)}, now ${cheapestWords(option)}` : `Watched: ${flightWords(option)}`,
        `Price: ${now} on ${site}${was ? `, down from ${shown(was.amount, was.currency)}` : ' today'}`,
        under && `Their price: under ${shown(under.amount, under.currency)}`,
        cardPrice && (card.native ? `Booking here: ${cardPrice}` : `On the card: ${cardPrice}`),
        'Message to write: send the card with what dropped, from what to what (or that it is under their price today), any other price the card shows, and one question: whether to book it.',
    ].filter(Boolean);
}

// The first check's facts, what the watch starts from.
function startFacts(option, { under, cheapest }) {
    return [
        cheapest ? `Watching: the cheapest flight ${tripWords(option)} on ${site}` : `Watching: ${flightWords(option)} on ${site}`,
        `Price today: ${shown(option.total, option.currency)}${cheapest ? `, ${cheapestWords(option)}` : ''}`,
        under && `Their price: under ${shown(under.amount, under.currency)}`,
        "Message to write: that you'll keep checking and tell them when it drops (under their price, when they gave one), and what it costs today.",
    ].filter(Boolean);
}

// The step that keeps the price the user now hears, with their own price, in the prompt the watch's schedule carries to its next check, which compares with them.
function scheduleStep(option, { under, cheapest }) {
    const flags = [`--was '${option.total} ${option.currency}'`, under && `--under '${under.amount} ${under.currency}'`, cheapest && '--cheapest'].filter(Boolean).join(' ');
    const prompt = `Price watch check, as the flights skill's Price watches says. The user last heard ${option.total} ${option.currency} on ${site}: pass ${flags}.`;
    return `set your watch schedule's prompt to the price the user now hears, so the next check compares with it: \`tools wake_schedule update --id <its id, from the wake or tools wake_schedule list> --prompt "${prompt}"\`.`;
}

// Runs the one Duffel search into its file: the search, or why it didn't run. Run by the server tool (--host), the tool makes the search: the first round asks for it and ends, and the next, which reaches here the same way from the same stdin, reads it.
function duffelSearch(body, file, host) {
    if (host) {
        const results = hostResults(host);
        if (!results) askHost(host, [{ id: 'duffel', tool: 'flight_search', arguments: { body, price_check: true }, save: file }]);
        const result = results.get('duffel');
        return result?.ok ? { search: loadSearch(file) } : { said: `tools flights search failed: ${result?.message ?? 'no result'}` };
    }
    const out = openSync(file, 'w');
    const searched = spawnSync('tools', ['flights', 'search', '--json', '--price-check', '--body', JSON.stringify(body)], { stdio: ['ignore', out, 'pipe'], encoding: 'utf8' });
    closeSync(out);
    exitIfGateBlocked(searched.status, 'tools flights search');
    if (searched.status !== 0) return { said: (searched.stderr || searched.error?.message || `tools flights search exited with ${searched.status}`).trim() };
    return { search: loadSearch(file) };
}

// The alert's card, as a new trip numbered from 1, so cards.json lists it as option 1: Duffel's offer when it matched, otherwise the option drawn as Google Flights shows it, its airports' time zones from the Duffel search when it ran.
function drawCard(args, option, match, duffel) {
    let source;
    if (match.outcome === 'matched') {
        source = { offer: match.offer, offerRequestId: duffel.search.offerRequestId, file: duffel.search.file };
    } else {
        const file = path.join(args.dir, 'watch-google-flights.json');
        const places = duffel.search && searchPlaces(duffel.search.file);
        const saved = browserSearch([option], { passengers: args.passengers, cabin: args.cabin, places, site });
        writeFileSync(file, JSON.stringify(saved));
        source = { offer: saved.structured.data.offers[0], file };
    }
    const loaded = picksFrom(new Map([[source.offer.id, source]]), { offers: [source.offer.id] }, 1);
    const cards = renderCards(loaded, planCards(loaded), args.outDir);
    return { file: saveCards(args.dir, cards, false), cards };
}

// The price the user now hears, for the server tool's schedule step.
const scheduleParams = (option, { under, cheapest }) => ({ total: String(option.total), currency: option.currency, ...(under ? { under: under.amount, under_currency: under.currency } : {}), cheapest: Boolean(cheapest) });

// The first check's report, which tells the user what the watch starts from.
function reportStart(args, option) {
    const now = shown(option.total, option.currency);
    const report = ['Price watch', ...startFacts(option, args), '', 'Notes for you:', `- Watching from ${now}: I keep checking ${site} until the trip and report only a drop worth telling the user.`].join('\n');
    nextHost(args.host, 'start', scheduleParams(option, args));
    console.log([`Watching from ${now} on ${site}.`, '', report, '', `Next: report this to your parent as printed, keeping internal notes separate. Then ${scheduleStep(option, args)}`].join('\n'));
}

// A check with nothing to tell, which the agent holds on.
function reportQuiet(args, option, needs) {
    nextHost(args.host, 'quiet');
    console.log([`No drop to tell: ${shown(option.total, option.currency)} on ${site} today; the user last heard ${shown(args.was.amount, args.was.currency)}, and a drop worth telling is ${money(needs / 100, option.currency, needs % 100 !== 0)} or less.`, 'Next: hold, sending your parent nothing; the next scheduled check runs this again.'].join('\n'));
}

function check(args, option) {
    for (const [flag, price] of [['--was', args.was], ['--under', args.under]]) {
        if (price && price.currency !== option.currency) throw new Error(`${site} shows ${option.currency} today, but ${flag} is in ${price.currency}: set ${site}'s currency to ${price.currency} and read the price again`);
    }
    const verdict = dropVerdict(option.total, args);
    if (verdict.tell) reportAlert(args, option);
    else if (!args.was) reportStart(args, option);
    else reportQuiet(args, option, verdict.needs);
}

// A drop worth telling: the one Duffel search for its flights, the card a yes books from, and the alert with what to do next.
function reportAlert(args, option) {
    const now = shown(option.total, option.currency);
    const duffel = duffelSearch(duffelBody(option, args), path.join(args.dir, 'watch-duffel.json'), args.host);
    const match = duffel.search ? duffelMatch(option, duffel.search.offers) : { outcome: 'unchecked' };
    // Duffel's card, and whether a yes books it here, which the search's own text says (loadSearch's terms); others book it on the airline's site, at its price there.
    const card = match.outcome === 'matched' ? { offer: match.offer, native: duffel.search.terms.length > 0 } : undefined;
    const report = path.join(args.dir, 'watch-alert.txt');
    const reportText = ['Price watch alert', ...alertFacts(option, args, card), '', 'Notes for you:', `- ${matchNote(match, option)}`, `- I hold the card's files for the user's yes, and keep checking ${site} until the trip.`].join('\n');
    writeFileSync(report, `${reportText}\n`);
    const found = [`Dropped: ${now} on ${site}${args.was ? `, from ${shown(args.was.amount, args.was.currency)}` : ''}.`, duffel.said ? `Duffel search didn't run: ${duffel.said}` : `Duffel: ${match.outcome}${match.offer ? `, ${match.offer.id} at ${money(match.offer.total_amount, match.offer.total_currency, true)}` : ''}.`];
    const after = `Then ${scheduleStep(option, args)} A yes from the user books option 1 as the flights skill's Price watches says.`;
    let drawn, send, attachments = [];
    try {
        const { file, cards } = drawCard(args, option, match, duffel);
        drawn = `Card: ${cards.attachments} (option 1, listed in ${file}).`;
        attachments = cards.attachments.split(',');
        send = `send it with its card now: \`tools agent_message send --to <your parent's agent id> --attachments "${cards.attachments}" --message-stdin < ${report}\``;
    } catch (error) {
        drawn = `Not drawn: ${error.message}`;
        send = `send it without a card: \`tools agent_message send --to <your parent's agent id> --message-stdin < ${report}\``;
        // Under the server tool the alert still goes, without a card, as its next step says.
        if (!args.host) process.exitCode = 1;
    }
    nextHost(args.host, 'alert', { ...scheduleParams(option, args), attachments });
    console.log([...found, drawn, '', reportText, '', `Next: ${send}. ${after}`].join('\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        const argv = process.argv.slice(2);
        const host = hostFrom(argv);
        const args = { ...parseArgs(argv), host };
        let option;
        try {
            option = JSON.parse(readFileSync(0, 'utf8'));
        } catch {
            throw new Error(`stdin must be the flight as one JSON object. ${usage}`);
        }
        check(args, checkedCardOption(option));
    } catch (error) {
        console.error(error.message);
        process.exit(2);
    }
}
