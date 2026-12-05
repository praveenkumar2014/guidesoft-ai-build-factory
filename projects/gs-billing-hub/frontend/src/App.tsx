import React, { useEffect, useState } from "react";
import { CreditCard, Globe, LogOut, Moon, Plus, Receipt, ShieldCheck, Sun, Webhook } from "lucide-react";

interface User { id: string; email: string; name: string; role: string }
interface Plan { id: string; code: string; name: string; amountCents: number; currency: string; billingInterval: string }
interface Invoice {
  id: string;
  invoiceNumber: string;
  customerName: string;
  customerEmail: string;
  billingCountry: string;
  gateway: "razorpay" | "paypal";
  currency: string;
  subtotalCents: number;
  taxAmountCents: number;
  totalCents: number;
  taxType: string;
  status: string;
}
interface WebhookEvt { id: string; eventType: string; gateway: string; verified: boolean; status: string; createdAt: string }

export default function App() {
  const [dark, setDark] = useState(true);
  const [token, setToken] = useState(() => localStorage.getItem("gs_billing_hub_token") || "");
  const [user, setUser] = useState<User | null>(null);
  const [email, setEmail] = useState("admin@gsbilling.local");
  const [name, setName] = useState("Billing Admin");
  const [password, setPassword] = useState("BillingPass123!");
  const [error, setError] = useState("");

  const [tab, setTab] = useState<"invoices" | "plans" | "routing" | "webhooks">("invoices");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookEvt[]>([]);

  // New invoice form
  const [custName, setCustName] = useState("Acme India Pvt Ltd");
  const [custEmail, setCustEmail] = useState("finance@acme.in");
  const [country, setCountry] = useState("IN");
  const [stateCode, setStateCode] = useState("KA");
  const [amountCents, setAmountCents] = useState("100000");
  const [preview, setPreview] = useState<{ gateway: string; currency: string; taxType: string; taxAmountCents: number; totalCents: number } | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  async function apiFetch<T>(path: string, init: RequestInit = {}, tok = token): Promise<T> {
    const res = await fetch(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
        ...(init.headers || {})
      }
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data as T;
  }

  async function loadAll(tok = token) {
    if (!tok) return;
    const [me, p, i, w] = await Promise.all([
      apiFetch<{ user: User }>("/api/auth/me", {}, tok),
      apiFetch<{ plans: Plan[] }>("/api/plans", {}, tok),
      apiFetch<{ invoices: Invoice[] }>("/api/invoices", {}, tok),
      apiFetch<{ events: WebhookEvt[] }>("/api/webhooks/events", {}, tok).catch(() => ({ events: [] as WebhookEvt[] }))
    ]);
    setUser(me.user);
    setPlans(p.plans || []);
    setInvoices(i.invoices || []);
    setWebhooks(w.events || []);
  }

  useEffect(() => {
    if (token) void loadAll(token).catch(() => { localStorage.removeItem("gs_billing_hub_token"); setToken(""); });
  }, [token]);

  async function auth(mode: "login" | "register") {
    setError("");
    try {
      const res = await apiFetch<{ token: string; user: User }>(`/api/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify(mode === "register" ? { email, name, password } : { email, password })
      }, "");
      localStorage.setItem("gs_billing_hub_token", res.token);
      setToken(res.token);
      setUser(res.user);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Authentication failed");
    }
  }

  async function previewRouting() {
    const res = await apiFetch<{ gateway: string; currency: string; taxType: string; taxAmountCents: number; totalCents: number }>("/api/tax-routing/preview", {
      method: "POST",
      body: JSON.stringify({ subtotalCents: Number(amountCents) || 0, billingCountry: country, billingState: stateCode })
    });
    setPreview(res);
  }

  async function createInvoice(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch("/api/invoices", {
      method: "POST",
      body: JSON.stringify({
        customerName: custName,
        customerEmail: custEmail,
        billingCountry: country,
        billingState: stateCode,
        items: [{ description: "Cloud Platform Subscription", quantity: 1, unitPriceCents: Number(amountCents) || 0 }],
        issueImmediately: true
      })
    });
    await loadAll();
  }

  async function simulateSettlement(invoiceId: string) {
    await apiFetch("/api/webhooks/simulate", {
      method: "POST",
      body: JSON.stringify({ invoiceId, eventType: "payment.captured" })
    });
    await loadAll();
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#070b14] text-slate-900 dark:text-slate-100 p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <CreditCard className="w-7 h-7 text-sky-400" />
          <div>
            <h1 className="text-lg font-bold">GS Dual-Gateway Billing Hub</h1>
            <p className="text-xs text-slate-400">Country-Routed Razorpay (IN + GST) &amp; PayPal (Global) • Encore.ts</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setDark(!dark)} className="p-2 rounded-lg border border-slate-300 dark:border-slate-800">
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          {user && (
            <button onClick={() => { localStorage.removeItem("gs_billing_hub_token"); setToken(""); setUser(null); }} className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs flex items-center gap-1">
              <LogOut className="w-3.5 h-3.5" /> Sign out ({user.role})
            </button>
          )}
        </div>
      </header>

      {!user ? (
        <div className="max-w-md mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] p-6 space-y-3">
          <h2 className="font-semibold">Sign in or Create Billing Admin</h2>
          {error && <div className="text-xs text-rose-400">{error}</div>}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="w-full px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-700 text-sm" />
          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" className="w-full px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-700 text-sm" />
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="w-full px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-700 text-sm" />
          <div className="flex gap-2">
            <button onClick={() => void auth("register")} className="flex-1 py-2 rounded-lg bg-sky-500 text-white text-sm font-medium">Register</button>
            <button onClick={() => void auth("login")} className="flex-1 py-2 rounded-lg border border-slate-700 text-sm font-medium">Login</button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
            {([
              { id: "invoices", label: "Invoices & Settlement", icon: Receipt },
              { id: "routing", label: "GST & Gateway Router", icon: Globe },
              { id: "plans", label: "Plans", icon: CreditCard },
              { id: "webhooks", label: "Webhook Ledger", icon: Webhook }
            ] as const).map((t) => {
              const Icon = t.icon;
              return (
                <button key={t.id} onClick={() => setTab(t.id)} className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 ${tab === t.id ? "bg-sky-500/15 text-sky-400" : "text-slate-400"}`}>
                  <Icon className="w-3.5 h-3.5" /> {t.label}
                </button>
              );
            })}
          </div>

          {tab === "invoices" && (
            <div className="space-y-4">
              <form onSubmit={createInvoice} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] p-4 grid grid-cols-1 sm:grid-cols-6 gap-2">
                <input value={custName} onChange={(e) => setCustName(e.target.value)} placeholder="Customer Name" className="sm:col-span-2 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs" />
                <input value={custEmail} onChange={(e) => setCustEmail(e.target.value)} placeholder="Customer Email" className="sm:col-span-2 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs" />
                <select value={country} onChange={(e) => setCountry(e.target.value)} className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs">
                  <option value="IN">IN (Razorpay + GST)</option>
                  <option value="US">US (PayPal)</option>
                  <option value="GB">GB (PayPal)</option>
                </select>
                <button type="submit" className="px-3 py-2 rounded-lg bg-sky-500 text-white text-xs font-medium flex items-center justify-center gap-1"><Plus className="w-3.5 h-3.5" /> Issue</button>
              </form>

              <div className="grid gap-3">
                {invoices.map((inv) => (
                  <div key={inv.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-sm">{inv.invoiceNumber} — {inv.customerName}</div>
                      <div className="text-xs text-slate-400">{inv.billingCountry} • {inv.gateway.toUpperCase()} • {inv.taxType} ({(inv.taxAmountCents / 100).toFixed(2)}) • Total: {inv.currency} {(inv.totalCents / 100).toFixed(2)}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`px-2.5 py-0.5 rounded-full text-xs ${inv.status === "paid" ? "bg-emerald-500/15 text-emerald-400" : "bg-amber-500/15 text-amber-400"}`}>{inv.status}</span>
                      {inv.status !== "paid" && (
                        <button onClick={() => void simulateSettlement(inv.id)} className="px-3 py-1 rounded-lg bg-indigo-600 text-white text-xs">
                          Settle via HMAC Webhook
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "routing" && (
            <div className="rounded-xl border border-slate-800 bg-[#0d1322] p-5 space-y-3 max-w-xl">
              <div className="grid grid-cols-3 gap-2">
                <input value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} placeholder="Country (IN/US)" className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs" />
                <input value={stateCode} onChange={(e) => setStateCode(e.target.value.toUpperCase())} placeholder="State (KA/MH)" className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs" />
                <input value={amountCents} onChange={(e) => setAmountCents(e.target.value)} placeholder="Subtotal Cents" className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs" />
              </div>
              <button onClick={() => void previewRouting()} className="px-4 py-2 rounded-lg bg-sky-500 text-white text-xs font-medium">Preview Tax &amp; Gateway Route</button>
              {preview && (
                <div className="p-3 rounded-lg bg-slate-950 text-xs font-mono space-y-1">
                  <div>Gateway: <span className="text-sky-400">{preview.gateway}</span> | Currency: {preview.currency}</div>
                  <div>Tax ({preview.taxType}): {(preview.taxAmountCents / 100).toFixed(2)} | Total: {(preview.totalCents / 100).toFixed(2)}</div>
                </div>
              )}
            </div>
          )}

          {tab === "plans" && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {plans.map((p) => (
                <div key={p.id} className="rounded-xl border border-slate-800 bg-[#0d1322] p-4">
                  <div className="font-semibold text-sm">{p.name}</div>
                  <div className="text-xs text-slate-400">{p.code} • {p.billingInterval}</div>
                  <div className="text-lg font-bold mt-2">{p.currency} {(p.amountCents / 100).toFixed(2)}</div>
                </div>
              ))}
            </div>
          )}

          {tab === "webhooks" && (
            <div className="rounded-xl border border-slate-800 bg-[#0d1322] p-4 space-y-2 text-xs font-mono">
              <div className="flex items-center gap-2 font-sans font-semibold text-sm mb-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" /> Verified Webhook Ledger ({webhooks.length})
              </div>
              {webhooks.map((w) => (
                <div key={w.id} className="p-2 rounded border border-slate-800 flex justify-between">
                  <span>{w.gateway} • {w.eventType}</span>
                  <span className={w.verified ? "text-emerald-400" : "text-rose-400"}>{w.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
