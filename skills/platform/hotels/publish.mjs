import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { askHost, hostCall, hostFrom, nextHost } from './host.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const renderer = process.env.FILES_RENDERER ?? join(here, '..', 'files', 'render', 'render.mjs');
const usage = 'Usage: publish.mjs /tmp/hotel-options.json [--file <File ID or link>] [--project /absolute/checked-out-project]';
// Files ends compilation after five minutes; the extra minute covers queueing behind the owner's other build.
const buildTimeoutMs = 6 * 60 * 1000;
const pollMs = 2000;
// The tools CLI's exit status for a call its help gate held back (EXIT_GATE_BLOCKED in sandbox-runtime/src/tools/mod.rs); every action this script runs needs its help read in an earlier step.
const exitGateBlocked = 3;
const helpActions = ['maps.geocode', 'file.create', 'file.checkout', 'file.build', 'file.status', 'file.publish'];
// Geocoding precisions that place the building itself; a rental platform that hides the street until booking gives only an area, which geocodes to an approximate point.
const exactLocations = ['ROOFTOP', 'RANGE_INTERPOLATED'];

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        const value = () => {
            if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value. ${usage}`);
            return argv[++i];
        };
        if (argv[i] === '--file') args.file = value();
        else if (argv[i] === '--project') args.project = value();
        else if (!argv[i].startsWith('--') && !args.manifest) args.manifest = resolve(argv[i]);
        else throw new Error(`Unexpected argument ${argv[i]}. ${usage}`);
    }
    if (!args.manifest) throw new Error(usage);
    if (args.project && (!isAbsolute(args.project) || !existsSync(join(args.project, 'src')))) throw new Error('--project must be the absolute path of a checked-out File project');
    if (args.project && !args.file) throw new Error('--project needs --file, the File that project was checked out from');
    return args;
}

// Run by the server tool (tools hotels publish), every call goes through it, and each step's result is kept between its rounds.
let host;

// Each tools command this script runs, as the server tool's call of the same tool.
function hostTools(args) {
    const flags = {};
    for (let i = 2; i < args.length; i += 2) flags[args[i].replace(/^--/, '').replaceAll('-', '_')] = args[i + 1];
    if (flags.preview_images) flags.preview_images = JSON.parse(flags.preview_images);
    if (flags.generation !== undefined) flags.generation = String(flags.generation);
    const tool = { 'maps geocode': 'maps_geocode', 'file create': 'hosted_file_create', 'file checkout': 'hosted_file_checkout', 'file build': 'hosted_file_build', 'file status': 'hosted_file_status', 'file publish': 'hosted_file_publish' }[args.slice(0, 2).join(' ')];
    return hostCall(host, tool, flags).then(({ data }) => data);
}

async function tools(args) {
    if (host) return hostTools(args);
    const result = spawnSync('tools', [...args, '--json'], { encoding: 'utf8' });
    if (result.status === exitGateBlocked) throw Object.assign(new Error(`tools ${args.slice(0, 2).join(' ')} needs its help read first`), { gated: true });
    if (result.status !== 0) throw new Error(`tools ${args.slice(0, 2).join(' ')}: ${[result.stdout, result.stderr].map(text => (text ?? '').trim()).filter(Boolean).join('\n') || result.error?.message}`);
    return JSON.parse(result.stdout);
}

function node(script, args) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    if (result.status !== 0) {
        const lines = (result.stderr || result.stdout).trim().split('\n');
        throw new Error(lines.filter(line => /^\w*Error: /.test(line)).map(line => line.replace(/^Error: /, '')).join('\n') || lines.filter(line => !/^\s+at /.test(line)).slice(-6).join('\n'));
    }
    return result.stdout;
}

function hash(...parts) {
    const digest = createHash('sha256');
    for (const part of parts) digest.update(part).update('\0');
    return digest.digest('hex').slice(0, 32);
}

function projectFiles(root, directory = root) {
    return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => entry.isDirectory() ? projectFiles(root, join(directory, entry.name)) : entry.isFile() ? [relative(root, join(directory, entry.name))] : []);
}

function readManifest(path) {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(manifest.options) || !manifest.options.length || manifest.options.some(option => typeof option?.source !== 'string' && typeof option?.listing?.capture !== 'string')) throw new Error('Expected a manifest whose options each name a saved quote or rates response as source, or a listing with its saved page capture');
    return manifest;
}

function sourcePaths(manifest, manifestPath) {
    return [...manifest.options.map(option => option.source ?? option.listing.capture), ...(manifest.evidence ? [manifest.evidence] : [])].map(path => resolve(dirname(manifestPath), path));
}

// Looks up each listing's address for compare.mjs, which rejects a listing without a location; a listing whose saved response gave coordinates needs no lookup.
async function locateListings(manifest) {
    const addresses = [...new Set(manifest.options.filter(option => option.listing?.coordinates === undefined).map(option => option.listing?.address).filter(address => typeof address === 'string' && address.trim()).map(address => address.trim()))];
    // With a host (the server tool), every lookup starts before any is read,
    // so they go in one round; without one they run in order and stop at the
    // first failure, as before.
    let located;
    if (host) {
        located = await Promise.allSettled(addresses.map(address => tools(['maps', 'geocode', '--address', address])));
    } else {
        located = [];
        for (const address of addresses) located.push({ status: 'fulfilled', value: await tools(['maps', 'geocode', '--address', address]) });
    }
    const waiting = located.find(outcome => outcome.status === 'rejected' && outcome.reason.needsHost);
    if (waiting) throw waiting.reason;
    return Object.fromEntries(addresses.map((address, i) => {
        if (located[i].status === 'rejected') throw located[i].reason;
        const [result] = located[i].value.results ?? [];
        if (!result) throw new Error(`No map location found for ${address}; give the address as the listing's page shows it`);
        return [address, { latitude: result.location.lat, longitude: result.location.lng, approximate: !exactLocations.includes(result.location_type) }];
    }));
}

