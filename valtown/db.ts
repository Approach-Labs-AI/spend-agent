// Spend Agent — Database Schema & Helpers
//
// Uses the val-scoped SQLite database (`std/sqlite/main.ts`) — each val gets its
// own isolated database, so plain unprefixed table names are safe (no collision
// with other vals). The legacy account-global `std/sqlite` is shared across all
// vals and is intentionally NOT used here.
import sqlite from 'https://esm.town/v/std/sqlite/main.ts'
import { CAT_COLORS } from './lib.ts'

export { sqlite }

// Canonical table names — referenced by name from other modules so a future
// rename only touches this file.
export const T = {
  tx: 'transactions',
  summaries: 'monthly_summaries',
  config: 'config',
  tellerTokens: 'teller_tokens',
} as const

// ── Schema ──────────────────────────────────────────────────────
export async function ensureSchema() {
  await sqlite.batch([
    `CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_id TEXT,
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL,
      abs_amount REAL NOT NULL,
      account_name TEXT,
      institution TEXT,
      category TEXT,
      category_source TEXT,
      llm_confidence REAL,
      llm_reasoning TEXT,
      is_transfer INTEGER DEFAULT 0,
      is_income INTEGER DEFAULT 0,
      is_duplicate INTEGER DEFAULT 0,
      duplicate_of TEXT,
      status TEXT DEFAULT 'posted',
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS monthly_summaries (
      month TEXT PRIMARY KEY,
      total_income REAL,
      total_spend REAL,
      total_transfers REAL,
      net_cash_flow REAL,
      category_breakdown TEXT,
      tx_count INTEGER
    )`,
    `CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS teller_tokens (
      id TEXT PRIMARY KEY,
      access_token TEXT NOT NULL,
      enrollment_id TEXT,
      institution TEXT NOT NULL,
      linked_at TEXT DEFAULT (datetime('now'))
    )`,
  ])
}

// ── Config helpers ──────────────────────────────────────────────
export async function getConfig(key: string, fallback = ''): Promise<string> {
  const res = await sqlite.execute({
    sql: 'SELECT value FROM config WHERE key = ?',
    args: [key],
  })
  return res.rows.length > 0 ? String(res.rows[0][0] ?? fallback) : fallback
}

export async function setConfig(key: string, value: string) {
  await sqlite.execute({
    sql: 'INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)',
    args: [key, value],
  })
}

