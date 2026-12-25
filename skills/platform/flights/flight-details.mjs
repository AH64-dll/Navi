// Prints what the user needs to know about one chosen offer beyond the card they picked it from, then what Message 2 asks for: from the saved search through cards.json, or from a fresh `tools flights offer --json` read.
// From a fresh read, the note ends with what the read's own text says comes next, which the agent never reads in a file saved with --json: how a booking here is paid, and what the pick reply holds.
// With --all, or --offer without --cards, prints every detail instead. With --compare, prints only the material facts a fresh read changed from the offer the user saw, and exits 10 when anything changed. With --offer and --bags, prints only the bags the fare includes and the bags sold with it, for a question about them.
// Usage: node /skills/platform/flights/flight-details.mjs --cards /tmp/cards.json --option 3
//        node /skills/platform/flights/flight-details.mjs --offer /tmp/offer.json --cards /tmp/cards.json --option 3
//        node /skills/platform/flights/flight-details.mjs --cards /tmp/cards.json --option 3 --all
//        node /skills/platform/flights/flight-details.mjs --offer /tmp/offer.json --option 3
//        node /skills/platform/flights/flight-details.mjs --offer /tmp/offer-3.json --bags
//        node /skills/platform/flights/flight-details.mjs --compare /tmp/checked.json --cards /tmp/cards.json --option 3
//        node /skills/platform/flights/flight-details.mjs --compare /tmp/checked.json --seen /tmp/offer.json
import { airline, bags as cardBags, brand, capitalized, changes, clock, dayLabel, feeInFareCurrency, hoursMinutes, money, policy, sameFlights, sentenceCase, shownOnCard, stopCount, stopsLabel, travellerType, travellers, tripLabel, wallMinutes, withDuration } from './cards.mjs';
import { bagsSold } from './extras.mjs';
import { carriersOf, listedProgrammes, programmeName } from './loyalty-programmes.mjs';
import { allowance, bagCount, bagsNotListed, changeRule, loadOffer, optionOffers, readCards, readSaved, refundRule, savedNotes } from './search.mjs';

const arg = (name) => {
    const index = process.argv.indexOf(`--${name}`);
    return index === -1 ? undefined : process.argv[index + 1];
};
// A search price this close to expiry may be gone before the user reads it, so it is re-read before the details go out.
const refreshMinutes = 10;
// Not 1, 2 or 3, which a failed `tools` call in the same command can exit with, so a failed re-read never reads as a change.
const changedExit = 10;
const plural = { adult: 'adults', child: 'children', infant: 'infants' };

// The chosen option of a render: its offer and the card it was drawn on, with all the render's offers, which the card plan numbers from 1.
function chosenOnCard(cardsFile, option) {
    const deck = readCards(cardsFile, option);
    const offers = optionOffers(deck.options);
    // Shown numbers can go on from earlier cards.
    const n = deck.options.findIndex((entry) => entry.option === Number(option)) + 1;
    return { offers, n, seen: offers[n - 1], card: deck.cards.find((entry) => entry.options.includes(Number(option))) };
}

// Whether a total the user saw on a card is written to the cent: as the card wrote it, unless rounding to dollars would hide the change.
const centsSeen = (shown, seen, now) => shown.has('cents') || Math.round(Number(seen.total_amount)) === Math.round(Number(now.total_amount));

function requireUnexpired(offer, option) {
    const leftMs = new Date(offer.expires_at).getTime() - Date.now();
    if (leftMs < refreshMinutes * 60000) throw new Error(`Option ${option}'s price from the search ${leftMs <= 0 ? 'has expired' : `expires in under ${refreshMinutes} minutes`}. Re-read it with tools flights offer and print the note with --offer <offer.json> --cards <cards.json> --option <n>.`);
    return offer;
}

function travellerLabel(passenger) {
    const type = passenger.type === 'infant_without_seat' ? 'infant on a lap' : passenger.type.replaceAll('_', ' ');
    return passenger.age == null ? type : `${type}, age ${passenger.age}`;
}

// A traveller's bags on one flight in words, saying only what the airline lists: a kind of bag it gives no allowance for is left out, and with none at all they are not listed, never none.
function bagText(baggages) {
    const { carry_on: carryOn, checked } = allowance({ baggages });
    const words = [carryOn === undefined ? undefined : bagCount('carry_on', carryOn), checked === undefined ? undefined : bagCount('checked', checked)].filter(Boolean);
    return words.length ? words.join(' and ') : bagsNotListed;
}

