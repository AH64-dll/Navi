// Reads saved `tools flights search --json` results in either of Duffel's views and prints summary rows or full offers.
// The `offers` view lists every offer in full in data.offers. The `itineraries` view has no data.offers: it groups offers by flight and fare brand under data.slices[].itineraries[].brands[].offers[], with airlines, airports and aircraft as ids into data.references, and lists a round trip's offer under each direction.
// Offers come back flat, as the `offers` view gives them, and only for the ids asked for; summary rows cover every offer but build each flight and fare's slice once, so a busy grouped search never grows back to its default-view size. A grouped slice's fare, bags and conditions are its brand's, and an offer's created_at is its search's.
// Usage: node /skills/platform/flights/search.mjs --offers /tmp/offers.json --first 10
//        node /skills/platform/flights/search.mjs --offers /tmp/offers.json --all | jq '[.[] | select(.slices[0].stops == 0)] | .[:5]'
//        node /skills/platform/flights/search.mjs --offers /tmp/offers.json --ids off_1,off_2 --full
//        node /skills/platform/flights/search.mjs --cards /tmp/cards*.json
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The tools CLI's exit status for a call its help gate held back (EXIT_GATE_BLOCKED in sandbox-runtime/src/tools/mod.rs): the help is at the end of the output, and the same command runs once it has been read.
const exitGateBlocked = 3;

// Ends a script whose tools call the help gate held back, saying to run it again, which then runs the call.
export function exitIfGateBlocked(status, call) {
    if (status !== exitGateBlocked) return;
    console.log(`${call} runs only once its help has been read in an earlier step; it's at the end of this output, so run the same command again.`);
    process.exit(exitGateBlocked);
}

// A saved `tools flights ... --json` result. A command that fails writes nothing and prints the error that says what to do instead.
export function readSaved(file) {
    const text = readFileSync(file, 'utf8');
    if (!text.trim()) throw new Error(`${file} is empty because its command failed: follow the error that command printed`);
    return JSON.parse(text);
}

// The lines of a saved result's own text that start with one of these labels, such as its Next: step. The tools CLI saves that text in the file, where the agent never reads it; a file saved as the bare offer has none.
export function savedNotes(saved, ...labels) {
    return (saved.content ?? '').split('\n').filter((line) => labels.some((label) => line.startsWith(`${label}: `)));
}

// A saved `tools flights offer --json` read, as the raw result or its data envelope.
export function loadOffer(file) {
    const saved = readSaved(file);
    const offer = saved.structured?.data ?? saved.structured;
    if (!offer?.id?.startsWith('off_')) throw new Error(`${file} is not a saved tools flights offer --json result`);
    return offer;
}

export function readCards(cardsFile, option) {
    if (!option) throw new Error('--cards needs --option <n>, the option number the user chose');
    const cards = JSON.parse(readFileSync(cardsFile, 'utf8'));
    if (!cards.options.some((entry) => entry.option === Number(option))) throw new Error(`option ${option} is not in ${cardsFile}, which lists options ${cards.options.map((entry) => entry.option).join(', ')}`);
    return cards;
}

function readSearch(file) {
    return searchData(readSaved(file), file);
}

function searchData(saved, file) {
    const { data } = saved.structured ?? saved;
    if (Array.isArray(data?.offers) || data?.slices?.every((slice) => Array.isArray(slice.itineraries))) return data;
    throw new Error(`${file} is not a saved tools flights search --json result`);
}

// Split-ticket offers cover one direction each and are never bookable here; offers in the default view carry no type.
const singleTicket = (offer) => !offer.type || offer.type === 'single_ticket';

// Duffel documents slice and segment `duration` as nullable (offers and orders): a missing one is unknown, never zero.
export const minutes = (duration) => {
    if (duration == null) return null;
    const [, days, hours, mins] = duration.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/).map((part) => Number(part ?? 0));
    return days * 1440 + hours * 60 + mins;
};

// Calendar days from one local time's date to another's.
export const daysBetween = (from, to) => Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86400000);

// Both ends of a connection are local times at one airport, so wall-clock minutes subtract cleanly.
const wallMinutes = (iso) => Date.parse(`${iso.slice(0, 16)}Z`) / 60000;

// Duffel's slice duration format: "PT8H20M", "PT8H", "P1DT25M".
export function isoDuration(total) {
    const [days, hours, mins] = [Math.floor(total / 1440), Math.floor((total % 1440) / 60), total % 60];
    const time = `${hours ? `${hours}H` : ''}${mins ? `${mins}M` : ''}`;
    return `P${days ? `${days}D` : ''}${time ? `T${time}` : ''}`;
}

// A brand's slice in the flat shape, once per flight and fare, so every offer listed under it shares one object. The grouped view drops the slice duration; Duffel's is its flights' durations plus the connections, which test-mode schedules don't always square with the airports' time zones.
function flatSlice({ airlines, places, aircraft }, itinerary, brand) {
    const segments = itinerary.segments.map((segment, i) => ({
        ...segment,
        origin: places[segment.origin],
        destination: places[segment.destination],
        marketing_carrier: airlines[segment.marketing_carrier],
        operating_carrier: airlines[segment.operating_carrier],
        aircraft: aircraft[segment.aircraft] ?? null,
        // No grouped search has listed a technical stop yet; its airport is resolved like every other place.
        stops: segment.stops?.map((stop) => ({ ...stop, airport: typeof stop.airport === 'string' ? places[stop.airport] : stop.airport })),
        passengers: brand.passengers.map((passenger) => ({ passenger_id: passenger.passenger_id, ...passenger.segments[i] })),
    }));
    const flights = segments.map((segment) => minutes(segment.duration));
    const elapsed = flights.includes(null) ? null : flights.reduce((sum, flight, i) => sum + flight + (i ? wallMinutes(segments[i].departing_at) - wallMinutes(segments[i - 1].arriving_at) : 0), 0);
    return { origin: segments[0].origin, destination: segments.at(-1).destination, duration: elapsed === null ? null : isoDuration(elapsed), fare_brand_name: brand.fare_brand_name, ngs_shelf: brand.ngs_shelf, conditions: brand.conditions, segments };
}

// Each wanted single-ticket offer of a grouped search, or all of them without `wanted`, rebuilt from its listing under every direction.
function groupedOffers(data, file, wanted) {
    const listed = new Map();
    data.slices.forEach((direction, s) => {
        for (const itinerary of direction.itineraries) {
            for (const brand of itinerary.brands) {
                let slice;
                for (const offer of brand.offers) {
                    if (!singleTicket(offer) || (wanted && !wanted.has(offer.id))) continue;
                    slice ??= flatSlice(data.references, itinerary, brand);
                    if (!listed.has(offer.id)) listed.set(offer.id, { offer, travellers: brand.passengers, slices: [] });
                    listed.get(offer.id).slices[s] = slice;
                }
            }
        }
    });
    return [...listed.values()].map(({ offer, travellers, slices }) => {
        const covered = slices.filter(Boolean).length;
        if (covered !== data.slices.length) throw new Error(`offer ${offer.id} in ${file} is listed under ${covered} of the search's ${data.slices.length} directions`);
        // The request lists children and infants by age without a type; the brand names the type each was priced as.
        const types = new Map(travellers.map((traveller) => [traveller.passenger_id, traveller.type]));
        return { ...offer, owner: data.references.airlines[offer.owner], created_at: data.created_at, live_mode: data.live_mode, passengers: data.passengers.map((passenger) => ({ ...passenger, type: types.get(passenger.id) })), slices };
    });
}

// The day a slice takes off, by local time where it does.
export const takeoffDay = (slice) => slice.segments[0].departing_at.slice(0, 10);

// The trip a search asked for, as Duffel echoes its request: each slice's asked places, by code, and date. The normal-hours and own-window searches of one --body, and every file an agent saves of one trip, are then one trip, whatever airports Duffel pairs in their offers. The grouped view names places by id and leaves the date to the offers. A search saved without its request is only itself.
function askedTrip(data, offers, file) {
    if (!data.slices?.every((slice) => slice.origin && slice.destination)) return file;
    const places = data.references?.places ?? {};
    const code = (place) => (typeof place === 'string' ? places[place]?.iata_code ?? place : place.iata_code);
    return data.slices.map((slice, s) => `${code(slice.origin)}-${code(slice.destination)}@${slice.departure_date ?? (offers.length ? takeoffDay(offers[0].slices[s]) : '')}`).join(' ');
}

// One saved search, read once: its offer request id, its single-ticket offers, flat, how a booking here is paid, from its result text, and the trip it asked for.
export function loadSearch(file) {
    const saved = readSaved(file);
    const data = searchData(saved, file);
    const offers = offersIn(data, file);
    return { file, offerRequestId: data.id, offers, terms: savedNotes(saved, 'Booking here'), trip: askedTrip(data, offers, file) };
}

// The airports a saved search names, by IATA code, each with its name and IANA time zone: the places it asked for, which Duffel describes even when no offer flies there, and every place its offers fly through. A city's airports count; the city itself has no time zone.
export function searchPlaces(file) {
    const data = searchData(readSaved(file), file);
    const places = new Map();
    const add = (place) => {
        if (typeof place !== 'object' || !place) return;
        if (place.type === 'city' || !place.time_zone) return place.airports?.forEach(add);
        places.set(place.iata_code, place);
    };
    Object.values(data.references?.places ?? {}).forEach(add);
    for (const slice of data.slices) [slice.origin, slice.destination].forEach(add);
    for (const offer of data.offers ?? []) for (const slice of offer.slices) for (const segment of slice.segments) [segment.origin, segment.destination].forEach(add);
    return places;
}

function offersIn(data, file, wanted) {
    if (!data.offers) return groupedOffers(data, file, wanted);
    return data.offers.filter((offer) => singleTicket(offer) && (!wanted || wanted.has(offer.id)));
}

