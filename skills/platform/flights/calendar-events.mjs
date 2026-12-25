// Keeps the user's Google Calendar in step with their native flight bookings: one event per booked flight, each end at its own airport's local time, moved when the airline moves the flight and removed once the booking is cancelled.
// Running it again changes nothing: it finds the events it made by the booking id they carry.
// Usage: node /skills/platform/flights/calendar-events.mjs --booking-id flightorder-...   (one booking, whatever its status)
//        node /skills/platform/flights/calendar-events.mjs --upcoming                     (every booked trip with a flight still to come)
// Prints {"bookings": [{booking_id, booking_reference, status, added, updated, removed, unchanged}]}, each list holding event titles, and an error for a trip --upcoming couldn't put in, then on stderr a Next: line saying what the message tells the user about the calendar.
// Exits 3 when a tool's help has to be read first (it is at the end of the output; run the same command again), 4 when Google Calendar isn't connected, 1 on any other failure, with the reason on stderr.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bookingKey = 'instinct_flight_booking';
const flightKey = 'instinct_flight';
const helpRequired = 3;
const notConnected = 4;

class ToolError extends Error {
    constructor(message, code) {
        super(message);
        this.code = code;
    }
}

// "2026-11-12 08:10", as bookings print a local time, in the calendar tool's wall-clock form; the tool reads it in the zone passed beside it.
function wallClock(local) {
    return `${local.replace(' ', 'T')}:00`;
}

// An instant as the wall clock in a zone, in the same form, so an event Google returns compares with a flight's local times without any offset arithmetic.
function wallClockIn(instant, timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

// A flight as a person reads it, "KL 1002"; Duffel pads some numbers ("AF0001"). Duffel's marketing_carrier.iata_code "may be null for non-IATA carriers", whose flights go by the airline's name ("Fly Example 1002").
function flightNumber(flight) {
    const number = /^\d+$/.test(flight.flight_number) ? Number(flight.flight_number) : flight.flight_number;
    return `${flight.airline_code ?? flight.airline} ${number}`;
}

// A name as people write it: airlines return some in capitals ("TONY STARK"), which reads as shouting in a calendar.
const personName = (name) => (name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()) : name);

// One event per flight of a booked booking, as `tools flights bookings --booking-id <id> --json` lists it.
export function calendarEvents(booking) {
    if (!booking.flights?.length) throw new Error(`booking ${booking.booking_id} lists no flights; Duffel's order couldn't be read, so try again in a minute`);
    return booking.flights.map((flight, i) => {
        const named = flightNumber(flight);
        return {
            key: String(i + 1),
            summary: `Flight ${named} · ${flight.from} → ${flight.to}`,
            start_time: wallClock(flight.departs),
            start_time_zone: flight.from_time_zone,
            end_time: wallClock(flight.arrives),
            end_time_zone: flight.to_time_zone,
            location: `${flight.from_airport} (${flight.from})`,
            description: [
                `Booking reference ${booking.booking_reference}`,
                `${flight.airline_code ? `${flight.airline} ` : ''}${named}${flight.operated_by !== flight.airline ? `, operated by ${flight.operated_by}` : ''}`,
                flight.from_terminal && `Terminal ${flight.from_terminal} at ${flight.from}`,
                flight.to_terminal && `Terminal ${flight.to_terminal} at ${flight.to}`,
                `Travelers: ${booking.travellers.map((traveller) => personName(traveller.name)).join(', ')}`,
            ].filter(Boolean).join('\n'),
        };
    });
}

// What the booking decides about an event. Notes the user adds to the description are theirs, so a description that differs alone changes nothing.
function sameEvent(event, existing) {
    return existing.summary === event.summary && existing.location === event.location
        && existing.start_time_zone === event.start_time_zone && existing.end_time_zone === event.end_time_zone
        && wallClockIn(existing.start_time, event.start_time_zone) === event.start_time && wallClockIn(existing.end_time, event.end_time_zone) === event.end_time;
}

export function bookingCommand(id) {
    return ['flights', 'bookings', '--booking-id', id];
}

// Every field, since the compact default leaves out what tells the events apart.
export function listEventsCommand(bookingId) {
    return ['google-calendar', 'list-events', '--private-extended-properties', `${bookingKey}=${bookingId}`, '--include', 'all'];
}

// What a move rewrites. An update is a patch that leaves the description alone, so notes the user added to it stay.
function timingFlags(event) {
    return ['--summary', event.summary, '--start-time', event.start_time, '--start-time-zone', event.start_time_zone, '--end-time', event.end_time, '--end-time-zone', event.end_time_zone, '--location', event.location];
}

// The tools commands that bring the calendar in step with a booking: one event per flight while it's booked, none once it's cancelled. existing are the events listEventsCommand found for it; a flight's second event, as two overlapping runs could leave, is removed.
export function syncCommands(booking, existing) {
    const cancelled = booking.status === 'cancelled' || Boolean(booking.cancelled_outside);
    const byKey = new Map();
    const extra = [];
    for (const event of existing) {
        const key = event.extended_properties_private[flightKey];
        if (byKey.has(key)) extra.push(event);
        else byKey.set(key, event);
    }
    const commands = [];
    const unchanged = [];
    for (const event of cancelled ? [] : calendarEvents(booking)) {
        const found = byKey.get(event.key);
        byKey.delete(event.key);
        if (!found) commands.push({ change: 'added', summary: event.summary, args: ['google-calendar', 'create-event', ...timingFlags(event), '--description', event.description, '--omit-google-meet-link', '--extended-properties-private', JSON.stringify({ [bookingKey]: booking.booking_id, [flightKey]: event.key })] });
        else if (sameEvent(event, found)) unchanged.push(found.summary);
        else commands.push({ change: 'updated', summary: event.summary, args: ['google-calendar', 'update-event', '--event-id', found.id, '--no-all-day', ...timingFlags(event)] });
    }
    for (const event of [...byKey.values(), ...extra]) commands.push({ change: 'removed', summary: event.summary, args: ['google-calendar', 'delete-event', '--event-id', event.id] });
    return { commands, unchanged };
}