function distinct(values) {
    return [...new Set(values.filter(Boolean))];
}

// One text per traveller, grouped by traveller type, naming single travellers when a type is split. Types go adult, child, infant and travellers in offer order, so the text does not depend on the order a read lists travellers in.
function perTraveller(offer, textById) {
    const texts = distinct([...textById.values()]);
    if (texts.length === 1) return offer.passengers.length === 1 ? texts[0] : `${texts[0]} for every traveler`;
    const groups = [];
    for (const type of Object.keys(plural)) {
        const members = offer.passengers.map((passenger, i) => ({ number: i + 1, type: travellerType(passenger), text: textById.get(passenger.id) })).filter((member) => member.type === type && member.text);
        if (distinct(members.map((member) => member.text)).length === 1) groups.push({ who: plural[type], text: members[0].text });
        else for (const member of members) groups.push({ who: `traveler ${member.number}`, text: member.text });
    }
    const byText = new Map();
    for (const { who, text } of groups) byText.set(text, [...(byText.get(text) ?? []), who]);
    return [...byText].map(([text, who]) => `${who.join(' and ')}: ${text}`).join('; ');
}

// Bags per traveller for one slice, one entry per flight. A flight with a different allowance is named, so a smaller allowance on one connection is not hidden.
function sliceBags(slice, offer) {
    const byPassenger = new Map();
    for (const segment of slice.segments) {
        for (const passenger of segment.passengers) byPassenger.set(passenger.passenger_id, [...(byPassenger.get(passenger.passenger_id) ?? []), { route: `${segment.origin.iata_code}-${segment.destination.iata_code}`, bags: bagText(passenger.baggages) }]);
    }
    const describe = (entries) => (distinct(entries.map((entry) => entry.bags)).length === 1 ? entries[0].bags : entries.map((entry) => `${entry.bags} on ${entry.route}`).join(', '));
    const texts = new Map([...byPassenger].map(([id, entries]) => [id, describe(entries)]));
    return [...texts.values()].every((text) => text === bagsNotListed) ? bagsNotListed : perTraveller(offer, texts);
}

function sliceFare(slice, offer) {
    const cabins = distinct(slice.segments.map((segment) => sentenceCase(segment.passengers[0]?.cabin_class_marketing_name)));
    const name = brand(offer, slice);
    if (!cabins.length) return name ?? 'not listed';
    if (!name || cabins.includes(name)) return cabins.join(' and ');
    return cabins.length === 1 && name.startsWith(cabins[0]) ? name : `${cabins.join(' and ')}, ${name}`;
}

function perks(conditions) {
    const said = (value, yes, no) => (value === true ? yes : value === false ? no : undefined);
    return [
        said(conditions?.advance_seat_selection, 'seat selection included', 'no advance seat selection'),
        said(conditions?.priority_boarding, 'priority boarding', 'no priority boarding'),
        said(conditions?.priority_check_in, 'priority check-in', 'no priority check-in'),
    ].filter(Boolean);
}

function loyalty(offer) {
    const programmes = listedProgrammes(offer);
    if (!programmes.length) return 'Frequent flyer programmes: not listed';
    const known = carriersOf(offer);
    const named = programmes.filter((code) => known.has(code)).map((code) => `${programmeName(code, offer)} (${code})`);
    const others = programmes.length - named.length;
    const count = (n) => `${n} ${named.length ? 'other ' : ''}program${n === 1 ? '' : 's'}`;
    if (!named.length) return `Frequent flyer programs accepted: ${count(others)}, none run by an airline on this trip`;
    return `Frequent flyer programs accepted: ${named.join(', ')}${others ? `, and ${count(others)}` : ''}`;
}

function carriageLinks(offer) {
    const operating = offer.slices.flatMap((slice) => slice.segments.map((segment) => segment.operating_carrier)).filter(Boolean);
    const seen = new Set();
    return [offer.owner, ...operating].filter((carrier) => carrier.conditions_of_carriage_url && !seen.has(carrier.iata_code) && seen.add(carrier.iata_code)).map((carrier) => `${carrier.name}: ${carrier.conditions_of_carriage_url}`);
}