// The flat offers for these ids from the saved searches that list them, by id, each with its search's offer request id and file. Ids no file lists are left out.
export function findOffers(files, ids) {
    const wanted = new Set(ids);
    const found = new Map();
    for (const file of files) {
        if (found.size === wanted.size) break;
        const data = readSearch(file);
        for (const offer of offersIn(data, file, wanted)) found.set(offer.id, { offer, offerRequestId: data.id, file });
    }
    return found;
}

// "A", "A and B", "A, B and C".
export function andList(names) {
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
}

export function hoursMinutes(minutes) {
    const [h, m] = [Math.floor(minutes / 60), minutes % 60];
    return [h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || '0m';
}

// A Duffel duration as the cards write it ("17h 55m", "38m", "2h"), or null for one Duffel leaves null, which shows nothing rather than a guess.
export function duration(iso) {
    const total = minutes(iso);
    return total === null ? null : hoursMinutes(total);
}

// The line for the task agent's notes naming the option numbers a list took, which tells the parent which trip a number the user gives means: one holding two trips' cards once asked the user which "#5" they meant.
export function optionNumbersLine(first, last, which) {
    const numbers = first === last ? `#${first} is this trip's option` : `#${first} to #${last} are this trip's options`;
    return `Option numbers: ${numbers} ${which}; a number the user gives in that range means one of these, not an earlier trip's.`;
}

// A flag's values: every argument after it up to the next flag, so a glob of files can follow it; undefined without the flag.
export function flagValues(argv, flag) {
    const at = argv.indexOf(flag);
    if (at === -1) return undefined;
    const end = argv.findIndex((value, i) => i > at && value.startsWith('--'));
    return argv.slice(at + 1, end === -1 ? undefined : end);
}

export const currencyOf = (row) => row.total.split(' ')[1];

export function money(amount, currency, cents) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }).format(Number(amount));
}

const distinctSorted = (values) => [...new Set(values)].sort();

// What one traveller's fare includes on one flight, by kind of bag: a count, 0 for a kind the airline lists none of, and no entry for a kind it gives no allowance for, which Duffel documents as unknown, never as none ("Where no allowance information is available for a particular `type`, no entry will be present", https://duffel.com/docs/api/v2/offers).
export function allowance(passenger) {
    const listed = {};
    for (const bag of passenger.baggages ?? []) listed[bag.type] = (listed[bag.type] ?? 0) + bag.quantity;
    return listed;
}

// Bags when the airline lists no allowance at all, and each kind of bag by name.
export const bagsNotListed = 'not listed';
export const bagNouns = { carry_on: 'carry-on', checked: 'checked bag' };

// A listed count of one kind of bag in words: "1 carry-on", "no carry-on", "2 checked bags", "no checked bags".
export function bagCount(type, count) {
    if (type === 'carry_on') return count ? `${count} carry-on` : 'no carry-on';
    return count ? `${count} checked bag${count > 1 ? 's' : ''}` : 'no checked bags';
}
// A row's words for one traveller's bags on one flight: the kinds included, or not listed.
const rowBags = (passenger) => (passenger.baggages?.length ? passenger.baggages.filter((bag) => bag.quantity > 0).map((bag) => `${bag.quantity} ${bag.type}`) : [bagsNotListed]);

// Normal hours, local at each airport: a takeoff or landing from 6am to 10pm. search-cards.mjs searches with them as Duffel time windows.
export const normalHours = { from: '06:00', to: '22:00' };

// Every reason oddHours gives, which is what a user can say is fine.
export const oddHourReasons = ['takes off before 6am', 'takes off after 10pm', 'lands before 6am', 'lands after 10pm', 'connects at night', 'lands on a later day'];

// A flight this long is slept through, so taking off from 10pm to 2am onto one is how such routes fly, as EVA's 11:30pm from San Francisco to Taipei (prod, 2026-10-11): the traveller leaves for the airport in the evening and spends the night aboard. A flight Duffel gives no length for isn't known to be one.
const sleptAboard = (segment) => {
    const [flown, clock] = [minutes(segment.duration), segment.departing_at.slice(11, 16)];
    return flown !== null && flown >= 8 * 60 && (clock > normalHours.to || clock < '02:00');
};

const clockMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const [dawn, dusk] = [clockMinutes(normalHours.from), clockMinutes(normalHours.to)];
// A wait with no more than an hour of the night in it spent the night elsewhere, as landing at 5:40 AM off a night flight to leave at 8:20 AM.
const nightWait = 60;

// The minutes of a wait at one airport, between two of its local times, that fall in the night outside normal hours: from each day's dusk to the next day's dawn, starting with the night before the wait's first day.
function nightMinutes(from, to) {
    const [start, end] = [wallMinutes(from), wallMinutes(to)];
    let total = 0;
    for (let day = Math.floor(start / 1440) * 1440 - 1440; day + dusk < end; day += 1440) total += Math.max(0, Math.min(end, day + 1440 + dawn) - Math.max(start, day + dusk));
    return total;
}

// What makes a slice odd to fly, from its local times: a takeoff or landing before 6am or after 10pm, unless the takeoff is late onto a long flight, a connection that waits more than an hour of the night, a landing on a later day. Local times are zero-padded, so the clock compares as text.
function oddHours(slice) {
    const night = (iso) => {
        const time = iso.slice(11, 19);
        return time < `${normalHours.from}:00` ? 'before 6am' : time > `${normalHours.to}:00` ? 'after 10pm' : undefined;
    };
    const [first, last] = [slice.segments[0], slice.segments.at(-1)];
    const takeoff = sleptAboard(first) ? undefined : night(first.departing_at);
    const landing = night(last.arriving_at);
    // A connection landing at 8:25 PM and leaving at 6:30 AM waits through the night with neither end in it.
    const nightConnection = slice.segments.slice(1).some((segment, i) => nightMinutes(slice.segments[i].arriving_at, segment.departing_at) > nightWait);
    return [
        takeoff && `takes off ${takeoff}`,
        landing && `lands ${landing}`,
        nightConnection && 'connects at night',
        last.arriving_at.slice(0, 10) > first.departing_at.slice(0, 10) && 'lands on a later day',
    ].filter(Boolean);
}

// The airports a slice changes planes or stops at: each connection's two ends, which differ when it changes airports, and any technical stop.
export function connectingPlaces(slice) {
    return slice.segments.flatMap((segment, i) => [...(i ? [slice.segments[i - 1].destination, segment.origin] : []), ...(segment.stops ?? []).map((stop) => stop.airport)]);
}

// Each flight change and technical stop, which the cards draw and the reader counts alike.
export const stopCount = (slice) => slice.segments.length - 1 + slice.segments.reduce((sum, segment) => sum + (segment.stops?.length ?? 0), 0);

// The odd hours each direction leaves out of its rows' outside_hours: those the user said are fine, and those most of its distinct flights share, once there are at least 4, as overnight across the Atlantic or late departures to Australia, when most of its most direct flights share them too. Connections outnumber nonstops in an evening's search, so a next-day landing is no norm beside nonstops landing that evening (dev, 2026-10-07); nonstops never connect, so beside them a connection at night needs most of all the flights alone. A flight counts once however many fares and return pairings list it.
function routeNorms(offers, allowed) {
    const directions = new Map();
    for (const offer of offers) {
        offer.slices.forEach((slice, s) => {
            const key = directionOf(slice, s);
            const flights = directions.get(key) ?? directions.set(key, new Map()).get(key);
            const flight = slice.segments.map((segment) => `${segment.marketing_carrier.iata_code}${segment.marketing_carrier_flight_number}@${segment.departing_at}`).join(' ');
            if (!flights.has(flight)) flights.set(flight, { reasons: oddHours(slice), stops: stopCount(slice) });
        });
    }
    return new Map([...directions].map(([key, flights]) => {
        const all = [...flights.values()];
        const fewest = Math.min(...all.map((flight) => flight.stops));
        const direct = all.filter((flight) => flight.stops === fewest);
        const most = (group, reason) => group.filter((flight) => flight.reasons.includes(reason)).length > group.length / 2;
        const directToo = (reason) => (fewest === 0 && reason === 'connects at night') || most(direct, reason);
        const shared = all.length < 4 ? [] : oddHourReasons.filter((reason) => most(all, reason) && directToo(reason));
        return [key, new Set([...allowed, ...shared])];
    }));
}

// A slice's direction within its trip: its place in the trip and its departure date.
const directionOf = (slice, s) => `${s} ${slice.segments[0].departing_at.slice(0, 10)}`;

// Each row slice's length in minutes, or null when Duffel gave none: the row says it as the cards write it, and comparisons need the number.
const sliceLengths = new WeakMap();
const sliceLength = (slice) => sliceLengths.get(slice);
// Each row slice's allowance, as its bags say it, which the pick weighs and words by kind of bag.
const sliceAllowances = new WeakMap();
// Whether a slice's fare includes a kind of bag, with ifUnlisted for a kind it gives no allowance for, which is unknown.
const lists = (slice, type, ifUnlisted = false) => {
    const count = sliceAllowances.get(slice)[type];
    return count === undefined ? ifUnlisted : count > 0;
};
const noneListed = (slice) => !Object.keys(sliceAllowances.get(slice)).length;
// Each row's whole length, worked out once when it is built since the pick weighs it for every option, by its slices array, which the copies cardRows numbers share.
const tripLengths = new WeakMap();
const tripMinutes = (row) => tripLengths.get(row.slices);
// Each row slice's minutes of connection waits past layoverGrace, which the pick weighs.
const sliceWaits = new WeakMap();
// A connection of up to 3 hours is a wait no traveller would trade much for: time to make the flight, eat and stretch.
const layoverGrace = 180;

// Each connection in a slice: the airport it lands at and the minutes until the next flight leaves, local times at one airport, or at two of a city's, so the wall clocks subtract.
export const connections = (slice) => slice.segments.slice(1).map((segment, i) => ({ place: slice.segments[i].destination, wait: wallMinutes(segment.departing_at) - wallMinutes(slice.segments[i].arriving_at) }));

