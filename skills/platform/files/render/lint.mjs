// Scans a File project's source for patterns that build but break in the hosted viewer or on the page, before any
// screenshot: APIs the viewer sandbox blocks, viewport assumptions the auto-height frame breaks, path strings that name
// no file in public/, imports the build accepts without honoring, entities that show as typed, and copy against the
// writing rules. Imports are the build's (page-kit/bundle.mjs), which reports a broken one at its file and line. It
// lexes JS, TS, JSX and CSS rather than matching raw text, so it knows a JSX child (where &amp; is decoded) from a JS
// string (where it is not), and needs nothing beyond Node.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const assetExtension = '(?:png|jpe?g|webp|gif|svg|avif|ico|bmp|heic|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|aac|pdf|csv|xlsx?|docx?|pptx?|zip|json|txt|html?|glb|gltf|woff2?|ttf|otf)';
const localAsset = new RegExp(`^(?:\\.{1,2}/|/(?!/))[^\\s?#*]*\\.${assetExtension}(?:[?#]\\S*)?$`, 'i');
const bareAsset = new RegExp(`^[^\\s:/][^\\s:]*\\.${assetExtension}(?:[?#]\\S*)?$`, 'i');
const cssAsset = new RegExp(`url\\(\\s*['"]?((?:\\.{1,2}/|/(?!/))[^'")\\s]+\\.${assetExtension})`, 'i');
const assetAttributes = new Set(['src', 'href', 'poster', 'srcSet']);
const viewportUnit = /(?<![\w.-])-?\d*\.?\d+[dsl]?vh\b/i;
const stickyOffset = /^(?:top|bottom|inset|inset-?block(?:-?start|-?end)?)$/i;
const entity = /&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,7});/i;
const markup = /<\/?[a-z!][^>]*>/i;
const emDash = /\u2014/;
const curlyQuote = /[\u2018\u2019\u201c\u201d]/;
const straight = { '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2014': '-' };
const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '\u2014', ndash: '\u2013', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c', hellip: '\u2026', middot: '\u00b7' };
const simpleEscapes = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
const exprKeywords = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await', 'default']);
const sandboxDialogs = new Map([
    ['confirm', { problem: 'confirm() is blocked by the viewer sandbox: it returns false at once, so the action it guards never runs', fix: 'ask in the page instead, such as a second tap or an inline Yes and Cancel' }],
    ['alert', { problem: 'alert() is blocked by the viewer sandbox, so its message never shows', fix: 'show the message in the page' }],
    ['prompt', { problem: 'prompt() is blocked by the viewer sandbox: it returns null at once, so the answer never arrives', fix: 'take the answer from an input on the page' }],
]);
const storageApis = ['localStorage', 'sessionStorage', 'indexedDB'];
const browserGlobals = new Set([...sandboxDialogs.keys(), ...storageApis]);
// Strings handed to these calls are patterns, separators or log lines, not page copy.
const nonCopyCalls = new Set(['replace', 'replaceAll', 'split', 'includes', 'indexOf', 'lastIndexOf', 'startsWith', 'endsWith', 'RegExp', 'test', 'match', 'matchAll', 'search', 'log', 'warn', 'error', 'info', 'debug']);
// Report order: what breaks the page outright first, writing rules last.
const rank = new Map(['sandbox-dialog', 'form-submit', 'storage', 'unsupported-import', 'asset-path', 'viewport-unit', 'fixed-position', 'sticky-position', 'html-entity', 'em-dash', 'curly-quote'].map((rule, index) => [rule, index]));
// Findings that quote the page's text or a path group by their fix; the rest by what they found.
const groupedByFix = new Set(['asset-path', 'em-dash', 'curly-quote']);

export function lintProject(project) {
    const files = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
            if (entry.isDirectory()) walk(full);
            // Minified files are vendored libraries, not the page's own source.
            else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|css)$/.test(entry.name) && !/\.d\.ts$|\.min\./.test(entry.name)) files.push({ path: path.relative(project, full), text: readFileSync(full, 'utf8') });
        }
    };
    walk(path.join(project, 'src'));
    const served = new Set();
    const collect = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) collect(path.join(dir, entry.name));
            else if (entry.isFile()) served.add(path.relative(path.join(project, 'public'), path.join(dir, entry.name)).split(path.sep).join('/'));
        }
    };
    if (existsSync(path.join(project, 'public'))) collect(path.join(project, 'public'));
    return lintSources(files, served);
}