// The sandbox clock runs in the user's timezone, so local time is the user's time; name the zone so the time is unambiguous.
function local(iso) {
    const date = new Date(iso);
    return `${date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} ${new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(date).find((part) => part.type === 'timeZoneName').value}`;
}

function details(offer, option, fromSearch) {
    const lines = [];
    const count = offer.passengers.length;
    const sameType = distinct(offer.passengers.map(travellerType)).length === 1;
    const perPerson = count === 1 ? '' : sameType ? ` (${money(Number(offer.total_amount) / count, offer.total_currency, true)} each)` : ' (the airline gives one total, not a price per traveller)';
    lines.push(`${option ? `Option ${option}: ` : ''}${airline(offer)}, ${tripLabel(offer).toLowerCase()}`);
    lines.push(`Price: ${money(offer.total_amount, offer.total_currency, true)} total for ${travellers(offer)}${perPerson}, including ${money(offer.tax_amount, offer.tax_currency ?? offer.total_currency, true)} taxes and fees`);
    offer.slices.forEach((slice, i) => {
        const label = offer.slices.length === 1 ? 'Departs' : offer.slices.length === 2 ? (i === 0 ? 'Outbound' : 'Return') : `Flight ${i + 1}`;
        const start = slice.segments[0];
        lines.push('');
        lines.push(`${label}, ${dayLabel(start.departing_at, true)}: ${withDuration(stopsLabel(slice), slice)}`);
        slice.segments.forEach((segment, j) => {
            if (j > 0) {
                const layover = wallMinutes(segment.departing_at) - wallMinutes(slice.segments[j - 1].arriving_at);
                lines.push(`  Change planes in ${segment.origin.city_name ?? segment.origin.name} (${segment.origin.iata_code}): ${hoursMinutes(layover)} layover`);
            }
            const from = `${segment.origin.iata_code}${segment.origin_terminal ? ` terminal ${segment.origin_terminal}` : ''}`;
            const to = `${segment.destination.iata_code}${segment.destination_terminal ? ` terminal ${segment.destination_terminal}` : ''}`;
            const flight = `${segment.marketing_carrier.name} ${segment.marketing_carrier.iata_code} ${Number(segment.marketing_carrier_flight_number)}`;
            const operated = segment.operating_carrier?.iata_code && segment.operating_carrier.iata_code !== segment.marketing_carrier.iata_code ? `, operated by ${segment.operating_carrier.name}` : '';
            lines.push(`  ${clock(segment.departing_at, start.departing_at)} ${from} (${segment.origin.name}) → ${clock(segment.arriving_at, start.departing_at)} ${to} (${segment.destination.name})`);
            lines.push(`  ${flight}${operated}${segment.aircraft?.name ? `, ${segment.aircraft.name}` : ''}`);
        });
        lines.push(`  Cabin and fare: ${sliceFare(slice, offer)}`);
        lines.push(`  Bags: ${sliceBags(slice, offer)}`);
        const extras = perks(slice.conditions);
        lines.push(`  Seats and boarding: ${extras.length ? extras.join(', ') : 'not listed'}`);
        const sliceChange = slice.conditions?.change_before_departure;
        if (sliceChange && JSON.stringify(sliceChange) !== JSON.stringify(offer.conditions?.change_before_departure)) lines.push(`  Changes on this flight: ${policy(sliceChange, changeRule, offer.total_currency)}`);
    });
    lines.push('');
    lines.push(`Changes and refunds: ${changes(offer)}`);
    lines.push(`Passport details: ${offer.passenger_identity_documents_required ? 'needed for every traveler' : 'not needed'}`);
    lines.push(loyalty(offer));
    const links = carriageLinks(offer);
    if (links.length) lines.push(`Conditions of carriage: ${links.join('; ')}`);
    lines.push('');
    lines.push('Travelers to name, in this order:');
    offer.passengers.forEach((passenger, i) => lines.push(`  Traveler ${i + 1}: ${travellerLabel(passenger)}`));
    lines.push('');
    const leftMs = new Date(offer.expires_at).getTime() - Date.now();
    const left = Math.floor(leftMs / 60000);
    const remaining = leftMs <= 0 ? ', and has already passed; check it again before booking' : left < 1 ? ', in under a minute' : `, in ${left} minute${left === 1 ? '' : 's'}`;
    lines.push(fromSearch ? `This is the price from the search at ${local(offer.created_at)}. It is confirmed again before booking, and expires ${local(offer.expires_at)}${remaining}.` : `This price expires ${local(offer.expires_at)}${remaining}.`);
    return lines.join('\n');
}

