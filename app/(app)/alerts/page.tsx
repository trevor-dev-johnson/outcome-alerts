import Link from "next/link";
import { Bell, BellOff, CheckCircle2, Plus, Send } from "lucide-react";
import { AlertList } from "@/components/alert-list";
import { getAlerts, getProfile } from "@/lib/auth";

export const dynamic = "force-dynamic"; export const metadata = { title:"Alerts" };
export default async function AlertsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const [{ status }, alerts, profile] = await Promise.all([searchParams, getAlerts(), getProfile()]);
  const selected = ["active","triggered","disabled"].includes(status ?? "") ? status! : "active";
  const visible = alerts.filter((a) => a.status === selected);
  const counts = { active: alerts.filter((alert) => alert.status === "active").length, triggered: alerts.filter((alert) => alert.status === "triggered").length, disabled: alerts.filter((alert) => alert.status === "disabled").length };
  const connected = Boolean(profile?.telegram_chat_id);
  const stats = [
    { id: "active", label: "Active", description: "Monitoring markets", Icon: Bell },
    { id: "triggered", label: "Triggered", description: "Completed alerts", Icon: CheckCircle2 },
    { id: "disabled", label: "Disabled", description: "Not monitoring", Icon: BellOff },
  ] as const;
  return <main className="app-main"><div className="shell"><header className="lab-page-heading alerts-lab-heading"><div><h1>My alerts</h1><p>Your markets. Your signals.</p></div><Link href="/markets" className="btn btn-primary"><Plus size={15} aria-hidden="true"/> New alert</Link></header>
    <section className="alert-overview" aria-label="Alert overview">{stats.map(({ id, label, description, Icon }) => <Link key={id} href={`/alerts?status=${id}`} aria-current={selected === id ? "page" : undefined}><span>{label}<Icon size={16} aria-hidden="true" /></span><strong>{counts[id]}</strong><small>{description}</small></Link>)}</section>
    <section className="alert-channel"><div><span className="alert-channel-icon"><Send size={20} aria-hidden="true" /></span><div><h2>Telegram notifications</h2><p>Your alert delivery channel</p></div></div><div><span className={connected ? "status status-active" : "status status-disabled"}><i />{connected ? "Connected" : "Not connected"}</span><Link href="/settings">Manage</Link></div></section>
    <nav className="tabs" aria-label="Alert status">{["active","triggered","disabled"].map((item) => <Link key={item} href={`/alerts?status=${item}`} className={`tab ${selected===item?"active":""}`}>{item[0].toUpperCase()+item.slice(1)} <span className="mono">{alerts.filter(a=>a.status===item).length}</span></Link>)}</nav>
    <div className="alerts-result-summary"><span>{visible.length} {visible.length === 1 ? "alert" : "alerts"}</span>{selected === "active" && <span>Nearest trigger first</span>}</div>
    <AlertList alerts={visible}/></div></main>;
}
