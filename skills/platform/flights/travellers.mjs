// Prints missing and available traveller details for execution, with each field as `tools flights book` will send it and passports and frequent flyer numbers masked to their last 4 characters.
// Reads the travellers on stdin in book's shape, leaving out what isn't known yet ([] when nothing is), and refuses what it couldn't show as book will send it. Booking's own rules live in server/flightbooking/travellers.go; `tools flights book --check` checks the rest against a fresh read.
// Usage: node /skills/platform/flights/travellers.mjs --offer /tmp/offer-3.json --who 'You,Your wife,The baby' <<'EOF'
//        [{"traveller":1,"given_name":"Amelia","family_name":"Earhart","email":"amelia@example.com"}]
//        EOF
//        node /skills/platform/flights/travellers.mjs --cards /tmp/cards.json --option 1 --who 'You' <<'EOF' ...   (the one option on the cards, before any read)
// --who names each traveller as the user knows them, in the offer's order. --airline-site is a booking the agent makes on the airline's own site with the user's card, whose checkout, not tools flights book, checks the details and gives the total. Exits 2, saying why on stderr and never repeating a value, when the input can't be booked as written.
// Report labels and recovery guidance stay on stderr so they cannot become traveller fields.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { capitalized, travellerType } from './cards.mjs';
import { airlineCode, askedProgramme, programmeName, takenProgrammes } from './loyalty-programmes.mjs';
import { andList, loadOffer, optionOffers, readCards } from './search.mjs';

const keys = ['traveller', 'title', 'given_name', 'family_name', 'gender', 'born_on', 'email', 'phone', 'lap_of', 'passport', 'loyalty_programme_accounts'];
const passportParts = { number: 'number', issuing_country: 'issuing country', expires_on: 'expiry date' };
const accountKeys = ['airline_iata_code', 'account_number'];
// Duffel takes a frequent flyer number on an offer passenger only with names of 1 to 20 characters each (https://duffel.com/docs/api/v2/offers, Update a single offer passenger).
const maxLoyaltyNameLength = 20;
const titles = { mr: 'Mr', ms: 'Ms', mrs: 'Mrs', miss: 'Miss', dr: 'Dr' };
const genders = { m: 'Male', f: 'Female' };
const countries = new Intl.DisplayNames(['en'], { type: 'region' });

