// Flight cards for the Files renderer, following the "Multi flight card" design.
// planCards picks the layout from the offers; the default export draws one card of that plan.
import { existsSync, readFileSync } from 'node:fs';
import { allowance, andList, bagCount, bagsNotListed, changeRule, duration, findOffers, hoursMinutes, money, refundRule, stopCount } from './search.mjs';

export { hoursMinutes, money, stopCount };

const maxCards = 5;
const perCard = { oneWay: 3, roundTrip: 2, multiCity: 1 };
// How many options fit one card: list rows of one flight each when the card shows only the way out.
const rowsPerCard = (slices, outboundOnly) => (outboundOnly || slices === 1 ? perCard.oneWay : slices === 2 ? perCard.roundTrip : perCard.multiCity);
// The most options one message's cards hold, laid out as planCards does by default.
export const maxOptions = (slices) => maxCards * rowsPerCard(slices, false);
const ink = 'var(--ds-ink)';
const secondary = 'var(--ds-ink-2)';
const tertiary = 'var(--ds-ink-3)';
const divider = 'var(--ds-hairline)';
const tableRule = 'rgb(235,229,224)';
const raised = 'var(--ds-raised)';
const teal = 'var(--ds-teal)';
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortNames = { AA: 'American', AS: 'Alaska', B6: 'JetBlue', DL: 'Delta', F9: 'Frontier', HA: 'Hawaiian', NK: 'Spirit', UA: 'United', WN: 'Southwest', JX: 'Starlux', BR: 'EVA Air', PD: 'Porter', AC: 'Air Canada', KE: 'Korean Air', BA: 'British Airways', AF: 'Air France', CI: 'China Airlines', JL: 'JAL', LH: 'Lufthansa', LX: 'SWISS', KL: 'KLM', AR: 'Aerolíneas', SK: 'SAS', TK: 'Turkish', SQ: 'Singapore', CX: 'Cathay', QR: 'Qatar', EY: 'Etihad', NH: 'ANA', QF: 'Qantas', AM: 'Aeroméxico', LA: 'LATAM', TP: 'TAP', EI: 'Aer Lingus', VA: 'Virgin Australia' };
// The design system's AirplaneUpTakeoff icon at 16px.
const takeoffPaths = [
    ['translate(1.75 4.81)', 'M 0 2.46L-0.26 1.76C-0.47 1.84 -0.64 2.01 -0.71 2.23C-0.78 2.45 -0.75 2.69 -0.62 2.88L0 2.46ZM1.96 1.74L2.22 2.44L2.22 2.44L1.96 1.74ZM2.81 1.81L2.43 2.46L2.43 2.46L2.81 1.81ZM5.03 3.13L5.42 2.48L5.03 3.13ZM16.19 0.03L16.06 0.77L16.06 0.77L16.19 0.03ZM18.42 0.44L18.55 -0.29L18.55 -0.29L18.42 0.44ZM1.96 6.77L1.30 6.42L1.30 6.42L1.96 6.77ZM2.36 6.02L3.02 6.37C3.15 6.13 3.14 5.84 2.99 5.61L2.36 6.02ZM6.77 3.28L6.51 2.58L6.51 2.58L6.77 3.28ZM13.75 5.53L13.47 4.83C13.30 4.90 13.16 5.03 13.08 5.19L13.75 5.53ZM11.71 9.53L12.38 9.87L12.38 9.87L11.71 9.53ZM11.17 10.01L10.91 9.31L10.91 9.31L11.17 10.01ZM8.25 7.60L8.99 7.51C8.96 7.29 8.83 7.08 8.63 6.96C8.44 6.84 8.20 6.82 7.98 6.90L8.25 7.60ZM15.12 0.13L15.39 0.83L15.39 0.83L15.12 0.13ZM2.02 7.86L2.71 7.58L2.71 7.58L2.02 7.86ZM1.92 7.61L2.61 7.33L2.61 7.33L1.92 7.61ZM4.58 8.99L4.32 8.28L4.32 8.28L4.58 8.99ZM18.73 3.53L19.01 4.23L19.01 4.23L18.73 3.53ZM9.84 10.51L9.58 9.80L9.84 10.51ZM8.5 9.69L7.75 9.78L7.75 9.78L8.5 9.69ZM0 2.46L0.26 3.17L2.22 2.44L1.96 1.74L1.70 1.03L-0.26 1.76L0 2.46ZM2.81 1.81L2.43 2.46L4.65 3.77L5.03 3.13L5.42 2.48L3.2 1.17L2.81 1.81ZM16.19 0.03L16.06 0.77L18.28 1.17L18.42 0.44L18.55 -0.29L16.33 -0.70L16.19 0.03ZM1.96 6.77L2.63 7.12L3.02 6.37L2.36 6.02L1.70 5.67L1.30 6.42L1.96 6.77ZM2.36 6.02L2.99 5.61L0.62 2.05L0 2.46L-0.62 2.88L1.74 6.44L2.36 6.02ZM5.03 3.13L4.65 3.77C5.37 4.20 6.24 4.28 7.03 3.99L6.77 3.28L6.51 2.58C6.15 2.71 5.75 2.68 5.42 2.48L5.03 3.13ZM13.75 5.53L13.08 5.19L11.05 9.19L11.71 9.53L12.38 9.87L14.41 5.87L13.75 5.53ZM11.17 10.01L10.91 9.31L9.58 9.80L9.84 10.51L10.1 11.21L11.43 10.72L11.17 10.01ZM8.5 9.69L9.24 9.60L8.99 7.51L8.25 7.60L7.50 7.69L7.75 9.78L8.5 9.69ZM6.77 3.28L7.03 3.99C9.05 3.24 13.81 1.43 15.39 0.83L15.12 0.13L14.85 -0.57C13.28 0.03 8.52 1.83 6.51 2.58L6.77 3.28ZM2.02 7.86L2.71 7.58L2.61 7.33L1.92 7.61L1.22 7.89L1.32 8.14L2.02 7.86ZM4.58 8.99L4.84 9.69L8.51 8.31L8.25 7.60L7.98 6.90L4.32 8.28L4.58 8.99ZM13.75 5.53L14.02 6.23L19.01 4.23L18.73 3.53L18.45 2.84L13.47 4.83L13.75 5.53ZM11.71 9.53L11.05 9.19C11.02 9.25 10.97 9.29 10.91 9.31L11.17 10.01L11.43 10.72C11.84 10.57 12.18 10.26 12.38 9.87L11.71 9.53ZM19.75 2.03L19 2.03C19 2.39 18.78 2.71 18.45 2.84L18.73 3.53L19.01 4.23C19.91 3.87 20.5 3 20.5 2.03L19.75 2.03ZM2.02 7.86L1.32 8.14C1.88 9.53 3.44 10.22 4.84 9.69L4.58 8.99L4.32 8.28C3.68 8.52 2.97 8.21 2.71 7.58L2.02 7.86ZM18.42 0.44L18.28 1.17C18.69 1.25 19 1.61 19 2.03L19.75 2.03L20.5 2.03C20.5 0.88 19.68 -0.09 18.55 -0.29L18.42 0.44ZM16.19 0.03L16.33 -0.70C15.83 -0.79 15.33 -0.75 14.85 -0.57L15.12 0.13L15.39 0.83C15.60 0.75 15.83 0.72 16.06 0.77L16.19 0.03ZM1.96 6.77L1.30 6.42C1.06 6.87 1.03 7.41 1.22 7.89L1.92 7.61L2.61 7.33C2.59 7.26 2.59 7.19 2.63 7.12L1.96 6.77ZM1.96 1.74L2.22 2.44C2.29 2.41 2.37 2.42 2.43 2.46L2.81 1.81L3.2 1.17C2.74 0.90 2.19 0.85 1.70 1.03L1.96 1.74ZM9.84 10.51L9.58 9.80C9.42 9.86 9.26 9.76 9.24 9.60L8.5 9.69L7.75 9.78C7.89 10.90 9.03 11.60 10.1 11.21L9.84 10.51 Z'],
    ['translate(2.75 19.25)', 'M 0 -0.75C-0.41 -0.75 -0.75 -0.41 -0.75 0C-0.75 0.41 -0.41 0.75 0 0.75L0 0L0 -0.75ZM18.5 0.75C18.91 0.75 19.25 0.41 19.25 0C19.25 -0.41 18.91 -0.75 18.5 -0.75L18.5 0L18.5 0.75ZM0 0L0 0.75L18.5 0.75L18.5 0L18.5 -0.75L0 -0.75L0 0 Z'],
];

