#!/usr/bin/env node
// Renders a File to PNG with the shared Files components, tokens and fonts, driving a
// headless Blood Browser over the DevTools protocol. Usage:
//   node render.mjs --spec card.json --out /downloads/card.png            a spec whose root is ImageFrame renders the 390×480 image card
//   node render.mjs --project <dir> --out /downloads/page.png [--route /]  a File project's App.tsx
//   node render.mjs --module page.mjs --out /downloads/page.png           default export: (kit) => element
//   node render.mjs --module page.mjs --clips clips.json                  one page, one PNG per [{"y", "height", "out"}] region, in one Blood Browser session
//   node render.mjs --list
// Options: --width, --height <px|auto>, --scale (2), --ground <true|false>, --html <path>
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allowedRequest, claimWorkDir, fail, findBrowser, launchBrowser, loadEsbuild, withTimeout } from './common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const kitPath = path.join(here, 'kit.mjs');
const kit = await import(pathToFileURL(kitPath).href);
const tokens = JSON.parse(readFileSync(path.join(here, '..', 'assets', 'tokens.json'), 'utf8'));
const renderTimeoutMs = 90000;
const assetWaitMs = 20000;
const ratios = { portrait: [390, 480], square: [390, 390], landscape: [480, 360] };
const reactNames = ['useState', 'useEffect', 'useLayoutEffect', 'useMemo', 'useCallback', 'useRef', 'useId', 'useReducer', 'useContext', 'createElement', 'createContext', 'Fragment', 'forwardRef', 'memo', 'Children', 'isValidElement', 'cloneElement', 'StrictMode'];
// Raw HTML in a spec is limited to inert text and image tags; everything else comes from the component library.
const allowedTags = new Set(['div', 'span', 'bdi', 'p', 'strong', 'em', 'b', 'i', 'br', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'img', 'figure', 'figcaption', 'small', 'sup', 'sub', 'time']);
const urlProps = new Set(['src', 'href']);

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.list) {
        console.log(componentNames().join('\n'));
        return;
    }
    const clips = args.clips ? readClips(args.clips) : undefined;
    if (!clips && !args.out?.endsWith('.png')) fail('--out <file.png> or --clips <regions.json> is required; this renderer outputs PNG images and optional static HTML');
    const { workDir } = claimWorkDir(path.join(tmpdir(), 'file-render-'));
    // The work directory goes however the run ends, so only an --html page written outside it stays.
    process.on('exit', () => rmSync(workDir, { recursive: true, force: true }));
    const { element, width, height, ground, css } = await loadComposition(args, workDir);
    const scale = Number(args.scale ?? 2);
    const htmlPath = args.html ?? path.join(workDir, 'page.html');
    writeFileSync(htmlPath, document(kit.renderToStaticMarkup(element), { width, ground, css }));
    const session = launchBrowser(findBrowser(), workDir);
    let output;
    try {
        output = await withTimeout(renderPage(session, pathToFileURL(htmlPath).href, { width, height, ground, scale, project: Boolean(args.project), clips }), renderTimeoutMs, `Blood Browser did not finish within ${renderTimeoutMs / 1000}s`);
    } catch (error) {
        await session.kill();
        fail(error.message);
    }
    await session.kill();
    const outs = clips ? clips.map((clip) => clip.out) : [args.out];
    outs.forEach((out, i) => writeFileSync(out, output.bytes[i]));
    console.log(JSON.stringify({ out: clips ? outs : args.out, width, height: output.height, scale, html: args.html ?? undefined }));
}

// --clips names regions of one page, in CSS pixels from its top, each saved as its own PNG.
function readClips(file) {
    const usage = `--clips needs a JSON array of {"y", "height", "out"} regions, each out a .png file: ${file}`;
    let clips;
    try {
        clips = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
        fail(`${usage} (${error.message})`);
    }
    const valid = (clip) => Number.isFinite(clip?.y) && clip.y >= 0 && Number.isFinite(clip.height) && clip.height > 0 && typeof clip.out === 'string' && clip.out.endsWith('.png');
    if (!(Array.isArray(clips) && clips.length && clips.every(valid))) fail(usage);
    return clips;
}

function componentNames() {
    return Object.keys(kit).filter((name) => /^[A-Z]/.test(name) && name !== 'React' && typeof kit[name] === 'function').sort();
}

// An ImageFrame root (ProductImage is one) fixes the viewport to its ratio; anything else renders 390px wide at content height.
function finish(root, { options, spec, css }) {
    const framed = root && typeof root === 'object' && (root.type === kit.ImageFrame || root.type === kit.ProductImage);
    const ground = String(options.ground ?? spec.ground ?? false) === 'true';
    const element = ground ? kit.React.createElement(kit.FileGround, null, root) : root;
    const [frameWidth, frameHeight] = framed ? ratios[root.props.ratio] ?? ratios.portrait : [];
    const width = Number(options.width ?? spec.width ?? frameWidth ?? 390);
    const requestedHeight = options.height ?? spec.height ?? (framed && !ground ? frameHeight : 'auto');
    return { element, width, height: requestedHeight === 'auto' ? 'auto' : Number(requestedHeight), ground, css };
}

