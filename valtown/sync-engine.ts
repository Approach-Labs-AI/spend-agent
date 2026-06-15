// Spend Agent — Sync Engine (shared logic)
// Exported runSync used by app.ts (on-demand) and sync.ts (15min cron).
import { sqlite, ensureSchema, T } from './db.ts'
import { fixPem } from './lib.ts'
import { blob } from 'https://esm.town/v/std/blob'

export async function runSync(): Promise<{
  accounts: number
  inserted: number
  skipped: number
  errors: string[]
}> {
  await ensureSchema()

  const tokensRes = await sqlite.execute('SELECT id, access_token, institution FROM teller_tokens')
  if (tokensRes.rows.length === 0) {
    return { accounts: 0, inserted: 0, skipped: 0, errors: ['No Teller tokens linked'] }
  }

  // Sandbox mode doesn't use mTLS — only development/production need certs.
  const tellerEnv = Deno.env.get('TELLER_ENV') || 'sandbox'
  let client: Deno.HttpClient | undefined
  if (tellerEnv !== 'sandbox') {
    try {
      const certRaw = Deno.env.get('TELLER_CERT')
      const keyRaw = Deno.env.get('TELLER_KEY')
      if (!certRaw || !keyRaw)
        throw new Error(`Missing TELLER_CERT or TELLER_KEY (required when TELLER_ENV=${tellerEnv})`)
      client = Deno.createHttpClient({ cert: fixPem(certRaw), key: fixPem(keyRaw) })
    } catch (e: any) {
      return { accounts: 0, inserted: 0, skipped: 0, errors: [e.message] }
    }
  }

  const allAccounts: any[] = []
  const balances: Record<string, any> = {}
  const errors: string[] = []
  const seenAccountIds = new Set<string>()
  let txInserted = 0
  let txSkipped = 0

  const existingRes = await sqlite.execute(`SELECT id FROM ${T.tx} WHERE source = 'teller'`)
  const existingIds = new Set(existingRes.rows.map((r: any) => String(r[0])))

  for (const row of tokensRes.rows) {
    const accessToken = String(row[1])
    const institution = String(row[2])

    try {
      const accounts = await tellerFetch<any[]>('/accounts', accessToken, client)

      for (const acct of accounts) {
        if (seenAccountIds.has(acct.id)) continue
        seenAccountIds.add(acct.id)

        allAccounts.push({
          id: acct.id,
          name: acct.name,
          type: acct.type,
          subtype: acct.subtype,
          institution,
          status: acct.status,
        })

        try {
          const bal = await tellerFetch<any>(`/accounts/${acct.id}/balances`, accessToken, client)
          balances[acct.id] = {
            available: parseFloat(bal.available || '0'),
            ledger: parseFloat(bal.ledger || '0'),
          }
        } catch (e: any) {
          errors.push(`${institution}/${acct.name}/bal: ${e.message}`)
        }

        try {
          const txns = await tellerFetch<any[]>(
            `/accounts/${acct.id}/transactions`,
            accessToken,
            client
          )
          for (const tx of txns) {
            if (tx.status !== 'posted') {
              txSkipped++
              continue
            }
            if (existingIds.has(tx.id)) {
              txSkipped++
              continue
            }

            const amount = parseFloat(tx.amount || '0')
            const absAmount = Math.round(Math.abs(amount) * 100) / 100
            const isIncome = acct.type === 'credit' ? (amount < 0 ? 1 : 0) : amount > 0 ? 1 : 0

            try {
              await sqlite.execute({
                sql: `INSERT INTO ${T.tx} (id, source, source_id, date, description, amount, abs_amount, account_name, institution, is_income, status)
                      VALUES (?, 'teller', ?, ?, ?, ?, ?, ?, ?, ?, 'posted')`,
                args: [
                  tx.id,
                  tx.id,
                  tx.date,
                  tx.description,
                  amount,
                  absAmount,
                  acct.name,
                  institution,
                  isIncome,
                ],
              })
              txInserted++
            } catch {
              txSkipped++
            }
          }
        } catch (e: any) {
          errors.push(`${institution}/${acct.name}/txns: ${e.message}`)
        }
      }
    } catch (e: any) {
      errors.push(`${institution}: ${e.message}`)
    }
  }

  // Save snapshot blob
  let totalChecking = 0,
    totalSavings = 0,
    totalCredit = 0
  for (const a of allAccounts) {
    const b = balances[a.id]
    if (!b) continue
    if (a.type === 'depository' && a.subtype === 'checking') totalChecking += b.available
    else if (a.type === 'depository' && a.subtype === 'savings') totalSavings += b.available
    else if (a.type === 'credit') totalCredit += Math.abs(b.ledger)
  }

  await blob.setJSON('spend-agent-snapshot', {
    lastUpdated: new Date().toISOString(),
    accounts: allAccounts,
    balances,
    errors,
    summary: {
      totalChecking: Math.round(totalChecking * 100) / 100,
      totalSavings: Math.round(totalSavings * 100) / 100,
      totalCreditOwed: Math.round(totalCredit * 100) / 100,
    },
  })

  console.log(
    `Sync: ${allAccounts.length} accounts, ${txInserted} new txns, ${txSkipped} skipped, ${errors.length} errors`
  )
  return { accounts: allAccounts.length, inserted: txInserted, skipped: txSkipped, errors }
}

async function tellerFetch<T>(
  endpoint: string,
  accessToken: string,
  client?: Deno.HttpClient
): Promise<T> {
  // Sandbox mode hits api.teller.io without an mTLS client — only dev/prod
  // attach the cert-backed HttpClient.
  const init: any = {
    headers: {
      Authorization: `Basic ${btoa(accessToken + ':')}`,
      'Content-Type': 'application/json',
    },
  }
  if (client) init.client = client
  const res = await fetch(`https://api.teller.io${endpoint}`, init)
  if (!res.ok) throw new Error(`${endpoint}: ${res.status} ${await res.text()}`)
  return res.json() as Promise<T>
}
