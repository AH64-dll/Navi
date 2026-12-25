import { createHash } from 'node:crypto';
import { cancellationDeadline, cancellationIssue, compareAmounts } from './cancellation.mjs';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const paymentTiming = {
    full_prepayment: 'Paid in full when you book.',
    deposit: 'The hotel charges a deposit before check-in, and you pay the rest at the hotel.',
    payment_guarantee: "Your card holds the room and isn't charged when you book. You pay the hotel directly, and no-show or cancellation fees may apply.",
};
// Amounts read as the flight cards and booking messages write them (duffel.Money.Display): "$1,118.31", or "1,499.99 CAD" for a currency without a symbol there.
const currencySymbols = { USD: '$', GBP: '£', EUR: '€' };
const templateVersion = 'hotel-design-v14';
// A listing keeps the page it was read from; these are the formats a saved page capture comes in.
const captureTypes = ['txt', 'md', 'html', 'json', 'png', 'jpg', 'jpeg', 'webp'];
const maxCaptureBytes = 5 * 1024 * 1024;

const [input, project, locationsJson] = process.argv.slice(2);
if (!input || !project || !locationsJson || !isAbsolute(project) || !existsSync(join(project, 'src', 'main.tsx'))) throw new Error('Usage: compare.mjs hotel-options.json /absolute/checked-out-file-project \'<listing locations JSON from publish.mjs>\'');
const manifest = JSON.parse(readFileSync(input, 'utf8'));
const locations = JSON.parse(locationsJson);
if (!Array.isArray(manifest.options) || manifest.options.length === 0) throw new Error('Expected a nonempty options array; each option names a source, with optional rate_id, or a listing, plus an optional option number');
const evidence = manifest.evidence === undefined ? undefined : loadEvidence(manifest.evidence);
const timezone = process.env.TZ;
if (!timezone) throw new Error("TZ must contain the user's IANA timezone");
const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const destination = join(project, 'src', 'hotels.json');
const refreshing = existsSync(destination);
const previous = refreshing ? JSON.parse(readFileSync(destination, 'utf8')) : { numbers: {}, options: [], history: {} };
if (manifest.preserve_page !== undefined && typeof manifest.preserve_page !== 'boolean') throw new Error('preserve_page must be boolean');
const preservePage = manifest.preserve_page ?? previous.preserve_page ?? false;
const upgradeTemplate = refreshing && (!previous.history || previous.template_version !== templateVersion);
const installTemplate = !refreshing || upgradeTemplate || preservePage !== (previous.preserve_page ?? false);
const templateFiles = [['comparison.tsx', preservePage ? 'hotel-section.tsx' : 'App.tsx'], ['hotel-comparison.tsx', 'hotel-comparison.tsx'], ['comparison.css', 'comparison.css'], ['hotel-model.ts', 'hotel-model.ts'], ['hotel-gallery.tsx', 'hotel-gallery.tsx'], ['hotel-map.tsx', 'hotel-map.tsx'], ['hotel-camera.ts', 'hotel-camera.ts'], ['hotel-details.tsx', 'hotel-details.tsx'], ['hotel-request.tsx', 'hotel-request.tsx']];
const selections = manifest.options.map(loadSelection);
const numbers = Object.assign(Object.create(null), previous.numbers);
const history = { ...previous.history };
let next = Math.max(0, ...Object.values(numbers), ...previous.options.map(option => option.number), ...manifest.options.map(entry => entry.option).filter(Number.isSafeInteger)) + 1;
const seenRates = new Set();
const seenNumbers = new Set();
const options = selections.map(selection => {
    const { entry, key } = selection;
    const listed = selection.kind === 'listing';
    const label = listed ? `Listing ${selection.listing.name} (${selection.listing.room})` : `Rate ${key}`;
    if (seenRates.has(key)) throw new Error(`${label} appears more than once; select each ${listed ? 'listing room' : 'rate'} once`);
    seenRates.add(key);
    const property = listed ? undefined : selection.current.accommodation.id;
    const legacy = property && !previous.history && selections.filter(candidate => candidate.current?.accommodation.id === property).length === 1
        ? previous.options.find(option => option.propertyId === property)?.number : undefined;
    const knownNumber = numbers[key];
    if (entry.option != null && (!Number.isSafeInteger(entry.option) || entry.option < 1)) throw new Error('option must be a positive integer');
    if (entry.option != null && knownNumber != null && entry.option !== knownNumber) throw new Error(`${label} already belongs to option ${knownNumber}`);
    const number = entry.option ?? knownNumber ?? legacy ?? next++;
    next = Math.max(next, number + 1);
    if (seenNumbers.has(number)) throw new Error(`Option ${number} selects more than one current rate`);
    seenNumbers.add(number);
    numbers[key] = number;
    const source = { file: selection.file, original_path: selection.path, kind: selection.kind, id: selection.id, rate_id: key, observed_at: selection.observedAt, ...(listed ? {} : { evidence_file: evidence?.file }) };
    history[number] = [...(history[number] ?? [])];
    if (!history[number].some(saved => saved.file === source.file && saved.rate_id === key && saved.evidence_file === source.evidence_file)) history[number].push(source);
    return listed ? presentListing(selection, number, source) : presentSelection(selection, number, source, evidence ? selectedEvidence(selection) : []);
});
mkdirSync(join(project, 'hotel-sources'), { recursive: true });
for (const selection of selections) writeFileSync(join(project, selection.file), selection.bytes);
if (evidence) {
    for (const source of evidence.sources) writeFileSync(join(project, `hotel-sources/${source.sha256}.json`), source.bytes);
    writeFileSync(join(project, evidence.file), evidence.bytes);
}
let previousComparison = previous.previous_comparison;
if (upgradeTemplate) {
    const hash = createHash('sha256').update(readFileSync(destination)).digest('hex');
    previousComparison = { data: `hotel-sources/previous-comparison-${hash}.json`, page: `hotel-sources/previous-page-${hash}.tsx`, templates: `hotel-sources/previous-template-${hash}` };
    mkdirSync(join(project, previousComparison.templates), { recursive: true });
    for (const [, target] of templateFiles) if (existsSync(join(project, 'src', target))) copyFileSync(join(project, 'src', target), join(project, previousComparison.templates, target));
    copyFileSync(destination, join(project, previousComparison.data));
    copyFileSync(join(project, 'src', 'App.tsx'), join(project, previousComparison.page));
    console.log(`Upgraded the ${previous.history ? 'policy evidence' : 'search-only'} comparison. Its data and customized page are preserved in ${previousComparison.data} and ${previousComparison.page}; carry useful customizations forward through the manifest's presentation fields.`);
}
writeFileSync(destination, JSON.stringify({ timezone, presentation: { title: typeof manifest.title === 'string' ? manifest.title : '', intro: typeof manifest.intro === 'string' ? manifest.intro : '', recommendation: typeof manifest.recommendation === 'string' ? manifest.recommendation : '', notice: typeof manifest.notice === 'string' ? manifest.notice : '' }, coordinateSignature: createHash('sha256').update(JSON.stringify([...new Set(options.filter(option => option.coordinates).map(option => JSON.stringify(option.coordinates)))].sort())).digest('hex'), numbers, history, options, preserve_page: preservePage, previous_comparison: previousComparison, template_version: installTemplate ? templateVersion : previous.template_version }, null, 2));
if (installTemplate) {
    if (!preservePage && existsSync(join(project, 'src', 'App.tsx'))) {
        const page = readFileSync(join(project, 'src', 'App.tsx'));
        const backup = `hotel-sources/page-before-hotels-${createHash('sha256').update(page).digest('hex')}.tsx`;
        writeFileSync(join(project, backup), page);
        console.log(`Preserved the prior page at ${backup}.`);
    }
    for (const [source, target] of templateFiles) copyFileSync(fileURLToPath(new URL(source, import.meta.url)), join(project, 'src', target));
    if (!existsSync(join(project, 'src', 'hotel-assets.ts'))) writeFileSync(join(project, 'src', 'hotel-assets.ts'), 'export const hotelImages: Record<string, string> = {};\nexport const hotelMapImage: string | undefined = undefined;\n');
    if (!existsSync(join(project, 'src', 'hotel-media.json'))) writeFileSync(join(project, 'src', 'hotel-media.json'), JSON.stringify({ photos: {}, map: null, coordinateSignature: "", failures: [] }));
}
if (preservePage) console.log('Page preserved. Import { App as HotelSection } from \'./hotel-section\' and compose <HotelSection /> into the existing page before preview and publication.');
console.log(`Prepared ${options.length} selected hotel rates in ${project}. Complete current and previous sources are indexed by option in src/hotels.json history. publish.mjs prepares media, checks, builds and publishes it.`);