function tools(args) {
    const name = `tools ${args.slice(0, 2).join(' ')}`;
    const result = spawnSync('tools', [...args, '--json'], { encoding: 'utf8' });
    if (result.error) throw new Error(`${name} could not run: ${result.error.message}`);
    const reason = (result.stderr || result.stdout).trim();
    if (result.status === helpRequired) throw new ToolError(`${name} runs only once its help has been read; it's at the end of this output, so run the same command again`, helpRequired);
    // An action whose integration isn't connected is unavailable with the reason server/agent/toolbridge_manifest.go gives.
    if (result.status !== 0 && /is unavailable: .*not connected/.test(reason)) throw new ToolError("Google Calendar isn't connected", notConnected);
    if (result.status !== 0) throw new Error(reason || `${name} failed with exit code ${result.status}`);
    return JSON.parse(result.stdout);
}

function outcomeOf(booking) {
    return { booking_id: booking.booking_id, booking_reference: booking.booking_reference, status: booking.status, added: [], updated: [], removed: [], unchanged: [] };
}

// Brings one booking's events in step, filling in its outcome as each change lands, so a failure part way still reports what changed.
function sync(booking, outcome) {
    if (!['booked', 'cancelled'].includes(booking.status)) return;
    const { commands, unchanged } = syncCommands(booking, tools(listEventsCommand(booking.booking_id)).events);
    for (const { change, summary, args } of commands) {
        tools(args);
        outcome[change].push(summary);
    }
    outcome.unchanged = unchanged;
}

function stillToCome(booking) {
    return calendarEvents(booking).some((event) => event.start_time > wallClockIn(Date.now(), event.start_time_zone));
}

// Every booked trip with a flight still to come, for when the calendar is connected after booking. A trip that fails is reported with its error and the others still go in; a missing help or connection stops them all.
function syncUpcoming(outcomes) {
    for (const row of tools(['flights', 'bookings']).bookings.filter((listed) => listed.status === 'booked')) {
        const outcome = { booking_id: row.booking_id };
        try {
            const booking = tools(bookingCommand(row.booking_id)).bookings[0];
            if (booking.cancelled_outside || !stillToCome(booking)) continue;
            outcomes.push(Object.assign(outcome, outcomeOf(booking)));
            sync(booking, outcome);
        } catch (error) {
            if (error instanceof ToolError) throw error;
            if (!outcomes.includes(outcome)) outcomes.push(outcome);
            outcome.error = error.message;
        }
    }
}

// What a run changed in the calendar, for the booked report's facts: task agents that read only the skill's head left the calendar out of the booked message.
function calendarFact(outcomes) {
    // A trip --upcoming couldn't read has no lists.
    const changed = (key) => outcomes.reduce((sum, outcome) => sum + (outcome[key]?.length ?? 0), 0);
    const [added, updated, removed] = ['added', 'updated', 'removed'].map(changed);
    if ([added, updated, removed].filter(Boolean).length > 1) return 'updated';
    if (added) return `added ${added === 1 ? 'the flight' : added === 2 ? 'both flights' : `all ${added} flights`}`;
    if (updated) return 'updated the flight times';
    if (removed) return `removed ${removed === 1 ? 'the flight' : 'the flights'}`;
    return undefined;
}

function nextStep(outcomes, code) {
    if (code === notConnected) return 'Next: after a booking, offer to connect Google Calendar, once per conversation: run `tools google-workspace add-account --return-channel <the user\'s channel: app_chat, imessage, whatsapp...> --json` and, unless its connect_available is false, add "Calendar: not connected; offer to add the flights automatically once they connect Google Calendar: <its url>" to the booked report. Otherwise leave the calendar out.';
    const fact = calendarFact(outcomes);
    const steps = [fact && `add "Calendar: ${fact}" to the report for the user`, code && "add, in plain words, why the calendar couldn't be brought fully up to date; the booking itself is unaffected."].filter(Boolean);
    return `Next: ${steps.join(', then ') || 'leave the calendar out: nothing in it needed changing.'}`;
}

function main(argv) {
    const index = argv.indexOf('--booking-id');
    const id = index === -1 ? undefined : argv[index + 1];
    if (Boolean(id) === argv.includes('--upcoming')) {
        console.error('Usage: calendar-events.mjs --booking-id flightorder-... | --upcoming');
        return 2;
    }
    const outcomes = [];
    try {
        if (id) {
            const booking = tools(bookingCommand(id)).bookings[0];
            const outcome = outcomeOf(booking);
            outcomes.push(outcome);
            sync(booking, outcome);
        } else {
            syncUpcoming(outcomes);
            if (outcomes.some((outcome) => outcome.error)) throw new Error('some trips could not go in the calendar; each says why in its error');
        }
    } catch (error) {
        const code = error.code ?? 1;
        if (outcomes.length) console.log(JSON.stringify({ bookings: outcomes }));
        console.error(error.message);
        // A missing help is read and the same command run again, so the step comes then.
        if (code !== helpRequired) console.error(nextStep(outcomes, code));
        return code;
    }
    console.log(JSON.stringify({ bookings: outcomes }));
    console.error(nextStep(outcomes, 0));
    return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