function arg(name) {
    const index = process.argv.indexOf(`--${name}`);
    return index === -1 ? undefined : process.argv[index + 1];
}

// firstOption is the number the earliest option shows: 1 for a new trip, or one past the last option its earlier cards showed.
export function loadPicks(offersArg, picksPath, firstOption) {
    if (!offersArg || !picksPath) throw new Error('needs --offers <search.json[,more.json]> and --picks <picks.json>');
    const picks = JSON.parse(readFileSync(picksPath, 'utf8'));
    const sources = findOffers(offersArg.split(','), picks.offers);
    const missing = picks.offers.find((id) => !sources.has(id));
    if (missing) throw new Error(`offer ${missing} is not in ${offersArg}; pick ids from the saved search files`);
    return picksFrom(sources, picks, firstOption);
}

// The picks in option order from sources, each picked offer by id with its search's offer request id and file, as findOffers gives them.
export function picksFrom(sources, picks, firstOption) {
    const offers = picks.offers.map((id) => sources.get(id).offer);
    // Option numbers follow takeoff time, earliest first; the cheaper fare wins a tie.
    const takeoffs = (offer) => offer.slices.map((slice) => slice.segments[0].departing_at).join('|');
    offers.sort((a, b) => takeoffs(a).localeCompare(takeoffs(b)) || Number(a.total_amount) - Number(b.total_amount));
    // Card plans count offers from 1; number(n) is what option n shows.
    return { layout: picks.layout ?? 'auto', offers, sources, number: (n) => n + firstOption - 1 };
}

// The flights an offer flies as one key: each by its airline (by name when Duffel gives it no IATA code), number and takeoff.
export function flightsKey(offer) {
    return offer.slices.flatMap((slice) => slice.segments.map((s) => `${s.marketing_carrier.iata_code ?? s.marketing_carrier.name}${s.marketing_carrier_flight_number}@${s.departing_at}`)).join('|');
}

export function sameFlights(a, b) {
    return flightsKey(a) === flightsKey(b);
}

function balanced(total, size) {
    const count = Math.ceil(total / size);
    return Array.from({ length: count }, (_, i) => Math.floor(total / count) + (i < total % count ? 1 : 0));
}

// Returns one entry per image: the card kind, the 1-based option numbers it shows, and its pixel height.
export function planCards(picks) {
    const kinds = planKinds(picks);
    const slices = picks.offers[0].slices.length;
    return kinds.map((card) => ({ ...card, height: planHeight(card.kind, slices) }));
}

// Every card is the same height, so a message's cards line up whatever their layout or option count; a round-trip list's two rows with dates both ways need the most. Multi-city legs run flat to fit it, and only a trip of more legs than that holds grows, rather than clip a flight: a single itinerary past three legs by a section each, a list row past four by a connecting leg's 94px (date, clocks and route) and the 14px between legs each.
const cardHeight = 636;

function planHeight(kind, slices) {
    if (kind === 'multiCitySingle') return cardHeight + Math.max(0, slices - 3) * 160;
    if (kind === 'multiCityList') return cardHeight + Math.max(0, slices - 4) * 108;
    return cardHeight;
}

