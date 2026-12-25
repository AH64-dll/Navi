import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ButtonLink, Facts, FileButton } from '@instinct/files';
import { addressLabel, dateLabel, expired, factView, fromPrice, mealLabel, price, ratingLabel, stayLabel, taxNote, type Hotel, type HotelRate } from './hotel-model';
import { BookButton, type HotelRequest } from './hotel-request';
export function HotelDetails({ hotel, selected, showCurrency, showStay, onSelect, request, now }: { hotel: Hotel; selected: HotelRate; showCurrency: boolean; showStay: boolean; onSelect: (rate: HotelRate) => void; request: HotelRequest; now: number }) {
    const radioName = useId();
    const [expanded, setExpanded] = useState(false);
    const [overflows, setOverflows] = useState(false);
    const aboutRef = useRef<HTMLParagraphElement>(null);
    const about = selected.note || selected.description;
    // The page's dialog opens after this renders and its width changes with the screen, so the clamp is measured whenever the description is laid out.
    useLayoutEffect(() => {
        const element = aboutRef.current;
        if (!element || expanded) return;
        const measure = () => setOverflows(element.scrollHeight > element.clientHeight);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [about, expanded]);
    // Only a choice of rooms gets a picker; a lone room's name and rate join the facts.
    const choosing = hotel.rates.length > 1;
    // The heading reads the chosen room's price as the cards read a hotel's, without their "From".
    const offer = fromPrice(selected, showCurrency, now);
    const stale = expired(selected, now);
    // Every room's details name its meal plan; the list repeats it only when it tells this hotel's rooms apart.
    const boardDiffers = new Set(hotel.rates.map(rate => rate.board)).size > 1;
    const facts = <Facts items={selected.facts.filter(item => !['Quoted whole-stay total', 'Selected rate whole-stay total', 'Listed whole-stay total'].includes(item.label) && !(choosing && item.label === 'Room name')).map(item => factView(item, selected))} />;
    // Intro, amenities and booking are separate layout items so the desktop page can set amenities under the photos.
    return <>
        <div className="hotel-details hotel-details-intro">
            <div className="hotel-details-heading"><h2>{selected.name}</h2>{selected.listing && <ListingLabel listing={selected.listing} />}{ratingLabel(selected) && <p>{ratingLabel(selected)}</p>}<p className="hotel-muted">{addressLabel(selected)}</p>{showStay && <p className="hotel-muted">{dateLabel(selected)} · {stayLabel(selected)}</p>}<p className="hotel-from">{offer.lead === 'From ' ? null : offer.lead}<b className="hotel-price">{offer.amount}</b>{offer.tail}</p></div>
            {about && <div className="hotel-about"><p ref={aboutRef} className="hotel-preserve" data-clamped={!expanded}>{about}</p>{overflows && <button type="button" className="hotel-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Read more'}</button>}</div>}
        </div>
        {selected.amenities.length > 0 && <section className="hotel-amenities" aria-label="Amenities"><h3>Amenities</h3><ul>{selected.amenities.map(item => <li key={item}>{item}</li>)}</ul></section>}
        <div className="hotel-details hotel-details-booking">
            {/* The rooms and the action that books one sit together; the page's floating See rooms button scrolls here. */}
            <div className="hotel-rooms" data-hotel-rooms="">
            {choosing ? <fieldset className="hotel-room-list"><legend>Rooms</legend>
                {hotel.rates.map(rate => <label key={rate.number} className={`hotel-room${rate.number === selected.number ? ' is-selected' : ''}`}>
                    <input type="radio" name={radioName} value={rate.number} checked={rate.number === selected.number} onChange={() => onSelect(rate)} />
                    <span><span>{rate.roomName}{rate.quantity === 0 ? <>{' '}<span className="hotel-unavailable">Unavailable</span></> : null}</span>{(rate.rateName || boardDiffers) && <small>{[rate.rateName, boardDiffers && mealLabel(rate.board)].filter(Boolean).join(' · ')}</small>}</span>
                    <span className="hotel-price">{price(rate, showCurrency)}{taxNote(rate)}</span>
                </label>)}
            </fieldset> : facts}
            {selected.listing ? <div className="hotel-listing-book"><ButtonLink href={selected.listing.url} pill>Book on {selected.listing.provider}</ButtonLink></div> : <>
                {stale && <p className="hotel-notice">This rate has expired. Ask your agent to refresh its price and availability.</p>}
                {request.available ? <BookButton rate={selected} request={request} /> : <p className="hotel-muted">Only the owner of this File can book from it.</p>}
            </>}
            </div>
            {choosing && facts}
            {selected.notices.map(notice => <p className="hotel-notice" key={notice}>{notice}</p>)}
            {selected.listing ? <ListingTerms listing={selected.listing} conditions={selected.conditions} observed={selected.observed} /> : <>
                <details className="hotel-conditions"><summary><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10 16L13.6464 12.3536C13.8417 12.1583 13.8417 11.8417 13.6464 11.6464L10 8" /></svg>Cancellation and rate conditions</summary>
                    {selected.cancellation.length ? <ul>{selected.cancellation.map((tier, index) => <li key={index}>Before {tier.before}: {tier.full ? `full refund (${tier.refund})` : `${tier.refund} refund`}.</li>)}</ul> : <p>No refund deadlines listed. Check the conditions below.</p>}
                    <p className="hotel-muted">The price may not include security deposits or other charges in the rate conditions.</p>
                    <Facts items={selected.details} />
                    {selected.conditions.map((condition, index) => <section key={index}><h4>{condition.title}</h4><p className="hotel-preserve">{condition.description}</p></section>)}
                    {selected.benefits.map((benefit, index) => <section key={index}><h4>{benefit.title}</h4><p>{benefit.description}</p></section>)}
                </details>
            </>}
        </div>
    </>;
}
// A stay from another site is labeled with that site wherever its name shows.
export function ListingLabel({ listing }: { listing: NonNullable<HotelRate['listing']> }) {
    return <span className="hotel-listing-label">Listed on {listing.provider}</span>;
}
// A stay from another site keeps that site's words for its terms and books there; this page offers no checkout for it.
function ListingTerms({ listing, conditions, observed }: { listing: NonNullable<HotelRate['listing']>; conditions: HotelRate['conditions']; observed: string }) {
    return <>
        <details className="hotel-conditions"><summary><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10 16L13.6464 12.3536C13.8417 12.1583 13.8417 11.8417 13.6464 11.6464L10 8" /></svg>Terms as listed on {listing.provider}</summary>
            {conditions.length ? conditions.map((condition, index) => <section key={index}><h4>{condition.title}</h4><p className="hotel-preserve">{condition.description}</p></section>) : <p>Cancellation and payment terms weren't captured. Check them on {listing.provider}.</p>}
            <p className="hotel-muted">Price{listing.taxesIncluded ? '' : ', before taxes,'} and terms as shown on {listing.provider} on {observed}. They can change there.</p>
        </details>
        <p className="hotel-muted">This page can't book a stay listed on another site.</p>
    </>;
}
// A phone page runs under Safari's toolbar, so an element behind it still counts as below the screen. The overhang applies only once the page is open, so it is read with each call.
function belowScreen(page: HTMLElement, element: Element) {
    const overhang = parseFloat(getComputedStyle(page).getPropertyValue('--hotel-dialog-overhang')) || 0;
    return element.getBoundingClientRect().top > page.getBoundingClientRect().bottom - overhang - 48;
}
function scrollRoomsUnderBar(page: HTMLElement, behavior: ScrollBehavior) {
    const rooms = page.querySelector<HTMLElement>('[data-hotel-rooms]')!;
    page.scrollTo({ top: page.scrollTop + rooms.getBoundingClientRect().top - page.getBoundingClientRect().top - parseFloat(getComputedStyle(rooms).scrollMarginTop), behavior });
}
const scrollBehavior = (): ScrollBehavior => window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
// Choose a room glides the hotel page down to its rooms when their action would start below the screen, so the page's top shows first and the reader sees where the rooms sit.
export function glideToRooms(page: HTMLElement) {
    const rooms = page.querySelector<HTMLElement>('[data-hotel-rooms]')!;
    if (belowScreen(page, rooms.querySelector('.hotel-checkout') ?? rooms)) scrollRoomsUnderBar(page, scrollBehavior());
}
// Pinned to the hotel page's bottom right while the inline Book this room button is still below the screen; it scrolls to the rooms and leaves once that button shows or has been passed.
export function BookJump() {
    const wrapper = useRef<HTMLDivElement>(null);
    const [below, setBelow] = useState(false);
    useEffect(() => {
        const page = wrapper.current!.closest<HTMLElement>('.hotel-dialog, .hotel-panel-page')!;
        const book = page.querySelector<HTMLElement>('[data-hotel-rooms] :is(.hotel-checkout, .hotel-listing-book)')!;
        const measure = () => setBelow(belowScreen(page, book));
        // The page opens after this mounts, so its first size triggers a measure, as does every later size of the page or its content: a phone page keeps its height while Read more or a new room pushes the button down.
        const observer = new ResizeObserver(measure);
        observer.observe(page);
        observer.observe(page.querySelector('.hotel-detail-layout')!);
        page.addEventListener('scroll', measure, { passive: true });
        return () => {
            observer.disconnect();
            page.removeEventListener('scroll', measure);
        };
    }, []);
    const jump = () => scrollRoomsUnderBar(wrapper.current!.closest<HTMLElement>('.hotel-dialog, .hotel-panel-page')!, scrollBehavior());
    return <div ref={wrapper} className="hotel-book-jump" data-shown={below}>
        <FileButton className="hotel-see-rooms" pill tabIndex={below ? 0 : -1} aria-hidden={!below} onClick={jump}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19.5V3.75" /><path d="M18.25 14L12 20.25L5.75 14" /></svg><span>See rooms</span></FileButton>
    </div>;
}
