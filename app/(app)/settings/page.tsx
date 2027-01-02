import { BellRing, KeyRound, Send, Unplug, LogOut, ShieldCheck } from "lucide-react";
import { getProfile, getViewer } from "@/lib/auth";
import { AnalyticsView } from "@/components/analytics-view";
import { connectTelegram, disconnectTelegram, signOut } from "./actions";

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
  return <main className="app-main"><div className="shell"><header className="lab-page-heading settings-lab-heading"><div><h1>Settings</h1></div></header>
    <AnalyticsView event="account_page_viewed" />
    {params.error && <div className="notice danger" role="alert">{params.error === "telegram-disconnect" ? "Could not disconnect Telegram. Please try again." : "Could not connect Telegram. Try again."}</div>}
    {params.connect === "telegram" && !connected && telegramConfigured && <div className="notice signal" role="status">Alert saved. Connect Telegram for future alerts.</div>}
    {params.connect === "telegram" && !connected && !telegramConfigured && <div className="notice danger" role="alert">Alert saved. Telegram is unavailable right now.</div>}
    <div className="settings-layout"><div className="settings-stack">
      <section className={`settings-card ${params.connect === "telegram" && !connected ? "settings-row-focus" : ""}`}>
        <div className="settings-card-heading"><span className="telegram-icon"><Send size={20} aria-hidden="true"/></span><div><h2>Telegram notifications</h2></div></div>
        <div className="settings-connection"><div><span>Connection status</span><strong className={connected ? "signal" : "muted"}><i />{connected ? "Connected" : "Not connected"}</strong>{connected && telegramUsername && <p>@{telegramUsername}</p>}</div>
          {connected ? <form action={disconnectTelegram}><button className="btn btn-quiet"><Unplug size={14} aria-hidden="true"/> Disconnect</button></form> : <form action={connectTelegram}><button className="btn btn-primary" disabled={preview || !telegramConfigured}><Send size={14} aria-hidden="true"/> {telegramConfigured ? "Connect Telegram" : "Setup pending"}</button></form>}
        </div>
        {preview && <div className="notice" role="status">Telegram is unavailable in preview.</div>}
      </section>
      <section className="settings-card"><div className="settings-card-heading"><span><ShieldCheck size={20} aria-hidden="true"/></span><div><h2>Account</h2></div></div><div className="settings-account"><div><span>Signed in as</span><strong>{email}</strong>{preview && <p>Preview account</p>}</div><form action={signOut}><button className="btn btn-quiet"><LogOut size={14} aria-hidden="true"/> Sign out</button></form></div></section>
    </div><aside className="settings-aside">
      <section><BellRing size={20} aria-hidden="true"/><h2>Alert delivery</h2><p>Telegram alerts are sent only for new crossings of a live price.</p></section>
      <section><KeyRound size={20} aria-hidden="true"/><h2>Secure access</h2><p>Sign-in links work once. Sign out when using a shared device.</p></section>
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
