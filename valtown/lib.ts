// Spend Agent — Shared Utilities
export const TELLER_APP_ID = Deno.env.get('TELLER_APP_ID') || ''

// ── Formatting ──────────────────────────────────────────────────
export function fmt(n: number): string {
  return (
    '$' +
    Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  )
}

export function fmtK(n: number): string {
  const abs = Math.abs(n)
  return (n < 0 ? '-' : '') + (abs >= 1000 ? '$' + (abs / 1000).toFixed(1) + 'K' : fmt(n))
}

export function pct(n: number, d: number): string {
  return d === 0 ? '0%' : ((n / d) * 100).toFixed(0) + '%'
}

export function ago(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(ms / 60000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}


// Settings-page JS for the Categories CRUD card + shadcn-style confirm modal.
export const CATEGORIES_JS = `
function showModal(title, bodyHtml){return new Promise(function(resolve){var m=document.getElementById('cat-modal');if(!m)return resolve(window.confirm(title));document.getElementById('cat-modal-title').textContent=title;document.getElementById('cat-modal-body').innerHTML=bodyHtml;m.classList.add('open');var ok=document.getElementById('cat-modal-ok'),cancel=document.getElementById('cat-modal-cancel');function done(v){m.classList.remove('open');ok.onclick=null;cancel.onclick=null;resolve(v);}ok.onclick=function(){done(true);};cancel.onclick=function(){done(false);};});}
function addCategoryRow(){var l=document.getElementById('categories-list'),d=document.createElement('div');d.className='cat-row';d.setAttribute('data-original','');d.innerHTML='<input type="color" class="cat-color" value="#6b7280"><input class="cat-input" placeholder="Category name"><button class="btn btn-secondary btn-mini" onclick="removeCategoryRow(this)">Remove</button>';l.appendChild(d);d.querySelector('.cat-input').focus();}
function removeCategoryRow(b){b.closest('.cat-row').remove();}
async function saveCategoriesList(){var st=document.getElementById('categories-status'),rows=document.querySelectorAll('#categories-list .cat-row'),data=[],seen={};for(var i=0;i<rows.length;i++){var n=(rows[i].querySelector('.cat-input').value||'').trim();if(!n||seen[n])continue;seen[n]=1;var colorEl=rows[i].querySelector('.cat-color');data.push({original:rows[i].getAttribute('data-original')||'',current:n,color:colorEl?colorEl.value:undefined});}var newSet={};data.forEach(function(r){newSet[r.current]=1;});var orig={};data.forEach(function(r){if(r.original)orig[r.original]=1;});var willRemove=[];for(var i=0;i<rows.length;i++){var o=rows[i].getAttribute('data-original');if(!o)continue;if(o==='Other')continue;}var existing=Array.from(document.querySelectorAll('#categories-list .cat-row')).map(function(r){return r.getAttribute('data-original');}).filter(Boolean);existing.forEach(function(o){if(o!=='Other'&&!orig[o]&&!newSet[o])willRemove.push(o);});
  // existing rows include the rendered ones; removed = original names no longer in data.original AND no longer present in current
  var allOrig=Array.from(rows).map(function(r){return r.getAttribute('data-original');}).filter(Boolean);
  willRemove=allOrig.filter(function(o){return o!=='Other'&&!data.some(function(r){return r.original===o;});});
  if(willRemove.length){var ok=await showModal('Remove '+(willRemove.length===1?'category':'categories')+'?','Removing <strong>'+willRemove.join(', ')+'</strong> will send all transactions in those categories back to <strong>unclassified</strong> for re-review. Continue?');if(!ok)return;}
  st.textContent='Saving...';
  try{var res=await fetch('/save-categories',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rows:data})}),resp=await res.json();if(!resp.ok){st.textContent='Error: '+(resp.error||'Failed');return;}var msgs=[];if(resp.added&&resp.added.length)msgs.push('Added '+resp.added.length);if(resp.renamed&&resp.renamed.length)msgs.push('Renamed '+resp.renamed.length);if(resp.removed&&resp.removed.length)msgs.push('Removed '+resp.removed.length+' ('+resp.unclassifiedCount+' tx unclassified)');st.textContent=msgs.length?'Saved. '+msgs.join(', ')+'.':'Saved.';setTimeout(function(){window.location.reload();},1500);}catch(e){st.textContent='Error: '+e.message;}
}
`

// Modal HTML rendered once on the Settings page. JS toggles .open.
export const CATEGORY_MODAL_HTML = `<div id="cat-modal" class="modal-backdrop">
  <div class="modal-card">
    <h3 id="cat-modal-title" class="modal-title"></h3>
    <div id="cat-modal-body" class="modal-body"></div>
    <div class="modal-actions">
      <button id="cat-modal-cancel" class="btn btn-secondary">Cancel</button>
      <button id="cat-modal-ok" class="btn btn-primary">Continue</button>
    </div>
  </div>
</div>`

// Production setup accordion HTML — sibling to the sandbox creds accordion.
export const PRODUCTION_INSTRUCTIONS_HTML = `<details>
  <summary class="accordion-summary">View production setup (real banks)</summary>
  <div class="accordion-body">
    <ol style="margin:0;padding-left:18px;color:#cbd5e1">
      <li>Sign up at <a href="https://teller.io" target="_blank" style="color:#3b82f6">teller.io</a> and create an application — copy the <code>Application ID</code>.</li>
      <li>Apply for production access in the Teller dashboard (free up to 100 accounts, requires ID verification).</li>
      <li>Download <code>certificate.pem</code> + <code>private_key.pem</code> — these mTLS certs authenticate every API call.</li>
      <li>In <a href="https://www.val.town/settings/environment-variables" target="_blank" style="color:#3b82f6">Val Town env vars</a>: set <code>TELLER_APP_ID</code>, <code>TELLER_ENV=production</code>, <code>TELLER_CERT</code>, <code>TELLER_KEY</code> (paste full PEMs).</li>
      <li>Reload and click <strong>Connect Bank</strong>.</li>
    </ol>
    <div class="muted" style="font-size:10px;margin-top:8px">PEMs stay server-side as env vars. <a href="https://teller.io/docs/guides/production" target="_blank" style="color:#3b82f6">Teller production docs →</a></div>
  </div>
</details>`

// ── PEM Reconstruction ──────────────────────────────────────────
// Val Town env vars strip newlines. This rebuilds valid PEM from flattened input.
export function fixPem(raw: string): string {
  if (raw.includes('\n')) return raw
  const beginMatch = raw.match(/-----BEGIN ([A-Z ]+)-----/)
  const endMatch = raw.match(/-----END ([A-Z ]+)-----/)
  if (!beginMatch || !endMatch) return raw
  const type = beginMatch[1]
  let b64 = raw
    .replace(`-----BEGIN ${type}-----`, '')
    .replace(`-----END ${type}-----`, '')
    .replace(/\s+/g, '')
  const lines: string[] = []
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64))
  }
  return `-----BEGIN ${type}-----\n${lines.join('\n')}\n-----END ${type}-----\n`
}

