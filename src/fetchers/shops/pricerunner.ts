import type { Browser } from "playwright";
import type { ShopOffer } from "../../types.ts";

export interface HistoricPricePoint {
  date: string;
  minPriceDkk: number;
  cheapestShop: string | null;
}

export interface PriceRunnerResult {
  offers: ShopOffer[];
  shopsInStock: number;
  productUrl: string | null;
  priceHistory: HistoricPricePoint[];
}

export interface PriceRunnerFetchOptions {
  includeHistory?: boolean;
  knownProductUrl?: string | null;
}

export function extractPriceRunnerProductId(url: string): string | null {
  const match = /\/pl\/\d+-(\d+)(?:\/|$)/.exec(url);
  return match?.[1] ?? null;
}

export function parsePriceRunnerHistoryPayload(
  payload: unknown,
): HistoricPricePoint[] {
  if (!payload || typeof payload !== "object") return [];
  const rawHistory = (payload as { history?: unknown }).history;
  if (!Array.isArray(rawHistory)) return [];

  const byDate = new Map<string, HistoricPricePoint>();
  for (const item of rawHistory) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const timestamp =
      typeof rec.timestamp === "string" ? rec.timestamp.trim() : "";
    const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(timestamp);
    if (!dateMatch?.[1]) continue;

    const priceNum = Number(rec.price);
    if (!Number.isFinite(priceNum) || priceNum <= 0) continue;
    const priceDkk = Math.round(priceNum);

    const merchantName =
      typeof rec.merchantName === "string" && rec.merchantName.trim().length > 0
        ? rec.merchantName.trim()
        : null;

    const date = dateMatch[1];
    const prev = byDate.get(date);
    if (!prev || priceDkk < prev.minPriceDkk) {
      byDate.set(date, {
        date,
        minPriceDkk: priceDkk,
        cheapestShop: merchantName,
      });
    }
  }

  return Array.from(byDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
}

/**
 * Fetches Danish shop offers, total in-stock Danish shop count, and optionally
 * historic daily lowest Danish prices for a LEGO set from PriceRunner.dk using Playwright.
 * Never attempts to bypass CAPTCHAs or bot challenges; returns null if challenged.
 */
