// Spend Agent — Lean burn tracker
// Home: stacked bar chart + burn number + category breakdown (expandable)
// Settings: connect bank + classification prompt + CSV upload
import {
  sqlite,
  ensureSchema,
  getConfig,
  setConfig,
  DEFAULT_SYSTEM_PROMPT,
  getCategories,
  saveCategoriesAndCleanup,
  loadCategoryColors,
  recomputeMonth,
  seedDemoData,
  insertSimulatedTransactions,
  T,
} from './db.ts'
import { runClassification, previewClassification, applyClassification } from './classify-engine.ts'
import { classifyDrawerHtml } from './classify-ui.ts'
import { runSync } from './sync-engine.ts'
import { blob } from 'https://esm.town/v/std/blob'
import {
  fmt,
  escHtml,
  CAT_COLORS,
  pageShell,
  TELLER_APP_ID,
  CATEGORIES_JS,
  CATEGORY_MODAL_HTML,
} from './lib.ts'

export default async function (req: Request): Promise<Response> {
  await ensureSchema()
  await seedDemoData()
  await loadCategoryColors()
  const url = new URL(req.url)
  const path = url.pathname

  if (path === '/sync' && req.method === 'POST') return handleSync()
  if (path === '/classify' && req.method === 'POST') return handleClassify(false)
  if (path === '/reclassify' && req.method === 'POST') return handleClassify(true)
  if (path === '/save-token' && req.method === 'POST') return handleSaveToken(req)
  if (path === '/update-category' && req.method === 'POST') return handleUpdateCategory(req)
  if (path === '/save-prompt' && req.method === 'POST') return handleSavePrompt(req)
  if (path === '/save-categories' && req.method === 'POST') return handleSaveCategories(req)
  if (path === '/upload-csv' && req.method === 'POST') return handleCsvUpload(req)
  if (path === '/category-count') return handleCategoryCount(url)
  if (path === '/simulate-transactions' && req.method === 'POST')
    return handleSimulateTransactions()

  if (path === '/preview-classify' && req.method === 'POST') return handlePreviewClassify(req)
  if (path === '/approve-classify' && req.method === 'POST') return handleApproveClassify(req)
  if (path === '/add-rule' && req.method === 'POST') return handleAddRule(req)
  if (path === '/ask' && req.method === 'POST') return handleAsk(req)
  if (path === '/diagram.png') {
    const png = await blob.get('spend-agent-diagram')
    return new Response(png.body, {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' },
    })
  }
  if (path === '/ask') return html(await askPage())
  if (path === '/settings') return html(await settingsPage())
  return html(await burnPage(url))
}

function html(body: string): Response {
  return new Response(body, { headers: { 'Content-Type': 'text/html' } })
}

async function handleSimulateTransactions(): Promise<Response> {
  try {
    const inserted = await insertSimulatedTransactions()
    return Response.json({ inserted })
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 })
  }
}

async function handleCategoryCount(url: URL): Promise<Response> {
  const name = url.searchParams.get('name') || ''
  if (!name) return Response.json({ count: 0 })
  const res = await sqlite.execute({
    sql: `SELECT COUNT(*) as cnt FROM ${T.tx} WHERE category = ?`,
    args: [name],
  })
  const count = Number((res.rows[0] as any)[0]) || 0
  return Response.json({ count })
}

