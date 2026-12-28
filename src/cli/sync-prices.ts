import type { Browser } from "playwright";
import { fetchLegoDkLastChance } from "../fetchers/lego-dk.ts";
import { fetchDanishMarketForSet } from "../fetchers/shops/index.ts";
import { PriceRunnerSession } from "../fetchers/shops/pricerunner.ts";
import { applyPriceStats } from "../price-stats.ts";
import {
  loadCatalog,
  loadConfig,
  loadHistory,
  loadPreferences,
  mergeHistoricPrices,
  saveCatalog,
  upsertHistoryEntry,
} from "../storage.ts";
import type { Config, LegoSet, PreferencesFile } from "../types.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function selectSetsToTrackPrices(
  sets: LegoSet[],
  preferences: PreferencesFile,
  config: Config,
): LegoSet[] {
  const priority: LegoSet[] = [];
  const unratedLarge: LegoSet[] = [];

  for (const set of sets) {
    const pref = preferences.sets[set.setNum];
    if (pref?.interest === "no") continue;
    if (pref?.interest === "yes" || pref?.interest === "maybe") {
      priority.push(set);
    } else if (set.pieces >= config.minPiecesForPriceTracking) {
      unratedLarge.push(set);
    }
  }

  // Always check all 'yes'/'maybe' sets first, then fill up to maxDailyPriceChecks
  // with largest unrated sets.
  const remainingSlots = Math.max(
    0,
    config.maxDailyPriceChecks - priority.length,
  );
  return [...priority, ...unratedLarge.slice(0, remainingSlots)];
}

async function launchBrowserIfEnabled(
  config: Config,
): Promise<Browser | null> {
  if (!config.useBrowserFetchers) return null;
  try {
    const { chromium } = await import("playwright");
    return await chromium.launch({ headless: true });
  } catch (err) {
    console.warn(
      `[prices] Playwright Chromium unavailable (${err instanceof Error ? err.message : String(err)}) — running HTTP-only fetchers.`,
    );
    return null;
  }
}

export async function runSyncPrices(): Promise<void> {
  const config = loadConfig();
  const preferences = loadPreferences();
  const catalog = loadCatalog();

  if (catalog.sets.length === 0) {
    console.warn(
      "[prices] Catalog is empty. Run `pnpm sync:catalog` first.",
    );
    return;
  }

  const todayDate = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  const browser = await launchBrowserIfEnabled(config);
  let prSession: PriceRunnerSession | null = null;

  try {
    // 1. Check official LEGO.com DK "Last Chance to Buy"
    const legoDk = await fetchLegoDkLastChance(browser);
    if (legoDk.fetchedOk) {
      console.log(
        `[lego-dk] Found ${legoDk.retiringSetNums.size} sets on Last Chance to Buy.`,
      );
      for (const set of catalog.sets) {
        set.retiringSoon = legoDk.retiringSetNums.has(set.setNum);
        const dkPrice = legoDk.pricesDkk.get(set.setNum);
        if (dkPrice !== undefined) {
          set.legoPriceDkk = dkPrice;
        }
      }
    } else {
      console.log(
        "[lego-dk] Could not refresh Last Chance to Buy list; keeping previous flags.",
      );
    }

    // 2. Open one shared PriceRunner DK session for all tracked sets
    if (browser) {
      prSession = await PriceRunnerSession.create(browser);
    }

    // 3. Poll Danish shop prices & stock counts for tracked sets
    const targets = selectSetsToTrackPrices(catalog.sets, preferences, config);
    console.log(
      `[prices] Polling Danish prices & stock for ${targets.length} sets...`,
    );

    const forceBackfill = process.env.FORCE_HISTORY_BACKFILL === "true";
    let matchedPriceRunner = 0;
    for (let i = 0; i < targets.length; i++) {
      const set = targets[i];
      if (!set) continue;
      const existingHistory = loadHistory(set.setNum);
      const market = await fetchDanishMarketForSet(set.setNum, prSession, {
        includeHistory: forceBackfill || existingHistory.length <= 2,
        knownProductUrl: set.pricerunnerUrl,
        setName: set.name,
      });

      if (market.pricerunnerUrl) {
        set.pricerunnerUrl = market.pricerunnerUrl;
        matchedPriceRunner++;
      }
      if (market.minPriceDkk !== null) {
        set.latestMinPriceDkk = market.minPriceDkk;
      }
      if (market.shopsInStock !== null) {
        set.latestShopsInStock = market.shopsInStock;
      }
      if (market.cheapestShop !== null) {
        set.latestCheapestShop = market.cheapestShop;
      }
      set.lastCheckedAt = nowIso;

      if (market.priceHistory.length > 0) {
        mergeHistoricPrices(set.setNum, market.priceHistory);
        console.log(
          `[pricerunner] Backfilled ${market.priceHistory.length} historic price points for ${set.setNum}.`,
        );
      }

      if (
        market.minPriceDkk !== null ||
        market.shopsInStock !== null ||
        set.retiringSoon
      ) {
        const updatedHistory = upsertHistoryEntry(set.setNum, {
          date: todayDate,
          minPriceDkk: market.minPriceDkk ?? set.latestMinPriceDkk,
          legoPriceDkk: set.legoPriceDkk,
          shopsInStock: market.shopsInStock ?? set.latestShopsInStock,
          retiringSoon: set.retiringSoon,
          cheapestShop: market.cheapestShop ?? set.latestCheapestShop,
          offers: market.offers.length > 0 ? market.offers : undefined,
        });
        applyPriceStats(set, updatedHistory, todayDate);
      } else {
        applyPriceStats(set, loadHistory(set.setNum), todayDate);
      }

      if (i < targets.length - 1 && config.requestDelayMs > 0) {
        await sleep(config.requestDelayMs);
      }
    }

    catalog.updatedAt = nowIso;
    saveCatalog(catalog);
    console.log(
      `[prices] Done. Matched ${matchedPriceRunner}/${targets.length} sets on PriceRunner DK.`,
    );
  } finally {
    await prSession?.close();
    await browser?.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSyncPrices().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