const utcDay = (value) => new Date(`${value}T00:00:00Z`);
// A real calendar date: Feb 30 would otherwise show as Mar 1, a date the user never gave.
const realDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(utcDay(value).getTime()) && utcDay(value).toISOString().startsWith(value);
const day = (value) => utcDay(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// Only adults searched without an age carry an infant and need their own email and phone, as book judges them.
const ageless = (passenger) => passenger.type === 'adult' && passenger.age == null;
const isInfant = (passenger) => travellerType(passenger) === 'infant';
const isYou = (label) => /^you$/i.test(label);
const adultNumbers = (offer) => offer.passengers.flatMap((passenger, i) => (ageless(passenger) ? [i + 1] : []));
const text = (entry, key) => (typeof entry[key] === 'string' ? entry[key].trim() : '');

// Labels go mid-sentence, as "you", "your wife" or "Sam", and as "yours", "your wife's" or "Sam's".
const them = (label) => (isYou(label) ? 'you' : /^your /i.test(label) ? `your${label.slice(4)}` : label);
const theirs = (label) => (isYou(label) ? 'yours' : `${them(label)}'s`);

function bookedOffer(offerFile, cardsFile, option) {
    if (Boolean(offerFile) === Boolean(cardsFile)) throw new Error("needs --offer <offer.json>, a saved tools flights offer --json read, or --cards <cards.json> --option <n>, and --who 'You,Your wife,...', one label per traveller in the offer's order, with the travellers on stdin");
    return offerFile ? loadOffer(offerFile) : optionOffers(readCards(cardsFile, option).options.filter((entry) => entry.option === Number(option)))[0];
}

// The traveller entries as book would take them, keyed by number; values aren't printed in errors, since this command's stdin carries them.
function parseTravellers(raw, offer, airlineSite) {
    let entries;
    try {
        entries = JSON.parse(raw);
    } catch {
        // Left unset: JSON.parse's message quotes the input, which carries the travellers.
    }
    if (!Array.isArray(entries) || entries.some((entry) => entry === null || typeof entry !== 'object' || Array.isArray(entry))) throw new Error(`stdin must be a JSON array with one object per traveller, keys ${keys.join(', ')}, as tools flights book takes them`);
    const problems = [];
    const byNumber = new Map();
    entries.forEach((entry, i) => {
        const accountKeysGiven = (accountsOf(entry) ?? []).flatMap((account) => Object.keys(account));
        const unknown = [...Object.keys(entry).filter((key) => !keys.includes(key)), ...Object.keys(entry.passport ?? {}).filter((key) => !Object.hasOwn(passportParts, key)).map((key) => `passport.${key}`), ...accountKeysGiven.filter((key) => !accountKeys.includes(key)).map((key) => `loyalty_programme_accounts.${key}`)];
        if (unknown.length) problems.push(`travellers entry ${i + 1} has unknown keys ${unknown.join(', ')}`);
        const n = entry.traveller;
        if (!Number.isInteger(n) || n < 1 || n > offer.passengers.length || byNumber.has(n)) problems.push(`travellers entry ${i + 1} needs "traveller": its own number from the offer's ${offer.passengers.length} travellers`);
        else byNumber.set(n, entry);
    });
    const adults = adultNumbers(offer);
    const carrying = new Set();
    const today = new Date().toISOString().slice(0, 10);
    for (const [n, entry] of byNumber) {
        const problem = (message) => problems.push(`Traveler ${n}: ${message}`);
        const passenger = offer.passengers[n - 1];
        if (text(entry, 'title') && !Object.hasOwn(titles, entry.title)) problem('title must be one of mr, ms, mrs, miss or dr');
        if (entry.gender !== undefined && !Object.hasOwn(genders, entry.gender)) problem('gender must be m or f');
        if (entry.born_on !== undefined && !realDate(entry.born_on)) problem('born_on must be the date of birth as YYYY-MM-DD');
        else if (entry.born_on > today) problem('born_on is in the future; check the date of birth');
        if (text(entry, 'email') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(entry, 'email'))) problem('email must be one plain address such as name@example.com; leave it out to ask for it');
        if (text(entry, 'phone') && !text(entry, 'phone').startsWith('+')) problem('phone needs its country code in front, such as +44 for the UK or +1 for the US; leave it out to ask for it');
        if (entry.lap_of) {
            const lapAdult = offer.passengers[entry.lap_of - 1];
            if (!isInfant(passenger)) problem('only infants travel on a lap; leave lap_of out');
            else if (!lapAdult || !ageless(lapAdult)) problem('lap_of must be the number of an adult');
            else if (carrying.has(entry.lap_of)) problem(`Traveler ${entry.lap_of} already has an infant on their lap, and each adult can carry one`);
            else carrying.add(entry.lap_of);
        } else if (isInfant(passenger) && adults.length === 1) problem(`an infant sits on the only adult's lap: set lap_of to ${adults[0]}`);
        if (entry.passport !== undefined && !offer.passenger_identity_documents_required) problem("this flight doesn't need passport details; leave passport out");
        if (entry.passport?.expires_on !== undefined && !realDate(entry.passport.expires_on)) problem('passport expires_on must be the expiry date as YYYY-MM-DD');
        if (entry.passport?.issuing_country !== undefined && !/^[A-Za-z]{2}$/.test(String(entry.passport.issuing_country))) problem("passport issuing_country must be the country's 2-letter code, such as GB or US");
        loyaltyProblems(offer, entry, airlineSite).forEach(problem);
    }
    if (problems.length) throw new Error(problems.join('\n'));
    return byNumber;
}

