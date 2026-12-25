// Plans the images a snapshot attaches, as HTML laid over its saved tiles: the first width's pages cut into columns at a
// readable scale, a board of the other widths (one image per width when the budget allows) with numbered findings, and
// sheets of the step screenshots. Pure layout, so the layout can be measured on recorded views without a browser.
import path from 'node:path';

// Images stay inside the model's image limits (2000px per side, 1.15 megapixels) so none is downscaled before it is read.
export const maxTileSide = 2000;
export const maxTilePixels = 1150000;
// One call attaches at most four composed images however many views it draws; the full-size tiles stay on disk for a closer look.
export const maxAttached = 4;
// Page text reads comfortably down to readingScale and still reads down to minReadingScale; below that, the pages that do
// not fit go on the board at its scale.
const readingScale = 0.75;
const minReadingScale = 0.5;
const labelHeight = 18;
const gap = 12;
const fold = 4;

// views: rendered views with tiles, height and findings; steps: steps with a screenshot, unchanged when it changed nothing
// visible. Returns each image's name, size, HTML body and caption, at most maxAttached of them.
export function planImages({ views, steps, widths, screenHeight, marksOf }) {
    const same = steps.filter((step) => step.unchanged);
    const shownSteps = steps.filter((step) => !step.unchanged);
    const first = views.filter((view) => view.width === widths[0]);
    const others = views.filter((view) => view.width !== widths[0]);
    const finish = (images) => images.map(({ name, layout, caption }) => ({ name, width: Math.ceil(layout.width), height: Math.ceil(layout.height), body: layout.body, caption, layout }));
    // Layouts are measured by bisection, so each one is built once however many divisions reuse it.
    const sheets = new Map();
    const sheetsFor = (count) => {
        if (!sheets.has(count)) sheets.set(count, shownSteps.length ? stepsLayouts(shownSteps, screenHeight, widths[0], count).map((layout, index, all) => ({ name: all.length > 1 ? `steps-${index + 1}` : 'steps', layout, caption: stepsCaption(layout, same, index === all.length - 1) })) : []);
        return sheets.get(count);
    };
    const whole = views.length ? boardLayout(views, marksOf) : null;
    if (!whole) return finish(sheetsFor(maxAttached));
    if (whole.scale >= readingScale || !first.length) return finish([{ name: 'board', layout: whole, caption: boardCaption(whole, true) }, ...sheetsFor(Math.max(1, maxAttached - 1))]);
    // Every way to divide the images between pages, step sheets and one board or a board per width, scored on what the
    // agent can read: page text and how much of it, the narrow and wide widths, the steps, and the tokens spent.
    let best = null;
    for (let pageCount = 1; pageCount <= maxAttached - (others.length ? 1 : 0) - (shownSteps.length ? 1 : 0); pageCount++) {
        const pages = pagesLayout(first, marksOf, pageCount);
        const leftover = pages.left.map((piece) => ({ ...piece.view, start: piece.from, end: piece.to, leftover: true }));
        const boardViews = [...others, ...leftover];
        const groups = widths.map((width) => boardViews.filter((view) => view.width === width)).filter((group) => group.length);
        const boards = new Map();
        const board = (group, name) => { if (!boards.has(name)) { const layout = boardLayout(group, marksOf); boards.set(name, { name, layout, caption: boardCaption(layout, false) }); } return boards.get(name); };
        for (let stepCount = shownSteps.length ? 1 : 0; stepCount <= (shownSteps.length ? maxAttached - pages.images.length - (boardViews.length ? 1 : 0) : 0); stepCount++) {
            const stepSheets = sheetsFor(stepCount);
            for (const split of groups.length > 1 && pages.images.length + stepSheets.length + groups.length <= maxAttached ? [false, true] : [false]) {
                const boardImages = !boardViews.length ? [] : split ? groups.map((group) => board(group, `board-${group[0].width}`)) : [board(boardViews, 'board')];
                const images = [...boardImages, ...pages.images.map((layout, index) => ({ name: `pages-${index + 1}`, layout, caption: pagesCaption(layout, pages, index === pages.images.length - 1) })), ...stepSheets];
                if (images.length > maxAttached) continue;
                const value = utility({ images, pages, first, widths, steps: shownSteps.length });
                if (!best || value > best.value) best = { value, images };
            }
        }
    }
    return finish(best.images);
}

