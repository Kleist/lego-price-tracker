import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateAlerts, markAlertsSent } from "../src/alerts.ts";
import {
  buildCatalogSets,
  buildThemeMap,
  normalizeSetNum,
  parseCsv,
} from "../src/fetchers/catalog.ts";
import {
  extractSetNumFromLegoUrl,
  parseDkkPrice,
} from "../src/fetchers/lego-dk.ts";
import { parseCoolshopHtml } from "../src/fetchers/shops/coolshop.ts";
import { mergeShopOffers } from "../src/fetchers/shops/index.ts";
import {
  extractPriceRunnerProductId,
  parsePriceRunnerHistoryPayload,
  parsePriceRunnerOffersPayload,
  selectMatchingPriceRunnerProduct,
} from "../src/fetchers/shops/pricerunner.ts";
import { formatAlertEmail } from "../src/notify/email.ts";
import {
  applyPriceStats,
  computeMedianPriceLastYear,
  computePercentChange,
} from "../src/price-stats.ts";
import { mergeHistoricPrices, upsertHistoryEntry } from "../src/storage.ts";
import { ConfigSchema, type LegoSet } from "../src/types.ts";
import {
  filterSets,
  formatCompactRatings,
  getUnratedQueue,
  mergePreferences,
  sortSets,
} from "../web/staging.ts";

describe("catalog parsing and sorting", () => {
  it("normalizes retail set numbers and ignores variants/gear", () => {
    expect(normalizeSetNum("10316-1")).toBe("10316");
    expect(normalizeSetNum("75192-1")).toBe("75192");
    expect(normalizeSetNum("10316-2")).toBeNull();
    expect(normalizeSetNum("5007622-1")).toBeNull();
  });

  it("sorts sets largest-first, excludes non-retail themes, and keeps rated older sets", () => {
    const themes = buildThemeMap(
      parseCsv(
        [
          "id,name,parent_id",
          "1,Icons,",
          "2,Books,",
          "3,BrickLink Designer Program,",
          "4,Promotional,",
          "5,FIRST LEGO League,",
        ].join("\n"),
      ),
    );
    const setRows = parseCsv(
      [
        "set_num,name,year,theme_id,num_parts,img_url",
        '10307-1,"Eiffel Tower",2022,1,10001,https://example.com/10307.jpg',
        '10316-1,"Rivendell",2023,1,6167,https://example.com/10316.jpg',
        '75192-1,"Millennium Falcon",2017,1,7541,https://example.com/75192.jpg',
        '99999-1,"LEGO Book",2024,2,10,https://example.com/book.jpg',
        '910059-1,"Privateer Frigate Fortuna",2026,3,4092,https://example.com/bdp.jpg',
        '40699-1,"Retro Record Player GWP",2024,4,310,https://example.com/gwp.jpg',
        '45832-1,"BIOGLOW Challenge Set",2026,5,2096,https://example.com/fll.jpg',
      ].join("\n"),
    );

    const config = ConfigSchema.parse({ minYear: 2021, alerts: {} });
    const prefs = { sets: { "75192": { interest: "yes" as const } } };

    const result = buildCatalogSets(
      setRows,
      themes,
      config,
      prefs,
      new Map(),
    );

    expect(result.map((s) => s.setNum)).toEqual(["10307", "75192", "10316"]);
    expect(result[0]?.pieces).toBe(10001);
  });
});

