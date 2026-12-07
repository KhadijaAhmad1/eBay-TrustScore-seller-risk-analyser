/**
 * eBay TrustScore — Popup Script
 * Shows the report for the active tab. Optional AI summary via Claude,
 * OpenAI, Gemini or any OpenAI-compatible endpoint, using the user's own key.
 */

const BREAKDOWN_LABELS = {
  feedbackVolume:     'Feedback Volume',
  feedbackRate:       'Positive Rate',
  accountAge:         'Account Age',
  listingQuality:     'Listing Quality',
  deliveryComplaints: 'Delivery Record',
};

const PROVIDER_META = {
  claude: { label: 'CLAUDE',     dotClass: 'claude', defaultModel: 'claude-sonnet-5-5' },
  openai: { label: 'OPENAI',     dotClass: 'openai', defaultModel: 'gpt-5-mini' },
  gemini: { label: 'GEMINI',     dotClass: 'gemini', defaultModel: 'gemini-2.5-flash' },
  custom: { label: 'CUSTOM LLM', dotClass: 'custom', defaultModel: 'llama3' },
};

const PROVIDER_ORIGINS = {
  claude: ['https://api.anthropic.com/*'],
  openai: ['https://api.openai.com/*'],
  gemini: ['https://generativelanguage.googleapis.com/*'],
};

const $ = id => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function getItemId(url) {
  const m = String(url || '').match(/\/itm\/(?:[^/?#]+\/)?(\d{9,})/);
  return m ? m[1] : null;
}

// ── SETTINGS TAB ────────────────────────────────────────────────────────────
let selectedProvider = 'claude';

const FIELD_IDS = {
  claudeKey: 'cfgClaudeKey', claudeModel: 'cfgClaudeModel',
  openaiKey: 'cfgOpenaiKey', openaiModel: 'cfgOpenaiModel',
  geminiKey: 'cfgGeminiKey', geminiModel: 'cfgGeminiModel',
  customUrl: 'cfgCustomUrl', customKey: 'cfgCustomKey', customModel: 'cfgCustomModel',
};

function originsFor(cfg) {
  if (cfg.provider !== 'custom') return PROVIDER_ORIGINS[cfg.provider] || [];
  try {
    const u = new URL(cfg.customUrl || 'http://localhost:11434/v1');
    return [`${u.protocol}//${u.hostname}/*`];
  } catch (e) {
    return [];
  }
}

function initSettingsTab() {
  chrome.storage.local.get(['ts_ai_config'], (res) => {
    const cfg = res.ts_ai_config || {};
    $('aiEnabledToggle').checked = !!cfg.enabled;
    if (cfg.provider && PROVIDER_META[cfg.provider]) selectedProvider = cfg.provider;
    switchProviderUI(selectedProvider);
    for (const [key, id] of Object.entries(FIELD_IDS)) {
      if (cfg[key]) $(id).value = cfg[key];
    }
  });

  document.querySelectorAll('.p-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedProvider = btn.dataset.p;
      switchProviderUI(selectedProvider);
    });
  });

  document.querySelectorAll('.eye-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const inp = $(btn.dataset.t);
      inp.type = inp.type === 'password' ? 'text' : 'password';
      btn.textContent = inp.type === 'password' ? '👁' : '🙈';
    });
  });

  $('saveSettingsBtn').addEventListener('click', async () => {
    const cfg = { enabled: $('aiEnabledToggle').checked, provider: selectedProvider };
    for (const [key, id] of Object.entries(FIELD_IDS)) cfg[key] = $(id).value.trim();

    const err = $('saveErr');
    err.classList.add('hidden');

    // Ask Chrome for permission to call the provider (must run inside the click).
    if (cfg.enabled) {
      const origins = originsFor(cfg);
      if (cfg.provider === 'custom' && origins.length === 0) {
        err.textContent = 'Enter a valid base URL for the custom provider.';
        err.classList.remove('hidden');
        return;
      }
      try {
        const granted = origins.length === 0 || await chrome.permissions.request({ origins });
        if (!granted) {
          err.textContent = 'Permission to contact the provider was declined, so AI summaries stay off.';
          err.classList.remove('hidden');
          cfg.enabled = false;
          $('aiEnabledToggle').checked = false;
        }
      } catch (e) {
        err.textContent = `Could not request permission: ${e.message}`;
        err.classList.remove('hidden');
        return;
      }
    }

    chrome.storage.local.set({ ts_ai_config: cfg }, () => {
      const ok = $('saveOk');
      ok.classList.remove('hidden');
      setTimeout(() => ok.classList.add('hidden'), 2000);
    });
  });
}

function switchProviderUI(p) {
  document.querySelectorAll('.pcfg').forEach(el => el.classList.add('hidden'));
  const target = $(`pcfg${p.charAt(0).toUpperCase()}${p.slice(1)}`);
  if (target) target.classList.remove('hidden');
  document.querySelectorAll('.p-btn').forEach(b => b.classList.toggle('active', b.dataset.p === p));
}