function loadSelection(entry) {
    if (entry.listing !== undefined) return loadListing(entry);
    if (typeof entry.source !== 'string' || entry.source.length === 0) throw new Error('Every option needs a source path to a complete hotels quote or rates response, or a listing');
    const path = resolve(dirname(resolve(input)), entry.source);
    const bytes = readFileSync(path);
    const raw = JSON.parse(bytes.toString('utf8'));
    const data = raw.structured ?? raw;
    let current, rate, kind;
    if (data.quote?.selected_rate) {
        current = data.quote;
        rate = current.selected_rate;
        kind = 'quote';
        if (entry.rate_id != null && entry.rate_id !== rate.id) throw new Error(`Quote ${current.id} selects ${rate.id}, not ${entry.rate_id}`);
    } else if (Array.isArray(data.rate_options)) {
        current = data;
        const matches = data.rate_options.filter(candidate => candidate.id === entry.rate_id);
        if (matches.length !== 1) throw new Error('A rates source needs rate_id matching exactly one rate_options entry');
        [rate] = matches;
        kind = 'rates';
    } else {
        throw new Error('Expected a complete hotels quote or rates response; search estimates cannot establish a selected room and rate');
    }
    if (!current.id || !current.accommodation?.id || !current.accommodation.name || !rate.id || !rate.room_name || !Array.isArray(current.guests) || !Number.isInteger(current.rooms) || current.rooms < 1 || !current.check_in_date || !current.check_out_date || !current.observed_at || !rate.expires_at) throw new Error('Source is missing selected-rate identity, room, stay or freshness details');
    const price = kind === 'quote' ? current : rate;
    if (typeof price.total_amount !== 'string' || !price.total_currency || !rate.payment_interpretation || !rate.price_reconciliation || !price.price_reconciliation) throw new Error('Source is missing the selected total, payment interpretation or price reconciliation');
    checkTotal(price.total_amount, price.total_currency);
    checkStayDates(current.check_in_date, current.check_out_date);
    const hash = createHash('sha256').update(bytes).digest('hex');
    return { entry, current, rate, price, kind, key: rate.id, id: current.id, observedAt: current.observed_at, path, bytes, sha256: hash, file: `hotel-sources/${hash}.json` };
}

