import { lowestRate, price, worldPoint, type Hotel, type HotelMapData, type Neighbourhood } from './hotel-model';
type Point = { x: number; y: number };
type Camera = Point & { zoom: number };
type Gesture = { kind: 'press' | 'pan'; id: number; start: Point; origin: Camera } | { kind: 'pinch'; distance: number; center: Point; origin: Camera };
type Size = { width: number; height: number };
type Box = { left: number; right: number; top: number; bottom: number };
// The camera's view is the frame less what hides its edges: on a phone the part scrolled under the viewer's bar at its top, and on desktop the hotel list floating over its left.
type MapView = Size & { top: number; left: number };
type MapPin = Point & { key: string; hotel: Hotel; label: string; ariaLabel: string; stack: number };
// A neighbourhood name at its point in the layout.
type NeighbourhoodLabel = Neighbourhood & { key: string };
type MapLayout = { size: Size; image: { left: number; top: number; width: number; height: number }; pins: MapPin[]; neighbourhoods: NeighbourhoodLabel[] };
type MapElements = { surface: HTMLElement; layer: HTMLElement; image: HTMLElement; overlay: HTMLElement; pins: Map<string, HTMLElement>; neighbourhoods: Map<string, HTMLElement> };
const maximumZoom = 3;
const slop = 6;
// A fling decays like a native map: travel approaches velocity × this time constant, and this curve starts at the finger's speed over three time constants.
const deceleration = 325;
const flingEasing = 'cubic-bezier(0.1, 0.32, 0.25, 1)';
const glideEasing = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
// Redrawing the map image is the costliest step on a phone, so it waits until the zoom rests and skips changes too small to blur or waste much of the drawing.
const settleDelay = 250;
const sharpScale = { low: 0.6, high: 1.15 };
// Room around the outermost pins for their labels, so the fit keeps every pin whole inside the frame.
const pinMargin = { x: 32, y: 32 };
// A name sits this far from its 24px pin, on whichever side has room.
const pinHalfHeight = 12;
const nameGap = 4;
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
// Base pixels fit the shortlist's pins inside the frame; the camera pans and zooms that drawing.
// `cover` is the width of the frame's left edge hidden under the hotel list, so the shortlist fits and centres in the rest.
export function mapLayout(hotels: Hotel[], data: HotelMapData, size: Size, cover: number): MapLayout {
    const { bounds, extent } = data;
    const points = hotels.flatMap(hotel => hotel.rates[0].coordinates ? [worldPoint(hotel.rates[0].coordinates)] : []);
    const visibleWidth = size.width - cover;
    const boundsScale = Math.min(visibleWidth / (bounds[2] - bounds[0]), size.height / (bounds[3] - bounds[1]));
    // Crop to the pins themselves; a lone hotel or one address falls back to the prepared bounds, and the crop never zooms past twice them.
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
    const spread = points.length ? { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) } : null;
    const fit = spread ? Math.min((visibleWidth - 2 * pinMargin.x) / Math.max(spread.right - spread.left, Number.EPSILON), (size.height - 2 * pinMargin.y) / Math.max(spread.bottom - spread.top, Number.EPSILON)) : boundsScale * 0.8;
    const scale = Math.max(Math.min(fit, boundsScale * 2), size.width / (extent[2] - extent[0]), size.height / (extent[3] - extent[1]));
    const center = spread ? [(spread.left + spread.right) / 2, (spread.top + spread.bottom) / 2] : [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
    const left = center[0] - (cover + visibleWidth / 2) / scale;
    const top = center[1] - size.height / scale / 2;
    const stacks = new Map<string, number>();
    const pins = hotels.filter(hotel => hotel.rates[0].coordinates).map(hotel => {
        const [worldX, worldY] = worldPoint(hotel.rates[0].coordinates!);
        const location = JSON.stringify(hotel.rates[0].coordinates), stack = stacks.get(location) ?? 0;
        stacks.set(location, stack + 1);
        return { key: hotel.key, hotel, x: (worldX - left) * scale, y: (worldY - top) * scale, label: String(hotel.number), ariaLabel: `Show ${hotel.rates[0].name}, from ${price(lowestRate(hotel), true)}`, stack };
    });
    const neighbourhoods = (data.neighbourhoods ?? []).map((neighbourhood, index) => ({ key: `neighbourhood-${index}`, name: neighbourhood.name, x: (neighbourhood.x - left) * scale, y: (neighbourhood.y - top) * scale }));
    return { size, pins, neighbourhoods, image: { left: (extent[0] - left) * scale, top: (extent[1] - top) * scale, width: (extent[2] - extent[0]) * scale, height: (extent[3] - extent[1]) * scale } };
}
const visibleMiddle = (view: MapView) => (view.top + view.height) / 2;
const visibleCentre = (view: MapView) => (view.left + view.width) / 2;
// Prices stay on their hotels at every zoom and may overlap; the chosen one draws on top. Stays at one address stack by a fixed screen distance, so each stays reachable without moving as the zoom changes.
// The scale comes last, so a chosen pin grows in place; its stylesheet sets --hotel-pin-scale.
const pinTransform = (pin: MapPin, zoom: number) => `translate(${pin.x * zoom}px, ${pin.y * zoom - pin.stack * 30}px) translate(-50%, -50%) scale(var(--hotel-pin-scale))`;
// A neighbourhood name is centred on its point, or on the spot it moved to.
const nameTransform = (name: NeighbourhoodLabel, zoom: number, nudge: Point) => `translate(${name.x * zoom + nudge.x}px, ${name.y * zoom + nudge.y}px) translate(-50%, -50%)`;
// Neighbourhood names may move off their point to find room, nearest spots first and out to about 80px, so a name under the pins still shows beside them.
const nudges: Point[] = [[0, 0], [0, -16], [0, 16], [-30, 0], [30, 0], [0, -30], [0, 30], [-50, -16], [50, 16], [-50, 16], [50, -16], [0, -48], [0, 48], [-80, 0], [80, 0]].map(([x, y]) => ({ x, y }));
const still: Point = { x: 0, y: 0 };
const overlayTransform = (camera: Camera) => `translate(${camera.x}px, ${camera.y}px)`;
export function constrainCamera(camera: Camera, layout: MapLayout, view: MapView): Camera {
    const { image, size } = layout;
    const zoom = Math.min(maximumZoom, Math.max(size.width / image.width, size.height / image.height, camera.zoom));
    const clamp = (value: number, low: number, high: number) => low > high ? (low + high) / 2 : Math.min(high, Math.max(low, value));
    // The drawing may sit below the view's covered top or right of its covered left, so a pin near the map's north or west edge still reaches the middle of the part left on screen.
    return { zoom, x: clamp(camera.x, view.width - (image.left + image.width) * zoom, view.left - image.left * zoom), y: clamp(camera.y, view.height - (image.top + image.height) * zoom, view.top - image.top * zoom) };
}
// Gestures write transforms directly and glides run as compositor animations: WebKit throttles requestAnimationFrame in cross-origin frames such as a File's, and React never re-renders while the map moves.
export class MapCamera {
    suppressClick = false;
    private camera: Camera;
    private baked = 0;
    private placedZoom = 0;
    private pointers = new Map<number, Point>();
    private gesture?: Gesture;
    private samples: (Point & { time: number })[] = [];
    private origin: Point = { x: 0, y: 0 };
    private animations: Animation[] = [];
    private bakeTimer = 0;
    private widths = new Map<string, number>();
    private names = new Map<string, Size>();
    private shifts = new Map<string, Point>();
    private disposed = false;
    constructor(private elements: MapElements, private layout: MapLayout, private view: MapView) {
        this.camera = this.fitted();
        this.relayout();
        // Names are measured to place them, so they are placed again once the page's fonts have loaded, unless the map has gone by then.
        void document.fonts.ready.then(() => { if (!this.disposed) this.declutter(); });
    }
    update(layout: MapLayout, view: MapView) {
        const relayout = layout !== this.layout;
        this.layout = layout;
        this.view = view;
        if (relayout) {
            this.stop();
            this.camera = this.fitted();
            this.relayout();
            this.elements.surface.removeAttribute('data-moved');
            return;
        }
        // A running glide already wrote its target for the view it started in; re-constraining now would jump at its end.
        if (!this.animations.length) this.set(this.camera);
        // The visible part of the frame changed, so neighbourhood names are placed again for it.
        this.settle();
    }
    dispose() {
        this.disposed = true;
        for (const animation of this.animations) animation.cancel();
        clearTimeout(this.bakeTimer);
    }
    pointerDown(event: PointerEvent) {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (!this.pointers.size) {
            const bounds = this.elements.surface.getBoundingClientRect();
            this.origin = { x: bounds.left, y: bounds.top };
        }
        this.stop();
        clearTimeout(this.bakeTimer);
        const point = this.point(event);
        this.pointers.set(event.pointerId, point);
        if (this.pointers.size === 1) {
            this.suppressClick = false;
            this.gesture = { kind: 'press', id: event.pointerId, start: point, origin: { ...this.camera } };
            this.samples = [{ ...point, time: event.timeStamp }];
        } else if (this.pointers.size === 2) {
            const [a, b] = [...this.pointers.values()];
            for (const id of this.pointers.keys()) this.elements.surface.setPointerCapture(id);
            this.gesture = { kind: 'pinch', distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, origin: { ...this.camera } };
            this.suppressClick = true;
        }
    }
    pointerMove(event: PointerEvent) {
        if (!this.pointers.has(event.pointerId)) return;
        const point = this.point(event);
        this.pointers.set(event.pointerId, point);
        const gesture = this.gesture!;
        if (gesture.kind === 'pinch') {
            const [a, b] = [...this.pointers.values()];
            const zoom = this.clampZoom(gesture.origin.zoom * Math.hypot(a.x - b.x, a.y - b.y) / gesture.distance);
            const anchor = { x: (gesture.center.x - gesture.origin.x) / gesture.origin.zoom, y: (gesture.center.y - gesture.origin.y) / gesture.origin.zoom };
            this.set({ zoom, x: (a.x + b.x) / 2 - anchor.x * zoom, y: (a.y + b.y) / 2 - anchor.y * zoom });
            return;
        }
        if (gesture.id !== event.pointerId) return;
        const dx = point.x - gesture.start.x, dy = point.y - gesture.start.y;
        if (gesture.kind === 'press') {
            // Until the map is fully on screen the explorer leaves vertical touch drags to the page; on a phone it leaves every one-finger drag to the page, so only two fingers move the map. A mouse drag always moves it.
            const touchAction = event.pointerType === 'mouse' ? '' : this.elements.surface.style.touchAction;
            if (touchAction === 'pan-x pan-y') return;
            if (Math.hypot(dx, dy) <= slop || (touchAction === 'pan-y' && Math.abs(dy) > Math.abs(dx))) return;
            gesture.kind = 'pan';
            this.suppressClick = true;
            this.elements.surface.setPointerCapture(event.pointerId);
        }
        this.samples.push({ ...point, time: event.timeStamp });
        while (this.samples.length > 2 && event.timeStamp - this.samples[0].time > 100) this.samples.shift();
        this.set({ ...gesture.origin, x: gesture.origin.x + dx, y: gesture.origin.y + dy });
    }
    // A cancelled pointer belongs to the browser's page scroll; it ends the gesture without a fling.
    pointerEnd(event: PointerEvent, cancelled: boolean) {
        if (!this.pointers.delete(event.pointerId)) return;
        const gesture = this.gesture!;
        if (gesture.kind === 'pinch') {
            const [remaining] = [...this.pointers.entries()];
            this.gesture = remaining ? { kind: 'pan', id: remaining[0], start: remaining[1], origin: { ...this.camera } } : undefined;
            this.samples = remaining ? [{ ...remaining[1], time: event.timeStamp }] : [];
            if (!remaining) this.settle();
            return;
        }
        if (this.pointers.size) return;
        this.gesture = undefined;
        this.settle();
        if (gesture.kind === 'pan' && !cancelled) this.fling(event.timeStamp);
    }
    wheel(event: WheelEvent) {
        if (!event.ctrlKey) return;
        event.preventDefault();
        this.stop();
        const bounds = this.elements.surface.getBoundingClientRect();
        this.set(this.zoomedAround({ x: event.clientX - bounds.left, y: event.clientY - bounds.top }, Math.exp(-event.deltaY * 0.01)));
        this.settle();
    }
    zoomAt(point: Point | undefined, factor: number) {
        this.stop();
        this.animate(this.zoomedAround(point ?? { x: visibleCentre(this.view), y: visibleMiddle(this.view) }, factor), 320);
    }
    panBy(dx: number, dy: number) {
        this.stop();
        this.animate({ ...this.camera, x: this.camera.x + dx, y: this.camera.y + dy }, 240);
    }
    reset() {
        this.stop();
        this.animate(this.fitted(), 420);
    }
    center(key: string) {
        this.stop();
        const pin = this.layout.pins.find(item => item.key === key)!, zoom = this.camera.zoom;
        this.animate({ ...this.camera, x: visibleCentre(this.view) - pin.x * zoom, y: visibleMiddle(this.view) - pin.y * zoom + pin.stack * 30 }, 450);
    }
    // The opening fit, scaled down into whatever height is left on screen, so the reset after a phone tap still shows every hotel in the slice above the table.
    private fitted() {
        const { size } = this.layout, zoom = Math.min(1, (this.view.height - this.view.top) / size.height);
        return constrainCamera({ zoom, x: (this.view.width - size.width * zoom) / 2, y: visibleMiddle(this.view) - size.height * zoom / 2 }, this.layout, this.view);
    }
    private relayout() {
        this.placedZoom = 0;
        this.baked = 0;
        this.bake();
        this.declutter();
    }
    private point(event: PointerEvent | MouseEvent): Point {
        return { x: event.clientX - this.origin.x, y: event.clientY - this.origin.y };
    }
    private clampZoom(zoom: number) {
        return constrainCamera({ ...this.camera, zoom }, this.layout, this.view).zoom;
    }
    private zoomedAround(point: Point, factor: number): Camera {
        const zoom = this.clampZoom(this.camera.zoom * factor), ratio = zoom / this.camera.zoom;
        return { zoom, x: point.x - (point.x - this.camera.x) * ratio, y: point.y - (point.y - this.camera.y) * ratio };
    }
    private set(camera: Camera) {
        this.camera = constrainCamera(camera, this.layout, this.view);
        this.write();
        // Marks a camera away from the opening fit, so the reset control appears only once there is something to reset.
        const fitted = this.fitted();
        this.elements.surface.toggleAttribute('data-moved', Math.abs(this.camera.x - fitted.x) > 1 || Math.abs(this.camera.y - fitted.y) > 1 || Math.abs(this.camera.zoom - fitted.zoom) > 0.001);
    }
    private layerTransform(camera: Camera) {
        return `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom / this.baked})`;
    }
    private write() {
        const zoom = this.camera.zoom;
        this.elements.layer.style.transform = this.layerTransform(this.camera);
        this.elements.overlay.style.transform = overlayTransform(this.camera);
        if (zoom === this.placedZoom) return;
        for (const pin of this.layout.pins) this.elements.pins.get(pin.key)!.style.transform = pinTransform(pin, zoom);
        this.writeNames(zoom);
        this.placedZoom = zoom;
    }
    // A glide's keyframes scale the drawing it started with, so a moving map settles when its glide ends.
    private settle() {
        clearTimeout(this.bakeTimer);
        this.bakeTimer = window.setTimeout(() => {
            if (this.animations.length) return;
            this.bake();
            this.declutter();
        }, settleDelay);
    }
    // Scaling a drawn layer blurs it, so after a zoom the map image is laid out again at its new size.
    private bake() {
        const zoom = this.camera.zoom, scale = zoom / this.baked;
        if (scale >= sharpScale.low && scale <= sharpScale.high) return;
        this.baked = zoom;
        const { image } = this.layout;
        Object.assign(this.elements.image.style, { left: `${image.left * zoom}px`, top: `${image.top * zoom}px`, width: `${image.width * zoom}px`, height: `${image.height * zoom}px` });
        this.write();
    }
    private fling(now: number) {
        const recent = this.samples.filter(sample => now - sample.time <= 100);
        if (recent.length < 2) return;
        const first = recent[0], last = recent[recent.length - 1], elapsed = Math.max(16, last.time - first.time);
        const velocity = { x: (last.x - first.x) / elapsed, y: (last.y - first.y) / elapsed };
        if (Math.hypot(velocity.x, velocity.y) < 0.2) return;
        const travel = deceleration * (1 - Math.exp(-3));
        this.animate({ ...this.camera, x: this.camera.x + velocity.x * travel, y: this.camera.y + velocity.y * travel }, deceleration * 3, flingEasing);
    }
    // The final transforms are written first, so a finished or cancelled animation leaves the camera where it was headed or where it stopped.
    private animate(target: Camera, duration: number, easing = glideEasing) {
        const from = this.camera, fromLayer = this.layerTransform(from);
        this.set(target);
        const to = this.camera;
        if (Math.abs(to.x - from.x) < 0.5 && Math.abs(to.y - from.y) < 0.5 && to.zoom === from.zoom) return;
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const timing = { duration: reducedMotion ? 0 : duration, easing };
        this.animations = [this.elements.layer.animate([{ transform: fromLayer }, { transform: this.layerTransform(to) }], timing), this.elements.overlay.animate([{ transform: overlayTransform(from) }, { transform: overlayTransform(to) }], timing)];
        if (to.zoom !== from.zoom) {
            for (const pin of this.layout.pins) this.animations.push(this.elements.pins.get(pin.key)!.animate([{ transform: pinTransform(pin, from.zoom) }, { transform: pinTransform(pin, to.zoom) }], timing));
            for (const name of this.layout.neighbourhoods) {
                const shift = this.shifts.get(name.key) ?? still;
                this.animations.push(this.elements.neighbourhoods.get(name.key)!.animate([{ transform: nameTransform(name, from.zoom, shift) }, { transform: nameTransform(name, to.zoom, shift) }], timing));
            }
        }
        const animations = this.animations;
        // cancel() rejects finished; an interrupted glide has nothing left to do.
        void animations[0].finished.then(() => {
            if (this.animations !== animations) return;
            this.animations = [];
            this.settle();
            this.set(this.camera);
        }, () => {});
    }
    // Like a native map, a pin that would cover an earlier hotel's shows as a dot until a zoom gives it room; the chosen pin always shows, drawn on top. Each shown pin's name then takes the first side, below, right, left or above, that covers no pin, dot or earlier name, or hides until a zoom gives it room. Up to eight neighbourhood names take the room left last. Pins never move, so this only runs once the map rests.
    private declutter() {
        const zoom = this.camera.zoom, placed: Box[] = [];
        for (const pin of this.layout.pins) {
            const element = this.elements.pins.get(pin.key)!, name = element.querySelector<HTMLElement>('.hotel-pin-name');
            if (!element.hasAttribute('data-dot')) this.widths.set(pin.key, element.offsetWidth);
            if (name?.offsetWidth) this.names.set(pin.key, { width: name.offsetWidth, height: name.offsetHeight });
        }
        const centre = (pin: MapPin) => ({ x: pin.x * zoom, y: pin.y * zoom - pin.stack * 30, half: this.widths.get(pin.key)! / 2 });
        const dots = this.layout.pins.map(pin => {
            const { x, y, half } = centre(pin);
            const box = { left: x - half - 2, right: x + half + 2, top: y - 15, bottom: y + 15 };
            const covered = placed.some(other => overlaps(box, other));
            if (!covered) placed.push(box);
            return covered;
        });
        // A dot still marks a hotel, so no name covers it either.
        this.layout.pins.forEach((pin, index) => {
            if (!dots[index]) return;
            const { x, y } = centre(pin);
            placed.push({ left: x - 8, right: x + 8, top: y - 8, bottom: y + 8 });
        });
        this.layout.pins.forEach((pin, index) => {
            const element = this.elements.pins.get(pin.key)!, size = this.names.get(pin.key);
            element.toggleAttribute('data-dot', dots[index]);
            if (dots[index] || !size) return;
            const { x, y, half } = centre(pin), { width, height } = size;
            const sides: [string, Box][] = [
                ['below', { left: x - width / 2, right: x + width / 2, top: y + pinHalfHeight + nameGap, bottom: y + pinHalfHeight + nameGap + height }],
                ['right', { left: x + half + nameGap, right: x + half + nameGap + width, top: y - height / 2, bottom: y + height / 2 }],
                ['left', { left: x - half - nameGap - width, right: x - half - nameGap, top: y - height / 2, bottom: y + height / 2 }],
                ['above', { left: x - width / 2, right: x + width / 2, top: y - pinHalfHeight - nameGap - height, bottom: y - pinHalfHeight - nameGap }],
            ];
            const side = sides.find(([, box]) => !placed.some(other => overlaps(box, other)));
            if (side) placed.push(side[1]);
            element.setAttribute('data-name', side?.[0] ?? 'hidden');
        });
        this.placeNeighbourhoods(placed);
    }
    // Neighbourhood names fill the room the hotels leave, each kept inside the part of the frame on screen, clear of its edges, the floating list and the map credit along its bottom, with clear room around it so names read as areas rather than crowding the hotels.
    private placeNeighbourhoods(placed: Box[]) {
        const { zoom, x: originX, y: originY } = this.camera;
        const frame = { left: this.view.left + 6 - originX, top: this.view.top + 6 - originY, right: this.view.width - 6 - originX, bottom: this.view.height - 22 - originY };
        let shown = 0;
        for (const name of this.layout.neighbourhoods) {
            const element = this.elements.neighbourhoods.get(name.key)!;
            const x = name.x * zoom, y = name.y * zoom, width = element.offsetWidth;
            const spot = shown < 8 ? nudges.map(nudge => {
                const box = { left: x + nudge.x - width / 2, top: y + nudge.y - 6, right: x + nudge.x + width / 2, bottom: y + nudge.y + 6 };
                return { nudge, box, room: { left: box.left - 12, top: box.top - 4, right: box.right + 12, bottom: box.bottom + 4 } };
            }).find(({ box, room }) => box.left >= frame.left && box.top >= frame.top && box.right <= frame.right && box.bottom <= frame.bottom && !placed.some(other => overlaps(room, other))) : undefined;
            if (spot) {
                shown++;
                placed.push(spot.room);
            }
            this.shifts.set(name.key, spot?.nudge ?? still);
            element.toggleAttribute('data-shown', Boolean(spot));
        }
        this.writeNames(zoom);
    }
    private writeNames(zoom: number) {
        for (const name of this.layout.neighbourhoods) this.elements.neighbourhoods.get(name.key)!.style.transform = nameTransform(name, zoom, this.shifts.get(name.key) ?? still);
    }
    // Interrupting a glide keeps the map exactly where it is on screen.
    private stop() {
        if (!this.animations.length) return;
        const layer = new DOMMatrixReadOnly(getComputedStyle(this.elements.layer).transform);
        const current = { x: layer.m41, y: layer.m42, zoom: layer.a * this.baked };
        for (const animation of this.animations) animation.cancel();
        this.animations = [];
        this.set(current);
    }
}