// served holds the paths under public/, which the File serves from its root. Each finding is { file, line, rule,
// problem, fix }.
export function lintSources(files, served) {
    const findings = [];
    for (const file of files) {
        const report = (line, finding) => findings.push({ file: file.path, line, ...finding });
        if (file.path.endsWith('.css')) checkCss(file.text, 1, report);
        else checkScript(scanScript(file.text, /\.[jt]sx$/.test(file.path)), served, report);
    }
    return findings.sort((a, b) => rank.get(a.rule) - rank.get(b.rule) || a.file.localeCompare(b.file) || a.line - b.line);
}

export function describeFindings(findings) {
    const groups = new Map();
    for (const finding of findings) {
        const key = [finding.rule, finding.file, groupedByFix.has(finding.rule) ? '' : finding.problem, finding.fix].join('\n');
        if (!groups.has(key)) groups.set(key, { ...finding, lines: new Set() });
        groups.get(key).lines.add(finding.line);
    }
    return [...groups.values()].map(({ file, lines, problem, fix }) => {
        const places = [...lines];
        return `${file}:${places.slice(0, 4).join(', ')}${places.length > 4 ? ` (+${places.length - 4} more)` : ''}: ${problem}. Fix: ${fix}.`;
    });
}

function lineIndex(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
    return (offset) => {
        let low = 0, high = starts.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (starts[middle] <= offset) low = middle;
            else high = middle - 1;
        }
        return low + 1;
    };
}