function createFile(manifest, manifestPath) {
    if (typeof manifest.title !== 'string' || !manifest.title.trim()) throw new Error('A new comparison File needs a manifest title under about 40 characters, written as the answer; it heads the link preview and cannot change later. To revise the trip\'s existing File, pass --file.');
    const sources = sourcePaths(manifest, manifestPath).map(path => readFileSync(path));
    return tools(['file', 'create', '--title', manifest.title.trim(), '--operation-id', `hotels-${hash(manifest.title.trim(), ...sources)}`]);
}

// React escapes text this way in the static markup the Files renderer saves.
function htmlText(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');
}

// Renders the project with the Files renderer, which fails on a compile error, a render error or an image that does not load, then confirms every selected hotel made it onto the page.
function checkPage(project, data) {
    const html = join(tmpdir(), `hotel-check-${hash(project)}.html`);
    node(renderer, ['--project', project, '--width', '390', '--height', '844', '--scale', '1', '--out', html.replace(/\.html$/, '.png'), '--html', html]);
    const page = readFileSync(html, 'utf8');
    const missing = [...new Set(data.options.map(option => option.name))].filter(name => !page.includes(htmlText(name)));
    if (missing.length) throw new Error(`The rendered page does not show ${missing.join(', ')}`);
}

function mediaNotices(data, media) {
    const notices = media.failures.map(failure => `${failure.kind}${failure.url ? ` ${failure.url}` : ''}: ${failure.error}`);
    const withoutPhotos = [...new Set(data.options.filter(option => !option.photos.some(photo => media.photos[photo.url])).map(option => option.name))];
    if (withoutPhotos.length) notices.push(`No photos for ${withoutPhotos.join(', ')}`);
    if (!media.map && data.options.some(option => option.coordinates)) notices.push('No map; the page lists the hotels without one');
    return notices;
}

// Photos and saved sources are named by their SHA-256, so their paths stand in for their bytes in the operation ID.
async function submitBuild(project, fileId) {
    const identity = projectFiles(project).flatMap(file => /^(?:src\/hotel-images|hotel-sources)\/[a-f0-9]{64}\./.test(file) ? [file] : [file, readFileSync(join(project, file))]);
    return (await tools(['file', 'build', '--file-id', fileId, '--path', project, '--operation-id', `hotels-build-${hash(fileId, ...identity)}`])).buildId;
}

