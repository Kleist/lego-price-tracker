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
import { formatAlertEmail } from "../src/notify/email.ts";
import { ConfigSchema, type LegoSet } from "../src/types.ts";
import {
  filterSets,
  formatCompactRatings,
  getUnratedQueue,
  mergePreferences,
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
        ratingFilter: "yes",
        retiringOnly: true,
        minPieces: 0,
        searchQuery: "",
      }).map((s) => s.setNum),
    ).toEqual(["10316"]);

    expect(
      filterSets({
        sets,
        getInterest,
        ratingFilter: "all",
        retiringOnly: true,
        minPieces: 0,
        searchQuery: "",
      }).map((s) => s.setNum),
    ).toEqual(["10316", "76417", "10333"]);
  });
});