// The page renders once to static markup on a screen of the requested width, so a component reading a media query while it renders sees that screen; queries on anything else (motion, colour scheme) do not match.
export function staticMediaQuery(query, width) {
    const matchesTerm = (term) => {
        if (/^(only\s+)?(all|screen)$/.test(term)) return true;
        const bound = term.match(/^\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)$/);
        return Boolean(bound) && (bound[1] === 'min' ? width >= Number(bound[2]) : width <= Number(bound[2]));
    };
    const matches = query.split(',').some((list) => list.trim().split(/\s+and\s+/).every((term) => matchesTerm(term.trim())));
    return { matches, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false };
}

async function loadComposition(options, workDir) {
    if (options.project) {
        const { App, css } = await loadProjectApp(path.resolve(options.project), workDir);
        const root = kit.React.createElement(kit.FileRouter, null, kit.React.createElement(App));
        const composition = finish(root, { options, spec: {}, css });
        globalThis.window = { instinctFile: { initialRoute: options.route ?? '/', route() {}, asset: (asset) => asset }, matchMedia: (query) => staticMediaQuery(query, composition.width) };
        return composition;
    }
    if (options.module) {
        const mod = await import(pathToFileURL(path.resolve(options.module)).href);
        return finish(mod.default(kit), { options, spec: {}, css: '' });
    }
    if (!options.spec) fail('--project <dir>, --spec <file.json> or --module <file.mjs> is required');
    const spec = JSON.parse(readFileSync(options.spec, 'utf8'));
    if (!spec.root) fail('spec.root is required');
    return finish(toElement(spec.root, []), { options, spec, css: '' });
}

async function loadProjectApp(projectDir, workDir) {
    const entry = ['src/App.tsx', 'src/App.jsx', 'src/App.ts', 'src/App.js'].map((candidate) => path.join(projectDir, candidate)).find(existsSync);
    if (!entry) fail(`${projectDir} has no src/App.tsx; a File project exports its composition as App from that file`);
    const esbuild = await loadEsbuild();
    const kitImport = JSON.stringify(kitPath);
    const shims = {
        react: `import { React } from ${kitImport}; export default React; export const { ${reactNames.join(', ')} } = React;`,
        'react/jsx-runtime': `import { jsxRuntime } from ${kitImport}; export const { jsx, jsxs, Fragment } = jsxRuntime;`,
        'react/jsx-dev-runtime': `import { jsxRuntime } from ${kitImport}; export const { jsx, jsxs, Fragment } = jsxRuntime; export const jsxDEV = jsxRuntime.jsx;`,
        '@instinct/files': `export * from ${kitImport};`,
    };
    const outdir = path.join(workDir, 'app');
    try {
        await esbuild.build({
            entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', target: ['node20'], jsx: 'automatic', outdir, outExtension: { '.js': '.mjs' }, logLevel: 'silent',
            define: { 'process.env.NODE_ENV': '"production"' },
            loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.webp': 'dataurl', '.gif': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
            plugins: [{ name: 'files-kit', setup(plugin) {
                plugin.onResolve({ filter: /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|@instinct\/files)$/ }, (resolveArgs) => ({ path: resolveArgs.path, namespace: 'files-kit' }));
                plugin.onResolve({ filter: /^react-dom(\/.*)?$/ }, () => ({ path: 'react-dom', namespace: 'files-kit' }));
                plugin.onLoad({ filter: /.*/, namespace: 'files-kit' }, (loadArgs) => ({ contents: shims[loadArgs.path] ?? 'export const createRoot = () => ({ render() {} }); export default {};', loader: 'js', resolveDir: here }));
                plugin.onResolve({ filter: /kit\.mjs$/ }, (resolveArgs) => (resolveArgs.path === kitPath ? { path: kitPath, external: true } : undefined));
            } }],
        });
    } catch (error) {
        fail(`Could not compile ${entry}: ${error.errors?.map((e) => `${e.location?.file ?? ''}:${e.location?.line ?? ''} ${e.text}`).join('; ') ?? error.message}`);
    }
    const mod = await import(pathToFileURL(path.join(outdir, 'App.mjs')).href);
    const App = mod.App ?? mod.default;
    if (typeof App !== 'function') fail(`${entry} must export an App component (export function App)`);
    const bundled = existsSync(path.join(outdir, 'App.css')) ? readFileSync(path.join(outdir, 'App.css'), 'utf8') : '';
    const pageStyles = path.join(projectDir, 'src', 'style.css');
    const page = existsSync(pageStyles) ? readFileSync(pageStyles, 'utf8') : '';
    return { App, css: page && !bundled.includes(page.trim().slice(0, 200)) ? `${bundled}\n${page}` : bundled };
}