// Tokens: name, punct, number and regex carry `value`; string and template (one per quasi) carry `value` (cooked) and
// `raw`, and a template's quasis share `whole`, the literal with each substitution as a placeholder; jsxOpen carries
// `tag` and `attrs`; jsxAttr is a quoted attribute value and jsxText a run of JSX children text, both raw. Every token
// knows its line, the JSX attribute whose expression holds it (`attr`), and whether it sits in <code> or <pre>.
function scanScript(source, jsx) {
    const tokens = [];
    const lineAt = lineIndex(source);
    // Positions where `<` did not read as JSX: each is tried once, not again from every enclosing attempt.
    const failed = new Set();
    let i = 0, attr = null, code = false;
    const push = (token) => {
        token.line = lineAt(token.start);
        token.attr = attr;
        token.code = code;
        tokens.push(token);
        return token;
    };
    const read = (pattern) => { pattern.lastIndex = i; return pattern.exec(source)?.[0] ?? ''; };
    const isValue = (token) => Boolean(token) && ((token.type === 'name' && !exprKeywords.has(token.value)) || ['number', 'string', 'template', 'regex', 'jsx'].includes(token.type) || [')', ']'].includes(token.value));
    // After `return` or an operator, `/` opens a regex and `<` an element; `rooms.new / 2` and `total! / 2` divide.
    const startsExpression = (last, before) => {
        if (!last) return true;
        if (last.type === 'name') return exprKeywords.has(last.value) && before?.value !== '.' && before?.value !== '?.';
        if (last.type !== 'punct') return false;
        if (last.value === '!') return !isValue(before);
        return ![')', ']', '++', '--'].includes(last.value);
    };
    const fail = () => new Error(`Unexpected source at line ${lineAt(i)}`);
    const skipSpace = () => { i += read(/(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))*/y).length; };
    const escaped = () => (source.startsWith('\r\n', i + 1) ? 3 : 2);
    const string = () => {
        const start = i++;
        while (i < source.length && source[i] !== source[start] && source[i] !== '\n') i += source[i] === '\\' ? escaped() : 1;
        const raw = source.slice(start + 1, i++);
        return push({ type: 'string', value: cook(raw), raw, start });
    };
    const template = () => {
        const parts = [];
        let start = ++i;
        for (;;) {
            while (i < source.length && source[i] !== '`' && !source.startsWith('${', i)) i += source[i] === '\\' ? escaped() : 1;
            const raw = source.slice(start, i);
            parts.push(push({ type: 'template', value: cook(raw), raw, start }));
            if (!source.startsWith('${', i)) break;
            i += 2;
            script(true);
            start = ++i;
        }
        i++;
        const whole = parts.map((part) => part.raw).join('0');
        const shape = { css: looksLikeCss(whole), markup: markup.test(whole) };
        parts.forEach((part, index) => Object.assign(part, { whole, first: index === 0, part: parts.length > 1, ...shape }));
    };
    const regex = () => {
        const start = i++;
        let inClass = false;
        while (i < source.length && source[i] !== '\n' && (inClass || source[i] !== '/')) {
            if (source[i] === '\\') i++;
            else if (source[i] === '[') inClass = true;
            else if (source[i] === ']') inClass = false;
            i++;
        }
        i++;
        while (/[a-z]/i.test(source[i] ?? '')) i++;
        return push({ type: 'regex', value: source.slice(start, i), start });
    };
    const jsxName = () => read(/[A-Za-z_$][\w$.:-]*/y);
    const expression = (context) => {
        const outer = attr;
        attr = context;
        i++;
        script(true);
        i++;
        attr = outer;
    };
    const element = () => {
        const start = i++;
        skipSpace();
        if (source[i] === '>') {
            i++;
            children();
            return;
        }
        const tag = jsxName();
        if (!tag) throw fail();
        i += tag.length;
        const open = push({ type: 'jsxOpen', tag, attrs: [], start });
        if (source[i] === '<') for (let depth = 0; i < source.length; i++) {
            if (source[i] === '<') depth++;
            if (source[i] === '>' && --depth === 0) {
                i++;
                break;
            }
        }
        for (;;) {
            skipSpace();
            if (source.startsWith('/>', i)) {
                i += 2;
                return;
            }
            if (source[i] === '>') {
                i++;
                break;
            }
            if (source[i] === '{') {
                expression({ tag, name: '...' });
                continue;
            }
            const name = jsxName();
            if (!name) throw fail();
            const attribute = { tag, name, line: lineAt(i) };
            open.attrs.push(attribute);
            i += name.length;
            skipSpace();
            if (source[i] !== '=') continue;
            i++;
            skipSpace();
            if (source[i] === '"' || source[i] === "'") {
                const end = source.indexOf(source[i], i + 1);
                if (end === -1) throw fail();
                push({ type: 'jsxAttr', tag, name, raw: source.slice(i + 1, end), start: i + 1 });
                i = end + 1;
            } else if (source[i] === '{') expression(attribute);
            else if (source[i] === '<') element();
            else throw fail();
        }
        const wasCode = code;
        code ||= tag === 'code' || tag === 'pre';
        children();
        code = wasCode;
    };
    const children = () => {
        const content = [];
        for (;;) {
            if (i >= source.length) throw fail();
            if (source[i] === '<') {
                let after = i + 1;
                while (/\s/.test(source[after] ?? '')) after++;
                if (source[after] === '/') {
                    const end = source.indexOf('>', i);
                    if (end === -1) throw fail();
                    i = end + 1;
                    // An element whose only content is one run of text, such as <td>—</td>.
                    if (content.length === 1 && content[0].type === 'jsxText') content[0].alone = true;
                    return;
                }
                content.push({ type: 'element' });
                element();
            } else if (source[i] === '{') {
                content.push({ type: 'expression' });
                expression(null);
            } else {
                const start = i;
                while (i < source.length && !'<{>}'.includes(source[i])) i++;
                // `>` and `}` are invalid in JSX text, so a TypeScript generic read as an element fails here, not at the end of the file.
                if (source[i] === '>' || source[i] === '}') throw fail();
                const text = push({ type: 'jsxText', raw: source.slice(start, i), start });
                if (text.raw.trim()) content.push(text);
            }
        }
    };
    const script = (nested) => {
        let depth = 0, last = null, before = null;
        const step = (token) => {
            before = last;
            last = token;
        };
        while (i < source.length) {
            const c = source[i];
            if (/\s/.test(c) || source.startsWith('//', i) || source.startsWith('/*', i)) skipSpace();
            else if (c === '"' || c === "'") step(string());
            else if (c === '`') {
                template();
                step({ type: 'template' });
            } else if (/\d/.test(c) || (c === '.' && /\d/.test(source[i + 1] ?? ''))) {
                const number = read(/(?:0[xob][\da-f_]+|[\d_]*\.?[\d_]+(?:e[+-]?\d+)?)n?/iy);
                step(push({ type: 'number', value: number, start: i }));
                i += number.length;
            } else if (/[A-Za-z_$\u0080-\uffff]/.test(c)) {
                const name = read(/[\w$\u0080-\uffff]+/y);
                step(push({ type: 'name', value: name, start: i }));
                i += name.length;
            } else if (c === '<' && jsx && !failed.has(i) && startsExpression(last, before) && /[A-Za-z_$>]/.test(source[i + 1] ?? '')) {
                // A TypeScript generic such as `request: <T>(path: string) => T` also opens with `<` where an
                // expression could start; when it does not read as JSX, it is read again as script.
                const saved = { i, length: tokens.length, attr, code };
                try {
                    element();
                    step({ type: 'jsx' });
                } catch {
                    ({ attr, code } = saved);
                    failed.add(saved.i);
                    i = saved.i + 1;
                    tokens.length = saved.length;
                    step(push({ type: 'punct', value: '<', start: saved.i }));
                }
            } else if (c === '}' && depth === 0 && nested) return;
            else if (c === '/' && startsExpression(last, before)) step(regex());
            else {
                const punct = read(/=>|\.\.\.|\?\.(?!\d)|\+\+|--|[^\s]/y);
                if (punct === '{') depth++;
                if (punct === '}') depth--;
                step(push({ type: 'punct', value: punct, start: i }));
                i += punct.length;
            }
        }
        if (nested) throw fail();
    };
    // A file the lexer cannot follow still reports what it read up to there; the build names the syntax error.
    try {
        script(false);
    } catch {}
    return tokens;
}

