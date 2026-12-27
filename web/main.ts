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

type FilterMode = "all" | "unrated" | "yes" | "maybe" | "no" | "retiring";

const PAGE_SIZE = 60;

let allSets: LegoSet[] = [];
let preferences: Record<string, SetPreference> = {};
let activeFilter: FilterMode = "all";
let searchQuery = "";
let minPieces = 0;
let visibleCount = PAGE_SIZE;

let priceChart: Chart | null = null;
let shopsChart: Chart | null = null;

function formatDkk(value: number | null): string {
  if (value === null) return "—";
  return `${value.toLocaleString("da-DK")} kr`;
}

function getInterest(setNum: string): Interest | null {
  return preferences[setNum]?.interest ?? null;
}

function filteredSets(): LegoSet[] {
  const q = searchQuery.trim().toLowerCase();
  return allSets.filter((set) => {
    if (set.pieces < minPieces) return false;
    const interest = getInterest(set.setNum);
    if (activeFilter === "unrated" && interest !== null) return false;
    if (activeFilter === "yes" && interest !== "yes") return false;
    if (activeFilter === "maybe" && interest !== "maybe") return false;
    if (activeFilter === "no" && interest !== "no") return false;
    if (activeFilter === "retiring" && !set.retiringSoon) return false;

    if (q) {
      const hay = `${set.setNum} ${set.name} ${set.theme}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderStats(): void {
  const statsBar = document.getElementById("stats-bar");
  if (!statsBar) return;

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

  statsBar.innerHTML = `
    <div class="stat-pill"><strong>${allSets.length.toLocaleString("en-US")}</strong><span>Sets</span></div>
    <div class="stat-pill"><strong>${yes}</strong><span>Yes</span></div>
    <div class="stat-pill"><strong>${maybe}</strong><span>Maybe</span></div>
    <div class="stat-pill"><strong>${unrated.toLocaleString("en-US")}</strong><span>Unrated</span></div>
    <div class="stat-pill"><strong>${no}</strong><span>No</span></div>
    <div class="stat-pill"><strong>${retiring}</strong><span>Last Chance to Buy</span></div>
  `;
}

function createBadge(text: string, cls: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = `badge ${cls}`;
  span.textContent = text;
  return span;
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
    if (set.retiringSoon) {
      badges.appendChild(createBadge("Last Chance to Buy", "badge-retiring"));
    }

    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = set.name;

    const theme = document.createElement("p");
    theme.className = "card-theme";
    theme.textContent = `${set.theme} · ${set.year}${set.exitDate ? ` · Est. exit ${set.exitDate}` : ""}`;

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
    body.appendChild(metrics);

    card.appendChild(imgWrap);
    card.appendChild(body);
    grid.appendChild(card);
  }

  loadMoreBtn.hidden = slice.length >= list.length;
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

  const pref = preferences[set.setNum];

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
      set.exitDate ? `Est. exit: ${set.exitDate}` : null,
      pref?.maxPriceDkk ? `Target: ${formatDkk(pref.maxPriceDkk)}` : null,
      pref?.note ? `Note: ${pref.note}` : null,
    ].filter(Boolean);
    metaEl.textContent = parts.join(" · ");
  }

  if (linksEl) {
    linksEl.innerHTML = "";
    const links: [string, string][] = [
      ["LEGO.com DK", set.legoDkUrl],
      ["PriceRunner DK", set.pricerunnerUrl],
      ["Rebrickable", set.rebrickableUrl],
    ];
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
  const shopCounts = history.map((h) => h.shopsInStock);

  priceChart?.destroy();
  shopsChart?.destroy();

  const priceCanvas = document.getElementById(
    "price-chart",
  ) as HTMLCanvasElement | null;
  const shopsCanvas = document.getElementById(
    "shops-chart",
  ) as HTMLCanvasElement | null;

  const hasPrices = prices.some((p) => p !== null);
  if (priceEmpty) priceEmpty.hidden = hasPrices;
  if (priceCanvas && hasPrices) {
    const datasets = [
      {
        label: "Lowest DK Price (DKK)",
        data: prices,
        borderColor: "#2563eb",
        backgroundColor: "rgba(37, 99, 235, 0.12)",
        fill: true,
        tension: 0.25,
        spanGaps: true,
      },
    ];
    if (legoPrices.some((p) => p !== null)) {
      datasets.push({
        label: "LEGO.com DK RRP",
        data: legoPrices,
        borderColor: "#94a3b8",
        backgroundColor: "transparent",
        fill: false,
        tension: 0,
        spanGaps: true,
      });
    }
    priceChart = new Chart(priceCanvas, {
      type: "line",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: { beginAtZero: false },
        },
      },
    });
  }

  const hasShops = shopCounts.some((c) => c !== null);
  if (shopsEmpty) shopsEmpty.hidden = hasShops;
  if (shopsCanvas && hasShops) {
    shopsChart = new Chart(shopsCanvas, {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "Danish Shops In Stock",
            data: shopCounts,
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
  const [catalogRes, prefsRes] = await Promise.all([
    fetch("./sets.json"),
    fetch("./preferences.json"),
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
    const prefs = (await prefsRes.json()) as PreferencesFile;
    preferences = prefs.sets ?? {};
  }

  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document
        .querySelectorAll(".tab")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeFilter = (btn.dataset.filter as FilterMode) ?? "all";
      visibleCount = PAGE_SIZE;
      renderGrid();
    });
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

  const loadMoreBtn = document.getElementById("load-more-btn");
  loadMoreBtn?.addEventListener("click", () => {
    visibleCount += PAGE_SIZE;
    renderGrid();
  });

  const dialog = document.getElementById(
    "detail-dialog",
  ) as HTMLDialogElement | null;
  document.getElementById("dialog-close")?.addEventListener("click", () => {
    dialog?.close();
  });
  dialog?.addEventListener("click", (ev) => {
    if (ev.target === dialog) dialog.close();
  });

  renderStats();
  renderGrid();
}

void init();