// ── Burn Page (Home) ────────────────────────────────────────────
async function burnPage(url: URL): Promise<string> {
  const now = new Date()
  const monthParam = url.searchParams.get('month') || ''
  const curMonth =
    monthParam || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`

  // Check setup state for empty-state
  const hasCert = !!Deno.env.get('TELLER_CERT')
  const tokensRes = await sqlite.execute('SELECT COUNT(*) FROM teller_tokens')
  const hasAccounts = Number(tokensRes.rows[0]?.[0]) > 0
  const txCountRes = await sqlite.execute('SELECT COUNT(*) FROM transactions')
  const txTotal = Number(txCountRes.rows[0]?.[0]) || 0

  if (txTotal === 0) {
    const steps = []
    if (!TELLER_APP_ID) {
      steps.push(`<div class="card" style="text-align:center;padding:40px 20px">
        <h3 style="font-size:16px;margin-bottom:8px">Get started</h3>
        <p class="muted" style="font-size:13px;max-width:400px;margin:0 auto 12px">Upload a CSV below, or connect a bank by setting <code>TELLER_APP_ID</code> in your <a href="https://www.val.town/settings/environment-variables" target="_blank" style="color:#3b82f6">env vars</a>. Sandbox works without certificates — add <code>TELLER_CERT</code> + <code>TELLER_KEY</code> for real banks.</p>
      </div>`)
    } else if (!hasAccounts) {
      steps.push(`<div class="card" style="text-align:center;padding:40px 20px">
        <h3 style="font-size:16px;margin-bottom:8px">Connect your bank</h3>
        <p class="muted" style="font-size:13px;margin-bottom:16px">Link a checking or credit card account to start tracking.</p>
        <a href="/settings" class="btn btn-primary">Go to Settings</a>
      </div>`)
    } else {
      steps.push(`<div class="card" style="text-align:center;padding:40px 20px">
        <h3 style="font-size:16px;margin-bottom:8px">Syncing transactions...</h3>
        <p class="muted" style="font-size:13px">Your bank is connected. Transactions will appear after the next sync.</p>
        <button class="btn btn-primary" onclick="syncNow()" id="sync-btn" style="margin-top:12px">Sync Now</button>
      </div>`)
    }
    steps.push(`<div class="card" style="text-align:center;padding:20px">
      <p class="muted" style="font-size:13px;margin-bottom:12px">Or upload a CSV export from your credit card or Venmo</p>
      <a href="/settings" class="btn btn-secondary" style="font-size:12px">Upload CSV</a>
    </div>`)
    const scripts = `<script>
      async function syncNow() {
        const btn = document.getElementById('sync-btn');
        btn.textContent = 'Syncing...'; btn.disabled = true;
        try {
          const res = await fetch('/sync', { method: 'POST' });
          const data = await res.json();
          if (data.inserted > 0) { btn.textContent = data.inserted + ' transactions synced!'; setTimeout(() => location.reload(), 1000); }
          else { btn.textContent = 'No new transactions'; btn.disabled = false; }
        } catch(e) { btn.textContent = 'Error'; btn.disabled = false; }
      }
    </script>`
    return pageShell('Burn', '/', steps.join(''), scripts)
  }

  // ── Stacked bar chart data: per-month per-category ──
  const stackRes = await sqlite.execute(
    `SELECT substr(date,1,7) AS m, COALESCE(category, 'Unclassified') AS cat, SUM(abs_amount) AS spend
     FROM transactions
     WHERE is_income = 0 AND is_transfer = 0 AND is_duplicate = 0
     GROUP BY m, cat
     ORDER BY m DESC`
  )

  // Build per-month structure
  const monthMap: Record<
    string,
    { month: string; total: number; cats: { cat: string; spend: number }[] }
  > = {}
  for (const r of stackRes.rows) {
    const m = String(r[0])
    const cat = String(r[1])
    const spend = Number(r[2])
    if (!monthMap[m]) monthMap[m] = { month: m, total: 0, cats: [] }
    monthMap[m].total += spend
    monthMap[m].cats.push({ cat, spend })
  }

  const allMonths = Object.values(monthMap)
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-12)
  const maxSpend = Math.max(...allMonths.map((m) => m.total), 1)

  // Per-month income for net chart
  const incomeStackRes = await sqlite.execute(
    `SELECT substr(date,1,7) AS m, SUM(abs_amount) AS inc
     FROM transactions
     WHERE is_income = 1 AND is_transfer = 0 AND is_duplicate = 0
     GROUP BY m ORDER BY m DESC`
  )
  const monthIncomeMap: Record<string, number> = {}
  for (const r of incomeStackRes.rows) {
    monthIncomeMap[String(r[0])] = Number(r[1])
  }

  // Current month spend
  const curData = allMonths.find((m) => m.month === curMonth)
  const monthSpend = curData?.total || 0

  // Unclassified count
  const uncRes = await sqlite.execute({
    sql: 'SELECT COUNT(*) FROM transactions WHERE category IS NULL AND is_duplicate = 0 AND substr(date,1,7) = ?',
    args: [curMonth],
  })
  const uncCount = Number(uncRes.rows[0]?.[0]) || 0

  // Category breakdown for current month
  const cats = await getCategories()
  const catRes = await sqlite.execute({
    sql: `SELECT category, SUM(abs_amount) as total, COUNT(*) as cnt
          FROM transactions WHERE substr(date,1,7) = ? AND is_income = 0 AND is_transfer = 0 AND is_duplicate = 0
          GROUP BY category ORDER BY SUM(abs_amount) DESC`,
    args: [curMonth],
  })

  // Income total for current month
  const incRes = await sqlite.execute({
    sql: `SELECT SUM(abs_amount) FROM transactions
          WHERE substr(date,1,7) = ? AND is_income = 1 AND is_transfer = 0 AND is_duplicate = 0`,
    args: [curMonth],
  })
  const monthIncome = Number(incRes.rows[0]?.[0]) || 0
  const netCashFlow = monthIncome - monthSpend

  // All transactions for this month
  const txRes = await sqlite.execute({
    sql: `SELECT id, date, description, abs_amount, category, category_source, llm_confidence, llm_reasoning, is_income, is_transfer, account_name, institution
          FROM transactions WHERE substr(date,1,7) = ? AND is_duplicate = 0
          ORDER BY date DESC, abs_amount DESC`,
    args: [curMonth],
  })

  // Group by category + collect income transactions
  const txByCategory: Record<string, any[]> = {}
  const incomeTxs: any[] = []
  for (const r of txRes.rows) {
    const cat = r[4] ? String(r[4]) : 'Unclassified'
    const isIncome = Number(r[8])
    const isTransfer = Number(r[9])
    const txObj = {
      id: String(r[0]),
      date: String(r[1]),
      desc: String(r[2]),
      amount: Number(r[3]),
      category: r[4] ? String(r[4]) : null,
      source: r[5] ? String(r[5]) : null,
      confidence: r[6] != null ? Number(r[6]) : null,
      reasoning: r[7] ? String(r[7]) : null,
      account: String(r[10] || ''),
      institution: String(r[11] || ''),
    }
    if (isTransfer) continue
    if (isIncome) {
      incomeTxs.push(txObj)
    } else {
      if (!txByCategory[cat]) txByCategory[cat] = []
      txByCategory[cat].push(txObj)
    }
  }

  // ── Stacked bar chart HTML ──
  // Collect global category totals for legend (top 7)
  const globalCatTotals: Record<string, number> = {}
  for (const m of allMonths) {
    for (const c of m.cats) {
      globalCatTotals[c.cat] = (globalCatTotals[c.cat] || 0) + c.spend
    }
  }
  const legendCats = Object.entries(globalCatTotals)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([cat]) => cat)

  const barChart = allMonths
    .map((m) => {
      const totalH = Math.max(Math.round((m.total / maxSpend) * 120), 2)
      const active = m.month === curMonth
      const label = new Date(m.month + '-15').toLocaleDateString('en-US', {
        month: 'short',
      })
      const shortYear = m.month.slice(2, 4)

      // Consolidate small categories (<4% of month) into "Other" for cleaner bars
      const threshold = m.total * 0.04
      const bigCats: { cat: string; spend: number }[] = []
      let smallSum = 0
      for (const c of m.cats) {
        if (c.spend >= threshold) bigCats.push(c)
        else smallSum += c.spend
      }
      if (smallSum > 0) bigCats.push({ cat: 'Other', spend: smallSum })
      bigCats.sort((a, b) => a.spend - b.spend)

      const segments = bigCats
        .map((c) => {
          const segH = Math.max(Math.round((c.spend / m.total) * totalH), 2)
          const color = CAT_COLORS[c.cat] || '#6b7280'
          return `<div class="seg" style="height:${segH}px;background:${color}" title="${escHtml(c.cat)}: $${Math.round(c.spend).toLocaleString()}"></div>`
        })
        .join('')

      return `<div class="chart-bar-group" onclick="location.search='month=${m.month}'" style="cursor:pointer">
      <div class="chart-val mono">${m.total >= 1000 ? '$' + (m.total / 1000).toFixed(1) + 'k' : '$' + Math.round(m.total)}</div>
      <div class="chart-bar${active ? ' active' : ''}" style="height:${totalH}px">${segments}</div>
      <div class="chart-label${active ? ' active' : ''}">${label}<br><span style="font-size:9px">'${shortYear}</span></div>
    </div>`
    })
    .join('')

  const legend = legendCats
    .map((cat) => {
      const color = CAT_COLORS[cat] || '#6b7280'
      return `<span class="chart-legend-item"><span class="chart-legend-dot" style="background:${color}"></span>${cat}</span>`
    })
    .join('')

  // ── Net income bar chart ──
  const netMonths = allMonths.map((m) => {
    const inc = monthIncomeMap[m.month] || 0
    const net = inc - m.total
    return { month: m.month, spend: m.total, income: inc, net }
  })
  const maxNetAbs = Math.max(...netMonths.map((m) => Math.abs(m.net)), 1)

  const netBarChart = netMonths
    .map((m) => {
      const active = m.month === curMonth
      const label = new Date(m.month + '-15').toLocaleDateString('en-US', { month: 'short' })
      const shortYear = m.month.slice(2, 4)
      const barH = Math.max(Math.round((Math.abs(m.net) / maxNetAbs) * 100), 2)
      const color = m.net >= 0 ? '#22c55e' : '#ef4444'
      const sign = m.net >= 0 ? '+' : '-'
      const valStr =
        Math.abs(m.net) >= 1000
          ? `${sign}$${(Math.abs(m.net) / 1000).toFixed(1)}k`
          : `${sign}$${Math.round(Math.abs(m.net))}`

      return `<div class="chart-bar-group" onclick="location.search='month=${m.month}'" style="cursor:pointer">
      <div class="chart-val mono" style="color:${color}">${valStr}</div>
      <div class="chart-bar${active ? ' active' : ''}" style="height:${barH}px">
        <div class="seg" style="height:${barH}px;background:${color};border-radius:3px"></div>
      </div>
      <div class="chart-label${active ? ' active' : ''}">${label}<br><span style="font-size:9px">'${shortYear}</span></div>
    </div>`
    })
    .join('')

  const netLegend = `<span class="chart-legend-item"><span class="chart-legend-dot" style="background:#22c55e"></span>Positive</span>
    <span class="chart-legend-item"><span class="chart-legend-dot" style="background:#ef4444"></span>Negative</span>`

  // Category accordion
  const catRows = catRes.rows
    .map((r: any) => {
      const cat = String(r[0] || 'Unclassified')
      const total = Number(r[1])
      const count = Number(r[2])
      const color = CAT_COLORS[cat] || '#6b7280'
      const pctVal = monthSpend > 0 ? Math.round((total / monthSpend) * 100) : 0
      const barW = monthSpend > 0 ? Math.round((total / monthSpend) * 100) : 0
      const slug = cat.toLowerCase().replace(/[^a-z]/g, '')

      const txs = txByCategory[cat] || []
      const txRowsHtml = txs
        .map((tx) => {
          const dateLabel = new Date(tx.date + 'T12:00:00').toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
          })
          const confBadge =
            tx.confidence != null && tx.confidence < 0.7
              ? '<span style="color:#f59e0b;font-size:9px;margin-left:4px">LOW</span>'
              : ''
          const catOptions = cats
            .map(
              (c: string) =>
                `<option value="${c}" ${c === tx.category ? 'selected' : ''}>${c}</option>`
            )
            .join('')

          return `<div class="tx-item" onclick="toggleDetail(event,'d-${tx.id}')">
        <div class="tx-summary">
          <span class="tx-date">${dateLabel}</span>
          <span class="tx-desc">${escHtml(tx.desc.slice(0, 40))}</span>
          <span class="tx-amt mono">-${fmt(tx.amount)}</span>
        </div>
        <div class="tx-detail" id="d-${tx.id}">
          <div class="tx-full-desc">${escHtml(tx.desc)}</div>
          <div class="tx-meta">
            <span>${escHtml(tx.account)}${tx.institution ? ' · ' + escHtml(tx.institution) : ''}</span>
            ${tx.reasoning ? `<span class="tx-reasoning">${escHtml(tx.reasoning)}</span>` : ''}
            <div class="tx-actions">
              <select onchange="updateCat('${tx.id}',this.value);event.stopPropagation()" onclick="event.stopPropagation()" style="background:#0a0d12;border:1px solid #1e2330;color:#e8ecf2;border-radius:6px;padding:3px 8px;font-size:11px;cursor:pointer">
                <option value="">—</option>${catOptions}
              </select>${confBadge}
            </div>
          </div>
        </div>
      </div>`
        })
        .join('')

      return `<div class="cat-group">
      <div class="cat-header" onclick="toggleCat('cat-${slug}')">
        <div class="cat-left">
          <span class="cat-dot" style="background:${color}"></span>
          <span class="cat-name">${escHtml(cat)}</span>
          <span class="cat-count">${count}</span>
        </div>
        <div class="cat-right">
          <div class="cat-bar-bg"><div class="cat-bar-fill" style="width:${barW}%;background:${color}"></div></div>
          <span class="cat-total mono">${fmt(total)}</span>
          <span class="cat-pct">${pctVal}%</span>
          <span class="cat-chevron" id="chev-cat-${slug}">&#9654;</span>
        </div>
      </div>
      <div class="cat-txs" id="cat-${slug}">${txRowsHtml}</div>
    </div>`
    })
    .join('')

  // Collect unclassified transactions for drawer
  const uncTxs = (txByCategory['Unclassified'] || []).map((tx: any) => ({
    id: tx.id,
    date: tx.date,
    description: tx.desc,
    abs_amount: tx.amount,
    account_name: tx.account,
    institution: tx.institution,
  }))
  const currentPrompt = await getConfig('system_prompt', DEFAULT_SYSTEM_PROMPT)
  const drawerUi = classifyDrawerHtml(uncCount, uncTxs, currentPrompt)
  const uncBanner = drawerUi.banner

  const monthLabel = new Date(curMonth + '-15').toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  })

  // Group income by category
  const incomeByCategory: Record<string, { txs: any[]; total: number }> = {}
  for (const tx of incomeTxs) {
    const cat = tx.category || 'Income'
    if (!incomeByCategory[cat]) incomeByCategory[cat] = { txs: [], total: 0 }
    incomeByCategory[cat].txs.push(tx)
    incomeByCategory[cat].total += tx.amount
  }
  // ── Budget view: merged spend + income per category ──
  const spendByCategory: Record<string, number> = {}
  for (const r of catRes.rows) {
    spendByCategory[String(r[0] || 'Unclassified')] = Number(r[1])
  }
  const allBudgetCats = new Set([...Object.keys(spendByCategory), ...Object.keys(incomeByCategory)])
  const budgetRows = [...allBudgetCats]
    .map((cat) => {
      const spend = spendByCategory[cat] || 0
      const income = incomeByCategory[cat]?.total || 0
      const net = income - spend
      const spendTxs = txByCategory[cat] || []
      const incTxs = incomeByCategory[cat]?.txs || []
      return { cat, spend, income, net, spendTxs, incTxs, totalActivity: spend + income }
    })
    .sort((a, b) => b.totalActivity - a.totalActivity)

  const budgetCatRows = budgetRows
    .map((row) => {
      const color = CAT_COLORS[row.cat] || '#6b7280'
      const slug = 'bgt-' + row.cat.toLowerCase().replace(/[^a-z]/g, '')
      const netColor = row.net >= 0 ? '#22c55e' : '#ef4444'
      const netSign = row.net >= 0 ? '+' : '-'
      const txCount = row.spendTxs.length + row.incTxs.length
      // Sub-labels showing spend and income breakdown
      const parts: string[] = []
      if (row.spend > 0) parts.push(`<span style="color:#ef4444">-${fmt(row.spend)}</span>`)
      if (row.income > 0) parts.push(`<span style="color:#22c55e">+${fmt(row.income)}</span>`)
      const breakdown =
        parts.length === 2
          ? `<span class="muted" style="font-size:10px;margin-left:4px">(${parts.join(' ')})</span>`
          : ''

      // Mix spend + income transactions sorted by date
      const allTxs = [
        ...row.spendTxs.map((tx: any) => ({ ...tx, _type: 'spend' })),
        ...row.incTxs.map((tx: any) => ({ ...tx, _type: 'income' })),
      ].sort((a: any, b: any) => b.date.localeCompare(a.date))

      const txRowsHtml = allTxs
        .map((tx: any) => {
          const dateLabel = new Date(tx.date + 'T12:00:00').toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
          })
          const amtColor = tx._type === 'income' ? '#22c55e' : '#ef4444'
          const amtSign = tx._type === 'income' ? '+' : '-'
          const catOptions = cats
            .map(
              (c: string) =>
                `<option value="${c}" ${c === tx.category ? 'selected' : ''}>${c}</option>`
            )
            .join('')
          return `<div class="tx-item" onclick="toggleDetail(event,'d-${tx.id}')">
            <div class="tx-summary">
              <span class="tx-date">${dateLabel}</span>
              <span class="tx-desc">${escHtml(tx.desc.slice(0, 40))}</span>
              <span class="tx-amt mono" style="color:${amtColor}">${amtSign}${fmt(tx.amount)}</span>
            </div>
            <div class="tx-detail" id="d-${tx.id}">
              <div class="tx-full-desc">${escHtml(tx.desc)}</div>
              <div class="tx-meta">
                <span>${escHtml(tx.account)}${tx.institution ? ' · ' + escHtml(tx.institution) : ''}</span>
                ${tx.reasoning ? `<span class="tx-reasoning">${escHtml(tx.reasoning)}</span>` : ''}
                <div class="tx-actions">
                  <select onchange="updateCat('${tx.id}',this.value);event.stopPropagation()" onclick="event.stopPropagation()" style="background:#0a0d12;border:1px solid #1e2330;color:#e8ecf2;border-radius:6px;padding:3px 8px;font-size:11px;cursor:pointer">
                    <option value="">—</option>${catOptions}
                  </select>
                </div>
              </div>
            </div>
          </div>`
        })
        .join('')

      return `<div class="cat-group">
        <div class="cat-header" onclick="toggleCat('cat-${slug}')">
          <div class="cat-left">
            <span class="cat-dot" style="background:${color}"></span>
            <span class="cat-name">${escHtml(row.cat)}</span>
            <span class="cat-count">${txCount}</span>
          </div>
          <div class="cat-right">
            <span class="cat-total mono" style="color:${netColor}">${netSign}${fmt(Math.abs(row.net))}</span>
            ${breakdown}
            <span class="cat-chevron" id="chev-cat-${slug}">&#9654;</span>
          </div>
        </div>
        <div class="cat-txs" id="cat-${slug}">${txRowsHtml}</div>
      </div>`
    })
    .join('')

  const body = `
    ${uncBanner}
    <div id="chart-spend" class="card" style="padding:16px 12px 12px">
      <div class="chart-container">${barChart}</div>
      <div class="chart-legend">${legend}</div>
    </div>
    <div id="chart-net" class="card" style="padding:16px 12px 12px;display:none">
      <div class="chart-container">${netBarChart}</div>
      <div class="chart-legend">${netLegend}</div>
    </div>
    <div style="margin:20px 4px 12px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <span class="muted" style="font-size:12px">${monthLabel}</span>
        <div style="display:flex;gap:2px;background:#0a0d12;border:1px solid #1e2330;border-radius:8px;padding:2px">
          <button id="tab-spend" onclick="setView('spend')" style="padding:4px 12px;border-radius:6px;border:none;font-size:11px;font-weight:500;cursor:pointer;transition:all .15s">Spend</button>
          <button id="tab-net" onclick="setView('net')" style="padding:4px 12px;border-radius:6px;border:none;font-size:11px;font-weight:500;cursor:pointer;transition:all .15s">Net Income</button>
        </div>
      </div>
      <div id="stats-spend" class="card" style="padding:16px 20px;margin-bottom:0">
        <div style="display:flex;align-items:center;justify-content:center">
          <div>
            <div class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px;text-align:center">Total Spend</div>
            <span class="mono" style="font-size:26px;font-weight:700;color:#ef4444">${fmt(monthSpend)}</span>
          </div>
        </div>
      </div>
      <div id="stats-net" class="card" style="padding:16px 20px;margin-bottom:0;display:none">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div>
            <div class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">Income</div>
            <span class="mono" style="font-size:22px;font-weight:600;color:#22c55e">${monthIncome > 0 ? '+' : ''}${fmt(monthIncome)}</span>
          </div>
          <div style="color:#2d3548;font-size:22px;font-weight:300">−</div>
          <div>
            <div class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">Spend</div>
            <span class="mono" style="font-size:22px;font-weight:600;color:#ef4444">${fmt(monthSpend)}</span>
          </div>
          <div style="color:#2d3548;font-size:22px;font-weight:300">=</div>
          <div>
            <div class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">Net</div>
            <span class="mono" style="font-size:22px;font-weight:700;color:${netCashFlow >= 0 ? '#22c55e' : '#ef4444'}">${netCashFlow >= 0 ? '+' : '-'}${fmt(Math.abs(netCashFlow))}</span>
          </div>
        </div>
      </div>
    </div>
    <div id="view-spend" class="card" style="padding:12px">${catRows || '<div class="muted" style="text-align:center;padding:16px">No spending this month</div>'}</div>
    <div id="view-net" class="card" style="padding:12px;display:none">${budgetCatRows || '<div class="muted" style="text-align:center;padding:16px">No transactions this month</div>'}</div>
    ${drawerUi.drawer}`

  const scripts = `<script>
    function setView(view) {
      var pairs = [
        ['view-spend', 'view-net'],
        ['chart-spend', 'chart-net'],
        ['stats-spend', 'stats-net'],
      ];
      pairs.forEach(function(p) {
        var a = document.getElementById(p[0]);
        var b = document.getElementById(p[1]);
        if (view === 'net') { a.style.display = 'none'; b.style.display = 'block'; }
        else { a.style.display = 'block'; b.style.display = 'none'; }
      });
      var tabS = document.getElementById('tab-spend');
      var tabN = document.getElementById('tab-net');
      if (view === 'net') {
        tabN.style.background = '#1e2330'; tabN.style.color = '#e8ecf2';
        tabS.style.background = 'transparent'; tabS.style.color = '#6b7280';
      } else {
        tabS.style.background = '#1e2330'; tabS.style.color = '#e8ecf2';
        tabN.style.background = 'transparent'; tabN.style.color = '#6b7280';
      }
      sessionStorage.setItem('sa-view', view);
    }
    setView(sessionStorage.getItem('sa-view') || 'spend');
    function toggleCat(id) {
      const el = document.getElementById(id);
      const chev = document.getElementById('chev-' + id);
      if (el.style.display === 'block') {
        el.style.display = 'none';
        chev.style.transform = 'rotate(0deg)';
      } else {
        el.style.display = 'block';
        chev.style.transform = 'rotate(90deg)';
      }
    }
    function toggleDetail(e, id) {
      if (e.target.tagName === 'SELECT' || e.target.tagName === 'OPTION') return;
      const el = document.getElementById(id);
      el.style.display = el.style.display === 'block' ? 'none' : 'block';
    }
    async function updateCat(id, cat) {
      await fetch('/update-category', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({id, category: cat}) });
      setTimeout(() => location.reload(), 500);
    }
    ${drawerUi.scripts}
  </script>`

  return pageShell('Burn', '/', body, scripts)
}

// ── Ask Page (Agent Q&A) ────────────────────────────────────────
async function askPage(): Promise<string> {
  const suggestions = [
    "Where's my money going this month?",
    'How does this month compare to last?',
    'Any new subscriptions I should know about?',
    "What's my biggest spending spike?",
    'Am I spending more on food than usual?',
    'What can I cut to save $500/month?',
  ]

  const chips = suggestions
    .map(
      (s) => `<button class="ask-chip" onclick="sendChip(this.textContent)">${escHtml(s)}</button>`
    )
    .join('')

  const body = `
    <div class="chat-wrapper">
      <div id="chat-messages" class="chat-messages">
        <div id="chat-welcome" class="chat-welcome">
          <div class="chat-welcome-icon">$</div>
          <h3 style="font-size:16px;font-weight:600;margin-bottom:4px">Ask about your spending</h3>
          <p class="muted" style="font-size:12px;margin-bottom:24px">AI-powered insights from your real transaction data</p>
          <div class="chat-chips">${chips}</div>
        </div>
      </div>
      <div class="chat-input-wrap">
        <div class="chat-input-box" id="chat-input-box" style="flex-direction:column;gap:0">
          <div id="image-preview" style="display:none;flex-wrap:wrap;gap:6px;width:100%;padding-bottom:8px"></div>
          <div style="display:flex;gap:8px;align-items:flex-end;width:100%">
            <button type="button" onclick="document.getElementById('img-input').click()" style="background:none;border:none;cursor:pointer;padding:2px;flex-shrink:0;opacity:0.5;display:flex;align-items:center" onmouseover="this.style.opacity='1'" onmouseout="this.style.opacity='0.5'"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></button>
            <input type="file" id="img-input" accept="image/*" multiple style="display:none">
            <textarea id="chat-input" rows="1" placeholder="Ask anything about your spending..." onkeydown="handleKey(event)"></textarea>
            <button class="chat-send-btn" id="chat-send" onclick="sendMessage()">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
            </button>
          </div>
        </div>
      </div>
    </div>`

  const scripts = `<script>
    var msgArea = document.getElementById('chat-messages');
    var welcomeEl = document.getElementById('chat-welcome');
    var input = document.getElementById('chat-input');
    var sendBtn = document.getElementById('chat-send');

    input.addEventListener('input', function() {
      this.style.height = 'auto';
      this.style.height = Math.min(this.scrollHeight, 120) + 'px';
    });

    function handleKey(e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    }

    function sendChip(text) { input.value = text; sendMessage(); }

    // Image handling
    var pendingImages = [];
    var imgInput = document.getElementById('img-input');
    var inputBox = document.getElementById('chat-input-box');

    imgInput.addEventListener('change', function() {
      for (var i = 0; i < this.files.length; i++) addImageFile(this.files[i]);
      this.value = '';
    });

    input.addEventListener('paste', function(e) {
      var items = (e.clipboardData || {}).items || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          e.preventDefault();
          addImageFile(items[i].getAsFile());
          return;
        }
      }
    });

    inputBox.addEventListener('dragover', function(e) { e.preventDefault(); this.style.borderColor='#3b82f6'; });
    inputBox.addEventListener('dragleave', function() { this.style.borderColor='#1e2330'; });
    inputBox.addEventListener('drop', function(e) {
      e.preventDefault(); this.style.borderColor='#1e2330';
      for (var i = 0; i < e.dataTransfer.files.length; i++) {
        if (e.dataTransfer.files[i].type.startsWith('image/')) addImageFile(e.dataTransfer.files[i]);
      }
    });

    function addImageFile(file) {
      if (file.size > 5 * 1024 * 1024) return;
      var reader = new FileReader();
      reader.onload = function(ev) { pendingImages.push(ev.target.result); renderPreviews(); };
      reader.readAsDataURL(file);
    }

    function removeImage(idx) { pendingImages.splice(idx, 1); renderPreviews(); }

    function renderPreviews() {
      var el = document.getElementById('image-preview');
      if (!pendingImages.length) { el.style.display='none'; el.innerHTML=''; return; }
      el.style.display='flex';
      el.innerHTML = pendingImages.map(function(src, i) {
        return '<div style="position:relative;display:inline-block"><img src="'+src+'" style="height:64px;border-radius:6px;border:1px solid #2d3548"><button onclick="removeImage('+i+')" style="position:absolute;top:-6px;right:-6px;width:18px;height:18px;border-radius:50%;background:#ef4444;border:none;color:white;font-size:11px;cursor:pointer;line-height:18px">×</button></div>';
      }).join('');
    }

    function md(src) {
      if (!src) return '';
      var s = src.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      s = s.replace(/\\*\\*(.+?)\\*\\*/g, '<strong>$1</strong>');
      var lines = s.split('\\n');
      var out = [], inList = null;
      function cl() { if(inList){out.push(inList==='ul'?'</ul>':'</ol>');inList=null;} }
      for (var i = 0; i < lines.length; i++) {
        var t = lines[i].trim();
        if (/^#{1,3} /.test(t)) {
          cl(); var m = t.match(/^(#{1,3}) /); var lv = m[1].length;
          out.push('<h'+lv+'>'+t.slice(lv+1)+'</h'+lv+'>');
          continue;
        }
        if (/^---+$/.test(t)) { cl(); out.push('<hr>'); continue; }
        if (/^[-*] /.test(t)) {
          if(inList!=='ul'){cl();out.push('<ul>');inList='ul';}
          out.push('<li>'+t.replace(/^[-*] /,'')+'</li>');
          continue;
        }
        if (/^\\d+\\. /.test(t)) {
          if(inList!=='ol'){cl();out.push('<ol>');inList='ol';}
          out.push('<li>'+t.replace(/^\\d+\\. /,'')+'</li>');
          continue;
        }
        if (t === '') { cl(); continue; }
        cl();
        out.push('<p>'+t+'</p>');
      }
      cl();
      return out.join('');
    }

    function addUserMsg(text, images) {
      if (welcomeEl) welcomeEl.style.display = 'none';
      var div = document.createElement('div');
      div.className = 'chat-msg chat-user-msg';
      var h = '<div class="chat-user-bubble">';
      if (images && images.length) {
        h += '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:'+(text?'8':'0')+'px">';
        for (var j = 0; j < images.length; j++) h += '<img src="'+images[j]+'" style="max-height:150px;max-width:100%;border-radius:8px">';
        h += '</div>';
      }
      if (text) h += text.replace(/</g,'&lt;');
      h += '</div>';
      div.innerHTML = h;
      msgArea.appendChild(div);
      scrollBottom();
    }

    function addThinking() {
      var div = document.createElement('div');
      div.className = 'chat-msg chat-ai-msg';
      div.id = 'think-' + Date.now();
      div.innerHTML = '<div class="chat-ai-avatar"></div><div class="chat-ai-content"><div class="thinking-dots"><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-dot"></span></div></div>';
      msgArea.appendChild(div);
      scrollBottom();
      return div.id;
    }

    function addAiMsg(html) {
      var div = document.createElement('div');
      div.className = 'chat-msg chat-ai-msg';
      div.innerHTML = '<div class="chat-ai-avatar"></div><div class="chat-ai-content chat-prose">' + html + '</div>';
      msgArea.appendChild(div);
      scrollBottom();
    }

    function scrollBottom() {
      msgArea.scrollTo({ top: msgArea.scrollHeight, behavior: 'smooth' });
    }

    async function sendMessage() {
      var q = input.value.trim();
      var imgs = pendingImages.slice();
      if (!q && !imgs.length) return;
      input.value = '';
      input.style.height = 'auto';
      pendingImages = [];
      renderPreviews();

      addUserMsg(q, imgs);
      var thinkId = addThinking();
      sendBtn.disabled = true;

      try {
        var payload = {question: q};
        if (imgs.length) payload.images = imgs;
        var res = await fetch('/ask', {
          method: 'POST',
          headers: {'Content-Type':'application/json'},
          body: JSON.stringify(payload)
        });
        var data = await res.json();
        var el = document.getElementById(thinkId);
        if (el) el.remove();
        addAiMsg(md(data.answer || 'Sorry, something went wrong.'));
      } catch(e) {
        var el = document.getElementById(thinkId);
        if (el) el.remove();
        addAiMsg('<p style="color:#ef4444">Error: ' + e.message + '</p>');
      }
      sendBtn.disabled = false;
      input.focus();
    }
  </script>`

  return pageShell('Ask', '/ask', body, scripts)
}

async function gatherFinancialContext(): Promise<string> {
  const now = new Date()
  const curMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`

  // Last 6 months summaries
  const summaries = await sqlite.execute(
    `SELECT month, total_spend, total_income, category_breakdown, tx_count
     FROM monthly_summaries ORDER BY month DESC LIMIT 6`
  )

  let ctx = `## Monthly Summaries (last 6 months)\n`
  for (const r of summaries.rows) {
    const month = String(r[0])
    const spend = Number(r[1])
    const income = Number(r[2])
    const cats = r[3] ? String(r[3]) : '{}'
    ctx += `${month}: $${spend.toFixed(0)} spent, $${income.toFixed(0)} income | ${cats}\n`
  }

  // Current month transactions (last 50)
  const txRes = await sqlite.execute({
    sql: `SELECT date, description, abs_amount, category, account_name, institution, is_income, is_transfer
          FROM transactions
          WHERE substr(date,1,7) = ? AND is_duplicate = 0
          ORDER BY date DESC LIMIT 50`,
    args: [curMonth],
  })

  ctx += `\n## Current month transactions (${curMonth}, most recent 50)\n`
  ctx += `date | description | amount | category | account\n`
  for (const r of txRes.rows) {
    const isIncome = Number(r[6])
    const isTransfer = Number(r[7])
    const tag = isIncome ? ' [INCOME]' : isTransfer ? ' [TRANSFER]' : ''
    ctx += `${r[0]} | ${String(r[1]).slice(0, 50)} | $${Number(r[2]).toFixed(2)}${tag} | ${r[3] || 'Unclassified'} | ${r[4] || ''}\n`
  }

  // Recurring charges detection
  const recurRes = await sqlite.execute(
    `SELECT description, COUNT(*) as cnt, ROUND(AVG(abs_amount),2) as avg_amt
     FROM transactions
     WHERE is_income = 0 AND is_transfer = 0 AND is_duplicate = 0
     GROUP BY LOWER(TRIM(description))
     HAVING cnt >= 3
     ORDER BY cnt DESC LIMIT 20`
  )

  ctx += `\n## Likely recurring charges (appeared 3+ times)\n`
  for (const r of recurRes.rows) {
    ctx += `${r[0]} — ${r[1]}x, avg $${r[2]}\n`
  }

  // Recent user corrections (for context)
  const overrides = await sqlite.execute(
    `SELECT description, category FROM transactions
     WHERE category_source = 'user' ORDER BY created_at DESC LIMIT 20`
  )
  if (overrides.rows.length > 0) {
    ctx += `\n## Recent user corrections (these override LLM classifications)\n`
    for (const r of overrides.rows) {
      ctx += `${String(r[0]).slice(0, 50)} → ${r[1]}\n`
    }
  }

  return ctx
}

async function handleAsk(req: Request): Promise<Response> {
  try {
    const { question, images } = await req.json()
    if (!question && (!images || images.length === 0))
      return Response.json({ error: 'No question' }, { status: 400 })

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
    if (!apiKey)
      return Response.json({
        answer: 'ANTHROPIC_API_KEY not set. Add it in Val Town environment variables.',
      })

    const context = await gatherFinancialContext()
    const hasImages = images && images.length > 0

    // Build multimodal content blocks
    const content: any[] = []
    if (hasImages) {
      for (const img of images) {
        const match = img.match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/)
        if (match) {
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: match[1], data: match[2] },
          })
        }
      }
    }
    content.push({
      type: 'text',
      text:
        question || 'What do you see in this screenshot? Suggest any classification corrections.',
    })

    const systemPrompt = `You are a helpful personal finance assistant analyzing the user's real transaction data.${hasImages ? ' The user has shared a screenshot — analyze it alongside their transaction data to identify any misclassified transactions.' : ''} Be concise, specific, and use actual dollar amounts from the data. Format responses with markdown: use **bold** for key numbers and totals, bullet lists for category breakdowns, and ### headings to organize sections. Keep paragraphs short. If you spot concerning patterns, flag them directly. Don't be preachy — be useful.${hasImages ? '\n\nWhen suggesting category corrections, list each one clearly: the transaction description, its current category, and what it should be changed to.' : ''}\n\n${context}`

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 2048,
        system: systemPrompt,
        messages: [{ role: 'user', content }],
      }),
    })

    const data = await res.json()
    const answer = data.content?.[0]?.text || 'No response from AI.'
    return Response.json({ answer })
  } catch (e: any) {
    return Response.json({ answer: 'Error: ' + e.message })
  }
}