// One slice as a row: the first traveller's bags on its first flight, marked when other travellers or flights differ, and `not listed` when the airline lists no allowance. Zero-quantity bag entries are left out, since the grouped view lists some the default view doesn't.
function sliceRow(slice, s, norms) {
    const [first, last] = [slice.segments[0], slice.segments.at(-1)];
    const allowances = new Set(slice.segments.flatMap((segment) => segment.passengers.map((passenger) => rowBags(passenger).sort().join(','))));
    const traveller = first.passengers[0];
    const length = minutes(slice.duration);
    const row = {
        route: `${first.origin.iata_code}-${last.destination.iata_code}`,
        depart_local: first.departing_at,
        arrive_local: last.arriving_at,
        outside_hours: oddHours(slice).filter((reason) => !norms.get(directionOf(slice, s)).has(reason)),
        time_zones: `${first.origin.time_zone} / ${last.destination.time_zone}`,
        duration: length === null ? null : hoursMinutes(length),
        stops: stopCount(slice),
        flights: slice.segments.map((segment) => `${segment.marketing_carrier.iata_code}${segment.marketing_carrier_flight_number}`).join(' '),
        operated_by: distinctSorted(slice.segments.map((segment) => segment.operating_carrier?.name).filter(Boolean)).join(', '),
        cabin: distinctSorted(slice.segments.flatMap((segment) => segment.passengers.map((passenger) => passenger.cabin_class))).join(', '),
        fare: slice.fare_brand_name,
        bags: `${rowBags(traveller).join(', ')}${allowances.size > 1 ? ' (traveler 1; differs for other travelers or flights)' : ''}`,
    };
    sliceLengths.set(row, length);
    sliceAllowances.set(row, allowance(traveller));
    sliceWaits.set(row, connections(slice).reduce((sum, { wait }) => sum + Math.max(0, wait - layoverGrace), 0));
    return row;
}

// The words for an airline's change and refund rules, in rows, cards and notes alike. `allowed` is a rule allowed without the offer's fee, which promises no price, since Duffel often lists the fee per direction instead.
export const changeRule = { fee: 'to change', free: 'free to change', allowed: 'changes allowed', refused: 'no changes' };
export const refundRule = { fee: 'to cancel', free: 'refundable', allowed: 'refunds allowed', refused: 'not refundable' };

// A rule in words with its fee as Duffel gives it, so a refund that costs a fee never reads as free; null when the airline didn't say. Cards and notes write the fee as the user reads it, with cards.mjs's policy.
function rule(condition, currency, words) {
    if (!condition) return null;
    if (!condition.allowed) return words.refused;
    if (condition.penalty_amount == null) return `${words.allowed}, fee not listed`;
    return Number(condition.penalty_amount) ? `${condition.penalty_amount} ${condition.penalty_currency ?? currency} ${words.fee}` : words.free;
}

function row(offer, norms) {
    const slices = offer.slices.map((slice, s) => sliceRow(slice, s, norms));
    // A Google Flights option's bags are the site's words for the whole trip, not a Duffel allowance.
    if (offer.browser) for (const slice of slices) slice.bags = offer.browser.bags ?? bagsNotListed;
    const lengths = slices.map(sliceLength);
    tripLengths.set(slices, lengths.includes(null) ? null : lengths.reduce((sum, length) => sum + length, 0));
    return {
        id: offer.id,
        expires_at: offer.expires_at,
        total: `${offer.total_amount} ${offer.total_currency}`,
        price: Number(offer.total_amount),
        airline: offer.owner.name,
        change: rule(offer.conditions?.change_before_departure, offer.total_currency, changeRule),
        refund: rule(offer.conditions?.refund_before_departure, offer.total_currency, refundRule),
        slices,
    };
}

// Cheapest first; offers at one price go by takeoff times, then id, so both views of a search give the same order.
const byPrice = (a, b) => a.price - b.price || a.slices.map((slice) => slice.depart_local).join('|').localeCompare(b.slices.map((slice) => slice.depart_local).join('|')) || a.id.localeCompare(b.id);

// Summary rows of these offers, cheapest first: all of them, or those with the wanted ids. Every offer counts toward how each direction usually flies, and the odd hours allowed, those the user said are fine, never count.
function rowsOf(offers, wanted, allowed = new Set()) {
    const norms = routeNorms(offers, allowed);
    return offers.filter((offer) => !wanted || wanted.has(offer.id)).map((offer) => row(offer, norms)).sort(byPrice);
}

// The single-ticket offers of these searches as summary rows, cheapest first: all of them, or those with the wanted ids.
export function summaryRows(files, wanted) {
    return rowsOf(files.flatMap((file) => offersIn(readSearch(file), file)), wanted);
}

const usage = 'Usage: search.mjs --offers <search.json[,more.json]> with one of --first <n>, --all or --ids <off_...,off_...>; add --full to --ids for whole offers. Or search.mjs --cards <cards.json> [more cards files] for the rows of the options on the cards, by number, with the claims a message can make about them and the one to recommend; add --attachments-out <file> to write the attachment list of the newest cards there';

// Each cards.json option's entry from a lookup of its searches by id, in option order, reading each search file once.
function perOption(options, lookup) {
    const found = lookup([...new Set(options.map((entry) => entry.search_file))], options.map((entry) => entry.id));
    return options.map((entry) => {
        if (!found.has(entry.id)) throw new Error(`option ${entry.option}'s offer ${entry.id} is not in ${entry.search_file}`);
        return found.get(entry.id);
    });
}

// The offers of cards.json options, in their order.
export function optionOffers(options) {
    return perOption(options, findOffers).map((entry) => entry.offer);
}

// Minutes since the epoch of a local wall-clock time at an airport in this IANA zone, so takeoffs from airports in different zones compare.
const zoneClocks = new Map();
export function instant(local, timeZone) {
    if (!zoneClocks.has(timeZone)) zoneClocks.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }));
    const clock = zoneClocks.get(timeZone);
    const wall = wallMinutes(local) * 60000;
    const offset = (at) => {
        const parts = Object.fromEntries(clock.formatToParts(new Date(at)).map(({ type, value }) => [type, Number(value)]));
        return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - at;
    };
    return (wall - offset(wall - offset(wall))) / 60000;
}

// Each row slice's takeoff and landing as instants, worked out once: comparisons ask for them for every pair of options.
const sliceInstants = new WeakMap();
function instants(slice) {
    if (!sliceInstants.has(slice)) {
        const [from, to] = slice.time_zones.split(' / ');
        sliceInstants.set(slice, { takeoff: instant(slice.depart_local, from), landing: instant(slice.arrive_local, to) });
    }
    return sliceInstants.get(slice);
}

const takeoff = (slice) => instants(slice).takeoff;
const landing = (slice) => instants(slice).landing;
const shifted = (verb, minutes) => `${verb} ${hoursMinutes(Math.abs(minutes))} ${minutes > 0 ? 'later' : 'earlier'}`;
export const stopWords = (stops) => (stops ? `${stops} stop${stops > 1 ? 's' : ''}` : 'nonstop');
const ends = (slice) => slice.route.split('-');
const nonstop = (row) => row.slices.every((slice) => slice.stops === 0);
// A kind of bag on every flight; with ifUnlisted, one the fare may include, as it gives no allowance for it.
const hasBag = (type, ifUnlisted = false) => (row) => row.slices.every((slice) => lists(slice, type, ifUnlisted));
const checkedBag = hasBag('checked');
const carryOn = hasBag('carry_on');
// The flights a slice or row flies, whatever its fare, so fares for the same flights count as one.
const sliceFlights = (slice) => `${slice.flights}@${slice.depart_local}`;
const flightsOf = (row) => row.slices.map(sliceFlights).join(' ');
// One fare of a row's flights: its price, and each slice's fare brand and cabin.
const fareKey = (row) => `${flightsOf(row)}|${row.total}|${row.slices.map((slice) => `${slice.fare}/${slice.cabin}`).join('|')}`;
// The city an airport serves, so options from Newark and JFK leave from the same place; an airport Duffel puts in no city stands for itself.
const cityOf = (place) => place.iata_city_code ?? place.iata_code;
// Options are alternatives when they set off from the same city with as many flights, whatever their days or destinations; a day trip's way back leaves from elsewhere, so it isn't one. Alternatives on the same days are one trip, which compares flight by flight.
export const journeyKey = (offer) => `${cityOf(offer.slices[0].segments[0].origin)}|${offer.slices.length}`;
const tripKey = (offer) => [journeyKey(offer), ...offer.slices.map((slice) => slice.segments[0].departing_at.slice(0, 10))].join('|');

// How `vs` heads each slice of an offer, and how `facts` places one on it: out and back for two slices that end in the city the first left, legs otherwise.
function sliceLabels(offer) {
    const { slices } = offer;
    if (slices.length === 1) return [{ head: '', on: '' }];
    if (slices.length === 2 && cityOf(slices[1].segments.at(-1).destination) === cityOf(slices[0].segments[0].origin)) return [{ head: 'out: ', on: ' on the way out' }, { head: 'back: ', on: ' on the way back' }];
    return Array.from({ length: slices.length }, (_, i) => ({ head: `leg ${i + 1}: `, on: ` on leg ${i + 1}` }));
}
export const isRoundTrip = (offer) => sliceLabels(offer)[0].head === 'out: ';

// How one slice of an option differs from the same slice of another, in the words a message can quote: what it flies, then the fare and bags a price difference may be paying for.
function sliceDifference(mine, theirs) {
    const parts = sliceFlights(mine) === sliceFlights(theirs) ? ['same flights'] : flightDifferences(mine, theirs);
    if (mine.fare !== theirs.fare) parts.push(`${mine.fare ?? 'fare not named'} rather than ${theirs.fare ?? 'fare not named'}`);
    if (mine.bags !== theirs.bags) parts.push(`bags ${mine.bags || 'none'} rather than ${theirs.bags || 'none'}`);
    return parts.join(', ');
}

