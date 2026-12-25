import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { CompareColumns, type CompareItem, type CompareRow } from '@instinct/files';
import { MapCamera, mapLayout } from './hotel-camera';
import { addressLabel, dateLabel, fromPrice, lowestRate, mealLabel, ratingLabel, recommended, sharedStay, stayLabel, type Hotel, type HotelMapData } from './hotel-model';
type Size = { width: number; height: number };
const phoneQuery = '(max-width: 767px)';
const doubleTap = { delay: 260, distance: 28 };
const keyMovements: Record<string, [number, number]> = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
const keyZooms: Record<string, number> = { '+': 1.6, '=': 1.6, '-': 1 / 1.6 };
// React calls a ref callback with the element on mount and null on unmount; this keeps a keyed registry of them.
function register<T>(registry: Map<string, T>, key: string) {
    return (element: T | null) => {
        if (element) registry.set(key, element);
        else registry.delete(key);
    };
}
function useSize(element: RefObject<HTMLElement | null>) {
    const [size, setSize] = useState<Size>();
    useLayoutEffect(() => {
        const measure = () => {
            const width = element.current!.offsetWidth, height = element.current!.offsetHeight;
            if (width > 0 && height > 0) setSize(previous => previous?.width === width && previous.height === height ? previous : { width, height });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element.current!);
        return () => observer.disconnect();
    }, [element]);
    return size;
}
// A File's images ask for their asset before the runtime adds its lease and wait out a 401 behind a broken-image icon, and the map is served uncacheable, so every view of it would download it again. The runtime's fetch carries the lease, so the map is fetched once and every view draws it from memory.
const mapSources = new Map<string, Promise<string>>();
function useMapSource(image: string, onError: () => void) {
    const [source, setSource] = useState<string>();
    useEffect(() => {
        let current = true;
        if (!mapSources.has(image)) mapSources.set(image, fetch(image).then(response => {
            if (!response.ok) throw new Error(`Map image returned ${response.status}`);
            return response.blob();
        }).then(blob => URL.createObjectURL(blob)));
        mapSources.get(image)!.then(url => { if (current) setSource(url); }, () => {
            mapSources.delete(image);
            if (current) onError();
        });
        return () => { current = false; };
    }, [image]);
    return source;
}
// The map fades in once drawn, so its space shows the page colour rather than a half-drawn image.
const showDrawn = (event: { currentTarget: HTMLImageElement }) => event.currentTarget.setAttribute('data-drawn', '');
// The width is read on first render so a phone paints its table at once; the Files renderer that checks a comparison before publishing answers it for the width it renders.
export function usePhone() {
    const [phone, setPhone] = useState(() => window.matchMedia(phoneQuery).matches);
    useEffect(() => {
        const media = window.matchMedia(phoneQuery);
        const update = () => setPhone(media.matches);
        update();
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);
    return phone;
}
export function MapUnavailable() {
    return <div className="hotel-map-empty"><strong>Map unavailable</strong><span>Each hotel's address is in the list.</span></div>;
}
export function HotelMap({ hotels, data }: { hotels: Hotel[]; data: HotelMapData }) {
    const ref = useRef<HTMLDivElement>(null);
    const [failed, setFailed] = useState(false);
    const size = useSize(ref);
    const source = useMapSource(data.image, () => setFailed(true));
    const layout = size && !failed ? mapLayout(hotels, data, size, 0) : null;
    return <div ref={ref} className="hotel-map hotel-map-compact" aria-label="Hotel locations">
        <div className="hotel-map-viewport">
            {layout ? <>
                <img className="hotel-map-image" draggable={false} alt="" src={source} onLoad={showDrawn} onError={() => setFailed(true)} style={{ position: 'absolute', ...layout.image, maxWidth: 'none' }} />
                {layout.pins.map(pin => <span key={pin.key} className="hotel-pin" style={{ left: pin.x, top: pin.y }}>{pin.hotel.number}</span>)}
                <small className="hotel-map-credit">© OpenStreetMap, OpenFreeMap</small>
            </> : failed && <MapUnavailable />}
        </div>
    </div>;
}
// On a phone a compare table stays open under the map, so every hotel is a swipe away. On desktop the hotel list floats beside the map, so a pin scrolls it to that hotel's card.
export function HotelMapExplorer({ hotels, data, active, follow, images, now, actions, onOpen, onSelect, onHover, onFocus, onMapError }: { hotels: Hotel[]; data: HotelMapData; active?: string; follow?: string; images: Record<string, string>; now: number; actions?: (hotel: Hotel) => ReactNode; onOpen: (hotel: Hotel) => void; onSelect: (key: string | undefined) => void; onHover: (key: string | undefined) => void; onFocus: (key: string | undefined) => void; onMapError: () => void }) {
    const root = useRef<HTMLDivElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const surface = useRef<HTMLDivElement>(null);
    const layer = useRef<HTMLDivElement>(null);
    const image = useRef<HTMLImageElement>(null);
    const overlay = useRef<HTMLDivElement>(null);
    const region = useRef<HTMLElement>(null);
    const pins = useRef(new Map<string, HTMLButtonElement>());
    const neighbourhoods = useRef(new Map<string, HTMLElement>());
    const camera = useRef<MapCamera>();
    const tap = useRef<{ timer: number; x: number; y: number }>();
    const phone = usePhone();
    const source = useMapSource(data.image, onMapError);
    const size = useSize(viewport);
    const [selectedKey, setSelectedKey] = useState<string>();
    const [fit, setFit] = useState<Size>();
    const [credit, setCredit] = useState(true);
    const creditTimer = useRef<number>();
    const selected = hotels.find(hotel => hotel.key === selectedKey);
    // A phone tap scrolls the page until only a 4:3 slice of the map is left above the table, so after a selection the camera centres within that slice.
    // On desktop the hotel list floats over the map's left edge; the page sets how much it covers, gap included, as --hotel-map-cover.
    const cover = useMemo(() => size && !phone ? parseFloat(getComputedStyle(root.current!).getPropertyValue('--hotel-map-cover')) || 0 : 0, [size, phone]);
    const view = useMemo(() => size && { ...size, top: phone && selectedKey ? Math.max(0, size.height - size.width * 3 / 4) : 0, left: cover }, [size, phone, selectedKey, cover]);
    const layout = useMemo(() => fit ? mapLayout(hotels, data, fit, cover) : null, [hotels, data, fit, cover]);
    const pinOf = (key: string | undefined) => layout!.pins.find(pin => pin.key === key);
    const { showCurrency, showStay } = useMemo(() => ({ showCurrency: new Set(hotels.map(item => item.rates[0].currency)).size > 1, showStay: !sharedStay(hotels) }), [hotels]);
    // The viewer settles a File's height after it first lays out, so until someone touches the map every new size refits the shortlist. After that only a new width refits; height changes such as Safari's toolbars keep the camera so nothing moves under the finger.
    const touched = useRef(false);
    useLayoutEffect(() => {
        if (!size || (size.width === fit?.width && (touched.current || size.height === fit.height))) return;
        setFit({ ...size });
    }, [size, fit]);
    useLayoutEffect(() => {
        if (!layout || !view) return;
        if (camera.current) camera.current.update(layout, view);
        else camera.current = new MapCamera({ surface: surface.current!, layer: layer.current!, image: image.current!, overlay: overlay.current!, pins: pins.current, neighbourhoods: neighbourhoods.current }, layout, view);
    }, [layout, view]);
    useEffect(() => () => {
        camera.current?.dispose();
        clearTimeout(tap.current?.timer);
    }, []);
    // OpenStreetMap's attribution guidelines let a browsable map's credit collapse after five seconds or on interaction while an (i) button brings it back.
    useEffect(() => {
        creditTimer.current = window.setTimeout(() => setCredit(false), 5000);
        return () => clearTimeout(creditTimer.current);
    }, []);
    useEffect(() => {
        const element = surface.current!;
        const wheel = (event: WheelEvent) => {
            touched.current = true;
            camera.current!.wheel(event);
        };
        const gesture = (event: Event) => event.preventDefault();
        // Two fingers belong to the map, so they neither scroll nor zoom the page.
        const touch = (event: TouchEvent) => { if (event.touches.length > 1) event.preventDefault(); };
        element.addEventListener('wheel', wheel, { passive: false });
        element.addEventListener('gesturestart', gesture);
        element.addEventListener('touchmove', touch, { passive: false });
        return () => {
            element.removeEventListener('wheel', wheel);
            element.removeEventListener('gesturestart', gesture);
            element.removeEventListener('touchmove', touch);
        };
    }, []);
    // On a phone the map sits in a scrolling page, so one finger always scrolls the page and two move the map. Elsewhere the viewer writes which part of this frame is on screen to the root's inline style; until the whole map shows, vertical touch drags scroll the page, so the first swipe settles the map in view.
    useEffect(() => {
        const element = surface.current!;
        if (phone) {
            element.style.touchAction = 'pan-x pan-y';
            return;
        }
        const update = () => {
            const style = document.documentElement.style;
            const top = parseFloat(style.getPropertyValue('--instinct-modal-top')), height = parseFloat(style.getPropertyValue('--instinct-modal-height'));
            const bounds = viewport.current!.getBoundingClientRect();
            const reported = !Number.isNaN(top) && !Number.isNaN(height), shown = reported && bounds.top >= top - 24 && bounds.bottom <= top + height + 24;
            const touchAction = !reported || shown ? 'none' : 'pan-y';
            if (element.style.touchAction !== touchAction) element.style.touchAction = touchAction;
        };
        update();
        const observer = new MutationObserver(update);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
        window.addEventListener('resize', update);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', update);
        };
    }, [phone]);
    // While a hotel's page is open beside the map, that hotel leads the camera instead.
    useLayoutEffect(() => {
        if (!selected || (follow && !phone)) return;
        const pin = pinOf(selected.key);
        if (pin) camera.current!.center(pin.key);
    }, [selected?.key, layout]);
    // On desktop the map glides to the hotel whose page fills the list beside it, staying on it through a refit, and back out to every hotel with no pin chosen when the list returns; a pin chosen to leave the page keeps the map on that pin instead.
    const followed = useRef<{ key: string }>();
    useLayoutEffect(() => {
        if (phone || !layout) return;
        if (follow) {
            const pin = pinOf(follow);
            if (pin) camera.current!.center(pin.key);
            // A page opening lets go of any chosen pin, so its hotel is the one marked and a click on any pin, that one included, leaves the page.
            if (followed.current?.key !== follow) {
                followed.current = { key: follow };
                setSelectedKey(undefined);
            }
            return;
        }
        if (followed.current && selectedKey === undefined) {
            camera.current!.reset();
            setSelectedKey(undefined);
        } else if (followed.current && selected) {
            const pin = pinOf(selected.key);
            if (pin) camera.current!.center(pin.key);
        }
        followed.current = undefined;
    }, [follow, layout]);
    // Off a phone the hotel list floats beside the map, so the page follows the chosen pin there.
    useEffect(() => {
        // Letting go of a pin as a page opens is the map's own housekeeping, not a choice for the list.
        if (!phone && !(follow && selectedKey === undefined)) onSelect(selectedKey);
    }, [selectedKey]);
    function select(hotel: Hotel) {
        touched.current = true;
        clearTimeout(tap.current?.timer);
        tap.current = undefined;
        const pin = pinOf(hotel.key);
        if (hotel.key === selectedKey && pin) camera.current!.center(pin.key);
        setSelectedKey(hotel.key);
        // On a phone the table follows the map in the page, so a pin brings its column into view.
        if (phone) region.current!.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    function dismiss() {
        const pin = pinOf(selectedKey);
        if (region.current?.contains(document.activeElement)) (pin ? pins.current.get(pin.key)! : surface.current!).focus({ preventScroll: true });
        setSelectedKey(undefined);
    }
    // A second tap close to the first zooms in; a single tap waits briefly so the zoom does not also hide the cards.
    function backgroundTap(event: ReactMouseEvent<HTMLDivElement>) {
        if ((event.target as HTMLElement).closest('button')) return;
        const bounds = event.currentTarget.getBoundingClientRect(), point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
        const previous = tap.current;
        clearTimeout(previous?.timer);
        tap.current = undefined;
        if (previous && Math.hypot(previous.x - point.x, previous.y - point.y) < doubleTap.distance) {
            camera.current!.zoomAt(point, 2);
            return;
        }
        tap.current = { ...point, timer: window.setTimeout(() => { tap.current = undefined; dismiss(); }, doubleTap.delay) };
    }
    function pointer(handler: (camera: MapCamera, event: PointerEvent) => void) {
        return (event: ReactPointerEvent<HTMLDivElement>) => handler(camera.current!, event.nativeEvent);
    }
    function surfaceKey(event: KeyboardEvent<HTMLDivElement>) {
        if (event.target !== event.currentTarget) return;
        const movement = keyMovements[event.key], zoom = keyZooms[event.key];
        if (movement || zoom || event.key === 'Home') {
            event.preventDefault();
            touched.current = true;
            setCredit(false);
        }
        if (movement) camera.current!.panBy(...movement);
        if (zoom) camera.current!.zoomAt(undefined, zoom);
        if (event.key === 'Home') camera.current!.reset();
    }
    return <div ref={root} tabIndex={-1} className="hotel-map hotel-map-explorer" aria-label="Hotel locations" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); dismiss(); } }}>
        <div ref={viewport} className="hotel-map-viewport">
            <div ref={surface} className="hotel-map-surface" role="group" tabIndex={0} aria-label="Hotel map. Choose a hotel's number to see that stay; drag to move and pinch to zoom." onPointerDown={event => { touched.current = true; setCredit(false); camera.current!.pointerDown(event.nativeEvent); }} onPointerMove={pointer((map, event) => map.pointerMove(event))} onPointerUp={pointer((map, event) => map.pointerEnd(event, false))} onPointerCancel={pointer((map, event) => map.pointerEnd(event, true))} onClickCapture={event => { if (camera.current!.suppressClick) { event.preventDefault(); event.stopPropagation(); camera.current!.suppressClick = false; } }} onClick={backgroundTap} onKeyDown={surfaceKey}>
                <div ref={layer} className="hotel-map-layer">{layout && <img ref={image} className="hotel-map-image" draggable={false} alt="" src={source} onLoad={showDrawn} onError={onMapError} />}</div>
                <div ref={overlay} className="hotel-map-overlay">
                    {/* Neighbourhood names sit under the pins; the camera places them once the map rests and hides the ones without room. */}
                    {layout?.neighbourhoods.map(name => <span key={name.key} ref={register(neighbourhoods.current, name.key)} className="hotel-neighbourhood" aria-hidden="true">{name.name}</span>)}
                    {layout?.pins.map(({ key, hotel, label, ariaLabel, stack }) => {
                        const isSelected = key === selectedKey;
                        return <button key={key} ref={register(pins.current, key)} className={`hotel-pin${isSelected || key === active ? ' is-active' : ''}`} aria-label={ariaLabel} aria-pressed={isSelected} onPointerEnter={event => { if (event.pointerType === 'mouse') onHover(hotel.key); }} onPointerLeave={event => { if (event.pointerType === 'mouse') onHover(undefined); }} onFocus={event => { if (event.currentTarget.matches(':focus-visible')) onFocus(hotel.key); }} onBlur={() => onFocus(undefined)} onClick={() => select(hotel)}>{recommended(hotel) && <PickStar size={12} />}{label}{stack === 0 && <span className="hotel-pin-name" aria-hidden="true">{hotel.rates[0].name}</span>}</button>;
                    })}
                </div>
            </div>
            <button type="button" className="hotel-map-reset" aria-label="Show every hotel" onClick={() => camera.current!.reset()}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></svg>
            </button>
            <div className="hotel-map-attribution" data-open={credit}>
                {credit && <small>© OpenStreetMap, OpenFreeMap</small>}
                <button type="button" aria-label={credit ? 'Hide map credits' : 'Show map credits'} aria-expanded={credit} onClick={() => { clearTimeout(creditTimer.current); setCredit(!credit); }}>i</button>
            </div>
        </div>
        {phone && <section ref={region} className="hotel-preview-region" aria-label="Hotel previews">
            <CompareColumns caption="Hotels compared" items={hotels.map(hotel => compareItem(hotel, images))} rows={[...compareRows(hotels, showCurrency, showStay, now), ...(actions ? [{ label: 'Actions', quiet: true, values: hotels.map(actions) }] : [])]} selected={selectedKey} onSelect={setSelectedKey} onOpen={key => onOpen(hotels.find(hotel => hotel.key === key)!)} openLabel="See details" />
        </section>}
    </div>;
}
function compareItem(hotel: Hotel, images: Record<string, string>): CompareItem {
    const photo = hotel.rates.flatMap(rate => rate.photos).find(item => images[item.url]);
    return { id: hotel.key, number: hotel.number, title: hotel.rates[0].name, tag: hotel.rates[0].section || undefined, starred: recommended(hotel), photo: photo && { src: images[photo.url], alt: photo.caption } };
}
// A phone compares the shortlist side by side; the teal price needs no label on screen.
function compareRows(hotels: Hotel[], showCurrency: boolean, showStay: boolean, now: number): CompareRow[] {
    const rates = hotels.map(hotel => lowestRate(hotel, now));
    // Stays at one hotel on other dates or for another party would read as duplicate columns without their stay.
    const stay: CompareRow[] = showStay ? [{ label: 'Stay', values: rates.map(rate => `${dateLabel(rate)} · ${stayLabel(rate)}`) }] : [];
    return [...stay,
        { label: 'Price', quiet: true, values: rates.map(rate => {
            const offer = fromPrice(rate, showCurrency, now);
            // An expired or unavailable price says so above the amount; a current one needs no lead.
            const status = offer.lead === 'From ' ? null : offer.lead.replace(/[\s·]+$/, '');
            return <>{status && <small>{status}</small>}<b className="hotel-price">{offer.amount}</b><small>{offer.tail.trim()}</small></>;
        }) },
        { label: 'Rating', values: rates.map(rate => ratingLabel(rate) || 'Not rated') },
        { label: 'Rooms', values: hotels.map((hotel, index) => rates[index].listing ? `Listed on ${rates[index].listing!.provider}` : rates[index].quantity === 0 ? 'Unavailable' : hotel.rates.length === 1 ? '1 room type' : `${hotel.rates.length} room types`) },
        // Only a full refund fits one line; partial tiers and their amounts are on the hotel page.
        { label: 'Cancellation', values: rates.map(rate => { const full = rate.cancellation.filter(tier => tier.full).at(-1); return full ? `Full refund before ${full.before}` : 'See conditions'; }) },
        { label: 'Meals', values: rates.map(rate => mealLabel(rate.board)) },
        { label: 'Address', values: rates.map(addressLabel) },
    ];
}
// Central's star, filled, marking the hotel the File recommends wherever it appears: the pick line, its map pin and its photo tag.
export function PickStar({ size = 14 }: { size?: number }) {
    return <svg className="hotel-pick-star" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M11.5497 2.03292C11.7307 1.65569 12.2693 1.65569 12.4503 2.03292L15.0189 7.38732C15.0918 7.53919 15.2367 7.64404 15.4041 7.66599L21.3154 8.44106C21.732 8.49569 21.8986 9.0078 21.5935 9.29588L17.2708 13.3775C17.1479 13.4935 17.0924 13.6637 17.1232 13.8297L18.2087 19.6603C18.2853 20.0717 17.8494 20.388 17.4803 20.1888L12.2376 17.3585C12.0894 17.2785 11.9106 17.2785 11.7624 17.3585L6.51969 20.1888C6.15063 20.388 5.71473 20.0717 5.79132 19.6603L6.87675 13.8297C6.90764 13.6637 6.8521 13.4935 6.7292 13.3775L2.40651 9.29588C2.10142 9.0078 2.26803 8.49569 2.68463 8.44106L8.5959 7.66599C8.7633 7.64404 8.90823 7.53919 8.98108 7.38732L11.5497 2.03292Z" /></svg>;
}
