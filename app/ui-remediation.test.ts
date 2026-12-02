import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("responsive and accessibility contracts", () => {
  const globalCss = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
  const landingCss = readFileSync(new URL("./landing.module.css", import.meta.url), "utf8");
  const alertForm = readFileSync(new URL("../components/alert-form.tsx", import.meta.url), "utf8");
  const mobileMenu = readFileSync(new URL("../components/mobile-menu.tsx", import.meta.url), "utf8");

  it("keeps the Alerts column and full-width action on the same 760px boundary", () => {
    expect(globalCss).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.page-head \{[^}]*flex-direction:column/);
    expect(globalCss).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.alerts-lab-heading \.btn \{ width:100%/);
    expect(globalCss).not.toContain("@media (max-width: 768px) {\r\n  .alerts-lab-heading");
  });

  it("enforces 44px controls and preserves inline landing CTAs through mobile widths", () => {
    expect(globalCss).toMatch(/\.btn \{[\s\S]*?min-height: 44px/);
    expect(globalCss).toMatch(/\.modal-close \{[^}]*width: 44px; height: 44px/);
    expect(landingCss).toContain(".actions{align-items:center;flex-direction:row}");
    expect(landingCss).not.toContain("flex-direction:column}.actions :global(.btn)");
  });

  it("uses a native modal dialog with Escape handling and explicit focus restoration", () => {
    expect(alertForm).toContain("<dialog");
    expect(alertForm).toContain("dialog.showModal()");
    expect(alertForm).toContain("onCancel=");
    expect(alertForm).toContain("returnFocus?.focus()");
  });

  it("keeps the mobile hamburger keyboard operable and closes it on navigation", () => {
    expect(mobileMenu).toContain('event.key !== "Escape"');
    expect(mobileMenu).toContain('querySelector<HTMLElement>("summary")?.focus()');
    expect(mobileMenu).toContain('aria-expanded={open}');
    expect(mobileMenu).toContain('onClick={() => detailsRef.current?.removeAttribute("open")}');
  });
});
