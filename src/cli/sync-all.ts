import { runNotify } from "./notify.ts";
import { runSyncCatalog } from "./sync-catalog.ts";
import { runSyncPrices } from "./sync-prices.ts";

async function main(): Promise<void> {
  await runSyncCatalog();
  await runSyncPrices();
  await runNotify();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