function sliceLabel(offer, i) {
    if (offer.slices.length === 1) return '';
    return offer.slices.length === 2 ? (i === 0 ? 'outbound ' : 'return ') : `leg ${i + 1} `;
}

const sliceFact = (offer, i, fact) => capitalized(`${sliceLabel(offer, i)}${fact}`);

// One line per slice, or a single line when every slice says the same.
function bySlice(offer, fact, texts) {
    if (distinct(texts).length === 1 && texts.every(Boolean)) return [`${capitalized(fact)}: ${texts[0]}`];
    return texts.flatMap((text, i) => (text ? [`${sliceFact(offer, i, fact)}: ${text}`] : []));
}

function localTime(iso) {
    const date = new Date(iso);
    return `${date.toLocaleTimeString('en-US', { timeStyle: 'short' })} ${new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(date).find((part) => part.type === 'timeZoneName').value}`;
}

// Without fareSeats, a booking user hears nothing about seat selection from the fare, since they choose seats with the airline once it's booked: test-mode JetBlue's fare listed no advance seat selection while its seat map sold free seats, and the user heard their fare assigned seats at check-in.
function seatsAndBoarding(conditions, fareSeats) {
    const seats = fareSeats && { true: 'seat selection included', false: 'seats are assigned at check-in' }[conditions?.advance_seat_selection];
    const included = [conditions?.priority_boarding === true && 'priority boarding', conditions?.priority_check_in === true && 'priority check-in'].filter(Boolean);
    return [seats, included.length && `${included.join(' and ')} included`].filter(Boolean).join(', ');
}

// Technical stops always, since no card says travellers stay on board; connections only for slices whose card leaves out the layovers.
function connections(offer, shown) {
    return offer.slices.flatMap((slice, i) => slice.segments.flatMap((segment, j) => {
        const stops = (segment.stops ?? []).map((stop) => sliceFact(offer, i, `stop in ${stop.airport.city_name ?? stop.airport.name} (${stop.airport.iata_code}) without changing planes`));
        const next = slice.segments[j + 1];
        if (!next || shown.has(`layovers ${i}`)) return stops;
        const [arrive, leave] = [segment.destination, next.origin];
        const where = arrive.iata_code === leave.iata_code ? `${arrive.city_name ?? arrive.name} (${arrive.iata_code})` : `${arrive.city_name ?? arrive.name}, landing at ${arrive.iata_code} and leaving from ${leave.iata_code}`;
        return [...stops, `${sliceFact(offer, i, `connection in ${where}`)}: ${hoursMinutes(wallMinutes(next.departing_at) - wallMinutes(segment.arriving_at))}`];
    }));
}

// Duffel's single-offer read leaves some search facts out (each slice's seat and boarding perks come back null), so for the same flights a fact the read lacks keeps the search's value, as the check before booking does.
function withSearchFacts(read, searched) {
    if (!sameFlights(read, searched)) return read;
    const keep = (fresh, old) => Object.fromEntries(Object.keys({ ...old, ...fresh }).map((key) => [key, fresh?.[key] ?? old?.[key] ?? null]));
    return { ...read, conditions: keep(read.conditions, searched.conditions), slices: read.slices.map((slice, i) => ({ ...slice, conditions: keep(slice.conditions, searched.slices[i].conditions) })) };
}