function planKinds({ layout, offers }) {
    const n = offers.length;
    if (n < 1) throw new Error('picks must list at least one offer');
    const slices = offers[0].slices.length;
    if (offers.some((offer) => offer.slices.length !== slices)) throw new Error('every picked offer must have the same trip shape (all one-way or all round trip)');
    if (layout === 'classes') {
        const groups = [];
        offers.forEach((offer, i) => {
            const group = groups.find((g) => sameFlights(offers[g[0] - 1], offer));
            if (group) group.push(i + 1);
            else groups.push([i + 1]);
        });
        if (groups.length > maxCards) throw new Error(`layout "classes" makes one card per itinerary; ${groups.length} itineraries is more than the ${maxCards} images one message carries`);
        const crowded = groups.find((g) => g.length > 4);
        if (crowded) throw new Error(`layout "classes" shows at most 4 fares per itinerary; one itinerary has ${crowded.length}`);
        if (groups.every((g) => g.length === 1)) throw new Error('layout "classes" compares fares for the same flights, but every picked offer is a different itinerary; leave layout out to list them');
        return groups.map((options) => ({ kind: 'classes', options }));
    }
    if (layout === 'outbound' && slices < 2) throw new Error('layout "outbound" is for round trips; one-way results already show one leg');
    if (!['auto', 'outbound'].includes(layout)) throw new Error(`unknown layout "${layout}"; use auto, outbound or classes`);
    if (n === 1 && layout === 'auto') return [{ kind: slices === 1 ? (stopCount(offers[0].slices[0]) ? 'singleStops' : 'single') : slices === 2 ? 'roundTripSingle' : 'multiCitySingle', options: [1] }];
    const outboundOnly = layout === 'outbound' || slices === 1;
    const rows = rowsPerCard(slices, outboundOnly);
    const sizes = balanced(n, rows);
    if (sizes.length > maxCards) throw new Error(`${n} options need ${sizes.length} cards, but one message carries ${maxCards} images; pick at most ${maxCards * rows}`);
    let next = 1;
    // A round trip left alone on the last card gets the design's one-option round-trip card, numbered, rather than a half-empty list.
    return sizes.map((size) => ({ kind: outboundOnly ? 'oneWayList' : slices === 2 ? (size === 1 ? 'roundTripSingle' : 'roundTripList') : 'multiCityList', options: Array.from({ length: size }, () => next++) }));
}

export function wallClock(iso) {
    const [date, time] = iso.split('T');
    const [y, m, d] = date.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);
    return { day: Date.UTC(y, m - 1, d), hh, mm };
}

// Both ends of a connection are local times at the same airport, so wall-clock minutes subtract cleanly.
export function wallMinutes(iso) {
    const { day, hh, mm } = wallClock(iso);
    return day / 60000 + hh * 60 + mm;
}

// What a trip already showed, from --after's values: its cards files, which it lists, or the last option number shown, which the Option numbers: line in the task agent's notes gives. A glob that matched nothing, its * left in, is skipped, so that number stands in for cards files a replaced sandbox lost; anything else unreadable is refused, never numbered from 1 again.
export function shownOptions(after) {
    const shown = { last: 0, days: new Set(), files: [] };
    try {
        for (const value of after) {
            if (/^\d+$/.test(value)) shown.last = Math.max(shown.last, Number(value));
            else if (!value.includes('*') || existsSync(value)) {
                shown.files.push(value);
                for (const entry of JSON.parse(readFileSync(value, 'utf8')).options) {
                    shown.last = Math.max(shown.last, entry.option);
                    for (const departs of entry.departs) shown.days.add(departs.slice(0, 10));
                }
            }
        }
        if (!(Number.isInteger(shown.last) && shown.last >= 1)) throw new Error(`no option number in ${after.join(' ')}`);
    } catch (error) {
        throw new Error(`--after needs the trip's cards files, saved by earlier renders, or the last option number shown, as your notes' Option numbers: line gives it: ${error.message}`);
    }
    return shown;
}

export function dayLabel(iso, withYear = false) {
    const date = new Date(wallClock(iso).day);
    return `${weekdays[date.getUTCDay()]} ${date.getUTCDate()} ${months[date.getUTCMonth()]}${withYear ? ` ${date.getUTCFullYear()}` : ''}`;
}

export function clock(iso, fromIso) {
    const { day, hh, mm } = wallClock(iso);
    const days = Math.round((day - wallClock(fromIso).day) / 86400000);
    return `${hh % 12 || 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}${days !== 0 ? ` ${days > 0 ? '+' : ''}${days}d` : ''}`;
}

// A label with the slice's duration after it, or alone when Duffel gives none.
export function withDuration(label, slice) {
    return [label, duration(slice.duration)].filter(Boolean).join(', ');
}

function via(slice) {
    return slice.segments.slice(0, -1).map((segment) => segment.destination.iata_code).join(', ');
}

export function stopsLabel(slice, joiner = ', ') {
    const count = stopCount(slice);
    if (count === 0) return 'Nonstop';
    return `${count} stop${count > 1 ? 's' : ''}${via(slice) ? `${joiner}${via(slice)}` : ''}`;
}

// "1 stop, 17h 55m": the count and the total time, for cards that draw each stop.
export function stopsTotal(slice) {
    const count = stopCount(slice);
    return withDuration(count ? `${count} stop${count > 1 ? 's' : ''}` : 'Nonstop', slice);
}

// The airports a slice touches in order: its ends, each change of plane with the wait there (and the airport it leaves from when that differs), and each technical stop, where travellers stay on board.
export function stopNodes(slice) {
    const nodes = [{ code: slice.segments[0].origin.iata_code }];
    slice.segments.forEach((segment, i) => {
        for (const stop of segment.stops ?? []) nodes.push({ code: stop.airport.iata_code, stop: true });
        const next = slice.segments[i + 1];
        if (!next) return;
        const [arrive, leave] = [segment.destination.iata_code, next.origin.iata_code];
        nodes.push({ code: arrive, ...(arrive === leave ? {} : { leave }), stop: true, layover: wallMinutes(next.departing_at) - wallMinutes(segment.arriving_at) });
    });
    nodes.push({ code: slice.segments.at(-1).destination.iata_code });
    return nodes;
}

// Past two stops the labels would collide, so only the airports are named.
function timedStops(nodes) {
    return nodes.length - 2 < 3;
}

function layover(node) {
    return node.leave ? `${hoursMinutes(node.layover)} to change from ${node.code} to ${node.leave}` : `${hoursMinutes(node.layover)} in ${node.code}`;
}

// Each change of plane and its wait. Technical stops are left to the note, which says travellers stay on board.
export function layovers(slice) {
    const changes = stopNodes(slice).filter((node) => node.layover != null);
    return changes.length ? changes.map(layover).join(', ') : 'None, no change of plane';
}

