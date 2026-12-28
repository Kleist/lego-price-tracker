import type { Browser, BrowserContext, Page } from "playwright";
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
  setName?: string;
}

export interface MatchedPriceRunnerProduct {
  id: string;
  url: string;
  name: string;
}

const ACCESSORY_PATTERN =
  /light\s*kit|lyssæt|led\s*light|led\s*kit|display\s*case|display\s*box|vitrine|akryl|acrylic|montre|wall\s*mount|vægbeslag|belysning|lightailing|briksmax|yeabricks|vonado/i;

const STOP_WORDS = new Set([
  "lego",
  "the",
  "and",
  "of",
  "for",
  "with",
  "set",
  "edition",
  "collectors",
  "collector",
  "ucs",
]);

function normalizeTokens(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export function extractPriceRunnerProductId(url: string): string | null {
  const match = /\/p[lir]\/\d+-(\d+)(?:\/|$)/.exec(url);
  return match?.[1] ?? null;
}

export function selectMatchingPriceRunnerProduct(
  payload: unknown,
  setNum: string,
  setName?: string,
): MatchedPriceRunnerProduct | null {
  if (!payload || typeof payload !== "object") return null;
  const products = (payload as { products?: unknown }).products;
  if (!Array.isArray(products)) return null;

  const setRe = new RegExp(`(?:^|\\D)${setNum}(?:\\D|$)`);
  const otherSetNumRe = /\b(\d{4,6})\b/g;
  const targetTokens = setName ? normalizeTokens(setName) : [];

  let bestByNum: { score: number; product: MatchedPriceRunnerProduct } | null =
    null;
  let bestByName: { score: number; product: MatchedPriceRunnerProduct } | null =
    null;

  for (const item of products) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawUrl = typeof rec.url === "string" ? rec.url.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const id =
      (typeof rec.id === "string" ? rec.id.trim() : "") ||
      extractPriceRunnerProductId(rawUrl) ||
      "";
    if (!id || !rawUrl || !rawUrl.includes("/pl/")) continue;
    if (ACCESSORY_PATTERN.test(name)) continue;

    const fullText = `${name} ${rawUrl}`;
    const brand = rec.brand as { name?: unknown } | null | undefined;
    const brandName = typeof brand?.name === "string" ? brand.name : "";
    const isLegoBrand = /^lego$/i.test(brandName.trim());
    const mentionsLego = /\blego\b/i.test(fullText);
    const isToysCategory = /\/pl\/72-/.test(rawUrl);

    if (!isLegoBrand && !mentionsLego && !isToysCategory) continue;

    const fullUrl = new URL(rawUrl, "https://www.pricerunner.dk").toString();

    // 1. Exact set-number match (highest confidence)
    if (setRe.test(fullText)) {
      let score = 0;
      if (isLegoBrand) score += 10;
      if (mentionsLego) score += 5;
      if (isToysCategory) score += 4;
      if (setRe.test(name)) score += 6;
      if (!bestByNum || score > bestByNum.score) {
        bestByNum = { score, product: { id, url: fullUrl, name } };
      }
      continue;
    }

    // 2. Fallback: normalized set-name match when PriceRunner omits the set number
    if (targetTokens.length >= 2 && (isLegoBrand || mentionsLego)) {
      // Reject if the candidate explicitly names a DIFFERENT 4-6 digit LEGO set number
      const mentionedNums = [...name.matchAll(otherSetNumRe)].map((m) => m[1]);
      if (mentionedNums.some((n) => n && n !== setNum && !/^20\d{2}$/.test(n))) {
        continue;
      }

      const candidateTokens = new Set(normalizeTokens(name));
      const matchedCount = targetTokens.filter((t) =>
        candidateTokens.has(t),
      ).length;
      const ratio = matchedCount / targetTokens.length;
      if (matchedCount >= 2 && ratio >= 0.8) {
        const score =
          matchedCount * 5 +
          (isLegoBrand ? 10 : 0) +
          (isToysCategory ? 4 : 0);
        if (!bestByName || score > bestByName.score) {
          bestByName = { score, product: { id, url: fullUrl, name } };
        }
      }
    }
  }

  return bestByNum?.product ?? bestByName?.product ?? null;
}

