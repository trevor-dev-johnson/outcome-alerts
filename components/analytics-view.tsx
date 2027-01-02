"use client";

import { useEffect, useRef } from "react";
import { track } from "@/lib/analytics/browser";
import type { pageEvents } from "@/lib/analytics/events";

export function AnalyticsView({ event }: { event: typeof pageEvents[number] }) {
  const recorded = useRef(false);
  useEffect(() => {
    if (recorded.current) return;
    recorded.current = true;
    track(event);
  }, [event]);
  return null;
}