function utility({ images, pages, first, widths, steps }) {
    const total = first.reduce((sum, view) => sum + view.height, 0);
    const readable = pages.images.reduce((sum, layout) => sum + layout.columns.reduce((part, piece) => part + piece.to - piece.from, 0), 0) / total;
    const scaleOf = (width) => Math.max(0, ...images.filter((image) => image.layout.views?.some((view) => view.width === width)).map((image) => image.layout.scale));
    const sheets = images.filter((image) => image.layout.steps);
    const stepScale = sheets.length ? Math.min(...sheets.map((image) => image.layout.scale)) : 1;
    const tokens = images.reduce((sum, image) => sum + Math.ceil(image.layout.width) * Math.ceil(image.layout.height) / 750, 0);
    // Floors from blind reviews: the narrow width reads from about 60%, the first width from about 65%, the wide width
    // shows its layout from about 35%; past a floor, scale buys little, and every image costs tokens.
    return 35 * readable + 20 * Math.min(1, pages.scale / 0.65) + 20 * Math.min(1, scaleOf(widths[1]) / 0.6) + 5 * Math.min(1, scaleOf(widths[2]) / 0.35) + (steps ? 10 * Math.min(1, stepScale / 0.6) : 0) - tokens / 6000;
}

export const composeStyle = `body{margin:0;background:#dcd6d0;color:#1d1b1a;font:600 12px/${labelHeight}px system-ui,sans-serif}section{position:absolute}h1{position:relative;z-index:1;margin:0 0 0 4px;height:${labelHeight}px;font:inherit;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}section>div{position:relative;overflow:hidden;background:#fff;outline:1px solid #8c857e}img{position:absolute;left:0}i{position:absolute;box-sizing:border-box;outline:2px solid #e0002a}b{position:absolute;left:-2px;top:-15px;padding:0 3px;border-radius:3px;background:#e0002a;color:#fff;font:700 11px/14px system-ui,sans-serif}.tap{width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;outline:none;border:2px solid #e0002a;box-shadow:0 0 0 1px #fff,inset 0 0 0 1px #fff}.tap::after{content:'';position:absolute;left:12px;top:12px;width:4px;height:4px;border-radius:50%;background:#e0002a}`;

// A wide view keeps only the columns its content spans, plus a margin, when that drops at least 15% of its width; the
// narrow widths keep every pixel, since that is where overflow shows.
function window_(view) {
    const extent = view.findings?.extent;
    if (view.width < 768 || !extent) return { left: 0, width: view.width };
    const left = Math.max(0, extent[0] - 24), right = Math.min(view.width, extent[1] + 24);
    return right - left <= view.width * 0.85 ? { left, width: right - left } : { left: 0, width: view.width };
}

const short = (value) => (value < 10000 ? `${Math.round(value)}` : `${(value / 1000).toFixed(1)}k`);
const span = (view) => ({ start: view.start ?? 0, end: view.end ?? view.height });

// The largest scale at which a layout stays inside the model's image limits; labels and gaps do not scale, so bisect.
function fitScale(measure) {
    const fits = (scale) => { const size = measure(scale), width = Math.ceil(size.width), height = Math.ceil(size.height); return width <= maxTileSide && height <= maxTileSide && width * height <= maxTilePixels; };
    if (fits(1)) return 1;
    let low = 0.005, high = 1;
    for (let i = 0; i < 24; i++) { const mid = (low + high) / 2; if (fits(mid)) low = mid; else high = mid; }
    return low;
}

// One view's page from one offset to another, drawn at a scale with its findings boxed.
function pieceHtml({ view, from, to, x, y, scale, title, marks }) {
    const { left, width: shown } = window_(view);
    const width = shown * scale;
    const tiles = view.tiles.filter((tile) => tile.y < to && tile.y + tile.height > from).map((tile) => `<img src="${path.basename(tile.file)}" style="top:${(tile.y - from) * scale}px;left:${-left * scale}px;width:${view.width * scale}px;height:${tile.height * scale}px">`).join('');
    const inside = marks.filter((mark) => mark.y < to && mark.y + mark.height > from);
    const boxes = inside.map((mark) => `<i style="left:${(mark.x - left) * scale}px;top:${(mark.y - from) * scale}px;width:${Math.max(6, mark.width * scale)}px;height:${Math.max(6, mark.height * scale)}px"><b>${mark.number}</b></i>`).join('');
    return { html: `<section style="left:${x}px;top:${y}px;width:${width}px"><h1 style="width:${width - 4}px${width < 150 ? ';font-size:10px' : ''}">${escapeHtml(title)}</h1><div style="width:${width}px;height:${(to - from) * scale}px">${tiles}${boxes}</div></section>`, marks: inside.length };
}