function roundTripStops([out, back]) {
    const [a, b] = [stopCount(out), stopCount(back)];
    if (a === 0 && b === 0) return 'Nonstop';
    if (a === 0) return `${b} stop${b > 1 ? 's' : ''} back`;
    if (b === 0) return `${a} stop${a > 1 ? 's' : ''} out`;
    if (a === b) return `${a} stop${a > 1 ? 's' : ''} each way${via(out) && via(out) === via(back) ? `, ${via(out)}` : ''}`;
    return `${a} stop${a > 1 ? 's' : ''} out, ${b} back`;
}

function multiCityStops(slices) {
    const counts = slices.map(stopCount);
    if (counts.every((c) => c === 0)) return 'Nonstop all legs';
    const total = counts.reduce((a, b) => a + b, 0);
    return `${total} stop${total !== 1 ? 's' : ''} total`;
}

export function capitalized(text) {
    return text[0].toUpperCase() + text.slice(1);
}

export function sentenceCase(text) {
    return text && text === text.toUpperCase() ? text[0] + text.slice(1).toLowerCase() : text;
}

export function airline(offer) {
    return shortNames[offer.owner.iata_code] ?? offer.owner.name;
}

export function carrierName(carrier) {
    return shortNames[carrier.iata_code] ?? carrier.name;
}

export function segmentName(segment, offer) {
    return `${carrierName(segment.marketing_carrier) ?? airline(offer)} ${Number(segment.marketing_carrier_flight_number)}`;
}

export function flightName(slice, offer) {
    return segmentName(slice.segments[0], offer);
}

// Every flight a slice takes, for a card that heads the slice with them.
function flightNames(slice, offer) {
    return slice.segments.map((segment) => segmentName(segment, offer)).join(', ');
}

export function cabin(offer, slice = offer.slices[0]) {
    return sentenceCase(slice.segments[0].passengers[0]?.cabin_class_marketing_name) ?? 'Economy';
}

// The fare brand without the airline's name in front ("Main Basic" from "Delta Main Basic").
export function brand(offer, slice = offer.slices[0]) {
    const name = slice.fare_brand_name;
    if (!name) return undefined;
    const prefix = [offer.owner.name, airline(offer)].map((n) => `${n} `).find((p) => name.startsWith(p));
    return prefix ? name.slice(prefix.length) : name;
}

// "Economy, Main", or the brand alone when it already names the cabin ("Economy Light").
export function fare(offer, slice = offer.slices[0]) {
    const [c, b] = [cabin(offer, slice), brand(offer, slice)];
    if (!b || b === c) return c;
    return b.startsWith(c) ? b : `${c}, ${b}`;
}

function marketingNames(slices) {
    return [...new Set(slices.flatMap((slice) => slice.segments.map((s) => carrierName(s.marketing_carrier))))];
}

function sellsOwnFlights(offer, slices = offer.slices) {
    return slices.some((slice) => slice.segments.some((s) => s.marketing_carrier.iata_code === offer.owner.iata_code));
}

// Whose flights a row is, for an airline that sells only another's.
function flownBy(offer) {
    const names = marketingNames(offer.slices);
    return `Flown by ${andList(names)}`;
}

// For cards headed by flight numbers, which name the flying airline, not the one the ticket is bought from.
function soldBy(offer) {
    return sellsOwnFlights(offer) ? undefined : `Sold by ${airline(offer)}`;
}

// Where an option found on a site was priced ("On Google Flights"), so its card never reads as one booked here at that price; nothing for Duffel's offers.
function pricedOn(offer) {
    return offer.browser && `On ${offer.browser.site}`;
}

// The airlines flying segments sold under another airline's code, and whether every segment is one of them.
function otherOperators(slices) {
    const segments = slices.flatMap((slice) => slice.segments);
    const others = segments.filter((s) => s.operating_carrier?.iata_code && s.operating_carrier.iata_code !== s.marketing_carrier.iata_code);
    return { names: [...new Set(others.map((s) => carrierName(s.operating_carrier)))], all: others.length === segments.length };
}

const firstAllowance = (offer) => allowance(offer.slices[0].segments[0].passengers[0]);

// A site's option names its bags in its own words, or not at all; Duffel's lists them for each traveller.
const siteBags = (offer) => offer.browser.bags && capitalized(offer.browser.bags);

// The first traveller's bags on the first flight, as only what the airline lists as included: a kind of bag it gives no allowance for is left out, never called none, and with none at all the bags are not listed. A count of 0 checked bags is left out too: the grouped view lists one for a brand where the offer itself lists nothing, and a card reads the same in either view.
export function bags(offer) {
    if (offer.browser) return siteBags(offer);
    const { carry_on: carryOn, checked } = firstAllowance(offer);
    const parts = [carryOn === undefined ? undefined : capitalized(bagCount('carry_on', carryOn)), checked ? bagCount('checked', checked) : undefined].filter(Boolean);
    return parts.length ? parts.join(', ') : capitalized(bagsNotListed);
}

// The same in a few words, for a list row's grey line.
export function bagLabel(offer) {
    if (offer.browser) return siteBags(offer);
    const { carry_on: carryOn, checked } = firstAllowance(offer);
    if (checked) return bagCount('checked', checked);
    if (carryOn !== undefined) return capitalized(bagCount('carry_on', carryOn));
    return `Bags ${bagsNotListed}`;
}

// Rough US dollars per unit, only to put an airline's fee in another currency next to the fare's ("£110 (about $150)"); never used for a price.
const roughUsd = { USD: 1, GBP: 1.33, EUR: 1.16, CAD: 0.72, AUD: 0.66, NZD: 0.59, CHF: 1.25, JPY: 0.0068, SEK: 0.105, NOK: 0.099, DKK: 0.155, SGD: 0.77, HKD: 0.128, MXN: 0.054, INR: 0.0113, CNY: 0.14, KRW: 0.00072, AED: 0.272, ZAR: 0.056 };

function roughEstimate(amount, feeCurrency, fareCurrency) {
    return roughUsd[feeCurrency] && roughUsd[fareCurrency] ? Number((amount * roughUsd[feeCurrency] / roughUsd[fareCurrency]).toPrecision(2)) : undefined;
}

