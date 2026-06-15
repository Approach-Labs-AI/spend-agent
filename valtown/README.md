# Spend Agent

Personal burn tracker. Connect your bank via [Teller](https://teller.io) (a developer-friendly bank API — free for personal use, supports Chase, BofA, Amex, and most major US banks) or upload CSVs, get AI-powered categorization, and see where your money goes.

> **Template note** — first time you open the dashboard, it'll be pre-populated with ~40 demo transactions across 3 months so you can see what it looks like without setting anything up. Connect a bank or upload your own CSV to replace them, or hit **Reset to Demo** in Settings any time to start over from the showcased state. Tables use the `sat_` prefix (**s**pend **a**gent **t**emplate + underscore) so the template's data stays isolated from any other personal burn-tracker val you may run on the same Val Town account.

## How It Works

![Architecture](https://kevinsuh--8ac5067e5aab11f1bb3cee650bb23af1.web.val.run/diagram.png?v=8)

The template handles the boring part — syncing transactions from banks + Venmo and classifying them with AI. Once your data lands as structured rows, **you build** whatever you want on top.

**The feedback loop is the key insight**: more data + prompt refinement = better classification over time.

## Two App Templates Included

The template ships with two views so you can poke around immediately on day one:

- **Overview page** — Monthly burn at a glance. Stacked bar chart color-coded by category over 12 months. Click any month to drill down to individual transactions with AI reasoning.
- **Ask Agent chat UI** — A chat interface for natural-language questions over your structured data: _"what did I spend on travel last quarter?"_, _"am I on track for my savings goal?"_, _"which subscriptions haven't I used in 3 months?"_

## From There: Structured Data You Can Remix

The two dashboards are a starting point. From there, the clean classified transaction table is yours to remix into whatever personal finance workflow you want. Some directions worth exploring:

- **Find & cancel subscriptions** — "Show me all my recurring subscriptions. Which ones haven't I used in 3 months? Help me cancel them by next billing cycle."
- **Budget guardrails with alerts** — Set up a cron that texts you when a category (restaurants, golf, shopping) exceeds your monthly budget. Proactive, not reactive.
- **Spending trends & accountability** — "How much do I spend on food per day on average? How do I trend that down?" Have the agent check in weekly and keep you honest.
- **Smart digest emails** — Weekly or monthly email: "You spent $X this month, up 15% from last month. Top 3 categories that grew: ..." (Val Town free tier sends emails to yourself via `std/email`)
- **Custom automations** — Val Town crons + Claude + your categorized data = any workflow you can imagine. Budget forecasting, tax prep summaries, spending comparisons across months.

## Setup (5 minutes)

1. **Remix this project** on Val Town.
2. **Set `TELLER_APP_ID`** (Settings > Environment Variables). Get one from [teller.io](https://teller.io) — needed to connect a real or sandbox bank. See [Teller setup](#teller-setup) at the bottom for the full walkthrough.
3. **Set `ANTHROPIC_API_KEY`** (Settings > Environment Variables). Get a key from [anthropic.com](https://anthropic.com) — needed for AI classification + the Ask tab.
4. **Open the dashboard.** It's already pre-populated with ~40 demo transactions so you can see what the app looks like before connecting anything real.
5. Click **Connect Bank** in Settings and link an account. Or upload a CSV (Chase, Amex, Venmo).
6. Hit **Preview Classification** on the dashboard banner to categorize transactions with AI.

## Categories

The template ships with these defaults:

> Housing, Food, Transportation, Shopping, Entertainment, Health, Subscriptions, Bills, Travel, Investments, Transfers, Salary, Income, Gifts, Other

These feed directly into the AI classifier's allowed set (tool-use enum) so the model can't invent categories. Edit them on the **Settings page → Categories** card:

- **Add** a new category — type a name and save.
- **Rename** in place by editing the input.
- **Remove** any category except `Other` (the universal fallback).

Removing a category sends every transaction classified to it back to **unclassified** so you can re-review and re-classify them from the dashboard banner.

You can also bias the classifier with natural-language rules in the **Classification Prompt** card:

```
- DoorDash and UberEats are Food, not Transportation
- Recurring charges like Netflix are Subscriptions
- Venmo payments TO someone are actual spend, not Transfers
```

Hit "Re-classify All" after updating the prompt. Manual category overrides on individual transactions are preserved.

## Data Sources

| Source               | Provider | Cost                      | Best For                |
| -------------------- | -------- | ------------------------- | ----------------------- |
| Banks & credit cards | Teller   | Free (up to 100 accounts) | Chase, BofA, Amex, etc. |
| CSV upload           | Built-in | Free                      | Any bank, manual import |

All sources flow into the same transaction table. Connect N Teller accounts — they all normalize and classify together.

## Classification Engine

**AI classification** — Claude Haiku batch-classifies uncategorized transactions using Anthropic tool use with JSON schema enforcement. The `category` field is constrained to an `enum` — no hallucinated categories possible.

**Interactive flow:**

1. Click "Review & Classify" banner — drawer opens with unclassified transactions
2. Review/edit the classification prompt — click "Preview Classification"
3. Review results with color-coded category pills + confidence scores
4. Edit prompt inline and "Retry" or "Approve All" to commit

**Manual overrides** — Click any transaction to re-categorize. Manual changes stick permanently and are never re-classified.

## Files

| File                 | Type             | Purpose                                                      |
| -------------------- | ---------------- | ------------------------------------------------------------ |
| `app.ts`             | http             | Dashboard, settings, API routes                              |
| `db.ts`              | script           | SQLite schema, config helpers, default categories, demo seed |
| `lib.ts`             | script           | Formatting, HTML shell, category colors, Settings JS helpers |
| `classify-engine.ts` | script           | LLM classification engine (tool use with JSON schema)        |
| `classify-ui.ts`     | script           | Classification drawer UI                                     |
| `classify.ts`        | interval (daily) | Thin cron wrapper — calls `runClassification()`              |
| `sync-engine.ts`     | script           | Teller mTLS sync logic                                       |
| `sync.ts`            | interval (15min) | Thin cron wrapper — calls `runSync()`                        |

## Teller setup

This template ships with the **author's own Teller App ID baked in as a default** (`app_pr4h9kg679tq045oi0000`) so the Connect Bank button works the moment you remix. **You must replace it with your own** before sharing the val publicly or using it seriously — App IDs are public identifiers tied to a developer account, and sandbox transactions made under someone else's App ID show up in their Teller dashboard.

**Steps:**

1. Sign up at [teller.io](https://teller.io) (free, no credit card, ~30 seconds).
2. From your Teller dashboard, copy your **Application ID** (format: `app_xxxxxxxxxxxxx` — this is a public string, not a secret).
3. On your remixed val, add it as an env var: `TELLER_APP_ID = app_yourIdHere`. It overrides the baked-in default automatically (`lib.ts:11`).
4. Refresh the Settings page — the Connect Bank button now uses your App ID.

**Teller environment modes:**

| `TELLER_ENV`        | Certs required?                    | Real bank data? | When to use                                                             |
| ------------------- | ---------------------------------- | --------------- | ----------------------------------------------------------------------- |
| `sandbox` (default) | No                                 | No              | Default — fake test institutions, sandbox credentials shown in Settings |
| `development`       | Yes (`TELLER_CERT` + `TELLER_KEY`) | Limited         | Teller's dev tier — small set of real institutions, no PCI scope        |
| `production`        | Yes (`TELLER_CERT` + `TELLER_KEY`) | Yes             | Live bank connections — requires Teller paid plan                       |

For sandbox, **no mTLS certs are needed.** When you click "Connect Bank" with `TELLER_ENV=sandbox`, Teller Connect opens with a list of fake institutions. Use the test credentials shown in the "View sandbox test credentials" accordion on the Settings page:

- Username: `username` (or `otp` / `challenge` for MFA flows)
- Password: `<set DASHBOARD_PASSWORD>`
- OTP code: `0000` (if username = `otp`)
- Challenge answer: `blue` (if username = `challenge`)

For **production**, click "View production setup (real banks)" on the Settings page — Teller's dashboard issues your mTLS certificate + private key after you apply for production access (free up to 100 accounts, requires ID verification). Paste both PEMs into `TELLER_CERT` and `TELLER_KEY` env vars and set `TELLER_ENV=production`.

See the [Teller sandbox docs](https://teller.io/docs/guides/sandbox) and [production docs](https://teller.io/docs/guides/production) for full details.

## Cost

- **Teller**: Free (up to 100 accounts)
- **Claude Haiku**: ~$0.01/day for ~100 transactions
- **Val Town**: Free tier works for personal use
