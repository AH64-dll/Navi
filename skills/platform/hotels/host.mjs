// The server-tool side of a hotels script (tools hotels research, tools hotels publish): with --host <dir>, a script makes no tools call itself. Each run replays the calls an earlier round's results answer and collects the ones still unanswered; the script then asks the server tool for them and ends, and the tool makes them and runs it again (server/agent/tools/integrations/skillscript). Without --host, scripts call the tools CLI as before. The flights skill's host.mjs is the same protocol for scripts that ask once.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The exit status that asks the server tool for the calls in calls.json (skillscript.ExitCalls).
const exitCalls = 10;

// Takes --host <dir> out of argv, returning the host or undefined.
export function hostFrom(argv) {
    const index = argv.indexOf('--host');
    if (index === -1) return undefined;
    const dir = argv[index + 1];
    if (!dir) throw new Error('--host needs a directory');
    argv.splice(index, 2);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'results.json');
    const results = existsSync(file) ? new Map(JSON.parse(readFileSync(file, 'utf8')).map((result) => [result.id, result])) : new Map();
    return { dir, results, pending: new Map() };
}

// Thrown by a call the server tool hasn't made yet; the script finishes collecting the round's other calls, then asks for them all.
export class NeedsHost extends Error {
    constructor() {
        super('needs the server tool');
        this.needsHost = true;
    }
}

// One call, by runtime tool name and arguments, as the tools CLI's --json printed it: {data, bytes} with the tool's structured output, or a rejection with its text. Unmade, it's added to this round's calls. wait asks the tool to repeat it until a field of its result is done.
export function hostCall(host, tool, args, wait) {
    const id = createHash('sha256').update(JSON.stringify([tool, args, wait ?? null])).digest('hex').slice(0, 24);
    const result = host.results.get(id);
    if (!result) {
        host.pending.set(id, { id, tool, arguments: args, ...(wait ? { wait } : {}) });
        return Promise.reject(new NeedsHost());
    }
    if (!result.ok) return Promise.reject(new Error(`tools ${tool}: ${result.message || 'failed without a message'}`));
    const data = result.structured ?? {};
    return Promise.resolve({ data, bytes: Buffer.from(JSON.stringify(data)), timedOut: Boolean(result.timed_out) });
}

// Names this script's next step for the server tool, which composes the Next: line the agent acts on from a kind it knows; a Next: line the script prints is dropped.
export function nextHost(host, kind) {
    if (host) writeFileSync(path.join(host.dir, 'next.json'), JSON.stringify({ kind, params: {} }));
}

// Asks the server tool for this round's calls and ends the round.
export function askHost(host) {
    writeFileSync(path.join(host.dir, 'calls.json'), JSON.stringify([...host.pending.values()]));
    process.exit(exitCalls);
}