// A listing is a stay read from another site, such as a travel site, the hotel's own site or a rental platform. The page shows it beside native rates and links to that site; it never reaches checkout.
function loadListing(entry) {
    const listing = entry.listing;
    if (entry.source !== undefined || !listing || typeof listing !== 'object' || Array.isArray(listing)) throw new Error('An option names either a source or a listing object, not both');
    for (const field of ['provider', 'name', 'room', 'capture']) if (typeof listing[field] !== 'string' || !listing[field].trim()) throw new Error(`A listing needs ${field}`);
    const address = typeof listing.address === 'string' ? listing.address.trim() : '';
    if (!address) throw new Error('A listing needs address, the street address its page shows, or the area a rental platform gives instead');
    const given = listing.coordinates === undefined ? undefined : validCoordinates(listing.coordinates);
    if (given === null) throw new Error("A listing's coordinates are the latitude and longitude its saved response gives, as numbers");
    if (!given && !Object.hasOwn(locations, address)) throw new Error(`No map location for ${address}; publish.mjs looks up each listing's address`);
    const location = given ? { ...given, approximate: false } : locations[address];
    if (listing.review_score !== undefined && !(typeof listing.review_score === 'number' && listing.review_score >= 1 && listing.review_score <= 10)) throw new Error("A listing's review_score is the site's guest score out of 10, as a number");
    if (listing.review_count !== undefined && !(Number.isInteger(listing.review_count) && listing.review_count > 0)) throw new Error("A listing's review_count is the number of guest reviews behind its score");
    if (listing.provider.trim().length > 40) throw new Error("A listing provider is the site's short name, such as Booking.com");
    if (!httpsUrl(listing.url)) throw new Error('A listing needs url, the public HTTPS address of the page its price came from');
    if (typeof listing.observed_at !== 'string' || !Number.isFinite(Date.parse(listing.observed_at))) throw new Error('A listing needs observed_at, the ISO time its price was read');
    if (typeof listing.total_amount !== 'string' || typeof listing.total_currency !== 'string') throw new Error('A listing needs total_amount and total_currency, the whole-stay total the site showed');
    checkTotal(listing.total_amount, listing.total_currency);
    if (typeof listing.taxes_included !== 'boolean') throw new Error('A listing needs taxes_included: true when total_amount includes the taxes the site adds, false when it is the price before them');
    if (![listing.check_in_date, listing.check_out_date].every(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))) throw new Error("A listing's check_in_date and check_out_date are YYYY-MM-DD dates");
    checkStayDates(listing.check_in_date, listing.check_out_date);
    const childAges = listing.child_ages ?? [];
    if (!Number.isInteger(listing.rooms) || listing.rooms < 1 || !Number.isInteger(listing.adults) || listing.adults < listing.rooms) throw new Error('A listing needs rooms and adults, with an adult in every room');
    if (!Array.isArray(childAges) || childAges.some(age => !Number.isInteger(age) || age < 0 || age > 17)) throw new Error("A listing's child_ages are whole ages from 0 to 17");
    if (listing.rate_id !== undefined && (typeof listing.rate_id !== 'string' || !listing.rate_id.trim())) throw new Error("A listing's rate_id is the site's own id for the rate, as a string");
    const path = resolve(dirname(resolve(input)), listing.capture);
    const extension = extname(path).slice(1).toLowerCase();
    if (!captureTypes.includes(extension)) throw new Error(`A listing capture is the saved page as ${captureTypes.join(', ')}`);
    if (statSync(path).size > maxCaptureBytes) throw new Error('A listing capture must be under 5 MB');
    const bytes = readFileSync(path);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const normalized = { ...listing, provider: listing.provider.trim(), name: listing.name.trim(), room: listing.room.trim(), address, total_currency: listing.total_currency.toUpperCase(), child_ages: childAges };
    if (extension === 'json') checkAgainstResponse(normalized, bytes, path);
    // The same room on the same page for the same stay and party keeps its option number across refreshes.
    // Use origin + pathname only; tracking parameters that booking sites add on each visit must not mint a new key.
    // A room's rates can share one page, so a rate_id keeps them apart; a listing without one keeps the key it always had.
    const stableUrl = new URL(listing.url);
    const key = `lst_${createHash('sha256').update(JSON.stringify([normalized.provider, stableUrl.origin + stableUrl.pathname, normalized.room, normalized.check_in_date, normalized.check_out_date, normalized.rooms, normalized.adults, [...normalized.child_ages].sort((a, b) => a - b), ...(listing.rate_id === undefined ? [] : [listing.rate_id.trim()])])).digest('hex').slice(0, 24)}`;
    return { entry, listing: normalized, location, kind: 'listing', key, id: normalized.url, observedAt: normalized.observed_at, path, bytes, sha256: hash, file: `hotel-sources/${hash}.${extension}` };
}