// A traveller's frequent flyer accounts when they are a list of objects, as book takes them.
function accountsOf(entry) {
    const accounts = entry.loyalty_programme_accounts;
    return Array.isArray(accounts) && accounts.every((account) => account !== null && typeof account === 'object' && !Array.isArray(account)) ? accounts : undefined;
}

// What book's frequent flyer accounts refuse (server/flightbooking/loyalty.go): an account in Duffel's shape, letters and digits, one per programme the offer takes, and names Duffel takes with it. [] says the user has none. On the airline's site its checkout takes the number, so only the shape is checked: the programmes the offer lists and Duffel's name limit are Duffel's alone.
function loyaltyProblems(offer, entry, airlineSite) {
    if (entry.loyalty_programme_accounts == null) return [];
    const accounts = accountsOf(entry);
    if (!accounts) return ['loyalty_programme_accounts must be a list of {airline_iata_code, account_number}, or [] when the user has none'];
    const taken = takenProgrammes(offer);
    const takes = () => (taken.length ? `it takes ${andList(taken.map((code) => `${programmeName(code, offer)} (${code})`))}` : 'it takes none');
    const problems = [];
    const seen = new Set();
    for (const account of accounts) {
        const code = text(account, 'airline_iata_code').toUpperCase();
        if (!airlineCode.test(code)) problems.push("a frequent flyer account's airline_iata_code must be its program's 2-character airline code, such as DL");
        else if (!/^[A-Za-z0-9]+$/.test(text(account, 'account_number'))) problems.push(`the ${code} frequent flyer account_number must be the number as the program prints it, in quotes, letters and digits only`);
        else if (!airlineSite && !taken.includes(code)) problems.push(`this flight doesn't take ${programmeName(code, offer)} numbers; ${takes()}. Leave that account out`);
        else if (seen.has(code)) problems.push(`has two ${code} frequent flyer numbers; pass the one to book with`);
        seen.add(code);
    }
    if (!airlineSite && accounts.length && ['given_name', 'family_name'].some((key) => text(entry, key).length > maxLoyaltyNameLength)) problems.push(`Duffel adds a frequent flyer number only with a first and last name of at most ${maxLoyaltyNameLength} characters each; ask the user whether to book without the number`);
    return problems;
}

// A passport or frequent flyer number as the block shows it: its last 4 characters, or none of a shorter one.
const lastFour = (number) => `••••${number.length > 4 ? number.slice(-4) : ''}`;

// The traveller's frequent flyer numbers as the block shows them: the programme by name and the number as its last 4 characters.
const accountLines = (offer, entry) => (entry.loyalty_programme_accounts ?? []).map((account) => `${programmeName(text(account, 'airline_iata_code').toUpperCase(), offer)}: ${lastFour(text(account, 'account_number'))}`);

// What book still needs from one traveler, one field per line; `lendsContact` is whether the user's own email and phone can stand in.
function stillNeeded(offer, passenger, entry, { their, askLap, lendsContact }) {
    const needs = [];
    if (passenger.type === 'adult' && !text(entry, 'title')) needs.push('Title (Mr, Ms, Mrs, Miss or Dr)');
    const names = ['given_name', 'family_name'].filter((key) => !text(entry, key));
    if (names.length) needs.push(`${names.length === 2 ? 'First and last name' : names[0] === 'given_name' ? 'First name' : 'Last name'} as on ${their} ID`);
    if (!text(entry, 'born_on')) needs.push('Date of birth');
    if (!text(entry, 'gender')) needs.push('Gender (M/F)');
    if (ageless(passenger)) {
        const orYours = lendsContact ? ", or the user's" : '';
        if (!text(entry, 'email')) needs.push(`Email${orYours}`);
        if (!text(entry, 'phone')) needs.push(`Phone number with country code${orYours}`);
    }
    if (offer.passenger_identity_documents_required) {
        const passport = entry.passport ?? {};
        const missing = Object.keys(passportParts).filter((key) => !text(passport, key));
        const lastFlight = offer.slices.at(-1).segments.at(-1).departing_at.slice(0, 10);
        if (missing.length) needs.push(`Passport ${andList(missing.map((key) => passportParts[key]))}`);
        else if (passport.expires_on <= lastFlight) needs.push(`A passport that's still valid after ${day(lastFlight)}`);
    }
    if (isInfant(passenger) && !entry.lap_of && askLap) needs.push("Whose lap they'll sit on");
    return needs;
}