// ── Settings Page ───────────────────────────────────────────────
async function settingsPage(): Promise<string> {
  const prompt = await getConfig('system_prompt', DEFAULT_SYSTEM_PROMPT)
  const tellerEnv = Deno.env.get('TELLER_ENV') || 'sandbox'
  const isSandbox = tellerEnv === 'sandbox'
  const categories = await getCategories()
  const categoriesListHtml = categories
    .map((c) => {
      const o = c === 'Other'
      const s = escHtml(c)
      const col = CAT_COLORS[c] || '#6b7280'
      return `<div class="cat-row" data-original="${s}"><input type="color" class="cat-color" value="${col}"><input class="cat-input" value="${s}"${o ? ' disabled' : ''}>${o ? '<span class="muted" style="font-size:10px;padding-right:8px">required</span>' : '<button class="btn btn-secondary btn-mini" onclick="removeCategoryRow(this)">Remove</button>'}</div>`
    })
    .join('')

  // Teller tokens
  const tokensRes = await sqlite.execute(
    'SELECT id, institution, linked_at FROM teller_tokens ORDER BY linked_at DESC'
  )
  const tellerTokens = tokensRes.rows.map((r: any) => ({
    id: String(r[0]),
    inst: String(r[1]),
    linked: String(r[2]),
  }))

  // Sandbox credentials disclosed via a small <details> accordion below the
  // "Get one free" / "Connect Bank" affordance. Discoverable but unobtrusive.
  // Source: https://teller.io/docs/guides/sandbox
  const sandboxCredsContent = isSandbox
    ? `
    <div id="sandbox-creds" style="display:none;margin-top:10px;padding:10px 12px;background:#0a0d12;border:1px solid #1e2330;border-radius:6px;font-size:11px;line-height:1.6">
      <table style="font-family:'JetBrains Mono',monospace;font-size:11px;border-collapse:collapse">
        <tr><td style="padding:2px 12px 2px 0;color:#94a3b8">Username</td><td style="color:#e2e8f0"><code style="background:#1e2330;padding:1px 6px;border-radius:3px">username</code> <span class="muted" style="font-size:10px">(or <code>otp</code> / <code>challenge</code> for MFA flows)</span></td></tr>
        <tr><td style="padding:2px 12px 2px 0;color:#94a3b8">Password</td><td style="color:#e2e8f0"><code style="background:#1e2330;padding:1px 6px;border-radius:3px">password</code></td></tr>
        <tr><td style="padding:2px 12px 2px 0;color:#94a3b8">OTP code</td><td style="color:#e2e8f0"><code style="background:#1e2330;padding:1px 6px;border-radius:3px">0000</code> <span class="muted" style="font-size:10px">(if username = <code>otp</code>)</span></td></tr>
        <tr><td style="padding:2px 12px 2px 0;color:#94a3b8">Challenge</td><td style="color:#e2e8f0"><code style="background:#1e2330;padding:1px 6px;border-radius:3px">blue</code> <span class="muted" style="font-size:10px">(if username = <code>challenge</code>)</span></td></tr>
      </table>
      <div class="muted" style="font-size:10px;margin-top:8px">All sandbox institutions behave identically. <a href="https://teller.io/docs/guides/sandbox" target="_blank" style="color:#3b82f6">Teller sandbox docs →</a></div>
    </div>`
    : ''

  function renderAccountList(
    tokens: { id: string; inst: string; linked: string }[],
    source: string
  ) {
    if (tokens.length === 0)
      return `<span class="muted" style="font-size:12px">No ${source} accounts linked</span>`
    return tokens
      .map(
        (
          t
        ) => `<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid #1e2330">
      <span class="status-dot" style="background:#22c55e"></span>
      <span style="font-size:13px;font-weight:500">${escHtml(t.inst)}</span>
      <span class="muted" style="font-size:11px;margin-left:auto">Linked ${new Date(t.linked).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
      <button class="btn btn-secondary" onclick="sync${source}()" id="${source.toLowerCase()}-sync-btn" style="font-size:11px;padding:4px 10px">Sync</button>
    </div>`
      )
      .join('')
  }

  const body = `
    <div class="card">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">
        <h3 style="font-size:14px">Teller Accounts</h3>
        <span class="muted" style="font-size:10px;background:#1e2330;padding:2px 8px;border-radius:4px">Banks &amp; credit cards</span>
      </div>
      ${renderAccountList(tellerTokens, 'Teller')}
      ${!TELLER_APP_ID ? `<div class="muted" style="font-size:12px;margin-top:12px">The accounts above are demo placeholders. Set <code>TELLER_APP_ID</code> in env vars to connect a real (sandbox or production) bank. <a href="https://teller.io" target="_blank" style="color:#3b82f6">Get one free at teller.io</a></div>` : ''}
      ${TELLER_APP_ID ? `<div style="margin-top:16px;display:flex;gap:8px"><button class="btn btn-primary" onclick="openTellerConnect()">${tellerTokens.length > 0 ? 'Connect Another Bank' : 'Connect Bank'}</button></div>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        ${isSandbox ? `<button class="btn btn-secondary" onclick="toggleSandboxCreds()" style="font-size:12px;padding:6px 14px">View sandbox test credentials</button>` : ''}
        <button class="btn btn-secondary" onclick="simulateTransactions()" id="sim-tx-btn" style="font-size:12px;padding:6px 14px">Simulate 10 New Transactions</button>
      </div>
      ${sandboxCredsContent}
      <div id="teller-status" class="muted" style="font-size:11px;margin-top:8px"></div>
    </div>
    <div class="card">
      <h3 style="font-size:14px;margin-bottom:12px">CSV Import</h3>
      <div style="display:flex;gap:8px;margin-bottom:12px">
        <button class="btn btn-secondary csv-type-btn" data-type="credit_card" onclick="selectCsvType('credit_card')" style="font-size:12px;padding:6px 14px">Credit Card</button>
        <button class="btn btn-secondary csv-type-btn" data-type="venmo" onclick="selectCsvType('venmo')" style="font-size:12px;padding:6px 14px">Venmo</button>
      </div>
      <div id="csv-dropzone" style="border:2px dashed #1e2330;border-radius:10px;padding:28px 20px;text-align:center;transition:all 0.2s ease;background:#0a0d12;opacity:0.4;pointer-events:none">
        <div style="margin-bottom:6px">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#4b5563" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
          </svg>
        </div>
        <p id="csv-dropzone-label" style="font-size:12px;color:#64748b">Select a format above first</p>
        <input type="file" id="csv-file-input" accept=".csv" multiple style="display:none">
      </div>
      <div id="csv-file-list" style="margin-top:12px"></div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:12px">
        <button class="btn btn-primary" id="csv-upload-btn" onclick="uploadAllCsvs()" disabled style="font-size:12px;padding:8px 20px;opacity:0.4;cursor:not-allowed">Import</button>
        <button class="btn btn-secondary" id="csv-clear-btn" onclick="clearCsvFiles()" style="font-size:11px;padding:6px 12px;display:none">Clear</button>
        <span id="csv-status" class="muted" style="font-size:11px;margin-left:8px"></span>
      </div>
    </div>
    <div class="card">
      <h3 style="font-size:14px;margin-bottom:4px">Classification Prompt</h3>
      <p class="muted" style="font-size:11px;margin-bottom:12px">Tell the AI how to categorize. Use natural language.</p>
      <textarea id="prompt" rows="10" style="font-family:'JetBrains Mono',monospace;font-size:12px;line-height:1.5">${escHtml(prompt)}</textarea>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn btn-primary" onclick="savePrompt()">Save Prompt</button>
        <button class="btn btn-secondary" onclick="reclassify()" id="reclass-btn">Re-classify All</button>
      </div>
      <div id="prompt-status" class="muted" style="font-size:11px;margin-top:8px"></div>
    </div>
    <div class="card">
      <h3 style="font-size:14px;margin-bottom:4px">Categories</h3>
      <p class="muted" style="font-size:11px;margin-bottom:12px">Feeds the AI classifier's allowed set (tool-use enum). Removing one sends its transactions back to <strong>unclassified</strong> for re-review. <code>Other</code> is required.</p>
      <div id="categories-list">${categoriesListHtml}</div>
      <button class="btn btn-secondary btn-mini" onclick="addCategoryRow()" style="margin-top:4px">+ Add Category</button>
      <div style="display:flex;gap:8px;align-items:center;margin-top:12px">
        <button class="btn btn-primary" onclick="saveCategoriesList()">Save Categories</button>
        <span id="categories-status" class="muted" style="font-size:11px"></span>
      </div>
    </div>
    ${CATEGORY_MODAL_HTML}`

  const scripts = `${TELLER_APP_ID ? '<script src="https://cdn.teller.io/connect/connect.js"></script>' : ''}
  <script>
    ${
      TELLER_APP_ID
        ? `var tellerConnect = TellerConnect.setup({
      applicationId: "${TELLER_APP_ID}",
      products: ["balance", "transactions"],
      environment: "${tellerEnv}",
      selectAccount: "multiple",
      onSuccess: async function(enrollment) {
        var status = document.getElementById('teller-status');
        status.textContent = 'Linking & syncing...';
        try {
          var res = await fetch('/save-token', { method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({ accessToken: enrollment.accessToken, enrollment: { id: enrollment.enrollment.id, institution: enrollment.enrollment.institution } })
          });
          var data = await res.json();
          if (data.ok) { status.textContent = data.inserted + ' transactions synced! Reloading...'; setTimeout(() => location.reload(), 1500); }
          else { status.textContent = 'Error: ' + (data.error || 'Failed'); }
        } catch(e) { status.textContent = 'Error: ' + e.message; }
      },
      onExit: function() {}
    });
    function openTellerConnect() { tellerConnect.open(); }`
        : 'function openTellerConnect() {}'
    }
    async function syncTeller() {
      var btn = document.getElementById('teller-sync-btn');
      btn.textContent = 'Syncing...'; btn.disabled = true;
      try {
        var res = await fetch('/sync', { method: 'POST' });
        var data = await res.json();
        btn.textContent = data.inserted + ' new';
        setTimeout(() => { btn.textContent = 'Sync'; btn.disabled = false; }, 2000);
      } catch(e) { btn.textContent = 'Error'; btn.disabled = false; }
    }
    function toggleSandboxCreds() {
      var el = document.getElementById('sandbox-creds');
      if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
    }
    async function simulateTransactions() {
      var btn = document.getElementById('sim-tx-btn');
      var status = document.getElementById('teller-status');
      btn.textContent = 'Simulating...'; btn.disabled = true;
      try {
        var res = await fetch('/simulate-transactions', { method: 'POST' });
        var data = await res.json();
        if (data.error) { status.textContent = 'Error: ' + data.error; btn.textContent = 'Simulate 10 New Transactions'; btn.disabled = false; return; }
        status.textContent = data.inserted + ' simulated transactions added — classifying...';
        await fetch('/classify', { method: 'POST' });
        status.textContent = data.inserted + ' simulated transactions added & classified.';
        setTimeout(() => location.reload(), 900);
      } catch(e) { status.textContent = 'Error: ' + e.message; btn.textContent = 'Simulate 10 New Transactions'; btn.disabled = false; }
    }
    async function savePrompt() {
      var status = document.getElementById('prompt-status');
      var prompt = document.getElementById('prompt').value;
      var res = await fetch('/save-prompt', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({prompt}) });
      status.textContent = res.ok ? 'Saved!' : 'Error saving';
    }
    async function reclassify() {
      var btn = document.getElementById('reclass-btn');
      var status = document.getElementById('prompt-status');
      btn.textContent = 'Re-classifying...'; btn.disabled = true;
      try {
        var res = await fetch('/reclassify', { method: 'POST' });
        var data = await res.json();
        status.textContent = data.classified + ' classified, ' + data.deduped + ' deduped';
        btn.textContent = 'Re-classify All'; btn.disabled = false;
      } catch(e) { status.textContent = 'Error: ' + e.message; btn.textContent = 'Re-classify All'; btn.disabled = false; }
    }
    ${CATEGORIES_JS}
    // ── CSV Import ──
    var csvFiles = []; // {file, type, rows, dateRange, status}
    var selectedCsvType = null;

    function selectCsvType(type) {
      selectedCsvType = type;
      // Clear any pending files when type changes
      csvFiles = csvFiles.filter(function(f) { return f.status === 'done'; });
      renderFileList();
      var btns = document.querySelectorAll('.csv-type-btn');
      btns.forEach(function(b) {
        var isActive = b.getAttribute('data-type') === type;
        b.style.background = isActive ? '#3b82f6' : '#1e2330';
        b.style.color = isActive ? 'white' : '#e8ecf2';
        b.style.borderColor = isActive ? '#3b82f6' : '#2d3548';
      });
      var dz = document.getElementById('csv-dropzone');
      dz.style.opacity = '1';
      dz.style.pointerEvents = 'auto';
      dz.style.cursor = 'pointer';
      var label = document.getElementById('csv-dropzone-label');
      label.innerHTML = 'Drop <strong>' + typeLabel(type) + '</strong> CSV files here or <span style="color:#3b82f6;text-decoration:underline">browse</span>';
    }

    function parseCsvPreview(text, type) {
      var lines = text.split('\\n').filter(function(l) { return l.trim(); });
      var rows = 0, dates = [];
      if (type === 'venmo') {
        var hdr = lines.findIndex(function(l) { return l.includes(',ID,Datetime,'); });
        if (hdr < 0) return {rows: 0, dateRange: ''};
        for (var i = hdr+1; i < lines.length; i++) {
          var parts = lines[i].split(',');
          if (parts.length >= 9) { rows++; var d = (parts[2]||'').slice(0,10); if (d) dates.push(d); }
        }
      } else {
        for (var i = 1; i < lines.length; i++) {
          var parts = lines[i].split(',');
          if (parts.length >= 3) { rows++; var d = (parts[0]||'').replace(/"/g,'').trim(); if (d) dates.push(d); }
        }
      }
      dates.sort();
      var range = dates.length > 0 ? dates[0] + ' to ' + dates[dates.length-1] : '';
      return {rows: rows, dateRange: range};
    }

    function typeLabel(t) {
      return t === 'credit_card' ? 'Credit Card' : t === 'venmo' ? 'Venmo' : t;
    }
    function typeColor(t) {
      return t === 'credit_card' ? '#3b82f6' : t === 'venmo' ? '#8b5cf6' : '#64748b';
    }

    async function addFiles(fileList) {
      if (!selectedCsvType) return;
      for (var j = 0; j < fileList.length; j++) {
        var f = fileList[j];
        if (!f.name.endsWith('.csv')) continue;
        var text = await f.text();
        var preview = parseCsvPreview(text, selectedCsvType);
        csvFiles.push({file: f, type: selectedCsvType, rows: preview.rows, dateRange: preview.dateRange, status: 'ready'});
      }
      renderFileList();
    }

    function removeFile(idx) { csvFiles.splice(idx, 1); renderFileList(); }
    function clearCsvFiles() {
      csvFiles = [];
      document.getElementById('csv-status').textContent = '';
      renderFileList();
    }

    var PAGE_SIZE = 10;
    var filePages = {}; // idx -> how many pages shown

    function fmtAmt(n) {
      var abs = Math.abs(n);
      return (n < 0 ? '-' : '') + '$' + abs.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2});
    }

    function renderImportedRows(idx) {
      var f = csvFiles[idx];
      if (!f.importedRows || !f.importedRows.length) return '';
      var shown = (filePages[idx] || 1) * PAGE_SIZE;
      var rows = f.importedRows.slice(0, shown);
      var html = '<div style="margin-top:8px;border-top:1px solid #1e2330;padding-top:8px">';
      html += '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">';
      html += '<span style="font-size:10px;color:#64748b;font-weight:500;text-transform:uppercase;letter-spacing:0.5px">Imported transactions</span>';
      html += '<span style="font-size:10px;color:#64748b">'+Math.min(shown, f.importedRows.length)+' of '+f.importedRows.length+'</span>';
      html += '</div>';
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        var d = row.date;
        try { d = new Date(row.date+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}); } catch(e){}
        html += '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:11px;border-bottom:1px solid #0a0d12">';
        html += '<span style="color:#64748b;min-width:50px">'+d+'</span>';
        html += '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+row.desc.slice(0,50)+'</span>';
        html += '<span class="mono" style="color:'+(row.amount < 0 ? '#ef4444' : '#22c55e')+'">'+fmtAmt(row.amount)+'</span>';
        html += '</div>';
      }
      if (f.importedRows.length > shown) {
        html += '<button onclick="showMoreRows('+idx+')" style="margin-top:6px;background:none;border:1px solid #1e2330;color:#3b82f6;font-size:11px;padding:4px 12px;border-radius:6px;cursor:pointer;width:100%">Show more ('+Math.min(PAGE_SIZE, f.importedRows.length - shown)+' more)</button>';
      }
      html += '</div>';
      return html;
    }

    function showMoreRows(idx) {
      filePages[idx] = (filePages[idx] || 1) + 1;
      renderFileList();
    }

    function toggleFileRows(idx) {
      csvFiles[idx].showRows = !csvFiles[idx].showRows;
      renderFileList();
    }

    function updateImportBtn() {
      var btn = document.getElementById('csv-upload-btn');
      var clearBtn = document.getElementById('csv-clear-btn');
      var readyCount = csvFiles.filter(function(f) { return f.status === 'ready'; }).length;
      var hasFiles = csvFiles.length > 0;
      btn.disabled = readyCount === 0;
      btn.style.opacity = readyCount > 0 ? '1' : '0.4';
      btn.style.cursor = readyCount > 0 ? 'pointer' : 'not-allowed';
      clearBtn.style.display = hasFiles ? 'inline-block' : 'none';
    }

    function renderFileList() {
      var list = document.getElementById('csv-file-list');
      updateImportBtn();
      if (!csvFiles.length) { list.innerHTML = ''; return; }
      list.innerHTML = csvFiles.map(function(f, i) {
        var icon = f.status === 'ready' ? '✓' : f.status === 'done' ? '✅' : f.status === 'uploading' ? '⏳' : '✗';
        var border = f.status === 'error' ? '#ef4444' : f.status === 'done' ? '#22c55e' : '#1e2330';
        var badge = '<span style="background:'+typeColor(f.type)+';color:white;font-size:9px;font-weight:600;padding:2px 6px;border-radius:4px;text-transform:uppercase">'+typeLabel(f.type)+'</span>';
        var detail = '<span class="muted" style="font-size:10px">'+f.rows+' rows · '+f.dateRange+'</span>';
        var resultText = f.result ? f.result : '';
        var viewBtn = (f.status === 'done' && f.importedRows && f.importedRows.length) ? ' <button onclick="toggleFileRows('+i+')" style="background:none;border:none;color:#3b82f6;font-size:10px;cursor:pointer;text-decoration:underline;padding:0">'+(f.showRows ? 'Hide' : 'View')+'</button>' : '';
        var result = resultText ? '<span style="font-size:10px;color:#22c55e">'+resultText+'</span>'+viewBtn : '';
        var rowsHtml = (f.showRows && f.status === 'done') ? renderImportedRows(i) : '';
        return '<div style="padding:10px 12px;background:#0f1219;border:1px solid '+border+';border-radius:8px;margin-bottom:6px">' +
          '<div style="display:flex;align-items:center;gap:10px">' +
            '<span style="font-size:14px;width:20px;text-align:center">'+icon+'</span>' +
            '<div style="flex:1;min-width:0">' +
              '<div style="display:flex;align-items:center;gap:8px;margin-bottom:2px">' +
                '<span style="font-size:12px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+f.file.name+'</span>' + badge +
              '</div>' +
              '<div>'+detail+'</div>' + (result ? '<div style="margin-top:2px">'+result+'</div>' : '') +
            '</div>' +
            (f.status !== 'done' && f.status !== 'uploading' ? '<button onclick="removeFile('+i+')" style="background:none;border:none;color:#64748b;cursor:pointer;font-size:16px;padding:4px">×</button>' : '') +
          '</div>' +
          rowsHtml +
        '</div>';
      }).join('');
    }

    async function uploadAllCsvs() {
      var status = document.getElementById('csv-status');
      var totalInserted = 0, totalSkipped = 0;
      for (var i = 0; i < csvFiles.length; i++) {
        if (csvFiles[i].status !== 'ready') continue;
        csvFiles[i].status = 'uploading';
        renderFileList();
        var form = new FormData();
        form.append('file', csvFiles[i].file);
        form.append('type', csvFiles[i].type);
        var res = await fetch('/upload-csv', { method: 'POST', body: form });
        var data = await res.json();
        if (data.ok) {
          csvFiles[i].status = 'done';
          csvFiles[i].result = data.inserted + ' new' + (data.skipped ? ', ' + data.skipped + ' dupes skipped' : '');
          csvFiles[i].importedRows = data.rows || [];
          csvFiles[i].showRows = data.rows && data.rows.length > 0;
          totalInserted += data.inserted;
          totalSkipped += (data.skipped || 0);
        } else {
          csvFiles[i].status = 'error';
          csvFiles[i].result = data.error || 'Failed';
        }
        renderFileList();
      }
      status.textContent = totalInserted + ' transactions imported' + (totalSkipped ? ', ' + totalSkipped + ' duplicates skipped' : '');
    }

    // Wire up dropzone
    var dz = document.getElementById('csv-dropzone');
    var fi = document.getElementById('csv-file-input');
    dz.addEventListener('click', function() { fi.click(); });
    fi.addEventListener('change', function() { addFiles(fi.files); fi.value = ''; });
    dz.addEventListener('dragover', function(e) { e.preventDefault(); dz.style.borderColor = '#3b82f6'; dz.style.background = '#0f1219'; });
    dz.addEventListener('dragleave', function() { dz.style.borderColor = '#1e2330'; dz.style.background = '#0a0d12'; });
    dz.addEventListener('drop', function(e) { e.preventDefault(); dz.style.borderColor = '#1e2330'; dz.style.background = '#0a0d12'; addFiles(e.dataTransfer.files); });
  </script>`

  return pageShell('Settings', '/settings', body, scripts)
}

// ── API Handlers ────────────────────────────────────────────────
async function handleSync(): Promise<Response> {
  try {
    return Response.json(await runSync())
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 })
  }
}

async function handleClassify(reclassifyAll: boolean): Promise<Response> {
  try {
    return Response.json(await runClassification(reclassifyAll))
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 })
  }
}

async function handlePreviewClassify(req: Request): Promise<Response> {
  try {
    const body = await req.json().catch(() => ({}))
    const result = await previewClassification(body.prompt || undefined)
    return Response.json(result)
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 })
  }
}

async function handleApproveClassify(req: Request): Promise<Response> {
  try {
    const { results, prompt } = await req.json()
    if (prompt) await setConfig('system_prompt', prompt)
    const result = await applyClassification(results)
    return Response.json(result)
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 })
  }
}

async function handleSaveToken(req: Request): Promise<Response> {
  const { accessToken, enrollment } = await req.json()
  const instName = enrollment?.institution?.name || 'Unknown'
  const existing = await sqlite.execute({
    sql: 'SELECT id FROM teller_tokens WHERE institution = ?',
    args: [instName],
  })
  if (existing.rows.length > 0) {
    await sqlite.execute({
      sql: "UPDATE teller_tokens SET access_token = ?, enrollment_id = ?, linked_at = datetime('now') WHERE institution = ?",
      args: [accessToken, enrollment?.id, instName],
    })
  } else {
    const id = crypto.randomUUID()
    await sqlite.execute({
      sql: 'INSERT INTO teller_tokens (id, access_token, enrollment_id, institution) VALUES (?, ?, ?, ?)',
      args: [id, accessToken, enrollment?.id, instName],
    })
  }
  let syncResult = {
    accounts: 0,
    inserted: 0,
    skipped: 0,
    errors: [] as string[],
  }
  try {
    syncResult = await runSync()
  } catch {}
  if (syncResult.inserted > 0) {
    try {
      await runClassification()
    } catch {}
  }
  return Response.json({ ok: true, institution: instName, ...syncResult })
}

async function handleUpdateCategory(req: Request): Promise<Response> {
  const { id, category } = await req.json()

  // Get full transaction context before updating (for intelligent learned rule)
  const txRes = await sqlite.execute({
    sql: `SELECT description, category, date, abs_amount, source, account_name, institution
          FROM transactions WHERE id = ?`,
    args: [id],
  })
  if (txRes.rows.length === 0) return Response.json({ ok: false, error: 'Transaction not found' })

  const row = txRes.rows[0]
  const oldCategory = String(row[1] || 'Unclassified')
  const txContext = {
    description: String(row[0]),
    date: String(row[2]),
    amount: Number(row[3]),
    source: String(row[4] || ''),
    account: String(row[5] || ''),
    institution: String(row[6] || ''),
  }

  await sqlite.execute({
    sql: "UPDATE transactions SET category = ?, category_source = 'user', llm_confidence = NULL, llm_reasoning = NULL WHERE id = ?",
    args: [category || null, id],
  })

  const month = txContext.date.slice(0, 7)
  await recomputeMonth(month)

  // Generate intelligent learned rule with full context
  if (category && category !== oldCategory) {
    await appendLearnedRule(txContext, category, oldCategory)
  }

  return Response.json({ ok: true })
}

const LEARNED_RULES_HEADER = '\n\n## Learned from your corrections'

async function generateSmartRule(
  tx: {
    description: string
    date: string
    amount: number
    source: string
    account: string
    institution: string
  },
  newCategory: string,
  oldCategory: string
): Promise<string> {
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) {
    // Fallback to template rule if no API key
    return `${tx.description.trim().slice(0, 50)} (${tx.institution || tx.source}, ~$${Math.round(tx.amount)}) → ${newCategory}`
  }

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 150,
        messages: [
          {
            role: 'user',
            content: `Write a ONE-LINE classification rule for a personal finance categorizer. The user corrected this transaction from "${oldCategory}" to "${newCategory}".