function character(point) {
    return point <= 0x10ffff ? String.fromCodePoint(point) : undefined;
}

function cook(raw) {
    if (!raw.includes('\\')) return raw;
    return raw.replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]+)\}|(\r\n|[\s\S]))/g, (match, x, u, braced, other) => {
        if (other === undefined) return character(parseInt(x ?? u ?? braced, 16)) ?? match;
        if (/^[\r\n\u2028\u2029]/.test(other)) return '';
        return Object.hasOwn(simpleEscapes, other) ? simpleEscapes[other] : other;
    });
}

function decodeEntities(text) {
    return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, decimal, hex, name) => {
        if (name) return Object.hasOwn(named, name) ? named[name] : match;
        return character(parseInt(decimal ?? hex, decimal ? 10 : 16)) ?? match;
    });
}

function checkScript(tokens, served, report) {
    const at = (index) => tokens[index] ?? {};
    const is = (index, type, value) => at(index).type === type && (value === undefined || at(index).value === value);
    const closers = new Map();
    const parent = [];
    // The comma or bracket that starts each token's list item, so a value finds its key without walking back.
    const segment = [];
    const byAttribute = new Map();
    const stack = [];
    const starts = [-1];
    for (const [index, token] of tokens.entries()) {
        parent[index] = stack.at(-1) ?? -1;
        segment[index] = starts.at(-1);
        if (token.attr && !byAttribute.has(token.attr)) byAttribute.set(token.attr, []);
        if (token.attr) byAttribute.get(token.attr).push(token);
        if (token.type !== 'punct') continue;
        if (['{', '(', '['].includes(token.value)) {
            stack.push(index);
            starts.push(index);
        } else if (['}', ')', ']'].includes(token.value) && stack.length) {
            closers.set(stack.pop(), index);
            starts.pop();
        } else if (token.value === ',') starts[starts.length - 1] = index;
    }
    // The `,` or `;` that ends each token's list item or statement, else its bracket's closer: where an arrow's expression body ends.
    const ends = [];
    const nextSeparator = new Map();
    for (let index = tokens.length - 1; index >= 0; index--) {
        ends[index] = nextSeparator.get(parent[index]) ?? closers.get(parent[index]) ?? tokens.length;
        if (is(index, 'punct', ',') || is(index, 'punct', ';')) nextSeparator.set(parent[index], index);
    }
    const block = (index) => {
        let open = parent[index];
        while (open !== -1 && !is(open, 'punct', '{')) open = parent[open];
        return open === -1 ? [0, tokens.length] : [open, closers.get(open) ?? tokens.length];
    };
    // The body of a function whose parameters close at `close`, past a return type such as `: Promise<{ ok: boolean }>`.
    // A type member such as `save(key: string): void }` has none: its enclosing `}` ends the search.
    const functionBody = (close) => {
        for (let k = close + 1; k < tokens.length && !is(k, 'punct', ';') && !is(k, 'punct', '}'); k++) {
            if (!is(k, 'punct', '{')) continue;
            if (![':', '<', ',', '|', '&', '(', '['].includes(at(k - 1).value)) return k;
            k = closers.get(k) ?? tokens.length;
        }
        return -1;
    };
    // Where the file binds a browser name itself, the name is its own there: an import in the whole file, a declaration
    // in its block (a var in its function), and a parameter, destructured or not, in its function's body.
    const bindings = new Map();
    const bind = (from, to, scope) => {
        for (let k = from; k < to; k++) if (is(k, 'name') && browserGlobals.has(at(k).value)) {
            if (!bindings.has(at(k).value)) bindings.set(at(k).value, []);
            bindings.get(at(k).value).push(scope);
        }
    };
    // The token after a type parameter list such as `<T extends { id: string }>`, or `open` when there is none.
    const pastTypeParameters = (open) => {
        if (!is(open, 'punct', '<')) return open;
        for (let k = open, depth = 0; k < tokens.length; k++) {
            if (is(k, 'punct', '<')) depth++;
            else if (is(k, 'punct', '>') && --depth === 0) return k + 1;
        }
        return open;
    };
    // A function's head always comes before a var inside it, so its body is known by the time the var is reached.
    const functionBodies = new Set();
    // A signature without a body, `save(key: string): void`, binds its parameters only in itself.
    const bindParameters = (open) => {
        if (!closers.has(open)) return;
        const body = functionBody(closers.get(open));
        if (body !== -1) functionBodies.add(body);
        bind(open, closers.get(open), [open, body === -1 ? closers.get(open) : closers.get(body) ?? tokens.length]);
    };
    const functionScope = (index) => {
        for (let open = parent[index]; open !== -1; open = parent[open]) if (functionBodies.has(open)) return [open, closers.get(open) ?? tokens.length];
        return [0, tokens.length];
    };
    for (const [index, token] of tokens.entries()) {
        if (token.type === 'name' && ['function', 'const', 'let', 'var', 'class'].includes(token.value)) {
            const named = is(index + 1, 'name');
            const next = pastTypeParameters(named ? index + 2 : index + 1);
            const scope = token.value === 'var' ? functionScope(index) : block(index);
            if (named) bind(index + 1, index + 2, scope);
            if (token.value === 'function') bindParameters(next);
            else if (closers.has(next) && !named) bind(next, closers.get(next), scope);
        }
        // A class or object method, `confirm<T>(prompt: T): boolean {`: a call is never followed by `{`, nor by a return type.
        if (token.type === 'name' && !['if', 'for', 'while', 'switch', 'catch', 'with', 'function'].includes(token.value) && ['{', '}', ';', ',', '*', 'async', 'static', 'get', 'set', 'public', 'private', 'protected', 'readonly', 'override'].includes(at(index - 1).value)) {
            const open = pastTypeParameters(index + 1);
            if (is(open, 'punct', '(') && ['{', ':'].includes(at((closers.get(open) ?? index) + 1).value)) bindParameters(open);
        }
        if (token.type === 'name' && token.value === 'import' && !is(index + 1, 'punct', '(') && !is(index + 1, 'punct', '.')) {
            let end = index + 1;
            while (end < tokens.length && !is(end, 'name', 'from') && !is(end, 'string')) end++;
            bind(index + 1, end, [0, tokens.length]);
        }
        if (token.type === 'punct' && token.value === '=>') {
            if (is(index + 1, 'punct', '{')) functionBodies.add(index + 1);
            const scope = [index, is(index + 1, 'punct', '{') ? closers.get(index + 1) ?? tokens.length : ends[index]];
            if (is(index - 1, 'name')) bind(index - 1, index, scope);
            else if (closers.get(parent[index - 1]) === index - 1) bind(parent[index - 1], index, scope);
        }
    }
    const member = (index) => is(index - 1, 'punct', '.') || is(index - 1, 'punct', '?.');
    const bound = (index) => (bindings.get(at(index).value) ?? []).some(([from, to]) => from <= index && index <= to);
    // An explicit window.confirm is always the browser's; a bare name is, unless the file binds that name around it.
    const browser = (index) => (member(index) ? ['window', 'globalThis', 'self'].includes(at(index - 2).value) : !bound(index));
    const inNonCopyCall = (index) => {
        for (let open = parent[index]; open !== -1; open = parent[open]) if (is(open, 'punct', '(') && nonCopyCalls.has(at(open - 1).value)) return true;
        return false;
    };
    // `type A = {` and `interface A extends B {` open a body of literal types, not values, as does an object type nested in one.
    const typeBody = (open) => {
        if (is(open - 1, 'punct', ':') && is(parent[open], 'punct', '{')) return typeBody(parent[open]);
        for (let k = open - 1; k >= 0 && at(k).line === at(open).line && !['{', '}', ';', ':', '(', ')'].includes(at(k).value); k--) {
            if ((is(k, 'name', 'type') || is(k, 'name', 'interface')) && (k === 0 || at(k - 1).line < at(k).line || ['{', '}', ';', 'export', 'declare'].includes(at(k - 1).value))) return true;
        }
        return false;
    };
    // The object key whose value is this token, directly or as a ternary branch: `position: open ? 'fixed' : 'static'`.
    // `'fixed' as const` is the same value.
    const propertyKey = (index) => {
        const next = at(is(index + 1, 'name', 'as') && is(index + 2, 'name', 'const') ? index + 3 : index + 1).value;
        if (!is(parent[index], 'punct', '{') || typeBody(parent[index]) || !(next === ',' || next === '}' || (next === ':' && is(index - 1, 'punct', '?')))) return undefined;
        const key = segment[index];
        return is(key + 2, 'punct', ':') ? at(key + 1).value : undefined;
    };
    const isKey = (index) => ['{', ',', ';'].includes(at(index - 1).value) && (is(index + 1, 'punct', ':') || (is(index + 1, 'punct', '?') && is(index + 2, 'punct', ':')));
    const specifier = (index) => is(index - 1, 'name', 'from') || is(index - 1, 'name', 'import') || (is(index - 1, 'punct', '(') && (is(index - 2, 'name', 'import') || is(index - 2, 'name', 'require')));
    // A string or attribute that is only an em dash is an empty-value placeholder; between two expressions it is copy.
    const copy = (line, text, placeholder) => {
        if (emDash.test(text) && !(placeholder && text.trim() === '\u2014')) report(line, { rule: 'em-dash', problem: `"${excerpt(text, emDash)}" has an em dash`, fix: 'use a hyphen (-) or rewrite the sentence' });
        if (curlyQuote.test(text)) report(line, { rule: 'curly-quote', problem: `"${excerpt(text, curlyQuote)}" has a curly quote`, fix: `use straight quotes (' and "), and double-quote any string that then holds an apostrophe` });
    };
    for (const [index, token] of tokens.entries()) {
        const { line } = token;
        // A dialog called as `confirm?.()` or `confirm!()` is still called.
        const paren = is(index + 1, 'punct', '(') ? index + 1 : (is(index + 1, 'punct', '?.') || is(index + 1, 'punct', '!')) && is(index + 2, 'punct', '(') ? index + 2 : -1;
        if (token.type === 'name' && sandboxDialogs.has(token.value) && paren !== -1 && browser(index)) {
            const after = at((closers.get(paren) ?? index) + 1).value;
            // `confirm() {` and `confirm(): boolean` define a method: a call is never followed by `{`, nor by `:` outside a ternary.
            const method = after === '{' || (after === ':' && !['?', 'case'].includes(at(index - 1).value));
            if (!method) report(line, { rule: 'sandbox-dialog', ...sandboxDialogs.get(token.value) });
        }
        if (token.type === 'name' && storageApis.includes(token.value) && browser(index) && !isKey(index)) report(line, { rule: 'storage', problem: `${token.value} throws a SecurityError in the viewer sandbox: unguarded, it blanks the page, and guarded, nothing is saved`, fix: 'keep device-local state with useLocalState from @instinct/files (File interactions), or in React state' });
        if (token.type === 'name' && token.value === 'import' && tokens.slice(index, index + 5).map((item) => item.value).join('') === 'import.meta.glob') report(line, { rule: 'unsupported-import', problem: 'import.meta.glob does not exist in the Files compiler', fix: 'import each file by name' });
        if (token.type === 'jsxOpen' && token.tag === 'form') {
            const submit = token.attrs.find((attribute) => attribute.name === 'onSubmit');
            if (submit && !preventsOnly(byAttribute.get(submit) ?? [])) report(submit.line, { rule: 'form-submit', problem: '<form onSubmit> never fires: the viewer sandbox blocks form submission', fix: 'run the handler from a type="button" onClick, and from an Enter keydown on the input' });
        }
        if (token.type === 'string' && specifier(index)) {
            // esbuild resolves a suffix it does not know by dropping it, so ?worker builds a plain module without an error.
            if (/\?(?:shared)?worker\b/.test(token.value)) report(line, { rule: 'unsupported-import', problem: `import "${token.value}" builds as a plain module: the Files compiler has no ${token.value.slice(token.value.indexOf('?'))} suffix, so no worker starts`, fix: 'import it without the suffix and call it on the page' });
            continue;
        }
        if ((token.type === 'string' || token.type === 'template') && !token.code) {
            const { value } = token;
            const whole = token.whole ?? token.raw;
            const css = token.css ?? looksLikeCss(whole);
            const inDialog = token.attr?.tag === 'dialog';
            const key = propertyKey(index);
            const html = token.attr?.name === 'dangerouslySetInnerHTML' || key === '__html';
            const prose = !css && !inNonCopyCall(index);
            if (css) {
                if (token.first !== false) checkCss(whole, line, report);
            } else if (!inDialog && /vh/i.test(value) && viewportUnit.test(value) && !key?.startsWith('--')) report(lineOf(token, viewportUnit), viewportFinding(value));
            if (!inDialog && token.type === 'string' && key === 'position') {
                const open = parent[index];
                const keys = tokens.slice(open + 1, closers.get(open)).filter((item, k, list) => ['name', 'string'].includes(item.type) && list[k + 1]?.value === ':').map((item) => item.value);
                const finding = positionFinding(value, keys);
                if (finding) report(line, finding);
            }
            // The whole value of its slot, or a ternary branch of it: a bare file name there is a path, and a lone em dash a
            // placeholder; as a lookup key or a piece joined with `+`, neither.
            const siblings = byAttribute.get(token.attr) ?? [];
            const lookup = is(index - 1, 'punct', '[') && (is(index - 2, 'name') || [')', ']'].includes(at(index - 2).value));
            const standalone = !token.part && !lookup && at(index - 1).value !== '+' && at(index + 1).value !== '+' && (!token.attr || ((siblings[0] === token || ['?', ':'].includes(at(index - 1).value)) && (siblings.at(-1) === token || at(index + 1).value === ':')));
            const attribute = token.attr && standalone ? token.attr.name : undefined;
            const assetPath = !token.part && checkAssetPath(value.trim(), attribute, line, served, report);
            const url = !assetPath && value.match(cssAsset)?.[1];
            if (url && !served.has(publicPath(url))) report(line, { rule: 'asset-path', problem: `url(${url}) names no file in public/`, fix: publicFix(url) });
            if (prose && !html && entity.test(value) && !(token.markup ?? markup.test(whole))) {
                const found = value.match(entity)[0];
                report(lineOf(token, entity), { rule: 'html-entity', problem: `${found} in a JS string shows as typed. Only JSX text and attributes decode entities`, fix: characterFix(decodeEntities(found), found) });
            }
            if (prose) token.raw.split('\n').forEach((text, offset) => copy(line + offset, cook(text), standalone));
        }
        if (token.type === 'jsxAttr') {
            checkAssetPath(token.raw, token.name, line, served, report);
            if (token.name !== 'download') copy(line, decodeEntities(token.raw), true);
        }
        if (token.type === 'jsxText' && !token.code) token.raw.split('\n').forEach((text, offset) => {
            if (text.trim()) copy(line + offset, decodeEntities(text.trim()), token.alone);
        });
    }
}

