import type {
  AlertEvent,
  AlertKind,
  AlertsSentFile,
  Config,
  HistoryEntry,
  LegoSet,
  PreferencesFile,
} from "./types.ts";

function daysBetween(isoA: string, isoB: string): number {
  const a = Date.parse(isoA);
  const b = Date.parse(isoB);
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.POSITIVE_INFINITY;
  return Math.abs(b - a) / (1000 * 60 * 60 * 24);
}

function wasRecentlyAlerted(
  alertsSent: AlertsSentFile,
  setNum: string,
  kind: AlertKind,
  todayIso: string,
  cooldownDays: number,
): boolean {
  const last = alertsSent.sent[`${setNum}:${kind}`];
  if (!last) return false;
  return daysBetween(last, todayIso) < cooldownDays;
}

export function evaluateAlerts(params: {
  sets: LegoSet[];
  preferences: PreferencesFile;
  config: Config;
  historyBySet: Map<string, HistoryEntry[]>;
  alertsSent: AlertsSentFile;
  todayIso: string;
}): AlertEvent[] {
  const { sets, preferences, config, historyBySet, alertsSent, todayIso } =
    params;
  const allowedInterests = new Set(config.alerts.interests);
  const events: AlertEvent[] = [];

  for (const set of sets) {
    const pref = preferences.sets[set.setNum];
    if (!pref || !allowedInterests.has(pref.interest)) continue;

    const history = historyBySet.get(set.setNum) ?? [];
    const base = {
      setNum: set.setNum,
      name: set.name,
      pieces: set.pieces,
      interest: pref.interest,
      minPriceDkk: set.latestMinPriceDkk,
      legoPriceDkk: set.legoPriceDkk,
      shopsInStock: set.latestShopsInStock,
      cheapestShop: set.latestCheapestShop,
      legoDkUrl: set.legoDkUrl,
      pricerunnerUrl: set.pricerunnerUrl,
    };

    // 1. Last Chance to Buy / Retiring Soon
    if (
      config.alerts.onRetiringSoon &&
      set.retiringSoon &&
      !wasRecentlyAlerted(alertsSent, set.setNum, "retiring_soon", todayIso, 90)
    ) {
      events.push({
        ...base,
        kind: "retiring_soon",
        summary: `Marked "Last Chance to Buy / Retiring Soon" on LEGO.com DK${set.exitDate ? ` (est. exit ${set.exitDate})` : ""}.`,
      });
    }

    // 2. Target price hit
    if (
      pref.maxPriceDkk !== undefined &&
      set.latestMinPriceDkk !== null &&
      set.latestMinPriceDkk <= pref.maxPriceDkk &&
      !wasRecentlyAlerted(alertsSent, set.setNum, "target_price", todayIso, 14)
    ) {
      events.push({
        ...base,
        kind: "target_price",
        summary: `Price ${set.latestMinPriceDkk} kr is at or below your target of ${pref.maxPriceDkk} kr (${set.latestCheapestShop ?? "DK shop"}).`,
      });
    }

    // 3. Significant discount below LEGO RRP
    if (
      set.latestMinPriceDkk !== null &&
      set.legoPriceDkk !== null &&
      set.legoPriceDkk > 0
    ) {
      const discountPct = Math.round(
        ((set.legoPriceDkk - set.latestMinPriceDkk) / set.legoPriceDkk) * 100,
      );
      if (
        discountPct >= config.alerts.priceDropPercentThreshold &&
        !wasRecentlyAlerted(alertsSent, set.setNum, "price_drop", todayIso, 14)
      ) {
        events.push({
          ...base,
          kind: "price_drop",
          summary: `${discountPct}% off LEGO RRP (${set.latestMinPriceDkk} kr vs ${set.legoPriceDkk} kr at ${set.latestCheapestShop ?? "DK shop"}).`,
        });
      }
    }

    // 4. Low Danish shop availability warning
    if (
      set.latestShopsInStock !== null &&
      set.latestShopsInStock > 0 &&
      set.latestShopsInStock <= config.alerts.lowShopCountThreshold &&
      !wasRecentlyAlerted(alertsSent, set.setNum, "low_stock", todayIso, 30)
    ) {
      const hadMorePreviously = history.some(
        (h) =>
          h.shopsInStock !== null &&
          h.shopsInStock > config.alerts.lowShopCountThreshold,
      );
      if (hadMorePreviously || set.retiringSoon) {
        events.push({
          ...base,
          kind: "low_stock",
          summary: `Only ${set.latestShopsInStock} Danish shop${set.latestShopsInStock === 1 ? "" : "s"} currently have it in stock.`,
        });
      }
    }
  }

  return events;
}

export function markAlertsSent(
  alertsSent: AlertsSentFile,
  events: AlertEvent[],
  todayIso: string,
): AlertsSentFile {
  const next: AlertsSentFile = { sent: { ...alertsSent.sent } };
  for (const ev of events) {
    next.sent[`${ev.setNum}:${ev.kind}`] = todayIso;
  }
  return next;
}