// A fee for the user in the fare's currency, as a rounded estimate when the airline quotes another one. With cents, for comparing two reads, the airline's exact fee comes first so a change the estimate rounds away still shows.
function feeText(amount, feeCurrency, fareCurrency, cents) {
    const fee = money(amount, feeCurrency, cents);
    const estimate = feeCurrency === fareCurrency ? undefined : roughEstimate(amount, feeCurrency, fareCurrency);
    if (estimate === undefined) return fee;
    return cents ? `${fee} (about ${money(estimate, fareCurrency, false)})` : `about ${money(estimate, fareCurrency, false)}`;
}

// A condition's fee in the fare's currency, roughly when the airline quotes another one; undefined when there is no fee or no estimate.
export function feeInFareCurrency(condition, fareCurrency) {
    const fee = Number(condition?.penalty_amount ?? 0);
    if (!condition?.allowed || !fee) return undefined;
    const feeCurrency = condition.penalty_currency ?? fareCurrency;
    return feeCurrency === fareCurrency ? fee : roughEstimate(fee, feeCurrency, fareCurrency);
}

// A change or refund rule in the words of search.mjs's changeRule or refundRule, its fee as the user reads it; undefined when the airline didn't say.
export function policy(condition, words, currency, cents = false) {
    if (!condition) return undefined;
    if (!condition.allowed) return words.refused;
    if (condition.penalty_amount == null) return words.allowed;
    const fee = Number(condition.penalty_amount);
    return fee ? `${feeText(fee, condition.penalty_currency ?? currency, currency, cents)} ${words.fee}` : words.free;
}

export function changes(offer) {
    const change = policy(offer.conditions?.change_before_departure, changeRule, offer.total_currency);
    const refund = policy(offer.conditions?.refund_before_departure, refundRule, offer.total_currency);
    if (!change && !refund) return 'not listed by the airline';
    return [change ?? 'changes not listed', refund ?? 'refund not listed'].join(', ');
}

export function travellerType(passenger) {
    return passenger.type === 'adult' ? 'adult' : passenger.type?.startsWith('infant') ? 'infant' : 'child';
}

export function travellers(offer) {
    const counts = {};
    for (const passenger of offer.passengers) {
        const type = travellerType(passenger);
        counts[type] = (counts[type] ?? 0) + 1;
    }
    const plural = { adult: 'adults', child: 'children', infant: 'infants' };
    return Object.entries(counts).map(([type, count]) => `${count} ${count > 1 ? plural[type] : type}`).join(', ');
}

export function tripLabel(offer) {
    return offer.slices.length === 1 ? 'One-way' : offer.slices.length === 2 ? 'Round trip' : 'Multi-city';
}

export function leg(slice) {
    const start = slice.segments[0];
    const end = slice.segments.at(-1);
    const arrivalDate = wallClock(start.departing_at).day !== wallClock(end.arriving_at).day ? end.arriving_at : undefined;
    return { dep: clock(start.departing_at, start.departing_at), arr: clock(end.arriving_at, start.departing_at), from: start.origin.iata_code, to: end.destination.iata_code, dur: duration(slice.duration), date: start.departing_at, arrivalDate };
}

function datesVary(offers) {
    return new Set(offers.map((offer) => offer.slices[0].segments[0].departing_at.slice(0, 10))).size > 1;
}

// About what a list row's 13px grey line holds before it clips.
const metaChars = 60;

// What a list row's grey line names first, and the partner airlines and the airlines flying its planes, which it names when they fit.
function metaParts(offer, varies) {
    if (varies) return { lead: [flightName(offer.slices[0], offer), fare(offer)] };
    if (!sellsOwnFlights(offer)) return { lead: [flownBy(offer), fare(offer)] };
    const names = marketingNames(offer.slices);
    const fareName = brand(offer) ?? cabin(offer);
    if (names.length > 1) return { lead: [`${airline(offer)} ${fareName}`], partners: `, with ${andList(names.filter((name) => name !== airline(offer)))}` };
    const operators = otherOperators(offer.slices);
    if (!operators.names.length) return { lead: [`${names[0]} ${fareName}`] };
    return { lead: [`${names[0]} ${fareName}`], operator: `${operators.all ? 'Flown' : 'Partly flown'} by ${andList(operators.names)}`, operatorShowsAll: operators.all && operators.names.length === 1 };
}

// A list row's grey line: the airlines, the fare, the bags, any change of airport on a connection the row draws, the airline flying the plane when it is another's, and the trip type, with the facts it names.
// A line that would clip loses the trip type first, then the partner airlines, then the operating airline, which the note names instead, taking back the trip type when that fits.
function listMeta(offers, offer, drawsStops = false) {
    const moves = drawsStops ? stopNodes(offer.slices[0]).filter((node) => node.leave).map((node) => `Change from ${node.code} to ${node.leave}`) : [];
    const varies = datesVary(offers);
    const trip = !varies || offer.slices.length > 1 ? tripLabel(offer) : undefined;
    const bags = varies ? undefined : bagLabel(offer);
    const { lead, partners, operator, operatorShowsAll } = metaParts(offer, varies);
    const optional = { operator, partners, trip };
    const text = (kept) => [...lead.slice(0, -1), lead.at(-1) + (kept.includes('partners') ? partners : ''), bags, kept.includes('operator') && operator, ...moves, kept.includes('trip') && trip].filter(Boolean).join(' • ');
    // Each part the row has joins in turn, most wanted first, when it still fits: the operating airline, then the partners, then the trip type. A part only lengthens the line, so this keeps the most wanted set that fits.
    const kept = ['operator', 'partners', 'trip'].filter((part) => optional[part]).reduce((parts, part) => (text([...parts, part]).length <= metaChars ? [...parts, part] : parts), []);
    // Only a line naming the one airline flying every flight leaves the note nothing to add about who flies which.
    return { text: text(kept), shows: ['fare', ...(bags ? ['bags'] : []), ...(kept.includes('operator') && operatorShowsAll ? ['operator'] : [])] };
}

// Whether a card that draws this slice's stops also labels each with its wait, and any change of airport, which only a one-way row's grey line names.
function drawsWaits(slice, namesMoves) {
    const nodes = stopNodes(slice);
    return stopCount(slice) > 0 && timedStops(nodes) && (namesMoves || !nodes.some((node) => node.leave));
}