export async function fetchPriceRunnerDk(
  browser: Browser | null,
  setNum: string,
  options: PriceRunnerFetchOptions = {},
): Promise<PriceRunnerResult | null> {
  if (!browser) return null;

  const context = await browser.newContext({
    locale: "da-DK",
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });

  try {
    const page = await context.newPage();
    let productUrl: string | null =
      options.knownProductUrl &&
      extractPriceRunnerProductId(options.knownProductUrl)
        ? options.knownProductUrl
        : null;

    if (!productUrl) {
      const searchCandidates = [
        `https://www.pricerunner.dk/results?q=LEGO+${encodeURIComponent(setNum)}`,
        `https://www.pricerunner.dk/sp/lego-${encodeURIComponent(setNum)}.html`,
      ];

      for (const searchUrl of searchCandidates) {
        const res = await page.goto(searchUrl, {
          waitUntil: "domcontentloaded",
          timeout: 20_000,
        });

        if (!res || res.status() >= 400) {
          continue;
        }

        // Wait briefly for client-side results or redirect
        await page
          .waitForSelector('a[href*="/pl/"]', { timeout: 5_000 })
          .catch(() => null);

        // Bail out immediately if a CAPTCHA or challenge page is shown
        const pageTitle = await page.title().catch(() => "");
        if (/captcha|verify|robot|challenge/i.test(pageTitle)) {
          console.warn(
            `[pricerunner] Challenge page encountered for ${setNum} — skipping.`,
          );
          return null;
        }

        // If PriceRunner redirected straight to a /pl/ product page, use it
        if (extractPriceRunnerProductId(page.url())) {
          productUrl = page.url();
          break;
        }

        // Find matching product page link containing the set number
        const productHref = await page
          .evaluate((targetSetNum) => {
            const re = new RegExp(`(?:^|\\D)${targetSetNum}(?:\\D|$)`);
            const links = Array.from(
              document.querySelectorAll<HTMLAnchorElement>('a[href*="/pl/"]'),
            );
            for (const link of links) {
              const text = `${link.textContent ?? ""} ${link.getAttribute("href") ?? ""}`;
              if (/lego/i.test(text) && re.test(text)) {
                return link.getAttribute("href");
              }
            }
            return null;
          }, setNum)
          .catch(() => null);

        if (productHref) {
          productUrl = new URL(
            productHref,
            "https://www.pricerunner.dk",
          ).toString();
          break;
        }
      }

      if (!productUrl) {
        return null;
      }
    }

    const prodRes = await page.goto(productUrl, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });
    if (!prodRes || prodRes.status() >= 400) {
      return null;
    }
    await page.waitForTimeout(1800);

    const prodTitle = await page.title();
    if (/captcha|verify|robot|challenge/i.test(prodTitle)) {
      console.warn(
        `[pricerunner] Challenge page encountered on product page for ${setNum} — skipping.`,
      );
      return null;
    }

    const extracted = await page.evaluate(() => {
      const offers: {
        shop: string;
        priceDkk: number;
        inStock: boolean;
      }[] = [];

      const ldScripts = Array.from(
        document.querySelectorAll('script[type="application/ld+json"]'),
      );
      let aggregateOfferCount: number | null = null;
      let aggregateLowPrice: number | null = null;

      for (const script of ldScripts) {
        try {
          const parsed = JSON.parse(script.textContent ?? "") as Record<
            string,
            unknown
          >;
          const items = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of items) {
            if (item["@type"] !== "Product") continue;
            const offerObj = item.offers as
              | Record<string, unknown>
              | undefined;
            if (!offerObj) continue;
            if (typeof offerObj.offerCount === "number") {
              aggregateOfferCount = offerObj.offerCount;
            }
            if (
              typeof offerObj.lowPrice === "number" ||
              typeof offerObj.lowPrice === "string"
            ) {
              const p = Number(offerObj.lowPrice);
              if (Number.isFinite(p) && p > 0) {
                aggregateLowPrice = Math.round(p);
              }
            }
            if (Array.isArray(offerObj.offers)) {
              for (const o of offerObj.offers as Record<string, unknown>[]) {
                const seller = o.seller as Record<string, unknown> | undefined;
                const shop =
                  typeof seller?.name === "string" ? seller.name.trim() : "";
                const price = Number(o.price);
                const availability = String(o.availability ?? "");
                const inStock =
                  !availability ||
                  /InStock|LimitedAvailability/i.test(availability);
                if (shop && Number.isFinite(price) && price > 0) {
                  offers.push({
                    shop,
                    priceDkk: Math.round(price),
                    inStock,
                  });
                }
              }
            }
          }
        } catch {
          // ignore malformed JSON-LD blocks
        }
      }

      return { offers, aggregateOfferCount, aggregateLowPrice };
    });

    // Optionally backfill historic daily lowest prices using PriceRunner's own frontend endpoint
    let priceHistory: HistoricPricePoint[] = [];
    const productId = extractPriceRunnerProductId(page.url() || productUrl);
    if (options.includeHistory && productId) {
      for (const interval of ["ALL", "ONE_YEAR", "THREE_MONTHS"] as const) {
        const payload = await page.evaluate(
          async ({ id, selectedInterval }) => {
            try {
              const apiUrl = `/dk/api/product-information-edge-rest/public/pricehistory/product/${encodeURIComponent(id)}/DK/DAY?selectedInterval=${selectedInterval}&filter=NATIONAL`;
              const r = await fetch(apiUrl, {
                headers: { accept: "application/json,text/plain,*/*" },
              });
              if (!r.ok) return null;
              return (await r.json()) as unknown;
            } catch {
              return null;
            }
          },
          { id: productId, selectedInterval: interval },
        );
        const parsed = parsePriceRunnerHistoryPayload(payload);
        if (parsed.length > 0) {
          priceHistory = parsed;
          break;
        }
      }
    }

    const inStockOffers = extracted.offers.filter((o) => o.inStock);
    const shopsInStock =
      inStockOffers.length > 0
        ? new Set(inStockOffers.map((o) => o.shop.toLowerCase())).size
        : (extracted.aggregateOfferCount ?? 0);

    const offers: ShopOffer[] = extracted.offers.map((o) => ({
      shop: o.shop,
      priceDkk: o.priceDkk,
      inStock: o.inStock,
      url: productUrl,
    }));

    if (offers.length === 0 && extracted.aggregateLowPrice) {
      offers.push({
        shop: "PriceRunner DK (lowest)",
        priceDkk: extracted.aggregateLowPrice,
        inStock: shopsInStock > 0,
        url: productUrl,
      });
    }

    return { offers, shopsInStock, productUrl, priceHistory };
  } catch (err) {
    console.warn(
      `[pricerunner] Failed for ${setNum}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  } finally {
    await context.close();
  }
}