// The cut between busy stretches (text lines, pictures) inside [low, high] that best trades the size of the gap against
// its distance from the wanted point; with no gap there, the wanted point.
function bestCut(view, low, high, wanted) {
    const busy = view.findings?.busy ?? [];
    let lo = 0, hi = busy.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (busy[mid][1] < low) lo = mid + 1; else hi = mid; }
    let best = null;
    for (let index = lo; index <= busy.length; index++) {
        const top = index ? busy[index - 1][1] : 0, bottom = index < busy.length ? busy[index][0] : view.height;
        if (top > high) break;
        if (bottom <= top || bottom < low) continue;
        const cut = Math.round(Math.min(high, Math.max(low, (top + bottom) / 2)));
        const value = (bottom - top) * (1 - 0.5 * Math.abs(cut - wanted) / Math.max(1, high - low));
        if (!best || value > best.value) best = { cut, value };
    }
    return best?.cut ?? wanted;
}

// A view (or the part of one the pages left over) split into `parts` columns of about equal length, each cut at a gap.
function splitView(view, parts) {
    const { start, end } = span(view);
    const length = end - start, slack = length / parts * 0.08;
    const columns = [];
    let from = start;
    for (let part = 1; part <= parts; part++) {
        const wanted = Math.round(start + length * part / parts);
        const to = part === parts ? end : bestCut(view, Math.max(from + 1, wanted - slack), Math.min(end - 1, wanted + slack), wanted);
        if (to > from) columns.push({ view, from, to });
        from = to;
    }
    return columns;
}

// Every view whole: each folds into balanced columns about as tall as the tallest view's, and views wrap into rows,
// both chosen for the largest scale.
function boardLayout(views, marksOf) {
    const length = (view) => span(view).end - span(view).start;
    const tallest = Math.max(...views.map(length));
    let best;
    for (let parts = 1; parts <= 12; parts++) {
        const target = tallest / parts;
        const groups = views.map((view) => splitView(view, Math.max(1, Math.ceil(length(view) / target - 0.15))));
        const groupWidth = (columns, scale) => columns.length * (window_(columns[0].view).width * scale + fold) - fold;
        const groupHeight = (columns, scale) => Math.max(...columns.map((column) => (column.to - column.from) * scale));
        for (let perRow = 1; perRow <= groups.length; perRow++) {
            const rows = Array.from({ length: Math.ceil(groups.length / perRow) }, (_, index) => groups.slice(index * perRow, (index + 1) * perRow));
            const measure = (scale) => ({ width: Math.max(...rows.map((row) => row.reduce((sum, columns) => sum + groupWidth(columns, scale) + gap, -gap))), height: rows.reduce((sum, row) => sum + Math.max(...row.map((columns) => groupHeight(columns, scale))) + labelHeight + gap, -gap) });
            const scale = fitScale(measure);
            if (!best || scale > best.scale + 1e-6) best = { rows, scale, groupWidth, groupHeight, ...measure(scale) };
        }
    }
    const pieces = [];
    let y = 0, marks = 0;
    for (const row of best.rows) {
        let x = 0;
        for (const columns of row) {
            const view = columns[0].view;
            columns.forEach((column, index) => {
                const trim = window_(view);
                const title = index ? `${short(column.from)}–${short(column.to)}` : `${view.route} ${view.width}px · ${short(column.from)}–${short(column.to)}${trim.left || trim.width < view.width ? ` · x ${trim.left}–${trim.left + trim.width}` : ''}${view.leftover ? ' (not in pages)' : ''}`;
                const piece = pieceHtml({ ...column, x: x + index * (trim.width * best.scale + fold), y, scale: best.scale, title, marks: marksOf(view) });
                pieces.push(piece.html);
                marks += piece.marks;
            });
            x += best.groupWidth(columns, best.scale) + gap;
        }
        y += Math.max(...row.map((columns) => best.groupHeight(columns, best.scale))) + labelHeight + gap;
    }
    const folded = best.rows.flat().some((columns) => columns.length > 1);
    return { ...best, views, folded, marks, body: pieces.join('') };
}

