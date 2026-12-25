// The server-tool side of a flights script: with --host <dir>, a script makes no tools call itself. The server tool that runs it (tools flights search-cards, tools flights price-watch) makes the calls it asks for and runs it again, and makes the one call it leaves when done (server/agent/tools/integrations/skillscript). Without --host, scripts call the tools CLI as before.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The exit status that asks the server tool for the calls in calls.json (skillscript.ExitCalls).
export const exitCalls = 10;

// Takes --host <dir> out of argv, returning the host or undefined.
export function hostFrom(argv) {
    const index = argv.indexOf('--host');
    if (index === -1) return undefined;
    const dir = argv[index + 1];
    if (!dir) throw new Error('--host needs a directory');
    argv.splice(index, 2);
    mkdirSync(dir, { recursive: true });
    return { dir };
}

// The results of the calls an earlier round asked for, by id, or undefined on the first round.
export function hostResults(host) {
    const file = path.join(host.dir, 'results.json');
    if (!existsSync(file)) return undefined;
    return new Map(JSON.parse(readFileSync(file, 'utf8')).map((result) => [result.id, result]));
}

// Asks the server tool for these calls ({id, tool, arguments, save}) with the state the next round needs, and ends this round.
export function askHost(host, calls, state) {
    writeFileSync(path.join(host.dir, 'state.json'), JSON.stringify(state ?? null));
    writeFileSync(path.join(host.dir, 'calls.json'), JSON.stringify(calls));
    process.exit(exitCalls);
}

// The state the round that asked for the calls kept.
export function hostState(host) {
    return JSON.parse(readFileSync(path.join(host.dir, 'state.json'), 'utf8'));
}

// Leaves the server tool one call to make once this script is done; the tool says how it went.
export function thenHost(host, call) {
    writeFileSync(path.join(host.dir, 'then.json'), JSON.stringify({ call }));
}

// Names this script's next step for the server tool, which composes the Next: line the agent acts on from a kind it knows; a Next: line the script prints is dropped. A script without --host prints its own.
export function nextHost(host, kind, params = {}) {
    if (host) writeFileSync(path.join(host.dir, 'next.json'), JSON.stringify({ kind, params }));
}