Transaction: "${tx.description}"
Amount: $${tx.amount.toFixed(2)}
Source: ${tx.source} (${tx.institution}, ${tx.account})
Date: ${tx.date}

Write a concise rule that captures the PATTERN (not just this one transaction). Include relevant context like the payment platform, merchant name, amount range, or frequency if it helps. Format: "pattern description → ${newCategory}"

Examples of good rules:
- Venmo payments to "May" (~$3,300, monthly) → Housing (rent via Venmo)
- DoorDash orders from San Francisco → Food
- SCV Labs LLC ACH payments (~$2,000-5,000) → Transfers (own business)
- Monthly Spotify charge (~$16) → Subscriptions

Respond with ONLY the rule text, nothing else.`,
          },
        ],
      }),
    })

    if (res.ok) {
      const data = await res.json()
      const ruleText = data.content?.[0]?.text?.trim()
      if (ruleText && ruleText.length < 200) return ruleText
    }
  } catch {}

  // Fallback: enriched template
  const src = tx.institution || tx.source || 'unknown'
  return `${tx.description.trim().slice(0, 50)} (${src}, ~$${Math.round(tx.amount)}) → ${newCategory}`
}

async function appendLearnedRule(
  tx: {
    description: string
    date: string
    amount: number
    source: string
    account: string
    institution: string
  },
  newCategory: string,
  oldCategory: string
) {
  const prompt = await getConfig('system_prompt', DEFAULT_SYSTEM_PROMPT)
  const cleanDesc = tx.description.trim().slice(0, 50)

  // Generate an intelligent rule
  const ruleText = await generateSmartRule(tx, newCategory, oldCategory)
  const newRule = `\n- ${ruleText}`

  // Check if rule already exists for this description pattern
  if (prompt.includes(cleanDesc)) {
    // Find and replace the existing rule line containing this description
    const lines = prompt.split('\n')
    const updatedLines = lines.map((line) => {
      if (line.includes(cleanDesc) && line.trimStart().startsWith('- ')) {
        return `- ${ruleText}`
      }
      return line
    })
    await setConfig('system_prompt', updatedLines.join('\n'))
    return
  }

  // Append new rule
  if (prompt.includes(LEARNED_RULES_HEADER)) {
    await setConfig('system_prompt', prompt + newRule)
  } else {
    await setConfig('system_prompt', prompt + LEARNED_RULES_HEADER + newRule)
  }
}

async function handleSavePrompt(req: Request): Promise<Response> {
  const { prompt } = await req.json()
  await setConfig('system_prompt', prompt)
  return Response.json({ ok: true })
}

async function handleSaveCategories(req: Request): Promise<Response> {
  try {
    const body = await req.json()
    let rows = body?.rows
    // Legacy clients (string list) still work: treat each as kept-as-is, no color.
    if (!rows && Array.isArray(body?.categories)) {
      rows = body.categories.map((c: string) => ({ original: c, current: c }))
    }
    if (!Array.isArray(rows)) {
      return Response.json({ ok: false, error: 'rows must be an array' }, { status: 400 })
    }
    const result = await saveCategoriesAndCleanup(rows)
    return Response.json({ ok: true, ...result })
  } catch (e: any) {
    return Response.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}

async function handleAddRule(req: Request): Promise<Response> {
  try {
    const { rule } = await req.json()
    if (!rule) return Response.json({ error: 'No rule' }, { status: 400 })
    const prompt = await getConfig('system_prompt', DEFAULT_SYSTEM_PROMPT)
    const newRule = `\n- ${rule.trim()}`
    if (prompt.includes(LEARNED_RULES_HEADER)) {
      await setConfig('system_prompt', prompt + newRule)
    } else {
      await setConfig('system_prompt', prompt + LEARNED_RULES_HEADER + newRule)
    }
    return Response.json({ ok: true })
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 })
  }
}

async function handleCsvUpload(req: Request): Promise<Response> {
  try {
    const form = await req.formData()
    const file = form.get('file') as File
    const type = form.get('type') as string
    if (!file) return Response.json({ ok: false, error: 'No file' })
    const text = await file.text()
    const lines = text.split('\n')
    let inserted = 0,
      skipped = 0
    const affectedMonths = new Set<string>()
    const rows: { date: string; desc: string; amount: number }[] = []

    if (type === 'credit_card') {
      // Generic credit card CSV parser — auto-detects column layout from headers
      const headerLine = parseCSVLine(lines[0]).map((h) => h.toLowerCase().trim())
      const dateCol = headerLine.findIndex(
        (h) => /^(transaction\s*)?date$/.test(h) || h === 'trans date' || h === 'posting date'
      )
      const descCol = headerLine.findIndex(
        (h) =>
          /^desc(ription)?$/.test(h) ||
          h === 'merchant' ||
          h === 'merchant name' ||
          h === 'payee' ||
          h === 'name'
      )
      const amountCol = (() => {
        // Prefer 'amount', fall back to 'amt', 'charge', 'debit'
        const i = headerLine.findLastIndex((h) => /^(amount|amt|charge|debit)$/.test(h))
        return i >= 0
          ? i
          : headerLine.findLastIndex((h) => h.includes('amount') || h.includes('amt'))
      })()
      if (dateCol < 0 || descCol < 0 || amountCol < 0)
        return Response.json({
          ok: false,
          error:
            'Could not find Date, Description, and Amount columns in header. Found: ' +
            headerLine.join(', '),
        })
      // Sign convention: Chase amounts are negative for charges, Amex are positive
      const isChaseStyle = headerLine.some((h) => h === 'post date' || h === 'posting date')
      // Detect institution from headers
      const institution = isChaseStyle ? 'Chase' : 'American Express'
      const accountName = isChaseStyle ? 'Chase Card' : 'Amex Card'
      const sourceTag = isChaseStyle ? 'csv_chase' : 'csv_amex'

      for (let i = 1; i < lines.length; i++) {
        const parts = parseCSVLine(lines[i])
        if (parts.length <= Math.max(dateCol, descCol, amountCol)) continue
        const date = formatDate(parts[dateCol])
        const desc = parts[descCol]
        const rawAmount = parseFloat(parts[amountCol])
        if (!date || isNaN(rawAmount)) continue
        // Normalize: negative = spend. Chase already negative, Amex needs negation
        const amount = isChaseStyle ? rawAmount : -rawAmount
        const id = makeId(sourceTag, date, desc, amount)
        try {
          await sqlite.execute({
            sql: `INSERT INTO transactions (id, source, date, description, amount, abs_amount, account_name, institution) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [id, sourceTag, date, desc, amount, Math.abs(amount), accountName, institution],
          })
          inserted++
          rows.push({ date, desc, amount })
          affectedMonths.add(date.slice(0, 7))
        } catch {
          skipped++
        }
      }
    } else if (type === 'venmo') {
      let headerIdx = -1
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(',ID,Datetime,')) {
          headerIdx = i
          break
        }
      }
      if (headerIdx === -1)
        return Response.json({
          ok: false,
          error: 'Could not find Venmo CSV header',
        })
      for (let i = headerIdx + 1; i < lines.length; i++) {
        const parts = parseCSVLine(lines[i])
        if (parts.length < 9) continue
        const datetime = parts[2]
        const desc = parts[5] || parts[4]
        const amountStr = (parts[8] || '').replace(/[$ +,]/g, '')
        const amount = parseFloat(amountStr)
        if (!datetime || isNaN(amount)) continue
        const date = datetime.slice(0, 10)
        const id = makeId('venmo', date, desc, amount)
        const isIncome = amount > 0 ? 1 : 0
        try {
          await sqlite.execute({
            sql: "INSERT INTO transactions (id, source, date, description, amount, abs_amount, account_name, institution, is_income) VALUES (?, 'csv_venmo', ?, ?, ?, ?, 'Venmo', 'Venmo', ?)",
            args: [id, date, desc, amount, Math.abs(amount), isIncome],
          })
          inserted++
          rows.push({ date, desc, amount })
          affectedMonths.add(date.slice(0, 7))
        } catch {
          skipped++
        }
      }
    }
    for (const m of affectedMonths) await recomputeMonth(m)
    return Response.json({ ok: true, inserted, skipped, rows })
  } catch (e: any) {
    return Response.json({ ok: false, error: e.message })
  }
}

function makeId(source: string, date: string, desc: string, amount: number): string {
  const key = `${source}_${date}_${desc.trim().toLowerCase()}_${amount.toFixed(2)}`
  let h = 0
  for (let i = 0; i < key.length; i++) {
    h = ((h << 5) - h + key.charCodeAt(i)) | 0
  }
  return `csv_${source}_${date}_${Math.abs(h).toString(36)}`
}

function formatDate(d: string): string {
  if (d.includes('/')) {
    const [m, day, y] = d.split('/')
    return `${y}-${m.padStart(2, '0')}-${day.padStart(2, '0')}`
  }
  return d.slice(0, 10)
}

function parseCSVLine(line: string): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false
  for (const ch of line) {
    if (ch === '"') {
      inQuotes = !inQuotes
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  result.push(current.trim())
  return result
}
