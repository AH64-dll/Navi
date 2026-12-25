// Picks the bags and seats to book with an offer from the user's answers, and prints what to ask or what was picked, for the pick reply and Message 3.
// Reads the offer the pick reply read (its available bags, and what the fare already includes) and its seat maps; never read either yourself.
// Usage: node /skills/platform/flights/extras.mjs --offer /tmp/offer-3.json --seats /tmp/seats-3.json --who 'You,Your husband,The baby' [answers]
// Answers, each left out until the user gives it:
//   --bags yes|no|1:2,3:0       checked bags: one each for every traveller with a seat, none, or a count per traveller number, for every flight that sells them
//   --carry-on yes|no|1:1       the same for carry-ons, offered only to travellers whose fare has none
//   --prefer window|aisle|any[,front]   the seat the user likes, when they say so; front picks the frontmost row over a cheaper one further back, once free seats don't fit
//   --memory /memory/knowledge/preferences   where a saved seat preference is read from when --prefer is left out
//   --paid-seats yes|no         whether the user agreed to pay what Ask named for seats
//   --seat 1:14A[@2]|none       a seat the user asked for, by traveller number, on every flight or only flight 2, or none to drop one carried by --same-as; --not 14A,14B never picks those
//   --seats-retry again|no      the seats read failed again after the user said to try again, or with an answer Duffel says not to retry, as tools flights seats says
//   --lap 1                     the adult each lap infant sits with, in infant order; the first adults when left out
//   --same-as '{...}'           after a booking that didn't go through: the choice the user said yes to with the earlier offer, as that run's Same as: line printed it, whose answers this one takes for any left out (a seat named by number only on the same flights), and which its picks are compared with
// Prints, one per line: Ask (a candidate unresolved choice), Seats and Bags (what was picked, in the user's words), Extras and Total, Book with (the book flags) and Same as (the choice, for --same-as), Changed lines against --same-as, Note lines for you alone, and last a Next: line, the step after it.
// The user's choice lives in these lines and the flags, never in a file: a replaced sandbox loses /tmp, and with it every file a run saved.
// A seats file left empty by a failed read means the seats can't be shown right now, never that the flight sells none; a user who asked for a seat is asked whether to read them again or leave seats to the airline.
// Exits 2, saying why on stderr, when an argument can't be used.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { capitalized, flightsKey, travellerType } from './cards.mjs';
import { allowance, andList, bagNouns, loadOffer, money } from './search.mjs';

const isInfant = (passenger) => travellerType(passenger) === 'infant';
// Labels go mid-sentence: "for you", "for your husband", "for Sam".
const lowerLabel = (label) => label.replace(/^(You|Your)\b/, (word) => word.toLowerCase());

// Money stays exact: amounts become integers in the currency's minor units, and back.
const digitsByCurrency = new Map();
function minorDigits(currency) {
    if (!digitsByCurrency.has(currency)) digitsByCurrency.set(currency, new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits);
    return digitsByCurrency.get(currency);
}

function toMinor(amount, currency) {
    const digits = minorDigits(currency);
    const [whole, fraction = ''] = String(amount).split('.');
    if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction) || fraction.replace(/0+$/, '').length > digits) throw new Error(`${amount} ${currency} is not an amount in whole minor units`);
    return Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0') || 0);
}

function fromMinor(minor, currency) {
    const digits = minorDigits(currency);
    return digits ? `${Math.floor(minor / 10 ** digits)}.${String(minor % 10 ** digits).padStart(digits, '0')}` : String(minor);
}

// "$20", or "$19.50" when there are cents.
function priceText(minor, currency) {
    return money(fromMinor(minor, currency), currency, minor % 10 ** minorDigits(currency) !== 0);
}

function parseCounts(value, name, travellers) {
    if (value === undefined) return undefined;
    if (/^(no|none)$/i.test(value)) return new Map();
    if (/^yes$/i.test(value)) return new Map(travellers.filter((t) => !t.infant).map((t) => [t.n, 1]));
    const counts = new Map();
    for (const part of value.split(',')) {
        const match = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(part);
        if (!match || !travellers[Number(match[1]) - 1]) throw new Error(`--${name} takes yes, no, or traveller:count pairs such as 1:2,3:0, numbered 1 to ${travellers.length} in the offer's order`);
        counts.set(Number(match[1]), Number(match[2]));
    }
    return counts;
}