async function renderPage(session, url, { width, height, ground, scale, project, clips }) {
    const { cdp } = session;
    const { sessionId, page } = await cdp.openPage();
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    const blockedImages = new Set();
    cdp.on('Fetch.requestPaused', sessionId, (params) => {
        const blockedImage = project && params.resourceType === 'Image' && !params.request.url.startsWith('data:') && !params.request.url.startsWith('blob:');
        if (blockedImage) blockedImages.add(params.request.url);
        const decision = !blockedImage && allowedRequest(params.request.url) ? page('Fetch.continueRequest', { requestId: params.requestId }) : page('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' });
        decision.catch(() => {});
    });
    if (!ground) await page('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await page('Emulation.setDeviceMetricsOverride', { width, height: height === 'auto' ? 100 : height, deviceScaleFactor: scale, mobile: false });
    await Promise.all([cdp.waitFor('Page.loadEventFired', sessionId), page('Page.navigate', { url })]);
    // Lazy images below a 100px measuring viewport would never start loading; make them eager, then wait a bounded time for fonts and images.
    await page('Runtime.evaluate', { expression: `document.querySelectorAll('img').forEach((img) => { img.loading = 'eager'; }); Promise.race([Promise.all([document.fonts.ready, ...[...document.images].map((img) => img.complete ? null : new Promise((done) => { img.onload = img.onerror = done; }))]), new Promise((done) => setTimeout(done, ${assetWaitMs}))]).then(() => true)`, awaitPromise: true });
    let finalHeight = height;
    if (height === 'auto') {
        const metrics = await page('Page.getLayoutMetrics');
        finalHeight = Math.ceil(metrics.cssContentSize.height);
        await page('Emulation.setDeviceMetricsOverride', { width, height: finalHeight, deviceScaleFactor: scale, mobile: false });
        await page('Runtime.evaluate', { expression: `Promise.race([Promise.all(Array.from(document.images, image => image.decode().catch(() => {}))), new Promise(done => setTimeout(done, ${assetWaitMs}))])`, awaitPromise: true });
    }
    const bytes = [];
    // Without --clips the one region is the whole page, whose height is known only once it is laid out.
    for (const { y, height: clipHeight } of clips ?? [{ y: 0, height: finalHeight }]) {
        const { data } = await page('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y, width, height: clipHeight, scale: 1 } });
        bytes.push(Buffer.from(data, 'base64'));
    }
    if (blockedImages.size) throw new Error(`Hosted File images must be bundled. Download the photos into the project, import them in TSX, and use the imported URLs. Unbundled images: ${[...blockedImages].slice(0, 10).join(', ')}`);
    if (project) {
        const { result } = await page('Runtime.evaluate', { expression: `Array.from(document.images).filter(image => !image.complete || image.naturalWidth === 0).map(image => image.currentSrc || image.src).slice(0, 10)`, returnByValue: true });
        if (result.value.length) throw new Error(`File images failed to load. Repair or remove them before building: ${result.value.join(', ')}`);
    }
    return { bytes, height: finalHeight };
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i];
        if (!key.startsWith('--')) fail(`Unexpected argument ${key}`);
        const name = key.slice(2);
        if (name === 'list') { out.list = true; continue; }
        out[name] = argv[++i];
    }
    return out;
}

export function toElement(node, trail = []) {
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((child, index) => toElement(child, [...trail, index]));
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') fail(`Node at ${trail.join('.') || 'root'} needs a "type"`);
    const isTag = /^[a-z]/.test(node.type);
    if (isTag && !allowedTags.has(node.type)) fail(`HTML tag "${node.type}" at ${trail.join('.') || 'root'} is not allowed in a spec; use the components from --list`);
    const component = isTag ? node.type : componentNames().includes(node.type) ? kit[node.type] : undefined;
    if (!component) fail(`Unknown component "${node.type}" at ${trail.join('.') || 'root'}. Run with --list to see the component names.`);
    const props = {};
    for (const [key, value] of Object.entries(node.props ?? {})) {
        if (key === 'dangerouslySetInnerHTML') continue;
        if (isTag && /^on[A-Z]/.test(key)) continue;
        if (isTag && urlProps.has(key) && !(typeof value === 'string' && allowedRequest(new URL(value, 'file:///spec/').href))) continue;
        props[key] = isNodeLike(value) ? toElement(value, [...trail, key]) : value;
    }
    const children = node.children === undefined ? [] : [].concat(node.children).map((child, index) => toElement(child, [...trail, 'children', index]));
    return kit.React.createElement(component, props, ...children);
}

function isNodeLike(value) {
    if (Array.isArray(value)) return value.some(isNodeLike);
    return Boolean(value) && typeof value === 'object' && typeof value.type === 'string' && ('props' in value || 'children' in value);
}

function document(body, { width, ground, css }) {
    const styles = pathToFileURL(path.join(here, 'styles.css')).href;
    const page = `body { width: ${width}px; }`;
    const projectCss = css ? `<style>${css.replace(/<\/style/gi, '<\\/style')}</style>` : '';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${styles}"><style>html, body { margin: 0; } html { background: ${ground ? tokens.colors.raised : 'transparent'}; } ${page}</style>${projectCss}</head><body>${body}</body></html>`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
    await main();
    process.exit(0);
}