// A capture saved as JSON is a response the site or its tool returned, so the listing's facts are that response's own values: a reworded term or a rounded price is refused, naming the field.
function checkAgainstResponse(listing, bytes, path) {
    const strings = new Set(), numbers = new Set();
    const walk = value => {
        if (typeof value === 'number') numbers.add(value);
        else if (typeof value === 'string') {
            const text = value.trim();
            strings.add(text);
            if (text !== '' && Number.isFinite(Number(text))) numbers.add(Number(text));
            // A tool result may carry the response as JSON text inside its own envelope.
            if (/^[{[]/.test(text)) try { walk(JSON.parse(text)); } catch {}
        } else if (value && typeof value === 'object') for (const child of Object.values(value)) walk(child);
    };
    let response;
    try { response = JSON.parse(bytes.toString('utf8')); } catch { throw new Error(`Listing capture ${path} is not valid JSON`); }
    walk(response);
    const text = Object.entries({ name: listing.name, room: listing.room, address: listing.address, check_in_date: listing.check_in_date, check_out_date: listing.check_out_date, total_currency: listing.total_currency, cancellation: listing.cancellation, payment: listing.payment, rate_id: listing.rate_id }).filter(([, value]) => typeof value === 'string' && value.trim());
    const figures = Object.entries({ total_amount: listing.total_amount, 'coordinates.latitude': listing.coordinates?.latitude, 'coordinates.longitude': listing.coordinates?.longitude, review_score: listing.review_score, review_count: listing.review_count }).filter(([, value]) => value !== undefined);
    const photos = Array.isArray(listing.photos) ? listing.photos : [];
    const missing = [...text.filter(([, value]) => !strings.has(value.trim())).map(([field]) => field), ...figures.filter(([, value]) => !numbers.has(Number(value))).map(([field]) => field), ...(photos.some(photo => typeof photo !== 'string' || !strings.has(photo.trim())) ? ['photos'] : [])];
    if (missing.length) throw new Error(`Listing ${listing.name} (${listing.room}): ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in its saved response ${path}. A listing saved as JSON takes each of these exactly as the response gives it: copy the value, never reword, round or convert it`);
}

function checkTotal(amount, currency) {
    if (!/^\d+(?:\.\d+)?$/.test(amount) || !Number.isFinite(Number(amount))) throw new Error('Expected a finite nonnegative total');
    new Intl.NumberFormat('en', { style: 'currency', currency });
}

function checkStayDates(checkIn, checkOut) {
    const start = Date.parse(checkIn), end = Date.parse(checkOut);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('Expected valid check-in and later check-out dates');
}

function loadEvidence(path) {
    if (typeof path !== 'string' || !path.trim()) throw new Error('evidence must be a normalized evidence.json path');
    const evidencePath = resolve(dirname(resolve(input)), path);
    const data = JSON.parse(readFileSync(evidencePath, 'utf8'));
    if (!Array.isArray(data.sources) || !data.sources.length || !Array.isArray(data.facts) || !data.facts.length) throw new Error('Expected normalized evidence sources and facts');
    const sources = data.sources.map(source => {
        if (typeof source.file !== 'string' || !Array.isArray(source.ids) || !source.ids.length || !/^[a-f0-9]{64}$/.test(source.sha256)) throw new Error('Normalized evidence source requires file, ids and sha256');
        const bytes = readFileSync(resolve(dirname(evidencePath), source.file));
        if (createHash('sha256').update(bytes).digest('hex') !== source.sha256) throw new Error(`Evidence source ${source.file} does not match its SHA256`);
        return { ...source, bytes };
    });
    for (const fact of data.facts) {
        if (typeof fact.subject !== 'string' || !fact.subject.trim() || typeof fact.conclusion !== 'string' || !fact.conclusion.trim() || !['supported', 'unconfirmed', 'conflicting'].includes(fact.status) || !Array.isArray(fact.source_ids) || !fact.source_ids.length || fact.source_ids.some(id => !sources.some(source => source.ids.includes(id)))) throw new Error('Normalized facts require subject, conclusion, status and known source_ids');
        if (fact.status === 'unconfirmed' && fact.conclusion !== 'Not confirmed by the supplied evidence.' || fact.status === 'conflicting' && fact.conclusion !== 'Conflicting supplied evidence; not confirmed.') throw new Error('Evidence uncertainty conclusions must be normalized before comparison');
    }
    const relocated = { ...data, sources: sources.map(({ sha256, ids }) => ({ file: `${sha256}.json`, sha256, ids })) };
    const bytes = Buffer.from(JSON.stringify(relocated, null, 2) + '\n');
    return { sources, facts: data.facts, bytes, file: `hotel-sources/evidence-${createHash('sha256').update(bytes).digest('hex')}.json` };
}

function selectedEvidence({ current, rate, kind, sha256 }) {
    if (!evidence.sources.some(source => source.sha256 === sha256 && source.ids.includes(current.id))) throw new Error(`Evidence is stale or unmatched for source ${current.id}; exact source ID and SHA256 are required`);
    const selectedIds = kind === 'quote' ? [current.id, rate.id] : [rate.id];
    const facts = evidence.facts.filter(fact => fact.source_ids.every(id => selectedIds.includes(id) && evidence.sources.filter(source => source.ids.includes(id)).every(source => source.sha256 === sha256)));
    const refundIssue = cancellationIssue(rate.cancellation_timeline);
    if (refundIssue && facts.some(fact => fact.status === 'supported' && fact.evidence_refs?.some(ref => ref.path.split('/').includes('cancellation_timeline')))) throw new Error(`Saved cancellation evidence must be reverified for ${rate.id}: ${refundIssue}`);
    if (!facts.length) throw new Error(`Evidence has no facts for the exact selected quote or rate ${rate.id}; result-only or ambiguous references cannot select a rate`);
    return facts.map(({ subject, conclusion, status }) => ({ subject, conclusion, status }));
}

function presentSelection({ entry, current, rate, price, kind }, number, source, evidenceFacts) {
    const hotel = current.accommodation;
    const address = hotel.location?.address;
    const adults = current.guests.filter(guest => guest.type === 'adult').length;
    const children = current.guests.filter(guest => guest.type === 'child');
    const requirement = rate.payment_interpretation.requirement;
    const facts = [{ label: kind === 'quote' ? 'Quoted whole-stay total' : 'Selected rate whole-stay total', value: money(price.total_amount, price.total_currency) }];
    if (rate.name) facts.push({ label: 'Rate name', value: rate.name });
    if (rate.description) facts.push({ label: 'Rate description', value: rate.description });
    const program = rate.supported_loyalty_programme ? rate.supported_loyalty_programme.replaceAll('_', ' ') : '';
    if (rate.loyalty_programme_required) facts.push({ label: 'Loyalty program', value: program ? `${program} membership required` : "Membership required. The hotel didn't name the program." });
    else if (program) facts.push({ label: 'Loyalty program', value: program });
    facts.push(
        { label: 'Dates', value: stayDates(current.check_in_date, current.check_out_date) },
        { label: 'Party', value: partyValue(current.rooms, adults, children.map(guest => guest.age)) },
        { label: 'Room name', value: rate.room_name },
        { label: 'Bed listing', value: rate.beds?.length ? rate.beds.map(bed => `${bed.count} ${bed.type}`).join(', ') : 'Not listed' },
        { label: evidenceFacts.length ? 'Rate meal plan' : 'Meal plan', value: rate.board_type ? rate.board_type.replaceAll('_', ' ') : 'Not listed' },
        { label: 'Payment', value: paymentTiming[requirement] ?? "The rate doesn't say when you pay." },
        { label: 'Charges at the hotel', value: hotelCharges(price.due_at_accommodation_amount, price.due_at_accommodation_currency) },
    );
    // A deposit matters on a deposit rate or when the quote names one; elsewhere a missing deposit is noise.
    if (kind === 'quote' && (requirement === 'deposit' || current.deposit_amount != null && compareAmounts(current.deposit_amount, '0') > 0)) facts.push({ label: 'Deposit', value: current.deposit_amount == null ? 'Not quoted' : money(current.deposit_amount, current.deposit_currency) });
    if (!evidenceFacts.length && rate.child_meal_evidence) facts.push({ label: "Children's meals", value: "This rate doesn't say whether children's meals are included or cost extra. Check the conditions below." });
    const summaryLabels = new Set([facts[0].label, 'Dates', 'Party', 'Room name', 'Bed listing', evidenceFacts.length ? 'Rate meal plan' : 'Meal plan']);
    const notices = [];
    const refundIssue = cancellationIssue(rate.cancellation_timeline);
    if (refundIssue) notices.push(refundIssue);
    if (price.price_reconciliation.matches_total === false) notices.push(`The price breakdown adds up to ${money(price.price_reconciliation.component_sum, price.total_currency)}, which doesn't match the price shown.`);
    return {
        number, propertyId: hotel.id, name: hotel.name,
        section: typeof entry.section === 'string' ? entry.section : '',
        recommended: entry.recommended === true,
        note: typeof entry.note === 'string' ? entry.note : '',
        description: plainText(hotel.description ?? ''),
        amenities: [...new Set((Array.isArray(hotel.amenities) ? hotel.amenities : []).map(item => item?.description).filter(item => typeof item === 'string' && item.trim()))],
        // Duffel's rating is a 1 to 5 star class and review_score aggregates review_count guest reviews from 1.0 to 10.0; any may be missing.
        rating: Number.isInteger(hotel.rating) && hotel.rating >= 1 && hotel.rating <= 5 ? hotel.rating : null,
        reviewScore: typeof hotel.review_score === 'number' && hotel.review_score >= 1 && hotel.review_score <= 10 ? hotel.review_score : null,
        reviewCount: Number.isInteger(hotel.review_count) && hotel.review_count > 0 ? hotel.review_count : null,
        coordinates: validCoordinates(hotel.location?.geographic_coordinates),
        city: address?.city_name ?? '',
        amount: price.total_amount, currency: price.total_currency,
        roomName: rate.room_name, rateName: rate.name ?? '', board: rate.board_type ?? '',
        quantity: rate.quantity_available ?? null,
        stay: { checkIn: current.check_in_date, checkOut: current.check_out_date, rooms: current.rooms, adults, childAges: children.map(guest => guest.age) },
        expiresAt: rate.expires_at,
        photos: [...(rate.photos ?? []).map(photo => ({ url: photo.url, caption: rate.room_name })), ...(hotel.photos ?? []).map(photo => ({ url: photo.url, caption: hotel.name }))].filter(photo => httpsUrl(photo.url)),
        address: [address?.line_one, address?.city_name, address?.country_code].filter(Boolean).join(', '),
        source, facts: facts.filter(item => summaryLabels.has(item.label)), details: facts.filter(item => !summaryLabels.has(item.label)), notices, evidence: evidenceFacts,
        observed: dateFormat.format(new Date(current.observed_at)),
        expires: dateFormat.format(new Date(rate.expires_at)),
        cancellation: cancellationTiers(rate.cancellation_timeline, refundIssue, price),
        // Suppliers title their internal rate-plan code line "Policy" (for example "Thor -Net Alcove Queen-1 Queen-Shower-Desk"); it repeats the room and rate in shorthand, so the page leaves it out.
        conditions: (rate.conditions ?? []).filter(condition => condition?.title !== 'Policy'), benefits: rate.benefits ?? [],
        photoUrls: (hotel.photos ?? []).map(photo => photo.url).filter(url => { try { return new URL(url).protocol === 'https:'; } catch { return false; } }),
        listing: null,
    };
}

// The listing's own words stand for its terms: the page quotes them as listed and links to the site that sells the stay.
function presentListing({ entry, listing, location }, number, source) {
    const text = value => typeof value === 'string' ? value.trim() : '';
    const url = new URL(listing.url);
    const observed = dateFormat.format(new Date(listing.observed_at));
    return {
        number, propertyId: `listing:${listing.provider}:${url.origin}${url.pathname}`, name: listing.name,
        section: typeof entry.section === 'string' ? entry.section : '',
        recommended: entry.recommended === true,
        note: typeof entry.note === 'string' ? entry.note : '',
        description: plainText(text(listing.description)),
        amenities: [], rating: null, reviewScore: listing.review_score ?? null, reviewCount: listing.review_count ?? null,
        coordinates: validCoordinates(location),
        city: text(listing.city),
        amount: listing.total_amount, currency: listing.total_currency,
        roomName: listing.room, rateName: '', board: '', quantity: null,
        stay: { checkIn: listing.check_in_date, checkOut: listing.check_out_date, rooms: listing.rooms, adults: listing.adults, childAges: listing.child_ages },
        expiresAt: null,
        photos: (Array.isArray(listing.photos) ? listing.photos : []).filter(httpsUrl).map(photo => ({ url: photo, caption: listing.name })),
        address: listing.address,
        source,
        facts: [
            { label: 'Listed whole-stay total', value: `${money(listing.total_amount, listing.total_currency)}${listing.taxes_included ? '' : ' before taxes'}` },
            { label: 'Dates', value: stayDates(listing.check_in_date, listing.check_out_date) },
            { label: 'Party', value: partyValue(listing.rooms, listing.adults, listing.child_ages) },
            { label: 'Room name', value: listing.room },
        ],
        details: [], notices: [], evidence: [],
        observed, expires: null,
        cancellation: [],
        conditions: [['Cancellation as listed', text(listing.cancellation)], ['Payment as listed', text(listing.payment)]].filter(([, description]) => description).map(([title, description]) => ({ title, description })),
        benefits: [],
        listing: { provider: listing.provider, url: listing.url, approximateLocation: location.approximate, taxesIncluded: listing.taxes_included },
    };
}

// Tiers keep the timeline's order unless they are consistent, when they read earliest first; a full refund is one of at least the price shown, in its currency.
function cancellationTiers(timeline, refundIssue, price) {
    const tiers = (Array.isArray(timeline) ? timeline : []).filter(tier => tier && typeof tier === 'object');
    if (!refundIssue) tiers.sort((a, b) => cancellationDeadline(a.before) - cancellationDeadline(b.before));
    return tiers.map(tier => {
        const deadline = cancellationDeadline(tier.before);
        const refund = typeof tier.refund_amount === 'string' && tier.currency ? money(tier.refund_amount, tier.currency) : 'Unknown';
        return { before: Number.isFinite(deadline) ? dateFormat.format(deadline) : `an unreadable deadline (${tier.before})`, refund, full: !refundIssue && tier.currency === price.total_currency && compareAmounts(tier.refund_amount, price.total_amount) >= 0 };
    });
}

function money(amount, currency) {
    const [whole, fraction] = amount.split('.');
    const value = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction === undefined ? '' : `.${fraction}`);
    return currencySymbols[currency] ? `${currencySymbols[currency]}${value}` : `${value} ${currency}`;
}

function hotelCharges(amount, currency) {
    if (amount == null || !currency) return 'None quoted. Local taxes or resort fees may still apply.';
    return compareAmounts(amount, '0') > 0 ? money(amount, currency) : 'None';
}

// Check-in to check-out as the hotel page reads it: "Nov 12-15, 2026", "Oct 30 - Nov 2, 2026" or "Dec 28, 2026 - Jan 2, 2027".
function stayDates(checkIn, checkOut) {
    const start = new Date(checkIn), end = new Date(checkOut);
    const format = (date, options) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(date);
    if (start.getUTCFullYear() !== end.getUTCFullYear()) return `${format(start, { month: 'short', day: 'numeric', year: 'numeric' })} - ${format(end, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    if (start.getUTCMonth() !== end.getUTCMonth()) return `${format(start, { month: 'short', day: 'numeric' })} - ${format(end, { month: 'short', day: 'numeric' })}, ${start.getUTCFullYear()}`;
    return `${format(start, { month: 'short', day: 'numeric' })}-${format(end, { day: 'numeric' })}, ${start.getUTCFullYear()}`;
}

function partyValue(rooms, adults, childAges) {
    const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    return `${count(rooms, 'room', 'rooms')} · ${count(adults, 'adult', 'adults')}${childAges.length ? ` · ${count(childAges.length, 'child', 'children')}, ${childAges.length === 1 ? 'age' : 'ages'} ${childAges.map(age => age ?? 'unknown').join(', ')}` : ''}`;
}

// Provider descriptions arrive as HTML fragments and the page shows text, so headings, paragraphs and list items become lines.
function plainText(html) {
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return html.replace(/<br\s*\/?>|<\/?(?:h[1-6]|p|div|ul|ol|li)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name) => name[0] !== '#' ? entities[name.toLowerCase()] ?? match : String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)))).split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

function httpsUrl(value) {
    try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
}

function validCoordinates(value) {
    return value && Number.isFinite(value.latitude) && Number.isFinite(value.longitude) && Math.abs(value.latitude) <= 85 && Math.abs(value.longitude) <= 180 ? { latitude: value.latitude, longitude: value.longitude } : null;
}
