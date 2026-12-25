#!/usr/bin/env node
// Builds a File project the way the hosted compiler does, runs it inside the hosted frame (the same runtime loader,
// sandbox and content security policy) in headless Chrome, and reports what a reviewer would otherwise find by hand:
// screenshots at each width, runtime errors, blocked requests, overflow, clipped, squeezed or overlapping text, image
// problems, contrast, small tap targets, numbers scrambled in right-to-left text, text artifacts, content slips such as
// numbering gaps or a weekday that disagrees with its date, and broken links, after source findings from lint.mjs. Usage:
//   node snapshot.mjs --project <dir> [--routes /,/details] [--widths 390,320,1280] [--actions steps.json] [--out <dir>] [--viewer owner|visitor] [--budget 75] [--no-links] [--no-attach]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allowedRequest, claimWorkDir, fail, findChrome, launchChrome, loadEsbuild, withTimeout } from './common.mjs';
import { composeStyle, maxAttached, maxTilePixels, maxTileSide, planImages } from './compose.mjs';
import { describeFindings, lintProject } from './lint.mjs';
import { bundleSite } from './page-kit/bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const kitDir = path.join(here, 'page-kit');
const fontsDir = path.join(here, '..', 'assets', 'fonts');
const tokens = JSON.parse(readFileSync(path.join(here, '..', 'assets', 'tokens.json'), 'utf8'));
const runtimeLoader = readFileSync(path.join(kitDir, 'runtime.js'), 'utf8');
const palette = Object.values(tokens.colors).map((value) => value.toLowerCase());
const calendar = calendarNames(['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'da', 'nb', 'sv', 'fi', 'pl', 'cs']);
const phoneHeight = 844;
const desktopHeight = 900;
const screenHeightFor = (width) => (width < 768 ? phoneHeight : desktopHeight);
const listLimit = 8;
const routeLimit = 8;
const textLimit = 6000;
const sections = [['overflow', 'Overflow'], ['clipped', 'Clipped text'], ['overlap', 'Overlapping text'], ['wraps', 'Squeezed text'], ['images', 'Images'], ['targets', 'Tap targets'], ['contrast', 'Contrast'], ['bidi', 'Right-to-left text'], ['frame', 'Hosted frame'], ['text', 'Text'], ['content', 'Content']];
const kitModules = { react: 'React', 'react/jsx-runtime': 'ReactJsxRuntime', 'react/jsx-dev-runtime': 'ReactJsxRuntime', 'react-dom': 'ReactDom', 'react-dom/client': 'ReactDomClient', 'react-router-dom': 'ReactRouterDom', 'react-router': 'ReactRouterDom', '@instinct/files': 'Files' };
const types = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.zip': 'application/zip', '.csv': 'text/csv; charset=utf-8' };
const viewers = ['owner', 'visitor'];
const keys = { Enter: [13, '\r'], Escape: [27], Tab: [9], Backspace: [8], Space: [32, ' '], ArrowDown: [40], ArrowUp: [38], ArrowLeft: [37], ArrowRight: [39] };

async function main() {
    const args = readArgs();
    if (!args.project) fail('--project <dir> is required: the File project directory checked out with tools file checkout');
    if (!existsSync(path.join(args.project, 'src', 'main.tsx'))) fail(`${path.resolve(args.project)} has no src/main.tsx; snapshot a File project laid out like the starter`);
    // esbuild reports resolved paths, so the import boundary compares against the project's real path.
    const project = realpathSync(args.project);
    const widths = (args.widths ?? '390,320,1280').split(',').map(Number);
    if (!widths.every((width) => Number.isInteger(width) && width >= 240 && width <= 2000)) fail('--widths takes comma-separated CSS pixel widths between 240 and 2000');
    const routes = args.routes ? args.routes.split(',').map((route) => route.trim()) : undefined;
    if (routes && !routes.every((route) => route.startsWith('/'))) fail('--routes takes comma-separated paths that start with /');
    const actions = args.actions ? readActions(args.actions) : [];
    const viewer = args.viewer ?? 'owner';
    if (!viewers.includes(viewer)) fail(`--viewer takes ${viewers.join(' or ')}`);
    // A bash call is killed at its timeout, 120 seconds at most: views stop at the budget, and capture, compose and
    // link checks each get a bounded share after it, so the report always prints inside the call.
    const budget = Number(args.budget ?? 75);
    if (!(budget >= 10 && budget <= 90)) fail('--budget takes seconds between 10 and 90, so the run ends inside a 120-second bash call');
    const started = Date.now();
    const deadline = started + budget * 1000;
    const out = path.resolve(args.out ?? defaultOut(project));
    if (project === out || project.startsWith(`${out}${path.sep}`)) fail(`--out ${out} holds the project; give the snapshot a folder of its own`);
    const previous = readPrevious(out);
    clearOut(out);
    const { workDir, stale } = claimWorkDir(path.join(tmpdir(), 'file-snapshot-'));
    // A window per CPU, as many as memory holds beside Chrome itself, each drawing views in a renderer of its own.
    const memory = Math.min(totalmem(), process.constrainedMemory?.() || Infinity);
    const windows = Math.max(1, Math.min(availableParallelism(), Math.floor((memory - 512e6) / 512e6)));
    // Chrome starts up while the source builds.
    const session = launchChrome(findChrome(), workDir, ['--disable-features=IsolateSandboxedIframes,site-per-process', '--disable-site-isolation-trials', `--renderer-process-limit=${windows}`, '--disable-lcd-text']);
    try {
        const source = scanSource(project);
        const site = await buildSite(project, path.join(workDir, 'site'));
        if (site.failure) {
            console.log(['Build failed:', ...site.diagnostics, ...sourceLines(source)].join('\n'));
            process.exitCode = 1;
            return;
        }
        const built = Date.now();
        const servers = await serve(site, viewer);
        const links = args['no-links'] ? undefined : linkChecker();
        const shot = { routes: routes ? [...routes] : ['/'], unvisited: [], views: [], texts: {}, textFiles: {}, events: [], steps: [], skipped: [], stale };
        // Whatever finished is still reported when the run is cut off, so a stuck page or a starved sandbox shows up as findings, not silence.
        const stop = new AbortController();
        const capturing = capture(session, servers, shot, { requestedRoutes: routes, widths, actions, out, deadline, links, windows, signal: stop.signal });
        try {
            await withTimeout(capturing, Math.max(1000, deadline + 10000 - Date.now()), `the snapshot stopped after ${budget + 10}s`);
        } catch (error) {
            shot.incomplete = error.message;
            // Compose shares the browser and shot, so a capture cut off at the budget stops before compose starts.
            stop.abort(error.message);
            await capturing.catch(() => {});
        }
        try {
            shot.images = await withTimeout(compose(session.cdp, shot, { widths, out }), 20000, 'composing them took over 20 seconds');
        } catch (error) {
            shot.composeError = error.message.split('\n')[0];
        } finally {
            session.kill();
            servers.close();
        }
        for (const route of Object.keys(shot.texts)) writeFileSync(shot.textFiles[route] = path.join(out, `text-${shot.names.get(route)}.txt`), shot.texts[route]);
        orderAttachments(shot, widths, previous);
        const captured = Date.now();
        const linkResults = links ? await links.finish() : undefined;
        const timing = `Took ${Math.round((Date.now() - started) / 1000)}s: build ${Math.round((built - started) / 1000)}s, views and steps ${Math.round((captured - built) / 1000)}s, link checks finishing ${Math.round((Date.now() - captured) / 1000)}s`;
        const report = formatReport({ project, site, source, shot, links: linkResults, widths, timing, out });
        writeFileSync(path.join(out, 'report.txt'), report);
        console.log(report);
        const shown = attachImages(shot.attachOrder.slice(0, maxAttached), !args['no-attach']);
        // Only images the model was shown count as seen by the next snapshot.
        writeFileSync(path.join(out, 'attached.json'), JSON.stringify(Object.fromEntries((shot.images ?? []).filter((image) => image.unchanged || shown.includes(image.file)).map((image) => [path.basename(image.file), image.hash]))));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        await session.kill();
        rmSync(workDir, { recursive: true, force: true });
    }
}

// The snapshot marks its folder and clears only a folder it marked, so an --out that holds anything else is refused.
function clearOut(out) {
    const marker = path.join(out, '.file-snapshot');
    if (existsSync(out) && readdirSync(out).length && !existsSync(marker)) fail(`--out ${out} already holds files the snapshot did not write; give it a folder of its own`);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    writeFileSync(marker, '');
}

function readArgs() {
    const text = { type: 'string' }, flag = { type: 'boolean' };
    try {
        return parseArgs({ options: { project: text, routes: text, widths: text, actions: text, out: text, viewer: text, budget: text, 'no-links': flag, 'no-attach': flag } }).values;
    } catch (error) {
        fail(error.message);
    }
}

// --actions takes a JSON file or the JSON array itself.
function readActions(value) {
    const inline = value.trimStart().startsWith('[');
    if (!inline && !existsSync(value)) fail(`--actions ${value} does not exist; pass a JSON file of steps or the JSON array itself`);
    let steps;
    try {
        steps = JSON.parse(inline ? value : readFileSync(value, 'utf8'));
    } catch (error) {
        fail(`--actions ${inline ? 'value' : value} is not JSON: ${error.message}`);
    }
    const usage = '--actions takes a JSON array of steps such as {"click": "Show details"}, {"click": {"selector": "#more", "nth": 2}}, {"type": {"into": "Search", "text": "pasta"}}, {"key": "Enter"}, {"scroll": "Reviews"}, {"route": "/details"}, {"wait": 500}';
    if (!Array.isArray(steps) || !steps.length) fail(usage);
    for (const [index, step] of steps.entries()) {
        const problem = stepProblem(step);
        if (problem) fail(`--actions step ${index + 1}, ${JSON.stringify(step)}, ${problem}. ${usage}`);
    }
    return steps;
}

// What is wrong with one --actions step, or '' when nothing is.
function stepProblem(step) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return 'is not an object';
    const kinds = ['click', 'type', 'key', 'wait', 'route', 'scroll'].filter((kind) => kind in step);
    if (!kinds.length) return 'names no action';
    const words = (value) => typeof value === 'string' && value.trim() !== '';
    const targetProblem = (value) => {
        if (words(value)) return '';
        if (!value || typeof value !== 'object' || Array.isArray(value) || !(words(value.text) || words(value.selector))) return 'needs the text to match, or an object with "text" or "selector"';
        return 'nth' in value && !(Number.isInteger(value.nth) && value.nth > 0) ? 'needs "nth" to be a whole number from 1' : '';
    };
    const checks = {
        click: targetProblem,
        scroll: targetProblem,
        type: (value) => (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.text !== 'string' ? 'needs {"into": "<field>", "text": "<text>"}' : targetProblem(value.into) && `needs "into" naming the field: it ${targetProblem(value.into)}`),
        key: (value) => (typeof value === 'string' && Object.hasOwn(keys, value) ? '' : `takes one of ${Object.keys(keys).join(', ')}`),
        route: (value) => (typeof value === 'string' && value.startsWith('/') ? '' : 'needs a path that starts with /'),
        wait: (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? '' : 'needs milliseconds, a number from 0'),
    };
    for (const kind of kinds) {
        const problem = checks[kind](step[kind]);
        if (problem) return `${kind} ${problem}`;
    }
    return '';
}

// Weekday and month names in the languages Files are written in, read from Intl with one formatter per locale and style.
// Months come long, in the form they take after a day (Czech "1. ledna", Finnish "1. tammikuuta") and short, so a date
// list such as "3. Okt." is not read as numbered items. Weekdays come long, and short only in English: short weekdays
// elsewhere are ordinary words, such as Dutch "ma" and "wo" or German "So". The extras are spellings Intl does not use.
function calendarNames(locales) {
    const names = (locale, options, count, at) => {
        const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
        return Array.from({ length: count }, (_, index) => {
            const value = options.day ? format.formatToParts(at(index)).find((part) => part.type === 'month').value : format.format(at(index));
            return value.toLowerCase().replace(/\.$/, '');
        });
    };
    // 1 November 2026 is a Sunday, the first day of JavaScript's week.
    const weekday = (index) => Date.UTC(2026, 10, 1 + index), month = (index) => Date.UTC(2026, index, 15);
    const weekdays = Array.from({ length: 7 }, () => new Set());
    const months = Array.from({ length: 12 }, () => new Set());
    const longMonths = new Set();
    const add = (sets, list) => list.forEach((name, index) => sets[index].add(name));
    for (const locale of locales) {
        add(weekdays, names(locale, { weekday: 'long' }, 7, weekday));
        for (const options of [{ month: 'long' }, { day: 'numeric', month: 'long' }]) {
            const long = names(locale, options, 12, month);
            add(months, long);
            long.forEach((name) => longMonths.add(name));
        }
        add(months, names(locale, { month: 'short' }, 12, month));
    }
    add(weekdays, names('en', { weekday: 'short' }, 7, weekday));
    Object.entries({ 2: ['tues'], 4: ['thur', 'thurs'] }).forEach(([index, extra]) => extra.forEach((name) => weekdays[index].add(name)));
    ['sept', 'setiembre'].forEach((name) => months[8].add(name));
    return { weekdays: weekdays.map((set) => [...set]), months: months.map((set) => [...set]), longMonths: [...longMonths] };
}

function defaultOut(project) {
    try {
        accessSync('/downloads', constants.W_OK);
        return path.join('/downloads', 'snapshots', path.basename(project));
    } catch {
        return path.join(tmpdir(), 'file-snapshots', path.basename(project));
    }
}

// Builds with page-kit/bundle.mjs, a copy of the hosted compiler's build (server/files/toolchain/bundle.mjs): same entry,
// loaders, import boundary and source checks, with the kit and its pinned React taken from page-kit/kit.js instead of
// the compiler image. Only the hosted build resizes and reorients images.
async function buildSite(project, outdir) {
    const esbuild = await loadEsbuild();
    const kit = realpathSync(path.join(kitDir, 'kit.js'));
    const names = Object.keys((await import(pathToFileURL(kit).href)).Files);
    // @instinct/files re-exports the kit by name, so an import the kit lacks fails here as it does in the hosted build.
    const plugin = { name: 'page-kit', setup(build) {
        build.onResolve({ filter: /.*/ }, (resolveArgs) => (kitModules[resolveArgs.path] ? { path: resolveArgs.path, namespace: 'page-kit' } : undefined));
        build.onLoad({ filter: /.*/, namespace: 'page-kit' }, (loadArgs) => ({ contents: loadArgs.path === '@instinct/files' ? `export const { ${names.join(', ')} } = require(${JSON.stringify(kit)}).Files;` : `module.exports = require(${JSON.stringify(kit)}).${kitModules[loadArgs.path]};`, loader: 'js', resolveDir: kitDir }));
    } };
    let site;
    try {
        site = await bundleSite({ esbuild, root: realpathSync(project), kit: { names, plugin, allowed: (file) => file === kit } });
    } finally {
        await esbuild.stop();
    }
    if (!site.files) {
        // The snapshot carries only the kit and its pinned React; the hosted compiler also has the rest of its packages.
        const packages = site.diagnostics.map((line) => line.match(/: Could not resolve "([^./][^"]*)"/)?.[1]).filter((name) => name && !kitModules[name]);
        if (packages.length) site.diagnostics.push(`The snapshot loads only ${Object.keys(kitModules).join(', ')}; build the File to check ${[...new Set(packages)].join(', ')}.`);
        return { failure: true, diagnostics: site.diagnostics };
    }
    const kitCss = readFileSync(path.join(kitDir, 'kit.css'), 'utf8').replace(/url\("?\.\/([^")]+)"?\)/g, 'url("_instinct/kit/$1")');
    site.files['main.css'] = `${kitCss}\n${new TextDecoder().decode(site.files['main.css'])}`;
    for (const [name, contents] of Object.entries(site.files)) {
        mkdirSync(path.dirname(path.join(outdir, name)), { recursive: true });
        writeFileSync(path.join(outdir, name), contents);
    }
    const configFile = path.join(project, 'file.json');
    const origins = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')).origins ?? [] : [];
    // The File's own documents, as the gateway lists them for the runtime (server/files/archive.go Documents).
    const documents = Object.keys(site.files).filter((name) => !['index.html', 'main.js', 'main.css'].includes(name)).sort();
    return { dir: outdir, origins, documents, warnings: site.diagnostics };
}

