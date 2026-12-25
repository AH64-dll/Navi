// The facts for the message that gives the user the airline's page for an option from their cards, to book it themselves: when the agent couldn't complete the booking on the airline's site (--why, one honest sentence about what happened, opens the message), or when they asked for the page. It says it's a real booking they make on the airline's site, gives the flights to look for there, with the price the search showed, and the airline's own site.
// Usage: node /skills/platform/flights/airline-page.mjs --cards /tmp/cards*.json --option 3 [--why "Air France's site stopped me at a security check, so I couldn't book it there."]
//        add --page 'https://www.airline.example/' with the airline's official site when the script says it doesn't list it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { airlinePages } from './airline-pages.mjs';
import { airline, clock, segmentName } from './cards.mjs';
import { andList, flagValues, isRoundTrip, money, optionOffers } from './search.mjs';

const usage = "usage: airline-page.mjs --cards /tmp/cards*.json --option <n> [--why '<one sentence>'] [--page 'https://www.airline.example/']";

// The option the user picked, by its number, from every cards file of the trip.
function pickedOption(cardsFiles, option) {
    const options = cardsFiles.flatMap((file) => JSON.parse(readFileSync(file, 'utf8')).options);
    const matches = options.filter((entry) => entry.option === Number(option));
    if (new Set(matches.map((entry) => entry.id)).size > 1) throw new Error(`option ${option} names two flights in ${cardsFiles.join(' ')}: pass only the cards files of the trip the user is looking at`);
    if (!matches.length) throw new Error(`option ${option} is not in ${cardsFiles.join(' ')}, which list options ${options.map((entry) => entry.option).join(', ')}`);
    return matches[0];
}

// "Thursday, Nov 12", from a local departure time.
const day = (iso) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });

// One direction of the trip as the user finds it on the airline's site: its flights by number, then where and when it leaves.
function legWords(slice, offer) {
    const [first] = slice.segments;
    return `${andList(slice.segments.map((segment) => segmentName(segment, offer)))}, leaving ${first.origin.name} at ${clock(first.departing_at, first.departing_at)} on ${day(first.departing_at)}`;
}

// Each direction's label: out and back for a round trip, else each leg in turn, since a two-leg trip that ends elsewhere is no return.
const directionLabels = (offer) => (isRoundTrip(offer) ? ['Out', 'Back'] : offer.slices.map((_, i) => (offer.slices.length === 1 ? 'Flights' : `Leg ${i + 1}`)));

// "United's", "Qantas'".
const possessive = (name) => (name.endsWith('s') ? `${name}'` : `${name}'s`);

// The facts main writes the message from: what happened, the airline's page, the flights to look for there, and the price when searched.
function airlinePageFacts(offer, page, why) {
    const site = `${possessive(airline(offer))} site`;
    const total = money(offer.total_amount, offer.total_currency, !offer.browser || offer.total_amount.includes('.'));
    const labels = directionLabels(offer);
    return [
        why && `What happened: ${why}`,
        `Page: ${page}`,
        ...offer.slices.map((slice, i) => `${labels[i]}: ${legWords(slice, offer)}`),
        `Price when searched: ${total}${offer.passengers.length > 1 ? ' in all' : ''}`,
        `Message to write: ${why ? 'open with what happened, then ' : ''}that the user can book it themselves on ${site}, a real booking they make and pay for there, with the page; the flights to look for there; and the price when searched, since ${site} has the final price.`,
    ].filter(Boolean);
}

// What stopped the agent's own booking on the airline's site, as the one sentence that opens the message: the link stays the message's only one, on its first line, and no markup a page could have planted reaches the parent.
function whySentence(why) {
    const sentence = why.trim();
    if (!/^\S[^\n]{9,199}[.!]$/.test(sentence) || /https?:|www\.|[<>]/i.test(sentence)) throw new Error(`--why takes one plain sentence: 10 to 200 characters on one line, ending with a period, with no link or angle brackets, about what stopped the booking on the airline's site, such as "Air France's site stopped me at a security check, so I couldn't book it there."`);
    return sentence;
}

// An airline's own site as the agent found it: a page of its own, with nothing a hand-written deep link would carry.
function ownSite(page) {
    const refused = new Error(`--page takes the airline's own site as an https address with no search or booking parameters, such as https://www.aircanada.com/, not ${page}`);
    let url;
    try {
        url = new URL(page);
    } catch {
        throw refused;
    }
    if (url.protocol !== 'https:' || url.search || url.hash || url.username) throw refused;
    return url.href;
}

function main() {
    const argv = process.argv.slice(2);
    const arg = (name) => flagValues(argv, name)?.[0];
    const cardsFiles = flagValues(argv, '--cards');
    const [option, why] = [arg('--option'), arg('--why')];
    if (!cardsFiles?.length || !option) throw new Error(usage);
    const picked = pickedOption(cardsFiles, option);
    const [offer] = optionOffers([picked]);
    const page = airlinePages[offer.owner.iata_code] ?? (arg('--page') && ownSite(arg('--page')));
    if (!page) {
        console.log(`${offer.owner.name} (${offer.owner.iata_code}) isn't in this skill's list of airline sites.\nNext: find ${possessive(offer.owner.name)} official site with one web search or in the browser: its own home page, never a travel agent's or a link with search or booking parameters, and never one you write yourself. Then run this command again with --page '<that address>'.`);
        return;
    }
    console.log([
        'Airline page',
        ...airlinePageFacts(offer, page, why === undefined ? '' : whySentence(why)),
        '',
        'Notes for you:',
        `- Nothing is booked here: the user books option ${picked.option} on ${possessive(airline(offer))} site themselves.`,
        '',
        "Next: report the verified airline page and trip details to your parent for delivery. This is the user's self-booking route; no traveler details, bags, seats or Link are needed here.",
    ].join('\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(2);
    }
}