function boardCaption(layout, everything) {
    const widths = [...new Set(layout.views.map((view) => view.width))];
    const routes = [...new Set(layout.views.map((view) => view.route))];
    const leftover = layout.views.filter((view) => view.leftover);
    const what = everything ? 'every route and width' : `${routes.length > 1 ? `${routes.length} routes` : routes[0]} at ${widths.map((width) => `${width}px`).join(' and ')}${leftover.length ? `, including the ${leftover[0].width}px pieces the pages could not hold (${leftover.map((view) => `${view.route} ${short(view.start)}–${short(view.end)}`).join(', ')})` : ''}`;
    const trimmed = layout.views.some((view) => window_(view).width < view.width);
    return `${what} at ${Math.round(layout.scale * 100)}% scale${trimmed ? '; wide views trimmed to the span of their content (x range in the label)' : ''}${layout.folded ? '; long views folded into columns read left to right' : ''}${layout.marks ? `; ${layout.marks} numbered box${layout.marks > 1 ? 'es mark' : ' marks'} findings listed above` : ''}`;
}

// The first width's pages flowed into balanced columns, a route that ends partway down a column continuing into the
// next route: the fewest images that hold them at readingScale or more, else every image left at the largest scale down
// to minReadingScale; at that floor, the pieces that do not fit are returned for the board.
function pagesLayout(views, marksOf, count) {
    const plan = (scale) => {
        const columnWidth = views[0].width * scale + gap;
        const perImage = Math.max(1, Math.min(Math.floor((maxTileSide + gap) / columnWidth), Math.ceil(maxTilePixels / (maxTileSide * columnWidth))));
        const imageHeight = Math.min(maxTileSide, Math.floor(maxTilePixels / (perImage * columnWidth)));
        const full = Math.floor((imageHeight - labelHeight) / scale);
        const header = (labelHeight + gap) / scale;
        const flow = (height) => {
            const stacks = [];
            let room = 0;
            for (const view of views) {
                for (let from = 0; from < view.height;) {
                    // A sliver too short to show anything starts a new column.
                    if (room < Math.min(400, height / 3)) { stacks.push([]); room = height + gap / scale; }
                    room -= header;
                    const end = Math.min(view.height, from + room);
                    const to = end === view.height ? end : bestCut(view, from + room * 0.85, end, end);
                    stacks.at(-1).push({ view, from, to });
                    room -= to - from;
                    from = to;
                }
            }
            return stacks;
        };
        let stacks = flow(full);
        // Even columns: the same number of them, each about as tall as the content divided among them.
        if (stacks.length > 1) {
            const total = views.reduce((sum, view) => sum + view.height, 0) + stacks.flat().length * header;
            const even = flow(Math.min(full, Math.ceil(total / stacks.length * 1.06)));
            if (even.length === stacks.length) stacks = even;
        }
        return { scale, perImage, stacks, images: Math.ceil(stacks.length / perImage) };
    };
    const scales = Array.from({ length: 11 }, (_, index) => 1 - index * 0.05);
    const chosen = Array.from({ length: count }, (_, index) => index + 1).flatMap((images) => scales.filter((scale) => scale >= readingScale).map((scale) => ({ images, scale })))
        .concat(scales.filter((scale) => scale < readingScale).map((scale) => ({ images: count, scale })))
        .map(({ images, scale }) => ({ images, candidate: plan(scale) })).find(({ images, candidate }) => candidate.images <= images)?.candidate ?? plan(minReadingScale);
    const shown = chosen.stacks.slice(0, count * chosen.perImage);
    const images = [];
    const columnWidth = views[0].width * chosen.scale;
    for (let index = 0; index < shown.length; index += chosen.perImage) {
        const stacks = shown.slice(index, index + chosen.perImage);
        let height = 0;
        const body = stacks.map((stack, position) => {
            let y = 0;
            const pieces = stack.map((piece) => {
                const html = pieceHtml({ ...piece, x: position * (columnWidth + gap), y, scale: chosen.scale, title: `${piece.view.route} ${piece.view.width}px · ${short(piece.from)}–${short(piece.to)}`, marks: marksOf(piece.view) }).html;
                y += labelHeight + (piece.to - piece.from) * chosen.scale + gap;
                return html;
            });
            height = Math.max(height, y - gap);
            return pieces.join('');
        }).join('');
        images.push({ columns: stacks.flat(), body, scale: chosen.scale, width: stacks.length * (columnWidth + gap) - gap, height });
    }
    return { scale: chosen.scale, images, left: chosen.stacks.slice(shown.length).flat(), views };
}

function pagesCaption(layout, pages, last) {
    const ranges = new Map();
    for (const piece of layout.columns) ranges.set(piece.view.route, [...(ranges.get(piece.view.route) ?? []), piece]);
    const covered = [...ranges.entries()].map(([route, pieces]) => `${route} ${short(pieces[0].from)}–${short(pieces.at(-1).to)} of ${short(pieces[0].view.height)}px`).join(', ');
    return `${covered} at ${pages.views[0].width}px and ${Math.round(pages.scale * 100)}% scale${pages.scale <= minReadingScale ? ' (the smallest readable scale)' : ''}, in columns read left to right${last && pages.left.length ? '; the rest is on the board' : ''}`;
}

