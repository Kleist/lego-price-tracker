import { fetchBricksetMetadata } from "../fetchers/brickset.ts";
import { fetchRebrickableCatalog } from "../fetchers/catalog.ts";
import {
  loadCatalog,
  loadConfig,
  loadPreferences,
  saveCatalog,
} from "../storage.ts";

export async function runSyncCatalog(): Promise<void> {
  const config = loadConfig();
  const preferences = loadPreferences();
  const existing = loadCatalog();

  console.log("[catalog] Downloading Rebrickable sets & themes...");
  const sets = await fetchRebrickableCatalog(config, preferences, existing.sets);
  console.log(
    `[catalog] Loaded ${sets.length} sets (sorted largest-first, max ${sets[0]?.pieces ?? 0} pcs).`,
  );

  // Optional Brickset enrichment for exitDate / availability
  const currentYear = new Date().getUTCFullYear();
  const years: number[] = [];
  for (let y = config.minYear; y <= currentYear + 1; y++) {
    years.push(y);
  }
  const brickset = await fetchBricksetMetadata(
    years,
    process.env.BRICKSET_API_KEY,
  );
  if (brickset.size > 0) {
    let enriched = 0;
    for (const set of sets) {
      const meta = brickset.get(set.setNum);
      if (!meta) continue;
      if (meta.exitDate) set.exitDate = meta.exitDate;
      enriched++;
    }
    console.log(`[catalog] Enriched ${enriched} sets with Brickset metadata.`);
  }

  saveCatalog({
    updatedAt: new Date().toISOString(),
    sets,
  });
  console.log("[catalog] Saved data/sets.json.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSyncCatalog().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
