import React, { createContext, useContext, type ReactNode } from 'react';

// Static stand-in for the kit's React Router exports: the renderer draws exactly one route,
// so navigation is inert and the current path comes from window.instinctFile.initialRoute.
const LocationContext = createContext('/');

type RouteProps = { path?: string; element?: ReactNode; index?: boolean };

function normalize(pathname: string) {
    return pathname.replace(/\/+$/, '') || '/';
}

function isPrefix(base: string, current: string) {
    return base === '/' || current === base || current.startsWith(`${base}/`);
}

// Higher scores win: an exact path beats a `/*` prefix (longer prefixes beat shorter), and `*` alone catches the rest.
function score(pattern: string, pathname: string, end: boolean) {
    const current = normalize(pathname);
    if (pattern === '*') return end ? null : 0;
    const target = normalize(pattern);
    if (target.endsWith('/*')) {
        const base = normalize(target.slice(0, -2));
        return isPrefix(base, current) ? 1 + base.split('/').length : null;
    }
    if (target === current) return 1000;
    return !end && isPrefix(target, current) ? 500 + target.split('/').length : null;
}

export function FileRouter({ children }: { children: ReactNode }) {
    const initialRoute = (globalThis as { window?: { instinctFile?: { initialRoute?: string } } }).window?.instinctFile?.initialRoute ?? '/';
    return <LocationContext.Provider value={initialRoute}>{children}</LocationContext.Provider>;
}

export function useLocation() {
    return { pathname: useContext(LocationContext), search: '', hash: '' };
}

export function useNavigate() {
    return () => undefined;
}

export function Route(_props: RouteProps) {
    return null;
}

export function Routes({ children }: { children: ReactNode }) {
    const { pathname } = useLocation();
    const routes = React.Children.toArray(children).filter(React.isValidElement) as React.ReactElement<RouteProps>[];
    let best: { route: React.ReactElement<RouteProps>; score: number } | undefined;
    for (const route of routes) {
        const value = route.props.index ? (normalize(pathname) === '/' ? 1000 : null) : score(route.props.path ?? '/', pathname, false);
        if (value !== null && (!best || value > best.score)) best = { route, score: value };
    }
    return <>{best?.route.props.element ?? null}</>;
}

export function Link({ to, children, ...rest }: { to: string; children: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
    return <a href={to} {...rest}>{children}</a>;
}

export function NavLink({ to, end = false, children, ...rest }: { to: string; end?: boolean; children: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
    const { pathname } = useLocation();
    return <a href={to} aria-current={score(to, pathname, end) !== null ? 'page' : undefined} {...rest}>{children}</a>;
}
