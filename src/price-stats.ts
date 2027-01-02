import type { HistoryEntry, LegoSet } from "./types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid] ?? 0);
  }
  const a = sorted[mid - 1] ?? 0;
  const b = sorted[mid] ?? 0;
  return Math.round((a + b) / 2);
}

export function computeMedianPriceLastYear(
  history: HistoryEntry[],
  referenceDateIso: string,
): number | null {
  const refMs = Date.parse(referenceDateIso.slice(0, 10));
  if (Number.isNaN(refMs)) return null;
  const cutoffMs = refMs - 365 * DAY_MS;

  const prices: number[] = [];
  for (const entry of history) {
    if (entry.minPriceDkk === null) continue;
    const entryMs = Date.parse(entry.date);
    if (!Number.isNaN(entryMs) && entryMs >= cutoffMs && entryMs <= refMs) {
      prices.push(entry.minPriceDkk);
    }
  }
  return computeMedian(prices);
}

/**
 * Finds the most recent recorded price on or before `referenceDate - days`
 * (within a 7-day lookback window so occasional missing days still match).
 */
export function findPriceDaysAgo(
  history: HistoryEntry[],
  referenceDateIso: string,
  days: number,
): number | null {
  const refMs = Date.parse(referenceDateIso.slice(0, 10));
  if (Number.isNaN(refMs)) return null;
  const targetMs = refMs - days * DAY_MS;
  const minBoundMs = targetMs - 7 * DAY_MS;

  let bestMs = Number.NEGATIVE_INFINITY;
  let bestPrice: number | null = null;
  for (const entry of history) {
    if (entry.minPriceDkk === null) continue;
    const entryMs = Date.parse(entry.date);
    if (
      !Number.isNaN(entryMs) &&
      entryMs <= targetMs &&
      entryMs >= minBoundMs &&
      entryMs >= bestMs
    ) {
      bestMs = entryMs;
      bestPrice = entry.minPriceDkk;
    }
  }
  return bestPrice;
}

export function computePercentChange(
  currentPrice: number | null,
  referencePrice: number | null,
): number | null {
  if (
    currentPrice === null ||
    referencePrice === null ||
    referencePrice <= 0
  ) {
    return null;
  }
  return (
    Math.round(((currentPrice - referencePrice) / referencePrice) * 1000) / 10
  );
}

export function extractLegoOfferPrice(history: HistoryEntry[]): number | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry?.legoPriceDkk) return entry.legoPriceDkk;
    const legoOffer = entry?.offers?.find((o) =>
      /^lego(\.com)?$/i.test(o.shop.trim()),
    );
    if (legoOffer) return legoOffer.priceDkk;
  }
  return null;
}

export function applyPriceStats(
  set: LegoSet,
  history: HistoryEntry[],
  referenceDateIso: string,
): void {
  if (set.legoPriceDkk === null) {
    const inferredRrp = extractLegoOfferPrice(history);
    if (inferredRrp !== null) {
      set.legoPriceDkk = inferredRrp;
    }
  }
  set.medianPrice1yDkk = computeMedianPriceLastYear(history, referenceDateIso);
  set.pctVsListPrice = computePercentChange(
    set.latestMinPriceDkk,
    set.legoPriceDkk,
  );
  set.pctVsMedian1y = computePercentChange(
    set.latestMinPriceDkk,
    set.medianPrice1yDkk,
  );
  set.pctChange7d = computePercentChange(
    set.latestMinPriceDkk,
    findPriceDaysAgo(history, referenceDateIso, 7),
  );
  set.pctChange30d = computePercentChange(
    set.latestMinPriceDkk,
    findPriceDaysAgo(history, referenceDateIso, 30),
  );
}