// `(event) => event.preventDefault()` only stops a submission the sandbox already blocks.
function preventsOnly(handler) {
    const arrow = handler.findIndex((token) => token.value === '=>');
    const parameter = handler.find((token) => token.type === 'name')?.value;
    const body = handler.slice(arrow + 1).filter((token) => token.type === 'name').map((token) => token.value);
    return arrow !== -1 && body.length === 2 && body[0] === parameter && body[1] === 'preventDefault';
}

function looksLikeCss(text) {
    return text.includes('{') && text.includes('}') && /[{;]\s*[a-z-]+\s*:/i.test(text);
}

// The line of the first match in a string or template token that may span lines.
function lineOf(token, pattern) {
    const index = token.raw.search(pattern);
    return token.line + (index > 0 ? token.raw.slice(0, index).split('\n').length - 1 : 0);
}

function positionFinding(value, keys) {
    const position = value.replace(/!important/i, '').trim().toLowerCase();
    if (position === 'fixed') return { rule: 'fixed-position', problem: 'position: fixed pins to the hosted frame, which is as tall as the page, so it sits at the top or end of the page instead of on screen', fix: 'keep it in the page flow' };
    if (position === 'sticky' && keys.some((key) => stickyOffset.test(key))) return { rule: 'sticky-position', problem: 'position: sticky never sticks: the hosted frame grows to fit the page, so the page never scrolls inside it', fix: 'keep it in the page flow, or make it stick inside its own scrolling box' };
}

function viewportFinding(value) {
    return { rule: 'viewport-unit', problem: `${value.match(viewportUnit)[0]} measures the hosted frame, which grows to the page's full height`, fix: 'size it in px, or let its content set the height' };
}

// A path string's file under public/, which the File serves from its root, the way the page resolves it.
function publicPath(text) {
    const file = new URL(text, 'https://file.invalid/').pathname.slice(1);
    try {
        return decodeURIComponent(file);
    } catch {
        return file;
    }
}

function publicFix(text) {
    return `put it at public/${publicPath(text)}, or import it from src and pass the imported name`;
}

function checkAssetPath(text, attribute, line, served, report) {
    if (!localAsset.test(text) && !(assetAttributes.has(attribute) && bareAsset.test(text))) return false;
    if (!served.has(publicPath(text))) report(line, { rule: 'asset-path', problem: `"${text}" names no file in public/`, fix: publicFix(text) });
    return true;
}

function characterFix(decoded, original) {
    return decoded === original ? 'write the character itself' : `write the character itself (${straight[decoded] ?? decoded})`;
}

function excerpt(text, pattern) {
    const characters = [...text.replace(/\s+/g, ' ').trim()];
    const index = characters.findIndex((item) => pattern.test(item));
    const start = Math.max(0, index - 20);
    return `${start ? '…' : ''}${characters.slice(start, index + 20).join('')}${index + 20 < characters.length ? '…' : ''}`;
}

// Declarations in plain CSS and in CSS held in a JS string, with their enclosing rules. Print, @page and keyframes rules
// are exempt, where the viewport is the paper or the animation, and so are rules on a dialog or its backdrop, which the
// hosted runtime sizes to the visible screen.
function checkCss(text, firstLine, report) {
    const source = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
    const lineAt = lineIndex(source);
    const stack = [];
    let buffer = '', bufferStart = 0;
    const exempt = () => stack.some((block) => /@media\s+(?:only\s+)?print\b|@page\b|@keyframes\b/i.test(block.prelude)) || dialogRule(stack.at(-1).prelude);
    const declaration = () => {
        const text = buffer.trim();
        const line = firstLine + lineAt(bufferStart + buffer.search(/\S/)) - 1;
        buffer = '';
        if (!text) return;
        if (/^@import\b/i.test(text)) return;
        const match = text.match(/^([-\w]+)\s*:\s*([\s\S]*)$/);
        if (!match || !stack.length) return;
        stack.at(-1).declarations.push({ property: match[1].toLowerCase(), value: match[2], line });
        if (!exempt() && !match[1].startsWith('--') && viewportUnit.test(match[2])) report(line, viewportFinding(match[2]));
    };
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if (c === '"' || c === "'") {
            let end = i + 1;
            while (end < source.length && source[end] !== c && source[end] !== '\n') end += source[end] === '\\' ? 2 : 1;
            if (!buffer) bufferStart = i;
            buffer += source.slice(i, end + 1);
            i = end;
        } else if (c === '{') {
            stack.push({ prelude: buffer.trim(), declarations: [] });
            buffer = '';
        } else if (c === ';') declaration();
        else if (c === '}') {
            declaration();
            const block = stack.at(-1);
            if (block && !exempt()) for (const item of block.declarations) {
                const finding = item.property === 'position' && positionFinding(item.value, block.declarations.map((other) => other.property));
                if (finding) report(item.line, finding);
            }
            stack.pop();
        } else {
            if (!buffer) bufferStart = i;
            buffer += c;
        }
    }
}

// A rule whose every selector targets a dialog element or its backdrop.
function dialogRule(prelude) {
    return prelude.split(',').every((selector) => /(?:^|[\s>+~])dialog(?![-\w])[^\s>+~]*$|::?backdrop$/i.test(selector.trim()));
}
