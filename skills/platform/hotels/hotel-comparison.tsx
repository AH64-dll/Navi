import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ButtonLink, CloseButton, FileButton } from '@instinct/files';
import { BookButton, HotelRequestStatus, useHotelRequest, type HotelRequest } from './hotel-request';
import { BookJump, HotelDetails, ListingLabel, glideToRooms } from './hotel-details';
import { HotelGallery } from './hotel-gallery';
import { HotelMapExplorer, MapUnavailable, PickStar, usePhone } from './hotel-map';
import {
    addressLabel,
    dateLabel,
    fromPrice,
    groupHotels,
    lowestRate,
    ratingLabel,
    sharedStay,
    stayLabel,
    stayNights,
    taxNote,
    type Hotel,
    type HotelMapData,
    type HotelRate,
} from './hotel-model';
import './comparison.css';
export function HotelComparison({
    as: Container = 'main',
    rates,
    map,
    images,
    presentation = {},
}: {
    as?: 'main' | 'section';
    rates: HotelRate[];
    map: HotelMapData | null;
    images: Record<string, string>;
    presentation?: { title?: string; intro?: string; recommendation?: string; notice?: string };
}) {
    const groups = useMemo(() => groupHotels(rates), [rates]);
    const [hovered, setHovered] = useState<string>();
    const [focused, setFocused] = useState<string>();
    const [chosen, setChosen] = useState<string>();
    const active = hovered ?? focused ?? chosen;
    const [detail, setDetail] = useState<Hotel>();
    // Choose a room opens the hotel page at its room list; every other way in opens it at the top.
    const [atRooms, setAtRooms] = useState(false);
    const [mapFailed, setMapFailed] = useState(false);
    // Once a phone shows the whole map, the File stops handing touches to the viewer's page scroll, so the large header never returns.
    const usableMap = mapFailed ? null : map;
    // On desktop beside a map, a hotel's page opens inside the floating list like a maps app: the list and the page are stacked views that each keep their own scroll, the page pushing in from the right over the list and its back bar sliding it out again; elsewhere it opens as a sheet over the page.
    const phone = usePhone();
    const inPanel = usableMap !== null && !phone;
    const listView = useRef<HTMLDivElement>(null);
    const pageView = useRef<HTMLDivElement>(null);
    // The list slides back in only after a hotel page has been open, not when the page first loads.
    const [opened, setOpened] = useState(false);
    // A closing page stays mounted, at its scroll, until it has slid out.
    const [leaving, setLeaving] = useState<Hotel>();
    const opener = useRef<{ element: HTMLElement; quiet: boolean }>();
    const open = (hotel: Hotel, rooms = false) => {
        if (inPanel && !detail) {
            const element = document.activeElement as HTMLElement;
            opener.current = { element, quiet: !element.matches(':focus-visible') };
        }
        if (inPanel) {
            setChosen(hotel.key);
            setOpened(true);
            setLeaving(undefined);
        }
        setAtRooms(rooms);
        setDetail(hotel);
    };
    // Back in the list, the map shows every hotel again with none marked.
    const close = () => {
        if (inPanel && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) setLeaving(detail);
        if (inPanel) setChosen(undefined);
        setDetail(undefined);
    };
    // A pin chosen on the desktop map scrolls the list beside it to that hotel's card, which stays highlighted while the pin is chosen; an open hotel page slides away to show it.
    function scrollToCard(key: string) {
        const hotel = groups.find((item) => item.key === key)!;
        const container = listView.current!, card = container.querySelector<HTMLElement>(`#hotel-${hotel.number}`)!;
        const top = container.scrollTop + card.getBoundingClientRect().top - container.getBoundingClientRect().top - parseFloat(getComputedStyle(container).paddingTop);
        container.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
    function showCard(key: string | undefined) {
        if (key && detail) {
            opener.current = undefined;
            close();
        }
        setChosen(key);
        if (key) scrollToCard(key);
    }
    const panelPage = inPanel ? detail : undefined;
    const back = useRef<HTMLButtonElement>(null);
    const pageHotel = panelPage ?? leaving;
    useLayoutEffect(() => {
        // The covered list and a page sliding out stay in the page for the slide but out of reach; once the panel goes, as when the window narrows to a phone, the list is reachable again.
        listView.current!.toggleAttribute('inert', Boolean(panelPage));
        if (!inPanel) return;
        pageView.current?.toggleAttribute('inert', !panelPage);
        if (panelPage) {
            back.current!.focus({ preventScroll: true });
            const glide = atRooms ? window.setTimeout(() => glideToRooms(pageView.current!), 400) : undefined;
            return () => clearTimeout(glide);
        }
        if (opener.current?.element.isConnected) returnFocus(opener.current.element, opener.current.quiet);
        opener.current = undefined;
    }, [panelPage, inPanel]);
    // A standalone comparison with its map is an app screen: the viewer fills the screen with it under its bar on desktop, and opens it like any File on a phone, re-deciding as the window crosses 768px. The runtime reads this before it reveals the File.
    const fullScreen = Container === 'main' && usableMap !== null;
    useLayoutEffect(() => {
        if (!fullScreen) return;
        document.documentElement.setAttribute('data-instinct-full-screen', '');
        return () => document.documentElement.removeAttribute('data-instinct-full-screen');
    }, [fullScreen]);
    const [selected, setSelected] = useState<Record<string, number>>({});
    const request = useHotelRequest();
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(timer);
    }, []);
    const currencies = [...new Set(groups.map((hotel) => hotel.rates[0].currency))];
    const city = [...new Set(groups.map((hotel) => hotel.rates[0].city))];
    const title = city.length === 1 && city[0] ? `Where to stay in ${city[0]}` : 'Where to stay';
    const summary = stayOverview(groups);
    const listed = groups.some((hotel) => hotel.rates[0].listing);
    const bookable = groups.some((hotel) => !hotel.rates[0].listing);
    const untaxed = rates.some(taxNote);
    function selection(hotel: Hotel) {
        return hotel.rates.find((rate) => rate.number === selected[hotel.key]) ?? lowestRate(hotel, now);
    }
    function choose(hotel: Hotel, rate: HotelRate) {
        setSelected((previous) => ({ ...previous, [hotel.key]: rate.number }));
    }
    const status = <HotelRequestStatus request={request} />;
    const detailPage = (hotel: Hotel) => (
        <>
            <div className="hotel-detail-layout" key={hotel.key}>
                <HotelGallery hotel={hotel} map={usableMap} images={images} variant="detail" />
                <HotelDetails
                    hotel={hotel}
                    selected={selection(hotel)}
                    showCurrency={currencies.length > 1}
                    showStay={!sharedStay(groups)}
                    onSelect={(rate) => choose(hotel, rate)}
                    request={request}
                    now={now}
                />
            </div>
            {status}
        </>
    );
    const actions = (hotel: Hotel) => <HotelCardActions hotel={hotel} request={request} onChoose={() => open(hotel, true)} />;
    const heading = (
        <>
            <h1>{presentation.title || title}</h1>
            <p className="hotel-summary">
                {summary} · {groups.length} {groups.length === 1 ? 'hotel' : 'hotels'}
            </p>
            {presentation.recommendation && (
                <p className="hotel-recommendation"><PickStar size={16} />{presentation.recommendation}</p>
            )}
            {presentation.notice && <p className="hotel-notice">{presentation.notice}</p>}
            {presentation.intro && <p>{presentation.intro}</p>}
        </>
    );
    return (
        <Container className={`hotel-comparison${usableMap ? ' has-map' : ''}`}>
            <div className="hotel-layout">
                <div className="hotel-list" aria-label={panelPage ? `${panelPage.rates[0].name} rooms and rates` : 'Hotel shortlist'} data-page={panelPage ? 'hotel' : opened ? 'list' : undefined}>
                    <div ref={listView} className="hotel-list-view">
                        <header className="hotel-intro">{heading}</header>
                        <div className="hotel-results">
                            {[...new Set(groups.map((hotel) => hotel.rates[0].section))].map(
                                (section) => (
                                    <section className="hotel-section" key={section}>
                                        {section && <h2>{section}</h2>}
                                        <div className="hotel-grid">
                                            {groups
                                                .filter((hotel) => hotel.rates[0].section === section)
                                                .map((hotel) => (
                                                    <HotelCard
                                                        key={hotel.key}
                                                        hotel={hotel}
                                                        map={usableMap}
                                                        images={images}
                                                        active={active === hotel.key}
                                                        showCurrency={currencies.length > 1}
                                                        showStay={!sharedStay(groups)}
                                                        now={now}
                                                        actions={request.available && actions(hotel)}
                                                        onOpen={() => open(hotel)}
                                                        onHover={setHovered}
                                                        onFocus={setFocused}
                                                    />
                                                ))}
                                        </div>
                                    </section>
                                ),
                            )}
                            <footer className="hotel-footer">
                                Prices are whole-stay totals in {currencies.join(', ')}, checked when
                                this page was made.{bookable && ' Your agent refreshes the price before checkout.'}
                                {listed && " Stays listed on another site show that site's price and are booked there."}
                                {untaxed && ' Where a price says + taxes, that site adds taxes on top.'}
                                {' '}Nothing has been booked.
                            </footer>
                        </div>
                    </div>
                    {pageHotel && (
                        <div ref={pageView} key={pageHotel.key} className="hotel-panel-page" data-leaving={panelPage ? undefined : ''} onKeyDown={(event) => { if (event.key === 'Escape') close(); }} onAnimationEnd={(event) => { if (event.target === event.currentTarget && !panelPage) setLeaving(undefined); }}>
                            <div className="hotel-panel-bar">
                                <button ref={back} type="button" className="hotel-panel-back" onClick={close}>
                                    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 5.75L3.75 12L10 18.25M4.5 12H20.25" /></svg>
                                    All hotels
                                </button>
                            </div>
                            {detailPage(pageHotel)}
                            {request.available && <BookJump key={pageHotel.key} />}
                        </div>
                    )}
                </div>
                {/* The map is the list's sibling, so on desktop it can fill the page while the list floats over it; a phone shows it between the list's heading and results. It follows the list so the page reads heading, hotels, map. */}
                <aside className="hotel-map-pane" aria-label="Map of the shortlist">
                    {usableMap ? (
                        <HotelMapExplorer
                            hotels={groups}
                            data={usableMap}
                            active={active}
                            follow={panelPage?.key}
                            images={images}
                            now={now}
                            actions={request.available ? actions : undefined}
                            onOpen={(hotel) => open(hotel)}
                            onSelect={showCard}
                            onHover={setHovered}
                            onFocus={setFocused}
                            onMapError={() => setMapFailed(true)}
                        />
                    ) : (
                        <div className="hotel-map">
                            <MapUnavailable />
                        </div>
                    )}
                </aside>
            </div>
            {detail && !inPanel && (
                <HotelDialog hotel={detail} atRooms={atRooms} onClose={close} floating={request.available && <BookJump key={detail.key} />}>
                    {detailPage(detail)}
                </HotelDialog>
            )}
        </Container>
    );
}
function stayOverview(groups: Hotel[]) {
    const stays = [...new Set(groups.map((hotel) => {
        const rate = hotel.rates[0];
        const nights = stayNights(rate);
        const guests = rate.stay.adults + rate.stay.childAges.length;
        return `${dateLabel(rate)} · ${nights} ${nights === 1 ? 'night' : 'nights'} · ${guests} ${guests === 1 ? 'guest' : 'guests'}`;
    }))];
    return stays.length === 1 ? stays[0] : 'Several dates and parties';
}
function HotelCard({
    hotel,
    map,
    images,
    active,
    showCurrency,
    showStay,
    now,
    actions,
    onOpen,
    onHover,
    onFocus,
}: {
    hotel: Hotel;
    map: HotelMapData | null;
    images: Record<string, string>;
    active: boolean;
    showCurrency: boolean;
    showStay: boolean;
    now: number;
    actions: ReactNode;
    onOpen: () => void;
    onHover: (key: string | undefined) => void;
    onFocus: (key: string | undefined) => void;
}) {
    const summary = hotel.rates[0];
    const offer = fromPrice(lowestRate(hotel, now), showCurrency, now);
    return (
        <article
            tabIndex={-1}
            id={`hotel-${hotel.number}`}
            aria-label={summary.name}
            className={`hotel-card${active ? ' is-active' : ''}`}
            onPointerEnter={(event) => {
                if (event.pointerType === 'mouse') onHover(hotel.key);
            }}
            onPointerLeave={(event) => {
                if (event.pointerType === 'mouse') onHover(undefined);
            }}
            onFocus={(event) => {
                if ((event.target as HTMLElement).matches(':focus-visible')) onFocus(hotel.key);
            }}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) onFocus(undefined);
            }}
        >
            <HotelGallery hotel={hotel} map={map} images={images} variant="tile" />
            <button className="hotel-open" onClick={onOpen}>
                <strong className="file-hover-underline">{summary.name}</strong>
                {summary.listing && <ListingLabel listing={summary.listing} />}
                <span className="hotel-see-details"><span className="file-hover-underline">See details</span><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><path d="M10 16L13.6464 12.3536C13.8417 12.1583 13.8417 11.8417 13.6464 11.6464L10 8" /></svg></span>
                {ratingLabel(summary) && <span>{ratingLabel(summary)}</span>}
                <span>{addressLabel(summary)}</span>
                {showStay && <span>{dateLabel(summary)} · {stayLabel(summary)}</span>}
                <span className="hotel-from">
                    {offer.lead}
                    <b className="hotel-price">{offer.amount}</b>
                    {offer.tail}
                </span>
            </button>
            {actions}
        </article>
    );
}
// A card books its one room, sharing that room's state with the hotel page; a hotel with a choice of rooms sends its owner to the page to pick one. A failed request reports on the card holding its rate, since a phone hides everything below the cards.
function HotelCardActions({ hotel, request, onChoose }: { hotel: Hotel; request: HotelRequest; onChoose: () => void }) {
    const { name, listing } = hotel.rates[0];
    // A stay listed on another site books there, never through this page.
    if (listing) return <div className="hotel-card-actions"><ButtonLink href={listing.url} pill>Book on {listing.provider}</ButtonLink></div>;
    return <div className="hotel-card-actions">
        {request.available && (hotel.rates.length > 1
            ? <FileButton className="hotel-choose" variant="primary" pill aria-label={`Choose a room at ${name}`} onClick={onChoose}>Choose a room</FileButton>
            : <BookButton rate={hotel.rates[0]} request={request} />)}
        {hotel.rates.some(rate => rate.number === request.requested?.number) && <HotelRequestStatus request={request} />}
    </div>;
}
// Escape counts as keyboard use, so the browser would ring the tile that opened the page; a quiet return holds the ring back until focus moves on.
function returnFocus(element: HTMLElement, quiet: boolean) {
    if (quiet) {
        element.setAttribute('data-quiet-focus', '');
        element.addEventListener('blur', () => element.removeAttribute('data-quiet-focus'), { once: true });
    }
    element.focus({ preventScroll: true });
}
function HotelDialog({
    hotel,
    atRooms,
    onClose,
    floating,
    children,
}: {
    hotel: Hotel;
    atRooms: boolean;
    onClose: () => void;
    floating: ReactNode;
    children: ReactNode;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const element = dialog.current!;
        const previous = document.activeElement as HTMLElement;
        // A page opened by mouse or touch hands focus back without a ring; one opened from the keyboard keeps it.
        const quiet = !previous.matches(':focus-visible');
        element.showModal();
        element.focus({ preventScroll: true });
        // The page slides up first, showing its top, then glides down to the rooms.
        const glide = atRooms ? window.setTimeout(() => glideToRooms(element), 400) : undefined;
        return () => {
            clearTimeout(glide);
            element.close();
            if (previous.isConnected) returnFocus(previous, quiet);
        };
    }, [hotel]);
    return (
        <dialog
            ref={dialog}
            className="hotel-dialog"
            tabIndex={-1}
            aria-label={`${hotel.rates[0].name} rooms and rates`}
            onCancel={onClose}
            onClick={(event) => {
                if (event.target === event.currentTarget) {
                    const bounds = event.currentTarget.getBoundingClientRect();
                    if (
                        event.clientX < bounds.left ||
                        event.clientX > bounds.right ||
                        event.clientY < bounds.top ||
                        event.clientY > bounds.bottom
                    )
                        onClose();
                }
            }}
        >
            <div className="hotel-dialog-bar">
                <b>{hotel.number}</b>
                <strong>{hotel.rates[0].name}</strong>
                <CloseButton label="Close hotel details" onClick={onClose} />
            </div>
            <div className="hotel-dialog-inner">{children}</div>
            {floating}
        </dialog>
    );
}
