// The Files build shared by the hosted compiler (compiler.mjs) and the Files skill's snapshot (a copy in its page-kit),
// so a page builds or fails the same way in both. Callers pass esbuild and a plugin that resolves @instinct/files.
import fs from 'node:fs/promises';
import path from 'node:path';

const assetTypes = { images: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico'], fonts: ['woff2', 'woff', 'ttf', 'otf'], 'audio and video': ['mp4', 'mp3'], documents: ['pdf', 'zip', 'csv'] };
const assetExtensions = new Set(Object.values(assetTypes).flat().map((extension) => `.${extension}`));
const anyCaseAsset = new RegExp(`\\.(?:${[...assetExtensions].map((extension) => extension.slice(1)).join('|')})$`, 'i');
const textAssets = new Set(['.svg', '.csv']);
const kinds = Object.entries(assetTypes).map(([kind, extensions]) => `${kind} (${extensions.join(', ')})`);
const servedTypes = `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}`;
const supported = `Files can import ${servedTypes}. Add ?raw to import any text file as a string.`;
const codeFile = /\.(?:tsx|ts|jsx|js|mjs)$/;
const rasterImage = /\.(?:png|jpe?g|webp)$/i;
const missingMarker = '__instinctMissingImport:';
// The JSX factory of the missing-import probe, so a kit component counts only where it is a JSX tag.
const probeFactory = '__instinctJsx';
const noApp = 'src/App.tsx exports no App component. Export it as export function App() {…} or export default function App() {…}.';
const appMismatch = /^(?:No matching export in "src\/App\.[jt]sx?" for import "(?:App|default)"|Import "(?:App|default)" will always be undefined because the file "src\/App\.[jt]sx?" has no exports)$/;
const outside = 'Imports must remain inside source or approved dependencies.';
// An escaped backslash matches as a pair, so the sequence after it is not taken for an escape.
const escapes = /\\\\|\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|['"])/g;

// kit: { names, plugin, allowed(resolvedPath) }: the kit's export names, an esbuild plugin that resolves
// @instinct/files, and which resolved paths outside the project are approved. normalizeImage(bytes, extension) returns
// the bytes to emit for an imported raster image. Returns { files, diagnostics }; files is undefined when it failed.
export async function bundleSite({ esbuild, root, kit, nodePaths, normalizeImage }) {
    const names = await listFiles(root);
    const sources = Object.fromEntries(await Promise.all(names.filter((name) => codeFile.test(name) || name.endsWith('.css')).map(async (name) => [name, await fs.readFile(path.join(root, name), 'utf8')])));
    const mentions = new RegExp(`(?<![\\w$])(?:${['React', ...kit.names].join('|')})(?![\\w$])`, 'g');
    const served = new Set(names.filter((name) => name.startsWith('public/') && assetExtensions.has(path.extname(name).toLowerCase())).map((name) => name.slice('public/'.length)));
    const context = { esbuild, root, kit, nodePaths, normalizeImage, sources, mentions, served, exported: exportedNames(sources), assets: new Map() };
    let build = await run(context);
    const appImport = [...build.errors, ...build.warnings].find((message) => message.location?.file === 'src/main.tsx' && appMismatch.test(message.text));
    if (appImport) {
        const retry = await run(context, { file: path.join(root, appImport.text.match(/"(src\/App\.[jt]sx?)"/)[1]), missing: appImport.text.match(/"(App|default)"/)[1] });
        const shim = (message) => message.location?.file.startsWith('instinct-app:');
        const shimFailed = retry.errors.some(shim) || retry.warnings.some((message) => shim(message) && /will always be undefined/.test(message.text));
        const errors = retry.errors.filter((message) => !shim(message)).map((message) => ({ ...message, text: message.text.replaceAll(`"instinct-app:${root}/`, '"') }));
        build = { ...retry, errors: shimFailed ? [{ ...appImport, text: noApp }, ...errors] : errors, warnings: retry.warnings.filter((message) => !shim(message)) };
    }
    const warnings = build.warnings.filter((warning) => !warning.location || !/^(?:\.\.\/|\/|[\w-]+:)/.test(warning.location.file)).map((warning) => format(warning, 'warning: '));
    if (build.errors.length) return { diagnostics: [...build.errors.map((message) => format(explain(message, sources))), ...warnings] };
    const files = Object.fromEntries(build.outputFiles.map((file) => [path.relative(path.join(root, '.instinct-output'), file.path), file.contents]));
    for (const name of names.filter((name) => name.startsWith('public/')).map((name) => name.slice('public/'.length))) {
        if (!assetExtensions.has(path.extname(name).toLowerCase())) {
            warnings.push(`warning: public/${name} is not copied. A File serves only ${servedTypes}.`);
            continue;
        }
        const clash = Object.keys(files).find((emitted) => emitted === name || emitted.startsWith(`${name}/`) || name.startsWith(`${emitted}/`));
        if (clash || name.startsWith('_instinct/')) return { diagnostics: [`public/${name} clashes with the File's own ${clash ?? '_instinct/'}. Rename or move it.`, ...warnings] };
        files[name] = new Uint8Array(await fs.readFile(path.join(root, 'public', name)));
    }
    return { files, diagnostics: warnings };
}

// alias: { file, missing } serves main.tsx's import of src/App.tsx the export it lacks, App or default, from the other.
async function run(context, alias) {
    const { esbuild, root, kit, nodePaths, sources, served } = context;
    const plugin = { name: 'source-boundary', setup(build) {
        // A stylesheet's root path names a public/ file the File serves at its root, so it stays a URL in main.css.
        build.onResolve({ filter: /^\/[^/]/ }, (args) => {
            if (args.kind !== 'url-token') return undefined;
            let file = '';
            try { file = decodeURIComponent(args.path.slice(1).split(/[?#]/)[0]); } catch {}
            return served.has(file) ? { path: args.path, external: true } : { errors: [{ text: `${args.path} isn't a file in public/. A stylesheet's root path is the File root, where public/ files are copied.` }] };
        });
        build.onResolve({ filter: /^(?:https?:|data:|node:|\/\/)/ }, () => ({ errors: [{ text: 'Runtime imports and Node modules are unavailable. Use declared HTTPS fetch destinations for data.' }] }));
        build.onResolve({ filter: /\?(?:raw|url)$/ }, async (args) => {
            const [specifier, query] = args.path.split(/\?(?=(?:raw|url)$)/);
            const resolved = await build.resolve(specifier, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer });
            return resolved.errors.length ? resolved : { path: resolved.path, namespace: `instinct-${query}` };
        });
        build.onResolve({ filter: /^\.\/App(?:\.[jt]sx?)?$/ }, async (args) => {
            if (!alias || args.pluginData?.checked || args.importer !== `${root}/src/main.tsx`) return undefined;
            const resolved = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { checked: true } });
            return resolved.path === alias.file ? { path: resolved.path, namespace: 'instinct-app' } : resolved;
        });
        // Checked as a file loads, not as each import resolves: esbuild reads nothing the build hasn't approved.
        const own = (file) => file.startsWith(`${root}/`) && !file.slice(root.length).includes('/node_modules/');
        build.onLoad({ filter: /.*/ }, (args) => (['file', 'instinct-raw', 'instinct-url'].includes(args.namespace) && !own(args.path) && !kit.allowed(args.path) ? { errors: [{ text: outside }] } : undefined));
        build.onLoad({ filter: /.*/, namespace: 'instinct-app' }, (args) => ({ contents: `export * from ${JSON.stringify(args.path)};\nexport { ${alias.missing === 'App' ? 'default as App' : 'App as default'} } from ${JSON.stringify(args.path)};`, loader: 'js', resolveDir: root }));
        build.onLoad({ filter: /.*/, namespace: 'instinct-raw' }, async (args) => {
            const extension = path.extname(args.path).toLowerCase();
            if (assetExtensions.has(extension) && !textAssets.has(extension)) return { errors: [{ text: `${path.relative(root, args.path)} is binary, so ?raw can't import it as text. Import it without ?raw for its URL.` }] };
            return { contents: await fs.readFile(args.path), loader: 'text' };
        });
        build.onLoad({ filter: /.*/, namespace: 'instinct-url' }, async (args) => {
            if (!assetExtensions.has(path.extname(args.path).toLowerCase())) return { errors: [{ text: `${path.relative(root, args.path)} can't be served from a File. ${supported}` }] };
            return { contents: await loadAsset(context, args.path), loader: 'file' };
        });
        // Ahead of the mixed-case loader below, so a photo such as Photo.Jpg is normalized too.
        build.onLoad({ filter: rasterImage, namespace: 'file' }, async (args) => (context.normalizeImage && args.path.startsWith(`${root}/`) ? { contents: await loadAsset(context, args.path), loader: 'file' } : undefined));
        // The loader map covers lowercase and uppercase extensions; this serves the mixed-case rest, such as Report.Pdf.
        build.onLoad({ filter: anyCaseAsset, namespace: 'file' }, async (args) => {
            const extension = path.extname(args.path);
            return extension === extension.toLowerCase() || extension === extension.toUpperCase() ? undefined : { contents: await fs.readFile(args.path), loader: 'file' };
        });
        build.onLoad({ filter: codeFile, namespace: 'file' }, (args) => (sources[path.relative(root, args.path)] === undefined ? undefined : prepare(context, path.relative(root, args.path))));
    } };
    try {
        return await esbuild.build({
            absWorkingDir: root, bundle: true, outfile: path.join(root, '.instinct-output', 'main.js'), write: false, format: 'iife',
            stdin: { contents: `import './src/main.tsx';\n${sources['src/style.css'] === undefined ? '' : "import './src/style.css';\n"}`, resolveDir: root, sourcefile: '<entry>', loader: 'js' },
            platform: 'browser', target: ['es2022'], splitting: false, sourcemap: false, jsx: 'automatic', tsconfigRaw: {}, logLevel: 'silent', nodePaths,
            define: { 'process.env.NODE_ENV': '"production"' },
            loader: Object.fromEntries([...assetExtensions].flatMap((extension) => [[extension, 'file'], [extension.toUpperCase(), 'file']])),
            assetNames: 'assets/[hash]', publicPath: './', plugins: [kit.plugin, plugin],
        });
    } catch (error) {
        if (!error.errors) throw error;
        return error;
    }
}

// The onLoad result for one project file: undefined when it builds as written, its escape errors, or its source with
// the kit or React imports it uses without importing, plus a warning for each. A kit component (a capitalized name)
// counts only as a JSX tag, so browser globals such as Text keep their meaning elsewhere.
async function prepare(context, file) {
    const source = context.sources[file];
    const loader = { '.mjs': 'js' }[path.extname(file)] ?? path.extname(file).slice(1);
    const errors = /\.[jt]sx$/.test(file) ? await literalEscapes(context.esbuild, { file, source, loader }) : [];
    if (errors.length) return { errors };
    const imported = importedNames(source);
    const candidates = [...new Set(source.match(context.mentions))].filter((name) => !imported.has(name) && (name === 'React' || !/^[A-Z]/.test(name) || new RegExp(`<${name}[\\s/>]`).test(source)));
    if (!candidates.length) return undefined;
    let code;
    try {
        ({ code } = await context.esbuild.transform(source, { loader, jsx: 'transform', jsxFactory: probeFactory, jsxFragment: `${probeFactory}Fragment`, tsconfigRaw: {}, define: Object.fromEntries(candidates.map((name) => [name, JSON.stringify(missingMarker + name)])) }));
    } catch {
        return undefined;
    }
    const missing = candidates.filter((name) => code.includes(`${name === 'React' || !/^[A-Z]/.test(name) ? '' : `${probeFactory}(`}${JSON.stringify(missingMarker + name)}`));
    if (!missing.length) return undefined;
    const owned = missing.filter((name) => context.exported.has(name) && context.exported.get(name) !== file);
    if (owned.length) return { errors: owned.map((name) => ({ text: `${name} is used without an import, and ${context.exported.get(name)} exports its own ${name}. Import that one, or import ${name} from '@instinct/files'.`, location: firstUse(file, source, name) })) };
    const kitNames = missing.filter((name) => name !== 'React');
    // Imports are hoisted, so appending them leaves every line and column of the author's source where it was.
    const imports = `${missing.includes('React') ? "\nimport React from 'react';" : ''}${kitNames.length ? `\nimport { ${kitNames.join(', ')} } from '@instinct/files';` : ''}`;
    const warnings = missing.map((name) => ({ text: `${name} is used without an import, so the build imported it from ${name === 'React' ? "react. Add import React from 'react'." : `@instinct/files. Add ${name} to the import from '@instinct/files'.`}`, location: firstUse(file, source, name) }));
    return { contents: source + imports, loader, warnings };
}

// Type-only imports bind no value, so a component imported with one still needs its import.
function importedNames(source) {
    const names = new Set();
    for (const [, clause] of source.matchAll(/^\s*import\s+([^'";]+?)\s+from\s*['"]/gm)) {
        if (/^type\s/.test(clause)) continue;
        for (const part of clause.split(/[{},]/).map((part) => part.trim())) if (part && !/^type\s/.test(part)) names.add(part.split(/\s+as\s+/).pop());
    }
    return names;
}

async function listFiles(directory, prefix = '') {
    const names = [];
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'node_modules') names.push(...await listFiles(path.join(directory, entry.name), `${prefix}${entry.name}/`));
        else if (entry.isFile()) names.push(`${prefix}${entry.name}`);
    }
    return names;
}

// The file that exports each name from its top level: a missing import of one of these is the author's own, not the
// kit's. A name declared without an export, or inside a function, can't be imported, so it leaves the kit's in place.
// public/ holds files served as they are, such as vendored scripts, so its names are not the page's.
function exportedNames(sources) {
    const names = new Map();
    const add = (name, file) => { if (/^[A-Za-z_$][\w$]*$/.test(name) && !names.has(name)) names.set(name, file); };
    for (const [file, source] of Object.entries(sources)) {
        if (!codeFile.test(file) || file.startsWith('public/')) continue;
        for (const [, name] of source.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|enum)\s+([A-Za-z_$][\w$]*)/gm)) add(name, file);
        for (const [, pattern] of source.matchAll(/^export\s+(?:const|let|var)\s+([{[][^=]*?[}\]])\s*=/gm)) for (const part of pattern.slice(1, -1).split(',')) add(part.split(':').pop().split('=')[0].replace('...', '').trim(), file);
        for (const [, list] of source.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const part of list.split(',')) if (!/^\s*type\s/.test(part)) add(part.split(/\s+as\s+/).pop().trim(), file);
    }
    return names;
}

// A JSX tag first, else the first mention outside an import, a comment or a type declaration.
function firstUse(file, source, name) {
    const uses = [...source.matchAll(new RegExp(`(?<![\\w$.])${name}(?![\\w$])`, 'g'))].filter((match) => !/^\s*import\b|(?<!:)\/\/|\b(?:type|interface)\s+$/.test(source.slice(source.lastIndexOf('\n', match.index) + 1, match.index).replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""')));
    const use = uses.find((match) => source[match.index - 1] === '<') ?? uses[0];
    return use && location(file, source, use.index);
}

// JSX text and attribute strings keep backslashes, so \u2019 or \' shows on the page as typed. Each backslash sequence
// is swapped for a private-use escape: one that survives the transform still backslashed sat in JSX. The private-use
// area holds 6400 of them, so a file with more is probed in batches, with the other batches' \u escapes made \u0000
// so a private-use escape the author wrote can't pass for a probe.
async function literalEscapes(esbuild, { file, source, loader }) {
    const found = [...source.matchAll(escapes)].filter((match) => match[0] !== '\\\\');
    const literal = [];
    for (let start = 0; start < found.length && literal.length < 20; start += 6400) {
        let probe = '';
        let last = 0;
        found.forEach((match, i) => {
            const swap = i >= start && i < start + 6400 ? `\\u${(0xe000 + i - start).toString(16)}` : match[0].startsWith('\\u') ? '\\u0000' : match[0];
            probe += `${source.slice(last, match.index)}${swap}`;
            last = match.index + match[0].length;
        });
        let code;
        try {
            ({ code } = await esbuild.transform(probe + source.slice(last), { loader, jsx: 'automatic', tsconfigRaw: {} }));
        } catch {
            return [];
        }
        const survived = new Set(code.match(/\\\\u[ef][0-9a-f]{3}/g)?.map((escape) => start + parseInt(escape.slice(3), 16) - 0xe000));
        literal.push(...found.filter((_, i) => survived.has(i)));
    }
    return literal.slice(0, 20).map((match) => ({ text: escapeFix(match[0]), location: location(file, source, match.index) }));
}

function escapeFix(sequence) {
    if (sequence === "\\'" || sequence === '\\"') return `JSX shows the backslash in ${sequence} as typed, because JSX text and attribute strings don't decode escapes. Delete the backslash. Inside a "…" attribute, use curly quotes (“ ”) or write the value as {'…'}.`;
    const character = String.fromCodePoint(parseInt(sequence.slice(2), 16));
    return `JSX shows ${sequence} as typed, because JSX text and attribute strings don't decode escapes. Type ${character} itself, or write {'${sequence}'}.`;
}

function explain(message, sources) {
    const noLoader = message.text.match(/^No loader is configured for "([^"]+)" files: (.*)$/);
    if (noLoader) return { ...message, text: `${noLoader[2]} can't be imported. ${supported}` };
    const kitImport = message.text.match(/^No matching export in "[^"]+" for import "([^"]+)"$/);
    if (kitImport && importedFrom(message.location, sources) === '@instinct/files') return { ...message, text: `@instinct/files has no export named ${kitImport[1]}. Use a name from the files skill's references/design/components.md.` };
    if (!message.location?.lineText || sources[message.location.file] === undefined) return message;
    const early = earlyQuote(message.location);
    return early ? { ...message, notes: [{ text: early }, ...message.notes] } : message;
}

// The specifier of the import a diagnostic points into, read from the location onward so a multiline import counts.
function importedFrom({ file, line, column, lineText }, sources) {
    const lines = sources[file]?.split('\n') ?? [lineText];
    const rest = [Buffer.from(lineText).subarray(column).toString(), ...lines.slice(sources[file] === undefined ? 1 : line)].join('\n');
    return rest.match(/\bfrom\s*['"]([^'"]+)['"]/)?.[1];
}

// A quote that runs straight into a letter, right where esbuild stopped, ended its string early: 'Today's' stops at
// the s, and detail="the "best" one" stops at the quote after best.
function earlyQuote({ lineText, column }) {
    const at = Buffer.from(lineText).subarray(0, column).toString().length;
    const letter = /[\p{L}\p{N}]/u;
    let quote = lineText[at - 1];
    let close = at - 1;
    if (!(`'"`.includes(quote) && letter.test(lineText[at] ?? ''))) {
        quote = lineText[at];
        close = lineText.lastIndexOf(quote, at - 1);
        if (!`'"`.includes(quote) || close < 0 || !letter.test(lineText[at - 1] ?? '') || !letter.test(lineText[close + 1] ?? '')) return undefined;
    }
    const after = lineText.slice(close + 1).match(/^[\p{L}\p{N}]*/u)[0];
    const word = lineText.slice(0, close).match(/[\p{L}\p{N}]*$/u)[0] + quote + after;
    if (quote === "'") return `The apostrophe in ${word} ends the '…' string early. Write it as a typographic apostrophe (${word.replace("'", '’')}), or quote the string with "…".`;
    return `The " before ${after} ends the "…" string early. Use curly quotes (“ ”) inside it, or quote it with '…'. In a JSX attribute, write the value as {'…'}.`;
}

function location(file, source, index) {
    const before = source.slice(0, index).split('\n');
    return { file, line: before.length, column: Buffer.byteLength(before.at(-1)) };
}

function format(message, kind = '') {
    const where = (at) => (at ? `${at.file}:${at.line}:${at.column + 1}: ` : '');
    return [`${where(message.location)}${kind}${message.text}`, ...(message.notes ?? []).filter((note) => !/^The plugin ".*" was triggered by this import$/.test(note.text)).map((note) => `  ${where(note.location)}${note.text}`)].join('\n');
}

async function loadAsset(context, file) {
    if (!context.assets.has(file)) context.assets.set(file, fs.readFile(file).then((data) => (context.normalizeImage && rasterImage.test(file) ? context.normalizeImage(data, path.extname(file).slice(1).toLowerCase()) : data)));
    return context.assets.get(file);
}