function flightDifferences(mine, theirs) {
    const [leaves, lands] = [takeoff(mine) - takeoff(theirs), landing(mine) - landing(theirs)];
    const parts = [leaves || lands ? `${leaves ? shifted('takes off', leaves) : 'same takeoff time'}, ${lands ? shifted('lands', lands) : 'same landing time'}` : 'same times'];
    const [[from, to], [theirFrom, theirTo]] = [ends(mine), ends(theirs)];
    if (from !== theirFrom) parts.push(`from ${from} rather than ${theirFrom}`);
    if (to !== theirTo) parts.push(`into ${to} rather than ${theirTo}`);
    if (mine.stops !== theirs.stops) parts.push(`${stopWords(mine.stops)} rather than ${stopWords(theirs.stops)}`);
    const [length, theirLength] = [sliceLength(mine), sliceLength(theirs)];
    const longer = length !== null && theirLength !== null && length - theirLength;
    if (longer) parts.push(`${hoursMinutes(Math.abs(longer))} ${longer > 0 ? 'longer' : 'shorter'}`);
    return parts;
}

function priceDifference(mine, theirs) {
    const cents = Math.round(mine.price * 100) - Math.round(theirs.price * 100);
    return cents ? `${money(Math.abs(cents) / 100, currencyOf(mine), true)} ${cents > 0 ? 'more' : 'less'}` : 'same price';
}

export const monthDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const dayOf = (slice) => monthDay(slice.depart_local.slice(0, 10));
const dayDifference = (mine, theirs) => (dayOf(mine) === dayOf(theirs) ? 'same day' : `${dayOf(mine)} rather than ${dayOf(theirs)}`);

// The alternatives to this option by number, each with how this one differs: price, then each slice, flight by flight on the same days and by date on others.
function differences(row, labels, { trip, alternatives }) {
    const slices = (other, differ) => row.slices.map((slice, s) => `${labels[s].head}${differ(slice, other.slices[s])}`);
    const against = (other) => [priceDifference(row, other), ...slices(other, trip.includes(other) ? sliceDifference : dayDifference)].join('; ');
    return Object.fromEntries(alternatives.filter((other) => other.id !== row.id).map((other) => [other.option, against(other)]));
}

// The extremes this option holds: unique for a time, an airport or a feature, shared ("with option 4") for a price. Price, features and length count every alternative on the cards; times and airports only its trip's. Only options with others to compare with hold any, but a lone option says when its search found no other flight.
function standings(row, labels, { trip, alternatives, pool }) {
    const others = (rows, has) => rows.filter((other) => other.id !== row.id && has(other));
    const lowest = (rows, label) => {
        const best = Math.min(...rows.map((other) => other.price));
        if (rows.length < 2 || row.price !== best) return null;
        const ties = others(rows, (other) => other.price === best);
        const numbered = ties.filter((other) => other.option).map((other) => `option ${other.option}`);
        if (!ties.length) return label;
        return numbered.length === ties.length ? `${label}, with ${numbered.join(' and ')}` : `${label}, tied with another fare`;
    };
    const only = (rows, has, othersMay = has) => has(row) && rows.length > 1 && !others(rows, othersMay).length;
    const cheapestInSearch = lowest(pool, 'cheapest in the search') ?? (nonstop(row) ? lowest(pool.filter(nonstop), 'cheapest nonstop in the search') : null);
    const onlyFlight = alternatives.length === 1 && pool.every((other) => flightsOf(other) === flightsOf(row)) && 'only flight in the search';
    const facts = [lowest(alternatives, 'cheapest on the cards'), cheapestInSearch, onlyFlight, only(pool, nonstop) ? 'only nonstop in the search' : only(alternatives, nonstop) && 'only nonstop on the cards', only(alternatives, checkedBag, hasBag('checked', true)) && 'only one on the cards with a checked bag'].filter(Boolean);
    // A value only this option has among these rows.
    const unique = (rows, value) => {
        const mine = value(row);
        return rows.length > 1 && rows.filter((other) => value(other) === mine).length === 1;
    };
    labels.forEach(({ on }, s) => {
        for (const [time, first, last] of [[takeoff, 'earliest takeoff', 'latest takeoff'], [landing, 'earliest landing', 'latest landing']]) {
            const at = (other) => time(other.slices[s]);
            const times = trip.map(at);
            if (!unique(trip, at)) continue;
            if (at(row) === Math.min(...times)) facts.push(`${first}${on}`);
            if (at(row) === Math.max(...times)) facts.push(`${last}${on}`);
        }
        const [from, to] = ends(row.slices[s]);
        if (unique(trip, (other) => ends(other.slices[s])[0])) facts.push(`only one from ${from}${on}`);
        if (unique(trip, (other) => ends(other.slices[s])[1])) facts.push(`only one into ${to}${on}`);
    });
    const lengths = alternatives.map(tripMinutes);
    if (!lengths.includes(null) && unique(alternatives, tripMinutes) && tripMinutes(row) === Math.min(...lengths)) facts.push('shortest on the cards');
    return facts;
}

// Each airport a slice touches at its ends, by name and code, for naming an unusual one.
const airportNames = (offer) => offer.slices.map((slice) => [slice.segments[0].origin, slice.segments.at(-1).destination].map((place) => `${place.name} (${place.iata_code})`).join(' to '));

// Within about $20 or a twentieth of a price, options cost about the same, so nothing is traded for the difference. The share rules large and non-dollar totals.
const aboutAsCheap = (price) => Math.max(20, price / 20);
// A saving worth showing a flight outside normal hours for: about $100, or a fifth of the price, whichever comes first.
const notableSaving = (price) => Math.min(100, price / 5);
// Duffel Airways, Duffel's test airline.
const isTestAirline = (offer) => offer.owner.iata_code === 'ZZ';
const earlyTakeoff = (slice) => slice.depart_local.slice(11, 16) < '08:00';
const insideHours = (row) => row.slices.every((slice) => !slice.outside_hours.length);
// The odd hours that take a night: a connection through it or a landing on a later day.
const overnightReasons = ['connects at night', 'lands on a later day'];
const overnight = (slice) => slice.outside_hours.some((reason) => overnightReasons.includes(reason));
// The airline says it can't be changed; a fare with no listed rule often can.
const noChanges = (row) => row.change === changeRule.refused;
const withChildren = (offer) => offer.passengers.some((passenger) => passenger.type !== 'adult');
const cheapest = (rows) => rows.reduce((best, row) => (byPrice(row, best) < 0 ? row : best));
const totalStops = (row) => row.slices.reduce((sum, slice) => sum + slice.stops, 0);

// The kinds of bag a slice's fare lists as included; one it gives no allowance for counts as none here, so the pick weighs it as a missing bag while its words say it isn't listed.
const bagKinds = (slice) => Number(lists(slice, 'carry_on')) + Number(lists(slice, 'checked'));
// A bag on every flight, or with ifUnlisted one the fare may include. A checked bag counts, since some airlines list no carry-on beside it.
const withBag = (row, ifUnlisted = false) => row.slices.every((slice) => lists(slice, 'carry_on', ifUnlisted) || lists(slice, 'checked', ifUnlisted));
// The quickest of these rows' trips, of those Duffel gives a length for.
const quickestOf = (rows) => Math.min(...rows.map(tripMinutes).filter((length) => length !== null));
// Whether each of these rows is not far longer than the quickest of them, which is over twice as long and at least 3 hours more, as 20 hours with a night in Denver beside 2-hour nonstops (dev, 2026-10-07). A trip Duffel gives no length for never is.
function notFarLonger(rows) {
    const quickest = quickestOf(rows);
    return (row) => {
        const length = tripMinutes(row);
        return length === null || length <= 2 * quickest || length - quickest < 180;
    };
}

// The pick weighs each option as its price above the cheapest acceptable one, as a share of a reference fare, plus the weight of each thing it falls short on; the lowest score wins. The reference is that cheapest fare, but at least referenceFare in its currency, so a stop on a $150 route still costs about $100 rather than $37. Each weight is roughly what a busy traveller would pay to avoid that shortfall, as a share of the fare; the flights skill tests hold the picks they make.
const referenceFare = 400;
const weights = {
    // Each stop, each way: about $120 on a $400 fare. mostDirect has already set stops apart when the most direct cost at most twice the cheapest reasonable trip, so this weighs stops only past that cap or among trips with the same fewest stops.
    stop: 0.3,
    // Each time the trip's length goes into the quickest's, past lengthGrace: the hours a stop adds on top of the stop itself, so a stop that lands 2 hours after a $358 nonstop has to save more than $140 to be the pick.
    longer: 0.15,
    // Each way taking off or landing before 6am or after 10pm, however many of those: about the saving that puts such a flight on the cards beside ones inside normal hours, so a 5:30am flight $110 cheaper is the second pick rather than the first.
    oddHour: 0.3,
    // Each hour a connection waits past layoverGrace, each way: hours spent in an airport, at any trip length, so EVA's 14h 20m in Taipei weighs about 0.45 beside its 2h 40m connection to the same landing (prod, 2026-10-11). This is on top of longer, which counts the same hours scaled to the quickest trip and alone made those 11.5 hours weigh like one more hour on a one-hour flight.
    layover: 0.04,
    // Each way with a night connection or a later-day landing, in place of oddHour: beside acceptable's three-times cap, so a 20-hour trip with a night in Denver never beats $358 nonstops landing that evening (dev, 2026-10-07). A red-eye's late takeoff and early landing are one night, not three shortfalls, or a nonstop red-eye would lose to two stops and a night in Paris.
    overnight: 0.5,
    // Each way taking off before 8am: at about the same price, a later start.
    early: 0.05,
    // Each way with neither a carry-on nor a checked bag: 0.3 over one of them, about what a carry-on bought at the airport costs each way on the airlines that leave it out.
    noBag: 0.35,
    // Each way with a carry-on or a checked bag but not both: at about the same price, a fare with both.
    oneBag: 0.05,
    // A fare that can't be changed, or isn't refundable for free: at about the same price, one that can. Children make a no-changes fare unacceptable instead.
    noChanges: 0.05,
    notRefundable: 0.05,
};
// A way's bag shortfall by how many kinds of bag it has.
const bagWeights = [weights.noBag, weights.oneBag, 0];
// Trips within half an hour of the quickest are as quick: minutes apart are routing noise, never worth picking a smaller airport over the main one.
const lengthGrace = 30;

