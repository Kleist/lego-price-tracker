import zlib from "node:zlib";
import type { Config, LegoSet, PreferencesFile } from "../types.ts";

const SETS_CSV_URL = "https://cdn.rebrickable.com/media/downloads/sets.csv.gz";
const THEMES_CSV_URL = "https://cdn.rebrickable.com/media/downloads/themes.csv.gz";

const EXCLUDED_THEMES = new Set([
  "Books",
  "Gear",
  "Key Chain",
  "Stationery",
  "Clocks and Watches",
  "Storage",
  "Houseware",
  "Video Games and Accessories",
  "Audio and Visual Media",
  "Magnets",
  "Soft Bricks",
  "Role Play Toys and Costumes",
  "Collectible Minifigures",
  "Service Packs",
  "Supplemental",
  "Educational and Dacta",
  "BrickLink Designer Program",
  "Promotional",
  "FIRST LEGO League",
  "LEGOLAND",
  "LEGO Brand Store",
  "Serious Play",
  "Mindstorms",
]);

export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0] ?? "");
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i] ?? "");
    const row: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j];
      if (key) {
        row[key] = values[j] ?? "";
      }
    }
    rows.push(row);
  }
  return rows;
}

export function normalizeSetNum(rebrickableSetNum: string): string | null {
  // Standard retail LEGO sets look like "10316-1", "75192-1", "42172-1"
  const match = /^(\d{4,6})-1$/.exec(rebrickableSetNum.trim());
  return match?.[1] ?? null;
}

async function fetchGzippedText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "lego-price-tracker/0.1 (GitHub Actions)" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return zlib.gunzipSync(buf).toString("utf-8");
}

export function buildThemeMap(
  themeRows: Record<string, string>[],
): Map<string, { name: string; rootName: string }> {
  const byId = new Map<string, { name: string; parentId: string }>();
  for (const row of themeRows) {
    const id = row.id?.trim();
    const name = row.name?.trim();
    const parentId = row.parent_id?.trim() ?? "";
    if (id && name) {
      byId.set(id, { name, parentId });
    }
  }

  const result = new Map<string, { name: string; rootName: string }>();
  for (const [id, info] of byId.entries()) {
    let curr = info;
    let depth = 0;
    while (curr.parentId && byId.has(curr.parentId) && depth < 10) {
      const parent = byId.get(curr.parentId);
      if (!parent) break;
      curr = parent;
      depth++;
    }
    result.set(id, { name: info.name, rootName: curr.name });
  }
  return result;
}

export function buildCatalogSets(
  setRows: Record<string, string>[],
  themeMap: Map<string, { name: string; rootName: string }>,
  config: Config,
  preferences: PreferencesFile,
  existingBySetNum: Map<string, LegoSet>,
): LegoSet[] {
  const sets: LegoSet[] = [];
  const seen = new Set<string>();

  for (const row of setRows) {
    const rebrickableSetNum = row.set_num?.trim() ?? "";
    const setNum = normalizeSetNum(rebrickableSetNum);
    if (!setNum || seen.has(setNum)) continue;

    const year = Number.parseInt(row.year ?? "", 10);
    const pieces = Number.parseInt(row.num_parts ?? "", 10);
    const name = row.name?.trim() ?? "";
    const themeInfo = themeMap.get(row.theme_id?.trim() ?? "");
    const themeName = themeInfo?.name ?? "Other";
    const rootTheme = themeInfo?.rootName ?? themeName;
    const isRated = Object.prototype.hasOwnProperty.call(
      preferences.sets,
      setNum,
    );

    if (!Number.isFinite(year) || !Number.isFinite(pieces) || !name) continue;
    if (!isRated) {
      if (year < config.minYear) continue;
      if (pieces < config.minPiecesForCatalog) continue;
      if (/^910\d{3}$/.test(setNum)) continue;
      if (EXCLUDED_THEMES.has(themeName) || EXCLUDED_THEMES.has(rootTheme)) {
        continue;
      }
      if (existingBySetNum.get(setNum)?.retired) continue;
    }

    seen.add(setNum);
    const prev = existingBySetNum.get(setNum);
    const imgUrl = row.img_url?.trim() || null;

    sets.push({
      setNum,
      rebrickableSetNum,
      name,
      year,
      theme:
        rootTheme !== themeName ? `${rootTheme} / ${themeName}` : themeName,
      pieces,
      imageUrl: imgUrl,
      rebrickableUrl: `https://rebrickable.com/sets/${rebrickableSetNum}/`,
      legoDkUrl: `https://www.lego.com/da-dk/product/${setNum}`,
      pricerunnerUrl:
        prev?.pricerunnerUrl && prev.pricerunnerUrl.includes("/pl/")
          ? prev.pricerunnerUrl
          : null,
      retiringSoon: prev?.retiringSoon ?? false,
      retired: prev?.retired ?? false,
      availability: prev?.availability ?? null,
      exitDate: prev?.exitDate ?? null,
      legoPriceDkk: prev?.legoPriceDkk ?? null,
      latestMinPriceDkk: prev?.latestMinPriceDkk ?? null,
      medianPrice1yDkk: prev?.medianPrice1yDkk ?? null,
      pctVsListPrice: prev?.pctVsListPrice ?? null,
      pctVsMedian1y: prev?.pctVsMedian1y ?? null,
      pctChange7d: prev?.pctChange7d ?? null,
      pctChange30d: prev?.pctChange30d ?? null,
      latestShopsInStock: prev?.latestShopsInStock ?? null,
      latestCheapestShop: prev?.latestCheapestShop ?? null,
      lastCheckedAt: prev?.lastCheckedAt ?? null,
    });
  }

  // Sort largest sets first, then newest year, then set number
  sets.sort((a, b) => {
    if (b.pieces !== a.pieces) return b.pieces - a.pieces;
    if (b.year !== a.year) return b.year - a.year;
    return a.setNum.localeCompare(b.setNum);
  });

  return sets;
}

export async function fetchRebrickableCatalog(
  config: Config,
  preferences: PreferencesFile,
  existingSets: LegoSet[],
): Promise<LegoSet[]> {
  const [setsCsv, themesCsv] = await Promise.all([
    fetchGzippedText(SETS_CSV_URL),
    fetchGzippedText(THEMES_CSV_URL),
  ]);
  const setRows = parseCsv(setsCsv);
  const themeRows = parseCsv(themesCsv);
  const themeMap = buildThemeMap(themeRows);
  const existingBySetNum = new Map(existingSets.map((s) => [s.setNum, s]));
  return buildCatalogSets(
    setRows,
    themeMap,
    config,
    preferences,
    existingBySetNum,
  );
}
