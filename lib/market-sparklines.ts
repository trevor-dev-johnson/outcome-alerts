export type MarketSparklineSample = readonly [observedAtMs: number, yesProbability: number] | null;
export type MarketSparklineSeries = readonly MarketSparklineSample[];
export type MarketSparkline24hByMarket = Record<string, MarketSparklineSeries>;
