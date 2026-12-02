import { Send, Unplug, LogOut, PanelLeft, ShieldCheck } from "lucide-react";
import { getProfile, getViewer } from "@/lib/auth";
import { connectTelegram, disconnectTelegram, signOut } from "./actions";

export const dynamic = "force-dynamic"; export const metadata = { title:"Settings" };
export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; connect?: string }> }) {
  const [profile, viewer, params] = await Promise.all([getProfile(), getViewer(), searchParams]);
  const connected = Boolean(profile?.telegram_chat_id);
  const telegramConfigured = Boolean(process.env.TELEGRAM_BOT_USERNAME);
  return <main className="app-main"><div className="shell"><header className="lab-page-heading settings-lab-heading"><div><h1>Settings</h1><p>Manage notifications and your workspace.</p></div></header>
    {params.error && <div className="notice danger">{params.error === "telegram-disconnect" ? "Could not disconnect Telegram. Please try again." : "Could not start the Telegram connection. Check the server configuration and try again."}</div>}
    {params.connect === "telegram" && !connected && telegramConfigured && <div className="notice signal">Your alert is saved. Connect Telegram to make sure you receive it.</div>}
    {params.connect === "telegram" && !connected && !telegramConfigured && <div className="notice danger">Your alert is saved, but Telegram delivery is still being configured. It will appear here as soon as the bot is ready.</div>}
    <div className="settings-layout"><div className="settings-stack">
      <section className={`settings-card ${params.connect === "telegram" && !connected ? "settings-row-focus" : ""}`}>
        <div className="settings-card-heading"><span className="telegram-icon"><Send size={20} aria-hidden="true"/></span><div><h2>Telegram notifications</h2><p>Your delivery channel for threshold alerts.</p></div></div>
        <div className="settings-connection"><div><span>Connection status</span><strong className={connected ? "signal" : "muted"}><i />{connected ? "Connected" : "Not connected"}</strong><p>{connected ? `@${profile?.telegram_username ?? "Telegram user"}` : "Required to receive live alerts"}</p></div>
          {connected ? <form action={disconnectTelegram}><button className="btn btn-quiet"><Unplug size={14} aria-hidden="true"/> Disconnect</button></form> : <form action={connectTelegram}><button className="btn btn-primary" disabled={viewer?.preview || !telegramConfigured}><Send size={14} aria-hidden="true"/> {telegramConfigured ? "Connect Telegram" : "Setup pending"}</button></form>}
        </div>
        {viewer?.preview && <div className="notice">Telegram connection is disabled in preview mode. Add isolated local credentials to verify the connection flow.</div>}
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span><ShieldCheck size={20} aria-hidden="true"/></span><div><h2>Account session</h2><p>Authentication and protected workspace access.</p></div></div><div className="settings-account"><div><strong>{viewer?.email}</strong><p>{viewer?.preview ? "Local preview account" : "Authenticated by Supabase"}</p></div><form action={signOut}><button className="btn btn-quiet"><LogOut size={14} aria-hidden="true"/> Sign out</button></form></div></section>
    </div><aside className="settings-aside">
      <section><PanelLeft size={20} aria-hidden="true"/><h2>Workspace navigation</h2><p>Use the sidebar control to switch between expanded and compact desktop navigation. Mobile navigation stays fixed.</p></section>
      <section><ShieldCheck size={20} aria-hidden="true"/><h2>Tide interface</h2><p>The approved Tide palette is active throughout the production workspace.</p></section>
    </aside></div>
  </div></main>;
}