// ── TAB SWITCHING ───────────────────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll('.htab').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      document.querySelectorAll('.htab').forEach(t => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.tab-content').forEach(tc => {
        tc.classList.toggle('hidden', !tc.id.toLowerCase().includes(target));
      });
    });
  });
}

// ── AI SUMMARY ──────────────────────────────────────────────────────────────
function buildPrompt(report, d) {
  const flagList = report.flags.map(f => `- [${f.type.toUpperCase()}] ${f.message}`).join('\n');
  const bdList = Object.entries(report.breakdown)
    .filter(([, v]) => v)
    .map(([k, v]) => `- ${BREAKDOWN_LABELS[k] || v.label}: ${v.score}/${v.max}${v.confirmed === false ? ' (estimated, data not available)' : ''}`)
    .join('\n');
  const sr = d?.starRatings || {};
  const stars = Object.entries(sr).map(([k, v]) => `${k} ${v}/5`).join(', ');

  return `You are an eBay buyer-safety assistant. Using only the data below, write 2-3 plain-English sentences of practical guidance for a buyer deciding whether to purchase. Do not invent facts that are not in the data. Mention if important data was unavailable. No markdown, no bullet points.

SELLER DATA:
- Feedback count: ${d?.feedbackCount != null ? d.feedbackCount : 'not available'}
- Positive feedback: ${d?._feedbackPercentConfirmed ? d.feedbackPercent + '%' : 'not available'}
- Member since: ${d?._accountAgeConfirmed ? (d.memberSinceText || `${d.accountAgeDays} days`) : 'not available'}
- Detailed seller ratings: ${stars || 'not available'}
- Item location: ${d?.itemLocation || 'not available'}
- Business seller: ${d?.isBusiness ? 'yes' : 'no or unknown'}
- Price: not compared with market prices

RISK SCORE: ${report.score}/100 (${report.riskLabel})
BREAKDOWN:
${bdList}
FLAGS:
${flagList || 'None'}

Your 2-3 sentence buyer guidance:`;
}

async function readError(res) {
  const e = await res.json().catch(() => ({}));
  return e?.error?.message || e?.message || `HTTP ${res.status}`;
}