// The options a pick may be: fares that can be changed when children travel, at any price, then the most direct trips as mostDirect keeps them, then the reasonable ones among those.
function acceptable(rows, { children, allowed }) {
    const changeable = children ? rows.filter((row) => !noChanges(row)) : [];
    const options = changeable.length ? changeable : rows;
    const pool = reasonable(options, allowed);
    const lead = mostDirect(options, allowed, pool);
    return lead === options ? pool : reasonable(lead, allowed);
}

// The most direct trips lead whenever their cheapest costs at most this many times the cheapest reasonable trip: a user flying SFO to New York never wants a stop to save $160 on $560, but a $1,500 nonstop beside $400 connections is no real choice, and a night in Denver the pick passes over sets no price the nonstops must beat.
const directPriceCap = 2;
function mostDirect(rows, allowed, pool) {
    const fewest = Math.min(...rows.map(totalStops));
    const direct = rows.filter((row) => totalStops(row) === fewest);
    if (direct.length === rows.length) return rows;
    return cheapest(direct).price <= directPriceCap * cheapest(pool ?? reasonable(rows, allowed)).price ? direct : rows;
}

// Trips without a night connection or a later-day landing, then, unless the user said night connections are fine (a night's stop is what makes most trips long), trips not far longer than the quickest, each while the cheapest that keeps to it costs at most three times the cheapest left: past that, the others are no longer reasonable.
function reasonable(rows, allowed) {
    let pool = rows;
    const keep = (has) => {
        const kept = pool.filter(has);
        if (kept.length && cheapest(kept).price <= 3 * cheapest(pool).price) pool = kept;
    };
    keep((row) => !row.slices.some(overnight));
    if (!allowed.has('connects at night')) keep(notFarLonger(pool));
    return pool;
}

// Visits what an option falls short on, each kind (and way, for those per way) with the weight the score gives it, in the same order for every option of one kind of trip: the score adds them up, and what one option gives up beside another is where its weight is higher. A visitor rather than a list, since the score runs over every offer of a search.
function eachShortfall(row, quickest, visit) {
    const length = tripMinutes(row);
    visit('stops', undefined, weights.stop * totalStops(row));
    visit('longer', undefined, length === null ? 0 : (weights.longer * Math.max(0, length - quickest - lengthGrace)) / quickest);
    row.slices.forEach((slice, s) => {
        visit('hours', s, overnight(slice) ? weights.overnight : slice.outside_hours.length ? weights.oddHour : 0);
        visit('early', s, earlyTakeoff(slice) ? weights.early : 0);
        visit('layover', s, (weights.layover * sliceWaits.get(slice)) / 60);
    });
    visit('bags', undefined, row.slices.reduce((sum, slice) => sum + bagWeights[bagKinds(slice)], 0));
    visit('changes', undefined, noChanges(row) ? weights.noChanges : 0);
    visit('refund', undefined, row.refund === refundRule.free ? 0 : weights.notRefundable);
}

function shortfallTotal(row, quickest) {
    let total = 0;
    eachShortfall(row, quickest, (kind, s, weight) => (total += weight));
    return total;
}

function shortfalls(row, quickest) {
    const all = [];
    eachShortfall(row, quickest, (kind, s, weight) => all.push({ kind, s, weight }));
    return all;
}

// The score of any of these rows, weighed against their acceptable options and quickest trip, which it returns too.
function scorer(rows, { allowed, offerOf }) {
    const pool = acceptable(rows, { children: withChildren(offerOf(rows[0].id)), allowed });
    const [base, quickest] = [cheapest(pool).price, quickestOf(pool)];
    const reference = Math.max(base, referenceFare);
    return { pool, quickest, score: (row) => (row.price - base) / reference + shortfallTotal(row, quickest) };
}

// The acceptable option with the lowest score, and the acceptable options and quickest trip it was weighed against. search-cards.mjs's choice of cards, its report and the reader's card rows all pick through here.
function bestOf(rows, context) {
    const { pool, quickest, score } = scorer(rows, context);
    let [best, lowest] = [undefined, Infinity];
    for (const row of pool) {
        const scored = score(row);
        if (scored < lowest || (scored === lowest && byPrice(row, best) < 0)) [best, lowest] = [row, scored];
    }
    return { best, pool, quickest };
}

// Two hours quicker is time a traveller notices: enough to make a cheaper option a real alternative to a pick, and to leave a slower option off beside the same airline's.
const notableTime = 120;

// A cheaper option is a real alternative to the pick when it saves at least about $75 and 15% of the pick's price, or when the pick is 2 hours quicker, or inside normal hours where it isn't, for more than about the same price.
const tradeoffSaving = (price) => Math.max(75, price * 0.15);
function realTradeoff(best, value) {
    const saving = best.price - value.price;
    if (saving >= tradeoffSaving(best.price)) return true;
    const [mine, theirs] = [tripMinutes(best), tripMinutes(value)];
    const muchBetter = (mine !== null && theirs !== null && theirs - mine >= notableTime) || (insideHours(best) && !insideHours(value));
    return muchBetter && saving > aboutAsCheap(best.price);
}

// The options the cards lead with among alternatives: the best and, when the cheapest acceptable option is a real alternative to it, that one too.
function picksOf(rows, context) {
    const { best, pool } = bestOf(rows, context);
    const value = cheapest(pool);
    return value === best || !realTradeoff(best, value) ? [best] : [best, value];
}

const numberWords = { 1: 'one', 2: 'two', 3: 'three', 4: 'four' };
const numberWord = (count) => numberWords[count] ?? String(count);
const counted = (count, noun) => `${numberWord(count)} ${noun}${count === 1 ? '' : 's'}`;
// A place as a message names it: its city, or its airport without "International Airport" ("Denver"), since the grouped view names no city.
const placeName = (place) => (place.city_name ?? place.name).replace(/ (International )?Airport$/, '');
// A local time as a message says it: "9:05am", "5pm".
export function spokenTime(iso) {
    const [hours, minutes] = [Number(iso.slice(11, 13)), iso.slice(14, 16)];
    return `${hours % 12 || 12}${minutes === '00' ? '' : `:${minutes}`}${hours < 12 ? 'am' : 'pm'}`;
}
// A time or a length with its article: "an 8am", "an 11h 20m", "an 18h".
const withArticle = (time) => `${/^(8|11|18)\D/.test(time) ? 'an' : 'a'} ${time}`;
// A length of time as a message says it: "2 hours", "45 minutes", "1h 30m".
function spokenLength(total) {
    const [hours, mins] = [Math.floor(total / 60), total % 60];
    if (!mins) return `${hours} hour${hours === 1 ? '' : 's'}`;
    return hours ? hoursMinutes(total) : `${mins} minutes`;
}
// How much less one option costs than another, as the cards round prices, "about" when that rounds.
function savingWords(more, less) {
    const cents = Math.round(more.price * 100) - Math.round(less.price * 100);
    return `${cents % 100 ? 'about ' : ''}${money(cents / 100, currencyOf(more), false)}`;
}

// A row's stops as a message names them, way by way as its card shows them, with where: "one stop in Denver", "one stop in Portland each way", "one stop in Denver on the way out".
function stopsWords(row, offer) {
    const labels = sliceLabels(offer);
    const ways = row.slices.map((slice, s) => ({ count: slice.stops, places: ` in ${andList([...new Set(connectingPlaces(offer.slices[s]).map(placeName))])}`, on: labels[s].on }));
    const [first] = ways;
    if (ways.length > 1 && ways.every((way) => way.count === first.count && way.places === first.places)) return `${counted(first.count, 'stop')}${first.places} ${isRoundTrip(offer) ? 'each way' : 'on every leg'}`;
    return andList(ways.filter((way) => way.count).map((way) => `${counted(way.count, 'stop')}${way.places}${way.on}`));
}

// A slice's takeoff or landing, in the words of what a cheaper option gives up: a noun for "with …" and a clause for the parentheses after it.
const takeoffWords = (slice) => [`${withArticle(spokenTime(slice.depart_local))} takeoff`, `takes off at ${spokenTime(slice.depart_local)}`];
const landingWords = (slice) => [`${withArticle(spokenTime(slice.arrive_local))} landing`, `lands at ${spokenTime(slice.arrive_local)}`];
const oddWords = {
    'takes off before 6am': takeoffWords,
    'takes off after 10pm': takeoffWords,
    'lands before 6am': landingWords,
    'lands after 10pm': landingWords,
    'connects at night': () => ['a night connection', 'connects overnight'],
    'lands on a later day': (slice) => {
        const days = daysBetween(slice.depart_local, slice.arrive_local);
        return days === 1 ? ['a next-day landing', 'lands the next day'] : [`a landing ${days} days later`, `lands ${days} days later`];
    },
};