// Two origins, like production: a trusted shell that hosts the sandboxed frame, and the runtime origin that serves the
// frame document under the hosted content security policy (server/files/gateway.go runtimeDocument).
async function serve(site, viewer) {
    // A request the page makes up, such as a folder or a malformed path, gets a 404 instead of ending the run.
    const listen = (handler) => new Promise((resolve) => { const server = createServer((request, response) => { try { handler(request, response); } catch { if (!response.headersSent) response.writeHead(404); response.end(); } }); server.listen(0, '127.0.0.1', () => resolve(server)); });
    let shellOrigin, runtimeOrigin;
    const runtime = await listen((request, response) => {
        const { pathname: encoded } = new URL(request.url, runtimeOrigin);
        let pathname = encoded;
        try {
            pathname = decodeURIComponent(encoded);
        } catch {}
        if (pathname === '/') {
            // Escaped as Go's json.Marshal escapes it, so a file name cannot close the script it is written into.
            const configuration = JSON.stringify({ lease: 'snapshot', origin: shellOrigin, host: runtimeOrigin, hasStyles: true, documents: site.documents }).replace(/[<>&\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
            const bootstrap = `const configuration=${configuration};${runtimeLoader}`;
            const hash = createHash('sha256').update(bootstrap).digest('base64');
            const connect = [runtimeOrigin, ...site.origins].join(' ');
            const policy = `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'sha256-${hash}' ${runtimeOrigin}/main.js; style-src 'unsafe-inline' ${runtimeOrigin}/main.css; img-src ${runtimeOrigin} blob: data:; font-src ${runtimeOrigin} blob: data:; media-src ${runtimeOrigin} blob:; connect-src ${connect}; worker-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${shellOrigin}`;
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' });
            response.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script>${bootstrap}</script></body></html>`);
            return;
        }
        if (pathname.startsWith('/_instinct/') && !pathname.startsWith('/_instinct/kit/')) {
            response.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
            response.end();
            return;
        }
        // The page kit leaves out the fonts the skill already ships in assets/fonts.
        const file = pathname.startsWith('/_instinct/kit/') ? [kitDir, fontsDir].map((dir) => path.join(dir, path.basename(pathname))).find((candidate) => existsSync(candidate)) ?? '' : path.join(site.dir, path.normalize(pathname));
        if (!file.startsWith(site.dir) && !file.startsWith(kitDir) && !file.startsWith(fontsDir) || !existsSync(file) || !statSync(file).isFile()) {
            response.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
            response.end();
            return;
        }
        response.writeHead(200, { 'Content-Type': types[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
        response.end(readFileSync(file));
    });
    const shell = await listen((request, response) => {
        const url = new URL(request.url, shellOrigin);
        if (url.pathname !== '/shell.html') {
            response.writeHead(404);
            response.end();
            return;
        }
        const route = url.searchParams.get('route') ?? '/';
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(shellDocument(`${runtimeOrigin}/?lease=snapshot#${encodeURIComponent(route)}`, route, viewer === 'owner'));
    });
    shellOrigin = `http://127.0.0.1:${shell.address().port}`;
    runtimeOrigin = `http://127.0.0.1:${runtime.address().port}`;
    return { shellOrigin, runtimeOrigin, close() { shell.close(); runtime.close(); } };
}

// The viewer's half of the frame protocol (web/sites/files/main.tsx): handshake, lease, height, routes, downloads, modal
// viewport and interaction requests. Device-local state keeps the viewer's key, size and quota rules
// (web/sites/files/localState.ts) in memory, and agent wakes pass the viewer's checks (web/sites/files/interactionBridge.ts)
// and are recorded, not sent; a visitor gets none. The owner's list edits (live.write) are recorded and kept in the page,
// which has no File behind it. Downloads are recorded, not started.
function shellDocument(frameUrl, route, owner) {
    const script = `
const frame = document.querySelector('iframe');
const state = window.__snapshot = { ready: false, failed: false, fullScreen: false, modal: false, height: 0, diagnostics: [], routes: [], wakes: [], refusedWakes: [], listEdits: [], downloads: [] };
const store = new Map();
let channel = null;
let nextWake = 0;
frame.style.minHeight = Math.max(0, innerHeight - 62) + 'px';
const post = (type, value) => frame.contentWindow.postMessage({ source: 'instinct-shell', channel, type, value }, '*');
const visible = () => {
    const bounds = frame.getBoundingClientRect();
    const top = Math.max(0, -bounds.top);
    const height = Math.max(1, Math.min(innerHeight, bounds.bottom) - Math.max(0, bounds.top));
    return { open: state.modal, top, bottom: Math.max(0, bounds.height - top - height), height };
};
const bytes = (value) => new TextEncoder().encode(value).length;
const validKey = (key) => typeof key === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(key);
const answer = (method, params) => {
    if (method === 'context') return { isOwnerUser: ${owner} };
    if (!params || typeof params !== 'object' || Array.isArray(params)) return { status: 'invalid' };
    if (method === 'local.read') return validKey(params.key) ? { status: 'saved', value: store.get(params.key) ?? null } : { status: 'invalid' };
    if (method === 'local.write') {
        if (!validKey(params.key) || typeof params.value !== 'string' || bytes(params.value) > 16 * 1024) return { status: 'invalid' };
        try { JSON.parse(params.value); } catch { return { status: 'invalid' }; }
        const values = new Map(store).set(params.key, params.value);
        if (values.size > 32 || bytes(JSON.stringify(Object.fromEntries(values))) > 64 * 1024) return { status: 'quota' };
        store.set(params.key, params.value);
        return { status: 'saved' };
    }
    if (method === 'live.write') {
        if (!${owner}) return { status: 'forbidden' };
        if (!params.op || typeof params.op !== 'object' || bytes(JSON.stringify(params.op)) > 16 * 1024) return { status: 'invalid' };
        state.listEdits.push(params.op);
        return { status: 'local' };
    }
    if (method !== 'wake') return { status: 'invalid' };
    if (!${owner}) return { status: 'forbidden' };
    if (typeof params.operationId !== 'string' || !/^[a-f0-9-]{36}$/.test(params.operationId) || typeof params.content !== 'string' || bytes(params.content) > 16 * 1024) return { status: 'invalid' };
    if (Date.now() < nextWake) return { status: 'rate_limited', retryAfterMs: Math.max(1000, nextWake - Date.now()) };
    nextWake = Date.now() + 1000;
    state.wakes.push(params.content);
    return { status: 'accepted' };
};
const reply = (method, params) => {
    const result = answer(method, params);
    if (method === 'wake' && result.status !== 'accepted') state.refusedWakes.push(result.status);
    return result;
};
window.__snapshotRoute = (path) => post('route', path);
addEventListener('message', (event) => {
    const message = event.data;
    if (event.source !== frame.contentWindow || !message || message.source !== 'instinct-file') return;
    if (message.type === 'handshake' && channel === null) { channel = message.channel; post('lease', 'snapshot'); post('route', ${JSON.stringify(route).replaceAll('<', '\\u003c')}); return; }
    if (message.channel !== channel) return;
    if (message.type === 'ready') state.ready = true;
    if (message.type === 'load-failed') state.failed = true;
    if (message.type === 'diagnostic') state.diagnostics.push(message.value);
    if (message.type === 'route') state.routes.push(message.value);
    if (message.type === 'renew') post('lease', 'snapshot');
    // The viewer starts a download, or opens a file link whose lease went stale, only on a person's click.
    if (message.type === 'download' && navigator.userActivation.isActive) state.downloads.push(message.name ? message.value + ' as ' + message.name : message.value);
    if (message.type === 'open' && navigator.userActivation.isActive) { const url = new URL(message.value, ${JSON.stringify(frameUrl)}); url.searchParams.set('lease', 'snapshot'); window.open(url.href, '_blank'); }
    // The viewer lays a File out full screen only from 768px; on a phone it opens like any other.
    if (message.type === 'full-screen' && innerWidth >= 768) { state.fullScreen = true; frame.style.height = Math.max(0, innerHeight - 62) + 'px'; }
    if (message.type === 'height' && !state.fullScreen) { state.height = message.value; frame.style.height = message.value + 'px'; }
    if (message.type === 'modal') { state.modal = message.value; post('modal-viewport', visible()); }
    if (message.type === 'modal-viewport') post('modal-viewport', visible());
    if (message.type === 'request' && message.value) post('response', { id: message.value.id, result: reply(message.value.method, message.value.params) });
});
addEventListener('scroll', () => { if (state.modal) post('modal-viewport', visible()); }, { passive: true });
`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><style>html,body{margin:0;background:${tokens.colors.raised}}iframe{display:block;width:100%;height:0;border:0;background:${tokens.colors.page}}</style></head><body><iframe sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" src="${frameUrl}"></iframe><script>${script}</script></body></html>`;
}

async function capture(session, servers, shot, { requestedRoutes, widths, actions, out, deadline, links, windows, signal }) {
    const { cdp } = session;
    const { routes, views, texts, skipped, unvisited, events } = shot;
    const viewers = [];
    // A link the page opens in a new tab is held before its first request, recorded and closed: the link is never
    // followed, and the File's window keeps painting.
    const popups = [];
    const first = await openViewer(cdp, servers, events, { newWindow: false, signal });
    viewers.push(first);
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    cdp.on('Target.attachedToTarget', undefined, async ({ targetInfo, sessionId: child }) => {
        if (!viewers.some((viewer) => viewer.targetId === targetInfo.openerId)) return cdp.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {});
        cdp.on('Fetch.requestPaused', child, ({ request }) => { popups.push(request.url); cdp.send('Target.closeTarget', { targetId: targetInfo.targetId }).catch(() => {}); });
        await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, child).catch(() => {});
        await cdp.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {});
    });
    // Tiles are named by route, made unique, so routes such as / and /home or two non-Latin paths never share files.
    const names = shot.names = new Map();
    const name = (route) => {
        if (!names.has(route)) { let candidate = slug(route); for (let n = 2; [...names.values()].includes(candidate); n++) candidate = `${slug(route)}-${n}`; names.set(route, candidate); }
        return names.get(route);
    };
    // Views render in as many windows as the machine has room for, but are listed, numbered and reported in the order
    // one window would draw them, so the report does not depend on which window finished first.
    let rank = 0;
    const pages = new Map();
    const drawn = [];
    // The first width's views, which grow as each view's links name routes not yet seen. A view's links join only once
    // every view before it has joined, so routes are found, the route limit reached and outside links queued for checking
    // as one window would.
    const firstViews = (requestedRoutes ? routes : []).map((route) => [route, widths[0]]);
    const linked = new Map();
    let joined = 0;
    const join = (slot, { internal = [], external = [] }) => {
        linked.set(slot, { internal, external });
        for (; linked.has(joined); joined++) {
            linked.get(joined).external.forEach((href) => links?.add(href));
            for (const path of linked.get(joined).internal) if (!routes.includes(path) && !unvisited.includes(path)) {
                if (routes.length >= routeLimit) unvisited.push(path);
                else { routes.push(path); firstViews.push([path, widths[0]]); }
            }
        }
    };
    const render = async (viewer, route, width) => {
        if (Date.now() > deadline - 8000) {
            skipped.push(`${width}px ${route}`);
            return;
        }
        const started = Date.now();
        viewer.rank = rank++;
        const slot = views.push(null) - 1;
        name(route);
        const { evaluate, page, setViewport, checkCover } = viewer;
        // A view joins even when it fails first, with the links it found, so the views after it are not held back.
        let view, context, found;
        try {
            const opened = await viewer.open(route, width);
            context = opened.context;
            view = views[slot] = { route, width, readyMs: opened.readyMs, tiles: [], findings: null };
            if (context) view.findings = await evaluate(`(${audit})(${JSON.stringify({ width, screenHeight: screenHeightFor(width), full: width === widths[0], palette, calendar, today: Date.now() })})`, context);
            if (context && width === widths[0]) {
                found = await evaluate(`(${pageLinks})()`, context);
                pages.set(slot, { route, text: found.text });
            }
        } finally {
            join(slot, { external: found?.external, internal: requestedRoutes ? [] : found?.internal });
        }
        if (!context) return;
        const total = Math.ceil(await evaluate(`document.querySelector('iframe').getBoundingClientRect().bottom + scrollY`));
        // A viewport the size of one tile, scrolled tile by tile, keeps Chrome's memory flat however long the page is.
        const tileHeight = Math.floor(Math.min(maxTileSide, maxTilePixels / width));
        await setViewport(width, tileHeight);
        for (let y = 0, part = 1; y < total; y += tileHeight, part++) {
            await evaluate(`scrollTo(0, ${y}); new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
            const file = path.join(out, `${name(route)}-${width}-${part}.jpg`);
            // Tiles are JPEG: encoding a tile as PNG takes longer than drawing it.
            await screenshot(page, file, { format: 'jpeg', quality: 90, clip: { x: 0, y, width, height: Math.min(tileHeight, total - y), scale: 1 } });
            view.tiles.push({ file, y, height: Math.min(tileHeight, total - y) });
            view.height = y + Math.min(tileHeight, total - y);
        }
        await checkCover();
        drawn.push(Date.now() - started);
    };
    // Another window costs about a second to open and warm up, so one opens only when the views left would give it two,
    // or one slow enough to repay it, counted again each time a view's links add more. Each window is its own, so none is
    // a background tab whose frames Chrome throttles. A window with nothing left to draw waits while others draw, since
    // their links can add views. Once one fails, the others take no new views, and the views in flight finish before the
    // error goes on, so nothing writes to the list of views after the capture has tidied it.
    const renderAll = async (jobs) => {
        let next = 0, drawing = 0, failure, opened = null;
        const busy = new Set(), running = [], waiting = [];
        const wake = () => waiting.splice(0).forEach((done) => done());
        const work = async (viewer) => {
            busy.add(viewer);
            while (!failure) {
                if (next < jobs.length) {
                    drawing++;
                    try {
                        await render(viewer, ...jobs[next++]);
                    } catch (error) {
                        failure ??= error;
                    } finally {
                        drawing--;
                        grow();
                        wake();
                    }
                } else if (drawing) await new Promise((done) => waiting.push(done));
                else break;
            }
            busy.delete(viewer);
            wake();
        };
        const grow = () => {
            if (failure) return;
            const idle = viewers.find((viewer) => !busy.has(viewer));
            if (idle && jobs.length - next > waiting.length) {
                running.push(work(idle));
                return grow();
            }
            const perWindow = drawn.length && drawn.reduce((sum, ms) => sum + ms, 0) / drawn.length > 2500 ? 1 : 2;
            if (opened || viewers.length >= windows || (jobs.length - next + drawing) / (viewers.length + 1) < perWindow) return;
            opened = openViewer(cdp, servers, events, { newWindow: true, signal }).then((viewer) => viewers.push(viewer), (error) => { failure ??= error; }).finally(() => { opened = null; grow(); wake(); });
        };
        grow();
        for (let count = -1; count !== running.length || opened;) {
            count = running.length;
            await Promise.all([...running, opened]);
        }
        if (failure) throw failure;
    };
    try {
        // The first route's links name the others, so it renders alone; then the first width covers every route, the steps
        // run, and the other widths follow, so a tight budget drops the least useful views.
        if (!requestedRoutes) await render(first, routes[0], widths[0]);
        await renderAll(firstViews);
        if (actions.length) {
            first.rank = rank++;
            await runActions({ ...first, out, route: routes[0], width: widths[0], popups, deadline, signal, results: shot.steps }, actions);
        }
        await renderAll(widths.slice(1).flatMap((width) => routes.map((route) => [route, width])));
    } finally {
        for (const [, { route, text }] of [...pages.entries()].sort(([a], [b]) => a - b)) texts[route] = text;
        for (let index = views.length - 1; index >= 0; index--) if (!views[index]) views.splice(index, 1);
        events.sort((a, b) => a.rank - b.rank);
    }
}

// One window with the File's shell loaded fresh for each view: the browser events that become findings, the requests
// and timeouts a settle waits for, and the calls a view or a step makes.
async function openViewer(cdp, servers, events, { newWindow, signal }) {
    const { targetId, sessionId, page: send } = await cdp.openPage({ newWindow });
    signal.addEventListener('abort', () => { cdp.abort(sessionId, signal.reason); cdp.send('Target.closeTarget', { targetId }).catch(() => {}); }, { once: true });
    const page = (method, params) => (signal.aborted ? Promise.reject(new Error(`${method}: ${signal.reason}`)) : send(method, params));
    const viewer = { targetId, phase: '', rank: 0 };
    const record = (kind, text) => {
        const message = String(text);
        if (/^Loading the image '.*' violates|^Fetch API cannot load|^Refused to connect/.test(message)) return;
        const connect = message.match(/^Connecting to '([^']+)' violates/);
        events.push({ phase: viewer.phase, rank: viewer.rank, kind, text: connect ? `fetch ${connect[1]} was blocked: hosted Files only reach origins declared in file.json` : message.replace(/\s+/g, ' ').trim().slice(0, 300) });
    };
    const requests = new Map();
    const mainWorlds = new Map();
    cdp.on('Runtime.executionContextCreated', sessionId, ({ context }) => { if (context.auxData?.isDefault) mainWorlds.set(context.auxData.frameId, context.id); });
    await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${trackTimeouts})()` });
    for (const domain of ['Page', 'Runtime', 'Network', 'Log']) await page(`${domain}.enable`);
    await page('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    cdp.on('Fetch.requestPaused', sessionId, ({ requestId, request }) => {
        const local = [servers.shellOrigin, servers.runtimeOrigin].some((origin) => request.url === origin || request.url.startsWith(`${origin}/`));
        (local || allowedRequest(request.url) ? page('Fetch.continueRequest', { requestId }) : page('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })).catch(() => {});
    });
    // Requests still loading hold a settle open: whatever they bring may still change the page.
    const loading = new Set();
    let lastLoadAt = 0;
    cdp.on('Network.requestWillBeSent', sessionId, ({ requestId, request, type }) => {
        requests.set(requestId, { url: request.url, type });
        if (type !== 'EventSource' && type !== 'WebSocket') loading.add(requestId);
    });
    cdp.on('Network.loadingFinished', sessionId, ({ requestId }) => { loading.delete(requestId); lastLoadAt = Date.now(); });
    cdp.on('Network.loadingFailed', sessionId, ({ requestId, blockedReason, canceled, errorText }) => {
        loading.delete(requestId);
        lastLoadAt = Date.now();
        const request = requests.get(requestId);
        if (!request || canceled) return;
        if (blockedReason) record('blocked', `${request.type ?? 'request'} ${request.url} (${blockedReason === 'csp' ? 'hosted Files security policy' : blockedReason})`);
        else record('failed', `${request.type ?? 'request'} ${request.url} (${errorText})`);
    });
    cdp.on('Network.responseReceived', sessionId, ({ response, type }) => { if (response.status >= 400 && !/\/_instinct\/(?!kit\/)/.test(response.url)) record('failed', `${type} ${response.url} (HTTP ${response.status})`); });
    cdp.on('Runtime.exceptionThrown', sessionId, ({ exceptionDetails }) => record('error', exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text));
    cdp.on('Runtime.consoleAPICalled', sessionId, ({ type, args }) => { if (type === 'error' || type === 'warning' || type === 'assert') record(type === 'warning' ? 'warning' : 'error', args.map((arg) => arg.value ?? arg.description?.split('\n')[0] ?? '').join(' ')); });
    cdp.on('Log.entryAdded', sessionId, ({ entry }) => { if ((entry.level === 'error' || entry.level === 'warning') && !entry.url?.includes('/_instinct/') && entry.source !== 'network') record(entry.level, entry.text); });
    const evaluate = (expression, contextId) => evaluateIn(page, expression, contextId);
    const until = async (expression, ms) => {
        const deadline = Date.now() + ms;
        for (;;) {
            const value = await evaluate(expression);
            if (value || Date.now() > deadline) return value;
            await sleep(25);
        }
    };
    // The File frame's document seen from the snapshot's own isolated world, with the change watcher settle reads.
    const worldFrames = new Map();
    const frameContext = async () => {
        const { frameTree } = await page('Page.getFrameTree');
        const child = frameTree.childFrames?.[0];
        if (!child) throw new Error('The File frame did not attach');
        const { executionContextId } = await page('Page.createIsolatedWorld', { frameId: child.frame.id, worldName: 'snapshot' });
        // A blinking caret would make two screenshots of an unchanged page differ.
        await page('Runtime.evaluate', { expression: `(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('*{caret-color:transparent!important}'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; })()`, contextId: executionContextId });
        worldFrames.set(executionContextId, child.frame.id);
        await evaluate(`(${watchChanges})()`, executionContextId);
        return executionContextId;
    };
    const setViewport = (width, height) => page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    // Waits until nothing is loading, no File timeout falls due before the horizon, no finite animation runs, and three
    // reads in a row, each after a drawn frame, see no change to the File's DOM, size, scrolling or frame. A page that never
    // stops changing is taken once its height has held for the horizon with nothing left to load, as the old fixed wait
    // did. Returns the live context: a step that replaces the File's document leaves the old world behind.
    const settle = async (context, { imageMs, capMs, horizonMs }) => {
        await evaluate(`Promise.race([Promise.all([document.fonts.ready, ...Array.from(document.images, (image) => { if (image.loading !== 'eager') image.loading = 'eager'; return image.complete ? null : image.decode().catch(() => {}); })]), new Promise((done) => setTimeout(done, ${imageMs}))]).then(() => true)`, context).catch(() => {});
        const cap = Date.now() + capMs, horizon = Date.now() + horizonMs;
        for (let last = -1, stableSince = Date.now(), calm = 0; ;) {
            const main = mainWorlds.get(worldFrames.get(context));
            const [timeouts, frame, height] = await Promise.all([main === undefined ? null : evaluate(`globalThis[Symbol.for('snapshot.timeouts')]()`, main).catch(() => null), evaluate('window.__snapshotChanges()', context).catch(() => null), evaluate('`${document.documentElement.scrollHeight} ${scrollY}`')]);
            if (!frame) context = await frameContext().catch(() => context);
            if (height !== last) stableSince = Date.now();
            const busy = !timeouts || !frame || Math.min(frame.quietMs, timeouts.quietMs, Date.now() - lastLoadAt) < 50 || frame.animating || frame.images > 0 || timeouts.remaining.some((ms) => ms <= horizon - Date.now()) || loading.size > 0 || height !== last;
            calm = busy ? 0 : calm + 1;
            if (calm === 3 || Date.now() > cap || Date.now() - stableSince >= horizonMs && !loading.size && frame && !frame.images) return context;
            last = height;
        }
    };
    // The hosted viewer covers the File with its error notice at the first uncaught error, whenever it comes, until a reload.
    let covered = false;
    const checkCover = async () => {
        if (covered || !await evaluate('window.__snapshot.diagnostics.length')) return;
        covered = true;
        record('error', 'The page threw an uncaught error, so the hosted viewer covers it with "This site reported an application error"');
    };
    const open = async (route, width) => {
        viewer.phase = `${width} ${route}`;
        await setViewport(width, screenHeightFor(width));
        await page('Emulation.setTouchEmulationEnabled', { enabled: width < 768, maxTouchPoints: width < 768 ? 5 : 1 });
        loading.clear();
        covered = false;
        await Promise.all([cdp.waitFor('Page.loadEventFired', sessionId), page('Page.navigate', { url: `${servers.shellOrigin}/shell.html?route=${encodeURIComponent(route)}` })]);
        const started = Date.now();
        let state = await until('(() => { const state = window.__snapshot; return state.ready || state.failed || state.diagnostics.length ? state : null; })()', 30000);
        if (state && !state.ready && !state.failed) {
            // An error before the first render leaves the File's root empty for good once its frame settles; a page that has
            // rendered, or does within the grace period, gets the rest of it to report ready.
            const grace = Date.now() + 1500;
            let frame = await frameContext();
            const empty = () => evaluate(`!document.getElementById('root')?.hasChildNodes()`, frame);
            if (await empty()) frame = await settle(frame, { imageMs: 1500, capMs: 1500, horizonMs: 1400 });
            state = await until('(() => { const state = window.__snapshot; return state.ready || state.failed ? state : null; })()', await empty() ? 0 : Math.max(0, grace - Date.now())) ?? state;
        }
        const readyMs = Date.now() - started;
        await checkCover();
        if (!state?.ready) {
            record('error', state?.failed ? 'The hosted runtime reported that this File could not load' : state?.diagnostics.length ? 'The File crashed before it finished rendering' : 'The File did not render within 30 seconds');
            return { context: null, readyMs };
        }
        const context = await settle(await frameContext(), { imageMs: 8000, capMs: 3000, horizonMs: 800 });
        await checkCover();
        return { context, readyMs };
    };
    return Object.assign(viewer, { page, evaluate, open, settle, setViewport, checkCover, setPhase: (value) => { viewer.phase = value; } });
}

// Runs in every frame before its own scripts and records when each timeout the File's bundle sets, and each interval's
// first tick, falls due: the one kind of pending change a quiet DOM cannot show. An interval's later ticks are ongoing
// motion, which the height check already bounds. The hosted runtime's own timers are not the File's and do not count.
function trackTimeouts() {
    const due = new Map();
    let fired = 0;
    const track = (schedule) => function (handler, delay, ...rest) {
        if (typeof handler !== 'function' || !/\/main\.js/.test(new Error().stack)) return schedule.call(window, handler, delay, ...rest);
        const id = schedule.call(window, function (...args) {
            if (due.delete(id)) fired = performance.now();
            return handler.apply(this, args);
        }, delay, ...rest);
        due.set(id, performance.now() + Math.max(0, Number(delay) || 0));
        return id;
    };
    window.setTimeout = track(window.setTimeout);
    window.setInterval = track(window.setInterval);
    // Timeouts and intervals share their ids, and either clear accepts anything that converts to one.
    const untrack = (clear) => function (id) {
        due.delete(Number(id));
        return clear.call(window, id);
    };
    window.clearTimeout = untrack(window.clearTimeout);
    window.clearInterval = untrack(window.clearInterval);
    Object.defineProperty(globalThis, Symbol.for('snapshot.timeouts'), { value: () => ({ remaining: [...due.values()].map((at) => at - performance.now()), quietMs: performance.now() - fired }) });
}

// Runs in the File frame's snapshot world. Each read waits for the next drawn frame and the tasks the page already
// queued, such as a render a timeout just scheduled, so a starved page cannot look quiet between the two. Animations,
// the costly part to read, are only looked at once the DOM has been quiet.
function watchChanges() {
    if (window.__snapshotChanges) return;
    let changed = performance.now();
    const touch = () => { changed = performance.now(); };
    new MutationObserver(touch).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    // A smooth scroll inside the File changes nothing else while it runs.
    document.addEventListener('scroll', touch, { capture: true, passive: true });
    const sizes = new ResizeObserver(touch);
    for (const element of [document.documentElement, document.body, document.getElementById('root')]) if (element) sizes.observe(element);
    const read = () => {
        const quietMs = performance.now() - changed;
        const images = [...document.images].filter((image) => !image.complete).length;
        return { quietMs, images, animating: quietMs >= 50 && document.getAnimations().some((animation) => animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime)) };
    };
    window.__snapshotChanges = () => new Promise((done) => {
        const late = setTimeout(() => done(read()), 100);
        requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close();
                clearTimeout(late);
                done(read());
            };
            channel.port2.postMessage(null);
        });
    });
}

