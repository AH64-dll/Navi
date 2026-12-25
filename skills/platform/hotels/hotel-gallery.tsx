import { PhotoViewer, StripArrows, stripTakeoverEvents, type Photo } from '@instinct/files';
import { useEffect, useRef, useState } from 'react';
import { HotelMap, PickStar } from './hotel-map';
import { recommended, type Hotel, type HotelMapData } from './hotel-model';
// Every photo, on a tile or the hotel page, opens the full-screen viewer at itself; the map slide stays a map.
export function HotelGallery({ hotel, map, images, variant }: { hotel: Hotel; map: HotelMapData | null; images: Record<string, string>; variant: 'tile' | 'detail' }) {
    const strip = useRef<HTMLDivElement>(null);
    const [index, setIndex] = useState(0);
    const [failed, setFailed] = useState<Set<string>>(() => new Set());
    // The viewer keeps the photos it opened with, so one failing to load behind it cannot pull its place out from under it.
    const [viewer, setViewer] = useState<{ photos: Photo[]; start: number } | null>(null);
    const photos = [...new Map(hotel.rates.flatMap(rate => rate.photos).map(photo => [photo.url, photo])).values()].filter(photo => images[photo.url]);
    const hasMap = Boolean(map && hotel.rates[0].coordinates);
    const name = hotel.rates[0].name;
    // A stay without photos opens on a slide with its name, so its box never reads as missing content.
    const slides = photos.length || 1;
    const count = slides + (hasMap ? 1 : 0);
    function open(item: { url: string; caption: string }) {
        const viewable = photos.filter(photo => !failed.has(photo.url));
        setViewer({ photos: viewable.map(photo => ({ src: images[photo.url], alt: photo.caption })), start: viewable.indexOf(item) });
    }
    // The slide the last click or key sent the strip to: a smooth scroll is still on its way, so the next one steps on from there.
    const heading = useRef<number | null>(null);
    const current = () => heading.current ?? index;
    // A swipe or wheel on the strip takes over from a smooth scroll, so the next step starts from wherever it rests.
    useEffect(() => {
        const container = strip.current!;
        const settle = () => { heading.current = null; };
        for (const type of stripTakeoverEvents) container.addEventListener(type, settle, { passive: true });
        return () => { for (const type of stripTakeoverEvents) container.removeEventListener(type, settle); };
    }, [count]);
    function go(next: number) {
        const container = strip.current!;
        const target = Math.max(0, Math.min(count - 1, next));
        const slide = container.children[target] as HTMLElement;
        heading.current = target;
        container.scrollTo({ left: slide.offsetLeft - (container.firstElementChild as HTMLElement).offsetLeft, behavior: 'smooth' });
    }
    function photo(item: { url: string; caption: string }) {
        return failed.has(item.url) ? <div className="hotel-photo-empty">Photo unavailable</div> : <button type="button" className="hotel-photo-zoom" aria-label={`${item.caption}, full screen`} onClick={() => open(item)}><img src={images[item.url]} alt={item.caption} draggable={false} onError={() => setFailed(previous => new Set([...previous, item.url]))} /></button>;
    }
    const mapSlide = hasMap && <HotelMap hotels={[hotel]} data={map!} />;
    return <div className={`hotel-gallery hotel-gallery-${variant}`}>
        <span className="hotel-gallery-badge"><b className="file-pill">{hotel.number}</b>{(recommended(hotel) || (variant === 'detail' && hotel.rates[0].section)) && <span className="file-badge">{recommended(hotel) && <PickStar />}{variant === 'detail' ? hotel.rates[0].section : null}{recommended(hotel) && (variant !== 'detail' || !hotel.rates[0].section) && <span className="file-visually-hidden">Recommended</span>}</span>}</span>
        <div className="hotel-photo-strip" ref={strip} tabIndex={0} role="region" aria-label={`${name} photos`} onScroll={event => {
            const container = event.currentTarget;
            const first = container.firstElementChild as HTMLElement;
            const step = first.offsetWidth + parseFloat(getComputedStyle(container).columnGap || '0');
            const reached = Math.max(0, Math.min(count - 1, Math.round(container.scrollLeft / step)));
            if (reached === heading.current) heading.current = null;
            setIndex(reached);
        }} onKeyDown={event => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); go(current() + (event.key === 'ArrowRight' ? 1 : -1)); }
        }}>
            {photos.length ? photos.map(item => <figure key={item.url}>{photo(item)}</figure>) : <figure className="hotel-photo-name"><span aria-hidden="true">{name}</span></figure>}
            {hasMap && <figure className="hotel-map-slide">{(variant === 'detail' || index >= slides - 1) && mapSlide}</figure>}
        </div>
        {count > 1 && <StripArrows atStart={index === 0} atEnd={index === count - 1} onPrevious={() => go(current() - 1)} onNext={() => go(current() + 1)} />}
        {viewer && <PhotoViewer photos={viewer.photos} start={viewer.start} title={name} onClose={() => setViewer(null)} />}
    </div>;
}
