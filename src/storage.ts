import fs from "node:fs";
import path from "node:path";
import {
  AlertsSentFileSchema,
  CatalogFileSchema,
  ConfigSchema,
  HistoryEntrySchema,
  PreferencesFileSchema,
  type AlertsSentFile,
  type CatalogFile,
  type Config,
  type HistoryEntry,
  type PreferencesFile,
} from "./types.ts";
import { z } from "zod";

export const DATA_DIR = path.resolve(process.cwd(), "data");
export const HISTORY_DIR = path.join(DATA_DIR, "history");

function readJson(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf-8")) as unknown;
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf-8");
}

export function loadConfig(dataDir = DATA_DIR): Config {
  const filePath = path.join(dataDir, "config.json");
  return ConfigSchema.parse(readJson(filePath));
}

export function loadPreferences(dataDir = DATA_DIR): PreferencesFile {
  const filePath = path.join(dataDir, "preferences.json");
  if (!fs.existsSync(filePath)) {
    return { sets: {} };
  }
  return PreferencesFileSchema.parse(readJson(filePath));
}

export function loadCatalog(dataDir = DATA_DIR): CatalogFile {
  const filePath = path.join(dataDir, "sets.json");
  if (!fs.existsSync(filePath)) {
    return { updatedAt: new Date(0).toISOString(), sets: [] };
  }
  return CatalogFileSchema.parse(readJson(filePath));
}

export function saveCatalog(catalog: CatalogFile, dataDir = DATA_DIR): void {
  const filePath = path.join(dataDir, "sets.json");
  writeJson(filePath, CatalogFileSchema.parse(catalog));
}

export function loadHistory(setNum: string, dataDir = DATA_DIR): HistoryEntry[] {
  const filePath = path.join(dataDir, "history", `${setNum}.json`);
  if (!fs.existsSync(filePath)) {
    return [];
  }
  return z.array(HistoryEntrySchema).parse(readJson(filePath));
}

export function upsertHistoryEntry(
  setNum: string,
  entry: HistoryEntry,
  dataDir = DATA_DIR,
): HistoryEntry[] {
  const validated = HistoryEntrySchema.parse(entry);
  const existing = loadHistory(setNum, dataDir);
  const idx = existing.findIndex((item) => item.date === validated.date);
  if (idx >= 0) {
    existing[idx] = validated;
  } else {
    existing.push(validated);
    existing.sort((a, b) => a.date.localeCompare(b.date));
  }
  const filePath = path.join(dataDir, "history", `${setNum}.json`);
  writeJson(filePath, existing);
  return existing;
}

export function mergeHistoricPrices(
  setNum: string,
  points: { date: string; minPriceDkk: number; cheapestShop: string | null }[],
  dataDir = DATA_DIR,
): HistoryEntry[] {
  if (points.length === 0) return loadHistory(setNum, dataDir);
  const existing = loadHistory(setNum, dataDir);
  const existingDates = new Set(existing.map((e) => e.date));
  let added = 0;

  for (const pt of points) {
    if (existingDates.has(pt.date)) continue;
    existing.push(
      HistoryEntrySchema.parse({
        date: pt.date,
        minPriceDkk: pt.minPriceDkk,
        legoPriceDkk: null,
        shopsInStock: null,
        retiringSoon: false,
        cheapestShop: pt.cheapestShop,
      }),
    );
    existingDates.add(pt.date);
    added++;
  }

  if (added > 0) {
    existing.sort((a, b) => a.date.localeCompare(b.date));
    const filePath = path.join(dataDir, "history", `${setNum}.json`);
    writeJson(filePath, existing);
  }
  return existing;
}

export function loadAlertsSent(dataDir = DATA_DIR): AlertsSentFile {
  const filePath = path.join(dataDir, "alerts-sent.json");
  if (!fs.existsSync(filePath)) {
    return { sent: {} };
  }
  return AlertsSentFileSchema.parse(readJson(filePath));
}

export function saveAlertsSent(
  alertsSent: AlertsSentFile,
  dataDir = DATA_DIR,
): void {
  const filePath = path.join(dataDir, "alerts-sent.json");
  writeJson(filePath, AlertsSentFileSchema.parse(alertsSent));
}
