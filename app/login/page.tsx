import Link from "next/link";
import type { Metadata } from "next";
import { ShieldCheck, UserRound } from "lucide-react";
import { Brand } from "@/components/brand";
import { ProductShell } from "@/components/product-shell";
import { hasSupabaseEnv } from "@/lib/env";
import { safeInternalPath } from "@/lib/safe-redirect";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false, nocache: true },
};
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string | string[] }>;
}) {
  const preview = !hasSupabaseEnv();
  const { error, next: requestedNext } = await searchParams;
  const next = safeInternalPath(typeof requestedNext === "string" ? requestedNext : null);
  return (
    <ProductShell current="login"><main className="auth-page"><section className="auth-box tide-auth-box">
      <div className="auth-card-heading"><Brand /><UserRound size={22} aria-hidden="true" /></div>
      <h1>Welcome to oddsUp</h1>
      <p>Sign in to manage market alerts and notification delivery.</p>
      {(error === "auth" || error === "session-expired") && (
        <div className="notice danger" role="alert">This sign-in link was opened in a different browser or has expired. Request a new link and open it in the same browser where you started signing in.</div>
      )}
      {preview && <div className="notice" role="status">Local preview mode · Supabase credentials are not configured.</div>}
      <LoginForm next={next} preview={preview} />
      <p className="auth-home-link"><Link href="/" className="muted">Back to home</Link></p>
      <div className="auth-security-note"><ShieldCheck size={16} aria-hidden="true" /><p><strong>Passwordless access</strong><span>We’ll email you a secure, single-use sign-in link.</span></p></div>
    </section></main></ProductShell>
  );
}