describe("Danish shop & LEGO DK parsers", () => {
  it("parses Coolshop product card HTML for matching set", () => {
    const html = `
      <div class="product__card">
        <button class="product__card-add-to-basket"></button>
        <div class="product__card-price">3.399 kr</div>
        <a href="/produkt/lego-rivendell-10316/abc/" class="product__card-link">
          <h3 class="product__card-title">LEGO - Ringenes Herre - Kløvedal (10316).</h3>
        </a>
      </div>
    `;
    const offer = parseCoolshopHtml(html, "10316");
    expect(offer).toEqual({
      shop: "Coolshop.dk",
      priceDkk: 3399,
      inStock: true,
      url: "https://www.coolshop.dk/produkt/lego-rivendell-10316/abc/",
    });
  });

  it("extracts LEGO DK prices and set numbers", () => {
    expect(parseDkkPrice("Pris 3.899,00 kr.")).toBe(3899);
    expect(parseDkkPrice("999 kr")).toBe(999);
    expect(
      extractSetNumFromLegoUrl("/da-dk/product/rivendell-10316"),
    ).toBe("10316");
  });

  it("merges shop offers and computes lowest in-stock price and shop count", () => {
    const merged = mergeShopOffers(
      [
        { shop: "Proshop.dk", priceDkk: 3299, inStock: true },
        { shop: "Coolshop.dk", priceDkk: 3399, inStock: true },
        { shop: "proshop.dk", priceDkk: 3499, inStock: true },
        { shop: "Bilka", priceDkk: 2999, inStock: false },
      ],
      6,
    );
    expect(merged.minPriceDkk).toBe(3299);
    expect(merged.cheapestShop).toBe("Proshop.dk");
    expect(merged.shopsInStock).toBe(6);
    expect(merged.offers).toHaveLength(3);
  });
});

describe("alert evaluation and email formatting", () => {
  const sampleSet: LegoSet = {
    setNum: "10316",
    rebrickableSetNum: "10316-1",
    name: "The Lord of the Rings: Rivendell",
    year: 2023,
    theme: "Icons",
    pieces: 6167,
    imageUrl: null,
    rebrickableUrl: "https://rebrickable.com/sets/10316-1/",
    legoDkUrl: "https://www.lego.com/da-dk/product/10316",
    pricerunnerUrl: "https://www.pricerunner.dk/sp/lego-10316.html",
    retiringSoon: true,
    retired: false,
    availability: "Retail",
    exitDate: "2026-12-31",
    legoPriceDkk: 3899,
    latestMinPriceDkk: 2999,
    medianPrice1yDkk: 3499,
    pctVsListPrice: -23.1,
    pctVsMedian1y: -14.3,
    pctChange7d: -10.5,
    pctChange30d: -15.0,
    latestShopsInStock: 2,
    latestCheapestShop: "Coolshop.dk",
    lastCheckedAt: "2026-12-27T06:00:00Z",
  };

  it("triggers retiring_soon, target_price, price_drop, and low_stock alerts and respects cooldown", () => {
    const config = ConfigSchema.parse({ alerts: {} });
    const preferences = {
      sets: {
        "10316": { interest: "yes" as const, maxPriceDkk: 3100 },
      },
    };
    const today = "2026-12-27T06:00:00Z";
    const events = evaluateAlerts({
      sets: [sampleSet],
      preferences,
      config,
      historyBySet: new Map(),
      alertsSent: { sent: {} },
      todayIso: today,
    });

    expect(events.map((e) => e.kind)).toEqual([
      "retiring_soon",
      "target_price",
      "price_drop",
      "low_stock",
    ]);

    const email = formatAlertEmail(events);
    expect(email.subject).toContain("Last Chance to Buy");
    expect(email.html).toContain("10316");

    const updatedSent = markAlertsSent({ sent: {} }, events, today);
    const repeatEvents = evaluateAlerts({
      sets: [sampleSet],
      preferences,
      config,
      historyBySet: new Map(),
      alertsSent: updatedSent,
      todayIso: "2026-12-28T06:00:00Z",
    });
    expect(repeatEvents).toHaveLength(0);
  });

  it("ignores sets rated no", () => {
    const config = ConfigSchema.parse({ alerts: {} });
    const events = evaluateAlerts({
      sets: [sampleSet],
      preferences: { sets: { "10316": { interest: "no" } } },
      config,
      historyBySet: new Map(),
      alertsSent: { sent: {} },
      todayIso: "2026-12-27T06:00:00Z",
    });
    expect(events).toHaveLength(0);
  });
});

