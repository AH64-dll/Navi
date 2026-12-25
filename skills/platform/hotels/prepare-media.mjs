import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readMapTile, readNeighbourhoods } from './map-reader.mjs';
const project = process.argv[2];
if (!project) throw new Error('Usage: prepare-media.mjs /absolute/file-project');
const src = join(resolve(project), 'src');
const data = JSON.parse(readFileSync(join(src, 'hotels.json'), 'utf8'));
const failures = [];
const photos = {};
const previous = JSON.parse(readFileSync(join(src, 'hotel-media.json'), 'utf8'));
let totalBytes = 0;
const budget = 40 * 1024 * 1024;
mkdirSync(join(src, 'hotel-images'), { recursive: true });
async function download(url, maximum = 8 * 1024 * 1024) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hostname === 'localhost' || /^[\d.:\[\]]+$/.test(parsed.hostname) || parsed.hostname.endsWith('.local')) throw new Error('Expected a public HTTPS media URL');
    const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > maximum) { await reader.cancel(); throw new Error('Media exceeds size limit'); }
        chunks.push(value);
    }
    return { bytes: Buffer.concat(chunks) };
}
// The bytes, not the served content type, decide the photo format: CDNs mislabel images, and an error page served as one would fail the page check and block publication.
function photoExtension(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
}
// Hotels take turns so a long gallery cannot crowd the last hotels out of the asset limit; twelve photos each keep the page light on a phone.
const photosPerHotel = 12;
const galleries = new Map();
for (const option of data.options) for (const photo of option.photos) (galleries.get(option.propertyId) ?? galleries.set(option.propertyId, new Set()).get(option.propertyId)).add(photo.url);
const allUrls = [...new Set(Array.from({ length: photosPerHotel }, (_, turn) => [...galleries.values()].map(urls => [...urls][turn])).flat().filter(Boolean))];
const urls = allUrls.slice(0, 128);
if (allUrls.length > urls.length) failures.push({ kind: 'photo', error: `${allUrls.length - urls.length} photos omitted by asset count limit` });
for (let start = 0; start < urls.length; start += 6) await Promise.all(urls.slice(start, start + 6).map(async url => {
    try {
        const cached = previous.photos[url];
        const cachedBytes = cached && /^hotel-images\/[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(cached) && existsSync(join(src, cached)) ? readFileSync(join(src, cached)) : undefined;
        if (cachedBytes && photoExtension(cachedBytes)) { if (totalBytes + cachedBytes.length > budget) throw new Error('Media exceeds project budget'); totalBytes += cachedBytes.length; photos[url] = cached; return; }
        const { bytes } = await download(url);
        if (totalBytes + bytes.length > budget) throw new Error('Media exceeds project budget');
        const extension = photoExtension(bytes);
        if (!extension) throw new Error('Not a JPEG, PNG or WebP image');
        totalBytes += bytes.length;
        const file = `hotel-images/${createHash('sha256').update(bytes).digest('hex')}.${extension}`;
        writeFileSync(join(src, file), bytes);
        photos[url] = file;
    } catch (error) { failures.push({ kind: 'photo', url, error: error.message }); }
}));
function point(coordinates) {
    const latitude = coordinates.latitude * Math.PI / 180;
    return [(coordinates.longitude + 180) / 360, (1 - Math.log(Math.tan(latitude) + 1 / Math.cos(latitude)) / Math.PI) / 2];
}
class MapBudgetError extends Error {}
async function drawMap(template, extent, zoom) {
    const n = 2 ** zoom;
    const jobs = [];
    for (let x = Math.max(0, Math.floor(extent[0] * n)); x <= Math.min(n - 1, Math.floor(extent[2] * n)); x++) for (let y = Math.max(0, Math.floor(extent[1] * n)); y <= Math.min(n - 1, Math.floor(extent[3] * n)); y++) jobs.push({ x, y });
    const paths = [], neighbourhoods = [];
    let tileBytes = 0;
    let geometryBytes = 0;
    for (let start = 0; start < jobs.length; start += 6) await Promise.all(jobs.slice(start, start + 6).map(async ({ x, y }) => {
        const { bytes } = await download(template.replace('{z}', zoom).replace('{x}', x).replace('{y}', y));
        tileBytes += bytes.length;
        if (tileBytes > 16 * 1024 * 1024) throw new MapBudgetError('Map tiles exceed budget');
        const tilePaths = readMapTile(bytes, x, y, zoom);
        geometryBytes += tilePaths.reduce((size, path) => size + path.d.length, 0);
        if (geometryBytes > 12 * 1024 * 1024) throw new MapBudgetError('Map geometry exceeds budget');
        paths.push(...tilePaths);
        neighbourhoods.push(...readNeighbourhoods(bytes, x, y, zoom));
    }));
    paths.sort((a, b) => a.order - b.order);
    // WebKit sizes an unsized SVG from its viewBox and draws in limited precision, so world-unit coordinates (~1e-4 wide) render nothing on iPhone; draw in pixels instead.
    const size = 2048, pixels = size / (extent[2] - extent[0]);
    const toPixels = transform => { const [x, y, scale] = transform.match(/translate\(([^ ]+) ([^)]+)\) scale\(([^)]+)\)/).slice(1).map(Number); return `translate(${(x - extent[0]) * pixels} ${(y - extent[1]) * pixels}) scale(${scale * pixels})`; };
    // A tile's segments of one stroke style draw as one shape, and a geometry drawn twice (a major road's casing and fill) is stored once, so a phone parses and paints a few hundred elements instead of tens of thousands. Filled areas keep one shape per feature so each keeps its own holes.
    const groups = new Map();
    for (const path of paths) {
        const key = [path.order, path.transform, path.fill, path.stroke, path.width].join('|');
        if (!groups.has(key)) groups.set(key, { ...path, ds: [] });
        groups.get(key).ds.push(path.d);
    }
    const shapes = new Map();
    let defs = '', body = '';
    for (const group of groups.values()) {
        const transform = toPixels(group.transform);
        if (!group.stroke) {
            body += '<g transform="' + transform + '" fill="' + group.fill + '" fill-rule="evenodd">' + group.ds.map(d => '<path d="' + d + '"/>').join('') + '</g>';
            continue;
        }
        const d = group.ds.join(''), geometry = transform + d;
        if (!shapes.has(geometry)) {
            shapes.set(geometry, 's' + shapes.size);
            defs += '<path id="' + shapes.get(geometry) + '" d="' + d + '"/>';
        }
        body += '<use href="#' + shapes.get(geometry) + '" transform="' + transform + '" fill="none" stroke="' + group.stroke + '" stroke-width="' + group.width + '"/>';
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 ' + size + ' ' + size + '"><defs>' + defs + '</defs>' + body + '</svg>';
    if (Buffer.byteLength(svg) > 16 * 1024 * 1024) throw new MapBudgetError('Map exceeds asset budget');
    return { svg, neighbourhoods };
}
// The page places neighbourhood names around the prices as the map moves, so it gets the best candidates across the whole drawing, those over the hotels first, one of each name.
function bestNeighbourhoods(candidates, bounds, extent) {
    const inside = (candidate, box) => candidate.x >= box[0] && candidate.x <= box[2] && candidate.y >= box[1] && candidate.y <= box[3];
    const seen = new Set();
    return candidates.filter(candidate => inside(candidate, extent))
        .sort((a, b) => Number(inside(b, bounds)) - Number(inside(a, bounds)) || a.priority - b.priority)
        .filter(candidate => !seen.has(candidate.name.toLowerCase()) && seen.add(candidate.name.toLowerCase()))
        .slice(0, 20)
        .map(({ name, x, y }) => ({ name, x, y }));
}
let map = null;
const points = data.options.filter(option => option.coordinates).map(option => point(option.coordinates));
if (points.length) {
    try {
        const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 0.000025) * 1.4;
        const bounds = [cx - span / 2, cy - span / 2, cx + span / 2, cy + span / 2];
        const extent = [cx - span * 2, cy - span * 2, cx + span * 2, cy + span * 2];
        const metadata = JSON.parse((await download('https://tiles.openfreemap.org/planet', 65536)).bytes.toString());
        const template = metadata.tiles[0];
        if (!template.startsWith('https://tiles.openfreemap.org/')) throw new Error('Unexpected map tile origin');
        // Hotels a mile or two apart in a dense centre such as London or Paris overrun the budgets at the closest zoom; each step out needs about a quarter of the tiles, so the page keeps a coarser map instead of losing it.
        let drawn;
        for (let zoom = Math.max(0, Math.min(14, Math.ceil(Math.log2(1 / span)))); !drawn; zoom--) {
            try { drawn = await drawMap(template, extent, zoom); } catch (error) { if (!(error instanceof MapBudgetError) || zoom === 0) throw error; }
        }
        writeFileSync(join(src, 'hotel-images/map.svg'), drawn.svg);
        map = { bounds, extent, neighbourhoods: bestNeighbourhoods(drawn.neighbourhoods, bounds, extent) };
    } catch (error) { failures.push({ kind: 'map', error: error.message }); }
}
const assets = Object.entries(photos);
writeFileSync(join(src, 'hotel-assets.ts'), assets.map(([, file], index) => `import image${index} from './${file}';`).join('\n') + '\nexport const hotelImages: Record<string, string> = {\n' + assets.map(([url], index) => `${JSON.stringify(url)}: image${index}`).join(',\n') + '\n};\n' + (map ? "export { default as hotelMapImage } from './hotel-images/map.svg';\n" : 'export const hotelMapImage: string | undefined = undefined;\n'));
writeFileSync(join(src, 'hotel-media.json'), JSON.stringify({ photos, map, coordinateSignature: data.coordinateSignature, failures }));
for (const file of Object.values(previous.photos)) if (/^hotel-images\/[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(file) && !Object.values(photos).includes(file) && existsSync(join(src, file))) unlinkSync(join(src, file));
console.log(JSON.stringify({ prepared: assets.length, requested: urls.length, map: Boolean(map), failures }, null, 2));
