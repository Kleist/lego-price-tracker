import type { Browser } from "playwright";
import type { ShopOffer } from "../../types.ts";

export interface PriceRunnerResult {
  offers: ShopOffer[];
  shopsInStock: number;
  productUrl: string | null;
}

/**
 * Fetches Danish shop offers and total in-stock Danish shop count for a LEGO set
 * from PriceRunner.dk using Playwright.
 * Never attempts to bypass CAPTCHAs or bot challenges; returns null if challenged.
 */
export async function fetchPriceRunnerDk(
  browser: Browser | null,
  setNum: string,
): Promise<PriceRunnerResult | null> {
  if (!browser) return null;

  const context = await browser.newContext({
    locale: "da-DK",
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });

  try {
    const page = await context.newPage();
    const searchUrl = `https://www.pricerunner.dk/sp/lego-${encodeURIComponent(setNum)}.html`;
    const res = await page.goto(searchUrl, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });

    if (!res || res.status() >= 400) {
      return null;
    }

    await page.waitForTimeout(1500);

    // Bail out immediately if a CAPTCHA or challenge page is shown
    const pageTitle = await page.title();
    if (/captcha|verify|robot|challenge/i.test(pageTitle)) {
      console.warn(
        `[pricerunner] Challenge page encountered for ${setNum} — skipping.`,
      );
      return null;
    }

    // Find matching product page link containing the set number
    const productHref = await page.evaluate((targetSetNum) => {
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
    }, setNum);

    if (!productHref) {
      return null;
    }

    const productUrl = new URL(
      productHref,
      "https://www.pricerunner.dk",
    ).toString();
    const prodRes = await page.goto(productUrl, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });
    if (!prodRes || prodRes.status() >= 400) {
      return null;
    }
    await page.waitForTimeout(1800);

    const extracted = await page.evaluate(() => {
      const offers: {
        shop: string;
        priceDkk: number;
        inStock: boolean;
      }[] = [];

      // Try JSON-LD Product/AggregateOffer first for reliable structured data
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
                  !availability || /InStock|LimitedAvailability/i.test(availability);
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

    return { offers, shopsInStock, productUrl };
  } catch (err) {
    console.warn(
      `[pricerunner] Failed for ${setNum}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  } finally {
    await context.close();
  }
}
