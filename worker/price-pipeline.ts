import { fetchMarketCatalog } from "@/lib/hyperliquid/client";
import { isMarketMetadataIntegrityError, MarketMetadataIntegrityError } from "@/lib/market-identity";
import { MAX_BOOK_AGE_MS, MAX_FUTURE_SKEW_MS, qualifyMarketPrice, type BookQuote, type QualifiedMarketPrice } from "@/lib/price-quality";
import type { Market } from "@/lib/types";

export type QualifiedMarketUpdate = {
  market: Market;
  price: QualifiedMarketPrice;
  continuous: boolean;
};

export const MARKET_CATALOG_REFRESH_MS = 60_000;
export const MAX_MARKET_CATALOG_SIZE = 900;

export class QualifiedMarketPipeline {
  private markets = new Map<string, Market>();
  private marketIdByCoin = new Map<string, string>();
  private quotes = new Map<string, BookQuote>();
  private monitoredCoins = new Set<string>();
  private lastQualifiedAt = new Map<string, number>();
  private continuityStartedAt = new Map<string, number>();
  private lastCatalogRefreshAt: number | null = null;
  private catalogRefreshInFlight: Promise<Set<string>> | null = null;

  constructor(
    private readonly loadCatalog: () => Promise<Market[]> = fetchMarketCatalog,
    private readonly now: () => number = Date.now,
  ) {}

  refreshCatalog() {
    const now = this.now();
    if (
      this.lastCatalogRefreshAt != null &&
      now - this.lastCatalogRefreshAt >= 0 &&
      now - this.lastCatalogRefreshAt < MARKET_CATALOG_REFRESH_MS
    ) return Promise.resolve(this.coins());
    if (!this.catalogRefreshInFlight) {
      this.catalogRefreshInFlight = this.loadCatalog()
        .then((catalog) => this.installCatalog(catalog, now))
        .catch((error) => {
          if (isMarketMetadataIntegrityError(error)) this.clearCatalog(now);
          throw error;
        })
        .finally(() => { this.catalogRefreshInFlight = null; });
    }
    return this.catalogRefreshInFlight;
  }

  private installCatalog(catalog: Market[], refreshedAt: number) {
    if (catalog.length > MAX_MARKET_CATALOG_SIZE) {
      throw new MarketMetadataIntegrityError("Catalog exceeds the supported market limit");
    }
    const markets = new Map<string, Market>();
    const marketIdByCoin = new Map<string, string>();
    for (const market of catalog) {
      if (!market.id || !market.identityKey || !market.yesCoin || !market.noCoin || market.yesCoin === market.noCoin
        || markets.has(market.id) || marketIdByCoin.has(market.yesCoin) || marketIdByCoin.has(market.noCoin)) {
        throw new MarketMetadataIntegrityError("Catalog contains unresolved or conflicting identity");
      }
      markets.set(market.id, { ...market, yesPrice: null, noPrice: null });
      marketIdByCoin.set(market.yesCoin, market.id);
      marketIdByCoin.set(market.noCoin, market.id);
    }
    for (const [id, previous] of this.markets) {
      const replacement = markets.get(id);
      if (replacement && replacement.identityKey !== previous.identityKey) {
        this.quotes.delete(previous.yesCoin);
        this.quotes.delete(previous.noCoin);
        this.lastQualifiedAt.delete(id);
        this.continuityStartedAt.delete(id);
      }
    }
    this.markets = markets;
    this.marketIdByCoin = marketIdByCoin;
    for (const coin of this.quotes.keys()) if (!marketIdByCoin.has(coin)) this.quotes.delete(coin);
    for (const marketId of this.lastQualifiedAt.keys()) if (!markets.has(marketId)) this.lastQualifiedAt.delete(marketId);
    for (const marketId of this.continuityStartedAt.keys()) if (!markets.has(marketId)) this.continuityStartedAt.delete(marketId);
    this.lastCatalogRefreshAt = refreshedAt;
    return this.coins();
  }

  private clearCatalog(refreshedAt: number) {
    this.markets.clear();
    this.marketIdByCoin.clear();
    this.quotes.clear();
    this.monitoredCoins.clear();
    this.lastQualifiedAt.clear();
    this.continuityStartedAt.clear();
    this.lastCatalogRefreshAt = refreshedAt;
  }

  coins() {
    return new Set(this.marketIdByCoin.keys());
  }

  coinPairs() {
    return [...this.markets.values()].map((market) => [market.yesCoin, market.noCoin] as const);
  }

