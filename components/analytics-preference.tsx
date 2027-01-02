"use client";

import { useState } from "react";
import { analyticsBrowserAllowed } from "@/lib/analytics/preference";

export function AnalyticsPreference({ controlsClassName }: { controlsClassName: string }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");

  async function choose(choice: "allow" | "off") {
    setPending(true);
    setFeedback("");
    try {
      const result = await fetch(`/api/product-analytics/preference?choice=${choice}`, {
        method: "POST",
        signal: AbortSignal.timeout(4000),
      });
      if (!result.ok) throw new Error("Preference unavailable");
      if (choice === "allow" && !analyticsBrowserAllowed(document.cookie)) {
        setFeedback("Browser analytics cookies were blocked.");
        return;
      }
      setFeedback(choice === "allow" ? "Browser analytics is allowed." : "Browser analytics turned off.");
    } catch {
      setFeedback(choice === "allow"
        ? "Browser analytics is currently unavailable."
        : "Couldn’t turn off browser analytics here. You can clear the cookies in your browser settings.");
    } finally {
      setPending(false);
    }
  }

  return <>
    <div className={controlsClassName}>
      <button className="btn btn-quiet" type="button" disabled={pending} onClick={() => void choose("allow")}>Allow browser analytics</button>
      <button className="btn btn-quiet" type="button" disabled={pending} onClick={() => void choose("off")}>Turn off browser analytics</button>
    </div>
    <p role="status">{feedback}</p>
  </>;
}
