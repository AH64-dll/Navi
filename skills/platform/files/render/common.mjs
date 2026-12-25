// Chrome, DevTools protocol and esbuild plumbing shared by render.mjs and snapshot.mjs.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const callTimeoutMs = 45000;

export function launchChrome(binary, profileDir, extraFlags = []) {
    const flags = [...extraFlags, '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-breakpad', '--disable-crash-reporter', '--disable-dev-shm-usage', `--user-data-dir=${path.join(profileDir, 'profile')}`, '--remote-debugging-pipe', 'about:blank'];
    // Chrome gets its own process group so every helper process dies with it, even when this script is cut short.
    // A preloaded clock shim (agent evals pin the sandbox's wall clock with libfaketime) intercepts every clock read, which
    // stalls Chrome's frame scheduling until screenshots time out; Chrome keeps the real clock.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'LD_PRELOAD' && !name.startsWith('FAKETIME')));
    const proc = spawn(binary, flags, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: true, env });
    const cdp = new DevTools(proc.stdio[3], proc.stdio[4]);
    let stderr = '';
    proc.stderr.on('data', (chunk) => { stderr += chunk; });
    let gone;
    const stopped = new Promise((resolve) => { gone = resolve; });
    proc.on('error', (error) => { cdp.closed(error.message); gone(); });
    proc.on('exit', () => { cdp.closed(stderr); gone(); });
    let killed = false;
    // Resolves once Chrome has exited, after which it no longer writes into its profile.
    const kill = () => {
        if (!killed) {
            killed = true;
            try { process.kill(-proc.pid, 'SIGKILL'); } catch {}
        }
        return stopped;
    };
    process.on('exit', kill);
    return { cdp, kill };
}

// Makes this run's work directory, recording the run that owns it. A run killed by the bash time limit cannot clean up
// after itself, and its Chrome keeps memory a sandbox does not have, so Chrome left under another run's directory with
// this prefix is killed, unless that run is still alive, and that run's directory is removed. Returns the directory and
// how many processes were killed.
export function claimWorkDir(prefix) {
    const workDir = mkdtempSync(prefix);
    writeFileSync(path.join(workDir, 'owner'), String(process.pid));
    const stale = killStaleChrome(prefix, workDir);
    removeDeadWorkDirs(prefix, workDir);
    return { workDir, stale };
}

// A directory another run made a moment ago may not name its owner yet, so one without an owner is removed only once it
// is an hour old.
function removeDeadWorkDirs(prefix, currentWorkDir) {
    const parent = path.dirname(prefix), base = path.basename(prefix);
    let names;
    try {
        names = readdirSync(parent);
    } catch {
        return;
    }
    // mkdtemp adds six characters to the prefix.
    for (const name of names.filter((entry) => entry.startsWith(base) && entry.length === base.length + 6)) {
        const dir = path.join(parent, name);
        try {
            if (dir === currentWorkDir || ownerAlive(dir) || (!existsSync(path.join(dir, 'owner')) && Date.now() - statSync(dir).mtimeMs < 3600000)) continue;
            rmSync(dir, { recursive: true, force: true });
        } catch {}
    }
}

function killStaleChrome(workDirPrefix, currentWorkDir) {
    let entries;
    try {
        entries = readdirSync('/proc');
    } catch {
        return 0;
    }
    let count = 0;
    for (const pid of entries.filter((name) => /^\d+$/.test(name))) {
        let command;
        try {
            command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        } catch {
            continue;
        }
        // Chrome rewrites its process title, so its arguments arrive as one space-separated string rather than NUL-separated.
        const executable = command.split(/[\0 ]/)[0];
        if (!/chrom|headless_shell/i.test(path.basename(executable))) continue;
        const profile = command.match(/(?:^|[\0 ])--user-data-dir=([^\0 ]+)/)?.[1];
        if (!profile || !profile.startsWith(workDirPrefix) || profile.startsWith(currentWorkDir) || ownerAlive(path.dirname(profile))) continue;
        try {
            process.kill(Number(pid), 'SIGKILL');
            count++;
        } catch {}
    }
    return count;
}