// A seat preference the user's memory states, as --prefer takes it: a line about seats naming window or aisle (not both), and front, with no negation. Undefined when none does.
export function rememberedPreference(lines) {
    for (const line of lines) {
        const text = line.toLowerCase();
        if (!/\bseats?\b/.test(text) || /\b(not|never|no|avoid|hate|hates|dislike|dislikes|won't|doesn't|don't)\b/.test(text)) continue;
        const kinds = ['window', 'aisle'].filter((kind) => text.includes(kind));
        if (kinds.length > 1) continue;
        const front = /\bfront\b/.test(text);
        if (kinds.length || front) return [kinds[0] ?? 'any', ...(front ? ['front'] : [])].join(',');
    }
    return undefined;
}

function memoryLines(dir) {
    if (!dir || !existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true })
        .filter((name) => String(name).endsWith('.md'))
        .sort()
        .flatMap((name) => readFileSync(path.join(dir, String(name)), 'utf8').split('\n'));
}

function parseAnswers(args, offer) {
    const travellers = offer.passengers.map((passenger, i) => ({ n: i + 1, id: passenger.id, infant: isInfant(passenger), child: travellerType(passenger) === 'child' }));
    const who = args.who ? args.who.split(',').map((label) => label.trim()) : travellers.map((t) => `traveller ${t.n}`);
    if (who.length !== travellers.length || who.some((label) => !label)) throw new Error(`--who needs one label for each of the offer's ${travellers.length} travellers, in its order, comma-separated`);
    travellers.forEach((t, i) => (t.label = who[i]));
    const adults = travellers.filter((t) => !t.infant && !t.child);
    const laps = args.lap ? args.lap.split(',').map(Number) : adults.slice(0, travellers.filter((t) => t.infant).length).map((t) => t.n);
    for (const n of laps) {
        if (!adults.some((t) => t.n === n)) throw new Error('--lap takes the number of the adult each lap infant sits with, comma-separated in infant order');
        travellers[n - 1].carrying = true;
    }
    const [prefer, ...modifiers] = (args.prefer ?? '').split(',').map((word) => word.trim().toLowerCase());
    if (args.prefer !== undefined && (!['window', 'aisle', 'any', 'front'].includes(prefer) || modifiers.some((word) => word !== 'front'))) throw new Error('--prefer takes window, aisle or any, optionally followed by ,front');
    if (args['paid-seats'] !== undefined && !/^(yes|no)$/i.test(args['paid-seats'])) throw new Error('--paid-seats takes yes or no');
    if (args['seats-retry'] !== undefined && !/^(again|no)$/i.test(args['seats-retry'])) throw new Error('--seats-retry takes again or no');
    // A flight is the offer's, whether or not its seat map could be read.
    const flightCount = offer.slices.reduce((count, slice) => count + slice.segments.length, 0);
    const requests = [];
    for (const part of args.seat && args.seat !== 'none' ? args.seat.split(',') : []) {
        const match = /^\s*(\d+)\s*:\s*(\d+[A-Za-z])\s*(?:@\s*(\d+))?\s*$/.exec(part);
        if (!match || !travellers[Number(match[1]) - 1] || travellers[Number(match[1]) - 1].infant || (match[3] && !(Number(match[3]) >= 1 && Number(match[3]) <= flightCount))) throw new Error(`--seat takes traveller:seat pairs such as 1:14A, or 1:14A@2 for flight 2 only, for travellers who get a seat; this offer has ${flightCount} flight${flightCount === 1 ? '' : 's'}`);
        requests.push({ n: Number(match[1]), designator: match[2].toUpperCase(), flight: match[3] && Number(match[3]) });
    }
    return {
        travellers,
        checked: parseCounts(args.bags, 'bags', travellers),
        carryOn: parseCounts(args['carry-on'], 'carry-on', travellers),
        prefer: args.prefer === undefined ? undefined : prefer === 'front' ? 'any' : prefer,
        front: prefer === 'front' || modifiers.includes('front'),
        paid: args['paid-seats'] === undefined ? undefined : /^yes$/i.test(args['paid-seats']),
        requests,
        avoid: new Set((args.not ?? '').split(',').map((d) => d.trim().toUpperCase()).filter(Boolean)),
        retry: !/^no$/i.test(args['seats-retry'] ?? ''),
        retried: /^again$/i.test(args['seats-retry'] ?? ''),
    };
}

// The offer's flights in order, each with its direction for the user: "out" and "back" on a round trip, else "to <city>".
function flightsOf(offer) {
    const roundTrip = offer.slices.length === 2 && offer.slices[0].segments[0].origin.iata_code === offer.slices[1].segments.at(-1).destination.iata_code;
    return offer.slices.flatMap((slice, s) =>
        slice.segments.map((segment) => ({ id: segment.id, slice: s, way: roundTrip && slice.segments.length === 1 ? (s === 0 ? 'out' : 'back') : `to ${segment.destination.city_name ?? segment.destination.name}` })),
    );
}

// What the fare already includes of a bag type for a traveller on a slice's first flight.
function included(offer, slice, passengerId, type) {
    const passenger = offer.slices[slice].segments[0].passengers?.find((p) => p.passenger_id === passengerId);
    return allowance(passenger ?? {})[type] ?? 0;
}

// The offer's bags of one type that are each one traveller's to buy.
const travellerBags = (offer, type) => (offer.available_services ?? []).filter((service) => service.type === 'baggage' && service.metadata?.type === type && service.passenger_ids.length === 1);

// For each traveller and slice, the bag services of one type that cover every flight of the slice, cheapest set first, and their price. A bag sold to several travellers at once is left out: its price and quantity aren't one traveller's.
function bagOptions(offer, type) {
    const bags = travellerBags(offer, type);
    const options = new Map();
    for (const passenger of offer.passengers) {
        offer.slices.forEach((slice, s) => {
            const segments = slice.segments.map((segment) => segment.id);
            const own = bags.filter((bag) => bag.passenger_ids.includes(passenger.id) && bag.segment_ids.every((id) => segments.includes(id))).sort((a, b) => b.segment_ids.length - a.segment_ids.length || toMinor(a.total_amount, a.total_currency) - toMinor(b.total_amount, b.total_currency));
            const covered = new Set();
            const chosen = [];
            for (const bag of own) {
                if (bag.segment_ids.some((id) => covered.has(id))) continue;
                chosen.push(bag);
                bag.segment_ids.forEach((id) => covered.add(id));
            }
            if (segments.every((id) => covered.has(id))) options.set(`${passenger.id}:${s}`, { services: chosen, max: Math.min(...chosen.map((bag) => bag.maximum_quantity)), price: chosen.reduce((sum, bag) => sum + toMinor(bag.total_amount, bag.total_currency), 0) });
        });
    }
    return options;
}

// Which travellers a bag question is for, and its price per bag on each slice that sells one.
function bagOffer(offer, travellers, options, type) {
    const forWhom = travellers.filter((t) => !t.infant && offer.slices.some((_, s) => options.has(`${t.id}:${s}`) && (type === 'checked' || !included(offer, s, t.id, 'carry_on'))));
    if (!forWhom.length) return undefined;
    const slices = offer.slices.map((_, s) => [...new Set(forWhom.filter((t) => options.has(`${t.id}:${s}`)).map((t) => options.get(`${t.id}:${s}`).price))]);
    return { type, forWhom, slices, extra: type === 'checked' && forWhom.every((t) => offer.slices.every((_, s) => included(offer, s, t.id, 'checked') > 0)) };
}

// A bag's price in the question, with unit (" a bag" when several travellers may take one) and where it applies: "$20", "$20 a bag each way", "$20 out and $25 back", "from $20". only is the one way that sells it, which goes after the noun (" on the way back").
function bagPrice(bagOffer, currency, flights, unit) {
    const prices = bagOffer.slices.map((set) => (set.length ? Math.min(...set) : undefined));
    const sold = prices.filter((price) => price !== undefined);
    const varied = bagOffer.slices.some((set) => set.length > 1);
    const distinct = new Set(sold).size;
    const slices = new Set(prices.flatMap((price, s) => (price === undefined ? [] : [s])));
    const where = sliceWords(slices, flights);
    if (where === ' each way' && distinct === 2 && !varied) return { amount: `${priceText(prices[0], currency)}${unit} out and ${priceText(prices[1], currency)} back`, only: '' };
    const everyWay = slices.size === prices.length;
    const from = varied || distinct > 1 ? 'from ' : '';
    return { amount: `${from}${priceText(Math.min(...sold), currency)}${unit}${everyWay ? where : ''}`, only: everyWay ? '' : where };
}

// Each bag type on sale with its price in brackets ("a checked bag ($20)", "extra checked bags ($20 a bag each way)", "a checked bag on the way back ($20)"), and anything suffixOf adds to the price.
function bagPhrases(offers, currency, flights, suffixOf = () => '') {
    const several = offers.some((o) => o.forWhom.length > 1);
    return offers.map((o) => {
        const { amount, only } = bagPrice(o, currency, flights, several ? ' a bag' : '');
        const noun = `${o.extra ? 'extra ' : ''}${bagNouns[o.type]}`;
        return `${several ? `${noun}s` : `${o.extra ? 'an' : 'a'} ${noun}`}${only} (${amount}${suffixOf(o)})`;
    });
}

// What follows a bag type's price when the airline sells a traveller that type for the same flights at more than one price, as Transavia sells checked bags of 15 to 50 kg (live, 2026-10-08): the weight limit the cheapest ones priced (the options' picks) share, when Duffel lists one ("maximum_weight_kg"). Empty for one price.
function sizeNote(offer, type, options) {
    const prices = new Map();
    for (const bag of travellerBags(offer, type)) {
        const key = `${bag.passenger_ids[0]}|${[...bag.segment_ids].sort().join(',')}`;
        if (!prices.has(key)) prices.set(key, new Set());
        prices.get(key).add(bag.total_amount);
    }
    if (![...prices.values()].some((set) => set.size > 1)) return '';
    const limits = new Set([...options.values()].flatMap((option) => option.services.map((service) => service.metadata.maximum_weight_kg)));
    const kg = limits.size === 1 && [...limits][0];
    return `${kg ? ` for up to ${kg} kg` : ' for the cheapest'}; others cost more`;
}

// The bags the offer sells, for a question about them: each type the bag question would offer, priced the same way ("a carry-on ($54.65 out and $53.51 back) and a checked bag ($70 each way)"), at the cheapest size when the airline sells several ("a checked bag ($44.41 for up to 15 kg; others cost more)"). Undefined when it sells none: Duffel lists no bags for an airline whose services it doesn't sell (available_services: "When there are no services available, or we don't support services for the airline, this list will be empty", https://duffel.com/docs/api/v2/offers).
export function bagsSold(offer) {
    const travellers = offer.passengers.map((passenger) => ({ id: passenger.id, infant: isInfant(passenger) }));
    const options = { carry_on: bagOptions(offer, 'carry_on'), checked: bagOptions(offer, 'checked') };
    const offers = Object.entries(options).map(([type, sold]) => bagOffer(offer, travellers, sold, type)).filter(Boolean);
    return offers.length ? andList(bagPhrases(offers, offer.total_currency, flightsOf(offer), (o) => sizeNote(offer, o.type, options[o.type]))) : undefined;
}

// The bag question for the types still undecided, each with its price in brackets ("a carry-on ($15) or a checked bag ($20)"), and the flags its answers run with: none declines every type asked, some takes a checked bag (else the carry-on).
function bagQuestion(offers, currency, flights) {
    const several = offers.some((o) => o.forWhom.length > 1);
    const text = bagPhrases(offers, currency, flights).join(' or ');
    const flag = { checked: '--bags', carry_on: '--carry-on' };
    const types = offers.map((o) => o.type);
    const none = types.map((type) => `${flag[type]} no`).join(' ');
    const some = types.map((type) => `${flag[type]} ${type === 'checked' || types.length === 1 ? 'yes' : 'no'}`).join(' ');
    const answers = types.length === 2 ? [['a carry-on', '--carry-on yes --bags no'], ['a checked bag', '--carry-on no --bags yes'], ['no', none]] : [['yes', some], ['no', none]];
    return { text, none, some, aBag: several ? 'a bag each' : 'a bag', answers };
}

// Picks bags from counts: the cheapest set covering each slice that sells the type, at most what the airline sells.
function pickBags(offer, travellers, options, counts, type, notes) {
    const picked = [];
    for (const t of travellers) {
        const want = counts.get(t.n) ?? 0;
        if (!want) continue;
        offer.slices.forEach((_, s) => {
            const option = options.get(`${t.id}:${s}`);
            if (!option || (type === 'carry_on' && included(offer, s, t.id, 'carry_on'))) return;
            const quantity = Math.min(want, option.max);
            if (quantity < want) notes.push(`the airline sells at most ${option.max} ${bagNouns[type]}${option.max === 1 ? '' : 's'} a person here, so ${t.label} gets ${quantity}: tell the user`);
            picked.push({ traveller: t, type, slice: s, quantity, services: option.services, price: option.price * quantity });
        });
    }
    return picked;
}

// "A checked bag for you each way", "2 carry-ons for you and a carry-on for Sam on the way back".
function bagWords(picked, type, flights) {
    if (!picked.length) return undefined;
    const byTraveller = new Map();
    for (const bag of picked) byTraveller.set(bag.traveller, [...(byTraveller.get(bag.traveller) ?? []), bag]);
    const byCount = new Map();
    for (const [t, bags] of byTraveller) {
        const count = Math.max(...bags.map((bag) => bag.quantity));
        byCount.set(count, [...(byCount.get(count) ?? []), lowerLabel(t.label)]);
    }
    const phrases = [...byCount].map(([count, labels]) => `${count === 1 ? 'a' : count} ${bagNouns[type]}${count === 1 ? '' : 's'}${labels.length > 1 ? ' each' : ''} for ${andList(labels)}`);
    return capitalized(andList(phrases)) + sliceWords(new Set(picked.map((bag) => bag.slice)), flights);
}

// Where something applies across a trip's slices: nothing for a one-way, "each way" or "on the way back" for a round trip, "on every flight" or "to Lisbon" otherwise.
function sliceWords(slices, flights) {
    const all = new Set(flights.map((flight) => flight.slice));
    if (all.size === 1) return '';
    const roundTrip = flights.some((flight) => flight.way === 'back');
    if (slices.size === all.size) return roundTrip ? ' each way' : ' on every flight';
    if (roundTrip) return slices.has(0) ? ' on the way out' : ' on the way back';
    return ` ${andList([...slices].map((s) => flights.filter((flight) => flight.slice === s).at(-1).way))}`;
}

function serviceFor(seat, traveller) {
    return seat.services.find((service) => service.passenger_id === traveller.id);
}

// A seat a traveller may take when it is picked for them: open to them, and not one the airline restricts (an exit row, or anything it discloses) unless they asked for it.
function autoSeat(seat, traveller, answers) {
    return serviceFor(seat, traveller) && !seat.exit_row && !seat.disclosures.length && !answers.avoid.has(seat.designator);
}

function seatPrice(seat, traveller) {
    const service = serviceFor(seat, traveller);
    return toMinor(service.price.amount, service.price.currency);
}

// Seats in one row, side by side in one block between aisles.
function sideBySide(seats) {
    const sorted = [...seats].sort((a, b) => a.section - b.section || a.place - b.place);
    return sorted.every((seat, i) => i === 0 || (seat.row === sorted[0].row && seat.section === sorted[i - 1].section && seat.place === sorted[i - 1].place + 1));
}

// How a group's seats on one flight sit: side by side in one block, in one row across an aisle, or apart.
const seating = (seats) => (sideBySide(seats) ? 'together' : seats.every((seat) => seat.row === seats[0].row) ? 'row' : 'apart');

const matches = (seat, prefer) => (prefer === 'window' ? seat.window : prefer === 'aisle' ? seat.aisle : true);

// Whether score a ranks before score b, compared element by element.
function ranksBefore(a, b) {
    const i = a.findIndex((value, j) => value !== b[j]);
    return i !== -1 && a[i] < b[i];
}

// The best block of seats for the group on one flight, costing each traveller at most maxPrice: nearest the seats the others asked for, side by side in one block between aisles, else in one row across an aisle, the preferred seat to the first traveller, then the front when the user asked for it, then the cheapest, else the best seat each apart. Undefined when not everyone fits.
function bestBlock(seats, group, answers, maxPrice, nearby) {
    const prefer = answers.prefer;
    const rows = new Map();
    for (const seat of seats) rows.set(seat.row, [...(rows.get(seat.row) ?? []), seat]);
    let best;
    for (const [row, rowSeats] of rows) {
        const sorted = rowSeats.sort((a, b) => a.section - b.section || a.place - b.place);
        for (let start = 0; start + group.length <= sorted.length; start++) {
            const block = sorted.slice(start, start + group.length);
            const next = (seat, i) => i === 0 || (seat.section === block[i - 1].section && seat.place === block[i - 1].place + 1);
            const adjacent = block.every(next);
            if (!adjacent && !block.every((seat, i) => next(seat, i) || seat.section === block[i - 1].section + 1)) continue;
            const lead = block.find((seat) => matches(seat, prefer)) ?? block[0];
            const order = [lead, ...block.filter((seat) => seat !== lead)];
            if (!group.every((t, i) => autoSeat(order[i], t, answers))) continue;
            const prices = group.map((t, i) => seatPrice(order[i], t));
            if (prices.some((price) => price > maxPrice)) continue;
            const near = nearby.length ? Math.min(...nearby.map((seat) => Math.abs(seat.row - row) * 100 + Math.abs(seat.section - lead.section) * 10 + Math.abs(seat.place - lead.place))) : 0;
            const matched = matches(lead, prefer);
            const score = [near, matched ? 0 : 1, adjacent ? 0 : 1, answers.front ? row : 0, prices.reduce((sum, price) => sum + price, 0), row, lead.section, lead.place];
            if (!best || ranksBefore(score, best.score)) best = { score, seats: group.map((t, i) => ({ traveller: t, seat: order[i], price: prices[i] })), matched };
        }
    }
    return best ?? (group.length > 1 ? apart(seats, group, answers, maxPrice) : undefined);
}

// The best seat for each traveller in turn when the group can't sit in one row, or undefined when someone gets none.
function apart(seats, group, answers, maxPrice) {
    const picked = [];
    for (const traveller of group) {
        const best = bestBlock(seats.filter((seat) => !picked.some((pick) => pick.seat === seat)), [traveller], answers, maxPrice, picked.map((pick) => pick.seat));
        if (!best) return undefined;
        picked.push(...best.seats);
    }
    return { seats: picked, matched: matches(picked[0].seat, answers.prefer) };
}

// Seats for one flight: the user's requests, then the rest of the group together by preference. Returns the picks, or what to ask.
function planFlight(seatMap, flightNumber, group, answers) {
    const seats = seatMap.seats;
    const picks = [];
    for (const request of answers.requests.filter((r) => !r.flight || r.flight === flightNumber)) {
        const traveller = group.find((t) => t.n === request.n);
        const seat = seats.find((s) => s.designator === request.designator);
        const service = seat && serviceFor(seat, traveller);
        if (!seat) return { ask: `There's no seat ${request.designator} on this flight. Want me to pick another?` };
        if (!service) return { ask: `${request.designator} is taken. Want me to pick another?` };
        if (seat.exit_row && traveller.carrying) return { ask: `${request.designator} is in an exit row, where the airline won't seat someone with a baby on their lap. Want me to pick another?` };
        if (traveller.child && seat.disclosures.some((d) => /adult/i.test(d))) return { ask: `${request.designator} is for adults only. Want me to pick another?` };
        const price = seatPrice(seat, traveller);
        if (price > 0 && answers.paid !== true) return { ask: `${request.designator} is ${priceText(price, service.price.currency)}. Want it?` };
        picks.push({ traveller, seat, price });
    }
    const rest = group.filter((t) => !picks.some((p) => p.traveller === t));
    const open = seats.filter((seat) => !picks.some((p) => p.seat === seat));
    const asked = picks.map((pick) => pick.seat);
    const paid = rest.length ? bestBlock(open, rest, answers, Infinity, asked) : undefined;
    // Done when everyone named a seat; when no seat can be picked for the rest, the airline seats them.
    if (!paid) return { picks, unsold: !picks.length };
    const free = bestBlock(open, rest, answers, 0, asked);
    // A group asked to choose hears how each choice would seat them, from the seats it would pick at up to maxPrice: 0 for a question about free seats.
    // A choice that reorders every block so it no longer fits seats them apart.
    // How a choice would seat the rest, from the seats its answer gets below: free ones that are that kind, or that no seat is, else the cheapest of that kind; a choice that reorders every block so it no longer fits seats them apart.
    const choiceFor = (prefer) => {
        const asIf = { ...answers, prefer };
        const [freeBlock, paidBlock] = [bestBlock(open, rest, asIf, 0, asked), bestBlock(open, rest, asIf, Infinity, asked)];
        const block = freeBlock && (freeBlock.matched || !paidBlock?.matched) ? freeBlock : paidBlock;
        return { sitting: block ? seating([...asked, ...block.seats.map((pick) => pick.seat)]) : 'apart', free: Boolean(block) && block === freeBlock };
    };
    if (answers.prefer === undefined) return { picks, needPrefer: true, free, paid, choiceFor };
    const chosen = (block) => ({ picks: [...picks, ...block.seats], unmatched: !asked.length && !block.matched });
    if (free && (free.matched || answers.paid === false || !paid.matched)) return chosen(free);
    if (answers.paid === true) return chosen(paid);
    if (answers.paid === false) return { picks };
    return { picks, paidAsk: true, free, paid };
}

// The lowest seat price a question names, "from" when the flights or travellers differ.
function seatPriceWords(blocks, several, currency) {
    const prices = blocks.flatMap((block) => block.seats.map((seat) => seat.price));
    return `${new Set(prices).size > 1 ? 'from ' : ''}${priceText(Math.min(...prices), currency)}${several ? ' each' : ''}`;
}

// Where the seat map shows a seat sits; unknown when it doesn't, which no copy names, since a guess once called a middle seat a window.
const position = (seat) => (seat.window ? 'window' : seat.aisle ? 'aisle' : seat.middle ? 'middle' : 'unknown');
const positionWords = { window: 'a window', aisle: 'an aisle', middle: 'a middle seat' };
// Said before the seats named when unmatched of the flights they are named for have no open seat the map shows is the kind the user prefers.
function unconfirmedWords(prefer, unmatched, flights) {
    if (!['window', 'aisle'].includes(prefer) || !unmatched) return '';
    return unmatched === flights ? `No ${prefer} seat I can confirm is left. ` : `Not every flight has ${positionWords[prefer]} seat I can confirm is left. `;
}
const byDesignator = (a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b);

// Where something applies across the trip's flights, by their indices: nothing on a one-flight trip, " each way" or " on every flight" when it is all of them, else the ones it is (" on the way back").
function flightWords(indices, flights) {
    if (flights.length === 1) return '';
    if (indices.length === flights.length) return flights.length === 2 && flights[1].way === 'back' ? ' each way' : ' on every flight';
    return ` ${andList(indices.map((i) => ({ out: 'on the way out', back: 'on the way back' })[flights[i].way] ?? flights[i].way))}`;
}

// Seats by name for a question, with what they cost, from each flight's {traveller, seat} pairs: "14A, a window, for $20", "30J and 30K together, a window for you, at no charge", "30K and 32A apart, a window for you, for $20 each", "14A each way, a window, for $40 in all", "14A out, a window, and 15C back, an aisle, for $20 each", "27B for $20" where the map doesn't show where it sits, "27B out and 15C back (an aisle) for $20 each".
function namedSeats(blocks, flights, group, cost) {
    const phrases = blocks.map(({ seats }) => {
        const ordered = group.map((t) => seats.find((pick) => pick.traveller === t)).filter(Boolean);
        const sitting = ordered.length > 1 ? ` ${namedSittingWords[seating(ordered.map((pick) => pick.seat))]}` : '';
        const words = positionWords[position(ordered[0].seat)];
        return { names: `${andList(ordered.map((pick) => pick.seat.designator).sort(byDesignator))}${sitting}`, lead: words && `${words}${ordered.length > 1 ? ` for ${lowerLabel(ordered[0].traveller.label)}` : ''}` };
    });
    if (phrases.every((phrase) => phrase.names === phrases[0].names && phrase.lead === phrases[0].lead)) return `${phrases[0].names}${flightWords(blocks.map((block) => block.flight), flights)}${phrases[0].lead ? `, ${phrases[0].lead},` : ''} ${cost}`;
    const bracketed = phrases.some((phrase) => !phrase.lead);
    const named = andList(phrases.map((phrase, i) => `${phrase.names} ${flights[blocks[i].flight].way}${!phrase.lead ? '' : bracketed ? ` (${phrase.lead})` : `, ${phrase.lead}`}`));
    return `${named}${bracketed ? '' : ','} ${cost}`;
}

// How a group would sit with each choice on the flights asked about, the worst of them counting.
function groupSeating(preferring) {
    const rank = ['together', 'row', 'apart'];
    const choices = ['window', 'aisle'].flatMap((prefer) => preferring.map(({ plan }) => ({ prefer, ...plan.choiceFor(prefer) })));
    const worst = (prefer) => rank[Math.max(...choices.filter((choice) => choice.prefer === prefer).map((choice) => rank.indexOf(choice.sitting)))];
    return { window: worst('window'), aisle: worst('aisle'), free: choices.every((choice) => choice.free) };
}

// How a group sits, in a question before the choice and after the seats it names ("30J and 30K together").
const sittingWords = { together: 'together', row: 'across the aisle from each other', apart: 'apart' };
const namedSittingWords = { ...sittingWords, row: 'in one row' };

// What a group hears about sitting together before choosing, from the seats each choice picks: a question about free seats says it in a sentence of its own, calling them free only when both choices get free seats; a paid one says it in the question ("seats together ($20 each, window or aisle)") when both choices sit the group alike and not apart, and in a sentence before it otherwise.
function sittingTogether({ window, aisle, free }, where, freeQuestion) {
    const noCharge = freeQuestion && free;
    if (window !== aisle) return { before: `${noCharge ? 'The seats are free; you' : 'You'}'d sit ${sittingWords[window]} if you pick window, but ${sittingWords[aisle]} if you pick aisle. `, within: '' };
    if (window === 'apart') return { before: noCharge ? "The seats are free, but you'd sit apart. " : "You'd have to sit apart. ", within: '' };
    return freeQuestion ? { before: `You can sit ${sittingWords[window]}${where}${noCharge ? ' at no charge' : ''}. `, within: '' } : { before: '', within: ` ${sittingWords[window]}` };
}

// The seat question, by what it asks (a seat the user named, their preference, or paying for the seats it picked), on its own and folded into the bag question, so the user always gets one ("Want a checked bag ($20) or a seat ($20, window or aisle)? Or I'll leave both to the airline."), and the flags its likely answers run with, beside the bag question's or alone.
function seatQuestion(plans, flights, group, prefer, currency) {
    const asked = plans.find((plan) => plan.ask);
    if (asked) return { kind: 'seat-request', alone: asked.ask, answers: () => [["yes to a seat's price", '--paid-seats yes'], ['pick another', '--seat none --not <that seat>']] };
    const several = group.length > 1;
    const indexed = plans.map((plan, flight) => ({ plan, flight }));
    const preferring = indexed.filter(({ plan }) => plan.needPrefer);
    const where = flightWords(preferring.map(({ flight }) => flight), flights);
    if (preferring.length && preferring.every(({ plan }) => plan.free)) {
        const { before } = several ? sittingTogether(groupSeating(preferring), where, true) : { before: '' };
        return { kind: 'seat-preference', alone: `${before}Window or aisle?`, withBags: (bags) => `${before}Want ${bags}, and window or aisle?`, answers: (bags) => (bags ? [['aisle, no bag', `${bags.none} --prefer aisle`], [`${bags.aBag} and a window`, `${bags.some} --prefer window`]] : [['window', '--prefer window'], ['aisle', '--prefer aisle']]) };
    }
    if (preferring.length) {
        const { before, within } = several ? sittingTogether(groupSeating(preferring), where, false) : { before: '', within: '' };
        const seats = `${several ? `seats${within}` : 'a seat'}${where} (${seatPriceWords(preferring.map(({ plan }) => plan.paid), several, currency)}, window or aisle)`;
        return {
            kind: 'seat-preference',
            alone: `${before}Want ${seats}? Or I'll leave ${several ? 'them' : 'it'} to the airline.`,
            withBags: (bags) => `${before}Want ${bags} or ${seats}? Or I'll leave both to the airline.`,
            answers: (bags) => (bags ? [['just the window', `${bags.none} --prefer window --paid-seats yes`], [`${bags.aBag}, no seat`, `${bags.some} --prefer any --paid-seats no`], ['neither', `${bags.none} --prefer any --paid-seats no`]] : [['window', '--prefer window --paid-seats yes'], ['no', '--prefer any --paid-seats no']]),
        };
    }
    const paying = indexed.filter(({ plan }) => plan.paidAsk);
    if (!paying.length) return undefined;
    const blocks = paying.map(({ plan, flight }) => ({ flight, seats: plan.paid.seats }));
    const named = namedSeats(blocks, flights, group, seatsCost(blocks, currency));
    const freeSeat = several ? 'free seats' : 'a free seat';
    // With free seats to fall back on, a no to these still gets a seat.
    const fallback = paying.every(({ plan }) => plan.free);
    const otherwise = fallback ? `pick ${several ? 'free seats' : 'a free one'}` : 'leave seats to the airline';
    const missing = unconfirmedWords(prefer, paying.filter(({ plan }) => !plan.paid.matched).length, paying.length);
    return {
        kind: 'paid-seats',
        alone: `${missing}Want ${named}? Or I'll ${otherwise}.`,
        withBags: (bags) => `Want ${bags}? ${missing}I'll put you in ${named}, or ${otherwise}.`,
        answers: (bags) => {
            if (!bags) return [['yes', '--paid-seats yes'], [fallback ? 'a free one' : 'no', '--paid-seats no']];
            if (fallback) return [['just those seats', `${bags.none} --paid-seats yes`], [`${bags.aBag} and ${freeSeat}`, `${bags.some} --paid-seats no`], [`just ${freeSeat}`, `${bags.none} --paid-seats no`]];
            return [['just the seat', `${bags.none} --paid-seats yes`], [`${bags.aBag}, no seat`, `${bags.some} --paid-seats no`], ['neither', `${bags.none} --paid-seats no`]];
        },
    };
}

// The seats already picked, for a bag question that leaves nothing to ask about them, after unconfirmed: " I'll put you in 30K, a window, at no charge."
function pickedSeats(plans, flights, group, currency, unconfirmed) {
    const blocks = plans.map((plan, flight) => ({ flight, seats: plan.picks ?? [] })).filter((block) => block.seats.length);
    return blocks.length ? ` ${unconfirmed}I'll put you in ${namedSeats(blocks, flights, group, seatsCost(blocks, currency))}.` : '';
}

// What named seats cost: "at no charge", "for $20", "for $20 each", or "for $20 in all" when a block mixes free and paid seats.
function seatsCost(blocks, currency) {
    const prices = blocks.flatMap((block) => block.seats.map((pick) => pick.price));
    const cost = prices.reduce((sum, price) => sum + price, 0);
    if (cost === 0) return 'at no charge';
    if (prices.length === 1) return `for ${priceText(cost, currency)}`;
    return new Set(prices).size === 1 ? `for ${priceText(prices[0], currency)} each` : `for ${priceText(cost, currency)} in all`;
}

// The flags that leave seats to the airline, dropping any seat the user named.
const leaveSeats = '--prefer any --paid-seats no --seat none';

// Why seats can't be picked after a failed read: for now, or for this booking once Duffel said not to retry.
const unreadWhy = (retry) => (retry ? 'shown for this flight right now' : 'chosen for this flight here');

// The question for a user who asked for a seat when the seats read failed: never booked without it unheard. Duffel documents no retry for a read like seat_map_unavailable, so a second read waits for the user's word ("try again"); one Duffel says not to retry (tools flights seats' --seats-retry no) is never read again.
function unreadSeatQuestion(answers, group) {
    const several = group.length > 1;
    const named = [...new Set(answers.requests.map((request) => request.designator))];
    const wanted = named.length ? `get you ${andList(named)}` : several ? 'pick your seats' : `get you ${positionWords[answers.prefer] ?? 'a'} seat`;
    const leave = `leave ${several || named.length > 1 ? 'them' : 'it'} to the airline`;
    const why = `Seats ${answers.retried ? 'still ' : ''}can't be ${unreadWhy(answers.retry)}, so I can't ${wanted}`;
    const alone = answers.retry ? `${why} yet. Should I try again in a moment, or ${leave}?` : `${why}. Should I ${leave}, or would you rather pick another flight?`;
    return { kind: 'seats-unread', alone, answers: () => [[leave, leaveSeats]] };
}

// The one question to put to the user, what it asks about, and the flags its likely answers run with: a seat the user named, or one the seats read can't give yet, is settled before the bags, and otherwise bags and seats share one question, naming any seats already picked.
function oneQuestion(seatAsk, bagAsk, picked) {
    if (seatAsk && (!bagAsk || ['seat-request', 'seats-unread'].includes(seatAsk.kind))) return { ask: seatAsk.alone, asking: [seatAsk.kind], examples: seatAsk.answers() };
    if (seatAsk) return { ask: seatAsk.withBags(bagAsk.text), asking: ['bags', seatAsk.kind], examples: seatAsk.answers(bagAsk) };
    if (bagAsk) return { ask: `Want ${bagAsk.text}?${picked}`, asking: ['bags'], examples: bagAsk.answers };
    return { ask: '', asking: [], examples: [] };
}

// "14A (window)", "14A and 14B together (window for you)", "30K and 32A apart (window for you)", "27B" where the map doesn't show where it sits, per flight when they differ, after unconfirmed.
function seatWords(plans, flights, group, unconfirmed) {
    const chosen = plans.map((plan, i) => ({ plan, flight: flights[i] })).filter(({ plan }) => plan.picks?.length);
    if (!chosen.length) return undefined;
    const phrase = ({ plan }) => {
        const ordered = group.map((t) => plan.picks.find((p) => p.traveller === t)).filter(Boolean);
        const names = andList(ordered.map((p) => p.seat.designator).sort(byDesignator));
        const where = position(ordered[0].seat);
        const sitting = ordered.length > 1 ? ` ${namedSittingWords[seating(ordered.map((p) => p.seat))]}` : '';
        if (where === 'unknown') return `${names}${sitting}`;
        return `${names}${sitting} (${where}${ordered.length > 1 ? ` for ${lowerLabel(ordered[0].traveller.label)}` : ''})`;
    };
    const phrases = chosen.map(phrase);
    const noun = chosen.length > 1 || chosen[0].plan.picks.length > 1 ? 'Seats' : 'Seat';
    if (new Set(phrases).size === 1) return `${unconfirmed}${noun} ${phrases[0]}${chosen.length === 1 ? '' : chosen.length === 2 && chosen[1].flight.way === 'back' ? ' both ways' : ' on every flight'}`;
    return `${unconfirmed}${noun} ${chosen.map((c, i) => `${phrases[i]} ${c.flight.way}`).join(', ')}`;
}

// The answers to plan with: those given, then the earlier choice's for any left out, then the seat preference memory holds, read only when none is given. Seats named by number, and those to avoid, carry only to the same flights, since another plane numbers its seats its own way; there the position of the first traveller's seat stands for them.
function carriedAnswers(args, offer) {
    const { earlier, remembered, ...given } = args;
    const sameFlights = earlier?.flights === flightsKey(offer);
    const carried = !earlier ? {} : sameFlights ? earlier.answers : { ...earlier.answers, seat: undefined, not: undefined, prefer: preferElsewhere(earlier) };
    const answers = { ...carried, ...given };
    const fromMemory = answers.prefer === undefined && remembered?.();
    return fromMemory ? { answers: { ...answers, prefer: fromMemory }, fromMemory: true } : { answers, fromMemory: false };
}

// The preference to pick by on other flights: a seat named by number there gives its position, unless the user said which they prefer; front carries either way.
function preferElsewhere({ answers, lead }) {
    const words = (answers.prefer ?? 'any').split(',').map((word) => word.trim().toLowerCase());
    const kind = words.find((word) => word !== 'front') ?? 'any';
    if (!answers.seat || !lead || kind !== 'any') return answers.prefer;
    return [lead, ...(words.includes('front') ? ['front'] : [])].join(',');
}

// What differs from the choice the user said yes to, as `<fact>: was <then>, now <now>` in the user's words, the way flight-details.mjs --compare prints a change. Facts compare by what was picked, not by wording.
function changesFrom(earlier, choice) {
    const cost = ({ amount, currency }) => priceText(toMinor(amount, currency), currency);
    // Picks carry no prices: those are compared once, in total.
    const facts = [
        ['seats', earlier.picks.seats, choice.picks.seats, earlier.seats, choice.seats],
        ['bags', earlier.picks.bags, choice.picks.bags, earlier.bags, choice.bags],
        ['bags and seats', earlier.extras, choice.extras, cost(earlier.extras), cost(choice.extras)],
    ];
    return facts.filter(([, was, now]) => JSON.stringify(was) !== JSON.stringify(now)).map(([fact, , , was, now]) => `${fact}: was ${was ?? 'none'}, now ${now ?? 'none'}`);
}

// read is the seat maps, undefined when the seats read failed: what the flight sells is then unknown. args.earlier is the choice --same-as names.
export function planExtras(offer, read, args) {
    const unread = read === undefined;
    const seatMaps = read ?? [];
    const { answers: given, fromMemory } = carriedAnswers(args, offer);
    const answers = parseAnswers(given, offer);
    const currency = offer.total_currency;
    const flights = flightsOf(offer);
    const notes = fromMemory ? [`the seat preference ${given.prefer} is from memory, so don't ask it`] : [];
    const checkedOptions = bagOptions(offer, 'checked');
    const carryOptions = bagOptions(offer, 'carry_on');
    const offers = [bagOffer(offer, answers.travellers, carryOptions, 'carry_on'), bagOffer(offer, answers.travellers, checkedOptions, 'checked')].filter(Boolean);
    const undecided = offers.filter((o) => (o.type === 'checked' ? answers.checked : answers.carryOn) === undefined);
    const bags = [...pickBags(offer, answers.travellers, checkedOptions, answers.checked ?? new Map(), 'checked', notes), ...pickBags(offer, answers.travellers, carryOptions, answers.carryOn ?? new Map(), 'carry_on', notes)];
    const group = answers.travellers.filter((t) => !t.infant);
    const plans = flights.map((flight, i) => {
        const seatMap = seatMaps.find((map) => map.segment_id === flight.id);
        return seatMap ? planFlight(seatMap, i + 1, group, answers) : { unsold: true };
    });
    // A seat the user asked for in this conversation, not one memory holds, is never dropped unheard.
    const seatWanted = answers.requests.length > 0 || answers.paid === true || (!fromMemory && (['window', 'aisle'].includes(answers.prefer) || answers.front));
    // A read Duffel said not to retry stays unread on every later run for this offer.
    const keepFlags = unread && !answers.retry ? ['--seats-retry no'] : [];
    // A failed read says nothing about what the flight sells; an agent once told a family their fare assigned seats at check-in.
    if (unread && !seatWanted) notes.push(`the seat map couldn't be read, so tell the user seats can't be ${unreadWhy(answers.retry)}, never that the fare has no seat selection or assigns seats at check-in, and book without seats; if they ask for one, run this again with what they said${keepFlags.map((flag) => ` and ${flag}`).join('')}`);
    const sellsSeats = plans.some((plan) => !plan.unsold);
    const seatAsk = unread && seatWanted ? unreadSeatQuestion(answers, group) : sellsSeats ? seatQuestion(plans, flights, group, answers.prefer, currency) : undefined;
    const picked = plans.filter((plan) => plan.picks?.length);
    const unconfirmed = unconfirmedWords(answers.prefer, picked.filter((plan) => plan.unmatched).length, picked.length);
    const question = oneQuestion(seatAsk, undecided.length ? bagQuestion(undecided, currency, flights) : undefined, pickedSeats(plans, flights, group, currency, unconfirmed));
    for (const plan of plans) {
        for (const pick of plan.picks ?? []) {
            if (pick.seat.disclosures.length) notes.push(`${pick.seat.designator}: the airline says "${pick.seat.disclosures.join('; ')}"; tell the user`);
            if (position(pick.seat) === 'unknown') notes.push(`${pick.seat.designator}: the seat map doesn't show where it sits, so never call it a window, an aisle or a middle seat`);
        }
        if (plan.unmatched && !plan.ask) notes.push(`no open seat the seat map shows as ${positionWords[answers.prefer]} seat is left on a flight, as the Seats: line says; never call the seat picked there one`);
    }
    const seatPicks = plans.flatMap((plan) => plan.picks ?? []);
    // Each bag service is one traveller's on one slice and each seat service one traveller's on one flight, so no id repeats.
    const services = [
        ...bags.flatMap((bag) => bag.services.map((service) => ({ id: service.id, quantity: bag.quantity }))),
        ...seatPicks.map((pick) => ({ id: serviceFor(pick.seat, pick.traveller).id, quantity: 1 })),
    ];
    const extrasMinor = bags.reduce((sum, bag) => sum + bag.price, 0) + seatPicks.reduce((sum, pick) => sum + pick.price, 0);
    const fareMinor = toMinor(offer.total_amount, currency);
    const breakdown = [
        ...plans.flatMap((plan, i) => (plan.picks ?? []).map((pick) => `seat ${pick.seat.designator}${flights.length > 1 ? ` ${flights[i].way}` : ''} ${priceText(pick.price, currency)}`)),
        ...bags.map((bag) => `${bag.quantity} ${bagNouns[bag.type]}${bag.quantity === 1 ? '' : 's'} for ${lowerLabel(bag.traveller.label)} ${priceText(bag.price, currency)}`),
    ];
    const picks = plans.flatMap((plan, i) => (plan.picks ?? []).map((pick) => ({ traveller: pick.traveller.n, flight: i + 1, seat: pick.seat.designator, position: position(pick.seat), price: fromMinor(pick.price, currency) })));
    const lead = picks.find((pick) => pick.traveller === group[0].n)?.position;
    // What --same-as reads back after a booking with this choice doesn't go through: the answers that made it, which carry to another offer, and what they picked, which a replacement is compared with. A failed read's --seats-retry is that read's alone.
    const choice = {
        answers: Object.fromEntries(Object.entries(given).filter(([key]) => key !== 'seats-retry')),
        flights: flightsKey(offer),
        picks: { seats: picks.map(({ price, ...pick }) => pick), bags: bags.map((bag) => ({ traveller: bag.traveller.n, type: bag.type, slice: bag.slice, quantity: bag.quantity })) },
        seats: seatAsk ? undefined : unread ? `None, since seats can't be ${unreadWhy(answers.retry)}` : sellsSeats ? (seatWords(plans, flights, group, unconfirmed) ?? 'None picked, so the airline assigns them at check-in') : undefined,
        bags: [bagWords(bags.filter((bag) => bag.type === 'carry_on'), 'carry_on', flights), bagWords(bags.filter((bag) => bag.type === 'checked'), 'checked', flights)].filter(Boolean).join('; ') || undefined,
        extras: { amount: fromMinor(extrasMinor, currency), currency },
        lead: lead === 'middle' || lead === 'unknown' ? 'any' : lead,
    };
    return {
        ...question,
        picks,
        seats: choice.seats,
        bags: choice.bags,
        extras: { ...choice.extras, breakdown },
        total: { amount: fromMinor(fareMinor + extrasMinor, currency), currency, fare: offer.total_amount },
        services,
        notes,
        nothingSold: !offers.length && !sellsSeats && !unread,
        replacing: Boolean(args.earlier),
        retry: answers.retry,
        keepFlags,
        // A question leaves the choice open, so only a settled one is compared.
        changed: args.earlier && !question.ask ? changesFrom(args.earlier, choice) : [],
        record: choice,
    };
}

// JSON in single quotes for a shell, any single quote inside written as JSON's \u0027.
const quoted = (value) => `'${JSON.stringify(value).replaceAll("'", '\\u0027')}'`;

export function extrasLines(plan) {
    const lines = [];
    const { currency } = plan.total;
    if (plan.ask) lines.push(`Ask: ${plan.ask}`);
    if (plan.nothingSold) lines.push('No extras: this flight sells no bags or seats here, so say nothing about either.');
    // Message 3 gives these lines as printed, so each is a sentence: without its period, "check-in" ran into "Shall I book it" in the web chat (dev, 2026-10-07).
    if (plan.seats) lines.push(`Seats: ${plan.seats}.`);
    if (plan.bags) lines.push(`Bags: ${plan.bags}.`);
    if (plan.services.length) lines.push(`Extras: ${priceText(toMinor(plan.extras.amount, currency), currency)}: ${plan.extras.breakdown.join(', ')}`);
    lines.push(`Total: ${money(plan.total.amount, currency, true)}${plan.services.length ? `, with the ${money(plan.total.fare, currency, true)} fare` : ''}`);
    // The services, and the choice --same-as carries to another offer, go in as written, not read back from a file a replaced sandbox would have lost.
    if (!plan.ask) lines.push(`Book with: --expected-total ${plan.total.amount} --currency ${currency}${plan.services.length ? ` --services ${quoted(plan.services)}` : ''}`);
    if (!plan.ask && !plan.nothingSold) lines.push(`Same as: ${quoted(plan.record)}`);
    for (const change of plan.changed) lines.push(`Changed: ${change}`);
    for (const note of plan.notes) lines.push(`Note: ${note}`);
    lines.push(nextStep(plan));
    return lines;
}

// The step after this run, which the flights skill's Bags and seats gives too: agents asked about extras, the traveller details and booking in one message.
function nextStep(plan) {
    const answers = `${plan.examples.map(([said, flags]) => `"${said}" is ${flags}`).join(', ')}; use no paid extras for an unanswered optional choice`;
    // A failed seats read can come after the pick reply, with the details in or a booking under way.
    const asking = `Next: resolve covered choices from existing instructions using these flags before asking. Ask only for remaining choices or charges under Booking authority in the flights skill: ${plan.ask}`;
    // Flags every later run for this offer keeps.
    const kept = [...(plan.replacing ? ['the same --same-as'] : []), ...plan.keepFlags];
    const withKept = kept.map((flag) => ` and ${flag}`).join('');
    // Duffel documents no retry for a failed seats read, so only the user's word reads them again.
    if (plan.asking.includes('seats-unread') && plan.retry) return `${asking} Read the seats again only on the user's word, never on a wake, timer or loop of your own: on "try again", run the same tools flights seats --json command into the same file, then this again with the same answers${withKept} and --seats-retry again; ${answers}.`;
    if (plan.asking.includes('seats-unread')) return `${asking} Never read these seats again, and run this again with ${kept.join(' and ')}: ${answers}; another flight is a new pick from the cards.`;
    if (plan.ask) return `${asking} On the answer, run this again with what the user said${withKept} (${answers}).`;
    if (plan.replacing && !plan.changed.length) return 'Next: the bags and seats match the previous selection. Apply Booking authority in the flights skill to the current offer and total; preserve the booking route\'s retry limits.';
    if (plan.replacing) return "Next: report the Changed: lines with the Seats:, Bags: and Total:. Apply Booking authority in the flights skill to any changed choice or charge; honor the route's retry limits.";
    return 'Next: recover and validate applicable traveller details. Apply Booking authority in the flights skill. Every tools flights book for these extras, including --check, takes the Book with: flags.';
}

// The choice --same-as names, as an earlier run printed it on its Same as: line once nothing was left to ask.
function parseEarlier(value) {
    let earlier;
    try {
        earlier = JSON.parse(value);
    } catch {
        // Left unset: not a Same as: value, as when a file path is passed.
    }
    if (!earlier?.answers || !earlier.picks) throw new Error("--same-as takes the Same as: value an earlier run printed with the Book with: flags the booking took, in its single quotes. Without one, run this without --same-as, with the answers the user gave (--bags, --prefer, --paid-seats, --seat), and give the user the Seats:, Bags: and Total: it prints before booking");
    return earlier;
}

// A seats read that failed leaves its file empty: what the flight sells is then unknown.
function loadSeatMaps(file) {
    const text = file ? readFileSync(file, 'utf8') : '';
    if (!text.trim()) return undefined;
    const saved = JSON.parse(text);
    const maps = saved.structured?.seat_maps ?? saved.seat_maps;
    if (!Array.isArray(maps)) throw new Error(`${file} is not a saved tools flights seats --json result`);
    return maps;
}

const flags = ['offer', 'seats', 'who', 'bags', 'carry-on', 'prefer', 'memory', 'paid-seats', 'seat', 'not', 'lap', 'seats-retry', 'same-as'];
// Flags whose values are comma-separated lists, which a repeated flag adds to: an agent once passed --seat 1:11A --seat 2:11C, and only 11C was kept.
const listFlags = ['bags', 'carry-on', 'seat', 'not', 'lap'];

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i += 2) {
        const name = argv[i].replace(/^--/, '');
        if (!argv[i].startsWith('--') || !flags.includes(name) || argv[i + 1] === undefined) throw new Error(`unknown or valueless argument ${argv[i]}; extras.mjs takes ${flags.map((f) => `--${f}`).join(', ')}`);
        if (args[name] !== undefined && !listFlags.includes(name)) throw new Error(`--${name} was given twice; give it once`);
        args[name] = args[name] === undefined ? argv[i + 1] : `${args[name]},${argv[i + 1]}`;
    }
    if (!args.offer) throw new Error('needs --offer <offer.json>, the saved tools flights offer --json read the pick reply was written from, and --seats <seats.json> when the seats read worked');
    return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        const { offer, seats, memory, 'same-as': sameAs, ...answers } = parseArgs(process.argv.slice(2));
        const earlier = sameAs && parseEarlier(sameAs);
        const plan = planExtras(loadOffer(offer), loadSeatMaps(seats), { ...answers, earlier, remembered: () => rememberedPreference(memoryLines(memory)) });
        console.log(extrasLines(plan).join('\n'));
    } catch (error) {
        console.error(error.message);
        process.exit(2);
    }
}
