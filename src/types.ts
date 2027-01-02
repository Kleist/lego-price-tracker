import { z } from "zod";

export const InterestSchema = z.enum(["yes", "maybe", "no"]);
export type Interest = z.infer<typeof InterestSchema>;

export const SetPreferenceSchema = z.object({
  interest: InterestSchema,
  maxPriceDkk: z.number().positive().optional(),
  note: z.string().optional(),
});
export type SetPreference = z.infer<typeof SetPreferenceSchema>;

export const PreferencesFileSchema = z.object({
  _comment: z.string().optional(),
  sets: z.record(z.string(), SetPreferenceSchema),
});
export type PreferencesFile = z.infer<typeof PreferencesFileSchema>;

export const ConfigSchema = z.object({
  minYear: z.number().int().min(1950).default(2021),
  minPiecesForCatalog: z.number().int().min(0).default(1),
  minPiecesForPriceTracking: z.number().int().min(0).default(1500),
  maxDailyPriceChecks: z.number().int().min(1).default(80),
  requestDelayMs: z.number().int().min(0).default(1200),
  useBrowserFetchers: z.boolean().default(true),
  alerts: z.object({
    interests: z.array(InterestSchema).default(["yes", "maybe"]),
    onRetiringSoon: z.boolean().default(true),
    lowShopCountThreshold: z.number().int().min(0).default(3),
    priceDropPercentThreshold: z.number().min(0).max(100).default(15),
  }),
});
export type Config = z.infer<typeof ConfigSchema>;

export const ShopOfferSchema = z.object({
  shop: z.string(),
  priceDkk: z.number().positive(),
  inStock: z.boolean(),
  url: z.string().url().optional(),
});
export type ShopOffer = z.infer<typeof ShopOfferSchema>;

export const HistoryEntrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  minPriceDkk: z.number().positive().nullable(),
  legoPriceDkk: z.number().positive().nullable(),
  shopsInStock: z.number().int().min(0).nullable(),
  retiringSoon: z.boolean(),
  cheapestShop: z.string().nullable(),
  offers: z.array(ShopOfferSchema).optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const LegoSetSchema = z.object({
  setNum: z.string(),
  rebrickableSetNum: z.string(),
  name: z.string(),
  year: z.number().int(),
  theme: z.string(),
  pieces: z.number().int().min(0),
  imageUrl: z.string().nullable(),
  rebrickableUrl: z.string().url(),
  legoDkUrl: z.string().url(),
  pricerunnerUrl: z.string().url().nullable().default(null),
  retiringSoon: z.boolean().default(false),
  retired: z.boolean().default(false),
  availability: z.string().nullable().default(null),
  exitDate: z.string().nullable().default(null),
  legoPriceDkk: z.number().positive().nullable().default(null),
  latestMinPriceDkk: z.number().positive().nullable().default(null),
  medianPrice1yDkk: z.number().positive().nullable().default(null),
  pctVsListPrice: z.number().nullable().default(null),
  pctVsMedian1y: z.number().nullable().default(null),
  pctChange7d: z.number().nullable().default(null),
  pctChange30d: z.number().nullable().default(null),
  latestShopsInStock: z.number().int().min(0).nullable().default(null),
  latestCheapestShop: z.string().nullable().default(null),
  lastCheckedAt: z.string().nullable().default(null),
});
export type LegoSet = z.infer<typeof LegoSetSchema>;

export const CatalogFileSchema = z.object({
  updatedAt: z.string(),
  sets: z.array(LegoSetSchema),
});
export type CatalogFile = z.infer<typeof CatalogFileSchema>;

export const AlertKindSchema = z.enum([
  "retiring_soon",
  "target_price",
  "price_drop",
  "low_stock",
]);
export type AlertKind = z.infer<typeof AlertKindSchema>;

export const AlertEventSchema = z.object({
  setNum: z.string(),
  name: z.string(),
  pieces: z.number().int(),
  interest: InterestSchema,
  kind: AlertKindSchema,
  summary: z.string(),
  minPriceDkk: z.number().positive().nullable(),
  legoPriceDkk: z.number().positive().nullable(),
  shopsInStock: z.number().int().min(0).nullable(),
  cheapestShop: z.string().nullable(),
  legoDkUrl: z.string().url(),
  pricerunnerUrl: z.string().url().nullable(),
});
export type AlertEvent = z.infer<typeof AlertEventSchema>;

export const AlertsSentFileSchema = z.object({
  // key: `${setNum}:${kind}` -> ISO date string of last alert sent
  sent: z.record(z.string(), z.string()),
});
export type AlertsSentFile = z.infer<typeof AlertsSentFileSchema>;