describe("Quick Rate staging helpers", () => {
  it("merges staged ratings with base preferences and sorts numerically", () => {
    const merged = mergePreferences(
      {
        sets: {
          "75192": { interest: "yes", note: "UCS Falcon" },
        },
      },
      {
        "10316": { interest: "yes", maxPriceDkk: 3000 },
        "75192": { interest: "maybe" },
      },
    );

    expect(Object.keys(merged.sets)).toEqual(["10316", "75192"]);
    expect(merged.sets["10316"]).toEqual({
      interest: "yes",
      maxPriceDkk: 3000,
    });
    expect(merged.sets["75192"]).toEqual({
      interest: "maybe",
      note: "UCS Falcon",
    });
  });

  it("formats compact ratings for chat PRs", () => {
    const compact = formatCompactRatings({
      "31203": { interest: "no" },
      "10316": { interest: "yes", maxPriceDkk: 3000 },
    });
    expect(compact).toBe("10316: yes (max 3000 kr)\n31203: no");
  });

  it("filters unrated queue excluding base, staged, and skipped sets", () => {
    const mk = (setNum: string, pieces: number): LegoSet => ({
      setNum,
      rebrickableSetNum: `${setNum}-1`,
      name: `Set ${setNum}`,
      year: 2025,
      theme: "Icons",
      pieces,
      imageUrl: null,
      rebrickableUrl: `https://rebrickable.com/sets/${setNum}-1/`,
      legoDkUrl: `https://www.lego.com/da-dk/product/${setNum}`,
      pricerunnerUrl: `https://www.pricerunner.dk/sp/lego-${setNum}.html`,
      retiringSoon: false,
      retired: false,
      availability: null,
      exitDate: null,
      legoPriceDkk: null,
      latestMinPriceDkk: null,
      medianPrice1yDkk: null,
      pctVsListPrice: null,
      pctVsMedian1y: null,
      pctChange7d: null,
      pctChange30d: null,
      latestShopsInStock: null,
      latestCheapestShop: null,
      lastCheckedAt: null,
    });
    const queue = getUnratedQueue(
      [mk("21065", 12060), mk("10307", 10001), mk("10316", 6181), mk("10294", 9092)],
      { "21065": { interest: "no" } },
      { "10307": { interest: "maybe" } },
      new Set(["10316"]),
    );
    expect(queue.map((s) => s.setNum)).toEqual(["10294"]);
  });

  it("filters on rating and Last Chance to Buy at the same time", () => {
    const mk = (setNum: string, retiringSoon: boolean): LegoSet => ({
      setNum,
      rebrickableSetNum: `${setNum}-1`,
      name: `Set ${setNum}`,
      year: 2025,
      theme: "Icons",
      pieces: 2000,
      imageUrl: null,
      rebrickableUrl: `https://rebrickable.com/sets/${setNum}-1/`,
      legoDkUrl: `https://www.lego.com/da-dk/product/${setNum}`,
      pricerunnerUrl: `https://www.pricerunner.dk/sp/lego-${setNum}.html`,
      retiringSoon,
      retired: false,
      availability: null,
      exitDate: null,
      legoPriceDkk: null,
      latestMinPriceDkk: null,
      medianPrice1yDkk: null,
      pctVsListPrice: null,
      pctVsMedian1y: null,
      pctChange7d: null,
      pctChange30d: null,
      latestShopsInStock: null,
      latestCheapestShop: null,
      lastCheckedAt: null,
    });
    const sets = [
      mk("10316", true),
      mk("10307", false),
      mk("76417", true),
      mk("10333", true),
    ];
    const interests: Record<string, "yes" | "maybe" | "no"> = {
      "10316": "yes",
      "10307": "yes",
      "76417": "maybe",
      "10333": "no",
    };
    const getInterest = (num: string) => interests[num] ?? null;

    expect(
      filterSets({
        sets,
        getInterest,
        selectedRatings: new Set(["yes"]),
        retiringOnly: true,
        minPieces: 0,
        searchQuery: "",
      }).map((s) => s.setNum),
    ).toEqual(["10316"]);

    expect(
      filterSets({
        sets,
        getInterest,
        selectedRatings: new Set(["yes", "maybe"]),
        retiringOnly: false,
        minPieces: 0,
        searchQuery: "",
      }).map((s) => s.setNum),
    ).toEqual(["10316", "10307", "76417"]);

    expect(
      filterSets({
        sets,
        getInterest,
        selectedRatings: new Set(["yes", "maybe"]),
        retiringOnly: true,
        minPieces: 0,
        searchQuery: "",
      }).map((s) => s.setNum),
    ).toEqual(["10316", "76417"]);

    expect(
      filterSets({
        sets,
        getInterest,
        selectedRatings: new Set(),
        retiringOnly: true,
        minPieces: 0,
        searchQuery: "",
      }).map((s) => s.setNum),
    ).toEqual(["10316", "76417", "10333"]);
  });
});

