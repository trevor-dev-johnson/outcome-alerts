import { BellRing, KeyRound, Send, Unplug, LogOut, ShieldCheck } from "lucide-react";
import { getProfile, getViewer } from "@/lib/auth";
import { connectTelegram, disconnectTelegram, signOut } from "./actions";
import { ALERT_DELIVERY_SUSPENDED_MESSAGE } from "@/lib/alert-delivery-status";

export const dynamic = "force-dynamic"; export const metadata = { title:"Settings" };
type SettingsContentProps = {
  connected: boolean;
  email?: string;
  preview: boolean;
  telegramConfigured: boolean;
  telegramUsername?: string | null;
  params?: { error?: string; connect?: string };
};

export function SettingsContent({ connected, email, preview, telegramConfigured, telegramUsername, params = {} }: SettingsContentProps) {
  return <main className="app-main"><div className="shell"><header className="lab-page-heading settings-lab-heading"><div><h1>Settings</h1><p>Manage notifications and your workspace.</p></div></header>
    <div className="notice" role="status">{ALERT_DELIVERY_SUSPENDED_MESSAGE}</div>
    {params.error && <div className="notice danger" role="alert">{params.error === "telegram-disconnect" ? "Could not disconnect Telegram. Please try again." : "Could not start the Telegram connection. Check the server configuration and try again."}</div>}
    {params.connect === "telegram" && !connected && telegramConfigured && <div className="notice signal" role="status">Your alert is saved. You may connect Telegram, but delivery remains suspended.</div>}
    {params.connect === "telegram" && !connected && !telegramConfigured && <div className="notice danger" role="alert">Your alert is saved, but Telegram delivery is still being configured. It will appear here as soon as the bot is ready.</div>}
    <div className="settings-layout"><div className="settings-stack">
      <section className={`settings-card ${params.connect === "telegram" && !connected ? "settings-row-focus" : ""}`}>
        <div className="settings-card-heading"><span className="telegram-icon"><Send size={20} aria-hidden="true"/></span><div><h2>Telegram notifications</h2><p>Connection setup is available; alert delivery is suspended.</p></div></div>
        <div className="settings-connection"><div><span>Connection status</span><strong className={connected ? "signal" : "muted"}><i />{connected ? "Connected" : "Not connected"}</strong><p>{connected ? `@${telegramUsername ?? "Telegram user"} · Delivery suspended` : "Connection may be used when delivery resumes"}</p></div>
          {connected ? <form action={disconnectTelegram}><button className="btn btn-quiet"><Unplug size={14} aria-hidden="true"/> Disconnect</button></form> : <form action={connectTelegram}><button className="btn btn-primary" disabled={preview || !telegramConfigured}><Send size={14} aria-hidden="true"/> {telegramConfigured ? "Connect Telegram" : "Setup pending"}</button></form>}
        </div>
        {preview && <div className="notice" role="status">Telegram connection is disabled in preview mode. Add isolated local credentials to verify the connection flow.</div>}
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span><ShieldCheck size={20} aria-hidden="true"/></span><div><h2>Account</h2><p>Your authenticated workspace session.</p></div></div><div className="settings-account"><div><span>Signed in as</span><strong>{email}</strong><p>{preview ? "Local preview account" : "Passwordless magic-link account"}</p></div><form action={signOut}><button className="btn btn-quiet"><LogOut size={14} aria-hidden="true"/> Sign out</button></form></div></section>
    </div><aside className="settings-aside">
      <section><BellRing size={20} aria-hidden="true"/><h2>Alert delivery</h2><p>Threshold alerts are not currently being evaluated or delivered. Saved alerts remain available while delivery is suspended.</p></section>
      <section><KeyRound size={20} aria-hidden="true"/><h2>Secure access</h2><p>oddsUp uses passwordless, single-use magic links. Sign out when you finish on a shared device.</p></section>
    </aside></div>
  </div></main>;
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; connect?: string }> }) {
  const [profile, viewer, params] = await Promise.all([getProfile(), getViewer(), searchParams]);
  return <SettingsContent
    connected={Boolean(profile?.telegram_chat_id)}
    email={viewer?.email}
    preview={Boolean(viewer?.preview)}
    telegramConfigured={Boolean(process.env.TELEGRAM_BOT_USERNAME)}
    telegramUsername={profile?.telegram_username}
    params={params}
  />;
}