// What the cheaper of two options gives up beside the other: each shortfall it weighs more on, most first, in words from the offers' own places, times, bags and rules, as a noun ("one stop in Denver") and a clause ("lands 2 hours later").
function givesUp(cheaper, better, { offerOf, quickest }) {
    const offer = offerOf(cheaper.id);
    const labels = sliceLabels(offer);
    const newReasons = cheaper.slices.map((slice, s) => slice.outside_hours.filter((reason) => !better.slices[s].outside_hours.includes(reason)));
    // A one-way's landing says its extra time best, unless its odd hours already name that landing.
    const timeWords = () => {
        const later = cheaper.slices.length === 1 && !newReasons[0].some((reason) => reason.startsWith('lands')) ? Math.round(landing(cheaper.slices[0]) - landing(better.slices[0])) : 0;
        if (later >= lengthGrace) return [[`a landing ${spokenLength(later)} later`, `lands ${spokenLength(later)} later`]];
        // Duffel leaves some lengths out; beside one it didn't give, the extra time is the quickest's.
        const theirs = tripMinutes(better);
        const [longer, than] = [spokenLength(tripMinutes(cheaper) - (theirs ?? quickest)), theirs === null ? ' than the quickest' : ''];
        return [[`${longer} more travel${than}`, `${longer} longer${than}`]];
    };
    // Each kind of bag the other lists and the cheaper doesn't, as "no carry-on" when the cheaper lists none, "no carry-on listed" when it gives no allowance for it, and "no bags listed" when it gives none at all.
    const bagWords = () => {
        const lost = new Map();
        for (const type of Object.keys(bagNouns)) {
            cheaper.slices.forEach((slice, s) => {
                if (!lists(better.slices[s], type) || lists(slice, type)) return;
                const words = noneListed(slice) ? 'no bags listed' : `no ${bagNouns[type]}${lists(slice, type, true) ? ' listed' : ''}`;
                lost.set(words, new Set([...(lost.get(words) ?? []), s]));
            });
        }
        return [...lost].map(([words, slices]) => [`${words}${slices.size === cheaper.slices.length ? '' : ` on ${andList([...slices].map((s) => labels[s].on.replace(' on ', '')))}`}`]);
    };
    const theirs = shortfalls(better, quickest);
    // Each shortfall the cheaper weighs more on, by how much.
    const lost = shortfalls(cheaper, quickest).map((shortfall, i) => ({ ...shortfall, by: shortfall.weight - theirs[i].weight })).filter((shortfall) => shortfall.by > 0);
    const longWaits = (s) => connections(offer.slices[s]).filter(({ wait }) => wait > layoverGrace);
    const waitWords = (s) => longWaits(s).map(({ place, wait }) => [`${withArticle(hoursMinutes(wait))} wait in ${placeName(place)}${labels[s].on}`, `waits ${hoursMinutes(wait)} in ${placeName(place)}${labels[s].on}`]);
    // A long wait names its airport, so it says the stop there too, and when every stop given up is one, its words stand for the stops, at their weight: "a 14h 8m wait in Denver" needs no "one stop in Denver" beside it, and never sorts below it.
    const waitsAreStops = lost.some((shortfall) => shortfall.kind === 'stops') && cheaper.slices.every((slice, s) => !slice.stops || (longWaits(s).length === slice.stops && lost.some((shortfall) => shortfall.kind === 'layover' && shortfall.s === s)));
    const words = {
        stops: () => (waitsAreStops ? cheaper.slices.flatMap((_, s) => waitWords(s)) : [[stopsWords(cheaper, offer)]]),
        longer: timeWords,
        hours: (s) => newReasons[s].map((reason) => oddWords[reason](cheaper.slices[s]).map((text) => `${text}${labels[s].on}`)),
        early: (s) => (newReasons[s].includes('takes off before 6am') ? [] : [takeoffWords(cheaper.slices[s]).map((text) => `${text}${labels[s].on}`)]),
        bags: bagWords,
        changes: () => [['a no-changes fare', 'no changes']],
        refund: () => [["a fare that isn't refundable", 'not refundable']],
        layover: (s) => (waitsAreStops ? [] : waitWords(s)),
    };
    return lost.flatMap((shortfall) => words[shortfall.kind](shortfall.s).map(([noun, clause = noun]) => ({ weight: shortfall.by, noun, clause }))).toSorted((a, b) => b.weight - a.weight);
}

// The preferences a pick's reason may name after "cheapest" or "cheapest nonstop", in the order it reads them, and the order it tries them in: the words a person reaches for first.
const qualifierWords = { changes: "that isn't a no-changes fare", carryOn: 'with a carry-on', bag: 'with a bag included', hours: 'inside normal hours', length: "that isn't hours longer than the quickest", early: 'taking off from 8am' };
const namingOrder = ['nonstop', 'hours', 'carryOn', 'bag', 'length', 'changes', 'early'];

// Why the pick is the one, true as said: "the cheapest" with, in naming order, each preference the pick has that rules out an option cheaper than it still left, so every cheaper option lacks one named. A carry-on comes before a bag, in the words a card uses. A cheaper fare that lists no allowance for a bag may include one, so a bag never rules it out. When cheaper options share every one, the pick won on how long it takes or when it flies, or the bags they don't list, so the reason says what it costs over the cheapest of them and what that one gives up beside it ("$10 more than #4, which has a landing 1 hour later").
function reasonFor(pick, rows, { offerOf, quickest }) {
    const has = { nonstop, hours: insideHours, carryOn, bag: (row) => withBag(row), length: notFarLonger(rows), changes: (row) => !noChanges(row), early: (row) => !row.slices.some(earlyTakeoff) };
    const mayHave = { ...has, carryOn: hasBag('carry_on', true), bag: (row) => withBag(row, true) };
    let cheaper = rows.filter((row) => row.price < pick.price);
    const named = new Set();
    for (const key of namingOrder) {
        if (!has[key](pick) || cheaper.every(mayHave[key])) continue;
        named.add(key);
        cheaper = cheaper.filter(mayHave[key]);
    }
    if (cheaper.length) {
        const other = cheapest(cheaper);
        const costs = Math.round(pick.price - other.price) ? `${savingWords(pick, other)} more than` : 'about the price of';
        return { cheapest: false, words: `${costs} #${other.option}, which has ${andList(givesUp(other, pick, { offerOf, quickest }).slice(0, 2).map((give) => give.noun))}` };
    }
    const qualifiers = Object.entries(qualifierWords).filter(([key]) => named.has(key)).map(([, words]) => words);
    return { cheapest: true, words: [named.has('nonstop') ? 'cheapest nonstop' : 'cheapest', qualifiers.join(', ')].filter(Boolean).join(' ') };
}

// The words a pick's reason uses for each preference it names, as a person says them.
const qualifierSaid = { [qualifierWords.hours]: 'at a reasonable hour', [qualifierWords.length]: 'without hours of extra travel', [qualifierWords.early]: 'leaving at 8am or later' };

// What a pick adds when earlier cards of the trip hold a cheaper option the report isn't about.
const amongNewOptions = ', among the new options';

// Why a pick is the one, as the report with the cards gives it: "the cheapest nonstop", "the cheapest at a reasonable hour, among the new options".
function pickReason(why) {
    const said = Object.entries(qualifierSaid).reduce((text, [words, plain]) => text.replace(words, plain), why);
    return `${said.startsWith('cheapest') ? 'the ' : ''}${said}`;
}

// The option to recommend among options new on the cards, and why. A "cheapest" reason holds among the new options when the trip's cards hold more alternatives, which may be cheaper.
export function newestPick(shown, alternatives, { allowed, offerOf }) {
    const { best, quickest } = bestOf(shown, { allowed, offerOf });
    const why = reasonFor(best, shown, { offerOf, quickest });
    const among = alternatives.length > shown.length && why.cheapest ? amongNewOptions : '';
    return { best, why: `${why.words}${among}` };
}

// The option the report with the newest cards recommends and why. Price first, whatever else the others offer, the cheapest; earlier cards of the trip may hold a cheaper option the report isn't about. Otherwise the one cardRows marks among options leaving from the same city, or, from several cities, the same scoring across them all, so an overnight trip never wins on price alone.
export function messagePicks(newest, tripRows, { priceFirst, allowed, offerOf }) {
    if (priceFirst) {
        const best = cheapest(newest);
        return { best, why: pickReason(`cheapest${cheapest(tripRows) === best ? '' : amongNewOptions}`) };
    }
    if (new Set(newest.map((row) => journeyKey(offerOf(row.id)))).size === 1) {
        const best = newest.find((row) => row.pick);
        return { best, why: pickReason(best.pick) };
    }
    const { best, why } = newestPick(newest, tripRows, { allowed, offerOf });
    return { best, why: pickReason(why) };
}

// Why a lone option is the one, from its facts.
export function loneReason(row) {
    const reasons = [['only flight in the search', 'the only flight that fits'], ['only nonstop in the search', 'the only nonstop'], ['cheapest nonstop in the search', 'the cheapest nonstop'], ['cheapest in the search', 'the cheapest in the search']];
    // A price tied with another fare adds to its fact, so it is matched by its start.
    return reasons.find(([fact]) => row.facts.some((held) => held.startsWith(fact)))?.[1] ?? 'the closest match to what the user asked for';
}

// How far an offer is from normal hours, for choosing the closest ones when too few are inside them.
const hoursOff = (row) => row.slices.reduce((sum, slice) => sum + slice.outside_hours.length, 0);
// The band of the day a trip sets off in, so the cards spread through it.
const dayPart = (row) => ['10:00', '14:00', '18:00'].filter((from) => row.slices[0].depart_local.slice(11, 16) >= from).length;

// An option as the cards show it: the flights it puts the traveller on, by the airline operating each and its number, so codeshares that sell one flight under several airlines' numbers count once, in the cabin of each.
export const optionKey = (offer) => offer.slices.map((slice) => slice.segments.map((segment) => {
    const operator = segment.operating_carrier_flight_number ? segment.operating_carrier : segment.marketing_carrier;
    return `${operator?.iata_code ?? operator?.name}${segment.operating_carrier_flight_number ?? segment.marketing_carrier_flight_number}@${segment.departing_at}/${segment.passengers[0].cabin_class}`;
}).join(' ')).join(' | ');

