import Link from "next/link";
import { Brand } from "./brand";
import { MobileMenu } from "./mobile-menu";

export function PublicNav({
  authenticated = false,
  current,
}: {
  authenticated?: boolean;
  current?: "movers" | "markets" | "about";
}) {
  const accountHref = authenticated ? "/alerts" : "/login";
  const accountLabel = authenticated ? "Dashboard" : "Sign in";
  const links = [
    ["/markets", "Markets"],
    ["/movers", "Movers"],
    ["/#faq", "FAQ"],
    [accountHref, accountLabel],
  ] as const;

  return (
    <>
    <a className="skip-link" href="#main">Skip to content</a>
    <header className="topbar">
      <div className="shell topbar-inner">
        <Brand />
        <nav className="nav public-nav-desktop" aria-label="Public navigation">
          {links.map(([href, label]) => (
            <Link className={href === accountHref ? "nav-account" : undefined} key={href} href={href} aria-current={current && href === `/${current}` ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        <MobileMenu links={links.map(([href, label]) => ({ href, label, separated: href === accountHref }))} />
      </div>
    </header>
    </>
  );
}
