// Spend Agent — Classification Engine (shared logic)
// Exported functions used by app.ts (on-demand) and classify.ts (daily cron).
import {
  sqlite,
  ensureSchema,
  getConfig,
  DEFAULT_SYSTEM_PROMPT,
  CATEGORIES,
  getCategories,
  recomputeMonth,
  T,
} from './db.ts'
// No SDK import — we call the Anthropic Messages API via raw fetch (same as the
// Ask handler) so nothing heavy is pulled into the val's cold-start path.

// ── Shared tool-use classification helper ───────────────────────
type RawTx = {
  id: string
  date: string
  description: string
  amount: number
  abs_amount: number
  account_name: string
  institution: string
  is_income: number
}

type ClassifyResult = {
  id: string
  category: string
  confidence: number
  reasoning: string
}

async function classifyBatch(
  apiKey: string,
  batch: RawTx[],
  cats: string[],
  systemPrompt: string
): Promise<{ results: ClassifyResult[]; error?: string }> {
  const txLines = batch
    .map(
      (tx, idx) =>
        `${idx + 1}. [${tx.id}] ${tx.date} | ${tx.description} | $${tx.abs_amount} | ${tx.account_name} (${tx.institution}) | ${tx.is_income ? 'CREDIT/INCOME' : 'DEBIT/SPEND'}`
    )
    .join('\n')

  const tool: any = {
    name: 'classify_transactions',
    description: 'Classify a batch of financial transactions into categories',
    input_schema: {
      type: 'object' as const,
      properties: {
        classifications: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Transaction ID' },
              category: { type: 'string', enum: cats, description: 'Exactly one valid category' },
              confidence: { type: 'number', description: 'Confidence 0-1' },
              reasoning: { type: 'string', description: 'Brief reasoning' },
            },
            required: ['id', 'category', 'confidence', 'reasoning'],
          },
        },
      },
      required: ['classifications'],
    },
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 8192,
      system: systemPrompt,
      tools: [tool],
      tool_choice: { type: 'tool', name: 'classify_transactions' },
      messages: [
        {
          role: 'user',
          content: `Classify these ${batch.length} transactions.

IMPORTANT: For CREDIT/INCOME transactions, classify by underlying purpose — do NOT default to "Income":
- Payroll / direct deposits from employers → "Salary"
- Rent payments from roommate (Venmo/Zelle with "rent" in description) → "Housing"
- Travel credits, hotel refunds → "Travel"
- Entertainment credits → "Entertainment"
- Uber/Lyft refunds → "Transportation"
- Utility/wifi reimbursements → "Bills"
- Self-transfers (Cash App to yourself, PayPal transfer) → "Transfers"
- Zelle/Venmo from friends or family (not for rent/bills) → "Gifts"
- Only use "Income" for truly miscellaneous income (tax refunds, unknown deposits)

Transactions:
${txLines}`,
        },
      ],
    }),
  })

  if (!res.ok) {
    return { results: [], error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` }
  }
  const data = await res.json()
  const toolBlock = (data.content || []).find((b: any) => b.type === 'tool_use')
  if (!toolBlock) {
    return { results: [], error: 'No tool_use block in response' }
  }
  const input = toolBlock.input as { classifications: ClassifyResult[] }
  return { results: input.classifications }
}

export async function runClassification(
  reclassifyAll = false
): Promise<{ classified: number; skipped: number; deduped: number; errors: string[] }> {
  await ensureSchema()
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey)
    return { classified: 0, skipped: 0, deduped: 0, errors: ['Missing ANTHROPIC_API_KEY'] }

  const errors: string[] = []
  const deduped = await runDedup()

  const sql = reclassifyAll
    ? `SELECT id, date, description, amount, abs_amount, account_name, institution, is_income FROM ${T.tx} WHERE category_source != 'user' AND is_duplicate = 0 ORDER BY date DESC`
    : `SELECT id, date, description, amount, abs_amount, account_name, institution, is_income FROM ${T.tx} WHERE category IS NULL AND is_duplicate = 0 ORDER BY date DESC`

  const txRes = await sqlite.execute(sql)
  const uncategorized = txRes.rows.map((r: any) => ({
    id: String(r[0]),
    date: String(r[1]),
    description: String(r[2]),
    amount: Number(r[3]),
    abs_amount: Number(r[4]),
    account_name: String(r[5] || ''),
    institution: String(r[6] || ''),
    is_income: Number(r[7]),
  }))

  if (uncategorized.length === 0) {
    console.log(`Classification: 0 to classify, ${deduped} deduped`)
    return { classified: 0, skipped: 0, deduped, errors }
  }

  const systemPrompt = await getConfig('system_prompt', DEFAULT_SYSTEM_PROMPT)
  const cats = await getCategories()
  let classified = 0
  let skipped = 0
  const batchSize = 50
  const affectedMonths = new Set<string>()

  for (let i = 0; i < uncategorized.length; i += batchSize) {
    const batch = uncategorized.slice(i, i + batchSize)

    try {
      const { results, error: batchError } = await classifyBatch(apiKey, batch, cats, systemPrompt)
      if (batchError) {
        errors.push(`Batch ${i}: ${batchError}`)
        skipped += batch.length
        continue
      }

      for (const r of results) {
        const cat = r.category
        const isTransfer = cat === 'Transfers' || cat === 'Investments' ? 1 : 0
        const tx = batch.find((t) => t.id === r.id)
        const isIncome = cat === 'Income' ? 1 : (tx?.is_income ?? 0)
        try {
          await sqlite.execute({
            sql: `UPDATE ${T.tx} SET category = ?, category_source = 'llm', llm_confidence = ?, llm_reasoning = ?, is_transfer = ?, is_income = ? WHERE id = ? AND (category_source != 'user' OR category_source IS NULL)`,
            args: [cat, r.confidence, r.reasoning, isTransfer, isIncome, r.id],
          })
          classified++
          if (tx) affectedMonths.add(tx.date.slice(0, 7))
        } catch {
          skipped++
        }
      }
    } catch (e: any) {
      errors.push(`Batch ${i}: ${e.message}`)
      skipped += batch.length
    }
  }

  for (const month of affectedMonths) await recomputeMonth(month)
  console.log(
    `Classification: ${classified} classified, ${skipped} skipped, ${deduped} deduped, ${errors.length} errors`
  )
  return { classified, skipped, deduped, errors }
}

export type PreviewResult = {
  id: string
  date: string
  description: string
  abs_amount: number
  account_name: string
  institution: string
  is_income: number
  category: string
  confidence: number
  reasoning: string
}

export async function previewClassification(
  customPrompt?: string
): Promise<{ results: PreviewResult[]; errors: string[] }> {
  await ensureSchema()
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return { results: [], errors: ['Missing ANTHROPIC_API_KEY'] }

  const txRes = await sqlite.execute(
    `SELECT id, date, description, amount, abs_amount, account_name, institution, is_income FROM ${T.tx} WHERE category IS NULL AND is_duplicate = 0 ORDER BY date DESC`
  )
  const uncategorized = txRes.rows.map((r: any) => ({
    id: String(r[0]),
    date: String(r[1]),
    description: String(r[2]),
    amount: Number(r[3]),
    abs_amount: Number(r[4]),
    account_name: String(r[5] || ''),
    institution: String(r[6] || ''),
    is_income: Number(r[7]),
  }))

  if (uncategorized.length === 0) return { results: [], errors: [] }

  const systemPrompt = customPrompt || (await getConfig('system_prompt', DEFAULT_SYSTEM_PROMPT))
  const cats = await getCategories()
  const allResults: PreviewResult[] = []
  const errors: string[] = []
  const batchSize = 50

  for (let i = 0; i < uncategorized.length; i += batchSize) {
    const batch = uncategorized.slice(i, i + batchSize)

    try {
      const { results, error: batchError } = await classifyBatch(apiKey, batch, cats, systemPrompt)
      if (batchError) {
        errors.push(`Batch ${i}: ${batchError}`)
        continue
      }

      for (const r of results) {
        const tx = batch.find((t) => t.id === r.id)
        if (!tx) continue
        allResults.push({
          ...tx,
          category: r.category,
          confidence: r.confidence,
          reasoning: r.reasoning,
        })
      }
    } catch (e: any) {
      errors.push(`Batch ${i}: ${e.message}`)
    }
  }

  return { results: allResults, errors }
}

export async function applyClassification(
  results: PreviewResult[]
): Promise<{ applied: number; errors: string[] }> {
  await ensureSchema()
  const cats = await getCategories()
  let applied = 0
  const errors: string[] = []
  const affectedMonths = new Set<string>()

  for (const r of results) {
    const cat = cats.includes(r.category) ? r.category : 'Other'
    const isTransfer = cat === 'Transfers' || cat === 'Investments' ? 1 : 0
    const isIncome = cat === 'Income' ? 1 : r.is_income
    try {
      await sqlite.execute({
        sql: `UPDATE ${T.tx} SET category = ?, category_source = 'llm', llm_confidence = ?, llm_reasoning = ?, is_transfer = ?, is_income = ? WHERE id = ? AND (category_source != 'user' OR category_source IS NULL)`,
        args: [cat, r.confidence, r.reasoning, isTransfer, isIncome, r.id],
      })
      applied++
      affectedMonths.add(r.date.slice(0, 7))
    } catch (e: any) {
      errors.push(`${r.id}: ${e.message}`)
    }
  }

  for (const month of affectedMonths) await recomputeMonth(month)
  return { applied, errors }
}

async function runDedup(): Promise<number> {
  const res = await sqlite.execute(`
    SELECT a.id, b.id, a.description, b.description, a.institution, b.institution
    FROM ${T.tx} a
    JOIN ${T.tx} b ON a.abs_amount = b.abs_amount
      AND ABS(julianday(a.date) - julianday(b.date)) <= 2
      AND a.id < b.id AND a.institution != b.institution
    WHERE a.is_duplicate = 0 AND b.is_duplicate = 0 AND a.abs_amount > 50
  `)

  let deduped = 0
  for (const row of res.rows) {
    const idA = String(row[0]),
      idB = String(row[1])
    const descA = String(row[2]).toUpperCase(),
      descB = String(row[3]).toUpperCase()
    const genericPatterns = ['VENMO PAYMENT', 'ZELLE PAYMENT', 'PAYPAL']
    const aIsGeneric = genericPatterns.some((p) => descA.includes(p))
    const bIsGeneric = genericPatterns.some((p) => descB.includes(p))

    if (aIsGeneric && !bIsGeneric) {
      await sqlite.execute({
        sql: `UPDATE ${T.tx} SET is_duplicate = 1, duplicate_of = ?, is_transfer = 1, category = 'Transfers', category_source = 'dedup' WHERE id = ?`,
        args: [idB, idA],
      })
      deduped++
    } else if (bIsGeneric && !aIsGeneric) {
      await sqlite.execute({
        sql: `UPDATE ${T.tx} SET is_duplicate = 1, duplicate_of = ?, is_transfer = 1, category = 'Transfers', category_source = 'dedup' WHERE id = ?`,
        args: [idA, idB],
      })
      deduped++
    }
  }
  return deduped
}