// A run another user started cannot be signalled, but is alive.
function ownerAlive(workDir) {
    try {
        process.kill(Number(readFileSync(path.join(workDir, 'owner'), 'utf8')), 0);
        return true;
    } catch (error) {
        return error.code === 'EPERM';
    }
}

// Chrome may only fetch the page itself, data: URIs, files the sandbox already holds and public https hosts; private and
// numeric hosts are refused so a poisoned spec cannot pull internal services into the image.
export function allowedRequest(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return false; }
    if (['file:', 'data:', 'about:', 'blob:'].includes(parsed.protocol)) return true;
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.arpa')) return false;
    if (/^[\d.]+$/.test(host) || host.includes(':')) return false;
    return true;
}

class DevTools {
    constructor(writable, readable) {
        this.writable = writable;
        this.pending = new Map();
        this.listeners = [];
        this.handlers = [];
        this.nextId = 1;
        this.exited = null;
        // A message can span many chunks, such as a screenshot's, so each chunk is searched once and joined at its end.
        const pieces = [];
        // A browser that dies breaks its pipes; the exit handler reports it, so the pipe errors themselves are not fatal.
        writable.on('error', () => {});
        readable.on('error', () => {});
        readable.setEncoding('utf8');
        readable.on('data', (chunk) => {
            let start = 0;
            for (let end = chunk.indexOf('\0'); end !== -1; end = chunk.indexOf('\0', start)) {
                pieces.push(chunk.slice(start, end));
                start = end + 1;
                const message = JSON.parse(pieces.join(''));
                pieces.length = 0;
                this.dispatch(message);
            }
            if (start < chunk.length) pieces.push(chunk.slice(start));
        });
        // Chrome answers on the pipe before its first window exists, and until then a tab opened into that window fails
        // with "no browser is open", so tabs open only once Chrome has reported the first window's page, bounded like a call.
        const firstPage = this.waitFor('Target.targetCreated', undefined, ({ targetInfo }) => targetInfo.type === 'page');
        this.started = Promise.all([withTimeout(firstPage, 45000, "Chrome opened no window within 45s; the sandbox may be out of memory"), this.send('Target.setDiscoverTargets', { discover: true })]);
        this.started.catch(() => {});
    }
    dispatch(message) {
        if (message.id !== undefined) {
            const pending = this.pending.get(message.id);
            this.pending.delete(message.id);
            if (!pending) return;
            if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
            else pending.resolve(message.result);
            return;
        }
        for (const handler of this.handlers) if (handler.method === message.method && handler.sessionId === message.sessionId) handler.handle(message.params);
        this.listeners = this.listeners.filter((listener) => !(listener.method === message.method && listener.sessionId === message.sessionId && listener.accepts(message.params) && (listener.resolve(message.params), true)));
    }
    // Fails every call and wait on one session, or on all of them when sessionId is undefined.
    abort(sessionId, message) {
        for (const [id, pending] of this.pending) if (sessionId === undefined || pending.sessionId === sessionId) { this.pending.delete(id); pending.reject(new Error(`${pending.method}: ${message}`)); }
        this.listeners = this.listeners.filter((listener) => !((sessionId === undefined || listener.sessionId === sessionId) && (listener.reject(new Error(`${listener.method}: ${message}`)), true)));
    }
    // A hung page or a crashed renderer never answers; a call that outlives callTimeoutMs fails instead of waiting forever.
    send(method, params = {}, sessionId) {
        const id = this.nextId++;
        if (this.exited) return Promise.reject(new Error(`${method}: ${this.exited}`));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`${method} got no answer from Chrome within ${callTimeoutMs / 1000}s; the page may be stuck in a loop or the sandbox may be out of memory`));
            }, callTimeoutMs);
            timer.unref();
            this.pending.set(id, { method, sessionId, resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
            this.writable.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
        });
    }
    // A fresh tab, in a window of its own if asked, and a page() that sends to it; once the tab crashes, every call on it fails at once.
    async openPage({ newWindow = false } = {}) {
        await this.started;
        const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', newWindow });
        const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
        const crash = "Chrome's page crashed, usually because the sandbox ran out of memory; snapshot fewer routes or widths at a time";
        let crashed = false;
        this.on('Inspector.targetCrashed', sessionId, () => { crashed = true; this.abort(sessionId, crash); });
        await this.send('Inspector.enable', {}, sessionId);
        const page = (method, params) => (crashed ? Promise.reject(new Error(crash)) : this.send(method, params, sessionId));
        return { targetId, sessionId, page };
    }
    waitFor(method, sessionId, accepts = () => true) {
        if (this.exited) return Promise.reject(new Error(`${method}: ${this.exited}`));
        return new Promise((resolve, reject) => this.listeners.push({ method, sessionId, accepts, resolve, reject }));
    }
    on(method, sessionId, handle) {
        this.handlers.push({ method, sessionId, handle });
    }
    closed(detail) {
        if (this.exited) return;
        // Chrome logs harmless desktop-service noise (dbus, GLib) on every start; only its other last lines explain an exit.
        this.exited = `browser exited. ${detail.trim().split('\n').filter((line) => !/dbus|GLib|Fontconfig/.test(line)).slice(-3).join(' ')}`.trim();
        this.abort(undefined, this.exited);
    }
}

