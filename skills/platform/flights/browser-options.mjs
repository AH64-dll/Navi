// Prints flights found in the browser as the numbered list the user reads, numbered on from the trip's cards, so an option number names one flight whichever list showed it: an agent once listed a site's flights as bullets after cards numbered 1 to 6.
// Usage: node /skills/platform/flights/browser-options.mjs --after /tmp/cards*.json <<'EOF'
//        [{"airline":"United","slices":[{"flights":"648","from":"San Francisco","departs":"2026-11-21T12:28","to":"Las Vegas","arrives":"2026-11-21T14:11","stops":0}],"fare":"Basic Economy","bags":"no carry-on","total":"134","currency":"USD"}]
//        EOF
// One object per option, in the order to show, as the site gives it: the airline, one slice per direction (out, then back) or leg, each with its flight numbers, where it leaves from and lands as people say them, local departure and arrival as YYYY-MM-DDTHH:MM, its stops and optionally where ("via"), then the fare and bags when the site names them, and the total for everyone with its currency.
// --after takes the cards files, or the last option number shown, of the trip these options add to (the same journey on another day or site included), as render-cards.mjs does; a new journey with no cards of its own leaves it out, and its options number from 1.
// Prints one line per option, then on stderr an Option numbers: line for the parent's notes and a Next: line. Exits 2, saying why, when an option can't be printed as given.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { capitalized, clock, dayLabel, shownOptions } from './cards.mjs';
import { andList, daysBetween, flagValues, instant, isoDuration, money, optionNumbersLine, stopWords } from './search.mjs';

