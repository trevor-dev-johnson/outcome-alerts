"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type MobileMenuLink = {
  href: string;
  label: string;
  separated?: boolean;
};

export function MobileMenu({ links }: { links: MobileMenuLink[] }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function close() {
      detailsRef.current?.removeAttribute("open");
    }

    function handlePointerDown(event: PointerEvent) {
      if (!detailsRef.current?.contains(event.target as Node)) close();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || !detailsRef.current?.open) return;
      close();
      detailsRef.current.querySelector<HTMLElement>("summary")?.focus();
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  return (
    <details className="mobile-menu" ref={detailsRef} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary aria-label="Toggle navigation menu" aria-expanded={open}>
        <span className="mobile-menu-icon" aria-hidden="true"><i /><i /><i /></span>
      </summary>
      <div className="mobile-menu-panel">
        {links.map((link) => (
          <div className={link.separated ? "mobile-menu-separated" : undefined} key={link.href}>
            <Link href={link.href} onClick={() => detailsRef.current?.removeAttribute("open")}>{link.label}</Link>
          </div>
        ))}
      </div>
    </details>
  );
}
