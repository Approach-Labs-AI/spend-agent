// Spend Agent — Classification Drawer UI
// Extracted to stay under Val Town's 80K char file limit.
import { fmt, escHtml, CAT_COLORS } from './lib.ts'

type UncTx = {
  id: string
  date: string
  description: string
  abs_amount: number
  account_name: string
  institution: string
}

export function classifyDrawerHtml(
  uncCount: number,
  uncTxs: UncTx[],
  currentPrompt: string
): { banner: string; drawer: string; scripts: string } {
  const banner =
    uncCount > 0
      ? `<div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:#1a1500;border:1px solid #854d0e;border-radius:8px;margin-bottom:16px;cursor:pointer" onclick="openClassifyDrawer()">
        <span style="font-size:13px">${uncCount} unclassified transaction${uncCount > 1 ? 's' : ''}</span>
        <span style="font-size:12px;color:#f59e0b">Review &amp; Classify &#9654;</span>
      </div>`
      : ''

  const drawer = `
    <div id="classify-overlay" onclick="closeClassifyDrawer()" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:998"></div>
    <div id="classify-drawer" style="display:none;position:fixed;top:0;right:0;bottom:0;width:min(480px,90vw);background:#0d1017;border-left:1px solid #1e2330;z-index:999;overflow-y:auto;transition:transform .2s">
      <div style="padding:16px 20px;border-bottom:1px solid #1e2330;display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;background:#0d1017;z-index:1">
        <span style="font-size:15px;font-weight:600">Classify Transactions</span>
        <button onclick="closeClassifyDrawer()" style="background:none;border:none;color:#6b7280;font-size:20px;cursor:pointer;padding:4px">&times;</button>
      </div>

      <div id="drawer-step-list" style="padding:16px 20px">
        <div class="muted" style="font-size:12px;margin-bottom:12px">${uncCount} unclassified transaction${uncCount > 1 ? 's' : ''}</div>
        <div id="drawer-tx-list" style="max-height:300px;overflow-y:auto;border:1px solid #1e2330;border-radius:8px;margin-bottom:16px"></div>
        <div style="margin-bottom:12px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
            <label class="muted" style="font-size:11px;text-transform:uppercase;letter-spacing:0.5px">Classification Prompt</label>
            <button onclick="savePrompt()" id="drawer-save-prompt-btn" class="muted" style="display:none;background:none;border:none;font-size:11px;cursor:pointer;color:#22c55e;font-weight:500">Save</button>
          </div>
          <textarea id="drawer-prompt" oninput="onPromptEdit()" style="width:100%;min-height:160px;background:#0a0d12;border:1px solid #1e2330;color:#e8ecf2;border-radius:8px;padding:10px;font-size:11px;font-family:monospace;resize:vertical;box-sizing:border-box"></textarea>
        </div>
        <button onclick="runPreview()" id="drawer-preview-btn" class="btn btn-primary" style="width:100%;padding:10px;font-size:13px">Preview Classification</button>
      </div>

      <div id="drawer-step-preview" style="display:none;padding:16px 20px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <span style="font-size:13px;font-weight:600">Preview Results</span>
          <span id="preview-count" class="muted" style="font-size:11px"></span>
        </div>
        <div id="drawer-preview-list" style="max-height:340px;overflow-y:auto;border:1px solid #1e2330;border-radius:8px;margin-bottom:16px"></div>
        <div style="margin-bottom:12px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
            <label class="muted" style="font-size:11px;text-transform:uppercase;letter-spacing:0.5px">Classification Prompt</label>
            <button onclick="savePrompt()" id="preview-save-prompt-btn" class="muted" style="display:none;background:none;border:none;font-size:11px;cursor:pointer;color:#22c55e;font-weight:500">Save</button>
          </div>
          <textarea id="preview-prompt" oninput="onPreviewPromptEdit()" style="width:100%;min-height:120px;background:#0a0d12;border:1px solid #1e2330;color:#e8ecf2;border-radius:8px;padding:10px;font-size:11px;font-family:monospace;resize:vertical;box-sizing:border-box"></textarea>
        </div>
        <div style="display:flex;gap:8px">
          <button onclick="retryFromPreview()" id="drawer-retry-btn" class="btn btn-secondary" style="flex:1;padding:10px;font-size:12px">&#8635; Retry</button>
          <button onclick="approveResults()" id="drawer-approve-btn" class="btn btn-primary" style="flex:1;padding:10px;font-size:13px">Approve All</button>
        </div>
      </div>
    </div>`

  const escapedTxs = JSON.stringify(uncTxs)
  const escapedPrompt = JSON.stringify(currentPrompt)
  const escapedColors = JSON.stringify(CAT_COLORS)

  const scripts = `
    var uncTxData = ${escapedTxs};
    var previewResults = null;
    var drawerPrompt = ${escapedPrompt};
    var originalPrompt = ${escapedPrompt};
    var catColors = ${escapedColors};

    function getCatColor(cat) {
      return catColors[cat] || '#6b7280';
    }

    function openClassifyDrawer() {
      document.getElementById('classify-overlay').style.display = 'block';
      document.getElementById('classify-drawer').style.display = 'block';
      document.getElementById('drawer-step-list').style.display = 'block';
      document.getElementById('drawer-step-preview').style.display = 'none';
      document.getElementById('drawer-prompt').value = drawerPrompt;
      renderTxList();
    }
    function closeClassifyDrawer() {
      document.getElementById('classify-overlay').style.display = 'none';
      document.getElementById('classify-drawer').style.display = 'none';
    }
    function onPromptEdit() {
      var btn = document.getElementById('drawer-save-prompt-btn');
      var changed = document.getElementById('drawer-prompt').value !== originalPrompt;
      btn.style.display = changed ? 'inline' : 'none';
    }
    function onPreviewPromptEdit() {
      var btn = document.getElementById('preview-save-prompt-btn');
      var changed = document.getElementById('preview-prompt').value !== originalPrompt;
      btn.style.display = changed ? 'inline' : 'none';
    }
    async function savePrompt() {
      var promptEl = document.getElementById('drawer-prompt') || document.getElementById('preview-prompt');
      var val = promptEl.value;
      var btns = [document.getElementById('drawer-save-prompt-btn'), document.getElementById('preview-save-prompt-btn')];
      btns.forEach(function(b) { if (b) b.textContent = 'Saving...'; });
      try {
        await fetch('/save-prompt', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({prompt: val}) });
        originalPrompt = val;
        btns.forEach(function(b) { if (b) { b.style.display = 'none'; b.textContent = 'Save'; } });
        // Sync both textareas
        var dp = document.getElementById('drawer-prompt');
        var pp = document.getElementById('preview-prompt');
        if (dp) dp.value = val;
        if (pp) pp.value = val;
      } catch(e) { btns.forEach(function(b) { if (b) b.textContent = 'Error'; }); }
    }
    function renderTxList() {
      var el = document.getElementById('drawer-tx-list');
      if (uncTxData.length === 0) { el.innerHTML = '<div class="muted" style="padding:16px;text-align:center">No unclassified transactions</div>'; return; }
      el.innerHTML = uncTxData.map(function(tx) {
        var d = new Date(tx.date + 'T12:00:00').toLocaleDateString('en-US', {month:'short',day:'numeric'});
        return '<div style="padding:8px 12px;border-bottom:1px solid #1e2330;display:flex;justify-content:space-between;align-items:center">' +
          '<div style="flex:1;min-width:0"><div style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + tx.description.slice(0,45) + '</div>' +
          '<div class="muted" style="font-size:10px">' + d + ' \\u00b7 ' + (tx.account_name || '') + '</div></div>' +
          '<span class="mono" style="font-size:12px;margin-left:8px;flex-shrink:0">$' + tx.abs_amount.toFixed(2) + '</span></div>';
      }).join('');
    }
    async function runPreview() {
      var btn = document.getElementById('drawer-preview-btn');
      btn.textContent = 'Classifying...'; btn.disabled = true;
      try {
        var promptVal = document.getElementById('drawer-prompt').value;
        var body = {};
        if (promptVal !== originalPrompt) {
          body.prompt = promptVal;
        }
        var res = await fetch('/preview-classify', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
        var data = await res.json();
        if (data.error) { btn.textContent = 'Error: ' + data.error; btn.disabled = false; return; }
        previewResults = data.results;
        drawerPrompt = promptVal;
        renderPreview(data);
        document.getElementById('drawer-step-list').style.display = 'none';
        document.getElementById('drawer-step-preview').style.display = 'block';
        document.getElementById('preview-prompt').value = promptVal;
      } catch(e) { alert('Error: ' + e.message); }
      btn.textContent = 'Preview Classification'; btn.disabled = false;
    }
    async function retryFromPreview() {
      var btn = document.getElementById('drawer-retry-btn');
      btn.textContent = 'Classifying...'; btn.disabled = true;
      try {
        var promptVal = document.getElementById('preview-prompt').value;
        var body = {};
        if (promptVal !== originalPrompt) {
          body.prompt = promptVal;
        }
        var res = await fetch('/preview-classify', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
        var data = await res.json();
        if (data.error) { btn.textContent = 'Error: ' + data.error; btn.disabled = false; return; }
        previewResults = data.results;
        drawerPrompt = promptVal;
        // Sync prompt back to list step
        document.getElementById('drawer-prompt').value = promptVal;
        renderPreview(data);
      } catch(e) { alert('Error: ' + e.message); }
      btn.textContent = '\\u21bb Retry'; btn.disabled = false;
    }
    function renderPreview(data) {
      document.getElementById('preview-count').textContent = data.results.length + ' classified' + (data.errors.length ? ', ' + data.errors.length + ' errors' : '');
      var el = document.getElementById('drawer-preview-list');
      el.innerHTML = data.results.map(function(r) {
        var d = new Date(r.date + 'T12:00:00').toLocaleDateString('en-US', {month:'short',day:'numeric'});
        var conf = r.confidence >= 0.7 ? '#22c55e' : '#f59e0b';
        var catColor = getCatColor(r.category);
        return '<div style="padding:10px 12px;border-bottom:1px solid #1e2330">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">' +
          '<span style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0">' + r.description.slice(0,40) + '</span>' +
          '<span class="mono" style="font-size:12px;margin-left:8px;flex-shrink:0">$' + r.abs_amount.toFixed(2) + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:8px">' +
          '<span style="font-size:11px;font-weight:600;color:' + catColor + ';background:' + catColor + '20;border:1px solid ' + catColor + '40;padding:2px 8px;border-radius:9999px">' + r.category + '</span>' +
          '<span style="font-size:10px;color:' + conf + '">' + Math.round(r.confidence * 100) + '%</span>' +
          '<span class="muted" style="font-size:10px;flex:1">' + (r.reasoning || '').slice(0,60) + '</span></div></div>';
      }).join('');
    }
    function backToList() {
      document.getElementById('drawer-step-list').style.display = 'block';
      document.getElementById('drawer-step-preview').style.display = 'none';
    }
    async function approveResults() {
      if (!previewResults || previewResults.length === 0) return;
      var btn = document.getElementById('drawer-approve-btn');
      btn.textContent = 'Saving...'; btn.disabled = true;
      try {
        var promptEl = document.getElementById('preview-prompt');
        var body = { results: previewResults };
        if (promptEl.value !== originalPrompt) body.prompt = promptEl.value;
        var res = await fetch('/approve-classify', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
        var data = await res.json();
        btn.textContent = data.applied + ' applied!';
        setTimeout(function() { location.reload(); }, 1000);
      } catch(e) { btn.textContent = 'Error'; btn.disabled = false; }
    }`

  return { banner, drawer, scripts }
}
