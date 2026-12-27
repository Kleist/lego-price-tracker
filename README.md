# LEGO DK Price & Stock Tracker

Tracks LEGO sets (sorted largest-first), Danish shop prices (DKK), how many Danish shops have each set in stock over time, and official LEGO.com DK **Last Chance to Buy** status — running entirely on **GitHub Actions + GitHub Pages** with your preferences checked into Git.

## How it works

1. **Preferences in Git (`data/preferences.json`):** Rate sets as `"yes"`, `"maybe"`, or `"no"` (plus optional `maxPriceDkk` target and `note`). Update via PRs or direct edits.
2. **Daily GitHub Action (`.github/workflows/track.yml`):**
   - Downloads the full active LEGO catalog from Rebrickable's public CSV feed (sorted largest-first) and optionally enriches retirement dates from Brickset API v3.
   - Checks LEGO.com DK's **Last Chance to Buy** (`Udgår snart`) list.
   - Polls Danish prices and in-stock Danish shop counts (PriceRunner DK + Coolshop.dk) for all `yes`/`maybe` sets plus the largest unrated sets (skipping `no` sets).
   - Appends daily snapshots to `data/history/<setNum>.json` and commits them back to `main`.
   - Sends an **SMTP email digest** when a `yes` or `maybe` set hits Last Chance to Buy, drops to your target price / ≥15% off RRP, or drops to ≤3 Danish shops in stock.
3. **Read-only Dashboard (`.github/workflows/pages.yml`):** Automatically builds and publishes the static dashboard to GitHub Pages with interactive charts for **Lowest Danish Price (DKK) over time** and **Danish Shops In Stock over time**.

## Setup

### 1. Enable GitHub Pages
In your repository **Settings → Pages**, set **Source** to **GitHub Actions**.

### 2. Configure GitHub Secrets (for SMTP email alerts)
In **Settings → Secrets and variables → Actions**, add:

| Secret | Required | Description |
| --- | --- | --- |
| `SMTP_HOST` | For email | SMTP server hostname (e.g. `smtp.gmail.com`, `smtp.fastmail.com`) |
| `SMTP_PORT` | Optional | Defaults to `587` (`465` for SSL) |
| `SMTP_USER` | For email | SMTP username |
| `SMTP_PASS` | For email | SMTP password / app password |
| `ALERT_EMAIL_TO` | For email | Recipient email address |
| `ALERT_EMAIL_FROM` | Optional | Sender address (defaults to `SMTP_USER`) |
| `BRICKSET_API_KEY` | Optional | Free API key from [brickset.com](https://brickset.com/tools/webservices/requestkey) for retirement `exitDate` enrichment |

### 3. Rate sets in `data/preferences.json`

```json
{
  "sets": {
    "10316": { "interest": "yes", "maxPriceDkk": 3000, "note": "Rivendell" },
    "10307": { "interest": "maybe" },
    "31203": { "interest": "no" }
  }
}
```

## Local commands

```bash
pnpm install
pnpm sync:catalog   # refresh data/sets.json from Rebrickable
pnpm sync:prices    # poll LEGO DK + Danish shops and append data/history/*.json
pnpm notify         # evaluate alerts and send SMTP email if configured
pnpm dev:web        # preview dashboard locally
pnpm test           # run Vitest unit tests
pnpm typecheck      # TypeScript check
```
