export type HotelRate = {
    section: string; note: string; number: number; propertyId: string; name: string; address: string; city: string; description: string;
    coordinates: { latitude: number; longitude: number } | null;
    amount: string; currency: string; roomName: string; rateName: string; board: string; quantity: number | null;
    stay: { checkIn: string; checkOut: string; rooms: number; adults: number; childAges: number[] };
    source: { id: string; rate_id: string; file: string; kind: string }; expiresAt: string | null; observed: string; expires: string | null;
    facts: { label: string; value: string }[]; details: { label: string; value: string }[];
    evidence: { subject: string; conclusion: string; status: string }[]; notices: string[];
    // A full tier refunds at least the price shown; the phone table names the last deadline for one.
    cancellation: { before: string; refund: string; full: boolean }[];
    conditions: { title: string; description: string }[]; benefits: { title: string; description: string }[];
    photos: { url: string; caption: string }[];
    amenities: string[];
    rating: number | null;
    reviewScore: number | null;
    reviewCount: number | null;
    recommended: boolean;
    // A stay read from another site: shown for comparison and booked on that site, never through checkout. Listings carry no rate expiry.
    // A rental platform that hides the street until booking gives only an area, so its pin is approximate; a site may show its price before the taxes it adds.
    listing: { provider: string; url: string; approximateLocation: boolean; taxesIncluded: boolean } | null;
};
export type Hotel = { key: string; number: number; rates: HotelRate[] };
// The hotel the File recommends: its manifest marked one of its rates.
export const recommended = (hotel: Hotel) => hotel.rates.some(rate => rate.recommended);
// A neighbourhood name the map may show, at its point in world coordinates. Maps prepared before names existed have none.
export type Neighbourhood = { name: string; x: number; y: number };
export type HotelMapData = { bounds: [number, number, number, number]; extent: [number, number, number, number]; image: string; neighbourhoods?: Neighbourhood[] };
export function groupHotels(rates: HotelRate[]): Hotel[] {
    const groups = new Map<string, Hotel>();
    for (const rate of rates) {
        const key = JSON.stringify([rate.propertyId, rate.stay.checkIn, rate.stay.checkOut, rate.stay.rooms, rate.stay.adults, [...rate.stay.childAges].sort((a, b) => a - b), rate.currency]);
        const hotel = groups.get(key);
        if (hotel) { hotel.rates.push(rate); hotel.number = Math.min(hotel.number, rate.number); }
        else groups.set(key, { key, number: rate.number, rates: [rate] });
    }
    return [...groups.values()];
}
export function ratingLabel(rate: HotelRate) {
    const reviews = rate.reviewCount && ` (${rate.reviewCount.toLocaleString('en-US')} ${rate.reviewCount === 1 ? 'review' : 'reviews'})`;
    return [rate.rating && `${rate.rating}-star`, rate.reviewScore && `${rate.reviewScore.toFixed(1)}${reviews || ''}`].filter(Boolean).join(' · ');
}
// Whole amounts drop their zero cents; any other amount keeps the currency's full precision.
export function price(rate: HotelRate, showCurrency = false) {
    return formatAmount(rate, showCurrency, Number.isInteger(Number(rate.amount)) ? { minimumFractionDigits: 0 } : {});
}
function formatAmount(rate: HotelRate, showCurrency: boolean, digits: Intl.NumberFormatOptions) {
    const format = new Intl.NumberFormat('en-CA', { style: 'currency', currency: rate.currency, currencyDisplay: 'narrowSymbol', ...digits });
    const amount = format.format(Number(rate.amount));
    // US$ names USD; kr could be SEK, NOK or DKK, so it keeps its code.
    const alreadyNamed = format.formatToParts(Number(rate.amount)).some(part => part.type === 'currency' && part.value.includes(rate.currency.slice(0, 2)));
    return showCurrency && !alreadyNamed ? `${amount} ${rate.currency}` : amount;
}
export function taxNote(rate: HotelRate) {
    return rate.listing?.taxesIncluded === false ? ' + taxes' : '';
}
export function addressLabel(rate: HotelRate) {
    return rate.listing?.approximateLocation ? `${rate.address} · Approximate location` : rate.address;
}
export function expired(rate: HotelRate, now = Date.now()) {
    return rate.expiresAt !== null && !(Date.parse(rate.expiresAt) > now);
}
export function lowestRate(hotel: Hotel, now = Date.now()) {
    const fresh = hotel.rates.filter(rate => rate.quantity !== 0 && !expired(rate, now));
    const available = fresh.length ? fresh : hotel.rates.filter(rate => rate.quantity !== 0);
    return (available.length ? available : hotel.rates).reduce((best, rate) => Number(rate.amount) < Number(best.amount) ? rate : best);
}
export function stayNights(rate: HotelRate) {
    return Math.round((Date.parse(rate.stay.checkOut) - Date.parse(rate.stay.checkIn)) / 86400000);
}
export function stayLabel(rate: HotelRate) {
    const nights = stayNights(rate);
    return `${nights} ${nights === 1 ? 'night' : 'nights'}, ${rate.stay.adults} ${rate.stay.adults === 1 ? 'adult' : 'adults'}${rate.stay.childAges.length ? `, ${rate.stay.childAges.length} ${rate.stay.childAges.length === 1 ? 'child' : 'children'}` : ''} · ${rate.stay.rooms} ${rate.stay.rooms === 1 ? 'room' : 'rooms'}`;
}
// Duffel's board type names the meals included in the rate's price; values without a plain-language reading keep the provider's words.
export function mealLabel(board: string) {
    if (board === 'room_only') return 'No meals included';
    if (board === 'breakfast') return 'Breakfast included';
    return board ? board.replace(/_/g, ' ').replace(/^./, letter => letter.toUpperCase()) : 'Not listed';
}
// The hotel page reads the stay facts compare.mjs writes from the rate itself: dates with their nights, the party as guests, and the room, beds and meals.
export function factView(fact: { label: string; value: string }, rate: HotelRate) {
    const nights = stayNights(rate), { adults, rooms, childAges } = rate.stay;
    const children = childAges.length ? `, ${childAges.length} ${childAges.length === 1 ? 'child' : 'children'} (${childAges.length === 1 ? 'age' : 'ages'} ${childAges.join(', ')})` : '';
    if (fact.label === 'Dates') return { label: 'Dates', value: `${dateLabel(rate)} · ${nights} ${nights === 1 ? 'night' : 'nights'}` };
    if (fact.label === 'Party') return { label: 'Guests', value: `${adults} ${adults === 1 ? 'adult' : 'adults'}${children} · ${rooms} ${rooms === 1 ? 'room' : 'rooms'}` };
    if (fact.label === 'Room name') return { label: 'Room', value: [fact.value, rate.rateName].filter(Boolean).join(' · ') };
    if (fact.label === 'Bed listing') return { label: 'Beds', value: fact.value };
    if (fact.label === 'Meal plan') return { label: 'Meals', value: mealLabel(rate.board) };
    if (fact.label === 'Rate meal plan') return { label: 'Meals on this rate', value: mealLabel(rate.board) };
    return fact;
}
export function worldPoint(coordinates: NonNullable<HotelRate['coordinates']>): [number, number] {
    const latitude = coordinates.latitude * Math.PI / 180;
    return [(coordinates.longitude + 180) / 360, (1 - Math.log(Math.tan(latitude) + 1 / Math.cos(latitude)) / Math.PI) / 2];
}