// ── Category Colors ─────────────────────────────────────────────
export const CAT_COLORS: Record<string, string> = {
  Housing: '#8b5cf6',
  Food: '#f97316',
  Transportation: '#3b82f6',
  Shopping: '#a855f7',
  Entertainment: '#ec4899',
  Health: '#ef4444',
  Subscriptions: '#6366f1',
  Bills: '#64748b',
  Travel: '#14b8a6',
  Investments: '#22d3ee',
  Transfers: '#475569',
  Salary: '#059669',
  Income: '#10b981',
  Gifts: '#f59e0b',
  Other: '#6b7280',
}

// ── HTML Shell ──────────────────────────────────────────────────
export function pageShell(title: string, activePath: string, body: string, scripts = ''): string {
  const nav = [
    { path: '/', label: 'Overview' },
    { path: '/ask', label: 'Ask' },
    { path: '/settings', label: 'Settings' },
  ]
    .map((n) => {
      const active = activePath === n.path
      return `<a href="${n.path}" style="padding:8px 16px;border-radius:8px;font-size:13px;font-weight:${active ? '600' : '400'};color:${active ? '#e8ecf2' : '#94a3b8'};background:${active ? '#1e2330' : 'transparent'};text-decoration:none">${n.label}</a>`
    })
    .join('')

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} — Spend Agent</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:Inter,sans-serif; background:#0a0d12; color:#e8ecf2; min-height:100vh; }
    .container { max-width:900px; margin:0 auto; padding:24px 20px; }
    .nav { display:flex; gap:4px; margin-bottom:32px; padding:4px; background:#0f1219; border-radius:12px; border:1px solid #1e2330; }
    .card { background:#0f1219; border:1px solid #1e2330; border-radius:12px; padding:20px; margin-bottom:16px; }
    .mono { font-family:"JetBrains Mono",monospace; }
    .muted { color:#64748b; }
    .green { color:#22c55e; }
    .red { color:#ef4444; }
    .right { text-align:right; }
    table { width:100%; border-collapse:collapse; }
    th, td { padding:8px 12px; text-align:left; font-size:13px; }
    th { color:#94a3b8; font-weight:500; font-size:11px; text-transform:uppercase; letter-spacing:0.5px; border-bottom:1px solid #1e2330; }
    .tx-row { border-bottom:1px solid #0f1219; }
    .tx-row:hover { background:#141820; }
    .pill { display:inline-block; padding:2px 8px; border-radius:9999px; font-size:11px; font-weight:500; }
    .btn { display:inline-block; padding:8px 16px; border-radius:8px; font-size:13px; font-weight:600; border:none; cursor:pointer; text-decoration:none; }
    .btn-primary { background:#3b82f6; color:white; }
    .btn-primary:hover { background:#2563eb; }
    .btn-secondary { background:#1e2330; color:#e8ecf2; border:1px solid #2d3548; }
    textarea, input[type=text], input[type=password], input[type=email] { width:100%; padding:10px 14px; background:#0a0d12; border:1px solid #1e2330; border-radius:8px; color:#e8ecf2; font-size:13px; font-family:inherit; outline:none; resize:vertical; }
    textarea:focus, input:focus { border-color:#3b82f6; }
    .badge { display:inline-flex; align-items:center; gap:4px; font-size:10px; padding:2px 6px; border-radius:4px; }
    .status-dot { width:6px; height:6px; border-radius:50%; display:inline-block; }
    .cat-row { display:flex; align-items:center; gap:8px; margin-bottom:6px; }
    .cat-color { width:32px; height:32px; border:1px solid #1e2330; border-radius:6px; padding:0; background:transparent; cursor:pointer; flex:0 0 32px; }
    .cat-color::-webkit-color-swatch-wrapper { padding:2px; }
    .cat-color::-webkit-color-swatch { border:none; border-radius:4px; }
    .modal-backdrop { position:fixed; inset:0; background:rgba(0,0,0,0.6); display:none; align-items:center; justify-content:center; z-index:1000; padding:20px; }
    .modal-backdrop.open { display:flex; }
    .modal-card { background:#0f1219; border:1px solid #1e2330; border-radius:12px; padding:24px; max-width:440px; width:100%; box-shadow:0 10px 40px rgba(0,0,0,0.5); }
    .modal-title { font-size:15px; font-weight:600; color:#e8ecf2; margin-bottom:8px; }
    .modal-body { font-size:13px; color:#94a3b8; margin-bottom:20px; line-height:1.5; }
    .modal-body ul { margin:8px 0 0 18px; }
    .modal-actions { display:flex; gap:8px; justify-content:flex-end; }
    .cat-input { flex:1; font-size:12px; padding:6px 10px; background:#0a0d12; border:1px solid #1e2330; border-radius:6px; color:#e2e8f0; }
    .btn-mini { font-size:11px; padding:4px 10px; }
    .accordion-summary { font-size:11px; color:#64748b; cursor:pointer; display:inline-block; padding:4px 10px; border:1px solid #1e2330; border-radius:6px; user-select:none; }
    .accordion-body { margin-top:8px; padding:10px 12px; background:#0a0d12; border:1px solid #1e2330; border-radius:6px; font-size:11px; line-height:1.7; }
    .accordion-body code { background:#1e2330; padding:1px 6px; border-radius:3px; }
    /* Stacked bar chart */
    .chart-container { display:flex; align-items:flex-end; gap:6px; padding:8px 0; overflow-x:auto; }
    .chart-bar-group { display:flex; flex-direction:column; align-items:center; min-width:40px; flex:1; }
    .chart-val { font-size:10px; color:#94a3b8; margin-bottom:4px; white-space:nowrap; }
    .chart-bar { display:flex; flex-direction:column; justify-content:flex-end; width:100%; border-radius:4px 4px 0 0; overflow:hidden; min-height:2px; }
    .chart-bar.active { outline:2px solid #3b82f6; outline-offset:1px; }
    .seg { width:100%; min-height:2px; }
    .chart-label { font-size:10px; color:#64748b; margin-top:4px; text-align:center; line-height:1.2; }
    .chart-label.active { color:#e8ecf2; font-weight:600; }
    .chart-legend { display:flex; flex-wrap:wrap; gap:12px; margin-top:12px; padding-top:12px; border-top:1px solid #1e2330; }
    .chart-legend-item { display:inline-flex; align-items:center; gap:4px; font-size:11px; color:#94a3b8; }
    .chart-legend-dot { width:8px; height:8px; border-radius:2px; display:inline-block; }
    /* Category accordion */
    .cat-group { border-bottom:1px solid #1e2330; }
    .cat-group:last-child { border-bottom:none; }
    .cat-header { display:flex; align-items:center; justify-content:space-between; padding:12px 4px; cursor:pointer; }
    .cat-header:hover { background:#141820; }
    .cat-left { display:flex; align-items:center; gap:8px; }
    .cat-dot { width:10px; height:10px; border-radius:3px; display:inline-block; }
    .cat-name { font-size:13px; font-weight:500; }
    .cat-count { font-size:11px; color:#64748b; background:#1e2330; padding:1px 6px; border-radius:4px; }
    .cat-right { display:flex; align-items:center; gap:12px; }
    .cat-bar-bg { width:80px; height:6px; background:#1e2330; border-radius:3px; overflow:hidden; }
    .cat-bar-fill { height:100%; border-radius:3px; }
    .cat-total { font-size:13px; font-weight:600; min-width:70px; text-align:right; }
    .cat-pct { font-size:11px; color:#64748b; min-width:32px; text-align:right; }
    .cat-chevron { font-size:10px; color:#64748b; transition:transform 0.15s; }
    .cat-txs { display:none; padding:0 4px 8px; }
    /* Transaction items */
    .tx-item { padding:8px 8px; border-bottom:1px solid #0f1219; cursor:pointer; }
    .tx-item:hover { background:#141820; }
    .tx-summary { display:flex; align-items:center; gap:8px; }
    .tx-date { font-size:11px; color:#64748b; min-width:50px; }
    .tx-desc { font-size:12px; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .tx-amt { font-size:12px; font-weight:500; color:#ef4444; }
    .tx-detail { display:none; padding:8px 0 4px 58px; }
    .tx-full-desc { font-size:11px; color:#94a3b8; margin-bottom:4px; }
    .tx-meta { display:flex; flex-direction:column; gap:4px; font-size:11px; color:#64748b; }
    .tx-reasoning { font-style:italic; color:#64748b; }
    .tx-actions { display:flex; align-items:center; gap:8px; margin-top:4px; }
    /* Ask page chips */
    .ask-chip { background:#0a0d12; border:1px solid #1e2330; color:#94a3b8; padding:6px 12px; border-radius:8px; font-size:12px; cursor:pointer; transition:all 0.15s; font-family:inherit; }
    .ask-chip:hover { border-color:#3b82f6; color:#e8ecf2; background:#0f1219; }
    /* Chat UI */
    .chat-wrapper { display:flex; flex-direction:column; height:calc(100vh - 160px); }
    .chat-messages { flex:1; overflow-y:auto; display:flex; flex-direction:column; }
    .chat-welcome { display:flex; flex-direction:column; align-items:center; justify-content:center; padding:60px 20px 40px; text-align:center; flex:1; }
    .chat-welcome-icon { width:48px; height:48px; border-radius:12px; background:rgba(59,130,246,0.1); border:1px solid rgba(59,130,246,0.2); display:flex; align-items:center; justify-content:center; margin-bottom:16px; font-size:22px; font-weight:600; color:#3b82f6; }
    .chat-chips { display:flex; flex-wrap:wrap; gap:8px; justify-content:center; max-width:520px; }
    .chat-msg { padding:20px 0; }
    .chat-msg + .chat-msg { border-top:1px solid rgba(30,35,48,0.5); }
    .chat-user-msg { display:flex; justify-content:flex-end; }
    .chat-user-bubble { background:#1e3a5f; border:1px solid #2d4a6f; border-radius:18px 18px 4px 18px; padding:10px 16px; max-width:75%; font-size:13px; line-height:1.5; }
    .chat-ai-msg { display:flex; gap:12px; align-items:flex-start; }
    .chat-ai-avatar { width:24px; height:24px; border-radius:6px; background:linear-gradient(135deg,#3b82f6,#8b5cf6); flex-shrink:0; margin-top:2px; }
    .chat-ai-content { flex:1; min-width:0; }
    .chat-prose { font-size:13px; line-height:1.7; color:#cbd5e1; }
    .chat-prose h1,.chat-prose h2,.chat-prose h3 { color:#e8ecf2; font-weight:600; margin:14px 0 6px; }
    .chat-prose h1 { font-size:15px; } .chat-prose h2 { font-size:14px; } .chat-prose h3 { font-size:13px; }
    .chat-prose h1:first-child,.chat-prose h2:first-child,.chat-prose h3:first-child { margin-top:0; }
    .chat-prose p { margin:0 0 8px; } .chat-prose p:last-child { margin-bottom:0; }
    .chat-prose strong { color:#e8ecf2; font-weight:600; }
    .chat-prose ul,.chat-prose ol { margin:6px 0 10px; padding-left:20px; }
    .chat-prose li { margin:3px 0; }
    .chat-prose code { background:#1e2330; padding:2px 6px; border-radius:4px; font-family:"JetBrains Mono",monospace; font-size:12px; color:#93c5fd; }
    .chat-prose pre { background:#0a0d12; border:1px solid #1e2330; border-radius:8px; padding:12px; margin:8px 0; overflow-x:auto; }
    .chat-prose pre code { background:none; padding:0; color:#cbd5e1; }
    .chat-prose hr { border:none; border-top:1px solid #1e2330; margin:12px 0; }
    .chat-input-wrap { flex-shrink:0; padding-top:16px; }
    .chat-input-box { display:flex; gap:8px; align-items:flex-end; padding:12px 16px; background:#0f1219; border:1px solid #1e2330; border-radius:12px; transition:border-color 0.15s; }
    .chat-input-box:focus-within { border-color:#2d3548; }
    .chat-input-box textarea { flex:1; background:transparent; border:none; color:#e8ecf2; font-size:13px; font-family:inherit; outline:none; resize:none; min-height:20px; max-height:120px; line-height:1.5; padding:0; }
    .chat-send-btn { background:#3b82f6; border:none; border-radius:8px; width:32px; height:32px; cursor:pointer; display:flex; align-items:center; justify-content:center; transition:background 0.15s; flex-shrink:0; }
    .chat-send-btn:hover { background:#2563eb; }
    .chat-send-btn:disabled { background:#1e2330; cursor:not-allowed; opacity:0.5; }
    @keyframes pulse-dot { 0%,80%,100%{opacity:0.3;transform:scale(0.8)} 40%{opacity:1;transform:scale(1)} }
    .thinking-dots { display:flex; gap:4px; padding:4px 0; }
    .thinking-dot { width:6px; height:6px; border-radius:50%; background:#64748b; animation:pulse-dot 1.4s ease-in-out infinite; }
    .thinking-dot:nth-child(2) { animation-delay:0.2s; }
    .thinking-dot:nth-child(3) { animation-delay:0.4s; }
  </style>
</head>
<body>
  <div class="container">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
      <h2 style="font-size:18px;font-weight:700">Spend Agent</h2>
    </div>
    <div class="nav">${nav}</div>
    ${body}
  </div>
  ${scripts}
</body>
</html>`
}
