import "server-only";
import { z } from "zod";
import { logger } from "@/lib/logger";

/**
 * Live crude oil, from the front-month futures contract.
 *
 * WHAT THIS IS, precisely, because the label on the card depends on it:
 * Brent and WTI have no free live *spot* feed. What every finance site
 * shows as "the oil price" is the nearest-expiry futures contract —
 * ICE Brent (BZ=F) and NYMEX WTI (CL=F). That is a real, continuously
 * traded price, not a daily settlement, so it is legitimately live in
 * the way the EIA series is not. It is also a specific contract with a
 * specific expiry, so the contract name travels with the quote and is
 * printed next to it.
 *
 * PROVENANCE CAVEAT: this reads Yahoo Finance's charting endpoint,
 * which is public but undocumented, and Yahoo's terms restrict
 * redistributing their market data. It is the honest way to get a live
 * figure without a licence, not a licensed feed, and it can change
 * shape or rate-limit without notice. Everything here therefore fails
 * soft — commodity-prices.ts falls back to the official EIA series when
 * this returns nothing, so the page degrades to an older real number
 * rather than to a gap. Swap this module out for a licensed provider
 * when there is budget for one; nothing above it needs to change.
 *
 * A descriptive User-Agent is sent rather than a spoofed browser one:
 * the endpoint answers 429 to a request with no UA at all, and
 * pretending to be Chrome to get around that would be a different kind
 * of dishonest.
 */

const ENDPOINT = "https://query1.finance.yahoo.com/v8/finance/chart";
const USER_AGENT = "CoinJeckoFinanceHub/1.0";

export const OIL_FUTURES_PROVIDER = "Yahoo Finance";
export const OIL_FUTURES_PROVIDER_URL = "https://finance.yahoo.com";

/** Commodity slug → front-month futures symbol. */
const SYMBOLS: Record<string, string> = {
  "brent-oil": "BZ=F",
  "wti-oil": "CL=F",
};

/**
 * A barrel of crude has never been worth less than a dollar or more
 * than a few hundred. A price outside this band means the response
 * shape changed under us, and rendering it would put a fictional
 * number on a finance page — refuse it instead.
 */
const MIN_PRICE = 1;
const MAX_PRICE = 1000;

const chartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: z.object({
            currency: z.string().nullish(),
            regularMarketPrice: z.number().finite(),
            /** Epoch SECONDS, not milliseconds. */
            regularMarketTime: z.number().int().positive(),
            regularMarketChangePercent: z.number().finite().nullish(),
            /**
             * shortName is hard-capped around 31 characters upstream,
             * which turns Brent into "…Last Day Financ". longName is
             * whole where it exists, so prefer it and keep shortName —
             * the only one WTI carries — as the fallback.
             */
            longName: z.string().nullish(),
            shortName: z.string().nullish(),
            fullExchangeName: z.string().nullish(),
          }),
        }),
      )
      .min(1),
  }),
});

export interface OilFuturesQuote {
  price: number;
  quotedAt: string;
  /** Percent change on the session, when reported. */
  changePercent: number | null;
  /** e.g. "Crude Oil Oct 26" — which contract this price belongs to. */
  contract: string | null;
  /** e.g. "NY Mercantile". */
  exchange: string | null;
}

/**
 * One symbol. Returns null on any doubt at all — a bad status, an
 * unexpected shape, a non-USD quote, a price outside the sanity band —
 * so the caller can fall back to the official series.
 */
async function fetchSymbol(
  slug: string,
  symbol: string,
): Promise<readonly [string, OilFuturesQuote | null]> {
  try {
    const url = `${ENDPOINT}/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(8000),
      next: { revalidate: 60 },
    });

    if (!response.ok) {
      logger.warn("commodity.oil_live_upstream_error", {
        symbol,
        status: response.status,
      });
      return [slug, null] as const;
    }

    const parsed = chartSchema.safeParse(await response.json());
    if (!parsed.success) {
      logger.warn("commodity.oil_live_unexpected_shape", { symbol });
      return [slug, null] as const;
    }

    const meta = parsed.data.chart.result[0]?.meta;
    if (!meta) return [slug, null] as const;

    // The cards say USD/barrel. If the feed ever answers in something
    // else, the number under that label would be a lie.
    if (meta.currency && meta.currency.toUpperCase() !== "USD") {
      logger.warn("commodity.oil_live_wrong_currency", {
        symbol,
        currency: meta.currency,
      });
      return [slug, null] as const;
    }

    const price = meta.regularMarketPrice;
    if (price < MIN_PRICE || price > MAX_PRICE) {
      logger.warn("commodity.oil_live_implausible_price", { symbol, price });
      return [slug, null] as const;
    }

    return [
      slug,
      {
        price,
        quotedAt: new Date(meta.regularMarketTime * 1000).toISOString(),
        changePercent: meta.regularMarketChangePercent ?? null,
        contract: meta.longName ?? meta.shortName ?? null,
        exchange: meta.fullExchangeName ?? null,
      },
    ] as const;
  } catch (err) {
    logger.warn("commodity.oil_live_fetch_failed", {
      symbol,
      reason: err instanceof Error ? err.message : "unknown",
    });
    return [slug, null] as const;
  }
}

/** Keyed by commodity slug; a missing benchmark is null, not absent. */
export async function fetchOilFutures(): Promise<
  Record<string, OilFuturesQuote | null>
> {
  const entries = await Promise.all(
    Object.entries(SYMBOLS).map(([slug, symbol]) => fetchSymbol(slug, symbol)),
  );
  return Object.fromEntries(entries);
}
