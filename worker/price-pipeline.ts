import { fetchMarketCatalog } from "@/lib/hyperliquid/client";
import { isMarketMetadataIntegrityError, MarketMetadataIntegrityError } from "@/lib/market-identity";
import { MAX_BOOK_AGE_MS, qualifyMarketPrice, type BookQuote, type QualifiedMarketPrice } from "@/lib/price-quality";
import type { Market } from "@/lib/types";

export type QualifiedMarketUpdate = {
  market: Market;
  price: QualifiedMarketPrice;
  continuous: boolean;
};

export const MARKET_CATALOG_REFRESH_MS = 60_000;

export class QualifiedMarketPipeline {
  private markets = new Map<string, Market>();
  private marketIdByCoin = new Map<string, string>();
  private quotes = new Map<string, BookQuote>();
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
    this.lastQualifiedAt.clear();
    this.continuityStartedAt.clear();
    this.lastCatalogRefreshAt = refreshedAt;
  }

  coins() {
    return new Set(this.marketIdByCoin.keys());
  }

  updateQuote(quote: BookQuote): QualifiedMarketUpdate | null {
    const marketId = this.marketIdByCoin.get(quote.coin);
    if (!marketId) return null;
    this.quotes.set(quote.coin, quote);
    const market = this.markets.get(marketId);
    if (!market) return null;
    const price = qualifyMarketPrice(market, this.quotes, this.now());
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
    const now = this.now();
    const qualified: Market[] = [];
    for (const market of this.markets.values()) {
      const price = qualifyMarketPrice(market, this.quotes, now);
      if (price.quality !== "qualified") continue;
      const continuityStartedAt = this.continuityStartedAt.get(market.id);
      if (continuityStartedAt == null || continuityStartedAt > price.observedAt) continue;
      qualified.push({
        ...market,
        yesPrice: price.yesProbability,
        noPrice: price.noProbability,
        priceQuality: "qualified",
        priceProvenance: price.provenance,
        priceObservedAt: new Date(price.observedAt).toISOString(),
        priceContinuityStartedAt: new Date(continuityStartedAt).toISOString(),
        yesBestBid: price.yesBestBid,
        yesBestAsk: price.yesBestAsk,
        noBestBid: price.noBestBid,
        noBestAsk: price.noBestAsk,
        maxSpread: price.maxSpread,
      });
    }
    return qualified.sort((a, b) => a.id.localeCompare(b.id));
  }
}
