import type { Metadata } from "next";
import { ProductShell } from "@/components/product-shell";

export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
};

export default function ApplicationLayout({ children }: { children: React.ReactNode }) {
  return <ProductShell authenticated>{children}</ProductShell>;
}
