"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, PanelLeftClose, PanelLeftOpen, Radar, Search, Settings, TrendingUp, UserRound, type LucideIcon } from "lucide-react";
import { Brand } from "./brand";
import { useMarketDataStatus } from "./market-data-status";

type NavItem = readonly [href: string, label: string, icon: LucideIcon];

const groups: ReadonlyArray<{ label: string; links: readonly NavItem[] }> = [
  {
    label: "Discover",
    links: [
      ["/markets", "Markets", Search],
      ["/movers", "Movers", TrendingUp],
    ],
  },
  {
    label: "Monitor",
    links: [
      ["/alerts", "My alerts", Bell],
      ["/radar", "Radar", Radar],
    ],
  },
] as const;
const settings: NavItem = ["/settings", "Settings", Settings];
const mobileLinks = [groups[0].links[0], groups[0].links[1], groups[1].links[0], settings] as const;

function isActive(pathname: string, href: string) {
  return pathname === href || (href === "/markets" && pathname.startsWith("/markets/"));
}

export function AppNav({ authenticated = false }: { authenticated?: boolean }) {
  const pathname = usePathname() ?? "/";
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setCompact(window.localStorage.getItem("oddsup-sidebar") === "compact");
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const pageName = pathname.startsWith("/markets/")
    ? "Market detail"
    : pathname === "/alerts"
      ? "My alerts"
      : [...groups.flatMap((group) => group.links), settings].find(([href]) => pathname === href)?.[1] ?? "Dashboard";
  const accountHref = authenticated ? "/alerts" : "/login";
  const accountLabel = authenticated ? "Dashboard" : "Sign in";
  const ToggleIcon = compact ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = compact ? "Expand sidebar" : "Collapse sidebar";
  const { status: marketDataStatus } = useMarketDataStatus();
  const dataLabel = marketDataStatus?.label ?? (marketDataStatus?.source === "live"
    ? "Live data"
    : marketDataStatus?.source === "stale"
      ? "Last known data"
      : "Preview data");

  const navLink = ([href, label, Icon]: NavItem) => (
    <Link
      key={href}
      href={href}
      title={compact ? label : undefined}
      aria-label={label}
      aria-current={isActive(pathname, href) ? "page" : undefined}
    >
      <Icon size={18} aria-hidden="true" />
      {!compact && <span>{label}</span>}
    </Link>
  );

  function toggleSidebar() {
    const next = !compact;
    setCompact(next);
    window.localStorage.setItem("oddsup-sidebar", next ? "compact" : "expanded");
  }

  return (
    <>
      <aside className={`app-sidebar ${compact ? "app-sidebar-compact" : ""}`}>
        <div className="app-sidebar-brand"><Brand compact={compact} /></div>
        <nav aria-label="Desktop navigation">
          {groups.map((group) => (
            <section className="app-nav-group" key={group.label} aria-label={group.label}>
              {!compact && <p>{group.label}</p>}
              {compact && <span className="app-nav-group-rule" aria-hidden="true" />}
              <div>{group.links.map(navLink)}</div>
            </section>
          ))}
        </nav>
        <div className="app-sidebar-footer">
          {navLink(settings)}
          <Link href={accountHref} title={compact ? accountLabel : undefined} aria-label={accountLabel}>
            <UserRound size={18} aria-hidden="true" />
            {!compact && <span>{accountLabel}</span>}
          </Link>
          <button type="button" onClick={toggleSidebar} aria-label={toggleLabel} title={toggleLabel}>
            <ToggleIcon size={18} aria-hidden="true" />
            {!compact && <span>Collapse sidebar</span>}
          </button>
        </div>
      </aside>
      <header className={`app-topbar ${compact ? "app-topbar-compact" : ""}`}>
        <div className="app-breadcrumb"><Brand /><span aria-hidden="true">/</span><span>{pageName}</span></div>
        <div className="app-topbar-actions">
          {marketDataStatus && <span className="app-market-data-status" role="status">
            <i className={marketDataStatus.source === "live" ? "status-dot" : "status-dot status-dot-muted"} aria-hidden="true" />
            {dataLabel}
          </span>}
          <Link href={accountHref} className="app-account-control">{accountLabel}</Link>
        </div>
      </header>
      <nav className="app-mobile-nav" aria-label="Mobile navigation">
        {mobileLinks.map(([href, label, Icon]) => (
          <Link key={href} href={href} aria-current={isActive(pathname, href) ? "page" : undefined}>
            {isActive(pathname, href) && <span className="app-mobile-active" aria-hidden="true" />}
            <Icon size={21} aria-hidden="true" />
            <span>{label === "My alerts" ? "Alerts" : label}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}