// Prints what the card the user picked from leaves out, so Message 1 never repeats the card, then what Message 2 needs.
function note(card, offers, option, offer, fareSeats) {
    const shown = shownOnCard(card, offers, option);
    const seen = offers[option - 1];
    const lines = [];
    if (Number(offer.total_amount) !== Number(seen.total_amount)) {
        const cents = centsSeen(shown, seen, offer);
        lines.push(`Price now: ${money(offer.total_amount, offer.total_currency, cents)} total (the card showed ${money(seen.total_amount, seen.total_currency, cents)})`);
    }
    // A read can name another seller than the search did. When the card's airline sells only another's flights, every card names that airline as flying them, so its taking over the sale is no news to the user.
    const flyingAirlines = new Set(seen.slices.flatMap((slice) => slice.segments.map((segment) => segment.marketing_carrier.iata_code)));
    const namedOnCard = offer.owner.iata_code === seen.owner.iata_code || (!flyingAirlines.has(seen.owner.iata_code) && flyingAirlines.has(offer.owner.iata_code));
    if (!namedOnCard) lines.push(`Sold by: ${airline(offer)} (the card showed ${airline(seen)})`);
    if (!shown.has('allFlights')) offer.slices.slice(1).forEach((slice, k) => {
        const start = slice.segments[0];
        const end = slice.segments.at(-1);
        lines.push(`${sliceFact(offer, k + 1, 'flight')}: ${dayLabel(start.departing_at)}, ${start.origin.iata_code} ${clock(start.departing_at, start.departing_at)} to ${end.destination.iata_code} ${clock(end.arriving_at, start.departing_at)}, ${withDuration(stopCount(slice) ? stopsLabel(slice, ' in ') : 'nonstop', slice)}`);
    });
    const bags = offer.slices.map((slice) => sliceBags(slice, offer));
    const sameBags = distinct(offer.slices.flatMap((slice) => slice.segments.flatMap((segment) => segment.passengers.map((passenger) => bagText(passenger.baggages))))).length === 1;
    // The card drew the first traveller's bags on the first flight from the search; a read the card would word otherwise, as one listing bags the search didn't, isn't on the card.
    if (!(shown.has('bags') && sameBags && cardBags(offer) === cardBags(seen))) lines.push(...bySlice(offer, 'bags', bags));
    const sliceChanges = offer.slices.map((slice) => slice.conditions?.change_before_departure).map((rule) => (rule && JSON.stringify(rule) !== JSON.stringify(offer.conditions?.change_before_departure) ? policy(rule, changeRule, offer.total_currency) : undefined));
    if (!shown.has('changes') || sliceChanges.some(Boolean)) {
        // Only what the airline lists: the user hears the terms once, and a rule it left out is no fact to pass on.
        const rules = [policy(offer.conditions?.change_before_departure, changeRule, offer.total_currency), policy(offer.conditions?.refund_before_departure, refundRule, offer.total_currency)].filter(Boolean);
        const changeFee = feeInFareCurrency(offer.conditions?.change_before_departure, offer.total_currency);
        if (rules.length) lines.push(`Changes and refunds: ${rules.join(', ')}${changeFee > Number(offer.total_amount) ? '; changing costs more than the fare' : ''}`);
        sliceChanges.forEach((rule, i) => rule && lines.push(`${sliceFact(offer, i, 'changes')}: ${rule}`));
    }
    const seats = offer.slices.map((slice) => seatsAndBoarding(slice.conditions, fareSeats));
    const seatsLabel = [seats.some((text) => text.includes('seat')) && 'seats', seats.some((text) => text.includes('priority')) && 'boarding'].filter(Boolean).join(' and ');
    if (seats.some(Boolean)) lines.push(...bySlice(offer, seatsLabel, seats));
    lines.push(...connections(offer, shown));
    if (!shown.has('operator')) {
        const routesByOperator = new Map();
        for (const segment of offer.slices.flatMap((slice) => slice.segments)) {
            if (segment.operating_carrier?.iata_code && segment.operating_carrier.iata_code !== segment.marketing_carrier.iata_code) routesByOperator.set(segment.operating_carrier.name, [...(routesByOperator.get(segment.operating_carrier.name) ?? []), `${segment.origin.iata_code}-${segment.destination.iata_code}`]);
        }
        for (const [name, routes] of routesByOperator) lines.push(`Operated by ${name}: ${routes.join(', ')}`);
    }
    const fares = offer.slices.map((slice) => sliceFare(slice, offer));
    const fareShown = (text, i) => shown.has('fares') || (shown.has('fare') && (i === 0 || text === fares[0]));
    if (!fares.some(fareShown)) lines.push(...bySlice(offer, 'fare', fares));
    else fares.forEach((text, i) => fareShown(text, i) || lines.push(`${sliceFact(offer, i, 'fare')}: ${text}`));
    const leftMs = new Date(offer.expires_at).getTime() - Date.now();
    const left = Math.floor(leftMs / 60000);
    return [
        lines.length ? 'Not on the card:' : 'Not on the card: nothing',
        ...lines.map((line) => `- ${line}`),
        '',
        'For Message 2:',
        `Passport details: ${offer.passenger_identity_documents_required ? 'needed for every traveler' : 'not needed'}`,
        'Travelers to name, in this order:',
        ...offer.passengers.map((passenger, i) => `  Traveler ${i + 1}: ${travellerLabel(passenger)}`),
        '',
        `${leftMs <= 0 ? `Expired at ${localTime(offer.expires_at)}` : `Expires ${localTime(offer.expires_at)}, ${left < 1 ? 'in under a minute' : `in ${left} minute${left === 1 ? '' : 's'}`}`}; for you alone, since nothing holds the price for the user.`,
    ].join('\n');
}