// Given and family names run together, so a name of more than two words says where the last name starts.
function nameLine(entry) {
    const [given, family] = [text(entry, 'given_name'), text(entry, 'family_name')];
    const title = titles[entry.title];
    if (!given && !family) return title && `Title: ${title}`;
    const split = family && `${given} ${family}`.trim().split(/\s+/).length > 2 ? ` (last name ${family})` : '';
    return `Name: ${[title, given, family].filter(Boolean).join(' ')}${split}`;
}

function passportLine(passport) {
    const number = text(passport, 'number');
    const parts = [number && lastFour(number), passport.issuing_country && countries.of(passport.issuing_country.toUpperCase()), passport.expires_on && `expires ${day(passport.expires_on)}`].filter(Boolean);
    return parts.length ? `Passport: ${parts.join(', ')}` : '';
}

// A phone as book sends it in E.164: without the (0) trunk prefix in "+44 (0)20 ...", or the spaces and punctuation people type.
const toE164 = (phone) => phone.replace(/\(\s*0\s*\)/g, '').replace(/[\s().-]/g, '');

// A child or infant has their own email and phone, and book fills either one they lack from `lender`, their lap adult or else the first adult.
function contactLines(entry, lender) {
    const borrowed = lender ? ['email', 'phone'].filter((key) => !text(entry, key) && text(lender.entry, key)) : [];
    if (borrowed.length === 2) return [`Email and phone: same as ${theirs(lender.label)}`];
    const line = (key) => {
        const lent = borrowed.includes(key);
        const value = lent ? text(lender.entry, key) : text(entry, key);
        return value && `${capitalized(key)}: ${key === 'phone' ? toE164(value) : value}${lent ? ` (${theirs(lender.label)})` : ''}`;
    };
    return ['email', 'phone'].map(line);
}

function knownFields(offer, entry, lender, lapLabel) {
    return [
        nameLine(entry),
        entry.born_on && `Date of birth: ${day(entry.born_on)}`,
        entry.gender && `Gender: ${genders[entry.gender]}`,
        ...contactLines(entry, lender),
        passportLine(entry.passport ?? {}),
        ...accountLines(offer, entry),
        lapLabel && `Lap infant of: ${them(lapLabel)}`,
    ].filter(Boolean);
}

// The one optional line an adult gets on the first ask, before the user has sent any detail, when the offer takes a programme and the user hasn't said whether they have a number: it is never asked again, and never needed.
function loyaltyAsk(offer, passenger, entry, firstAsk) {
    if (!firstAsk || travellerType(passenger) !== 'adult' || entry.loyalty_programme_accounts !== undefined) return [];
    const asked = askedProgramme(offer);
    return asked ? [`${programmeName(asked, offer)} number, optional`] : [];
}

