import type { Browser } from "playwright";

export interface LegoDkLastChanceResult {
  retiringSetNums: Set<string>;
  pricesDkk: Map<string, number>;
  fetchedOk: boolean;
}

const LAST_CHANCE_BASE =
  "https://www.lego.com/da-dk/categories/last-chance-to-buy";

export function parseDkkPrice(text: string): number | null {
  // Handles "1.299,00 kr.", "3399 kr", "1.299 kr."
  const match = /(\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?\s*kr/i.exec(text);
  if (!match?.[1]) return null;
  const numeric = Number.parseInt(match[1].replace(/\./g, ""), 10);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

export function extractSetNumFromLegoUrl(href: string): string | null {
  const match = /-(\d{4,6})(?:[/?#]|$)/.exec(href);
  return match?.[1] ?? null;
}

/**
 * Loads LEGO.com DK's "Udgår snart / Last Chance to Buy" pages with Playwright
 * to identify sets officially marked as retiring soon and their DK RRP.
 * Never attempts to bypass CAPTCHAs or bot challenges; returns fetchedOk=false if blocked.
 */
export async function fetchLegoDkLastChance(
  browser: Browser | null,
  maxPages = 8,
): Promise<LegoDkLastChanceResult> {
  const retiringSetNums = new Set<string>();
  const pricesDkk = new Map<string, number>();

  if (!browser) {
    return { retiringSetNums, pricesDkk, fetchedOk: false };
  }

  const context = await browser.newContext({
    locale: "da-DK",
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });

  try {
    const page = await context.newPage();
    let anyPageSucceeded = false;

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      const url =
        pageNum === 1 ? LAST_CHANCE_BASE : `${LAST_CHANCE_BASE}?page=${pageNum}`;
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 25_000,
      });

      if (!response || response.status() >= 400) {
        console.warn(
          `[lego-dk] HTTP ${response?.status() ?? "ERR"} on page ${pageNum} — stopping.`,
        );
        break;
      }

      await page.waitForTimeout(1500);

      const items = await page.evaluate(() => {
        const cards = Array.from(
          document.querySelectorAll(
            'li[data-test="product-item"], article[data-test="product-leaf"]',
          ),
        );
        return cards.map((card) => {
          const link = card.querySelector<HTMLAnchorElement>(
            'a[href*="/product/"]',
          );
          const href = link?.getAttribute("href") ?? "";
          const text = card.textContent ?? "";
          return { href, text };
        });
      });

      if (items.length === 0) {
        break;
      }

      anyPageSucceeded = true;
      let addedOnPage = 0;
      for (const item of items) {
        const setNum = extractSetNumFromLegoUrl(item.href);
        if (!setNum) continue;
        if (!retiringSetNums.has(setNum)) {
          retiringSetNums.add(setNum);
          addedOnPage++;
        }
        const price = parseDkkPrice(item.text);
        if (price !== null && !pricesDkk.has(setNum)) {
          pricesDkk.set(setNum, price);
        }
      }

      if (addedOnPage === 0) break;
    }

    return { retiringSetNums, pricesDkk, fetchedOk: anyPageSucceeded };
  } catch (err) {
    console.warn(
      `[lego-dk] Failed to fetch last-chance-to-buy: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { retiringSetNums, pricesDkk, fetchedOk: false };
  } finally {
    await context.close();
  }
}
