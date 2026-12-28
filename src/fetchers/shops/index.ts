import type { Browser } from "playwright";
import type { ShopOffer } from "../../types.ts";
import { fetchCoolshopOffer } from "./coolshop.ts";
import {
  fetchPriceRunnerDk,
  type HistoricPricePoint,
  type PriceRunnerFetchOptions,
} from "./pricerunner.ts";

export interface DanishMarketSnapshot {
  minPriceDkk: number | null;
  shopsInStock: number | null;
  cheapestShop: string | null;
  offers: ShopOffer[];
  pricerunnerUrl?: string;
  priceHistory: HistoricPricePoint[];
}

export function mergeShopOffers(
  offers: ShopOffer[],
  pricerunnerShopCount: number | null,
): DanishMarketSnapshot {
  const byShop = new Map<string, ShopOffer>();
  for (const offer of offers) {
    const key = offer.shop.trim().toLowerCase();
    const prev = byShop.get(key);
    if (
      !prev ||
      (offer.inStock && !prev.inStock) ||
      (offer.inStock === prev.inStock && offer.priceDkk < prev.priceDkk)
    ) {
      byShop.set(key, offer);
    }
  }

  const deduped = Array.from(byShop.values()).sort(
    (a, b) => a.priceDkk - b.priceDkk,
  );
  const inStockOffers = deduped.filter((o) => o.inStock);
  const cheapest = inStockOffers[0] ?? deduped[0] ?? null;

  const countedInStock = inStockOffers.length;
  const shopsInStock =
    pricerunnerShopCount !== null
      ? Math.max(pricerunnerShopCount, countedInStock)
      : deduped.length > 0
        ? countedInStock
        : null;

  return {
    minPriceDkk: cheapest?.priceDkk ?? null,
    shopsInStock,
    cheapestShop: cheapest?.shop ?? null,
    offers: deduped,
    priceHistory: [],
  };
}

export async function fetchDanishMarketForSet(
  setNum: string,
  browser: Browser | null,
  prOptions: PriceRunnerFetchOptions = {},
): Promise<DanishMarketSnapshot> {
  const [coolshopOffer, prResult] = await Promise.all([
    fetchCoolshopOffer(setNum),
    fetchPriceRunnerDk(browser, setNum, prOptions),
  ]);

  const allOffers: ShopOffer[] = [];
  if (coolshopOffer) allOffers.push(coolshopOffer);
  if (prResult) allOffers.push(...prResult.offers);

  const merged = mergeShopOffers(
    allOffers,
    prResult ? prResult.shopsInStock : null,
  );
  if (prResult?.productUrl) {
    merged.pricerunnerUrl = prResult.productUrl;
  }
  if (prResult?.priceHistory) {
    merged.priceHistory = prResult.priceHistory;
  }
  return merged;
}
