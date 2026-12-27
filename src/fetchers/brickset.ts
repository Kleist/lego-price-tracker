import { z } from "zod";

const BricksetSetSchema = z.object({
  number: z.string(),
  numberVariant: z.number().optional(),
  LEGOCom: z
    .object({
      DE: z
        .object({
          retailPrice: z.number().nullable().optional(),
          dateFirstAvailable: z.string().nullable().optional(),
          dateLastAvailable: z.string().nullable().optional(),
        })
        .optional(),
      UK: z
        .object({
          retailPrice: z.number().nullable().optional(),
          dateFirstAvailable: z.string().nullable().optional(),
          dateLastAvailable: z.string().nullable().optional(),
        })
        .optional(),
    })
    .optional(),
  availability: z.string().optional(),
  exitDate: z.string().nullable().optional(),
});

const BricksetResponseSchema = z.object({
  status: z.string(),
  message: z.string().optional(),
  sets: z.array(BricksetSetSchema).optional(),
});

export interface BricksetEnrichment {
  exitDate: string | null;
  eurRetailPrice: number | null;
  availability: string | null;
}

/**
 * Fetches retirement/exitDate and retail metadata from Brickset API v3
 * for the given years. Requires BRICKSET_API_KEY env var (free at brickset.com).
 */
export async function fetchBricksetMetadata(
  years: number[],
  apiKey: string | undefined,
): Promise<Map<string, BricksetEnrichment>> {
  const result = new Map<string, BricksetEnrichment>();
  if (!apiKey) {
    console.log(
      "[brickset] BRICKSET_API_KEY not set — skipping Brickset exitDate enrichment.",
    );
    return result;
  }

  for (const year of years) {
    try {
      const params = JSON.stringify({ year: String(year), pageSize: 500 });
      const url = new URL("https://brickset.com/api/v3.asmx/getSets");
      url.searchParams.set("apiKey", apiKey);
      url.searchParams.set("userHash", "");
      url.searchParams.set("params", params);

      const res = await fetch(url, {
        headers: { "User-Agent": "lego-price-tracker/0.1" },
      });
      if (!res.ok) {
        console.warn(`[brickset] HTTP ${res.status} for year ${year}`);
        continue;
      }
      const parsed = BricksetResponseSchema.safeParse(await res.json());
      if (!parsed.success || parsed.data.status !== "success") {
        console.warn(
          `[brickset] Unexpected response for year ${year}: ${parsed.success ? parsed.data.message : parsed.error.message}`,
        );
        continue;
      }

      for (const s of parsed.data.sets ?? []) {
        if (s.numberVariant && s.numberVariant !== 1) continue;
        const exitDate =
          s.exitDate ??
          s.LEGOCom?.DE?.dateLastAvailable ??
          s.LEGOCom?.UK?.dateLastAvailable ??
          null;
        const eurRetailPrice = s.LEGOCom?.DE?.retailPrice ?? null;
        result.set(s.number, {
          exitDate: exitDate ? exitDate.slice(0, 10) : null,
          eurRetailPrice,
          availability: s.availability ?? null,
        });
      }
    } catch (err) {
      console.warn(
        `[brickset] Failed for year ${year}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}
