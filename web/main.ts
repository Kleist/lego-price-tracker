import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
} from "chart.js";
import type {
  CatalogFile,
  HistoryEntry,
  Interest,
  LegoSet,
  PreferencesFile,
  SetPreference,
} from "../src/types.ts";
import {
  filterSets,
  formatCompactRatings,
  getUnratedQueue,
  mergePreferences,
  sortSets,
  type RatingOption,
  type SortMode,
  type StagedRating,
} from "./staging.ts";

Chart.register(
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler,
);

const PAGE_SIZE = 60;
const STAGED_STORAGE_KEY = "lego-tracker-staged-ratings-v1";
const GITHUB_EDIT_PREFS_URL =
  "https://github.com/Kleist/lego-price-tracker/edit/main/data/preferences.json";

let allSets: LegoSet[] = [];
let basePreferencesFile: PreferencesFile = { sets: {} };
let stagedRatings: Record<string, StagedRating> = {};
let undoStack: { setNum: string; prev: StagedRating | undefined }[] = [];
const skippedSetNums = new Set<string>();

const selectedRatings = new Set<RatingOption>();
let retiringOnly = false;
let searchQuery = "";
let minPieces = 0;
let sortMode: SortMode = "pieces-desc";
let visibleCount = PAGE_SIZE;

let priceChart: Chart | null = null;
let shopsChart: Chart | null = null;
let toastTimer: number | null = null;

function formatDkk(value: number | null): string {
  if (value === null) return "—";
  return `${value.toLocaleString("da-DK")} kr`;
}

function showToast(message: string): void {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.hidden = true;
  }, 3000);
}