// Composed images attach unless the last snapshot already attached the same pixels; without them, the first tiles do.
function orderAttachments(shot, widths, previous) {
    if (shot.images) {
        for (const image of shot.images) image.unchanged = previous[path.basename(image.file)] === image.hash;
        shot.attachOrder = shot.images.filter((image) => !image.unchanged).map((image) => image.file);
        return;
    }
    const order = [];
    shot.steps.filter((step) => step.file).forEach((step) => order.push(step.file));
    shot.views.filter((view) => view.width === widths[0]).forEach((view) => view.tiles.forEach((tile) => order.push(tile.file)));
    shot.views.filter((view) => view.width !== widths[0] && flagged(view.findings)).forEach((view) => view.tiles.forEach((tile) => order.push(tile.file)));
    shot.attachOrder = order;
}

function readPrevious(out) {
    try {
        return JSON.parse(readFileSync(path.join(out, 'attached.json'), 'utf8'));
    } catch {
        return {};
    }
}

async function evaluateIn(page, expression, contextId) {
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(`Snapshot script failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
}

// Runs in a blank tab: the first and last rows where two screenshots differ by more than antialiasing, or null. Pixels
// inside ignore, a field the step only took focus from, do not count.
function changedRows(beforeUrl, afterUrl, ignore) {
    const load = (url) => new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = url; });
    return Promise.all([load(beforeUrl), load(afterUrl)]).then(([before, after]) => {
        const width = Math.min(before.width, after.width), height = Math.min(before.height, after.height);
        const pixels = (image) => { const canvas = new OffscreenCanvas(width, height); const context = canvas.getContext('2d'); context.drawImage(image, 0, 0); return context.getImageData(0, 0, width, height).data; };
        const a = pixels(before), b = pixels(after);
        let top = -1, bottom = -1;
        for (let y = 0; y < height; y++) {
            for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
                if (ignore && x >= ignore.left && x < ignore.right && y >= ignore.top && y < ignore.bottom) continue;
                if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 48) { if (top === -1) top = y; bottom = y + 1; break; }
            }
        }
        return top === -1 ? null : { top, bottom };
    });
}

// Runs in a blank tab: the first and last pixel columns, across a view's tiles, that vary down their length; columns
// that stay one colour top to bottom are empty margin. Null when every column varies.
function contentSpan(urls) {
    const load = (url) => new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = url; });
    return Promise.all(urls.map(load)).then((images) => {
        const width = images[0].width;
        const varies = new Uint8Array(width);
        const first = new Int16Array(width * 3).fill(-1);
        for (const image of images) {
            const canvas = new OffscreenCanvas(width, image.height);
            const context = canvas.getContext('2d', { willReadFrequently: true });
            context.drawImage(image, 0, 0);
            const data = context.getImageData(0, 0, width, image.height).data;
            for (let x = 0; x < width; x++) {
                if (varies[x]) continue;
                if (first[x * 3] === -1) { first[x * 3] = data[x * 4]; first[x * 3 + 1] = data[x * 4 + 1]; first[x * 3 + 2] = data[x * 4 + 2]; }
                for (let y = 0, i = x * 4; y < image.height; y++, i += width * 4) {
                    if (Math.abs(data[i] - first[x * 3]) + Math.abs(data[i + 1] - first[x * 3 + 1]) + Math.abs(data[i + 2] - first[x * 3 + 2]) > 24) { varies[x] = 1; break; }
                }
            }
        }
        const left = varies.indexOf(1), right = varies.lastIndexOf(1) + 1;
        return left === -1 ? null : [left, right];
    });
}

// Draws the images compose.mjs plans in a fresh tab, from the saved tiles and step screenshots.
async function compose(cdp, shot, { widths, out }) {
    const views = shot.views.filter((view) => view.tiles.length);
    const steps = shot.steps.filter((step) => step.file);
    if (!views.length && !steps.length) return [];
    const { targetId, sessionId, page } = await cdp.openPage();
    await page('Page.enable');
    const dataUrl = (file) => `data:${types[path.extname(file)]};base64,${readFileSync(file).toString('base64')}`;
    const numbers = new Map(findingList(shot).flatMap((section) => section.items.filter((item) => item.number).map((item) => [item.key, item.number])));
    const images = [];
    const draw = async ({ name, width, height, body, caption }) => {
        const html = path.join(out, `${name}.html`);
        writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8"><style>${composeStyle}</style></head><body>${body}</body></html>`);
        await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await Promise.all([cdp.waitFor('Page.loadEventFired', sessionId), page('Page.navigate', { url: pathToFileURL(html).href })]);
        const file = path.join(out, `${name}.png`);
        const bytes = await screenshot(page, file, { clip: { x: 0, y: 0, width, height, scale: 1 } });
        rmSync(html);
        images.push({ file, caption, hash: createHash('sha256').update(bytes).digest('hex') });
    };
    const marksOf = (view) => [...new Map((view.findings?.marks ?? []).map((mark) => [numbers.get(`${view.route} ${mark.text}`), mark]).filter(([number]) => number)).entries()].map(([number, mark]) => ({ ...mark, number }));
    // A step whose screenshot matches the one before changed nothing visible; the sheet and the report name it instead of repeating it.
    await Promise.all([cdp.waitFor('Page.loadEventFired', sessionId), page('Page.navigate', { url: 'about:blank' })]);
    for (const step of steps) {
        if (!step.before) continue;
        const rows = await evaluateIn(page, `(${changedRows})(${JSON.stringify(dataUrl(step.before))}, ${JSON.stringify(dataUrl(step.file))}, ${JSON.stringify(step.blurred ?? null)})`);
        if (rows) step.changed = rows;
        else step.unchanged = true;
    }
    for (const view of views.filter((item) => item.width >= 768 && item.findings)) view.findings.extent = await evaluateIn(page, `(${contentSpan})(${JSON.stringify(view.tiles.map((tile) => dataUrl(tile.file)))})`);
    for (const image of planImages({ views, steps, widths, screenHeight: screenHeightFor(widths[0]), marksOf })) await draw(image);
    await cdp.send('Target.closeTarget', { targetId });
    return images;
}


