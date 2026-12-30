import { fetchMarketCatalog } from "@/lib/hyperliquid/client";
import { isMarketMetadataIntegrityError, MarketMetadataIntegrityError } from "@/lib/market-identity";
import { MAX_BOOK_AGE_MS, MAX_FUTURE_SKEW_MS, qualifyMarketPrice, type BookQuote, type QualifiedMarketPrice } from "@/lib/price-quality";
import type { Market } from "@/lib/types";

export type QualifiedMarketUpdate = {
  market: Market;
  price: QualifiedMarketPrice;
  continuous: boolean;
  alertContinuityBreak: AlertContinuityBreak | null;
  historyContinuityStarted: boolean;
};

export type AlertContinuityBreak =
  | "new-qualified-segment"
  | "source-time-regressed"
  | "qualified-book-basis-changed";

type AlertContinuity = {
  oldestSourceAt: number;
  latestSourceAt: number;
  provenance: QualifiedMarketPrice["provenance"];
};

export const MARKET_CATALOG_REFRESH_MS = 60_000;
export const MAX_MARKET_CATALOG_SIZE = 900;

function marketIsOpen(market: Market, now: number) {
  return market.closesAt == null || Date.parse(market.closesAt) > now;
}

export class QualifiedMarketPipeline {
  private markets = new Map<string, Market>();
  private marketIdByCoin = new Map<string, string>();
  private quotes = new Map<string, BookQuote>();
  private monitoredCoins = new Set<string>();
  private alertContinuity = new Map<string, AlertContinuity>();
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
      const canonicalId = /^hip4:(0|[1-9]\d*):[a-f0-9]{64}$/.exec(market.identityKey ?? "")?.[1];
      if (!market.id || canonicalId !== market.id || !market.yesCoin || !market.noCoin || market.yesCoin === market.noCoin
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
        this.alertContinuity.delete(id);
        this.continuityStartedAt.delete(id);
      }
    }
    this.markets = markets;
    this.marketIdByCoin = marketIdByCoin;
    for (const coin of this.quotes.keys()) if (!marketIdByCoin.has(coin)) this.quotes.delete(coin);
    for (const marketId of this.alertContinuity.keys()) if (!markets.has(marketId)) this.alertContinuity.delete(marketId);
    for (const marketId of this.continuityStartedAt.keys()) if (!markets.has(marketId)) this.continuityStartedAt.delete(marketId);
    this.lastCatalogRefreshAt = refreshedAt;
    return this.coins();
  }

  private clearCatalog(refreshedAt: number) {
    this.markets.clear();
    this.marketIdByCoin.clear();
    this.quotes.clear();
    this.monitoredCoins.clear();
    this.alertContinuity.clear();
    this.continuityStartedAt.clear();
    this.lastCatalogRefreshAt = refreshedAt;
  }

  coins() {
    return new Set(this.coinPairs().flat());
  }

  coinPairs() {
    const now = this.now();
    return [...this.markets.values()]
      .filter((market) => marketIsOpen(market, now))
      .map((market) => [market.yesCoin, market.noCoin] as const);
  }

  setMonitoredCoins(coins: Iterable<string>) {
    const next = new Set([...coins].filter((coin) => this.marketIdByCoin.has(coin)));
    for (const coin of this.monitoredCoins) {
      if (next.has(coin)) continue;
      this.quotes.delete(coin);
      const marketId = this.marketIdByCoin.get(coin);
      if (marketId) {
        this.alertContinuity.delete(marketId);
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
    const receivedAt = this.now();
    if (!market || !marketIsOpen(market, receivedAt)) return null;
    const ageMs = receivedAt - quote.observedAt;
    // Validate the venue's source time on arrival. Retain accepted top-of-book
    // state only while its subscription is acknowledged; disconnect clears it.
    if (!Number.isFinite(quote.observedAt) || ageMs < -MAX_FUTURE_SKEW_MS || ageMs > MAX_BOOK_AGE_MS) return null;
    const existing = this.quotes.get(quote.coin);
    if (existing) {
      if (quote.observedAt < existing.observedAt) return null;
      if (quote.observedAt === existing.observedAt) {
        if (quote.bestBid === existing.bestBid && quote.bestAsk === existing.bestAsk) return null;
        // Conflicting observations at one source timestamp are ambiguous. Drop
        // the side and force the next accepted quote to establish new continuity.
        this.quotes.delete(quote.coin);
        this.alertContinuity.delete(marketId);
        this.continuityStartedAt.delete(marketId);
        return null;
      }
    }
    this.quotes.set(quote.coin, quote);
    const price = qualifyMarketPrice(market, this.quotes, receivedAt, { maxAgeMs: Number.POSITIVE_INFINITY });
    if (price.quality !== "qualified") {
      this.alertContinuity.delete(marketId);
      this.continuityStartedAt.delete(marketId);
      return null;
    }
    const previous = this.alertContinuity.get(marketId);
    const oldestSourceAt = price.observedAt;
    const latestSourceAt = Math.max(
      this.quotes.get(market.yesCoin)?.observedAt ?? oldestSourceAt,
      this.quotes.get(market.noCoin)?.observedAt ?? oldestSourceAt,
    );
    let alertContinuityBreak: AlertContinuityBreak | null = null;
    if (!previous) {
      alertContinuityBreak = "new-qualified-segment";
    } else if (oldestSourceAt < previous.oldestSourceAt || latestSourceAt < previous.latestSourceAt) {
      alertContinuityBreak = "source-time-regressed";
    } else if (price.provenance !== previous.provenance) {
      // Adding the companion book after reconnect changes the calculation.
      // Establish a baseline for the two-book price before arming a crossing.
      alertContinuityBreak = "qualified-book-basis-changed";
    }
    // A quiet book can stay valid for the life of its acknowledged
    // subscription. Losing that subscription clears this state.
    this.alertContinuity.set(marketId, { oldestSourceAt, latestSourceAt, provenance: price.provenance });
    const previousHistoryStart = this.continuityStartedAt.get(marketId);
    const historyStart = previousHistoryStart ?? receivedAt;
    if (previousHistoryStart == null) this.continuityStartedAt.set(marketId, historyStart);
    return {
      market: {
        ...market,
        priceQuality: "qualified",
        priceObservedAt: new Date(receivedAt).toISOString(),
        priceContinuityStartedAt: new Date(historyStart).toISOString(),
      },
      price,
      continuous: alertContinuityBreak == null,
      alertContinuityBreak,
      historyContinuityStarted: previousHistoryStart == null,
    };
  }

  activationBaseline(coin: string, identity: string, armedAt: number) {
    const marketId = this.marketIdByCoin.get(coin);
    const market = marketId == null ? undefined : this.markets.get(marketId);
    const now = this.now();
    if (!market || market.identityKey !== identity || !marketIsOpen(market, now)) return null;
    const continuity = this.alertContinuity.get(market.id);
    if (!continuity || !Number.isFinite(armedAt) || continuity.latestSourceAt < armedAt
      || now - continuity.latestSourceAt > MAX_BOOK_AGE_MS || !this.monitoredCoins.has(coin)) {
      return { probability: null };
    }
    // The qualifying observation occurred after the arm's database timestamp
    // and on the currently acknowledged stream. Seed only; never replay it.
    const price = qualifyMarketPrice(market, this.quotes, now, { maxAgeMs: Number.POSITIVE_INFINITY });
    return {
      probability: price.quality === "qualified"
        ? coin === market.yesCoin ? price.yesProbability : price.noProbability
        : null,
    };
  }

  qualifiedMarkets() {
    return this.snapshotMarkets().filter((market) => market.priceQuality === "qualified");
  }

  snapshotMarkets() {
    const now = this.now();
    const snapshot: Market[] = [];
    for (const market of this.markets.values()) {
      if (!marketIsOpen(market, now)) continue;
      const price = qualifyMarketPrice(market, this.quotes, now, { maxAgeMs: Number.POSITIVE_INFINITY });
      const continuityStartedAt = this.continuityStartedAt.get(market.id);
      if (price.quality !== "qualified" || continuityStartedAt == null || continuityStartedAt > now) {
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
        // Publish the snapshot's as-of time for the acknowledged book state.
        // Alert evaluation still uses the venue's observation timestamps.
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