export function parsePriceRunnerOffersPayload(
  payload: unknown,
  productUrl: string,
): { offers: ShopOffer[]; shopsInStock: number } {
  if (!payload || typeof payload !== "object") {
    return { offers: [], shopsInStock: 0 };
  }
  const rec = payload as {
    offers?: unknown;
    merchants?: Record<string, { name?: unknown }> | null;
  };
  if (!Array.isArray(rec.offers)) {
    return { offers: [], shopsInStock: 0 };
  }

  const merchants = rec.merchants ?? {};
  const offers: ShopOffer[] = [];
  const inStockShops = new Set<string>();

  for (const item of rec.offers) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const priceObj = o.price as { amount?: unknown; currency?: unknown } | null;
    if (!priceObj) continue;
    if (
      typeof priceObj.currency === "string" &&
      priceObj.currency.toUpperCase() !== "DKK"
    ) {
      continue;
    }
    const amount = Number(priceObj.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const merchantId =
      typeof o.merchantId === "string" ? o.merchantId.trim() : "";
    const merchantName =
      typeof merchants[merchantId]?.name === "string"
        ? String(merchants[merchantId]?.name).trim()
        : "";
    if (!merchantName) continue;

    const stockStatus = String(o.stockStatus ?? "").toUpperCase();
    const inStock =
      stockStatus === "IN_STOCK" ||
      stockStatus === "COLLECT_IN_STORE" ||
      stockStatus === "UNKNOWN" ||
      stockStatus === "";

    if (inStock) {
      inStockShops.add(merchantName.toLowerCase());
    }

    offers.push({
      shop: merchantName,
      priceDkk: Math.round(amount),
      inStock,
      url: productUrl,
    });
  }

  return { offers, shopsInStock: inStockShops.size };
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
 * Shared Playwright browser session anchored on https://www.pricerunner.dk/
 * so we reuse one browser context/cookies across all sets and call PriceRunner's
 * own frontend JSON endpoints cleanly.
 * Never attempts to bypass CAPTCHAs or bot challenges; aborts gracefully if challenged.
 */
export class PriceRunnerSession {
  private readonly context: BrowserContext;
  private readonly page: Page;
  private challenged = false;
  private bestHistorySpec: { bucket: string; interval: string | null } | null =
    null;

  private constructor(context: BrowserContext, page: Page) {
    this.context = context;
    this.page = page;
  }

  static async create(browser: Browser): Promise<PriceRunnerSession | null> {
    const context = await browser.newContext({
      locale: "da-DK",
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    });
    const page = await context.newPage();
    try {
      const res = await page.goto("https://www.pricerunner.dk/", {
        waitUntil: "domcontentloaded",
        timeout: 25_000,
      });
      if (!res || res.status() >= 400) {
        console.warn(
          `[pricerunner] Homepage returned HTTP ${res?.status() ?? "ERR"} — skipping PriceRunner.`,
        );
        await context.close();
        return null;
      }
      await page.waitForTimeout(1500);
      const title = await page.title().catch(() => "");
      if (/captcha|verify|robot|challenge/i.test(title)) {
        console.warn(
          "[pricerunner] Challenge page on homepage — skipping PriceRunner.",
        );
        await context.close();
        return null;
      }
      return new PriceRunnerSession(context, page);
    } catch (err) {
      console.warn(
        `[pricerunner] Failed to initialize session: ${err instanceof Error ? err.message : String(err)}`,
      );
      await context.close();
      return null;
    }
  }

  async close(): Promise<void> {
    await this.context.close();
  }

  private async fetchJsonInPage(
    apiPath: string,
  ): Promise<{ status: number; data: unknown }> {
    return this.page.evaluate(async (path) => {
      try {
        const r = await fetch(path, {
          headers: {
            accept: "application/json,text/plain,*/*",
            "accept-language": "da-DK,da;q=0.9,en;q=0.8",
          },
        });
        if (!r.ok) return { status: r.status, data: null };
        return { status: r.status, data: (await r.json()) as unknown };
      } catch {
        return { status: 0, data: null };
      }
    }, apiPath);
  }

  private buildHistoryPath(
    productId: string,
    bucket: string,
    interval: string | null,
  ): string {
    const base = `/dk/api/product-information-edge-rest/public/pricehistory/product/${encodeURIComponent(productId)}/DK/${bucket}`;
    const params = new URLSearchParams({ filter: "NATIONAL" });
    if (interval !== null) {
      params.set("selectedInterval", interval);
    }
    return `${base}?${params.toString()}`;
  }

  private async fetchAllTimeHistory(
    productId: string,
  ): Promise<HistoricPricePoint[]> {
    // If we already discovered the widest working interval in this session, reuse it
    if (this.bestHistorySpec) {
      const path = this.buildHistoryPath(
        productId,
        this.bestHistorySpec.bucket,
        this.bestHistorySpec.interval,
      );
      const res = await this.fetchJsonInPage(path);
      if (res.status === 202 || res.status === 403 || res.status === 429) {
        this.challenged = true;
        return [];
      }
      const parsed = parsePriceRunnerHistoryPayload(res.data);
      if (parsed.length > 0) return parsed;
    }

    // Probe candidate all-time / multi-year intervals once and pick the earliest date span
    const candidates: { bucket: string; interval: string | null }[] = [
      { bucket: "DAY", interval: "INFINITE" },
      { bucket: "DAY", interval: "ALL_TIME" },
      { bucket: "DAY", interval: "MAX" },
      { bucket: "DAY", interval: "ALL" },
      { bucket: "DAY", interval: null },
      { bucket: "DAY", interval: "FIVE_YEARS" },
      { bucket: "DAY", interval: "TWO_YEARS" },
      { bucket: "WEEK", interval: "INFINITE" },
      { bucket: "WEEK", interval: "ALL" },
      { bucket: "WEEK", interval: null },
      { bucket: "DAY", interval: "ONE_YEAR" },
      { bucket: "DAY", interval: "THREE_MONTHS" },
    ];

    let bestPoints: HistoricPricePoint[] = [];
    let bestSpec: { bucket: string; interval: string | null } | null = null;

    for (const spec of candidates) {
      const path = this.buildHistoryPath(productId, spec.bucket, spec.interval);
      const res = await this.fetchJsonInPage(path);
      if (res.status === 202 || res.status === 403 || res.status === 429) {
        this.challenged = true;
        break;
      }
      const parsed = parsePriceRunnerHistoryPayload(res.data);
      if (parsed.length === 0) continue;

      const earliest = parsed[0]?.date ?? "9999-99-99";
      const bestEarliest = bestPoints[0]?.date ?? "9999-99-99";
      if (
        bestPoints.length === 0 ||
        earliest < bestEarliest ||
        (earliest === bestEarliest && parsed.length > bestPoints.length)
      ) {
        bestPoints = parsed;
        bestSpec = spec;
      }

      // Stop probing once we found an interval returning > 400 days (more than 1 year)
      if (parsed.length > 400) {
        break;
      }
    }

    if (bestSpec) {
      this.bestHistorySpec = bestSpec;
      console.log(
        `[pricerunner] Using history spec ${bestSpec.bucket}/${bestSpec.interval ?? "(none)"} (sample: ${bestPoints.length} points from ${bestPoints[0]?.date ?? "?"}).`,
      );
    }
    return bestPoints;
  }

  async lookupSet(
    setNum: string,
    options: PriceRunnerFetchOptions = {},
  ): Promise<PriceRunnerResult | null> {
    if (this.challenged) return null;

    let productUrl: string | null =
      options.knownProductUrl &&
      extractPriceRunnerProductId(options.knownProductUrl)
        ? options.knownProductUrl
        : null;
    let productId: string | null = productUrl
      ? extractPriceRunnerProductId(productUrl)
      : null;

    // 1. Resolve actual /pl/ product page via PriceRunner's search JSON API
    if (!productId || !productUrl) {
      const queries = [`LEGO ${setNum}`];
      if (options.setName && options.setName.trim().length > 0) {
        queries.push(`LEGO ${options.setName.trim()}`);
      }

      outer: for (const rawQuery of queries) {
        const q = encodeURIComponent(rawQuery);
        const searchPaths = [
          `/dk/api/search-edge-rest/public/search/v5/DK?q=${q}&suggestionsActive=true&suggestionClicked=false&suggestionReverted=false`,
          `/dk/api/search-compare-gateway/public/search/v5/DK?q=${q}&suggestionsActive=true&suggestionClicked=false&suggestionReverted=false`,
          `/dk/api/instant-search-edge-rest/public/search/suggest/DK?q=${q}`,
        ];

        for (const path of searchPaths) {
          const res = await this.fetchJsonInPage(path);
          if (res.status === 202 || res.status === 403 || res.status === 429) {
            console.warn(
              `[pricerunner] Rate-limited/challenged (HTTP ${res.status}) during search for ${setNum} — pausing PriceRunner for rest of run.`,
            );
            this.challenged = true;
            return null;
          }
          const matched = selectMatchingPriceRunnerProduct(
            res.data,
            setNum,
            options.setName,
          );
          if (matched) {
            productId = matched.id;
            productUrl = matched.url;
            break outer;
          }
        }
      }
    }

    if (!productId || !productUrl) {
      return null;
    }

    // 2. Fetch current Danish offers & in-stock shop count via offers JSON API
    const offersPath = `/dk/api/product-detail-edge-rest/public/product-detail/v0/offers/DK/${encodeURIComponent(productId)}?af_ORIGIN=NATIONAL&af_STOCK_STATUS=IN_STOCK,BACKORDER,PREORDER,SPECIAL_ORDER,COLLECT_IN_STORE,UNKNOWN&af_ITEM_CONDITION=NEW,UNKNOWN&sortByPreset=PRICE`;
    const offersRes = await this.fetchJsonInPage(offersPath);
    if (
      offersRes.status === 202 ||
      offersRes.status === 403 ||
      offersRes.status === 429
    ) {
      console.warn(
        `[pricerunner] Rate-limited/challenged (HTTP ${offersRes.status}) on offers for ${setNum} — pausing PriceRunner.`,
      );
      this.challenged = true;
      return null;
    }

    const { offers, shopsInStock } = parsePriceRunnerOffersPayload(
      offersRes.data,
      productUrl,
    );

    // 3. Optionally backfill historic daily lowest prices
    let priceHistory: HistoricPricePoint[] = [];
    if (options.includeHistory) {
      priceHistory = await this.fetchAllTimeHistory(productId);
    }

    return {
      offers,
      shopsInStock,
      productUrl,
      priceHistory,
    };
  }
}
