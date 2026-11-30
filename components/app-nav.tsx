"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, Gauge, Radar, Search, Settings, TrendingUp } from "lucide-react";
import { Brand } from "./brand";

const links = [
  ["/markets", "Markets", Search],
  ["/movers", "Movers", TrendingUp],
  ["/radar", "Radar", Radar],
  ["/alerts", "Alerts", Bell],
  ["/settings", "Settings", Settings],
] as const;

export function AppNav() {
  const pathname = usePathname();
  return (
    <>
      <aside className="app-sidebar">
        <Brand />
        <nav aria-label="Primary navigation">
          {links.map(([href, label, Icon]) => (
            <Link key={href} href={href} aria-current={pathname.startsWith(href) ? "page" : undefined}><Icon size={18} aria-hidden="true" /><span>{label}</span></Link>
          ))}
        </nav>
      </aside>
      <header className="app-topbar">
        <Brand />
        <span><Gauge size={15} aria-hidden="true" /> Dashboard</span>
      </header>
      <nav className="app-mobile-nav" aria-label="Mobile navigation">
        {links.map(([href, label, Icon]) => (
          <Link key={href} href={href} aria-current={pathname.startsWith(href) ? "page" : undefined}><Icon size={20} aria-hidden="true" /><span>{label}</span></Link>
        ))}
      </nav>
    </>
  );
}