// A wall-clock time at the airport, as the site shows it: a zone or offset after it would print as another time.
const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const dayOf = (local) => local.slice(0, 10);
const usage = 'stdin must be a JSON array of the options to show, one object each, as the usage line in browser-options.mjs gives them';
// Text copied from a web page; a line break in it would print a line that reads like this script's own Option numbers: or Next: lines, and an angle bracket could open or close a tag around the tool result.
const notPlainText = /[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/;

// An airline's IATA code in front of a flight number: two letters, or a letter and a digit either way round ("B6", "9W"), never two digits, which are the number's own.
const airlineCode = '(?:[A-Z]{2}|[A-Z]\\d|\\d[A-Z])';
const codeInFront = new RegExp(`^${airlineCode}\\s*(?=\\d)`);
const airlineCodeAlone = new RegExp(`^${airlineCode}$`);

// A two-slice option that ends where it started.
export const isRoundTripOption = (option) => option.slices.length === 2 && option.slices[1].to === option.slices[0].from;

// Flight numbers as the cards write them, after the airline's name: "648", or "648 and 1201", without an airline code the site put in front.
function flightNumbers(flights) {
    const numbers = (Array.isArray(flights) ? flights : String(flights).split(/[,&/]|\band\b/)).map((number) => String(number).trim().replace(codeInFront, '')).filter(Boolean);
    return andList(numbers);
}

// What every option needs, a line's or a card's: the airline, its fields as one line of plain text each, and the total for everyone with its currency.
function checkedBasics(option, problem, fields) {
    if (!option.airline) problem('needs "airline", its name as the site gives it');
    for (const [key, value] of [['airline', option.airline], ['fare', option.fare], ['bags', option.bags], ...fields]) {
        if (notPlainText.test(Array.isArray(value) ? value.join(' ') : String(value ?? ''))) problem(`has a line break, control character or angle bracket in "${key}": give each field as one line of plain text`);
    }
    if (!/^\d+(\.\d+)?$/.test(String(option.total ?? ''))) problem('needs "total", the price for everyone as a number');
    if (!/^[A-Z]{3}$/.test(option.currency ?? '')) problem('needs "currency", its 3-letter code such as USD');
}

function checked(options) {
    if (!Array.isArray(options) || !options.length) throw new Error(usage);
    options.forEach((option, i) => {
        const problem = (message) => {
            throw new Error(`option ${i + 1} ${message}`);
        };
        if (!option) problem('must be one JSON object, as the usage line gives it');
        checkedBasics(option, problem, (option.slices ?? []).flatMap((slice) => ['flights', 'from', 'to', 'via'].map((field) => [field, slice?.[field]])));
        if (!Array.isArray(option.slices) || !option.slices.length) problem('needs "slices", one per direction or leg');
        option.slices.forEach((slice, s) => {
            for (const key of ['flights', 'from', 'to']) if (!slice?.[key] || !String(slice[key]).trim()) problem(`slice ${s + 1} needs "${key}"`);
            for (const key of ['departs', 'arrives']) if (!localTime.test(slice[key] ?? '')) problem(`slice ${s + 1} needs "${key}" as the local time YYYY-MM-DDTHH:MM, with no time zone`);
            if (!Number.isInteger(slice.stops) || slice.stops < 0) problem(`slice ${s + 1} needs "stops", a whole number, 0 for nonstop`);
        });
    });
    return options;
}

// A flight as the site names it, "B6 1623" or "1623" after the option's airline code.
const flightPattern = new RegExp(`^(${airlineCode})? ?0*(\\d{1,4})$`);
const airportCode = /^[A-Z]{3}$/;

// An option a card can draw needs more than its line: "carrier", the selling airline's IATA code, for its logo and to find the same flights in a Duffel search, and each slice's "legs", one per flight in order, each with its flight, the IATA codes of the airports it leaves from and lands at, and its local departure and arrival, which the card's stops and waits come from. A slice's flight numbers, times and stops are its legs'.
// Returns the option with each leg's flight read once into its airline code ("carrier", the option's when the site gave only a number) and its number, as Duffel writes it with no leading zeros.
export function checkedCardOption(option) {
    const problem = (message) => {
        throw new Error(`the option ${message}`);
    };
    if (typeof option !== 'object' || !option || Array.isArray(option)) problem('must be one JSON object, as the usage line gives it');
    if (!airlineCodeAlone.test(option.carrier ?? '')) problem('needs "carrier", the 2-character IATA code of the airline selling it, such as "B6"');
    if (!Array.isArray(option.slices) || !option.slices.length) problem('needs "slices", one per direction or leg of the trip');
    const legs = option.slices.flatMap((slice) => (Array.isArray(slice?.legs) ? slice.legs : []));
    checkedBasics(option, problem, [...option.slices.flatMap((slice) => ['from', 'to'].map((field) => [field, slice?.[field]])), ...legs.map((leg) => ['flight', leg?.flight])]);
    const slices = option.slices.map((slice, s) => {
        for (const key of ['from', 'to']) if (!slice?.[key] || !String(slice[key]).trim()) problem(`slice ${s + 1} needs "${key}", the place as people say it`);
        if (!Array.isArray(slice.legs) || !slice.legs.length) problem(`slice ${s + 1} needs "legs", one per flight it takes`);
        const legs = slice.legs.map((leg, l) => {
            const where = `slice ${s + 1} leg ${l + 1}`;
            const flight = flightPattern.exec(String(leg?.flight ?? '').trim().toUpperCase());
            if (!flight) problem(`${where} needs "flight", its airline code and number such as "B6 1623"`);
            for (const key of ['from', 'to']) if (!airportCode.test(leg[key] ?? '')) problem(`${where} needs "${key}", the airport's 3-letter IATA code`);
            for (const key of ['departs', 'arrives']) if (!localTime.test(leg[key] ?? '')) problem(`${where} needs "${key}" as the local time YYYY-MM-DDTHH:MM, with no time zone`);
            return { ...leg, carrier: flight[1] ?? option.carrier, number: String(Number(flight[2])) };
        });
        // A connection at one airport leaves after the flight before it lands there, by that airport's clock.
        legs.slice(1).forEach((next, l) => {
            const leg = legs[l];
            if (next.from === leg.to && next.departs.slice(0, 16) <= leg.arrives.slice(0, 16)) problem(`slice ${s + 1} leg ${l + 1} lands at ${leg.arrives} after the next flight leaves at ${next.departs}: give each leg's own times`);
        });
        return { ...slice, legs };
    });
    return { ...option, slices };
}

// A traveller of a search body as an offer types them: an adult, or a child or lap infant by their age.
const travellerOf = (passenger, i) => ({ id: `pas_browser_${i + 1}`, type: passenger.type === 'adult' ? 'adult' : passenger.age < 2 ? 'infant_without_seat' : 'child' });

// One checked option as an offer of Duffel's offers view, which the cards draw as they draw Duffel's, marked `browser` with the site its price is from and the bags it named. Its places are the search's airports by code (searchPlaces), which give each slice and flight its length across time zones; an airport they don't know keeps only its code, and the card then draws that slice without a length.
function browserOffer(option, { passengers, cabin, places, site }) {
    const place = (code) => places.get(code) ?? { iata_code: code, name: code };
    const carrierOf = (code) => ({ iata_code: code, name: code === option.carrier ? option.airline : code });
    const fareName = option.fare ?? capitalized(cabin.replace('_', ' '));
    const travellers = passengers.map(travellerOf);
    // The time from a takeoff to a landing across the airports' time zones, as Duffel gives a duration, or null when either zone is unknown.
    const between = (from, departs, to, arrives) => {
        const zones = [place(from).time_zone, place(to).time_zone];
        const elapsed = zones.every(Boolean) ? instant(arrives, zones[1]) - instant(departs, zones[0]) : null;
        return elapsed > 0 ? isoDuration(elapsed) : null;
    };
    const slices = option.slices.map((slice) => {
        const [first, last] = [slice.legs[0], slice.legs.at(-1)];
        return {
            origin: place(first.from),
            destination: place(last.to),
            duration: between(first.from, first.departs, last.to, last.arrives),
            segments: slice.legs.map((leg) => ({
                origin: place(leg.from),
                destination: place(leg.to),
                duration: between(leg.from, leg.departs, leg.to, leg.arrives),
                departing_at: `${leg.departs.slice(0, 16)}:00`,
                arriving_at: `${leg.arrives.slice(0, 16)}:00`,
                marketing_carrier: carrierOf(leg.carrier),
                marketing_carrier_flight_number: leg.number,
                operating_carrier: carrierOf(leg.carrier),
                stops: [],
                passengers: travellers.map((traveller) => ({ passenger_id: traveller.id, cabin_class_marketing_name: fareName, baggages: [] })),
            })),
        };
    });
    const id = `browser_${createHash('sha256').update(JSON.stringify(option)).digest('hex').slice(0, 20)}`;
    return { id, browser: { site, bags: option.bags }, owner: { iata_code: option.carrier, name: option.airline }, total_amount: String(option.total), total_currency: option.currency, passengers: travellers, slices };
}

// Options found on a site, each checked by checkedCardOption, as a saved search of offers the cards draw, never booked here: no offer request, and offer ids no flights tool takes. passengers and cabin are the search's, as tools flights search takes them.
export function browserSearch(options, { passengers, cabin, places = new Map(), site }) {
    const offers = options.map((option) => browserOffer(option, { passengers, cabin, places, site }));
    return { content: `Flights found on ${site}, to draw as cards. They aren't booked here.`, structured: { data: { offers } } };
}

// One option's line: the airline and flight numbers, then each slice's day when the list needs one, its ends and times, and stops, then the fare, bags and total.
function optionLine(option, number, dated) {
    const roundTrip = isRoundTripOption(option);
    const slices = option.slices.map((slice, s) => {
        const lead = s === 0 ? `${option.airline} ${flightNumbers(slice.flights)}` : `${roundTrip ? 'back' : 'then'} on ${option.airline} ${flightNumbers(slice.flights)}`;
        const later = daysBetween(slice.departs, slice.arrives);
        const lands = later === 0 ? '' : later === 1 ? ' the next day' : ` on ${dayLabel(slice.arrives)}`;
        const stops = `${stopWords(slice.stops)}${slice.stops && slice.via ? ` in ${slice.via}` : ''}`;
        return `${lead}${dated ? `, ${dayLabel(slice.departs)}` : ''}, ${slice.from} ${clock(slice.departs, slice.departs)} to ${slice.to} ${clock(slice.arrives, slice.arrives)}${lands}, ${stops}`;
    });
    const price = `${money(option.total, option.currency, !/^\d+(\.0+)?$/.test(String(option.total)))}${roundTrip ? ' round trip' : ''}`;
    return `${number}. ${slices.join('; ')}. ${[option.fare, option.bags, price].filter(Boolean).join(', ')}`;
}

function browserOptions(options, after) {
    const shown = after ? shownOptions(after) : { last: 0, days: new Set() };
    const days = new Set(checked(options).flatMap((option) => option.slices.map((slice) => dayOf(slice.departs))));
    // A day goes with each flight once they leave on several, or on another than the cards'.
    const dated = days.size > 1 || (shown.days.size > 0 && [...days].some((day) => !shown.days.has(day)));
    const first = shown.last + 1;
    return { first, last: shown.last + options.length, lines: options.map((option, i) => optionLine(option, first + i, dated)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        const after = flagValues(process.argv, '--after');
        let options;
        try {
            options = JSON.parse(readFileSync(0, 'utf8'));
        } catch {
            // Left unset: checked() says what stdin must be.
        }
        const { first, last, lines } = browserOptions(options, after);
        console.log(lines.join('\n'));
        const one = first === last;
        console.error(optionNumbersLine(first, last, 'from the browser'));
        console.error(`Next: report ${one ? 'this option' : 'these options'} to your parent with your pick by number and why. Preserve the verified figures and option numbers; main owns delivery in the user's language. A pick of ${one ? 'it' : 'one'} books on the airline's site as the flights skill's In the browser says. End your notes with the Option numbers: line as printed; cards that refine this trip later number on with --after ${last}.`);
    } catch (error) {
        console.error(error.message);
        process.exit(2);
    }
}