// The server tool polls the build itself, as the loop below does, and returns its last status.
async function awaitHostBuild(buildId) {
    const wait = { field: 'state', done: ['SUCCEEDED', 'FAILED'], every_ms: pollMs, timeout_ms: buildTimeoutMs, misses: 3 };
    const { data: status, timedOut } = await hostCall(host, 'hosted_file_status', { build_id: buildId }, wait);
    if (status.state === 'SUCCEEDED') return status;
    if (status.state === 'FAILED') throw new Error([`Build ${buildId} failed: ${status.failure}`, status.diagnostics?.slice(0, 3000)].filter(Boolean).join('\n'));
    throw new Error(`Build ${buildId} was still ${status.state}${timedOut ? ` after ${buildTimeoutMs / 60000} minutes` : ''}; check it with tools file status --build-id ${buildId}`);
}

async function awaitBuild(buildId) {
    if (host) return awaitHostBuild(buildId);
    const deadline = Date.now() + buildTimeoutMs;
    for (let misses = 0; ; await sleep(pollMs)) {
        let status;
        try {
            status = await tools(['file', 'status', '--build-id', buildId]);
            misses = 0;
        } catch (error) {
            // A dropped status read does not mean the build failed; give up only on repeated misses.
            if (error.gated || ++misses >= 3) throw error;
            continue;
        }
        if (status.state === 'SUCCEEDED') return status;
        if (status.state === 'FAILED') throw new Error([`Build ${buildId} failed: ${status.failure}`, status.diagnostics?.slice(0, 3000)].filter(Boolean).join('\n'));
        if (Date.now() > deadline) throw new Error(`Build ${buildId} was still ${status.state} after ${buildTimeoutMs / 60000} minutes; check it with tools file status --build-id ${buildId}`);
    }
}

// Files link previews take one photo or four: four hotels' first photos in option order when there are four, otherwise the first hotel's.
function previewImages(data, media) {
    const firstPhotos = new Map();
    for (const option of data.options) {
        const file = option.photos.map(photo => media.photos[photo.url]).find(Boolean);
        if (file && !firstPhotos.has(option.propertyId) && ![...firstPhotos.values()].includes(file)) firstPhotos.set(option.propertyId, file);
    }
    const files = [...firstPhotos.values()].map(file => `src/${file}`);
    return files.length >= 4 ? files.slice(0, 4) : files.slice(0, 1);
}

// The introduction's first sentence, omitted past Files' 512-byte description limit.
function previewDescription(intro) {
    const sentence = typeof intro === 'string' ? intro.trim().match(/^.+?(?<!\b[A-Z][a-z]{0,2})[.!?](?=\s|$)|^.+$/s)?.[0] : undefined;
    return sentence && Buffer.byteLength(sentence) <= 512 ? sentence : undefined;
}

function rerunCommand(manifestPath, { fileId, project }) {
    if (host) return `tools hotels publish --manifest ${manifestPath}${fileId ? ` --file ${fileId}` : ''}${project ? ` --project ${project}` : ''}`;
    return `node ${fileURLToPath(import.meta.url)} ${manifestPath}${fileId ? ` --file ${fileId}` : ''}${project ? ` --project ${project}` : ''}`;
}

// A step's result, kept between the server tool's rounds so compare, media and the page check run once; without the server tool, the step itself.
async function remembered(name, run) {
    if (!host) return run();
    const file = join(host.dir, 'steps.json');
    const steps = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    if (name in steps) return steps[name];
    const value = (await run()) ?? null;
    writeFileSync(file, JSON.stringify({ ...steps, [name]: value }));
    return value;
}

