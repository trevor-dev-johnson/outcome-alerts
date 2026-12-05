"use client";

import { useActionState } from "react";
import { ArrowRight, Mail } from "lucide-react";
import Link from "next/link";
import { sendMagicLink, type LoginState } from "./actions";

export function LoginForm({ next, preview }: { next: string; preview: boolean }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(sendMagicLink, {});
  const messageId = state.error ? "login-error" : state.message ? "login-message" : undefined;
  return (
    <form action={action} aria-busy={pending}>
      <input name="next" type="hidden" value={next} />
      <div className="field">
        <label htmlFor="email">Email address</label>
        <div className="email-input"><Mail size={16} aria-hidden="true" /><input className="text-input" id="email" name="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" required aria-invalid={Boolean(state.error)} aria-describedby={messageId} /></div>
      </div>
      {state.error && <p className="message danger" id="login-error" role="alert">{state.error}</p>}
      {state.message && <p className="message" id="login-message" role="status">{state.message}</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Sending secure link…" : <>Send magic link <ArrowRight size={16} aria-hidden="true" /></>}</button>
      {preview && <Link href="/markets" className="btn btn-quiet">Open preview</Link>}
    </form>
  );
}