// The answer to a question about an offer's bags, from one read: what the fare includes, by flight and traveller, and what is sold with it, with prices.
function bagAnswer(offer) {
    return [
        ...bySlice(offer, 'bags the fare includes', offer.slices.map((slice) => sliceBags(slice, offer))),
        `Bags sold with this fare: ${bagsSold(offer) ?? 'none listed'}`,
        "Next: answer the user's bag question from these lines alone, in a sentence or two, with the prices as written. For what they don't list, say the airline doesn't list it here, never that the fare has none or that it isn't sold. Never look bags up in the browser or read this offer again for them.",
    ].join('\n');
}

const flightCode = (segment) => `${segment.marketing_carrier.iata_code} ${Number(segment.marketing_carrier_flight_number)}`;
const at = (iso, airport) => `${dayLabel(iso)} ${clock(iso, iso)} at ${airport.iata_code}`;

// Every traveller's value on one flight, or undefined when the read leaves it out for any of them.
function segmentFact(offer, segment, value) {
    const values = segment.passengers.map((passenger) => [passenger.passenger_id, value(passenger)]);
    return values.every(([, text]) => text) ? perTraveller(offer, new Map(values)) : undefined;
}

function carrierName(carrier) {
    return carrier?.iata_code ? `${carrier.name} (${carrier.iata_code})` : carrier?.name;
}

function technicalStops(segment) {
    if (!Array.isArray(segment.stops)) return undefined;
    return segment.stops.length ? segment.stops.map((stop) => stop.airport.iata_code).join(', ') : 'none';
}

// The facts a price check covers, keyed by position so both reads of an offer line up. A fact the read does not carry has no value, so a thinner read is not a change. `compared` is what must match, when it differs from the text shown; `currency` is a fee's, which a read may quote in another currency than the search. `cents` says whether the total is shown to the cent, as the user saw it.
function materialFacts(offer, cents = true) {
    const facts = new Map();
    const fact = (key, label, shown, compared = shown, currency = undefined) => facts.set(key, { label: capitalized(label), shown: shown || undefined, value: compared || undefined, currency });
    const penalty = (key, label, condition, words) => {
        const text = policy(condition, words, offer.total_currency, true);
        fact(key, label, text, text, condition?.allowed && Number(condition.penalty_amount ?? 0) ? condition.penalty_currency ?? offer.total_currency : undefined);
    };
    fact('total', 'total', money(offer.total_amount, offer.total_currency, cents), money(offer.total_amount, offer.total_currency, true));
    offer.slices.forEach((slice, i) => {
        const name = sliceLabel(offer, i);
        fact(`${i}.flights`, `${name}flights`, slice.segments.map((segment) => `${flightCode(segment)} ${segment.origin.iata_code}-${segment.destination.iata_code}`).join(', '));
        slice.segments.forEach((segment, j) => {
            const flight = `${name}flight ${j + 1} (${flightCode(segment)})`;
            fact(`${i}.${j}.departs`, `${flight} departure`, at(segment.departing_at, segment.origin));
            fact(`${i}.${j}.arrives`, `${flight} arrival`, at(segment.arriving_at, segment.destination));
            fact(`${i}.${j}.stops`, `${flight} technical stops`, technicalStops(segment));
            fact(`${i}.${j}.operator`, `${flight} operated by`, carrierName(segment.operating_carrier), segment.operating_carrier?.iata_code ?? segment.operating_carrier?.name);
            fact(`${i}.${j}.cabin`, `${flight} cabin`, segmentFact(offer, segment, (passenger) => passenger.cabin_class?.replaceAll('_', ' ')));
            facts.set(`${i}.${j}.bags`, { label: capitalized(`${flight} bags`), shown: segmentFact(offer, segment, (passenger) => bagText(passenger.baggages)), allowances: new Map(segment.passengers.map((passenger) => [passenger.passenger_id, allowance(passenger)])) });
        });
        fact(`${i}.fare`, `${name}fare`, slice.fare_brand_name);
        penalty(`${i}.changes`, `${name}changes on this flight`, slice.conditions?.change_before_departure, changeRule);
    });
    penalty('change', 'changes', offer.conditions?.change_before_departure, changeRule);
    penalty('refund', 'refunds', offer.conditions?.refund_before_departure, refundRule);
    return facts;
}

