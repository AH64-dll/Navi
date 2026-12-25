// Chooses the card layout for the picked offers and renders each card as a PNG, in send order.
// Usage: node /skills/platform/flights/render-cards.mjs --offers /tmp/offers.json --picks /tmp/picks.json --out-dir /downloads/flights [--after /tmp/cards*.json]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPicks, planCards, shownOptions } from './cards.mjs';
import { flagValues } from './search.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const renderer = process.env.FILES_RENDERER ?? path.join(here, '..', 'files', 'render', 'render.mjs');
// Device pixels per CSS pixel: a 414px card is 1242px wide, so it stays sharp when a phone shows it full width on a 3x screen. Clips stay in CSS pixels, which Chrome scales.
const scale = 3;
// Renders the picks' planned cards into outDir and returns what cards.json holds. Every card renders in one headless Chrome, a page of the cards stacked and clipped into one PNG each, since launching Chrome per card took most of a render in a sandbox of half a CPU; and the page reads the picked offers alone, so it never parses searches of tens of MB again.
export function renderCards(loaded, plan, outDir) {
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const work = mkdtempSync(path.join(tmpdir(), 'flight-cards-'));
    const [picked, picks, clips] = ['picked.json', 'picks.json', 'clips.json'].map((name) => path.join(work, name));
    writeFileSync(picked, JSON.stringify({ data: { id: 'picked', offers: loaded.offers } }));
    writeFileSync(picks, JSON.stringify({ offers: loaded.offers.map((offer) => offer.id), layout: loaded.layout }));
    let pageHeight = 0;
    const regions = plan.map((card, i) => {
        const region = { y: pageHeight, height: card.height, out: path.join(outDir, `flights-${i + 1}.png`) };
        pageHeight += card.height;
        return region;
    });
    writeFileSync(clips, JSON.stringify(regions));
    const result = spawnSync(process.execPath, [renderer, '--module', path.join(here, 'cards.mjs'), '--offers', picked, '--picks', picks, '--card', 'all', '--first-option', String(loaded.number(1)), '--width', '414', '--height', String(pageHeight), '--scale', String(scale), '--clips', clips], { encoding: 'utf8' });
    rmSync(work, { recursive: true, force: true });
    if (result.status !== 0) throw new Error(`Rendering the cards failed: ${(result.stderr || result.stdout).trim()}`);
    const cards = plan.map((card, i) => ({ path: regions[i].out, kind: card.kind, options: card.options.map(loaded.number) }));
    // Option numbers are assigned by takeoff time, so report them for the text that goes with the cards, with both ids `tools flights offer` needs and the search file to fall back on. An option found on a site has no offer request, and names the site its price is from instead.
    const options = loaded.offers.map((offer, i) => ({ option: loaded.number(i + 1), id: offer.id, offer_request_id: loaded.sources.get(offer.id).offerRequestId, search_file: loaded.sources.get(offer.id).file, airline: offer.owner.name, departs: offer.slices.map((slice) => slice.segments[0].departing_at), price: `${offer.total_amount} ${offer.total_currency}`, site: offer.browser?.site }));
    return { cards, attachments: cards.map((card) => card.path).join(','), options };
}

// Saves a render's cards file in dir, where every later command finds its options: cards.json for a new trip, which clears the earlier trip's refinements, or the next cards-<n>.json for one that refines this trip.
export function saveCards(dir, cards, refines) {
    const refinements = readdirSync(dir).map((name) => name.match(/^cards-(\d+)\.json$/)?.[1]).filter(Boolean).map(Number);
    if (!refines) for (const n of refinements) rmSync(path.join(dir, `cards-${n}.json`));
    const file = path.join(dir, refines ? `cards-${Math.max(2, ...refinements.map((n) => n + 1))}.json` : 'cards.json');
    writeFileSync(file, JSON.stringify(cards));
    return file;
}

function cli() {
    const arg = (name) => {
        const index = process.argv.indexOf(`--${name}`);
        return index === -1 ? undefined : process.argv[index + 1];
    };
    const [offers, picks, outDir] = [arg('offers'), arg('picks'), arg('out-dir')];
    const after = flagValues(process.argv, '--after');
    if (!offers || !picks || !outDir) {
        console.error('Usage: render-cards.mjs --offers <search.json[,more.json]> --picks <picks.json> --out-dir <dir> [--after <the trip\'s cards files, or the last option number shown>]');
        process.exit(2);
    }
    let loaded;
    let plan;
    try {
        // Option numbers restart for each trip, so "option 2" names one flight of the trip the user is looking at; refining that trip carries on after its last number.
        loaded = loadPicks(offers, picks, after ? shownOptions(after).last + 1 : 1);
        plan = planCards(loaded);
    } catch (error) {
        console.error(error.message);
        process.exit(2);
    }
    try {
        console.log(JSON.stringify(renderCards(loaded, plan, outDir)));
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) cli();