  setMonitoredCoins(coins: Iterable<string>) {
    const next = new Set([...coins].filter((coin) => this.marketIdByCoin.has(coin)));
    for (const coin of this.monitoredCoins) {
      if (next.has(coin)) continue;
      this.quotes.delete(coin);
      const marketId = this.marketIdByCoin.get(coin);
      if (marketId) {
        this.lastQualifiedAt.delete(marketId);
        this.continuityStartedAt.delete(marketId);
      }
    }
    this.monitoredCoins = next;
  }

  monitoringCoverage() {
    let monitoredMarkets = 0;
    for (const market of this.markets.values()) {
      if (this.monitoredCoins.has(market.yesCoin) || this.monitoredCoins.has(market.noCoin)) {
        monitoredMarkets += 1;
      }
    }
    return {
      catalogMarkets: this.markets.size,
      monitoredMarkets,
      unmonitoredMarkets: this.markets.size - monitoredMarkets,
      monitoredCoins: this.monitoredCoins.size,
    };
  }

  updateQuote(quote: BookQuote): QualifiedMarketUpdate | null {
    const marketId = this.marketIdByCoin.get(quote.coin);
    if (!marketId || !this.monitoredCoins.has(quote.coin)) return null;
    const market = this.markets.get(marketId);
    if (!market) return null;
    const receivedAt = this.now();
    const ageMs = receivedAt - quote.observedAt;
    // BBO messages are change events. Validate their source time when they
    // arrive, then retain the accepted book state only while the subscription
    // remains acknowledged. setMonitoredCoins clears it on disconnect.
    if (!Number.isFinite(quote.observedAt) || ageMs < -MAX_FUTURE_SKEW_MS || ageMs > MAX_BOOK_AGE_MS) return null;
    const existing = this.quotes.get(quote.coin);
    if (existing) {
      if (quote.observedAt < existing.observedAt) return null;
      if (quote.observedAt === existing.observedAt) {
        if (quote.bestBid === existing.bestBid && quote.bestAsk === existing.bestAsk) return null;
        // Conflicting observations at one source timestamp are ambiguous. Drop
        // the side and force the next accepted quote to establish new continuity.
        this.quotes.delete(quote.coin);
        this.lastQualifiedAt.delete(marketId);
        this.continuityStartedAt.delete(marketId);
        return null;
      }
    }
    this.quotes.set(quote.coin, quote);
    const price = qualifyMarketPrice(market, this.quotes, receivedAt, { maxAgeMs: Number.POSITIVE_INFINITY });
    if (price.quality !== "qualified") return null;
    const previous = this.lastQualifiedAt.get(marketId);
    const continuous = previous != null && price.observedAt >= previous && price.observedAt - previous <= MAX_BOOK_AGE_MS;
    if (!continuous) this.continuityStartedAt.set(marketId, price.observedAt);
    this.lastQualifiedAt.set(marketId, price.observedAt);
    return {
      market: {
        ...market,
        priceContinuityStartedAt: new Date(this.continuityStartedAt.get(marketId)!).toISOString(),
      },
      price,
      continuous,
    };
  }

  qualifiedMarkets() {
    return this.snapshotMarkets().filter((market) => market.priceQuality === "qualified");
  }

  snapshotMarkets() {
    const now = this.now();
    const snapshot: Market[] = [];
    for (const market of this.markets.values()) {
      const price = qualifyMarketPrice(market, this.quotes, now, { maxAgeMs: Number.POSITIVE_INFINITY });
      const continuityStartedAt = this.continuityStartedAt.get(market.id);
      if (price.quality !== "qualified" || continuityStartedAt == null || continuityStartedAt > price.observedAt) {
        snapshot.push({
          ...market,
          yesPrice: null,
          noPrice: null,
          priceQuality: "unverified",
          priceProvenance: "legacy-unverified",
          priceObservedAt: null,
          priceContinuityStartedAt: null,
          yesBestBid: null,
          yesBestAsk: null,
          noBestBid: null,
          noBestAsk: null,
          maxSpread: null,
        });
        continue;
      }
      snapshot.push({
        ...market,
        yesPrice: price.yesProbability,
        noPrice: price.noProbability,
        priceQuality: "qualified",
        priceProvenance: price.provenance,
        // An acknowledged BBO subscription is an ordered live view: the
        // absence of a change means the retained BBO is still current. Publish
        // the snapshot's as-of time, while alert evaluation remains driven only
        // by genuine source change events.
        priceObservedAt: new Date(now).toISOString(),
        priceContinuityStartedAt: new Date(continuityStartedAt).toISOString(),
        yesBestBid: price.yesBestBid,
        yesBestAsk: price.yesBestAsk,
        noBestBid: price.noBestBid,
        noBestAsk: price.noBestAsk,
        maxSpread: price.maxSpread,
      });
    }
    return snapshot.sort((a, b) => a.id.localeCompare(b.id));
  }
}