// ── Monthly summary recompute ───────────────────────────────────
export async function recomputeMonth(month: string) {
  const stats = await sqlite.execute({
    sql: `SELECT
      SUM(CASE WHEN is_income = 1 AND is_transfer = 0 THEN abs_amount ELSE 0 END),
      SUM(CASE WHEN is_income = 0 AND is_transfer = 0 AND is_duplicate = 0 THEN abs_amount ELSE 0 END),
      SUM(CASE WHEN is_transfer = 1 THEN abs_amount ELSE 0 END),
      COUNT(*)
    FROM transactions WHERE substr(date, 1, 7) = ?`,
    args: [month],
  })
  const r = stats.rows[0] as any[]
  const income = Number(r[0]) || 0
  const spend = Number(r[1]) || 0
  const transfers = Number(r[2]) || 0
  const txCount = Number(r[3]) || 0

  const catRes = await sqlite.execute({
    sql: `SELECT category, SUM(abs_amount) FROM transactions
          WHERE substr(date, 1, 7) = ? AND is_income = 0 AND is_transfer = 0 AND is_duplicate = 0
          GROUP BY category ORDER BY SUM(abs_amount) DESC`,
    args: [month],
  })
  const cats: Record<string, number> = {}
  for (const cr of catRes.rows)
    cats[String(cr[0] || 'Other')] = Math.round(Number(cr[1]) * 100) / 100

  await sqlite.execute({
    sql: `INSERT OR REPLACE INTO monthly_summaries (month, total_income, total_spend, total_transfers, net_cash_flow, category_breakdown, tx_count)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      month,
      Math.round(income * 100) / 100,
      Math.round(spend * 100) / 100,
      Math.round(transfers * 100) / 100,
      Math.round((income - spend) * 100) / 100,
      JSON.stringify(cats),
      txCount,
    ],
  })
}

// ── Default system prompt ───────────────────────────────────────
export const DEFAULT_SYSTEM_PROMPT = `You are a personal finance categorizer. Classify each transaction into exactly one category.

Categories are enforced by schema — focus on rules for ambiguous cases:

Rules:
- Venmo/Zelle payments TO someone are the actual spend category, not "Transfers"
- Venmo/Zelle payments FROM someone are income or reimbursements
- Credit card payments and bank transfers between own accounts are "Transfers"
- Recurring charges (Netflix, Spotify, gym) are "Subscriptions"
- Restaurant and food delivery (DoorDash, UberEats, Grubhub) are "Food"
- Uber/Lyft rides are "Transportation"
- Amazon purchases are "Shopping" unless clearly groceries

Income/credit classification:
- PAYROLL, direct deposits from employers → "Salary"
- Venmo/Zelle payments FROM someone for rent → "Housing"
- Reimbursements: use the category of what was reimbursed (e.g., trip reimbursement → "Travel", utility reimbursement → "Bills")
- Tax refunds (IRS, state) → "Income"
- Credit card statement credits, hotel credits, rewards → use underlying category (travel credit → "Travel", entertainment credit → "Entertainment")
- PayPal/Cash App transfers to yourself → "Transfers"
- Family gifts via Zelle/Venmo → "Gifts"
- Other misc income → "Income"`

// ── Categories ──────────────────────────────────────────────────
export const DEFAULT_CATEGORIES = [
  'Housing',
  'Food',
  'Transportation',
  'Shopping',
  'Entertainment',
  'Health',
  'Subscriptions',
  'Bills',
  'Travel',
  'Investments',
  'Transfers',
  'Salary',
  'Income',
  'Gifts',
  'Other',
] as const

// Keep CATEGORIES as alias for backward compat
export const CATEGORIES = DEFAULT_CATEGORIES

export type Category = (typeof DEFAULT_CATEGORIES)[number]

// Get user-customized categories (falls back to defaults)
export async function getCategories(): Promise<string[]> {
  const stored = await getConfig('categories', '')
  if (stored) {
    try {
      return JSON.parse(stored) as string[]
    } catch {}
  }
  return [...DEFAULT_CATEGORIES]
}

export async function setCategories(cats: string[]) {
  // Always ensure "Other" exists as fallback
  if (!cats.includes('Other')) cats.push('Other')
  await setConfig('categories', JSON.stringify(cats))
}

// Read user-set category colors (overlays CAT_COLORS defaults).
export async function getCategoryColors(): Promise<Record<string, string>> {
  const raw = await getConfig('category_colors', '')
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, string>
  } catch {
    return {}
  }
}

export async function setCategoryColors(colors: Record<string, string>) {
  await setConfig('category_colors', JSON.stringify(colors))
}

// Merge user-saved colors into the in-process CAT_COLORS map. Called once per
// request so the dashboard and Settings UI both see the current palette.
export async function loadCategoryColors(): Promise<void> {
  const userColors = await getCategoryColors()
  for (const [name, hex] of Object.entries(userColors)) {
    if (hex) CAT_COLORS[name] = hex
  }
}

export type CategoryRow = { original: string; current: string; color?: string }

export type SaveCategoriesResult = {
  added: string[]
  renamed: { from: string; to: string; count: number }[]
  removed: string[]
  unclassifiedCount: number
  saved: string[]
  colors: Record<string, string>
}

export async function saveCategoriesAndCleanup(rows: CategoryRow[]): Promise<SaveCategoriesResult> {
  // Normalize each row, dedupe by current name (case-sensitive), drop empty
  const seen = new Set<string>()
  const clean: CategoryRow[] = []
  for (const r of rows || []) {
    const current = (r?.current || '').trim()
    if (!current || seen.has(current)) continue
    seen.add(current)
    clean.push({
      original: (r?.original || '').trim(),
      current,
      color: r?.color,
    })
  }

  const oldCats = await getCategories()
  const oldColors = await getCategoryColors()
  const newNames = new Set(clean.map((r) => r.current))

  // Anything in old that doesn't appear as anyone's "original" is REMOVED.
  // (Rename rows have original=oldName so the oldName isn't considered removed.)
  const claimedOriginals = new Set(clean.map((r) => r.original).filter(Boolean))
  const removed = oldCats.filter(
    (c) => c !== 'Other' && !newNames.has(c) && !claimedOriginals.has(c)
  )

  const added: string[] = []
  const renamed: { from: string; to: string; count: number }[] = []
  const newColors: Record<string, string> = {}

  for (const row of clean) {
    if (row.color) newColors[row.current] = row.color
    if (!row.original) {
      // Brand-new category
      if (!oldCats.includes(row.current)) added.push(row.current)
      continue
    }
    if (row.original === row.current) continue // kept as-is
    // Rename: update transactions to the new name
    const countRes = await sqlite.execute({
      sql: 'SELECT COUNT(*) FROM transactions WHERE category = ?',
      args: [row.original],
    })
    const count = Number((countRes.rows[0] as any[])[0]) || 0
    if (count > 0) {
      await sqlite.execute({
        sql: 'UPDATE transactions SET category = ? WHERE category = ?',
        args: [row.current, row.original],
      })
    }
    renamed.push({ from: row.original, to: row.current, count })
  }

  // Unclassify transactions tied to removed categories
  let unclassifiedCount = 0
  for (const cat of removed) {
    const countRes = await sqlite.execute({
      sql: 'SELECT COUNT(*) FROM transactions WHERE category = ?',
      args: [cat],
    })
    const n = Number((countRes.rows[0] as any[])[0]) || 0
    if (n === 0) continue
    await sqlite.execute({
      sql: `UPDATE transactions
            SET category = NULL, category_source = NULL,
                llm_confidence = NULL, llm_reasoning = NULL
            WHERE category = ?`,
      args: [cat],
    })
    unclassifiedCount += n
  }

  // Persist new categories list (current names)
  await setCategories(clean.map((r) => r.current))

  // Persist new colors (drop entries for removed categories, propagate renames)
  const finalColors: Record<string, string> = {}
  for (const r of clean) {
    const c = newColors[r.current] || oldColors[r.original] || oldColors[r.current]
    if (c) finalColors[r.current] = c
  }
  await setCategoryColors(finalColors)
  // Reflect into the in-process map so subsequent renders see it
  for (const [name, hex] of Object.entries(finalColors)) CAT_COLORS[name] = hex
  for (const cat of removed) delete CAT_COLORS[cat]

  const saved = await getCategories()
  return {
    added,
    renamed,
    removed,
    unclassifiedCount,
    saved,
    colors: finalColors,
  }
}

// ── Demo seed data (template only) ──────────────────────────────
//
// Inserts ~36 realistic transactions across the last 3 calendar months so a
// remixer sees a populated dashboard on first load. No-op if the table already
// has rows. Dates are computed from `now` so the demo always looks fresh.
//
// Most rows are pre-classified (`category_source = 'seed'`); a few are left
// unclassified so the "Review & Classify" banner appears and the remixer can
// experience the LLM classification flow on first visit.

type SeedRow = {
  monthOffset: number // 0 = current month, 1 = last, 2 = two ago
  day: number
  description: string
  amount: number // negative = spend, positive = credit
  account: string
  institution: string
  category: string | null // null leaves it for the classifier
  isIncome?: 0 | 1
}

const SEED_ROWS: SeedRow[] = [
  // Current month
  {
    monthOffset: 0,
    day: 1,
    description: 'PAYROLL DIRECT DEPOSIT — ACME CORP',
    amount: 5800.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Salary',
    isIncome: 1,
  },
  {
    monthOffset: 0,
    day: 1,
    description: 'RENT — 123 MAIN ST APARTMENTS',
    amount: -2400.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Housing',
  },
  {
    monthOffset: 0,
    day: 2,
    description: 'NETFLIX.COM',
    amount: -15.49,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Subscriptions',
  },
  {
    monthOffset: 0,
    day: 3,
    description: 'WHOLE FOODS MARKET',
    amount: -87.43,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 0,
    day: 4,
    description: 'UBER TRIP',
    amount: -18.2,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Transportation',
  },
  {
    monthOffset: 0,
    day: 5,
    description: 'DOORDASH',
    amount: -34.5,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 0,
    day: 6,
    description: 'SPOTIFY USA',
    amount: -10.99,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Subscriptions',
  },
  {
    monthOffset: 0,
    day: 7,
    description: 'AMAZON.COM',
    amount: -42.18,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Shopping',
  },
  {
    monthOffset: 0,
    day: 8,
    description: 'SHELL GAS STATION',
    amount: -52.3,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Transportation',
  },
  {
    monthOffset: 0,
    day: 9,
    description: "TRADER JOE'S",
    amount: -64.12,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 0,
    day: 10,
    description: 'AMC THEATER',
    amount: -28.5,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: null,
  },
  {
    monthOffset: 0,
    day: 11,
    description: 'VENMO PAYMENT — REIMBURSEMENT FROM SAM',
    amount: 45.0,
    account: 'Venmo',
    institution: 'Venmo',
    category: null,
    isIncome: 1,
  },

  // Last month
  {
    monthOffset: 1,
    day: 1,
    description: 'PAYROLL DIRECT DEPOSIT — ACME CORP',
    amount: 5800.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Salary',
    isIncome: 1,
  },
  {
    monthOffset: 1,
    day: 1,
    description: 'RENT — 123 MAIN ST APARTMENTS',
    amount: -2400.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Housing',
  },
  {
    monthOffset: 1,
    day: 2,
    description: 'NETFLIX.COM',
    amount: -15.49,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Subscriptions',
  },
  {
    monthOffset: 1,
    day: 3,
    description: 'WHOLE FOODS MARKET',
    amount: -112.88,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 1,
    day: 5,
    description: 'UBER EATS',
    amount: -28.45,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 1,
    day: 7,
    description: 'AMAZON.COM',
    amount: -156.22,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Shopping',
  },
  {
    monthOffset: 1,
    day: 8,
    description: 'SPOTIFY USA',
    amount: -10.99,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Subscriptions',
  },
  {
    monthOffset: 1,
    day: 10,
    description: 'CVS PHARMACY',
    amount: -18.34,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Health',
  },
  {
    monthOffset: 1,
    day: 12,
    description: 'DELTA AIRLINES',
    amount: -342.5,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Travel',
  },
  {
    monthOffset: 1,
    day: 14,
    description: 'HILTON HOTEL',
    amount: -218.0,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Travel',
  },
  {
    monthOffset: 1,
    day: 16,
    description: "TRADER JOE'S",
    amount: -71.9,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 1,
    day: 18,
    description: 'VENMO TO MOM — GIFT',
    amount: -100.0,
    account: 'Venmo',
    institution: 'Venmo',
    category: 'Gifts',
  },
  {
    monthOffset: 1,
    day: 20,
    description: 'SHELL GAS STATION',
    amount: -48.75,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Transportation',
  },
  {
    monthOffset: 1,
    day: 22,
    description: 'COMCAST INTERNET',
    amount: -89.99,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Bills',
  },
  {
    monthOffset: 1,
    day: 25,
    description: 'VANGUARD INVEST',
    amount: -500.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Investments',
  },
  {
    monthOffset: 1,
    day: 28,
    description: 'CHIPOTLE',
    amount: -14.2,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },

  // Two months ago
  {
    monthOffset: 2,
    day: 1,
    description: 'PAYROLL DIRECT DEPOSIT — ACME CORP',
    amount: 5800.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Salary',
    isIncome: 1,
  },
  {
    monthOffset: 2,
    day: 1,
    description: 'RENT — 123 MAIN ST APARTMENTS',
    amount: -2400.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Housing',
  },
  {
    monthOffset: 2,
    day: 2,
    description: 'NETFLIX.COM',
    amount: -15.49,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Subscriptions',
  },
  {
    monthOffset: 2,
    day: 4,
    description: 'WHOLE FOODS MARKET',
    amount: -98.22,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 2,
    day: 6,
    description: 'LYFT',
    amount: -22.4,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Transportation',
  },
  {
    monthOffset: 2,
    day: 8,
    description: 'SPOTIFY USA',
    amount: -10.99,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Subscriptions',
  },
  {
    monthOffset: 2,
    day: 10,
    description: 'AMAZON.COM',
    amount: -78.15,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Shopping',
  },
  {
    monthOffset: 2,
    day: 12,
    description: "TRADER JOE'S",
    amount: -55.3,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 2,
    day: 15,
    description: 'VENMO FROM ALEX — DINNER REIMBURSEMENT',
    amount: 32.5,
    account: 'Venmo',
    institution: 'Venmo',
    category: 'Food',
    isIncome: 1,
  },
  {
    monthOffset: 2,
    day: 18,
    description: 'EQUINOX MEMBERSHIP',
    amount: -185.0,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: null,
  },
  {
    monthOffset: 2,
    day: 20,
    description: 'PG&E ELECTRIC',
    amount: -94.2,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Bills',
  },
  {
    monthOffset: 2,
    day: 22,
    description: 'STARBUCKS',
    amount: -6.75,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: 'Food',
  },
  {
    monthOffset: 2,
    day: 25,
    description: 'VANGUARD INVEST',
    amount: -500.0,
    account: 'Chase Checking',
    institution: 'Chase',
    category: 'Investments',
  },
  {
    monthOffset: 2,
    day: 27,
    description: 'TARGET',
    amount: -67.88,
    account: 'Chase Sapphire',
    institution: 'Chase',
    category: null,
  },
]

function monthString(offset: number): string {
  const now = new Date()
  const d = new Date(now.getFullYear(), now.getMonth() - offset, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

// Realistic merchant pool for the "Simulate 10 transactions" demo button.
// Category is left NULL so simulated rows flow through the normal AI
// classification loop (the button triggers /classify right after).
const SIM_MERCHANTS: { desc: string; min: number; max: number; income?: boolean }[] = [
  { desc: 'WHOLEFDS MKT #10234', min: 28, max: 142 },
  { desc: 'TRADER JOES #455', min: 22, max: 88 },
  { desc: 'STARBUCKS STORE 07731', min: 4, max: 17 },
  { desc: 'CHIPOTLE 1845', min: 11, max: 29 },
  { desc: 'UBER *TRIP', min: 8, max: 41 },
  { desc: 'LYFT *RIDE WED 8PM', min: 7, max: 38 },
  { desc: 'SHELL OIL 57442109', min: 32, max: 74 },
  { desc: 'AMAZON.COM*RT4U91PB3', min: 14, max: 156 },
  { desc: 'NETFLIX.COM', min: 15, max: 23 },
  { desc: 'SPOTIFY USA', min: 11, max: 11 },
  { desc: 'DELTA AIR 0062371882', min: 184, max: 612 },
  { desc: 'BLUE BOTTLE COFFEE', min: 5, max: 19 },
  { desc: 'CVS/PHARMACY #8821', min: 9, max: 67 },
  { desc: 'EQUINOX FITNESS', min: 215, max: 215 },
  { desc: 'PG&E WEB ONLINE', min: 48, max: 132 },
  { desc: 'DOORDASH*SWEETGREEN', min: 18, max: 44 },
  { desc: 'APPLE.COM/BILL', min: 3, max: 29 },
  { desc: 'PAYROLL DIRECT DEP', min: 3200, max: 3200, income: true },
]

// Insert 10 realistic, unclassified transactions spread over the last 28 days.
// Reuses an existing linked account name if present. Returns count inserted.
export async function insertSimulatedTransactions(): Promise<number> {
  await ensureSchema()
  const acctRes = await sqlite.execute(
    `SELECT account_name, institution FROM ${T.tx} WHERE account_name IS NOT NULL AND account_name != '' ORDER BY date DESC LIMIT 1`
  )
  const acctName = String((acctRes.rows[0]?.[0] as any) || 'Everyday Checking')
  const institution = String((acctRes.rows[0]?.[1] as any) || 'Simulated Bank')

  const pool = [...SIM_MERCHANTS].sort(() => Math.random() - 0.5).slice(0, 10)
  const affected = new Set<string>()
  let inserted = 0
  for (let i = 0; i < pool.length; i++) {
    const m = pool[i]
    const amt = Math.round((m.min + Math.random() * (m.max - m.min)) * 100) / 100
    const d = new Date()
    d.setDate(d.getDate() - Math.floor(Math.random() * 28))
    const date = d.toISOString().slice(0, 10)
    const isIncome = m.income ? 1 : 0
    const amount = isIncome ? amt : -amt
    await sqlite.execute({
      sql: `INSERT INTO ${T.tx} (id, source, source_id, date, description, amount, abs_amount, account_name, institution, is_income, status)
            VALUES (?, 'simulated', ?, ?, ?, ?, ?, ?, ?, ?, 'posted')`,
      args: [
        crypto.randomUUID(),
        `sim-${Date.now()}-${i}`,
        date,
        m.desc,
        amount,
        amt,
        acctName,
        institution,
        isIncome,
      ],
    })
    inserted++
    affected.add(date.slice(0, 7))
  }
  for (const month of affected) await recomputeMonth(month)
  return inserted
}

export async function seedDemoData() {
  // One-time cleanup: drop legacy demo teller tokens that earlier template
  // versions auto-seeded. Real Teller-Connect tokens are untouched.
  await sqlite.execute({
    sql: `DELETE FROM ${T.tellerTokens} WHERE id LIKE 'demo_seed_%'`,
    args: [],
  })

  const existing = await sqlite.execute({
    sql: `SELECT COUNT(*) FROM ${T.tx}`,
    args: [],
  })
  const count = Number((existing.rows[0] as any[])[0]) || 0
  if (count > 0) return

  let i = 0
  for (const row of SEED_ROWS) {
    const month = monthString(row.monthOffset)
    const date = `${month}-${String(row.day).padStart(2, '0')}`
    const id = `seed_${++i}_${date}`
    await sqlite.execute({
      sql: `INSERT INTO ${T.tx} (id, source, date, description, amount, abs_amount, account_name, institution, category, category_source, is_income, is_transfer, status) VALUES (?, 'seed', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'posted')`,
      args: [
        id,
        date,
        row.description,
        row.amount,
        Math.abs(row.amount),
        row.account,
        row.institution,
        row.category,
        row.category ? 'seed' : null,
        row.isIncome ?? 0,
      ],
    })
  }

  for (let m = 0; m < 3; m++) await recomputeMonth(monthString(m))
}