// Step screenshots in grids: the fewest images, up to count, that keep readingScale.
function stepsLayouts(steps, screenHeight, width, count) {
    for (let images = 1; ; images++) {
        const size = Math.ceil(steps.length / images);
        const sheets = Array.from({ length: Math.ceil(steps.length / size) }, (_, index) => stepsLayout(steps.slice(index * size, (index + 1) * size), screenHeight, width));
        if (images >= count || sheets.every((sheet) => sheet.scale >= readingScale)) return sheets;
    }
}

// The band of a step's screenshot worth showing: what changed since the step before and where it tapped, with context;
// the whole screen when the change is unknown or covers most of it.
function band(step, screenHeight) {
    if (!step.changed) return { top: 0, bottom: screenHeight };
    const marks = [[step.changed.top, step.changed.bottom], step.point && [step.point.y - 40, step.point.y + 40]].filter(Boolean);
    const top = Math.max(0, Math.min(...marks.map((mark) => mark[0])) - 80), bottom = Math.min(screenHeight, Math.max(...marks.map((mark) => mark[1])) + 80);
    return bottom - top > screenHeight * 0.7 ? { top: 0, bottom: screenHeight } : { top, bottom: Math.max(bottom, Math.min(screenHeight, top + 240)) };
}

// One sheet of step screenshots, each cropped to its band, flowed into whichever number of columns keeps the largest scale.
function stepsLayout(steps, screenHeight, width) {
    const bands = steps.map((step) => band(step, screenHeight));
    const total = bands.reduce((sum, item) => sum + item.bottom - item.top, 0);
    let best;
    for (let columns = 1; columns <= steps.length; columns++) {
        // Steps stay in order, top to bottom then left to right, in columns of about equal height.
        const stacks = [[]];
        let filled = 0;
        bands.forEach((item, index) => {
            if (stacks.at(-1).length && filled + (item.bottom - item.top) / 2 > total / columns && stacks.length < columns) { stacks.push([]); filled = 0; }
            stacks.at(-1).push(index);
            filled += item.bottom - item.top;
        });
        const measure = (scale) => ({ width: stacks.length * (width * scale + gap) - gap, height: Math.max(...stacks.map((stack) => stack.reduce((sum, index) => sum + (bands[index].bottom - bands[index].top) * scale + labelHeight + gap, -gap))) });
        const scale = fitScale(measure);
        if (!best || scale > best.scale + 1e-6) best = { stacks, scale, ...measure(scale) };
    }
    const body = best.stacks.map((stack, column) => {
        let y = 0;
        return stack.map((index) => {
            const step = steps[index], { top, bottom } = bands[index];
            const x = column * (width * best.scale + gap);
            const tap = step.point ? `<i class="tap" style="left:${step.point.x * best.scale}px;top:${(step.point.y - top) * best.scale}px"></i>` : '';
            const range = top > 0 || bottom < screenHeight ? `y ${top}–${bottom}` : 'full screen';
            const html = `<section style="left:${x}px;top:${y}px;width:${width * best.scale}px"><h1>${escapeHtml(`${step.index} · ${step.short} · ${range}`)}</h1><div style="width:${width * best.scale}px;height:${(bottom - top) * best.scale}px"><img src="${path.basename(step.file)}" style="top:${-top * best.scale}px;width:${width * best.scale}px;height:${screenHeight * best.scale}px">${tap}</div></section>`;
            y += labelHeight + (bottom - top) * best.scale + gap;
            return html;
        }).join('');
    }).join('');
    return { ...best, steps, body };
}

function stepsCaption(layout, same, last) {
    const taps = layout.steps.some((step) => step.point);
    const cropped = layout.steps.some((step) => step.changed);
    return `step${layout.steps.length > 1 ? 's' : ''} ${layout.steps.map((step) => step.index).join(', ')} at ${Math.round(layout.scale * 100)}% scale${cropped ? ', each cropped to what the step changed (y range or full screen in the label), in columns read top to bottom' : ''}${taps ? '; a red ring marks each tap' : ''}${last && same.length ? `; step${same.length > 1 ? 's' : ''} ${same.map((step) => step.index).join(', ')} changed nothing on screen, so ${same.length > 1 ? 'they are' : 'it is'} left out` : ''}`;
}

function escapeHtml(text) {
    return text.replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]);
}
