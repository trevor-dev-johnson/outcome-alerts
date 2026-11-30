import type { Metadata } from "next";
import { AppNav } from "@/components/app-nav";

export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
};

export default function ApplicationLayout({ children }: { children: React.ReactNode }) {
  return <div className="app-shell"><a href="#main-content" className="skip-link">Skip to content</a><AppNav /><div className="app-shell-content" id="main-content">{children}</div></div>;
}