function travellerDetails(offer, byNumber, who) {
    if (who.length !== offer.passengers.length || who.some((label) => !label)) throw new Error(`--who needs one label for each of the offer's ${offer.passengers.length} travellers, in its order, comma-separated`);
    const firstAsk = !answeredAny(byNumber, who);
    const entryOf = (n) => byNumber.get(n) ?? {};
    const hasContact = (n) => text(entryOf(n), 'email') && text(entryOf(n), 'phone');
    const adults = adultNumbers(offer);
    const you = who.findIndex(isYou) + 1;
    const youLend = you > 0 && ageless(offer.passengers[you - 1]) && hasContact(you);
    return offer.passengers.map((passenger, i) => {
        const n = i + 1;
        const entry = entryOf(n);
        const lender = ageless(passenger) ? undefined : entry.lap_of || adults[0];
        return {
            label: who[i],
            needs: stillNeeded(offer, passenger, entry, { their: isYou(who[i]) ? 'your' : 'their', askLap: adults.length > 1, lendsContact: youLend && you !== n }),
            asks: loyaltyAsk(offer, passenger, entry, firstAsk),
            known: knownFields(offer, entry, lender && { label: who[lender - 1], entry: entryOf(lender) }, entry.lap_of && who[entry.lap_of - 1]),
        };
    });
}

// The fields still needed and those on file, as facts for main to ask from in its own words. A lone traveler other than the user still gets their heading, so "their ID" names someone.
function detailsBlock(travellers) {
    const several = travellers.length > 1;
    const headed = several || !isYou(travellers[0].label);
    const list = (lead, items) => {
        const listed = travellers.filter((traveller) => items(traveller).length);
        const group = (traveller) => [headed && traveller.label, ...items(traveller).map((item) => `- ${item}`)].filter(Boolean).join('\n');
        return listed.length ? [lead, ...listed.map(group)].join(headed ? '\n\n' : '\n') : '';
    };
    const need = list(`Needed for the ${several ? 'tickets' : 'ticket'}:`, (traveller) => [...traveller.needs, ...traveller.asks]);
    const have = list('On file:', (traveller) => traveller.known);
    return [need, have].filter(Boolean).join('\n\n');
}

// Fields only the user's own messages give: the account gives the user's name and email, and the parent their phone. An infant's lap_of isn't one: the search already says whose lap they ride on.
const answeredKeys = ['title', 'born_on', 'gender', 'passport', 'loyalty_programme_accounts'];

// Whether the user has sent this booking any detail of their own, or another traveller's: until then each block is the first ask.
const answeredAny = (byNumber, who) => [...byNumber].some(([n, entry]) => answeredKeys.some((key) => entry[key]) || (!isYou(who[n - 1]) && Object.keys(entry).some((key) => key !== 'traveller' && key !== 'lap_of')));

// The helper identifies field gaps; the skill owns recipient selection and booking authority.
function reportStep(travellers, byNumber, who, airlineSite) {
    const answered = answeredAny(byNumber, who);
    const label = (name) => `Report label: ${name}`;
    const asPrinted = 'route missing or ambiguous fields privately through main to their owner; keep the available details as execution context';
    const firstLine = 'Follow the flights skill for booking authority and disclosure scope';
    if (travellers.some((traveller) => traveller.needs.length)) return [label(answered ? 'Missing traveler details' : 'Traveler details'), `Next: recover missing fields from authorized evidence, then ${asPrinted}. ${firstLine}.`];
    const check = airlineSite ? "validate these travelers at the airline's checkout under Booking on the airline's site" : 'validate these travelers with tools flights book --check';
    return [label('Traveler details available'), `Next: ${check}. ${firstLine}.`];
}

const arg = (name) => {
    const index = process.argv.indexOf(`--${name}`);
    return index === -1 ? undefined : process.argv[index + 1];
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        const offer = bookedOffer(arg('offer'), arg('cards'), arg('option'));
        const who = (arg('who') ?? '').split(',').map((label) => label.trim());
        const airlineSite = process.argv.includes('--airline-site');
        const byNumber = parseTravellers(readFileSync(0, 'utf8'), offer, airlineSite);
        const travellers = travellerDetails(offer, byNumber, who);
        console.log(detailsBlock(travellers));
        // Keep execution instructions separate from the field report.
        console.error(reportStep(travellers, byNumber, who, airlineSite).join('\n'));
    } catch (error) {
        console.error(error.message);
        process.exit(2);
    }
}