// The offers to show as cards from a trip's searches, as the flights skill's Present options as cards chooses them: up to count distinct options, each at its cheapest fare and codeshares counted once, leaving out the shown ones (option keys the trip's earlier cards hold), inside normal hours while at least 3 are (else those first, then the closest outside them), led by the pick and a cheaper real alternative to it (or, price first, the cheapest) and the cheapest, then the best of each search the user asked for (each date or airport, however Duffel pairs airports in its offers), of each part of the day and of each other airline, then the cheapest left. Duffel Airways (ZZ), Duffel's test airline, only fills cards other airlines can't. An option outside normal hours that saves about $100 or a fifth over the cheapest inside them goes on too. With priceFirst the user's own words are the only hours. The odd hours allowed never count, and the offers of earlier searches count toward how each direction usually flies, as the reader's rows of the whole trip do, but are never chosen.
export function chooseOffers(offers, { count, priceFirst, allowed, shown, earlier, searchOf }) {
    const { offerOf, itineraries, real, everyStop, testAirline, tripOf } = itinerariesOf(offers, { allowed, shown, earlier, searchOf });
    // Every option may already be on the trip's cards.
    if (!everyStop.length) return { ids: [] };
    const closestHours = (a, b) => hoursOff(a) - hoursOff(b) || byPrice(a, b);
    // Fewer stops come first, trip by trip so a date or route without nonstops keeps its own lead: connections fill the cards only where the most direct trips run out, unless price comes first.
    const leading = priceFirst ? everyStop : [...groupedBy(everyStop, tripOf).values()].flatMap((rows) => mostDirect(rows, allowed));
    const lead = new Set(leading);
    const pool = everyStop.filter((row) => lead.has(row));
    const inside = pool.filter(insideHours);
    const outside = pool.filter((row) => !insideHours(row));
    const saver = !priceFirst && inside.length && outside.length ? cheapest(outside) : undefined;
    const saves = saver && cheapest(inside).price - saver.price >= notableSaving(cheapest(inside).price);
    const chosen = [];
    const add = (row) => !chosen.includes(row) && chosen.length < count && chosen.push(row);
    const context = { allowed, offerOf };
    const best = (rows) => bestOf(rows, context).best;
    if (!priceFirst && inside.length < 3) {
        [...inside, ...outside.toSorted(closestHours)].forEach(add);
    } else {
        const candidates = priceFirst ? pool : inside;
        const ranked = priceFirst ? pool : rankedOf(pool, inside, count, context);
        // The cards lead with the pick and a cheaper real alternative to it, weighed with any saver beside these.
        if (!priceFirst) picksOf(saves ? [...ranked, saver] : ranked, context).forEach(add);
        add(cheapest(candidates));
        for (const rows of groupedBy(candidates, tripOf).values()) add(best(rows));
        // A search the user asked for whose most direct flights all fall outside normal hours still gets its best one.
        const tripsShown = new Set(candidates.map(tripOf));
        for (const [trip, rows] of groupedBy(pool, tripOf)) if (!tripsShown.has(trip)) add(best(rows));
        for (const rows of [...groupedBy(candidates, dayPart)].sort(([a], [b]) => a - b).map(([, rows]) => rows)) add(best(rows));
        for (const rows of groupedBy(candidates, (row) => row.airline).values()) add(cheapest(rows));
        ranked.forEach(add);
    }
    if (chosen.length < count) everyStop.filter((row) => !lead.has(row)).toSorted((a, b) => totalStops(a) - totalStops(b) || closestHours(a, b)).forEach(add);
    if (real.length) itineraries.filter((row) => testAirline(row) && (priceFirst || inside.length < 3 || insideHours(row))).forEach(add);
    // A lone card stays the pick: the saver takes the last place only beside it.
    if (saves && count > 1 && !chosen.includes(saver)) chosen.splice(Math.min(chosen.length, count - 1), 1, saver);
    return { ids: chosen.map((row) => row.id) };
}

// The options worth weighing when the user's own words should choose the cards: every distinct itinerary at any number of stops but those undominated leaves out and the overnight or far longer trips reasonable does, best score first and at most size of them, as the cards' pick weighs price, stops, length, hours, waits, bags and fare rules. A dev search to Manila listed nine 52-hour Air France trips beside 15-hour nonstops (dev, 2026-10-12).
export function shortlist(offers, { size, allowed, shown, earlier, searchOf }) {
    const { offerOf, everyStop } = itinerariesOf(offers, { allowed, shown, earlier, searchOf });
    if (!everyStop.length) return [];
    const rows = reasonable(everyStop, allowed);
    const { score } = scorer(rows, { allowed, offerOf });
    const scores = new Map(rows.map((row) => [row, score(row)]));
    return rows.toSorted((a, b) => scores.get(a) - scores.get(b) || byPrice(a, b)).slice(0, size);
}

// A trip's options as rows, cheapest first: each distinct itinerary once at its cheapest fare, codeshares counted once, leaving out the shown ones (option keys the trip's earlier cards hold). The offers of earlier searches count toward how each direction usually flies but are never rows. With the rows of airlines other than Duffel Airways (ZZ), Duffel's test airline, and everyStop, the options the cards choose from: those rows, or Duffel Airways' when no other airline flies, without those undominated leaves out. A row's trip is the search the user asked for that found it (searchOf, by offer), whatever airports Duffel paired in it.
function itinerariesOf(offers, { allowed, shown, earlier, searchOf }) {
    const offerById = new Map(offers.map((offer) => [offer.id, offer]));
    const offerOf = (id) => offerById.get(id);
    const seen = new Set(shown);
    const itineraries = rowsOf([...offers, ...earlier], new Set(offerById.keys()), allowed).filter((row) => {
        const key = optionKey(offerOf(row.id));
        return !seen.has(key) && seen.add(key);
    });
    const testAirline = (row) => isTestAirline(offerOf(row.id));
    const tripOf = (row) => searchOf(offerOf(row.id));
    const real = itineraries.filter((row) => !testAirline(row));
    return { offerOf, itineraries, real, everyStop: undominated(real.length ? real : itineraries, tripOf), testAirline, tripOf };
}

// These rows, in their order, without those another of the same airline's beats on the same searched trip between the same airports: at least 2 hours quicker, no pricier and no worse on anything else the score weighs. No one wants EVA's noon with 14 hours in Taipei beside its 11:30pm with 2h 40m to the same landing at the same price (prod, 2026-10-11). Another airline's option stays, as one the user may fly for its miles, and so does one that saves no real time, whose takeoff may fit their day better.
function undominated(rows, tripOf) {
    const quickest = quickestOf(rows);
    const measured = new Map(rows.map((row) => [row, { length: tripMinutes(row), weights: shortfalls(row, quickest).map((shortfall) => shortfall.weight), group: `${row.airline}|${tripOf(row)}|${row.slices.map((slice) => slice.route).join(' ')}` }]));
    const groups = groupedBy(rows, (row) => measured.get(row).group);
    const beats = (other, row) => {
        const [theirs, mine] = [measured.get(other), measured.get(row)];
        return theirs.length !== null && mine.length !== null && mine.length - theirs.length >= notableTime && other.price <= row.price && theirs.weights.every((weight, i) => weight <= mine.weights[i]);
    };
    return rows.filter((row) => !groups.get(measured.get(row).group).some((other) => beats(other, row)));
}

// The most direct options the pick and the places left after each kind of option has its best choose among when price doesn't come first, best score first: those inside normal hours, and each outside them that scores better than the inside option that would take the last place, as hours weigh in the score rather than keep an option off. Each date, part of the day and airline still gets its best from inside normal hours, so a 2:18pm landing at 10:59pm never takes the afternoon's place from a noon flight at its price (dev, 2026-10-12).
function rankedOf(pool, inside, count, context) {
    const { score } = scorer(pool, context);
    const scores = new Map(pool.map((row) => [row, score(row)]));
    const lastPlace = inside.map((row) => scores.get(row)).toSorted((a, b) => a - b)[Math.min(count, inside.length) - 1];
    return pool.filter((row) => insideHours(row) || scores.get(row) < lastPlace).toSorted((a, b) => scores.get(a) - scores.get(b) || byPrice(a, b));
}

function groupedBy(rows, keyOf) {
    const groups = new Map();
    for (const entry of rows) {
        const key = keyOf(entry);
        (groups.get(key) ?? groups.set(key, []).get(key)).push(entry);
    }
    return groups;
}

// Each cards.json a render wrote, with its file, the newest render, and the offers and booking terms of each saved search its options came from and of every search the caller already loaded, which the cards' claims count too. A search can be tens of MB, so each is read once and only what's needed is kept.
export function readCardSet(cardsFiles, searched = []) {
    const renders = cardsFiles.map((file) => ({ file, options: JSON.parse(readFileSync(file, 'utf8')).options }));
    // Each render numbers on after the trip's earlier ones, so the newest lists the highest option number.
    const last = Math.max(...renders.flatMap((render) => render.options.map((entry) => entry.option)));
    const newest = renders.find((render) => render.options.some((entry) => entry.option === last));
    const byFile = new Map(searched.map((search) => [search.file, search]));
    for (const file of renders.flatMap((render) => render.options.map((entry) => entry.search_file))) if (!byFile.has(file)) byFile.set(file, loadSearch(file));
    return { renders, newest, searches: [...byFile.values()] };
}