// "Nov 12-15, 2026", "Oct 30 - Nov 2, 2026" or "Dec 28, 2026 - Jan 2, 2027", as compare.mjs writes a stay's dates.
export function dateLabel(rate: HotelRate) {
    const start = new Date(rate.stay.checkIn), end = new Date(rate.stay.checkOut);
    const format = (date: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en', { timeZone: 'UTC', ...options }).format(date);
    if (start.getUTCFullYear() !== end.getUTCFullYear()) return `${format(start, { month: 'short', day: 'numeric', year: 'numeric' })} - ${format(end, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    if (start.getUTCMonth() !== end.getUTCMonth()) return `${format(start, { month: 'short', day: 'numeric' })} - ${format(end, { month: 'short', day: 'numeric' })}, ${start.getUTCFullYear()}`;
    return `${format(start, { month: 'short', day: 'numeric' })}-${format(end, { day: 'numeric' })}, ${start.getUTCFullYear()}`;
}
export function fromPrice(rate: HotelRate, showCurrency: boolean, now = Date.now()) {
    const nights = stayNights(rate);
    const lead = rate.quantity === 0 ? 'Unavailable · ' : expired(rate, now) ? 'Expired · ' : 'From ';
    return { lead, amount: price(rate, showCurrency), tail: `${taxNote(rate)} for ${nights} ${nights === 1 ? 'night' : 'nights'}` };
}
export function stayKey(rate: HotelRate) {
    return JSON.stringify([rate.stay.checkIn, rate.stay.checkOut, rate.stay.rooms, rate.stay.adults, [...rate.stay.childAges].sort((a, b) => a - b)]);
}
export function sharedStay(hotels: Hotel[]) {
    return new Set(hotels.map(hotel => stayKey(hotel.rates[0]))).size <= 1;
}