// Whether a flight's bags changed between two reads: only a kind of bag both list for a traveller compares, since one a read gives no allowance for is unknown there, not none.
function bagsChanged(was, now) {
    return [...now].some(([id, kinds]) => {
        const before = was.get(id);
        return Object.entries(kinds).some(([type, count]) => before[type] !== undefined && before[type] !== count);
    });
}

// The total the user saw is written as they saw it (`seenCents`). A slice or flight one side lacks is reported once, through that slice's flights line; its other facts have nothing to line up with. A fee quoted in two currencies can't be compared, so it isn't reported as a change.
function materialChanges(seen, checked, seenCents) {
    const [before, after] = [materialFacts(seen, seenCents), materialFacts(checked)];
    const lines = [];
    for (const [key, was] of before) {
        const now = after.get(key);
        if (now && was.currency && now.currency && was.currency !== now.currency) continue;
        const changed = !now ? key.endsWith('.flights') : was.allowances ? bagsChanged(was.allowances, now.allowances) : now.value !== undefined && now.value !== was.value;
        if (changed) lines.push(`${was.label}: was ${was.shown ?? 'not listed'}, now ${now?.shown ?? 'not in the offer'}`);
    }
    for (const [key, now] of after) if (!before.has(key) && key.endsWith('.flights')) lines.push(`${now.label}: was not in the offer, now ${now.shown}`);
    return lines;
}

try {
    const [cards, offer, compare, seen, option] = [arg('cards'), arg('offer'), arg('compare'), arg('seen'), arg('option')];
    if (compare) {
        if (offer || Boolean(cards) === Boolean(seen)) throw new Error('--compare <checked.json> needs the offer the user saw: --cards <cards.json> --option <n> for the saved search, or --seen <offer.json> for an earlier tools flights offer --json read');
        const checked = loadOffer(compare);
        const onCard = cards && chosenOnCard(cards, option);
        const changed = onCard ? materialChanges(onCard.seen, checked, centsSeen(shownOnCard(onCard.card, onCard.offers, onCard.n), onCard.seen, checked)) : materialChanges(loadOffer(seen), checked, true);
        if (changed.length) console.log(changed.join('\n'));
        process.exitCode = changed.length ? changedExit : 0;
    } else {
        if (seen || (!cards && !offer)) throw new Error('needs --cards <cards.json> --option <n> for the saved search, or --offer <offer.json>, the saved output of tools flights offer --json');
        if (process.argv.includes('--bags')) {
            if (!offer) throw new Error('--bags needs --offer <offer.json>, one tools flights offer --json read of the option asked about');
            console.log(bagAnswer(loadOffer(offer)));
        } else if (!cards) console.log(details(loadOffer(offer), option, false));
        else {
            const { offers, n, seen: searched, card } = chosenOnCard(cards, option);
            const chosen = offer ? withSearchFacts(loadOffer(offer), searched) : requireUnexpired(searched, option);
            if (process.argv.includes('--all')) console.log(details(chosen, option, !offer));
            else {
                // The tool gives these lines only to a user who books here, who chooses seats with the airline once it's booked.
                const after = offer ? savedNotes(readSaved(offer), 'Booking here', 'Next') : [];
                const text = note(card, offers, n, chosen, !after.length);
                console.log(after.length ? `${text}\n\n${after.join('\n')}` : text);
            }
        }
    }
} catch (error) {
    console.error(error.message);
    process.exit(2);
}
