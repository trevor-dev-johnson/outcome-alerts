"use client";

import { createContext, useContext, useMemo, useState } from "react";
import type { MarketSource } from "@/lib/types";

export interface MarketDataStatus {
  source: MarketSource;
  fetchedAt: string;
  label?: string;
}

interface MarketDataStatusContextValue {
  status: MarketDataStatus | null;
  setStatus: React.Dispatch<React.SetStateAction<MarketDataStatus | null>>;
}

const MarketDataStatusContext = createContext<MarketDataStatusContextValue | null>(null);

export function MarketDataStatusProvider({
  children,
  initialStatus = null,
}: {
  children: React.ReactNode;
  initialStatus?: MarketDataStatus | null;
}) {
  const [status, setStatus] = useState<MarketDataStatus | null>(initialStatus);
  const value = useMemo(() => ({ status, setStatus }), [status]);

  return <MarketDataStatusContext.Provider value={value}>{children}</MarketDataStatusContext.Provider>;
}

export function useMarketDataStatus() {
  const value = useContext(MarketDataStatusContext);
  if (!value) throw new Error("useMarketDataStatus must be used inside MarketDataStatusProvider");
  return value;
}