// Runs each step in order and returns the published File, or the project left for composing an itinerary page; a failure carries the step it happened in.
async function publish(args, state, timings) {
    const step = async (name, run) => {
        const start = Date.now();
        try { return await run(); } catch (error) { error.step = name; throw error; } finally { timings.push(`${name} ${Math.round((Date.now() - start) / 1000)}s`); }
    };
    const manifest = await step('setup', () => readManifest(args.manifest));
    const locations = await step('locate', () => locateListings(manifest));
    if (!state.fileId) state.fileId = (await step('create', () => createFile(manifest, args.manifest))).fileId;
    if (!state.project) {
        // The server tool runs this again for each round, so its project is named the same each time.
        const project = join(homedir(), 'hotel-files', `${state.fileId.replace(/[^\w-]/g, '')}-${host ? hash(host.dir, state.fileId).slice(0, 13) : Date.now()}`);
        state.fileId = (await step('checkout', () => {
            // Files' checkout creates only the project directory itself, so its parent has to exist first.
            mkdirSync(dirname(project), { recursive: true });
            return tools(['file', 'checkout', '--file-id', state.fileId, '--path', project]);
        })).fileId;
        state.project = project;
    }
    const { notes, data, composing } = await step('compare', () => remembered('compare', () => {
        const printed = node(join(here, 'compare.mjs'), [args.manifest, state.project, JSON.stringify(locations)]);
        const data = JSON.parse(readFileSync(join(state.project, 'src', 'hotels.json'), 'utf8'));
        return { notes: printed.split('\n').filter(line => line.startsWith('Upgraded ')), data, composing: data.preserve_page && !readFileSync(join(state.project, 'src', 'App.tsx'), 'utf8').includes('./hotel-section') };
    }));
    if (composing) return { notes, composing };
    const media = await step('media', () => remembered('media', () => {
        node(join(here, 'prepare-media.mjs'), [state.project]);
        return JSON.parse(readFileSync(join(state.project, 'src', 'hotel-media.json'), 'utf8'));
    }));
    // The build runs privately on the server while the page is checked here; only publication waits for both.
    const buildId = await step('upload', () => submitBuild(state.project, state.fileId));
    await step('check', () => remembered('check', () => checkPage(state.project, data)));
    const built = await step('build', () => awaitBuild(buildId));
    const description = previewDescription(manifest.intro);
    const published = await step('publish', () => tools(['file', 'publish', '--file-id', state.fileId, '--revision-id', built.revisionId, '--generation', built.generation, '--operation-id', `hotels-publish-${built.revisionId}-${built.generation}`, '--preview-images', JSON.stringify(previewImages(data, media)), ...(description ? ['--preview-description', description] : [])]));
    return { notes, published, media, notices: mediaNotices(data, media), sources: sourcePaths(manifest, args.manifest) };
}

async function main() {
    if (process.argv.slice(2).some(arg => arg === '--help' || arg === '-h')) {
        console.log(usage);
        return;
    }
    let args;
    try {
        const argv = process.argv.slice(2);
        host = hostFrom(argv);
        args = parseArgs(argv);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 2;
        return;
    }
    const state = { fileId: args.file, project: args.project };
    const timings = [];
    try {
        const { notes, composing, published, media, notices, sources } = await publish(args, state, timings);
        if (composing) {
            nextHost(host, 'composing');
            console.log([...notes, `Not published yet: the hotel section is ready in ${state.project}.`, `Next: import { App as HotelSection } from './hotel-section' in ${join(state.project, 'src', 'App.tsx')}, place <HotelSection /> in the itinerary, then rerun \`${rerunCommand(args.manifest, state)}\`.`].join('\n'));
            return;
        }
        nextHost(host, 'published');
        console.log([
            ...notes,
            `Published privately: ${published.url}`,
            `File ${published.fileId}, revision ${published.publishedRevisionId}, generation ${published.generation}, ${published.access}. Project ${state.project}.`,
            notices.length ? `Media to mention: ${notices.join('; ')}` : `Media: ${Object.keys(media.photos).length} photos${media.map ? ' and the map' : ''}.`,
            `Took ${timings.join(', ')}.`,
            `Next: report the link and File ID to your parent; the sources stay in this File project. The page is checked; don't open the preview or click through it. To refresh this File later, rerun with --file ${published.fileId}.`,
        ].join('\n'));
    } catch (error) {
        if (error.needsHost) askHost(host);
        if (error.gated) {
            const help = spawnSync('tools', ['help', ...helpActions], { encoding: 'utf8' });
            console.log([help.stdout.trim(), `Not published yet: the tools commands this runs work only once their help has been read in an earlier step; it is printed above, so run the same command again: \`${rerunCommand(args.manifest, state)}\`.`].join('\n'));
            process.exitCode = exitGateBlocked;
            return;
        }
        console.log([`Not published: ${error.step} failed: ${error.message}`, ...(state.fileId ? [`File ${state.fileId}${state.project ? `, project ${state.project}` : ''}.`] : []), `Took ${timings.join(', ')}.`, `Next: fix what that names and rerun \`${rerunCommand(args.manifest, state)}\`. If it can't be fixed, report the blocker to your parent with the verified findings and source attachments.`].join('\n'));
        process.exitCode = 1;
    }
}

await main();