describe("PriceRunner historic price backfill", () => {
  it("extracts product ID from PriceRunner product URLs", () => {
    expect(
      extractPriceRunnerProductId(
        "https://www.pricerunner.dk/pl/72-3457468854/Legetoej/LEGO-Architecture-21061-Notre-Dame-De-Paris-Sammenlign-Priser",
      ),
    ).toBe("3457468854");
    expect(
      extractPriceRunnerProductId(
        "https://www.pricerunner.dk/sp/lego-21061.html",
      ),
    ).toBeNull();
  });

  it("matches the actual LEGO set and ignores light kits / display cases", () => {
    const matched = selectMatchingPriceRunnerProduct(
      {
        products: [
          {
            id: "111",
            name: "Lightailing LED Light Kit for LEGO 10307 Eiffel Tower",
            url: "/pl/72-111/Legetoej/Lightailing-10307-Sammenlign-Priser",
            brand: { name: "Lightailing" },
          },
          {
            id: "222",
            name: "LEGO Icons 10307 Eiffeltårnet",
            url: "/pl/72-222/Legetoej/LEGO-Icons-10307-Sammenlign-Priser",
            brand: { name: "LEGO" },
          },
        ],
      },
      "10307",
    );
    expect(matched).toEqual({
      id: "222",
      url: "https://www.pricerunner.dk/pl/72-222/Legetoej/LEGO-Icons-10307-Sammenlign-Priser",
      name: "LEGO Icons 10307 Eiffeltårnet",
    });

    // Fallback when PriceRunner omits the set number (e.g. Sagrada Família 21065)
    const matchedByName = selectMatchingPriceRunnerProduct(
      {
        products: [
          {
            id: "3539718556",
            name: "LEGO Sagrada Familia",
            url: "/pl/72-3539718556/Legetoej/LEGO-Sagrada-Familia-Sammenlign-Priser",
            brand: { name: "LEGO" },
          },
        ],
      },
      "21065",
      "Sagrada Família",
    );
    expect(matchedByName).toEqual({
      id: "3539718556",
      url: "https://www.pricerunner.dk/pl/72-3539718556/Legetoej/LEGO-Sagrada-Familia-Sammenlign-Priser",
      name: "LEGO Sagrada Familia",
    });
  });

  it("parses PriceRunner offers/v0 JSON into Danish shop offers and in-stock count", () => {
    const parsed = parsePriceRunnerOffersPayload(
      {
        merchants: {
          m1: { name: "Proshop.dk" },
          m2: { name: "Bilka" },
          m3: { name: "Coolshop.dk" },
        },
        offers: [
          {
            merchantId: "m1",
            price: { amount: "4199.00", currency: "DKK" },
            stockStatus: "IN_STOCK",
          },
          {
            merchantId: "m2",
            price: { amount: "4299", currency: "DKK" },
            stockStatus: "COLLECT_IN_STORE",
          },
          {
            merchantId: "m3",
            price: { amount: "4499", currency: "DKK" },
            stockStatus: "OUT_OF_STOCK",
          },
        ],
      },
      "https://www.pricerunner.dk/pl/72-222/Legetoej/LEGO-Icons-10307-Sammenlign-Priser",
    );
    expect(parsed.shopsInStock).toBe(2);
    expect(parsed.offers).toHaveLength(3);
    expect(parsed.offers[0]?.shop).toBe("Proshop.dk");
    expect(parsed.offers[0]?.priceDkk).toBe(4199);
  });

  it("parses and deduplicates PriceRunner history JSON payloads", () => {
    const points = parsePriceRunnerHistoryPayload({
      currencyCode: "DKK",
      history: [
        { timestamp: "2026-10-02T00:00:00Z", price: 1499.4, merchantName: "Proshop.dk" },
        { timestamp: "2026-10-01T00:00:00Z", price: 1599, merchantName: "Bilka" },
        { timestamp: "2026-10-01T12:00:00Z", price: 1549, merchantName: "Coolshop.dk" },
      ],
    });
    expect(points).toEqual([
      { date: "2026-10-01", minPriceDkk: 1549, cheapestShop: "Coolshop.dk" },
      { date: "2026-10-02", minPriceDkk: 1499, cheapestShop: "Proshop.dk" },
    ]);
  });

  it("merges historic prices without overwriting existing daily snapshots", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lego-hist-"));
    try {
      upsertHistoryEntry(
        "21061",
        {
          date: "2026-12-27",
          minPriceDkk: 1383,
          legoPriceDkk: 1800,
          shopsInStock: 9,
          retiringSoon: false,
          cheapestShop: "Toyspace",
        },
        tmpDir,
      );

      const merged = mergeHistoricPrices(
        "21061",
        [
          { date: "2026-11-01", minPriceDkk: 1499, cheapestShop: "Proshop.dk" },
          { date: "2026-12-27", minPriceDkk: 1450, cheapestShop: "OtherShop" },
        ],
        tmpDir,
      );

      expect(merged).toHaveLength(2);
      expect(merged[0]).toEqual({
        date: "2026-11-01",
        minPriceDkk: 1499,
        legoPriceDkk: null,
        shopsInStock: null,
        retiringSoon: false,
        cheapestShop: "Proshop.dk",
      });
      // Existing daily snapshot on 2026-12-27 must remain untouched
      expect(merged[1]?.shopsInStock).toBe(9);
      expect(merged[1]?.minPriceDkk).toBe(1383);
      expect(merged[1]?.cheapestShop).toBe("Toyspace");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("price change stats and sorting", () => {
  it("computes 1-year median ignoring older points and computes percent changes", () => {
    const history = [
      {
        date: "2024-06-01",
        minPriceDkk: 9000,
        legoPriceDkk: null,
        shopsInStock: null,
        retiringSoon: false,
        cheapestShop: null,
      },
      {
        date: "2026-02-01",
        minPriceDkk: 3500,
        legoPriceDkk: null,
        shopsInStock: null,
        retiringSoon: false,
        cheapestShop: null,
      },
      {
        date: "2026-06-01",
        minPriceDkk: 3400,
        legoPriceDkk: null,
        shopsInStock: null,
        retiringSoon: false,
        cheapestShop: null,
      },
      {
        date: "2026-11-28",
        minPriceDkk: 3600,
        legoPriceDkk: null,
        shopsInStock: null,
        retiringSoon: false,
        cheapestShop: null,
      },
      {
        date: "2026-12-21",
        minPriceDkk: 3500,
        legoPriceDkk: null,
        shopsInStock: null,
        retiringSoon: false,
        cheapestShop: null,
      },
      {
        date: "2026-12-28",
        minPriceDkk: 3000,
        legoPriceDkk: null,
        shopsInStock: 5,
        retiringSoon: false,
        cheapestShop: "Proshop.dk",
        offers: [
          { shop: "Proshop.dk", priceDkk: 3000, inStock: true },
          { shop: "LEGO", priceDkk: 4000, inStock: true },
        ],
      },
    ];

    expect(computeMedianPriceLastYear(history, "2026-12-28")).toBe(3500);
    expect(computePercentChange(3000, 4000)).toBe(-25);

    const set: LegoSet = {
      setNum: "10316",
      rebrickableSetNum: "10316-1",
      name: "Rivendell",
      year: 2023,
      theme: "Icons",
      pieces: 6181,
      imageUrl: null,
      rebrickableUrl: "https://rebrickable.com/sets/10316-1/",
      legoDkUrl: "https://www.lego.com/da-dk/product/10316",
      pricerunnerUrl: null,
      retiringSoon: false,
      retired: false,
      availability: null,
      exitDate: null,
      legoPriceDkk: null,
      latestMinPriceDkk: 3000,
      medianPrice1yDkk: null,
      pctVsListPrice: null,
      pctVsMedian1y: null,
      pctChange7d: null,
      pctChange30d: null,
      latestShopsInStock: 5,
      latestCheapestShop: "Proshop.dk",
      lastCheckedAt: null,
    };
    applyPriceStats(set, history, "2026-12-28");
    expect(set.legoPriceDkk).toBe(4000);
    expect(set.medianPrice1yDkk).toBe(3500);
    expect(set.pctVsListPrice).toBe(-25);
    expect(set.pctVsMedian1y).toBe(-14.3);
    expect(set.pctChange7d).toBe(-14.3);
    expect(set.pctChange30d).toBe(-16.7);
  });

  it("sorts by % vs list price, % vs 1y median, and recent 7d/30d drops with nulls last", () => {
    const mk = (
      setNum: string,
      pctVsListPrice: number | null,
      pctVsMedian1y: number | null,
      pctChange7d: number | null = null,
      pctChange30d: number | null = null,
    ): LegoSet => ({
      setNum,
      rebrickableSetNum: `${setNum}-1`,
      name: `Set ${setNum}`,
      year: 2025,
      theme: "Icons",
      pieces: 2000,
      imageUrl: null,
      rebrickableUrl: `https://rebrickable.com/sets/${setNum}-1/`,
      legoDkUrl: `https://www.lego.com/da-dk/product/${setNum}`,
      pricerunnerUrl: null,
      retiringSoon: false,
      retired: false,
      availability: null,
      exitDate: null,
      legoPriceDkk: null,
      latestMinPriceDkk: null,
      medianPrice1yDkk: null,
      pctVsListPrice,
      pctVsMedian1y,
      pctChange7d,
      pctChange30d,
      latestShopsInStock: null,
      latestCheapestShop: null,
      lastCheckedAt: null,
    });

    const sets = [
      mk("A", -10, -5, -8, -12),
      mk("B", null, -20, -25, null),
      mk("C", -30, 5, 0, -30),
    ];

    expect(sortSets(sets, "vs-list-asc").map((s) => s.setNum)).toEqual([
      "C",
      "A",
      "B",
    ]);
    expect(sortSets(sets, "vs-median-asc").map((s) => s.setNum)).toEqual([
      "B",
      "A",
      "C",
    ]);
    expect(sortSets(sets, "vs-median-desc").map((s) => s.setNum)).toEqual([
      "C",
      "A",
      "B",
    ]);
    expect(sortSets(sets, "drop-7d").map((s) => s.setNum)).toEqual([
      "B",
      "A",
      "C",
    ]);
    expect(sortSets(sets, "drop-30d").map((s) => s.setNum)).toEqual([
      "C",
      "A",
      "B",
    ]);
  });
});
