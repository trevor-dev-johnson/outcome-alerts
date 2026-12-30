export type Outcome = "YES" | "NO";
export type Operator = "above" | "below";
export type AlertStatus = "active" | "triggered" | "disabled";
export type MarketSource = "live" | "preview" | "stale";
export type MarketCategory = "Sports" | "Crypto" | "Economics" | "Business" | "Other";

export interface Market {
  id: string;
  identityKey?: string;
  name: string;
  searchTerms?: string[];
  description?: string;
  category?: MarketCategory;
  venue?: string;
  protocolNative?: boolean;
  yesCoin: string;
  noCoin: string;
  yesPrice: number | null;
  noPrice: number | null;
  priceQuality?: "qualified" | "unverified";
  priceUnavailableReason?: "stale";
  priceProvenance?: "hyperliquid-bbo-yes" | "hyperliquid-bbo-no" | "hyperliquid-bbo-dual" | "legacy-unverified";
  priceObservedAt?: string | null;
  priceContinuityStartedAt?: string | null;
  yesBestBid?: number | null;
  yesBestAsk?: number | null;
  noBestBid?: number | null;
  noBestAsk?: number | null;
  maxSpread?: number | null;
  volume24hUsd?: number | null;
  closesAt?: string | null;
}

export interface MarketSnapshot {
  markets: Market[];
  source: MarketSource;
  fetchedAt: string;
  volume24hUsd: number | null;
}

export interface Alert {
  id: string;
  user_id: string;
  market_id: string;
  market_identity_key?: string | null;
  yes_coin?: string | null;
  no_coin?: string | null;
  market_name: string;
  outcome: Outcome;
  operator: Operator;
  threshold: number;
  status: AlertStatus;
  arm_generation: number;
  last_observed_price: number | null;
  triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Profile {
  id: string;
  telegram_user_id: number | null;
  telegram_chat_id: number | null;
  telegram_username: string | null;
  telegram_connected_at: string | null;
  created_at: string;
}