export function withTimeout(promise, ms, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
    });
}

export function findChrome() {
    const candidates = [process.env.CHROME_BIN, 'google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser'].filter(Boolean);
    for (const candidate of candidates) {
        if (path.isAbsolute(candidate) && existsSync(candidate)) return candidate;
        const found = spawnSync('sh', ['-c', 'command -v -- "$1"', 'sh', candidate], { encoding: 'utf8' });
        if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
    }
    const playwright = path.join(homedir(), '.cache', 'ms-playwright');
    if (existsSync(playwright)) {
        for (const dir of readdirSync(playwright).filter((name) => name.startsWith('chromium')).sort().reverse()) {
            for (const layout of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux/headless_shell', 'chrome-linux64/headless_shell']) {
                const binary = path.join(playwright, dir, layout);
                if (existsSync(binary)) return binary;
            }
        }
    }
    fail('No Chrome or Chromium binary found. Set CHROME_BIN to a headless-capable browser.');
}

export function fail(message) {
    console.error(message);
    process.exit(1);
}

// The entry module of the first esbuild package directory that has one.
function esbuildEntry(dirs) {
    return dirs.filter(Boolean).map((dir) => path.join(dir, 'lib', 'main.js')).find((entry) => existsSync(entry));
}

// Where a global module root keeps esbuild: on its own or inside tsx.
function inRoot(root) {
    return root ? [path.join(root, 'esbuild'), path.join(root, 'tsx', 'node_modules', 'esbuild')] : [];
}

export async function loadEsbuild() {
    const require = createRequire(import.meta.url);
    // The usual global roots come first, since asking npm for its own takes a fifth of a second.
    const entry = esbuildEntry([process.env.FILES_ESBUILD]) ?? esbuildEntry(inRoot(path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules'))) ?? esbuildEntry(inRoot('/usr/local/lib/node_modules')) ?? esbuildEntry(inRoot(spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }).stdout?.trim()));
    if (entry) return import(pathToFileURL(entry).href);
    for (const base of [process.cwd(), here]) {
        try { return import(pathToFileURL(require.resolve('esbuild', { paths: [base] })).href); } catch {}
        try { const vite = createRequire(require.resolve('vite/package.json', { paths: [base, path.join(base, 'web')] })); return import(pathToFileURL(vite.resolve('esbuild')).href); } catch {}
    }
    fail('esbuild is required for --project. Install tsx or esbuild, or set FILES_ESBUILD to an esbuild package directory.');
}