function loadStagedFromStorage(): Record<string, StagedRating> {
  try {
    const raw = localStorage.getItem(STAGED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StagedRating>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveStagedToStorage(): void {
  try {
    if (Object.keys(stagedRatings).length === 0) {
      localStorage.removeItem(STAGED_STORAGE_KEY);
    } else {
      localStorage.setItem(STAGED_STORAGE_KEY, JSON.stringify(stagedRatings));
    }
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function pruneAlreadyMergedStaged(): void {
  let changed = false;
  for (const [setNum, staged] of Object.entries(stagedRatings)) {
    const base = basePreferencesFile.sets[setNum];
    if (
      base &&
      base.interest === staged.interest &&
      (staged.maxPriceDkk === undefined ||
        base.maxPriceDkk === staged.maxPriceDkk)
    ) {
      delete stagedRatings[setNum];
      changed = true;
    }
  }
  if (changed) saveStagedToStorage();
}

function getEffectivePreference(setNum: string): SetPreference | null {
  const staged = stagedRatings[setNum];
  const base = basePreferencesFile.sets[setNum];
  if (staged) {
    return {
      interest: staged.interest,
      maxPriceDkk: staged.maxPriceDkk ?? base?.maxPriceDkk,
      note: staged.note ?? base?.note,
    };
  }
  return base ?? null;
}

function getInterest(setNum: string): Interest | null {
  return getEffectivePreference(setNum)?.interest ?? null;
}

function stageRating(
  setNum: string,
  interest: Interest,
  maxPriceDkk?: number,
): void {
  undoStack.push({ setNum, prev: stagedRatings[setNum] });
  const entry: StagedRating = { interest };
  if (maxPriceDkk !== undefined && Number.isFinite(maxPriceDkk) && maxPriceDkk > 0) {
    entry.maxPriceDkk = Math.round(maxPriceDkk);
  }
  stagedRatings[setNum] = entry;
  skippedSetNums.delete(setNum);
  saveStagedToStorage();
  renderAll();
}

function undoLastRating(): void {
  const last = undoStack.pop();
  if (!last) return;
  if (last.prev) {
    stagedRatings[last.setNum] = last.prev;
  } else {
    delete stagedRatings[last.setNum];
  }
  saveStagedToStorage();
  renderAll();
}

function filteredSets(): LegoSet[] {
  const filtered = filterSets({
    sets: allSets,
    getInterest,
    selectedRatings,
    retiringOnly,
    minPieces,
    searchQuery,
  });
  return sortSets(filtered, sortMode);
}

function formatPct(pct: number): string {
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function createDeltaPill(pct: number, label: string): HTMLSpanElement {
  const span = document.createElement("span");
  const dir = pct < 0 ? " delta-down" : pct > 0 ? " delta-up" : "";
  span.className = `delta-pill${dir}`;
  span.textContent = `${formatPct(pct)} ${label}`;
  return span;
}

function createBadge(text: string, cls: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = `badge ${cls}`;
  span.textContent = text;
  return span;
}

function renderStagedBanner(): void {
  const banner = document.getElementById("staged-banner");
  const summary = document.getElementById("staged-summary");
  const rateStagedCount = document.getElementById("rate-staged-count");
  const rateCopyPr = document.getElementById(
    "rate-copy-pr-btn",
  ) as HTMLButtonElement | null;
  const rateCopyChat = document.getElementById(
    "rate-copy-chat-btn",
  ) as HTMLButtonElement | null;
  const undoBtn = document.getElementById(
    "rate-undo-btn",
  ) as HTMLButtonElement | null;

  const entries = Object.values(stagedRatings);
  const count = entries.length;
  const yes = entries.filter((e) => e.interest === "yes").length;
  const maybe = entries.filter((e) => e.interest === "maybe").length;
  const no = entries.filter((e) => e.interest === "no").length;

  const text =
    count > 0
      ? `${count} staged rating${count === 1 ? "" : "s"} (${yes} Yes · ${maybe} Maybe · ${no} No) — not committed yet`
      : "No staged ratings yet";

  if (banner) banner.hidden = count === 0;
  if (summary) summary.textContent = text;
  if (rateStagedCount) rateStagedCount.textContent = text;
  if (rateCopyPr) rateCopyPr.disabled = count === 0;
  if (rateCopyChat) rateCopyChat.disabled = count === 0;
  if (undoBtn) undoBtn.disabled = undoStack.length === 0;
}

function renderStats(): void {
  const quickRateBtn = document.getElementById("quick-rate-btn");

  let yes = 0;
  let maybe = 0;
  let no = 0;
  let retiring = 0;

  for (const s of allSets) {
    const interest = getInterest(s.setNum);
    if (interest === "yes") yes++;
    else if (interest === "maybe") maybe++;
    else if (interest === "no") no++;
    if (s.retiringSoon) retiring++;
  }
  const unrated = allSets.length - yes - maybe - no;

  if (quickRateBtn) {
    quickRateBtn.textContent = `Quick Rate (${unrated.toLocaleString("en-US")} unrated)`;
  }

  const counts: Record<string, number> = {
    all: allSets.length,
    unrated,
    yes,
    maybe,
    no,
    retiring,
  };
  document
    .querySelectorAll<HTMLElement>("[data-count]")
    .forEach((el) => {
      const key = el.dataset.count;
      if (key && key in counts) {
        el.textContent = (counts[key] ?? 0).toLocaleString("en-US");
      }
    });
}

function renderGrid(): void {
  const grid = document.getElementById("sets-grid");
  const meta = document.getElementById("results-meta");
  const loadMoreBtn = document.getElementById(
    "load-more-btn",
  ) as HTMLButtonElement | null;
  if (!grid || !meta || !loadMoreBtn) return;

  const list = filteredSets();
  const slice = list.slice(0, visibleCount);
  meta.textContent = `Showing ${slice.length} of ${list.length.toLocaleString("en-US")} sets (sorted largest-first)`;

  grid.innerHTML = "";
  for (const set of slice) {
    const interest = getInterest(set.setNum);
    const isStaged = Object.prototype.hasOwnProperty.call(
      stagedRatings,
      set.setNum,
    );
    const card = document.createElement("article");
    card.className = `set-card${interest === "no" ? " set-card-no" : ""}`;
    card.addEventListener("click", () => {
      void openDetail(set);
    });

    const imgWrap = document.createElement("div");
    imgWrap.className = "card-img-wrap";
    if (set.imageUrl) {
      const img = document.createElement("img");
      img.src = set.imageUrl;
      img.alt = set.name;
      img.loading = "lazy";
      imgWrap.appendChild(img);
    }

    const body = document.createElement("div");
    body.className = "card-body";

    const badges = document.createElement("div");
    badges.className = "card-badges";
    badges.appendChild(createBadge(set.setNum, "badge-num"));
    badges.appendChild(
      createBadge(`${set.pieces.toLocaleString("en-US")} pcs`, "badge-pieces"),
    );
    if (interest) {
      badges.appendChild(
        createBadge(interest.toUpperCase(), `badge-${interest}`),
      );
    }
    if (isStaged) {
      badges.appendChild(createBadge("staged", "badge-staged"));
    }
    if (set.retiringSoon) {
      badges.appendChild(createBadge("Last Chance to Buy", "badge-retiring"));
    }

    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = set.name;

    const theme = document.createElement("p");
    theme.className = "card-theme";
    theme.textContent = `${set.theme} · ${set.year}${set.exitDate ? ` · Est. exit ${set.exitDate}` : ""}`;

    // Inline one-click Yes / Maybe / No buttons right on every card
    const quickRow = document.createElement("div");
    quickRow.className = "card-quick-actions";
    for (const option of ["yes", "maybe", "no"] as const) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mini-rate-btn${interest === option ? ` active-${option}` : ""}`;
      btn.textContent =
        option === "yes" ? "Yes" : option === "maybe" ? "Maybe" : "No";
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        stageRating(set.setNum, option);
      });
      quickRow.appendChild(btn);
    }

    const metrics = document.createElement("div");
    metrics.className = "card-metrics";

    const priceEl = document.createElement("span");
    priceEl.className = "metric-price";
    priceEl.textContent =
      set.latestMinPriceDkk !== null
        ? formatDkk(set.latestMinPriceDkk)
        : set.legoPriceDkk !== null
          ? `RRP ${formatDkk(set.legoPriceDkk)}`
          : "No price yet";

    const shopsEl = document.createElement("span");
    shopsEl.className = "metric-shops";
    shopsEl.textContent =
      set.latestShopsInStock !== null
        ? `${set.latestShopsInStock} DK shop${set.latestShopsInStock === 1 ? "" : "s"}`
        : "—";

    metrics.appendChild(priceEl);
    metrics.appendChild(shopsEl);

    body.appendChild(badges);
    body.appendChild(title);
    body.appendChild(theme);
    body.appendChild(quickRow);
    body.appendChild(metrics);

    const has7d =
      typeof set.pctChange7d === "number" &&
      (set.pctChange7d !== 0 || sortMode === "drop-7d");
    const has30d =
      typeof set.pctChange30d === "number" &&
      (set.pctChange30d !== 0 || sortMode === "drop-30d");
    const hasListPct = typeof set.pctVsListPrice === "number";
    const hasMedPct = typeof set.pctVsMedian1y === "number";
    if (has7d || has30d || hasListPct || hasMedPct) {
      const deltas = document.createElement("div");
      deltas.className = "card-deltas";
      if (has7d && set.pctChange7d !== null) {
        deltas.appendChild(createDeltaPill(set.pctChange7d, "7d"));
      }
      if (has30d && set.pctChange30d !== null) {
        deltas.appendChild(createDeltaPill(set.pctChange30d, "30d"));
      }
      if (hasListPct && set.pctVsListPrice !== null) {
        deltas.appendChild(createDeltaPill(set.pctVsListPrice, "vs list"));
      }
      if (hasMedPct && set.pctVsMedian1y !== null) {
        deltas.appendChild(createDeltaPill(set.pctVsMedian1y, "vs 1y med"));
      }
      body.appendChild(deltas);
    }

    card.appendChild(imgWrap);
    card.appendChild(body);
    grid.appendChild(card);
  }

  loadMoreBtn.hidden = slice.length >= list.length;
}

function getCurrentRateTarget(): { set: LegoSet | null; remaining: number } {
  const queue = getUnratedQueue(
    allSets,
    basePreferencesFile.sets,
    stagedRatings,
    skippedSetNums,
  );
  return { set: queue[0] ?? null, remaining: queue.length };
}

function renderRateModal(): void {
  const dialog = document.getElementById(
    "rate-dialog",
  ) as HTMLDialogElement | null;
  if (!dialog?.open) return;

  const progressEl = document.getElementById("rate-progress");
  const cardEl = document.getElementById("rate-card");
  const emptyEl = document.getElementById("rate-empty");
  const imgEl = document.getElementById("rate-img") as HTMLImageElement | null;
  const badgesEl = document.getElementById("rate-badges");
  const titleEl = document.getElementById("rate-title");
  const metaEl = document.getElementById("rate-meta");
  const metricsEl = document.getElementById("rate-metrics");
  const linksEl = document.getElementById("rate-links");
  const maxPriceInput = document.getElementById(
    "rate-max-price",
  ) as HTMLInputElement | null;

  const { set, remaining } = getCurrentRateTarget();

  if (progressEl) {
    progressEl.textContent = set
      ? `${remaining.toLocaleString("en-US")} unrated left · currently at ${set.pieces.toLocaleString("en-US")} pieces`
      : "Queue complete";
  }

  if (!set) {
    if (cardEl) cardEl.hidden = true;
    if (emptyEl) emptyEl.hidden = false;
    return;
  }

  if (cardEl) cardEl.hidden = false;
  if (emptyEl) emptyEl.hidden = true;
  if (maxPriceInput) maxPriceInput.value = "";

  if (imgEl) {
    imgEl.src = set.imageUrl ?? "";
    imgEl.alt = set.name;
  }

  if (badgesEl) {
    badgesEl.innerHTML = "";
    badgesEl.appendChild(createBadge(set.setNum, "badge-num"));
    badgesEl.appendChild(
      createBadge(`${set.pieces.toLocaleString("en-US")} pcs`, "badge-pieces"),
    );
    if (set.retiringSoon) {
      badgesEl.appendChild(createBadge("Last Chance to Buy", "badge-retiring"));
    }
  }

  if (titleEl) titleEl.textContent = set.name;
  if (metaEl) {
    metaEl.textContent = `${set.theme} · ${set.year}${set.exitDate ? ` · Est. exit ${set.exitDate}` : ""}`;
  }

  if (metricsEl) {
    const pricePart =
      set.latestMinPriceDkk !== null
        ? `Lowest DK: ${formatDkk(set.latestMinPriceDkk)}`
        : set.legoPriceDkk !== null
          ? `LEGO RRP: ${formatDkk(set.legoPriceDkk)}`
          : "No DK price tracked yet";
    const shopsPart =
      set.latestShopsInStock !== null
        ? `${set.latestShopsInStock} DK shop${set.latestShopsInStock === 1 ? "" : "s"} in stock`
        : "";
    metricsEl.textContent = [pricePart, shopsPart].filter(Boolean).join(" · ");
  }

  if (linksEl) {
    linksEl.innerHTML = "";
    const links: [string, string][] = [["LEGO.com DK", set.legoDkUrl]];
    if (set.pricerunnerUrl) {
      links.push(["PriceRunner DK", set.pricerunnerUrl]);
    }
    links.push(["Rebrickable", set.rebrickableUrl]);
    for (const [label, href] of links) {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = label;
      linksEl.appendChild(a);
    }
  }
}

function handleQuickRateAction(action: Interest | "skip"): void {
  const { set } = getCurrentRateTarget();
  if (!set) return;

  if (action === "skip") {
    skippedSetNums.add(set.setNum);
    renderRateModal();
    return;
  }

  const maxPriceInput = document.getElementById(
    "rate-max-price",
  ) as HTMLInputElement | null;
  const rawMax = maxPriceInput?.value.trim();
  const maxPrice = rawMax ? Number.parseInt(rawMax, 10) : undefined;
  stageRating(set.setNum, action, maxPrice);
}

async function copyMergedJsonAndOpenPr(): Promise<void> {
  const merged = mergePreferences(basePreferencesFile, stagedRatings);
  const json = `${JSON.stringify(merged, null, 2)}\n`;
  try {
    await navigator.clipboard.writeText(json);
    showToast("Copied merged preferences.json — paste & open PR on GitHub");
  } catch {
    showToast("Opening GitHub editor (copy failed — use Download JSON)");
  }
  window.open(GITHUB_EDIT_PREFS_URL, "_blank", "noopener,noreferrer");
}

async function copyCompactForChat(): Promise<void> {
  const text = formatCompactRatings(stagedRatings);
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Copied compact ratings — paste in chat to open a PR");
  } catch {
    showToast("Clipboard blocked — use Download JSON instead");
  }
}

function downloadMergedJson(): void {
  const merged = mergePreferences(basePreferencesFile, stagedRatings);
  const blob = new Blob([`${JSON.stringify(merged, null, 2)}\n`], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "preferences.json";
  a.click();
  URL.revokeObjectURL(url);
  showToast("Downloaded preferences.json");
}

function renderAll(): void {
  renderStagedBanner();
  renderStats();
  renderGrid();
  renderRateModal();
}

async function fetchSetHistory(setNum: string): Promise<HistoryEntry[]> {
  try {
    const res = await fetch(`./history/${encodeURIComponent(setNum)}.json`);
    if (!res.ok) return [];
    return (await res.json()) as HistoryEntry[];
  } catch {
    return [];
  }
}

async function openDetail(set: LegoSet): Promise<void> {
  const dialog = document.getElementById(
    "detail-dialog",
  ) as HTMLDialogElement | null;
  if (!dialog) return;

  const badgesEl = document.getElementById("dialog-badges");
  const titleEl = document.getElementById("dialog-title");
  const metaEl = document.getElementById("dialog-meta");
  const linksEl = document.getElementById("dialog-links");
  const offersWrap = document.getElementById("dialog-offers-wrap");
  const offersBody = document.getElementById("dialog-offers-body");
  const priceEmpty = document.getElementById("price-empty");
  const shopsEmpty = document.getElementById("shops-empty");

  const pref = getEffectivePreference(set.setNum);

  if (badgesEl) {
    badgesEl.innerHTML = "";
    badgesEl.appendChild(createBadge(set.setNum, "badge-num"));
    badgesEl.appendChild(
      createBadge(`${set.pieces.toLocaleString("en-US")} pcs`, "badge-pieces"),
    );
    if (pref) {
      badgesEl.appendChild(
        createBadge(pref.interest.toUpperCase(), `badge-${pref.interest}`),
      );
    }
    if (set.retiringSoon) {
      badgesEl.appendChild(createBadge("Last Chance to Buy", "badge-retiring"));
    }
  }

  if (titleEl) titleEl.textContent = set.name;
  if (metaEl) {
    const parts = [
      `${set.theme} (${set.year})`,
      typeof set.pctChange7d === "number"
        ? `7d: ${formatPct(set.pctChange7d)}`
        : null,
      typeof set.pctChange30d === "number"
        ? `30d: ${formatPct(set.pctChange30d)}`
        : null,
      typeof set.legoPriceDkk === "number"
        ? `List: ${formatDkk(set.legoPriceDkk)}${typeof set.pctVsListPrice === "number" ? ` (${formatPct(set.pctVsListPrice)})` : ""}`
        : null,
      typeof set.medianPrice1yDkk === "number"
        ? `1y median: ${formatDkk(set.medianPrice1yDkk)}${typeof set.pctVsMedian1y === "number" ? ` (${formatPct(set.pctVsMedian1y)})` : ""}`
        : null,
      set.exitDate ? `Est. exit: ${set.exitDate}` : null,
      pref?.maxPriceDkk ? `Target: ${formatDkk(pref.maxPriceDkk)}` : null,
      pref?.note ? `Note: ${pref.note}` : null,
    ].filter(Boolean);
    metaEl.textContent = parts.join(" · ");
  }

  if (linksEl) {
    linksEl.innerHTML = "";
    const links: [string, string][] = [["LEGO.com DK", set.legoDkUrl]];
    if (set.pricerunnerUrl) {
      links.push(["PriceRunner DK", set.pricerunnerUrl]);
    }
    links.push(["Rebrickable", set.rebrickableUrl]);
    for (const [label, href] of links) {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = label;
      linksEl.appendChild(a);
    }
  }

  dialog.showModal();

  const history = await fetchSetHistory(set.setNum);
  const labels = history.map((h) => h.date);
  const prices = history.map((h) => h.minPriceDkk);
  const legoPrices = history.map((h) => h.legoPriceDkk);

  priceChart?.destroy();
  shopsChart?.destroy();

  const priceCanvas = document.getElementById(
    "price-chart",
  ) as HTMLCanvasElement | null;
  const shopsCanvas = document.getElementById(
    "shops-chart",
  ) as HTMLCanvasElement | null;

  const nonNullPriceCount = prices.filter((p) => p !== null).length;
  const hasPrices = nonNullPriceCount > 0;
  if (priceEmpty) priceEmpty.hidden = hasPrices;
  if (priceCanvas && hasPrices) {
    const pointRadius = nonNullPriceCount === 1 ? 3 : 0;
    const datasets = [
      {
        label: "Lowest DK Price (DKK)",
        data: prices,
        borderColor: "#2563eb",
        backgroundColor: "rgba(37, 99, 235, 0.12)",
        borderWidth: 2,
        pointRadius,
        pointHoverRadius: 4,
        pointHitRadius: 12,
        fill: true,
        tension: 0.1,
        spanGaps: true,
      },
    ];
    const rrpSeries = legoPrices.map((p) =>
      typeof p === "number" ? p : set.legoPriceDkk,
    );
    if (rrpSeries.some((p) => typeof p === "number")) {
      datasets.push({
        label: "LEGO.com DK RRP",
        data: rrpSeries,
        borderColor: "#ef4444",
        backgroundColor: "transparent",
        borderWidth: 1.5,
        borderDash: [6, 4],
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHitRadius: 12,
        fill: false,
        tension: 0,
        spanGaps: true,
      } as (typeof datasets)[number]);
    }
    priceChart = new Chart(priceCanvas, {
      type: "line",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: "index",
          intersect: false,
        },
        scales: {
          y: {
            beginAtZero: false,
            grace: "5%",
          },
        },
      },
    });
  }

  const shopEntries = history.filter((h) => h.shopsInStock !== null);
  const hasShops = shopEntries.length > 0;
  if (shopsEmpty) shopsEmpty.hidden = hasShops;
  if (shopsCanvas && hasShops) {
    shopsChart = new Chart(shopsCanvas, {
      type: "bar",
      data: {
        labels: shopEntries.map((h) => h.date),
        datasets: [
          {
            label: "Danish Shops In Stock",
            data: shopEntries.map((h) => h.shopsInStock),
            backgroundColor: "rgba(16, 185, 129, 0.7)",
            borderColor: "#059669",
            borderWidth: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: {
            beginAtZero: true,
            ticks: { precision: 0 },
          },
        },
      },
    });
  }

  const latestWithOffers = [...history]
    .reverse()
    .find((h) => h.offers && h.offers.length > 0);
  if (offersWrap && offersBody) {
    if (latestWithOffers?.offers?.length) {
      offersWrap.hidden = false;
      offersBody.innerHTML = "";
      for (const offer of latestWithOffers.offers) {
        const tr = document.createElement("tr");
        const tdShop = document.createElement("td");
        if (offer.url) {
          const a = document.createElement("a");
          a.href = offer.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = offer.shop;
          tdShop.appendChild(a);
        } else {
          tdShop.textContent = offer.shop;
        }
        const tdStatus = document.createElement("td");
        tdStatus.textContent = offer.inStock ? "In stock" : "Out of stock";
        const tdPrice = document.createElement("td");
        tdPrice.className = "num";
        tdPrice.textContent = formatDkk(offer.priceDkk);
        tr.appendChild(tdShop);
        tr.appendChild(tdStatus);
        tr.appendChild(tdPrice);
        offersBody.appendChild(tr);
      }
    } else {
      offersWrap.hidden = true;
    }
  }
}

async function init(): Promise<void> {
  stagedRatings = loadStagedFromStorage();

  const [catalogRes, prefsRes] = await Promise.all([
    fetch("./sets.json", { cache: "no-cache" }),
    fetch("./preferences.json", { cache: "no-cache" }),
  ]);

  if (catalogRes.ok) {
    const catalog = (await catalogRes.json()) as CatalogFile;
    allSets = catalog.sets;
    const updatedEl = document.getElementById("updated-at");
    if (updatedEl && catalog.updatedAt) {
      updatedEl.textContent = `Updated ${new Date(catalog.updatedAt).toLocaleString("da-DK")}`;
    }
  }

  if (prefsRes.ok) {
    basePreferencesFile = (await prefsRes.json()) as PreferencesFile;
    pruneAlreadyMergedStaged();
  }

  // Filter tabs (multi-select OR for individual ratings; "all" clears selection)
  const syncRatingTabs = (): void => {
    document.querySelectorAll<HTMLButtonElement>(".tab").forEach((b) => {
      const f = b.dataset.filter;
      const isActive =
        f === "all"
          ? selectedRatings.size === 0
          : selectedRatings.has(f as RatingOption);
      b.classList.toggle("active", isActive);
      b.setAttribute("aria-pressed", String(isActive));
    });
  };

  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const f = btn.dataset.filter;
      if (f === "all") {
        selectedRatings.clear();
      } else if (
        f === "unrated" ||
        f === "yes" ||
        f === "maybe" ||
        f === "no"
      ) {
        if (selectedRatings.has(f)) {
          selectedRatings.delete(f);
        } else {
          selectedRatings.add(f);
        }
      }
      syncRatingTabs();
      visibleCount = PAGE_SIZE;
      renderGrid();
    });
  });
  syncRatingTabs();

  const retiringBtn = document.getElementById(
    "retiring-only-btn",
  ) as HTMLButtonElement | null;
  retiringBtn?.addEventListener("click", () => {
    retiringOnly = !retiringOnly;
    retiringBtn.classList.toggle("active", retiringOnly);
    retiringBtn.setAttribute("aria-pressed", String(retiringOnly));
    visibleCount = PAGE_SIZE;
    renderGrid();
  });

  const searchInput = document.getElementById(
    "search-input",
  ) as HTMLInputElement | null;
  searchInput?.addEventListener("input", () => {
    searchQuery = searchInput.value;
    visibleCount = PAGE_SIZE;
    renderGrid();
  });

  const minPiecesSelect = document.getElementById(
    "min-pieces-select",
  ) as HTMLSelectElement | null;
  minPiecesSelect?.addEventListener("change", () => {
    minPieces = Number.parseInt(minPiecesSelect.value, 10) || 0;
    visibleCount = PAGE_SIZE;
    renderGrid();
  });

  const sortSelect = document.getElementById(
    "sort-select",
  ) as HTMLSelectElement | null;
  sortSelect?.addEventListener("change", () => {
    sortMode = (sortSelect.value as SortMode) || "pieces-desc";
    visibleCount = PAGE_SIZE;
    renderGrid();
  });

  document.getElementById("load-more-btn")?.addEventListener("click", () => {
    visibleCount += PAGE_SIZE;
    renderGrid();
  });

  // Staged banner & export buttons
  document.getElementById("copy-pr-btn")?.addEventListener("click", () => {
    void copyMergedJsonAndOpenPr();
  });
  document.getElementById("rate-copy-pr-btn")?.addEventListener("click", () => {
    void copyMergedJsonAndOpenPr();
  });
  document.getElementById("copy-chat-btn")?.addEventListener("click", () => {
    void copyCompactForChat();
  });
  document
    .getElementById("rate-copy-chat-btn")
    ?.addEventListener("click", () => {
      void copyCompactForChat();
    });
  document
    .getElementById("download-json-btn")
    ?.addEventListener("click", downloadMergedJson);
  document
    .getElementById("clear-staged-btn")
    ?.addEventListener("click", () => {
      stagedRatings = {};
      undoStack = [];
      saveStagedToStorage();
      renderAll();
      showToast("Cleared staged ratings");
    });

  // Quick Rate modal
  const rateDialog = document.getElementById(
    "rate-dialog",
  ) as HTMLDialogElement | null;
  document.getElementById("quick-rate-btn")?.addEventListener("click", () => {
    rateDialog?.showModal();
    renderRateModal();
  });
  document.getElementById("rate-close")?.addEventListener("click", () => {
    rateDialog?.close();
  });
  rateDialog?.addEventListener("click", (ev) => {
    if (ev.target === rateDialog) rateDialog.close();
  });

  document.getElementById("btn-rate-yes")?.addEventListener("click", () => {
    handleQuickRateAction("yes");
  });
  document.getElementById("btn-rate-maybe")?.addEventListener("click", () => {
    handleQuickRateAction("maybe");
  });
  document.getElementById("btn-rate-no")?.addEventListener("click", () => {
    handleQuickRateAction("no");
  });
  document.getElementById("btn-rate-skip")?.addEventListener("click", () => {
    handleQuickRateAction("skip");
  });
  document
    .getElementById("rate-undo-btn")
    ?.addEventListener("click", undoLastRating);

  // Keyboard shortcuts when Quick Rate modal is open
  window.addEventListener("keydown", (ev) => {
    if (!rateDialog?.open) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement
    ) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        active.blur();
      }
      return;
    }

    const key = ev.key.toLowerCase();
    if (key === "y") {
      ev.preventDefault();
      handleQuickRateAction("yes");
    } else if (key === "m") {
      ev.preventDefault();
      handleQuickRateAction("maybe");
    } else if (key === "n") {
      ev.preventDefault();
      handleQuickRateAction("no");
    } else if (key === "s" || ev.key === "ArrowRight") {
      ev.preventDefault();
      handleQuickRateAction("skip");
    } else if (key === "z" || ev.key === "Backspace") {
      ev.preventDefault();
      undoLastRating();
    }
  });

  // Detail modal
  const detailDialog = document.getElementById(
    "detail-dialog",
  ) as HTMLDialogElement | null;
  document.getElementById("dialog-close")?.addEventListener("click", () => {
    detailDialog?.close();
  });
  detailDialog?.addEventListener("click", (ev) => {
    if (ev.target === detailDialog) detailDialog.close();
  });

  renderAll();
}

void init();
