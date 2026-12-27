import { evaluateAlerts, markAlertsSent } from "../alerts.ts";
import { readSmtpConfig, sendAlertEmail } from "../notify/email.ts";
import {
  loadAlertsSent,
  loadCatalog,
  loadConfig,
  loadHistory,
  loadPreferences,
  saveAlertsSent,
} from "../storage.ts";
import type { HistoryEntry } from "../types.ts";

export async function runNotify(): Promise<void> {
  const config = loadConfig();
  const preferences = loadPreferences();
  const catalog = loadCatalog();
  const alertsSent = loadAlertsSent();
  const todayIso = new Date().toISOString();

  const historyBySet = new Map<string, HistoryEntry[]>();
  for (const set of catalog.sets) {
    if (preferences.sets[set.setNum]) {
      historyBySet.set(set.setNum, loadHistory(set.setNum));
    }
  }

  const events = evaluateAlerts({
    sets: catalog.sets,
    preferences,
    config,
    historyBySet,
    alertsSent,
    todayIso,
  });

  if (events.length === 0) {
    console.log("[notify] No new alerts to send.");
    return;
  }

  console.log(`[notify] ${events.length} alert(s) triggered:`);
  for (const ev of events) {
    console.log(`  - [${ev.kind}] ${ev.setNum} ${ev.name}: ${ev.summary}`);
  }

  const smtp = readSmtpConfig();
  if (!smtp) {
    console.log(
      "[notify] SMTP secrets not configured (SMTP_HOST/SMTP_USER/SMTP_PASS/ALERT_EMAIL_TO) — skipping email delivery.",
    );
    return;
  }

  await sendAlertEmail(events, smtp);
  saveAlertsSent(markAlertsSent(alertsSent, events, todayIso));
  console.log(`[notify] Sent alert digest email to ${smtp.to}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runNotify().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