// The facts beyond times, airports, stops, airline and price that a card draws for option n, so the details printed at the pick add only the rest:
// allFlights (every slice's times), fare (the first slice's), fares (every slice's), bags, changes, operator, cents (the total to the cent), and `layovers <i>` for each slice whose connections it draws with their waits.
export function shownOnCard(card, offers, n) {
    const offer = offers[n - 1];
    const firstSliceOnly = ['oneWayList', 'classes'].includes(card.kind) && offer.slices.length > 1;
    const shown = new Set(firstSliceOnly ? [] : ['allFlights']);
    const add = (...facts) => facts.forEach((fact) => shown.add(fact));
    if (card.kind === 'single') add('fare', 'bags', 'changes', 'cents');
    else if (card.kind === 'singleStops') add('fare', 'layovers 0', 'cents');
    else if (card.kind === 'roundTripSingle' || card.kind === 'multiCitySingle') add('fare', 'fares');
    else if (card.kind === 'classes') add('fare');
    else add(...listMeta(offers, offer, card.kind === 'oneWayList').shows);
    // Every layout draws each slice it shows through route(), so the waits it labels follow from those slices alone.
    (firstSliceOnly ? offer.slices.slice(0, 1) : offer.slices).forEach((slice, i) => drawsWaits(slice, card.kind === 'oneWayList') && add(`layovers ${i}`));
    return shown;
}