// The summary rows of the options renders put on the cards, in option order and numbered, with what a message about them can claim: `facts`, the extremes each holds on the cards and in the searches, `vs`, how it differs from every alternative on the cards, and `pick`, why the option to recommend among each set of alternatives on the newest cards is the one. Duffel Airways (ZZ), the test airline, counts in the searches only when it is on the cards.
export function cardRows({ renders, newest: newestRender, searches }, allowed = new Set()) {
    const options = renders.flatMap((render) => render.options);
    // Each trip numbers its options from 1, so one number on two flights means the files mix trips.
    const idByOption = new Map(options.map((entry) => [entry.option, entry.id]));
    const clash = options.find((entry) => idByOption.get(entry.option) !== entry.id);
    if (clash) throw new Error(`option ${clash.option} names two flights in ${renders.map((render) => render.file).join(' ')}: pass only the cards files of the trip the user is looking at`);
    const offers = searches.flatMap((search) => search.offers);
    const offerById = new Map(offers.map((offer) => [offer.id, offer]));
    const rowById = new Map(rowsOf(offers, undefined, allowed).map((entry) => [entry.id, entry]));
    const rows = options.map((entry) => {
        if (!rowById.has(entry.id)) throw new Error(`option ${entry.option}'s offer ${entry.id} is not in ${entry.search_file}`);
        const numbered = { ...rowById.get(entry.id), option: entry.option, airports: airportNames(offerById.get(entry.id)) };
        rowById.set(entry.id, numbered);
        return numbered;
    });
    const testAirline = (entry) => isTestAirline(offerById.get(entry.id));
    const testAirlineShown = rows.some(testAirline);
    const tripOf = (entry) => tripKey(offerById.get(entry.id));
    const journeyOf = (entry) => journeyKey(offerById.get(entry.id));
    // Searches of one trip, with normal hours beside the user's own windows, return the same fares under other ids, so the searches count each once, its copy on the cards first.
    const searched = new Map();
    for (const entry of [...rows, ...rowById.values()]) if (!searched.has(fareKey(entry))) searched.set(fareKey(entry), entry);
    const pools = groupedBy([...searched.values()].filter((entry) => testAirlineShown || !testAirline(entry)), tripOf);
    const [trips, journeys] = [groupedBy(rows, tripOf), groupedBy(rows, journeyOf)];
    const claimed = rows.map((entry) => {
        const labels = sliceLabels(offerById.get(entry.id));
        const [trip, alternatives] = [trips.get(tripOf(entry)), journeys.get(journeyOf(entry))];
        return { ...entry, facts: standings(entry, labels, { trip, alternatives, pool: pools.get(tripOf(entry)) }), vs: differences(entry, labels, { trip, alternatives }) };
    });
    // The pick goes with the newest cards.
    const newest = new Set(newestRender.options.map((entry) => entry.option));
    for (const [journey, shown] of groupedBy(claimed.filter((entry) => newest.has(entry.option)), journeyOf)) {
        if (shown.length < 2) continue;
        const { best, why } = newestPick(shown, journeys.get(journey), { allowed, offerOf: (id) => offerById.get(id) });
        best.pick = why;
    }
    return claimed;
}

// The step after reading a search's rows, which the flights skill's head and the search result's Next: line give too: rows reach the user as cards, before any browser comparison, and a read for a follow-up names options already on them.
const nextStep = (files) => `Next: show options the user hasn't seen as cards now, never as a text list and before any browser comparison: run \`node /skills/platform/flights/search-cards.mjs --offers ${files.join(',')} --out-dir /downloads/flights\` with the trip's flags from the flights skill (add any other search file of this trip to --offers), which picks the options, renders the cards and writes the report, and do what it prints. Cards that refine this trip number on with --after, as the flights skill's Present options as cards says.`;

// The trip the cards show, for the parent's notes: every airport the trip's options leave from and fly to, which both search views name, and the day when every option leaves on it ("LHR to JFK/EWR, Nov 19"). A parent that read "SFO to PAE" beside cards landing at Seattle-Tacoma too sent the cards back to be reconciled (dev, 2026-10-07).
export function tripWords({ renders, newest, searches }) {
    const offerById = new Map(searches.flatMap((search) => search.offers).map((offer) => [offer.id, offer]));
    const outs = renders.flatMap((render) => render.options).map((entry) => offerById.get(entry.id).slices[0].segments);
    const airports = (end) => [...new Set(outs.map(end))].join('/');
    const back = isRoundTrip(offerById.get(newest.options[0].id)) ? ' and back' : '';
    const route = `${airports((out) => out[0].origin.iata_code)} to ${airports((out) => out.at(-1).destination.iata_code)}${back}`;
    const days = new Set(renders.flatMap((render) => render.options).map((entry) => entry.departs[0].slice(0, 10)));
    return days.size === 1 ? `${route}, ${monthDay([...days][0])}` : route;
}

// What the parent's message with the cards holds, in the report: main writes every message the user reads, from the report's facts. An agent that wrote the message with the cards from other parts of the skill sent a family a route recap, two paragraphs and a question.
export const messageToWrite = "Message to write: send the user these cards in one send with one short sentence: your pick by number and why, from the Pick line, and, when there's a Not searched yet line, an offer to look at it. Nothing else: no airline, price, times or bags the cards already show, no caveats, no count of the options, no question.";

// A lone option's card has no number (cards.mjs numbers a card only beside others), so its message says why it's the one without one.
export const loneMessageToWrite = "Message to write: send the user this card in one send with one short sentence saying why it's the one, from the Why this one line, and, when there's a Not searched yet line, an offer to look at it. Nothing else: no option number, since the card shows none, no airline, price, times or bags the card already shows, no caveats, no question.";

// The step after printing the card rows, which the flights skill's Present options as cards gives too, after how a booking here is paid from the searches' own text. Its notes name the numbers these cards took, since a parent holding two trips' cards once asked the user which "#5" they meant; options found later in the browser number on from them.
function cardsStep({ renders, newest, searches }, rows, attachmentsOut) {
    const terms = searches.flatMap((search) => search.terms);
    const canBook = terms.length > 0;
    const lone = newest.options.length === 1;
    const pick = lone
        ? `"Why this one: <why it's the one, from its facts, such as the only flight that fits>"${canBook ? ", and, when you already hold every traveler's details from earlier in this conversation, the pick reply's facts from a read of the offer, as the flights skill's Present options as cards says, with a Message to write line that gives them and asks only the decision still open in place of the one below" : ''}`
        : `"${pickExample(rows, newest, searches)}" from the rows' pick, or the option the user's words point to with why in their terms`;
    const numbers = renders.flatMap((render) => render.options.map((entry) => entry.option));
    const [first, last] = [Math.min(...numbers), Math.max(...numbers)];
    return [
        ...new Set(terms),
        optionNumbersLine(first, last, `(${tripWords({ renders, newest, searches })})`),
        `Next: send the parent the cards with \`${attachmentsOut ? `--attachments-file ${attachmentsOut}` : `--attachments "$(jq -r .attachments ${newest.file})"`}\` and a report starting "Cards for the user", then ${pick}, a "Not searched yet:" line naming anything the user asked about that wasn't searched, and this line as it is: "${lone ? loneMessageToWrite : messageToWrite}" End your notes with the Option numbers: line as printed. Options for this trip you find later in the browser number on from #${last + 1}, as browser-options.mjs prints them.`,
    ].join('\n');
}

// The report's Pick line, which cards.go reads the pick from: "Pick: #2, the cheapest nonstop".
export const pickLine = ({ best, why }) => `Pick: #${best.option}, ${why}`;

// The Pick line of the report with the newest cards, as search-cards.mjs writes it from the same rows.
function pickExample(rows, newest, searches) {
    const offerById = new Map(searches.flatMap((search) => search.offers).map((offer) => [offer.id, offer]));
    const shown = rows.filter((row) => newest.options.some((entry) => entry.option === row.option));
    return pickLine(messagePicks(shown, rows, { priceFirst: false, allowed: new Set(), offerOf: (id) => offerById.get(id) }));
}

function cli() {
    const arg = (name) => {
        const index = process.argv.indexOf(`--${name}`);
        return index === -1 ? undefined : process.argv[index + 1];
    };
    const flag = (name) => process.argv.includes(`--${name}`);
    if (flag('cards')) {
        if (flag('offers')) throw new Error(usage);
        const cardSet = readCardSet(flagValues(process.argv, '--cards'));
        const rows = cardRows(cardSet);
        // Two-box: the send runs in the tools box, where the cards file isn't, so the list goes to a file it reads with --attachments-file.
        const attachmentsOut = arg('attachments-out');
        if (flag('attachments-out') && !attachmentsOut?.startsWith('/')) throw new Error('--attachments-out needs an absolute path, such as /tmp/cards.attachments');
        if (attachmentsOut) writeFileSync(attachmentsOut, `${JSON.parse(readFileSync(cardSet.newest.file, 'utf8')).attachments}\n`);
        return { items: rows, notice: cardsStep(cardSet, rows, attachmentsOut) };
    }
    const searches = arg('offers');
    const selectors = ['first', 'all', 'ids'].filter(flag);
    if (!searches || selectors.length !== 1) throw new Error(usage);
    const files = searches.split(',');
    if (['first', 'all'].includes(selectors[0])) {
        if (flag('full')) throw new Error('--full prints whole offers only for --ids: a whole search can be tens of MB');
        const first = Number(arg('first'));
        if (flag('first') && !(first > 0)) throw new Error('--first needs how many rows to print, such as --first 10');
        const rows = summaryRows(files);
        // The saved search's own notes, about coverage and the step after it, are in the file, where the agent never reads them.
        const notice = rows.length ? nextStep(files) : `No offers in ${files.join(', ')}: native search doesn't cover every airline or route, so check Google Flights in the browser before saying there are no flights`;
        return { items: flag('all') ? rows : rows.slice(0, first), notice };
    }
    const ids = arg('ids').split(',');
    const found = flag('full') ? findOffers(files, ids) : new Map(summaryRows(files, new Set(ids)).map((entry) => [entry.id, entry]));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) throw new Error(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in ${files.join(', ')}`);
    return { items: flag('full') ? ids.map((id) => found.get(id).offer) : [...found.values()] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        const { items, notice } = cli();
        // One row or offer per line, so a filter's output stays readable and jq still reads it.
        console.log(`[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`);
        // After the rows, so output merged into a jq filter still yields them before the note.
        if (notice) console.error(notice);
    } catch (error) {
        console.error(error.message);
        process.exit(2);
    }
}