async function fetchAISummary(cfg, report, sellerData) {
  const prompt = buildPrompt(report, sellerData);
  const model = cfg[`${cfg.provider}Model`] || PROVIDER_META[cfg.provider]?.defaultModel;

  if (cfg.provider === 'claude') {
    if (!cfg.claudeKey) throw new Error('No Anthropic API key saved.');
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': cfg.claudeKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({ model, max_tokens: 300, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  }

  if (cfg.provider === 'openai') {
    if (!cfg.openaiKey) throw new Error('No OpenAI API key saved.');
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.openaiKey}` },
      // max_completion_tokens works for both reasoning and non-reasoning models;
      // the headroom covers reasoning tokens.
      body: JSON.stringify({ model, max_completion_tokens: 1200, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    return (data.choices?.[0]?.message?.content || '').trim();
  }

  if (cfg.provider === 'gemini') {
    if (!cfg.geminiKey) throw new Error('No Google API key saved.');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.geminiKey },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 1024 } }),
    });
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    return (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
  }

  if (cfg.provider === 'custom') {
    const base = (cfg.customUrl || 'http://localhost:11434/v1').replace(/\/$/, '');
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.customKey) headers.Authorization = `Bearer ${cfg.customKey}`;
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST', headers,
      body: JSON.stringify({ model, max_tokens: 300, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    return (data.choices?.[0]?.message?.content || '').trim();
  }

  return '';
}

function renderSummary(report) {
  const dot = $('aiDot');
  const lbl = $('aiHdrLabel');
  const body = $('summaryBox');

  const showHeuristic = (note) => {
    dot.className = 'ai-dot';
    lbl.textContent = 'SUMMARY';
    body.textContent = report.summary || '—';
    if (note) {
      const n = document.createElement('div');
      n.className = 'ai-error';
      n.textContent = note;
      body.appendChild(n);
    }
  };

  chrome.storage.local.get(['ts_ai_config'], async (res) => {
    const cfg = res.ts_ai_config || {};
    const pm = PROVIDER_META[cfg.provider];
    if (!cfg.enabled || !pm) { showHeuristic(); return; }

    dot.className = `ai-dot ${pm.dotClass}`;
    lbl.textContent = `${pm.label} SUMMARY`;
    body.innerHTML = '<div class="thinking"><span></span><span></span><span></span></div>';

    try {
      const text = await fetchAISummary(cfg, report, report.sellerData);
      if (!text) throw new Error('The provider returned an empty response.');
      body.textContent = '';
      const cursor = document.createElement('span');
      cursor.className = 'stream-cursor';
      body.appendChild(cursor);
      let i = 0;
      const iv = setInterval(() => {
        if (i < text.length) { body.insertBefore(document.createTextNode(text[i]), cursor); i++; }
        else { cursor.remove(); clearInterval(iv); }
      }, 14);
    } catch (err) {
      showHeuristic(`AI summary unavailable: ${err.message} Check your key and model in the AI ⚙ tab.`);
    }
  });
}

// ── REPORT RENDERING ────────────────────────────────────────────────────────
function renderReport(report) {
  const { score, riskLevel, riskLabel, flags, breakdown, sellerData } = report;

  const circumference = 314;
  const ringFill = $('ringFill');
  const colors = { low: '#10b981', medium: '#f59e0b', high: '#ef4444', critical: '#dc2626' };
  ringFill.style.stroke = colors[riskLevel] || '#6b7280';
  setTimeout(() => { ringFill.style.strokeDashoffset = circumference - (score / 100) * circumference; }, 100);
  animateNumber($('scoreNum'), 0, score, 800);

  const pill = $('riskPill');
  pill.textContent = riskLabel;
  pill.className = `risk-pill ${riskLevel}`;
  $('scoreItemTitle').textContent = sellerData?.title || 'eBay listing';

  renderSummary(report);

  const breakdownEl = $('breakdown');
  breakdownEl.innerHTML = '';
  // Fixed order: storage can return object keys sorted alphabetically.
  for (const key of Object.keys(BREAKDOWN_LABELS)) {
    const val = breakdown[key];
    if (!val) continue; // price is not scored
    const pct = Math.round((val.score / val.max) * 100);
    const color = pct >= 75 ? '#10b981' : pct >= 50 ? '#f59e0b' : '#ef4444';
    const row = document.createElement('div');
    row.className = 'bd-row';
    const est = val.confirmed === false ? ' <span title="Estimated: data not available" style="opacity:.5">~</span>' : '';
    row.innerHTML = `
      <span class="bd-label">${escapeHtml(BREAKDOWN_LABELS[key] || val.label || key)}${est}</span>
      <div class="bd-track"><div class="bd-fill" style="background:${color}" data-width="${pct}%"></div></div>
      <span class="bd-pts">${Number(val.score)}/${Number(val.max)}</span>`;
    breakdownEl.appendChild(row);
  }
  setTimeout(() => {
    breakdownEl.querySelectorAll('.bd-fill').forEach(el => { el.style.width = el.dataset.width; });
  }, 200);

  const flagsList = $('flagsList');
  const flagsLabel = $('flagsLabel');
  flagsList.innerHTML = '';
  if (flags?.length) {
    flagsLabel.style.display = 'block';
    for (const flag of flags) {
      const item = document.createElement('div');
      item.className = `flag-item ${flag.type}`;
      const icon = document.createElement('span');
      icon.className = 'flag-icon';
      icon.textContent = flag.type === 'danger' ? '⚠' : flag.type === 'warning' ? '●' : 'ℹ';
      const text = document.createElement('span');
      text.textContent = flag.message;
      item.append(icon, text);
      flagsList.appendChild(item);
    }
  } else {
    flagsLabel.style.display = 'none';
  }

  show('stateReport');
}

// ── MAIN ────────────────────────────────────────────────────────────────────
function getReport(tabId) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage({ type: 'GET_REPORT', tabId }, (res) => {
      resolve(chrome.runtime.lastError ? null : res?.report || null);
    });
  });
}

async function init() {
  initTabs();
  initSettingsTab();
  $('versionLabel').textContent = `eBay TrustScore v${chrome.runtime.getManifest().version}`;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const itemId = getItemId(tab?.url);
  const isListing = itemId && /^https:\/\/www\.ebay\.(co\.uk|com)\//.test(tab.url);
  if (!isListing) { show('stateNoListing'); return; }

  show('stateLoading');

  // The content script waits for eBay to render before scoring, so the
  // report may not exist yet if the popup is opened straight away.
  for (let attempt = 0; attempt < 12; attempt++) {
    const report = await getReport(tab.id);
    if (report && (!report.itemId || report.itemId === itemId)) { renderReport(report); return; }
    await new Promise(r => setTimeout(r, 500));
  }

  $('emptySub').textContent = 'TrustScore could not read this listing. Try reloading the page.';
  show('stateNoListing');
}

function animateNumber(el, from, to, duration) {
  const start = performance.now();
  function update(now) {
    const progress = Math.min((now - start) / duration, 1);
    const ease = 1 - Math.pow(1 - progress, 3);
    el.textContent = Math.round(from + (to - from) * ease);
    if (progress < 1) requestAnimationFrame(update);
  }
  requestAnimationFrame(update);
}

function show(stateId) {
  ['stateNoListing', 'stateLoading', 'stateReport'].forEach(id => {
    const el = $(id);
    if (el) el.classList.toggle('hidden', id !== stateId);
  });
}

document.addEventListener('DOMContentLoaded', init);