async function runActions({ page, evaluate, open, settle, setViewport, checkCover, out, route, width, popups, deadline, signal, results, setPhase }, actions) {
    const screenHeight = screenHeightFor(width);
    let { context } = await open(route, width);
    if (!context) {
        results.push({ index: 0, label: 'actions', error: 'The File did not load, so the actions did not run' });
        return;
    }
    await setViewport(width, screenHeight);
    for (const [index, step] of actions.entries()) {
        const label = JSON.stringify(step);
        if (Date.now() > deadline - 5000) {
            results.push({ index: index + 1, label, skipped: true });
            continue;
        }
        setPhase(`step ${index + 1}`);
        const before = { ...(await evaluate('({ routes: window.__snapshot.routes.length, wakes: window.__snapshot.wakes.length, refusedWakes: window.__snapshot.refusedWakes.length, listEdits: window.__snapshot.listEdits.length, downloads: window.__snapshot.downloads.length })')), popups: popups.length, text: await evaluate(`document.querySelector('dialog[open]') ? null : document.getElementById('root')?.innerText ?? null`, context).catch(() => null) };
        const result = { index: index + 1, label, short: describeStep(step) };
        results.push(result);
        // The screen just before the action, after any scroll that brings its target into view, so the step's own change can be found.
        const shootBefore = async () => { result.before = path.join(out, `step-${index + 1}-before.png`); await screenshot(page, result.before, { captureBeyondViewport: false }); };
        try {
            const target = step.click ?? step.scroll ?? step.type?.into;
            if (target === undefined || 'scroll' in step) await shootBefore();
            if ('wait' in step) await sleep(Math.min(10000, step.wait), undefined, { signal });
            if ('route' in step) await evaluate(`window.__snapshotRoute(${JSON.stringify(step.route)})`);
            if ('key' in step) await pressKey(page, step.key);
            if (target !== undefined) {
                const find = async () => {
                    const found = await evaluate(`(${locate})(${JSON.stringify({ target, field: Boolean(step.type) })})`, context);
                    if (found.error) throw new Error(`${found.error}${found.options.length ? `. Candidates: ${found.options.map((option) => JSON.stringify(option)).join(', ')}` : ''}`);
                    return found;
                };
                let found = await find();
                result.target = found.label;
                const scrollY = Math.max(0, Math.round(found.y + found.height / 2 - screenHeight / 2));
                await evaluate(`scrollTo(0, ${scrollY}); new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(scrollY))))`);
                // An open dialog follows the visible area, so after the scroll its controls are measured again.
                if (await evaluate('window.__snapshot.modal')) found = await find();
                const viewportY = await evaluate('scrollY');
                // A click takes focus from the field that had it. Its focus ring going away is not the click's doing.
                if (step.click !== undefined) result.blurred = await evaluate(`(() => { const field = document.activeElement; const target = window.__snapshotTarget; if (!field?.matches('input,textarea,select,[contenteditable]') || field.contains(target) || target.contains(field)) return null; window.__snapshotBlurred = { field, value: field.value ?? field.innerText }; const box = field.getBoundingClientRect(); return { left: box.left - 4, top: box.top - 4 - ${viewportY}, right: box.right + 4, bottom: box.bottom + 4 - ${viewportY} }; })()`, context);
                if (!('scroll' in step)) await shootBefore();
                const x = found.x + found.width / 2;
                const y = found.y + found.height / 2 - viewportY;
                if (step.click !== undefined || step.type) {
                    if (y < 0 || y > screenHeight) throw new Error(`${found.label} is ${Math.round(found.y)}px down a frame the page can only scroll to ${Math.round(viewportY + screenHeight)}px of, so it cannot be reached`);
                    const hit = await evaluate(`(() => { const hit = document.elementFromPoint(${x}, ${found.y + found.height / 2}); const target = window.__snapshotTarget; return !hit ? 'nothing' : target === hit || target.contains(hit) || hit.contains(target) ? '' : hit.tagName.toLowerCase() + (hit.className && typeof hit.className === 'string' ? '.' + hit.className.trim().split(/\\s+/)[0] : ''); })()`, context);
                    // A covering element may be the control's own hit area, so the click goes ahead and the report names what it landed on.
                    if (hit) result.landed = hit;
                    result.point = { x: Math.round(x), y: Math.round(y) };
                    await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
                    await page('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
                    await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
                }
                if (step.type) {
                    await evaluate(`(() => { const field = document.activeElement; if (field && 'select' in field) field.select(); return true; })()`, context);
                    await page('Input.insertText', { text: step.type.text });
                }
            }
            context = await settle(context, { imageMs: 2000, capMs: 1200, horizonMs: 1000 });
            await checkCover();
            result.file = path.join(out, `step-${index + 1}.png`);
            await screenshot(page, result.file, { captureBeyondViewport: false });
            const state = await evaluate('({ routes: window.__snapshot.routes, wakes: window.__snapshot.wakes, refusedWakes: window.__snapshot.refusedWakes, listEdits: window.__snapshot.listEdits, downloads: window.__snapshot.downloads, modal: window.__snapshot.modal })');
            result.route = state.routes.slice(before.routes).at(-1);
            result.wakes = state.wakes.slice(before.wakes);
            result.refusedWakes = state.refusedWakes.slice(before.refusedWakes);
            result.listEdits = state.listEdits.slice(before.listEdits).map((op) => `${op.op} ${op.id}`);
            result.downloads = state.downloads.slice(before.downloads);
            result.modal = state.modal;
            Object.assign(result, await evaluate(`(${revealed})(${JSON.stringify(before.text)})`, context));
            result.popups = popups.slice(before.popups);
            if (result.blurred && await evaluate('(({ field, value } = {}) => !field || (field.value ?? field.innerText) !== value)(window.__snapshotBlurred)', context)) delete result.blurred;
            result.done = true;
        } catch (error) {
            result.error = error.message;
        }
    }
}

function describeStep(step) {
    const target = (value) => (value && typeof value === 'object' ? `${value.text !== undefined ? JSON.stringify(value.text) : value.selector}${value.nth ? ` #${value.nth}` : ''}` : JSON.stringify(value));
    if ('click' in step) return `click ${target(step.click)}`;
    if ('type' in step) return `type ${JSON.stringify(step.type.text)} into ${target(step.type.into)}`;
    if ('scroll' in step) return `scroll to ${target(step.scroll)}`;
    if ('key' in step) return `key ${step.key}`;
    if ('route' in step) return `route ${step.route}`;
    return `wait ${step.wait}ms`;
}

// Runs inside the File frame after a step: the open dialog's text, or the lines the step added to the page, so facts shown only after an interaction can be checked too.
function revealed(before) {
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (dialog) {
        const below = Math.max(0, ...[dialog, ...dialog.querySelectorAll('*')].filter((element) => element === dialog || ['auto', 'scroll'].includes(getComputedStyle(element).overflowY)).map((element) => element.scrollHeight - element.clientHeight - element.scrollTop));
        return { shows: dialog.innerText.trim(), dialogBelow: Math.round(below) };
    }
    const root = document.getElementById('root');
    if (before === null || !root) return {};
    const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);
    const now = lines(root.innerText), then = lines(before);
    const nowSet = new Set(now), thenSet = new Set(then);
    return { shows: now.filter((line) => !thenSet.has(line)).join('\n'), gone: then.filter((line) => !nowSet.has(line)).join('\n') };
}

async function pressKey(page, name) {
    const [code, text] = keys[name];
    const key = name === 'Space' ? ' ' : name;
    await page('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: name, windowsVirtualKeyCode: code, text });
    await page('Input.dispatchKeyEvent', { type: 'keyUp', key, code: name, windowsVirtualKeyCode: code });
}

// Runs inside the File frame. Elements are matched by visible text, label or placeholder unless a selector is given.
function locate({ target, field }) {
    const normalize = (value) => (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    const shown = (element) => { const style = getComputedStyle(element); const bounds = element.getBoundingClientRect(); return element.checkVisibility() && style.visibility !== 'hidden' && style.display !== 'none' && bounds.width > 0 && bounds.height > 0; };
    const rawName = (element) => element.innerText || element.getAttribute('aria-label') || element.getAttribute('placeholder') || element.labels?.[0]?.innerText || element.getAttribute('title') || element.getAttribute('alt') || element.value || element.getAttribute('name') || '';
    const name = (element) => normalize(rawName(element));
    const kinds = { A: 'link', BUTTON: 'button', SUMMARY: 'toggle', SELECT: 'dropdown', TEXTAREA: 'field', IMG: 'image', LABEL: 'label', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading' };
    const inputKinds = { checkbox: 'checkbox', radio: 'radio button', submit: 'button', button: 'button', reset: 'button', range: 'slider' };
    const kind = (element) => element.getAttribute('role') ?? (element.tagName === 'INPUT' ? inputKinds[element.type] ?? 'field' : kinds[element.tagName] ?? 'text');
    const selector = typeof target === 'object' ? target.selector : undefined;
    const text = typeof target === 'object' ? target.text : target;
    const nth = (typeof target === 'object' && target.nth ? target.nth : 1) - 1;
    // An open modal dialog makes the page behind it inert, so only the dialog is searched.
    const scope = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document;
    const controls = 'a,button,summary,label,select,input,textarea,[role=button],[role=tab],[role=link],[role=option],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[tabindex]';
    const pool = [...scope.querySelectorAll(field ? 'input:not([type=hidden]),textarea,select,[contenteditable=true]' : `${controls},h1,h2,h3,h4,p,li,td,th,img`)].filter(shown);
    const want = normalize(text);
    // A control and a heading or paragraph with the same words, such as a Search field under a Search heading, mean the
    // control, so controls come first and nth counts in that order.
    const controlsFirst = (elements) => [...elements.filter((element) => element.matches(controls)), ...elements.filter((element) => !element.matches(controls))];
    let candidates;
    if (selector) candidates = [...scope.querySelectorAll(selector)].filter(shown);
    else {
        const exact = pool.filter((element) => name(element) === want);
        candidates = controlsFirst(exact.length ? exact : pool.filter((element) => name(element).includes(want)));
        if (!candidates.length && !field) candidates = [...scope.querySelectorAll('*')].filter((element) => [...element.childNodes].some((node) => node.nodeType === 3 && normalize(node.textContent).includes(want)) && shown(element));
    }
    // A carousel or card that contains the match is not the match.
    candidates = candidates.filter((element) => !candidates.some((other) => other !== element && element.contains(other)));
    const element = candidates[nth];
    if (!element) return { error: `Nothing visible matches ${JSON.stringify(selector ?? text)}${nth ? ` (match ${nth + 1})` : ''}`, options: [...new Set(pool.filter((item) => item.matches('a,button,summary,input,select,textarea,[role=button],[role=tab]')).map(name).filter(Boolean))].slice(0, 15) };
    // Aim at the matched text itself, so a cell or slide inside a side-scrolling row is brought into view and clicked.
    let aim = element;
    if (!selector) {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (normalize(node.textContent).includes(want) && shown(node.parentElement)) { aim = node.parentElement; break; }
    }
    aim.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
    window.__snapshotTarget = element;
    const bounds = aim.getBoundingClientRect();
    return { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height, label: `${kind(element)} "${rawName(element).replace(/\s+/g, ' ').trim().slice(0, 50)}"` };
}

// A path with an extension, other than /index.html, is one of the File's own files rather than a route, as the hosted
// runtime's fileLink (page-kit/runtime.js) treats it.
function pageLinks() {
    const anchors = [...document.querySelectorAll('a[href]')];
    const file = (href) => { const pathname = href.split(/[?#]/)[0]; return /\.[A-Za-z0-9]+$/.test(pathname) && pathname !== '/index.html'; };
    const internal = [...new Set(anchors.map((anchor) => anchor.getAttribute('href')).filter((href) => href.startsWith('/') && !href.startsWith('//') && !file(href)).map((href) => href.split('#')[0] || '/'))];
    const external = [...new Set(anchors.map((anchor) => anchor.href).filter((href) => /^https?:/.test(href) && !href.startsWith(location.origin)))];
    return { internal, external, text: document.getElementById('root').innerText };
}

// Runs inside the File frame at one width. Each list holds short, human-readable findings.
function audit({ width, screenHeight, full, palette, calendar, today }) {
    const root = document.getElementById('root');
    const pageWidth = document.documentElement.clientWidth;
    const flat = (value) => value.replace(/\s+/g, ' ').trim();
    const short = (value, length = 50) => { const text = flat(value); return text.length > length ? `${text.slice(0, length - 1)}…` : text; };
    // Only HTML elements have innerText; SVG and MathML are read through their text.
    const textOf = (element) => element.innerText ?? element.textContent;
    const label = (element) => {
        const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((name) => `.${name}`).join('') : '';
        // An SVG's text is its labels run together, so its own name reads better.
        const named = element instanceof SVGSVGElement ? element.getAttribute('aria-label') || textOf(element) : textOf(element) || element.getAttribute('aria-label') || element.getAttribute('alt');
        const text = short(named || '');
        return `${element.tagName.toLowerCase()}${classes}${text ? ` "${text}"` : ''}`;
    };
    const textNodes = (element) => [...element.childNodes].filter((node) => node.nodeType === 3 && node.textContent.trim());
    const range = document.createRange();
    const rangeRects = (node, start = 0, end = node.textContent.length) => { range.setStart(node, start); range.setEnd(node, end); return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0).map(({ left, top, right, bottom, width, height }) => ({ left, top, right, bottom, width, height })); };
    const oneLine = (rects) => rects.every((rect) => Math.abs(rect.top - rects[0].top) <= rects[0].height / 2);
    const union = (rects) => { const left = Math.min(...rects.map((rect) => rect.left)), top = Math.min(...rects.map((rect) => rect.top)), right = Math.max(...rects.map((rect) => rect.right)), bottom = Math.max(...rects.map((rect) => rect.bottom)); return { left, top, right, bottom, width: right - left, height: bottom - top }; };
    const upTo = (element, test) => { for (let node = element; node && node !== root; node = node.parentElement) if (test(node, getComputedStyle(node))) return true; return false; };
    // A box squeezed to nothing still paints its text, one letter per line, but a clipping box collapsed to 1px or less,
    // such as a closed accordion or a table caption kept for screen readers, hides everything in it. A box scaled to
    // nothing paints no text at all. A box wholly off the page, such as a skip link or a closed drawer, is placed there
    // on purpose.
    const clips = (element) => { const style = getComputedStyle(element); return style.overflow !== 'visible' || style.clipPath !== 'none' || style.clip !== 'auto'; };
    const collapsed = new Map();
    const clippedAway = (element) => {
        if (!element || element === root) return false;
        if (!collapsed.has(element)) { const bounds = element.getBoundingClientRect(); collapsed.set(element, ((bounds.width <= 1 || bounds.height <= 1) && clips(element)) || clippedAway(element.parentElement)); }
        return collapsed.get(element);
    };
    const painted = (element) => {
        if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || clippedAway(element)) return false;
        const bounds = element.getBoundingClientRect();
        return (bounds.width > 1 && bounds.height > 1) || textNodes(element).some((node) => rangeRects(node).length);
    };
    // Layout checks look at what is on the page now; content checks also read what a side-scrolling row holds out of view.
    const rendered = [...root.querySelectorAll('*')].filter(painted);
    const present = new Set(rendered);
    const elements = rendered.filter((element) => { const bounds = element.getBoundingClientRect(); return bounds.right > 0 && bounds.left < pageWidth; });
    const textual = elements.filter((element) => textNodes(element).length);
    // Each text node's line boxes, measured once: nothing below scrolls or changes the layout.
    const nodeLines = new Map(textual.flatMap((element) => textNodes(element).map((node) => [node, rangeRects(node)])));
    const lineBoxes = new Map(textual.map((element) => [element, textNodes(element).flatMap((node) => nodeLines.get(node))]));
    const findings = { overflow: [], clipped: [], overlap: [], wraps: [], images: [], contrast: [], targets: [], bidi: [], frame: [], text: [], content: [], scrollers: [], marks: [], busy: [] };
    // Each finding about an element keeps its place on the page, so the composed images can mark it. One on a card
    // scrolled aside in a row marks the row, the part of the page that holds it.
    const shown = (element) => {
        const bounds = element.getBoundingClientRect();
        if (bounds.right > 0 && bounds.left < pageWidth) return bounds;
        for (let node = element.parentElement; node && node !== root; node = node.parentElement) if (getComputedStyle(node).overflowX !== 'visible') return node.getBoundingClientRect();
        return bounds;
    };
    const add = (kind, element, text, bounds = shown(element)) => { findings[kind].push(text); findings.marks.push({ text, x: Math.round(bounds.left + scrollX), y: Math.round(bounds.top + scrollY), width: Math.round(bounds.width), height: Math.round(bounds.height) }); };
    const contained = (element) => upTo(element.parentElement, (node, style) => style.overflowX !== 'visible');
    const overflowing = new Set();
    for (const element of elements) {
        const bounds = element.getBoundingClientRect();
        const right = bounds.right - pageWidth, left = -bounds.left;
        if (Math.max(right, left) <= 1 || contained(element)) continue;
        overflowing.add(element);
        if (overflowing.has(element.parentElement)) continue;
        add('overflow', element, `${label(element)} runs ${Math.round(Math.max(right, left))}px past the ${right > left ? 'right' : 'left'} edge; the hosted frame cuts it off`);
    }
    // The stretches of the page holding a line of text or a picture; composed columns end between them.
    const spans = [];
    for (const element of elements) if (element.matches('img,svg,canvas,video')) { const bounds = element.getBoundingClientRect(); spans.push([bounds.top + scrollY, bounds.bottom + scrollY]); }
    for (const lines of lineBoxes.values()) for (const rect of lines) spans.push([rect.top + scrollY, rect.bottom + scrollY]);
    for (const [top, bottom] of spans.sort((a, b) => a[0] - b[0])) {
        const last = findings.busy.at(-1);
        if (last && top <= last[1] + 2) last[1] = Math.max(last[1], Math.ceil(bottom));
        else findings.busy.push([Math.floor(top), Math.ceil(bottom)]);
    }
    for (const element of elements) {
        if (!['auto', 'scroll'].includes(getComputedStyle(element).overflowX) || element.scrollWidth <= element.clientWidth + 1) continue;
        const items = element.children.length === 1 && element.children[0].tagName !== 'TABLE' ? [...element.children[0].children] : [...element.children];
        const box = element.getBoundingClientRect();
        const inView = items.filter((item) => { const bounds = item.getBoundingClientRect(); return bounds.left >= box.left - 1 && bounds.right <= box.right + 1; }).length;
        const name = element.getAttribute('aria-label') ? `${element.tagName.toLowerCase()} "${short(element.getAttribute('aria-label'))}"` : label(element);
        findings.scrollers.push(items.length > 1 ? `${name} shows ${inView} of ${items.length} items` : `${name} shows ${element.clientWidth} of its ${element.scrollWidth}px width`);
    }
    for (const element of textual) {
        const style = getComputedStyle(element);
        const hides = (value) => value === 'hidden' || value === 'clip';
        if (!(hides(style.overflowX) && element.scrollWidth > element.clientWidth + 1) && !(hides(style.overflowY) && element.scrollHeight > element.clientHeight + 1)) continue;
        const clamp = style.webkitLineClamp && style.webkitLineClamp !== 'none' ? style.webkitLineClamp : '';
        add('clipped', element, `${label(element)} is ${style.textOverflow === 'ellipsis' ? 'cut off with an ellipsis' : clamp ? `cut to ${clamp} lines` : 'clipped by its box'}`);
    }
    // An SVG clips what it draws at its own box, so a label placed past the viewBox loses its ends. Glyph boxes run a little
    // past the ink, so a label counts as cut once a quarter of a line height (more above and below) is outside.
    for (const text of elements.filter((element) => element.matches('svg text'))) {
        const svg = text.ownerSVGElement;
        if (text.closest('defs,clipPath,mask,symbol,marker,pattern,[clip-path]') || getComputedStyle(svg).overflow === 'visible') continue;
        const box = svg.getBoundingClientRect(), bounds = text.getBoundingClientRect();
        const across = Math.max(2, bounds.height * 0.25), upright = Math.max(2, bounds.height * 0.4);
        const sides = [bounds.left < box.left - across && 'left', bounds.right > box.right + across && 'right', bounds.top < box.top - upright && 'top', bounds.bottom > box.bottom + upright && 'bottom'].filter(Boolean);
        if (sides.length) add('clipped', text, `svg text "${short(text.textContent, 40)}" runs past the ${sides.join(' and ')} edge of its SVG, so it is cut off`);
    }
    // Text is compared line box by line box, since the box around an inline element that wraps covers its neighbours on both
    // lines. Boxes sorted by their top only meet the boxes after them that start above their bottom.
    const textBoxes = textual.slice(0, 1500).flatMap((element, order) => { const lines = lineBoxes.get(element); return lines.length ? [{ element, order, lines, box: union(lines) }] : []; }).sort((a, b) => a.box.top - b.box.top);
    // Boxes that share 2px or less on either side only touch.
    const intersection = (x, y) => { const width = Math.min(x.right, y.right) - Math.max(x.left, y.left), height = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top); return width > 2 && height > 2 ? width * height : 0; };
    for (let i = 0; i < textBoxes.length && findings.overlap.length < 12; i++) {
        for (let j = i + 1; j < textBoxes.length && textBoxes[j].box.top < textBoxes[i].box.bottom - 2; j++) {
            const [a, b] = [textBoxes[i], textBoxes[j]].sort((x, y) => x.order - y.order);
            if (!intersection(a.box, b.box) || a.element.contains(b.element) || b.element.contains(a.element)) continue;
            if (a.lines.some((line) => b.lines.some((other) => intersection(line, other) > 0.25 * Math.min(line.width * line.height, other.width * other.height)))) add('overlap', a.element, `${label(a.element)} overlaps ${label(b.element)}`);
        }
    }
    // Each word's line boxes: a word on two lines was broken inside it, and a text whose every word sits on its own line is
    // squeezed into a column too narrow for it. Breaks at hyphens, in long tokens such as URLs, and in scripts that may
    // break between any two letters are how wrapping should work, so only plain words up to 20 letters count. Chrome breaks
    // inside a word only where the style allows it, so most text needs no word-by-word measuring. One word per line counts
    // only in a column under half the page wide: long words at full width, and table headings, fact labels and chart
    // labels over narrow columns, wrap that way on purpose.
    const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
    const turned = (element) => upTo(element, (node, style) => style.transform !== 'none');
    for (const element of textual) {
        if (element instanceof SVGElement || lineBoxes.get(element).length < 2) continue;
        const style = getComputedStyle(element);
        if (!style.writingMode.startsWith('horizontal')) continue;
        const breaksWords = (/anywhere|break-word/.test(style.overflowWrap) || /break-all|break-word/.test(style.wordBreak) || style.lineBreak === 'anywhere') && style.hyphens !== 'auto';
        const keepsBreaks = ['pre', 'pre-wrap', 'pre-line', 'break-spaces'].includes(style.whiteSpace);
        const narrow = element.getBoundingClientRect().width < pageWidth / 2 && !element.closest('th,td,dt,.file-chart');
        let broken = null, squeezed = false;
        for (const node of textNodes(element)) {
            const lineCount = nodeLines.get(node).length;
            if (lineCount < 2) continue;
            const tokens = [...node.textContent.matchAll(/\S+/g)];
            const squeezable = narrow && tokens.length >= 3 && lineCount >= tokens.length && !(keepsBreaks && node.textContent.trim().includes('\n'));
            if (!squeezable && !breaksWords) continue;
            const lines = [];
            for (const token of tokens) {
                const rects = rangeRects(node, token.index, token.index + token[0].length);
                if (!rects.length) continue;
                if (!lines.length || Math.abs(rects[0].top - lines.at(-1)) > rects[0].height / 2) lines.push(rects[0].top);
                if (broken || !breaksWords || oneLine(rects)) continue;
                const lead = token[0].search(/\p{L}/u);
                const core = lead < 0 ? '' : token[0].slice(lead).replace(/[^\p{L}\p{M}][\s\S]*$/u, '');
                if (!/^[\p{L}\p{M}]{2,20}$/u.test(core) || unspaced.test(core)) continue;
                if (!oneLine(rangeRects(node, token.index + lead, token.index + lead + core.length))) broken = core;
            }
            if (squeezable && lines.length === tokens.length) squeezed = true;
        }
        if ((!broken && !squeezed) || turned(element)) continue;
        add('wraps', element, broken ? `${label(element)} breaks "${broken}" in the middle of the word` : `${label(element)} wraps one word per line`, union(lineBoxes.get(element)));
    }
    // In Hebrew text the bidi algorithm lays out a number run written with signs, currency marks, separators or spaces by
    // its own rules, so the characters' order on screen is compared with the order they were written in. A run after a
    // letter, such as a Hebrew prefix joined with a hyphen, is part of that word. After Arabic-script letters digits are
    // Arabic numbers, whose signs sit on the left by design. Kit charts render their values from props, so isolating them
    // is the kit's job.
    const numberRun = /(?<![\p{L}\p{N}\p{Sc}#~+\-−±.,:])(?:[\p{Sc}#~+\-−±] ?)?\d+(?:[.,:]\d+)*[%°]*(?:(?: ?[-−–—/×~+] ?| )(?:[\p{Sc}#~+\-−±] ?)?\d+(?:[.,:]\d+)*[%°]*)*[+~]?/gu;
    // The order of a run on one line does not change with the width, so it is read once.
    if (full && /\p{Script=Hebrew}/u.test(root.textContent)) for (const element of textual) {
        if (getComputedStyle(element).direction !== 'rtl' || /\p{Script=Arabic}/u.test(element.textContent) || element.closest('svg, .file-chart')) continue;
        // React writes {low}–{high} as three text nodes side by side, so runs are matched across adjacent text nodes.
        const stretches = [];
        for (let node = element.firstChild, stretch = null; node; node = node.nextSibling) {
            if (node.nodeType !== 3) { stretch = null; continue; }
            if (!stretch) stretches.push(stretch = []);
            stretch.push(node);
        }
        for (const stretch of stretches) {
            const rectAt = (offset) => {
                for (const node of stretch) {
                    if (offset < node.textContent.length) return rangeRects(node, offset, offset + 1)[0];
                    offset -= node.textContent.length;
                }
            };
            for (const match of stretch.map((node) => node.textContent).join('').matchAll(numberRun)) {
                const run = match[0];
                if (!/\D/.test(run.replace(/[.,:]/g, ''))) continue;
                const characters = [...run].map((character, index) => ({ character, rect: rectAt(match.index + index) })).filter((item) => item.rect);
                const glyphs = characters.filter((item) => item.character !== ' ');
                const written = run.replace(/ /g, '');
                if (glyphs.length !== written.length || !oneLine(glyphs.map((item) => item.rect))) continue;
                const seen = characters.sort((a, b) => a.rect.left - b.rect.left).map((item) => item.character).join('').trim();
                if (seen.replace(/ /g, '') !== written) add('bidi', element, `${label(element)} shows "${run}" as "${seen}"; wrap it in <bdi> or write it in words`);
            }
        }
    }
    // The build names each bundled image by a hash of its bytes, so two photos with one URL are the same picture whatever
    // files they were imported from. Thumbnails beside their enlarged photo are a gallery, and a comparison table's column
    // heads repeat the options' photos on purpose, as a pick's card does above the row or grid of every option, so photos
    // are compared within the browsing rows and grids and, apart, within the rest of the page. Cards scrolled aside in a
    // row count, since a phone shows one card of a carousel at a time.
    const parallel = 'table, .file-compare';
    // A URL may hold a % that starts no escape, or a Latin-1 escape such as %FC; that file name is shown as written.
    const decoded = (segment) => { try { return decodeURIComponent(segment); } catch { return segment; } };
    const imageName = (image) => `image "${short(image.alt || decoded((image.currentSrc || image.src).split('/').pop().split('?')[0]) || 'with no source', 40)}"`;
    if (full) {
        const pictures = new Map(), repeated = new Set();
        for (const image of rendered.filter((element) => element.tagName === 'IMG')) {
            const bounds = image.getBoundingClientRect();
            if (bounds.width < 120 || bounds.height < 120 || image.closest(parallel)) continue;
            const key = `${Boolean(image.closest('.file-product-grid, .file-product-carousel'))} ${image.currentSrc || image.src}`;
            const name = imageName(image), first = pictures.get(key);
            if (first === undefined) pictures.set(key, name);
            else if (!repeated.has(key)) { repeated.add(key); add('images', image, first === name ? `${name} appears more than once` : `${name} is the same picture as ${first}`); }
        }
    }
    for (const image of elements.filter((element) => element.tagName === 'IMG')) {
        const bounds = image.getBoundingClientRect();
        const source = image.currentSrc || image.src;
        const name = imageName(image);
        if (!image.complete || image.naturalWidth === 0) { add('images', image, `${name} did not load`); continue; }
        const style = getComputedStyle(image);
        // A vector image draws sharp at any size, so only bitmaps can be stretched or oversized.
        const vector = /\.svg(\?|#|$)|^data:image\/svg/i.test(source);
        const density = image.naturalWidth / bounds.width;
        if (!vector && density < 1) add('images', image, `${name} is ${image.naturalWidth}px wide but shown at ${Math.round(bounds.width)}px, so it is stretched and blurry`);
        const boxRatio = bounds.width / bounds.height, imageRatio = image.naturalWidth / image.naturalHeight;
        const kept = Math.min(boxRatio, imageRatio) / Math.max(boxRatio, imageRatio);
        if (style.objectFit === 'cover' && kept < 0.6) add('images', image, `${name} shows only ${Math.round(kept * 100)}% of the photo (${boxRatio > imageRatio ? 'top and bottom' : 'sides'} cropped, object-position ${style.objectPosition}); check the subject is still in frame`);
        if (style.objectFit === 'fill' && kept < 0.95) add('images', image, `${name} is stretched to a different shape (${Math.round(kept * 100)}% ratio match)`);
        if (bounds.height > screenHeight * 0.9) add('images', image, `${name} is ${Math.round(bounds.height)}px tall, taller than a ${screenHeight}px screen`);
        if (!vector && image.naturalWidth > Math.max(2400, bounds.width * 4)) add('images', image, `${name} is ${image.naturalWidth}×${image.naturalHeight} for a ${Math.round(bounds.width)}px slot; resize it to keep the page light`);
    }
    // A control is big enough when a 24px square centred on it lands on it everywhere: its own box holds the square, or
    // the wider hit area kit controls draw around themselves catches it. Only points the screen and every scrolling or
    // clipping box around the control show can be hit, so points on a card scrolled aside in a row are not probed.
    const view = (element) => {
        const area = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
            const box = node.getBoundingClientRect();
            Object.assign(area, { left: Math.max(area.left, box.left), top: Math.max(area.top, box.top), right: Math.min(area.right, box.right), bottom: Math.min(area.bottom, box.bottom) });
        }
        return area;
    };
    const reaches = (element, x, y) => { const hit = document.elementFromPoint(x, y); return Boolean(hit) && (hit === element || element.contains(hit)); };
    if (width < 768) {
        for (const element of elements) {
            if (!element.matches('a[href],button,[role=button],[role=tab],[role=checkbox],[role=switch],input:not([type=hidden]),select,summary')) continue;
            const bounds = element.getBoundingClientRect();
            if (bounds.width >= 24 && bounds.height >= 24) continue;
            const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
            const missed = [[x - 11, y], [x + 11, y], [x, y - 11], [x, y + 11]].filter(([px, py]) => !reaches(element, px, py));
            const area = missed.length && view(element);
            if (missed.every(([px, py]) => px < area.left || px >= area.right || py < area.top || py >= area.bottom)) continue;
            // A link inside a sentence is exempt from the minimum, as in WCAG's inline exception.
            const inSentence = element.tagName === 'A' && getComputedStyle(element).display === 'inline' && [...element.parentElement.childNodes].some((node) => node !== element && (node.nodeType === 3 ? node.textContent.trim() : node.nodeType === 1 && !node.matches('a,button') && textOf(node).trim()));
            if (!inSentence) add('targets', element, `${label(element)} is ${Math.round(bounds.width)}×${Math.round(bounds.height)}px, under the 24px minimum tap target`);
        }
    }
    if (full) {
        const parse = (value) => { const match = value.match(/^rgba?\(([^)]+)\)$/); if (!match) return null; const [r, g, b, a = 1] = match[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
        const page = parse(getComputedStyle(document.body).backgroundColor);
        const base = page && page.a === 1 ? page : { r: 255, g: 255, b: 255, a: 1 };
        const blend = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
        const luminance = ({ r, g, b }) => [r, g, b].map((channel) => { const value = channel / 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
        const hex = ({ r, g, b }) => `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
        const seen = new Set();
        // The backdrop is whatever paints under the text's centre: its own box, its ancestors, or a block or picture laid
        // under it. A picture or gradient there has no single colour to measure against.
        const backdrop = (element) => {
            const box = element.getBoundingClientRect();
            const stack = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            const from = stack.indexOf(element);
            const layers = [];
            const ancestors = [];
            for (let node = element; node && node !== document.documentElement; node = node.parentElement) ancestors.push(node);
            // Text that takes no pointer events is missing from the stack; its ancestors are what paints under it then.
            for (const node of from === -1 ? ancestors : stack.slice(from)) {
                if (node !== element && node.matches('img,video,canvas,picture,svg')) return null;
                const nodeStyle = getComputedStyle(node);
                const background = parse(nodeStyle.backgroundColor);
                if (nodeStyle.backgroundImage !== 'none' || background === null) return null;
                if (background.a > 0) layers.push(background);
                if (background.a === 1) break;
            }
            return layers.reverse().reduce((under, layer) => blend(layer, under), base);
        };
        // A pair of the design system's own colours is the design system's choice; disabled controls are exempt.
        for (const element of textual) {
            if (element.closest(':disabled, [aria-disabled="true"]')) continue;
            const style = getComputedStyle(element);
            const color = parse(style.color);
            const background = color && backdrop(element);
            if (!background) continue;
            const foreground = blend(color, background);
            if (palette.includes(hex(foreground)) && palette.includes(hex(background))) continue;
            const [light, dark] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
            const ratio = (light + 0.05) / (dark + 0.05);
            const size = parseFloat(style.fontSize), weight = Number(style.fontWeight);
            const needed = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
            const key = `${hex(foreground)}/${hex(background)}`;
            if (ratio < needed && !seen.has(key)) { seen.add(key); add('contrast', element, `${label(element)}: ${ratio.toFixed(1)}:1, ${hex(foreground)} on ${hex(background)} (needs ${needed}:1)`); }
        }
        // Sticky works inside a scrolling box such as a side-scrolling table; only sticking to the page cannot happen.
        const scrolls = (element) => upTo(element.parentElement, (node, style) => /auto|scroll/.test(style.overflowX + style.overflowY));
        for (const element of elements) {
            const style = getComputedStyle(element);
            if (style.position === 'fixed' && !element.closest('dialog')) add('frame', element, `${label(element)} is position: fixed; the hosted frame is as tall as the page, so it stays at ${element.getBoundingClientRect().top < innerHeight / 2 ? 'the top of the page' : 'the end of the page'} instead of on screen`);
            if (style.position === 'sticky' && !element.closest('dialog') && !scrolls(element)) add('frame', element, `${label(element)} is position: sticky; the hosted frame never scrolls, so it will not stick`);
            const bounds = element.getBoundingClientRect();
            if (innerHeight > screenHeight * 1.3 && Math.abs(bounds.height - innerHeight) < 2 && root.getBoundingClientRect().bottom - bounds.bottom > 50) add('frame', element, `${label(element)} is sized to the viewport; in the hosted frame the viewport is the whole page (${innerHeight}px)`);
        }
        // The text a reader sees, block by block: each block element's own words and those of the inline elements in it,
        // and an SVG label's words. Prose leaves out code, which may show escapes, identifiers and templates on purpose.
        // Text hidden from screen readers often repeats what is beside it, such as a photo slot's title, so it is not
        // counted as a sentence written twice.
        const code = 'code,pre,kbd,samp,textarea';
        const displays = new Map();
        const display = (element) => { if (!displays.has(element)) displays.set(element, getComputedStyle(element).display); return displays.get(element); };
        const inline = (element) => display(element).startsWith('inline') || display(element) === 'contents';
        const flatText = (element, prose) => [...element.childNodes].map((node) => {
            if (node.nodeType === 3) return node.textContent;
            if (node.nodeType !== 1 || node instanceof SVGElement || (prose && node.matches(code))) return '';
            if (node.tagName === 'BR') return ' ';
            return inline(node) && (present.has(node) || display(node) === 'contents') ? flatText(node, prose) : '';
        }).join('');
        const blocks = [root, ...rendered].filter((element) => (element instanceof SVGElement ? element.tagName === 'text' : !inline(element))).map((element) => {
            const text = flat(element instanceof SVGElement ? element.textContent : flatText(element, false));
            return { element, text, prose: element.closest(code) ? '' : element.querySelector(code) ? flat(flatText(element, true)) : text, echo: Boolean(element.closest('[aria-hidden="true"]')) };
        }).filter((block) => block.text);
        // "null" is zero in German and the Nordic languages, and "todo" is "all" in Spanish and Portuguese. On a page that
        // names no language, a capitalised noun after "null" ("null Grad") or an all-caps word after "TODO" ("TODO
        // INCLUIDO") marks the same words.
        const writtenIn = (...languages) => (block) => languages.includes((block.element.closest('[lang]')?.lang ?? '').toLowerCase().split('-')[0]);
        const excerpt = (text, index) => short(index > 30 ? `…${text.slice(index - 20)}` : text, 80);
        const patterns = [[/\{\s*['"`]\s*['"`]\s*\}/, 'a JSX spacer rendered as text', 'prose'], [/&(amp|nbsp|quot|apos|lt|gt|#\d+);/, 'an HTML entity rendered as text', 'prose'], [/\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]{1,6}\}/, 'a \\u escape rendered as text', 'prose'], [/\\['"`]/, 'a backslash before a quote', 'prose'], [/\bundefined\b|\bNaN\b|\[object Object\]/, 'a missing value', 'text'], [/\bnull\b(?! \p{Lu})/u, 'a missing value', 'prose', writtenIn('de', 'da', 'nb', 'nn', 'no', 'sv', 'is')], [/\$\{[^}]*\}|\{\{[^}]*\}\}/, 'an uninterpolated template', 'prose'], [/\\n|\\t/, 'an escaped newline', 'prose'], [/\bTODO\b(?! \p{Lu}{2})/u, 'placeholder text', 'prose', writtenIn('es', 'pt', 'it', 'ca', 'gl')], [/\b(TBD|FIXME)\b|\b[Ll]orem ipsum\b/, 'placeholder text', 'prose'], [/className=|style=\{/, 'JSX source rendered as text', 'prose']];
        for (const [pattern, meaning, field, allowed] of patterns) {
            const block = blocks.find((item) => pattern.test(item[field]) && !allowed?.(item));
            if (block) add('text', block.element, `"${excerpt(block[field], block[field].search(pattern))}" contains ${meaning}`);
        }
        const pageText = root.innerText;
        if (pageText.trim().length < 10) findings.text.push('the page shows almost no text');
        const failedFonts = [...document.fonts].filter((font) => font.status === 'error').map((font) => font.family);
        if (failedFonts.length) findings.text.push(`fonts failed to load: ${[...new Set(failedFonts)].join(', ')}`);
        const indexOf = (lists) => new Map(lists.flatMap((names, index) => names.map((name) => [name, index])));
        const weekdayIndex = indexOf(calendar.weekdays), monthIndex = indexOf(calendar.months);
        // Numbered items: a kit row or pick number, a badge classed as a rank or step, or text that starts "3." or "3)",
        // unless it is a date such as "3. Oktober". Written numbers count up or down by one from where a hand-numbered
        // list starts, 1; runs that start elsewhere are dates, floors or ordinals in languages that write "3." for third.
        // Kit and badge numbers, and Option or Question headings, are stable handles a reader says back, so they keep
        // their gaps when options drop out and their order when the list is sorted; only a repeat is a slip there.
        // Headings may also start again from 1 in a new section.
        const markers = '.file-row-slot.is-number, .file-recommendation-number';
        // An abbreviated month such as "set" or "mar" is also a word, so it counts as a month only with its full stop or
        // colon; a full name such as "Mai" or "März" counts as it is.
        const monthWords = new Set(monthIndex.keys());
        const fullMonths = new Set(calendar.longMonths);
        const writtenNumber = (text) => {
            const match = text.match(/^(\d{1,3})[.)](?:\s+([\p{L}]+)([.:,]?)|$)/u);
            if (!match) return null;
            const word = match[2]?.toLowerCase();
            return word && monthWords.has(word) && (fullMonths.has(word) || word.length >= 5 || match[3]) ? null : Number(match[1]);
        };
        const itemNumber = (element) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            let node = walker.nextNode();
            while (node && !node.textContent.trim()) node = walker.nextNode();
            const first = node?.textContent.trim() ?? '';
            if (!/^#?\d/.test(first)) return null;
            const written = writtenNumber(first);
            if (written !== null) return { number: written, handle: false };
            const badge = node.parentElement;
            return /^#?\d{1,3}$/.test(first) && (badge.matches(markers) || /(?:^|[-_\s])(?:rank|step|index|position)(?:$|[-_\s])/i.test(badge.getAttribute('class') ?? '')) ? { number: Number(first.replace('#', '')), handle: true } : null;
        };
        // A handle repeated is the only slip in a run of handles; headings start a new run when they drop back to 1, so a
        // 1 straight after a 1 is a repeat.
        const repeatIn = (numbers, restarts) => {
            let seen = new Set();
            for (let index = 0; index < numbers.length; index++) {
                if (restarts && numbers[index] <= 1 && numbers[index] < numbers[index - 1]) seen = new Set();
                if (seen.has(numbers[index])) return { index, why: `${numbers[index]} appears twice` };
                seen.add(numbers[index]);
            }
            return null;
        };
        // Written numbers step by one, up or down as the first two go.
        const slipIn = (numbers, restarts) => {
            const step = numbers[1] < numbers[0] ? -1 : 1;
            for (let index = 1; index < numbers.length; index++) {
                const [before, now] = [numbers[index - 1], numbers[index]];
                const ahead = (now - before) * step;
                if (ahead === 1 || (restarts && now <= 1 && now < before)) continue;
                if (now === before) return { index, why: `${now} appears twice` };
                if (ahead < 0) return { index, why: `${now} comes after ${before}` };
                return { index, why: ahead > 2 ? `${before + step} to ${now - step} are missing` : `${before + step} is missing` };
            }
            return null;
        };
        const listed = (numbers) => (numbers.length > 8 ? `${numbers.slice(0, 8).join(', ')}, …` : numbers.join(', '));
        for (const parent of [root, ...rendered]) {
            if (parent instanceof SVGElement || parent.childElementCount < 3) continue;
            const items = [...parent.children].filter((item) => present.has(item) && !(item instanceof SVGElement));
            const numbered = items.map((item) => ({ item, ...itemNumber(item) })).filter((entry) => entry.number !== undefined);
            if (numbered.length < 3 || numbered.length < items.length * 0.6) continue;
            const numbers = numbered.map((entry) => entry.number);
            const handles = numbered.some((entry) => entry.handle);
            if (!handles && Math.min(numbers[0], numbers.at(-1)) !== 1) continue;
            const problem = handles ? repeatIn(numbers, false) : slipIn(numbers, false);
            if (problem) add('content', numbered[problem.index].item, `${label(parent)} numbers its items ${listed(numbers)}: ${problem.why}`);
        }
        // Headings count in series: "Day 1" and "Option 1" headings at one level are two sequences, and "Days 3–4" covers
        // two numbers.
        const headingNumbers = (heading) => {
            const text = flat(textOf(heading));
            const named = text.match(/^(step|part|day|chapter|section|week|stage|round|phase|option|question)s?\s+(\d{1,3})(?:\s?[-–—]\s?(\d{1,3}))?(?:$|[.):](?!\d)|\s[-–—·|]\s)/i);
            if (!named) { const number = writtenNumber(text); return { series: '', numbers: number === null ? [] : [number] }; }
            const [first, last] = [Number(named[2]), Number(named[3] ?? named[2])];
            return { series: named[1].toLowerCase(), numbers: last >= first ? Array.from({ length: last - first + 1 }, (_, offset) => first + offset) : [first] };
        };
        const series = new Map();
        for (const heading of rendered.filter((element) => element.matches('h1,h2,h3,h4,h5,h6,.file-heading'))) {
            const level = heading.matches('.file-heading') ? 'Heading components' : `${heading.tagName.toLowerCase()} headings`;
            const { series: name, numbers } = headingNumbers(heading);
            const key = `${level}\n${name}`;
            if (numbers.length && !series.has(key)) series.set(key, { level, name, numbered: [] });
            // A range that starts on the day the last one ended, Days 1–5 then Days 5–8, shares that day; it is not a repeat.
            const shared = numbers.length > 1 && numbers[0] === series.get(key)?.numbered.at(-1)?.number;
            for (const number of shared ? numbers.slice(1) : numbers) series.get(key).numbered.push({ heading, number });
        }
        for (const { level, name, numbered } of series.values()) {
            const numbers = numbered.map((entry) => entry.number);
            if (new Set(numbered.map((entry) => entry.heading)).size < 3 || (!name && numbers[0] !== 1)) continue;
            const problem = name === 'option' || name === 'question' ? repeatIn(numbers, true) : slipIn(numbers, true);
            if (problem) add('content', numbered[problem.index].heading, `${level} are numbered ${listed(numbers)}: ${problem.why}`);
        }
        // A sentence written twice in one block, or in two blocks side by side, is a leftover from an edit. The same sentence
        // on separate options, such as two cells of a comparison, is how parallel options read.
        const sentences = new Map();
        for (const block of blocks) {
            if (block.echo) continue;
            for (const sentence of block.prose.split(/(?<=[.!?。！？])\s+/)) {
                if (sentence.length < 30 || sentence.split(' ').length < 6) continue;
                const key = sentence.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
                if (!sentences.has(key)) sentences.set(key, []);
                sentences.get(key).push({ block, sentence });
            }
            const doubled = block.prose.match(/(?<!\p{L})((?:\p{L}+ ){2,7}\p{L}+)[ ,;:·.–—-]+\1(?!\p{L})/iu);
            if (doubled) add('content', block.element, `"${short(doubled[0], 80)}" says the same words twice in a row`);
        }
        for (const [first, second] of sentences.values()) if (second && (first.block === second.block || (second.block.element.previousElementSibling === first.block.element && !first.block.element.closest(parallel)))) add('content', second.block.element, `"${short(first.sentence, 70)}" appears twice`);
        // Identifiers from data or tools mean nothing to a reader. A slug is a lowercase run of three or more parts, one of
        // them hash-like with letters and digits alternating twice (7f3a), since hyphenated words, loanwords and model
        // names such as gpt-4o-mini are written that way on purpose. Lowercase underscore names are left alone: network
        // names and handles are written that way for the reader to type.
        const identifiers = [[/(?<![\p{L}\p{N}])(?=[0-9A-Z]*\d)(?=[0-9A-Z]*[A-Z])[0-7][0-9A-HJKMNP-TV-Z]{25}(?![\p{L}\p{N}])/u, 'an internal ID'], [/(?<![\p{L}\p{N}])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\p{L}\p{N}])/iu, 'an internal ID'], [/(?<![\p{L}\p{N}])[a-z]{2,12}[-_.](?=(?:[A-Za-z=]*\d){4})(?=(?:[0-9=]*[A-Za-z]){4})[A-Za-z0-9=]{16,}(?![\p{L}\p{N}])/u, 'an internal ID'], [/(?<![\p{L}\p{N}.\/-])(?=[a-z0-9-]*(?:[a-z][0-9][a-z]|[0-9][a-z][0-9]))[a-z0-9]+(?:-[a-z0-9]+){2,}(?![\p{L}\p{N}\/-])/u, 'a slug']];
        const leaked = new Set();
        for (const block of blocks) {
            const text = block.prose.replace(/\b(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+/g, ' ');
            for (const [pattern, meaning] of identifiers) {
                const match = text.match(pattern);
                if (!match || leaked.has(match[0])) continue;
                leaked.add(match[0]);
                add('content', block.element, `${label(block.element)} shows ${meaning}, "${short(match[0], 40)}"`);
            }
        }
        // A heading that counts its list ("the four bakeries", "Rooms (12)") against the one list under it, up to the next
        // heading: a bulleted or numbered list, kit rows, or a row or grid of like cards with words on them, counting the
        // cards scrolled aside. A table's or a fact list's rows are attributes, not the things counted, a strip of photos
        // shows them, and counts of units, such as "3 nights" or "a 5-star hotel", describe something else. A count far
        // from its list is a total over a preview, such as "Reviews (128)" over three reviews; a stale count is off by a few.
        const numberWords = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
        const units = /^(?:minutes?|mins?|hours?|hrs?|days?|nights?|weeks?|months?|years?|people|persons?|guests?|adults?|kids|children|rooms?|beds?|bedrooms?|baths?|bathrooms?|stars?|miles?|km|kilometers?|kilometres?|meters?|metres?|feet|ft|kg|lbs?|pounds?|percent|times|points?|seats?|floors?|o'clock|of)$/i;
        const counting = new RegExp(`(?<!\\p{L})(?:the|these|those|all|top|our|my|your|its|their)\\s+(\\d{1,3}|${Object.keys(numberWords).join('|')})(?![\\p{L}\\p{N}%/–-]|[.,:]\\d)(?:\\s+([\\p{L}'-]+))?`, 'iu');
        const countOf = (text) => {
            const counted = text.match(/\((?!(?:19|20)\d\d\))(\d{1,4})\)$/) ?? text.match(counting);
            if (!counted || units.test(counted[2] ?? '')) return null;
            return numberWords[counted[1].toLowerCase()] ?? Number(counted[1]);
        };
        const itemsOf = (element) => {
            if (element.matches('ul,ol,[role=list]')) { const items = [...element.children].filter((item) => item.matches('li,[role=listitem]') && present.has(item)); return items.length ? items : null; }
            const items = [...element.children].filter((item) => present.has(item));
            // Every child of a kit row list is a row, wrapped in a link or not.
            if (element.matches('.file-rows')) return items.length >= 2 && items.every((item) => textOf(item).trim()) ? items : null;
            if (!/flex|grid/.test(getComputedStyle(element).display)) return null;
            return items.length >= 2 && items[0].className && !items[0].matches('p,span') && items.every((item) => item.tagName === items[0].tagName && item.className === items[0].className && textOf(item).trim()) ? items : null;
        };
        const listsIn = (element) => { if (!present.has(element) || element.matches('table,dl')) return []; const items = itemsOf(element); return items ? [items] : [...element.children].flatMap(listsIn); };
        const headings = 'h1,h2,h3,h4,h5,h6,[role=heading],.file-heading';
        const headingLevel = (element) => (/^H[1-6]$/.test(element.tagName) ? Number(element.tagName[1]) : null);
        for (const heading of rendered.filter((element) => element.matches(`${headings},legend,summary,p`))) {
            if (heading.matches('p') && !heading.textContent.trimEnd().endsWith(':')) continue;
            const text = flat(textOf(heading));
            const count = countOf(text.replace(/:$/, ''));
            if (count === null) continue;
            const level = headingLevel(heading) ?? 7;
            const following = [];
            if (heading.matches('p')) following.push(heading.nextElementSibling);
            else for (let sibling = heading.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
                if (sibling.matches(headings) || [...sibling.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(headingLevel).some((other) => other <= level)) break;
                following.push(sibling);
            }
            const lists = following.filter(Boolean).flatMap(listsIn);
            if (lists.length === 1 && lists[0].length !== count && Math.abs(lists[0].length - count) <= Math.max(2, Math.ceil(count * 0.1))) add('content', heading, `"${short(text, 60)}" counts ${count} but the list under it has ${lists[0].length} items`);
        }
        // A weekday written beside a date should be that date's weekday. A date written without a year may be in any year
        // near the snapshot's clock, which agent runs may set, or a year another date on the page is written in, so it is
        // wrong only when the weekday fits none of them. The second weekday of a range, as in "Mon–Fri, 2 Nov", belongs to
        // the range, not the date.
        const alternatives = (map) => [...map.keys()].sort((a, b) => b.length - a.length).join('|');
        const day = '(\\d{1,2})(?:st|nd|rd|th|\\.)?';
        const dated = new RegExp(`(?<!\\p{L})(?<!(?:${alternatives(weekdayIndex)})\\.?\\s?(?:[&/–—-]|to|till|until|through|thru|a|au|bis|al)\\s?)(${alternatives(weekdayIndex)})(\\.?),? (?:(${alternatives(monthIndex)})\\.? ${day}(?!\\p{L}|\\d)(?:,? (\\d{4}))?|${day} (?:de |of )?(${alternatives(monthIndex)})(?!\\p{L})\\.?(?:,? (?:de )?(\\d{4}))?|(\\d{4})-(\\d{2})-(\\d{2}))`, 'giu');
        const thisYear = new Date(today).getUTCFullYear();
        const mentions = blocks.flatMap((block) => [...block.prose.matchAll(dated)].map((match) => ({ block, match })));
        const writtenYears = mentions.map(({ match }) => match[5] ?? match[8] ?? match[9]).filter(Boolean).map(Number);
        for (const { block, match } of mentions) {
            const [, weekday, stop, monthA, dayA, yearA, dayB, monthB, yearB, yearC, monthC, dayC] = match;
            // A short lowercase "wed" or "sat" is a verb, not a weekday, and a full stop after a whole weekday ends its sentence.
            if ((weekday.length <= 4 && weekday === weekday.toLowerCase()) || (stop && weekday.length > 4)) continue;
            const monthName = monthA ?? monthB;
            const month = monthName ? monthIndex.get(monthName.toLowerCase()) : Number(monthC) - 1;
            const date = Number(dayA ?? dayB ?? dayC);
            const written = yearA ?? yearB ?? yearC;
            const years = written ? [Number(written)] : [...new Set([thisYear, thisYear + 1, thisYear - 1, ...writtenYears])];
            const dates = years.map((year) => new Date(Date.UTC(year, month, date))).filter((when) => when.getUTCMonth() === month && when.getUTCDate() === date);
            if (!dates.length || dates.some((when) => when.getUTCDay() === weekdayIndex.get(weekday.toLowerCase()))) continue;
            const when = dates.sort((a, b) => Math.abs(a - today) - Math.abs(b - today))[0];
            const format = (options) => when.toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
            add('content', block.element, `"${match[0]}" names the wrong weekday: ${format({ day: 'numeric', month: 'long', year: 'numeric' })} is a ${format({ weekday: 'long' })}`);
        }
    }
    return findings;
}

// [key, value] pairs grouped by key, in first-seen order, each key with its distinct values.
function groupBy(pairs) {
    const map = new Map();
    for (const [key, value] of pairs) map.set(key, [...new Set([...(map.get(key) ?? []), value])]);
    return [...map.entries()];
}

// Findings in report order, numbered as the composed images mark them; each section lists at most listLimit.
function findingList(shot) {
    const ready = shot.views.filter((view) => view.findings);
    let number = 0;
    return sections.map(([kind, title]) => {
        const groups = groupBy(ready.flatMap((view) => view.findings[kind].map((finding) => [`${view.route} ${finding}`, view.width])));
        return { title, items: groups.map(([key, widths], index) => ({ key, widths, number: index < listLimit ? ++number : undefined })) };
    }).filter((section) => section.items.length);
}

function flagged(findings) {
    return Boolean(findings) && ['overflow', 'clipped', 'overlap', 'wraps'].some((kind) => findings[kind].length);
}

// Checks external links while the views render; whatever is unfinished a few seconds after the views is stopped and
// reported as unchecked. Only public https hosts are checked, as for every other request the snapshot makes.
function linkChecker() {
    const results = new Map();
    const pending = [];
    const stop = new AbortController();
    const check = async (url) => {
        const attempt = (method) => fetch(url, { method, redirect: 'follow', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(6000)]), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' } });
        try {
            let response = await attempt('HEAD');
            if (response.status >= 400) response = await attempt('GET');
            results.set(url, { url, status: response.status });
        } catch (error) {
            results.set(url, { url, status: 0, error: error.cause?.code ?? error.name });
        }
    };
    let active = 0;
    const pump = () => {
        while (active < 6 && pending.length) {
            active++;
            check(pending.shift()).finally(() => { active--; pump(); });
        }
    };
    const seen = new Set();
    return {
        add(url) {
            if (seen.has(url) || seen.size >= 40 || !allowedRequest(url)) return;
            seen.add(url);
            pending.push(url);
            pump();
        },
        async finish() {
            const until = Date.now() + 5000;
            while ((pending.length || active) && Date.now() < until) await sleep(100);
            pending.length = 0;
            stop.abort();
            // Listed in the order the links were found, not the order their checks came back.
            const done = [...seen].filter((url) => results.has(url)).map((url) => results.get(url));
            const refusedCodes = [401, 403, 429, 999];
            return { checked: done.length, unchecked: seen.size - done.length, broken: done.filter((result) => result.status === 0 || (result.status >= 400 && !refusedCodes.includes(result.status))), refused: done.filter((result) => refusedCodes.includes(result.status)) };
        },
    };
}

function formatReport({ project, site, source, shot, links, widths, timing, out }) {
    const lines = [];
    const list = (items, render) => lines.push(...bullets(items.map(render)));
    lines.push(`Snapshot of ${project}: routes ${shot.routes.join(', ')} at widths ${widths.join(', ')}, built and run like the hosted File (same kit, runtime frame, sandbox and security policy).`);
    // The page text goes first, so an agent that reads only the end of a long report still sees the findings.
    for (const route of Object.keys(shot.texts)) {
        const text = shot.texts[route].trim();
        lines.push(`Text of ${route} at ${widths[0]}px (${text.length} characters; check every fact against your sources):`);
        lines.push(text.length > textLimit ? `${text.slice(0, textLimit)}\n… the rest is in ${shot.textFiles[route]}` : text);
    }
    if (shot.incomplete) lines.push(`Stopped early: ${shot.incomplete}. This report covers what finished; snapshot the rest with fewer --routes, --widths or steps.`);
    if (shot.unvisited.length) lines.push(`Not checked: ${shot.unvisited.join(', ')}, linked beyond the first ${routeLimit} routes. Snapshot them with --routes.`);
    if (shot.stale) lines.push(`Stopped ${shot.stale} Chrome process(es) left running by an earlier snapshot that was cut off.`);
    lines.push(site.warnings.length ? `Build: ok, ${site.warnings.length} warning(s)` : 'Build: ok');
    list(site.warnings, (warning) => warning);
    lines.push(...sourceLines(source));
    const ready = shot.views.filter((view) => view.findings);
    lines.push(`Runtime: ${ready.length}/${shot.views.length} views rendered${ready.length ? `, ready in ${Math.max(...ready.map((view) => view.readyMs))} ms at most` : ''}`);
    for (const [kind, title] of [['error', 'Errors'], ['blocked', 'Blocked requests'], ['failed', 'Failed requests'], ['warning', 'Console warnings']]) {
        const entries = groupBy(shot.events.filter((item) => item.kind === kind).map((event) => [event.text, event.phase]));
        if (!entries.length) continue;
        lines.push(`${title}:`);
        list(entries, ([text, phases]) => `${text} [${phases.slice(0, 4).join('; ')}]`);
    }
    for (const section of findingList(shot)) {
        lines.push(`${section.title}:`);
        list(section.items, (item) => `#${item.number} ${item.key} [${item.widths.join(', ')}]`);
    }
    const scrollers = groupBy(ready.flatMap((view) => view.findings.scrollers.map((scroller) => [`${view.route} ${scroller}`, view.width])));
    if (scrollers.length) {
        lines.push('Side-scrolling rows (screenshots show only the items in view; the page text lists them all; bring one into view with {"scroll": "<text in it>"}):');
        list(scrollers, ([scroller, viewWidths]) => `${scroller} [${viewWidths.join(', ')}]`);
    }
    if (links) {
        lines.push(`Links: ${links.checked} external checked${links.unchecked ? `, ${links.unchecked} not checked in time` : ''}, ${links.broken.length} broken${links.refused.length ? `, ${links.refused.length} refused an automated check (open those if they matter)` : ''}`);
        list(links.broken, (link) => `${link.url} (${link.status ? `HTTP ${link.status}` : link.error})`);
    }
    for (const step of shot.steps) {
        const facts = [step.target && `on ${step.target}`, step.landed && `the click landed on ${step.landed} covering it`, step.route && `route ${step.route}`, step.modal && 'dialog open', step.wakes?.length && `wake recorded, not sent: ${step.wakes.map((wake) => wake.slice(0, 80)).join(' | ')}`, step.refusedWakes?.length && `wake refused by the viewer: ${step.refusedWakes.join(', ')}`, step.listEdits?.length && `list edit kept in the page, not saved: ${step.listEdits.join(', ')}`, step.popups?.length && `opened ${step.popups.join(', ')}`, step.downloads?.length && `download requested ${step.downloads.join(', ')}`].filter(Boolean);
        if (step.done && step.unchanged) facts.push('changed nothing on screen');
        const outcome = step.skipped ? 'not run before the time budget ran out; run it in another snapshot' : step.error ? `failed: ${step.error}` : step.done ? facts.join(', ') || 'done' : 'did not finish; the page stopped responding during this step';
        lines.push(`Step ${step.index} ${step.label}: ${outcome}${step.file ? ` → ${step.file}` : ''}`);
        if (step.shows) lines.push(`  ${step.modal ? 'Dialog text' : 'New text'}: ${step.shows.length > 1500 ? `${step.shows.slice(0, 1500)}…` : step.shows}`.replace(/\n/g, '\n    '));
        if (step.gone && !step.modal) lines.push(`  Text gone: ${step.gone.length > 600 ? `${step.gone.slice(0, 600)}…` : step.gone}`.replace(/\n/g, '\n    '));
        if (step.dialogBelow > 40) lines.push(`  The dialog scrolls ${step.dialogBelow}px further than this screenshot; see the rest with {"scroll": "<text in it>"}.`);
    }
    if (shot.skipped.length) lines.push(`Not checked (time budget reached): ${shot.skipped.join(', ')}. Snapshot them separately with --routes and --widths.`);
    if (shot.images?.length) {
        lines.push('Snapshot images:');
        for (const image of shot.images) lines.push(`  ${path.basename(image.file)}: ${image.caption}${image.unchanged ? ' (unchanged since the last snapshot, so not attached again)' : ''}`);
    } else if (shot.composeError) lines.push(`Snapshot images: could not compose them (${shot.composeError}), so the first tiles are attached instead.`);
    lines.push('Full-size tiles for a closer look, each one stretch of the page from the top (open one with tools read --file-path):');
    for (const view of shot.views) lines.push(`  ${view.width}px ${view.route}${view.height ? ` (${view.height}px tall)` : ''}: ${view.tiles.map((tile) => path.basename(tile.file)).join(', ') || 'none'}`);
    lines.push(`  in ${out}`);
    lines.push(timing);
    return lines.join('\n');
}

// The source scan is advice: a project it cannot read still gets its build and screenshots.
function scanSource(project) {
    try {
        return describeFindings(lintProject(project));
    } catch (error) {
        return [`the source scan stopped: ${error.message}`];
    }
}

function sourceLines(source) {
    return source.length ? ['Source:', ...bullets(source)] : [];
}

function bullets(items) {
    return [...items.slice(0, listLimit).map((item) => `  - ${item}`), ...(items.length > listLimit ? [`  - …and ${items.length - listLimit} more`] : [])];
}

// Returns the images tools read attached. Where it cannot, as in the two-box workspace box whose tools only refuses,
// or --no-attach asked it not to, the report lists them to open instead, and the next snapshot offers them again.
function attachImages(files, attach) {
    const shown = [];
    for (const file of files) {
        if (!attach || spawnSync('tools', ['read', '--file-path', file], { stdio: ['ignore', 'pipe', 'pipe'] }).status !== 0) break;
        shown.push(file);
    }
    if (shown.length) console.log(`Attached ${shown.length} image(s); open a full-size tile with tools read --file-path.`);
    const unshown = files.filter((file) => !shown.includes(file));
    if (unshown.length) console.log(`Open the images with tools read --file-path:\n${unshown.map((file) => `  ${file}`).join('\n')}`);
    return shown;
}

function slug(route) {
    return route === '/' ? 'home' : route.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 40) || 'route';
}

// PNG unless params ask for another format, encoded for speed: the same pixels as the default, a little larger on disk.
async function screenshot(page, file, params) {
    const bytes = Buffer.from((await page('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, ...params })).data, 'base64');
    writeFileSync(file, bytes);
    return bytes;
}

await main();