export default function flightCard(kit) {
    const h = kit.React.createElement;
    const loaded = loadPicks(arg('offers'), arg('picks'), Number(arg('first-option') ?? '1'));
    const plan = planCards(loaded);
    const which = arg('card') ?? '1';
    if (which !== 'all' && !plan[Number(which) - 1]) throw new Error(`--card must be all or 1-${plan.length}`);
    const offers = loaded.offers;
    const pax = offers[0].passengers.length > 1 ? travellers(offers[0]) : undefined;

    const text = (style, children) => h('span', { style }, children);
    const plane = h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'currentColor', stroke: 'currentColor', strokeWidth: 0.3, strokeLinejoin: 'round', strokeLinecap: 'round', style: { display: 'block' } },
        ...takeoffPaths.map(([transform, d]) => h('path', { d, transform })));
    const logo = (code) => h('span', { style: { width: 22, height: 22, flex: 'none', borderRadius: 6, background: raised, overflow: 'hidden', display: 'block' } },
        h('img', { src: `https://www.gstatic.com/flights/airline_logos/70px/${code}.png`, alt: '', style: { width: 22, height: 22, objectFit: 'cover', display: 'block' } }));
    const badge = (label, dark = true) => h('span', { style: { width: 22, height: 22, flex: 'none', borderRadius: 6, background: dark ? '#000000' : raised, color: dark ? 'var(--ds-white)' : ink, fontSize: dark ? 12 : 11, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' } }, label);
    const strong = { fontWeight: 500, fontSize: 15, lineHeight: 1 };
    const title = { fontWeight: 500, fontSize: 17, lineHeight: 1 };
    const clipped = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 };
    const price = { fontSize: 17, color: teal };
    const meta = (children) => h('div', { style: { fontSize: 13, lineHeight: 1, color: tertiary, ...clipped } }, children);
    const rule = () => h('div', { style: { height: 1, flex: 'none', background: divider } });
    const small = { color: secondary, fontSize: 13, lineHeight: 1, letterSpacing: '0.01em' };
    const dateRange = (l, withYear = false) => [dayLabel(l.date, withYear), l.arrivalDate && dayLabel(l.arrivalDate, withYear)].filter(Boolean).join(' → ');
    const dates = (l) => h('div', { style: { ...small, display: 'flex', justifyContent: 'space-between', marginBottom: -6 } }, text(null, dayLabel(l.date)), l.arrivalDate && text(null, dayLabel(l.arrivalDate)));
    const timeLabel = (value) => {
        const [time, offset] = value.split(/ (?=[+-]\d+d$)/);
        return h(kit.React.Fragment, null, time, offset && h('sup', { style: { fontSize: '0.6em', lineHeight: 0, marginLeft: 3 } }, offset));
    };
    // A leg that connects puts its total time between the clocks, since its line below names the stops instead.
    const times = (l, size, connects = false) => h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto minmax(0,1fr)', alignItems: 'center', gap: 12 } },
        text({ fontWeight: 500, fontSize: size, lineHeight: 1, letterSpacing: '-0.01em', whiteSpace: 'nowrap' }, timeLabel(l.dep)),
        connects ? text({ ...small, whiteSpace: 'nowrap' }, l.dur) : h('span', { style: { display: 'flex', color: ink } }, plane),
        text({ fontWeight: 500, fontSize: size, lineHeight: 1, letterSpacing: '-0.01em', whiteSpace: 'nowrap', textAlign: 'right' }, timeLabel(l.arr)));
    const dashes = { fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeDasharray: '2 2' };
    // The space between a leg's clocks and its route.
    const legGap = 14;
    const straight = (l, label = l.dur, labelGap = 8) => h('div', { style: { ...small, display: 'flex', flexDirection: 'column', gap: labelGap } },
        h('svg', { viewBox: '0 0 366 8', width: '100%', height: 8, style: { display: 'block', overflow: 'visible' } },
            h('path', { d: 'M 4 4 H 362', ...dashes }),
            ...[4, 362].map((cx) => h('circle', { cx, cy: 4, r: 3, fill: 'currentColor' }))),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 12 } }, text(null, l.from), text({ whiteSpace: 'nowrap' }, label), text(null, l.to)));
    // A nonstop on a card of one or two routes flies one arc across the width rather than a line.
    const arc = (l, label, rise) => {
        const radius = Number(((rise ** 2 + 179 ** 2) / (2 * rise)).toFixed(2));
        return h('div', { style: { ...small, display: 'flex', flexDirection: 'column', gap: 8 } },
            h('svg', { viewBox: `0 0 366 ${rise + 8}`, width: '100%', height: rise + 8, style: { display: 'block', overflow: 'visible' } },
                h('path', { d: `M 4 ${rise + 4} A ${radius} ${radius} 0 0 1 362 ${rise + 4}`, ...dashes }),
                ...[4, 362].map((cx) => h('circle', { cx, cy: rise + 4, r: 3, fill: 'currentColor' }))),
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 12 } }, text(null, l.from), text({ whiteSpace: 'nowrap' }, label), text(null, l.to)));
    };
    // A leg with stops: one equal arc per flight or technical stop, with hollow circles at the stops; flat, one line through the same circles, set closer to its labels.
    const routeArc = (slice, flat) => {
        const [rise, labelGap] = [36, flat ? 6 : 8];
        // Where the airports' dots sit: under the whole arcs, or on the line.
        const base = flat ? 4 : 44;
        const nodes = stopNodes(slice);
        const last = nodes.length - 1;
        const span = 358 / last;
        const radius = Number(((rise ** 2 + (span / 2) ** 2) / (2 * rise)).toFixed(2));
        const x = (i) => Number((4 + i * span).toFixed(2));
        const height = base + 4;
        const timed = timedStops(nodes);
        const along = (i) => (i === 0 ? { left: 0 } : i === last ? { right: 0 } : { left: `${(i / last) * 100}%`, transform: 'translateX(-50%)' });
        return h('div', { style: { ...small, display: 'flex', flexDirection: 'column', gap: labelGap } },
            h('svg', { viewBox: `0 0 366 ${height}`, width: '100%', height, style: { display: 'block', overflow: 'visible' } },
                h('path', { d: flat ? `M 4 ${base} H 362` : `M 4 ${base} ${nodes.slice(1).map((_, i) => `A ${radius} ${radius} 0 0 1 ${x(i + 1)} ${base}`).join(' ')}`, ...dashes }),
                ...nodes.map((node, i) => h('circle', { cx: x(i), cy: base, r: 3, ...(node.stop ? { fill: '#FFFFFF', stroke: 'currentColor', strokeWidth: 1 } : { fill: 'currentColor' }) }))),
            h('div', { style: { position: 'relative', height: 13 } },
                ...nodes.map((node, i) => h('span', { style: { position: 'absolute', top: 0, whiteSpace: 'nowrap', display: 'flex', gap: 4, ...along(i) } }, text(null, node.code), timed && node.layover != null ? text({ color: secondary }, hoursMinutes(node.layover)) : null))));
    };
    // A card of one or two routes arcs them; past two, arcs crowd each other, so every route runs flat. A leg draws its stops only when it has any, by the count its stops label gives, so the drawing and the label agree.
    const route = (slice, flat) => {
        if (stopCount(slice) > 0) return routeArc(slice, flat);
        return flat ? straight(leg(slice), leg(slice).dur, 6) : arc(leg(slice), leg(slice).dur, 44);
    };
    const section = (children, fill = true) => h('div', { style: { flex: fill ? '1 1 0' : 'none', minHeight: 0, boxSizing: 'border-box', padding: '18px 12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12 } }, ...children);
    const header = (left, right, rightStyle) => h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 } }, ...left),
        text({ ...strong, whiteSpace: 'nowrap', ...rightStyle }, right));
    // A long airline name shortens before the stops do, so the row still says whether it connects; the logo still names the airline.
    const rowName = (name, stops) => h('span', { style: { display: 'flex', flex: 1, gap: 6, fontSize: 15, lineHeight: 1, whiteSpace: 'nowrap', minWidth: 0 } }, text({ ...title, ...clipped }, name), text({ color: tertiary, ...clipped, flex: 'none', maxWidth: 'calc(100% - 72px)' }, stops));
    const details = (rows) => h('div', { style: { display: 'flex', flexDirection: 'column', borderTop: `1px solid ${tableRule}` } },
        ...rows.map(([label, value], i) => h('div', { style: { display: 'grid', gridTemplateColumns: '80px minmax(0,1fr)', gap: 12, padding: '12px 0', borderBottom: i === rows.length - 1 ? 'none' : `1px solid ${tableRule}`, fontSize: 13, lineHeight: 1.35 } }, text({ color: secondary }, label), text(null, value))));
    const hero = (...children) => h('div', { style: { flex: '1 1 0', minHeight: 0, boxSizing: 'border-box', paddingBottom: 24, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16 } }, ...children);
    // Every card is as tall as its plan says, since render-cards.mjs clips each from one page of them all at those heights.
    const frame = (frameHeight, children, footer) => h('div', { style: { width: 414, height: frameHeight, boxSizing: 'border-box', padding: 12, overflow: 'hidden', background: 'var(--ds-white)', display: 'flex', flexDirection: 'column', fontFamily: 'var(--ds-font-text)', fontWeight: 400, fontSize: 15, lineHeight: '21px', letterSpacing: '-0.01em', color: ink, WebkitFontSmoothing: 'antialiased' } },
        ...children,
        h('div', { style: { marginTop: 'auto', height: 40, flex: 'none', boxSizing: 'border-box', padding: 12, display: 'flex', alignItems: 'center', justifyContent: footer ? 'space-between' : 'flex-end', gap: 12, color: ink } },
            footer ?? null,
            h(kit.Wordmark, { height: 16 })));
    const withRules = (nodes) => nodes.flatMap((node, i) => (i ? [rule(), node] : [node]));
    // List prices are totals for everyone travelling, so a group trip says who they cover once, under the rows.
    // A site's name stands under rows that all come from it.
    const site = offers.every((offer) => offer.browser?.site === offers[0].browser?.site) ? offers[0].browser?.site : undefined;
    const listFooter = pax || site ? text({ fontSize: 13, lineHeight: 1, color: tertiary, ...clipped }, ['Prices', pax && `for ${pax}`, site && `on ${site}`].filter(Boolean).join(' ')) : undefined;

    // Each card in its own frame; --card all stacks every card for one render, which render-cards.mjs clips apart.
    function drawCard(card) {
        if (card.kind === 'oneWayList' || card.kind === 'roundTripList' || card.kind === 'multiCityList') {
            // Three one-way rows, and every round trip, take the compact row; one or two one-way rows, and a multi-city trip, the roomier clocks.
            const compact = card.options.length === 3 || card.kind === 'roundTripList';
            const fill = (gap, children, justifyContent = 'center') => h('div', { style: { flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', justifyContent, gap } }, ...children);
            const rows = card.options.map((n) => {
                const offer = offers[n - 1];
                const head = (stops) => header([badge(loaded.number(n)), logo(offer.owner.iata_code), rowName(airline(offer), stops)], money(offer.total_amount, offer.total_currency, false), price);
                const footer = meta(listMeta(offers, offer, card.kind === 'oneWayList').text);
                if (card.kind === 'oneWayList') {
                    // Each row draws its own stops, so a nonstop looks the same on every card.
                    const slice = offer.slices[0];
                    const l = leg(slice);
                    const connects = stopCount(slice) > 0;
                    const compactTimes = connects ? h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, ...[l.dep, l.arr].map((time) => text({ fontWeight: 500, fontSize: 18, lineHeight: 1, letterSpacing: '0.01em', whiteSpace: 'nowrap' }, timeLabel(time)))) : times(l, 18);
                    const body = compact
                        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: legGap } }, dates(l), compactTimes, route(slice, true))
                        : fill(legGap, [dates(l), times(l, 26), route(slice, false)]);
                    return section([head(connects ? stopsTotal(slice) : stopsLabel(slice)), body, footer]);
                }
                const stops = card.kind === 'multiCityList' ? multiCityStops(offer.slices) : roundTripStops(offer.slices);
                const legs = offer.slices.map((slice) => {
                    const [l, connects] = [leg(slice), stopCount(slice) > 0];
                    return h('div', { key: slice.id, style: { display: 'flex', flexDirection: 'column', gap: legGap } }, dates(l), times(l, compact ? 17 : 26, connects), route(slice, true));
                });
                return section([head(stops), fill(compact ? 20 : 14, legs, 'space-evenly'), footer]);
            });
            return frame(card.height, withRules(rows), listFooter);
        }
        if (card.kind === 'single' || card.kind === 'singleStops') {
            const offer = offers[0];
            const slice = offer.slices[0];
            const l = leg(slice);
            const total = money(offer.total_amount, offer.total_currency, true);
            const date = ['Date', dateRange(l, true)];
            if (card.kind === 'singleStops') {
                return frame(card.height, [section([
                    header([logo(slice.segments[0].marketing_carrier.iata_code), text({ ...title, ...clipped }, flightNames(slice, offer))], total, price),
                    hero(times(l, 26), route(slice, false)),
                    details([date, ['Duration', stopsTotal(slice)], ['Layovers', layovers(slice)], ['Fare', fare(offer)]]),
                    meta([travellers(offer), 'One-way', soldBy(offer), pricedOn(offer)].filter(Boolean).join(' • ')),
                ])]);
            }
            return frame(card.height, [section([
                header([logo(slice.segments[0].marketing_carrier.iata_code), text({ ...title, ...clipped }, flightNames(slice, offer))], total, price),
                hero(times(l, 26), arc(l, withDuration('Nonstop', slice), 90)),
                // A site's option leaves out the bags it didn't name and the change rules it never gives.
                details([date, ['Fare', fare(offer)], ['Bags', bags(offer)], ['Changes', !offer.browser && capitalized(changes(offer))]].filter(([, value]) => value)),
                meta([travellers(offer), 'One-way', soldBy(offer), pricedOn(offer)].filter(Boolean).join(' • ')),
            ])]);
        }
        if (card.kind === 'roundTripSingle' || card.kind === 'multiCitySingle') {
            const [n] = card.options;
            const offer = offers[n - 1];
            const parts = offer.slices.map((slice, i) => {
                const [l, connects] = [leg(slice), stopCount(slice) > 0];
                const direction = card.kind === 'multiCitySingle' ? `Flight ${i + 1}` : i === 0 ? 'Outbound' : 'Return';
                const number = offers.length > 1 && i === 0 ? [badge(loaded.number(n))] : [];
                return section([
                    header([...number, logo(slice.segments[0].marketing_carrier.iata_code), text({ ...title, ...clipped }, flightNames(slice, offer))], dateRange(l), { fontWeight: 400, color: secondary, fontSize: 13 }),
                    h('div', { style: { flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: legGap } }, times(l, 26, connects), route(slice, card.kind === 'multiCitySingle')),
                    // The total under the legs has no room left for a site's name beside the travellers, so the first leg's line names it.
                    meta([direction, stopsLabel(slice), fare(offer, slice), i === 0 && pricedOn(offer)].filter(Boolean).join(' • ')),
                ]);
            });
            const total = `${money(offer.total_amount, offer.total_currency, false)} ${card.kind === 'multiCitySingle' ? 'total' : 'round trip'}`;
            // Past two kinds of traveller the full list runs into the wordmark, so the count stands in; the note lists them.
            const who = pax && (new Set(offer.passengers.map(travellerType)).size > 2 ? `${offer.passengers.length} travelers` : pax);
            return frame(card.height, withRules(parts), text({ ...strong, ...clipped, color: teal }, `${total}${who ? ` for ${who}` : ''}`));
        }
        const fares = card.options.map((n) => offers[n - 1]);
        const offer = fares[0];
        const slice = offer.slices[0];
        const l = leg(slice);
        const classRows = fares.map((o, i) => h('div', { key: o.id, style: { display: 'flex', alignItems: 'center', gap: 12 } },
            badge('ABCD'[i], false),
            text({ ...strong, flex: 1, ...clipped }, o.slices[0].fare_brand_name ?? `${airline(o)} ${cabin(o)}`),
            text({ ...title, whiteSpace: 'nowrap', color: teal }, money(o.total_amount, o.total_currency, false))));
        return frame(card.height, [
            section([
                header([logo(slice.segments[0].marketing_carrier.iata_code), text({ ...title, ...clipped }, flightName(slice, offer))], dateRange(l), { fontWeight: 400, color: secondary, fontSize: 13 }),
                hero(times(l, 26, stopCount(slice) > 0), route(slice, false)),
                meta([stopsLabel(slice), travellers(offer), tripLabel(offer), soldBy(offer)].filter(Boolean).join(' • ')),
            ]),
            rule(),
            h('div', { style: { flex: 'none', boxSizing: 'border-box', padding: '18px 12px', display: 'flex', flexDirection: 'column', gap: 10 } }, ...classRows),
        ]);
    }
    return which === 'all' ? h('div', { style: { display: 'flex', flexDirection: 'column' } }, ...plan.map(drawCard)) : drawCard(plan[Number(which) - 1]);
}
