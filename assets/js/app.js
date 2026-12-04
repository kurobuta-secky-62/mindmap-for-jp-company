/**
 * 日本上場企業 マインドマップ & 株価・四季報ダッシュボード メインコントローラー
 */
(function () {
  "use strict";

  const STORAGE_KEYS = {
    theme: "jpmm_theme",
    recent: "jpmm_recent_codes",
    memoPrefix: "jpmm_memo_",
    customNodesPrefix: "jpmm_custom_nodes_",
  };

  const SEGMENT_COLORS = ["#2563eb", "#0891b2", "#7c3aed", "#059669", "#d97706", "#db2777", "#475569"];

  // State
  let currentData = null;
  let currentPeriod = "1y";
  let currentChartStyle = "line";
  let currentSecondaryAxis = "volume";
  let currentPriceHistory = [];
  let mindMap = null;
  let suggestTimer = null;
  let suggestAbort = null;
  let activeSuggestIndex = -1;
  let suggestItems = [];
  let lastSuggestQuery = "";
  let isImeComposing = false;

  // GitHub Pages (静的JSONモード) / ローカルFastAPI (ライブAPIモード) 自動判定用
  let hasLiveApi = false;
  let stocksIndex = [];
  let datasetMeta = null;
  const staticCompanyCache = new Map();
  let modeReadyPromise = null;

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function fmtYen(v, decimals = 1) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    return Number(v).toLocaleString("ja-JP", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function fmtOku(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    const abs = Math.abs(v);
    const sign = v < 0 ? "-" : "";
    if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}兆円`;
    if (abs >= 1e8) return `${sign}${Math.round(abs / 1e8).toLocaleString("ja-JP")}億円`;
    if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString("ja-JP")}万円`;
    return `${sign}${Math.round(abs).toLocaleString("ja-JP")}円`;
  }

  function fmtNum(v, suffix = "", decimals = 2) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    return `${Number(v).toLocaleString("ja-JP", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}${suffix}`;
  }

  function fmtInt(v, suffix = "") {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    return `${Math.round(v).toLocaleString("ja-JP")}${suffix}`;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------------- Static Dataset & Runtime Mode Detection ---------------- */
  function toHalfWidth(str) {
    return String(str || "")
      .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/　/g, " ");
  }

  function kataToHira(str) {
    return String(str || "").replace(/[\u30a1-\u30f6]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x60)
    );
  }

  function extractJpCode(raw) {
    const cleaned = toHalfWidth(raw).trim().toUpperCase();
    const m = cleaned.match(/^([0-9][0-9A-Z]{3})(?:\.T)?(?:\s+|$)/);
    return m ? m[1] : null;
  }

  async function initRuntimeMode() {
    // 1. 静的インデックス (./data/stocks_index.json) とメタ情報を先読み
    const loadStaticIndex = async () => {
      try {
        const [idxRes, metaRes] = await Promise.all([
          fetch("./data/stocks_index.json"),
          fetch("./data/meta.json").catch(() => null),
        ]);
        if (idxRes && idxRes.ok) {
          stocksIndex = await idxRes.json();
        }
        if (metaRes && metaRes.ok) {
          datasetMeta = await metaRes.json();
          const badge = $("datasetBadge");
          if (badge && datasetMeta?.company_count) {
            badge.textContent = `日本上場企業（主要${datasetMeta.company_count}社収録・更新: ${datasetMeta.updated_at}）`;
          }
        }
      } catch {
        // ignore if static dataset not present
      }
    };

    // 2. ローカル FastAPI バックエンドが利用可能か判定（github.io では静的モード直行）
    const checkLiveApi = async () => {
      const host = window.location.hostname || "";
      const isStaticHost =
        window.location.protocol === "file:" ||
        host.endsWith(".github.io") ||
        host.endsWith(".pages.dev") ||
        host.endsWith(".netlify.app");
      if (isStaticHost) {
        hasLiveApi = false;
        return;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1200);
      try {
        const res = await fetch("./api/health", { signal: ctrl.signal });
        if (res.ok) {
          const j = await res.json();
          hasLiveApi = j && j.status === "ok";
        }
      } catch {
        hasLiveApi = false;
      } finally {
        clearTimeout(timer);
      }
    };

    await Promise.all([loadStaticIndex(), checkLiveApi()]);
  }

  function searchStaticIndex(query, limit = 10) {
    if (!stocksIndex.length) return [];
    const raw = (query || "").trim();
    if (!raw) return stocksIndex.slice(0, limit);

    const codePrefix = toHalfWidth(raw).trim().toUpperCase().replace(/\.T$/, "");
    const headCode = extractJpCode(raw);
    const normQ = kataToHira(toHalfWidth(raw).toLowerCase());

    const scored = [];
    for (const item of stocksIndex) {
      const code = String(item.code || "").toUpperCase();
      const nameNorm = kataToHira(toHalfWidth(item.name || "").toLowerCase());
      const yomiNorm = kataToHira(toHalfWidth(item.yomi || "").toLowerCase());
      const secNorm = kataToHira(toHalfWidth(item.sector || "").toLowerCase());

      let score = 0;
      if (headCode && code === headCode) score = 100;
      else if (code === codePrefix) score = 98;
      else if (codePrefix && /^[0-9A-Z]+$/.test(codePrefix) && code.startsWith(codePrefix)) score = 90;
      else if (nameNorm.startsWith(normQ)) score = 85;
      else if (nameNorm.includes(normQ)) score = 75;
      else if (yomiNorm && yomiNorm.includes(normQ)) score = 70;
      else if (secNorm && secNorm.includes(normQ)) score = 50;

      if (score > 0) {
        scored.push({ score, item });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.item);
  }

  function sliceHistoryByPeriod(data, period) {
    const hist1y = Array.isArray(data?.price_history) ? data.price_history : [];
    const hist5y = Array.isArray(data?.price_history_5y) ? data.price_history_5y : [];
    const hist50y = Array.isArray(data?.price_history_50y) ? data.price_history_50y : [];

    if (period === "50y") return hist50y.length ? hist50y : (hist5y.length ? hist5y : hist1y);
    if (period === "5y") return hist5y.length ? hist5y : hist1y;
    if (period === "3y") {
      if (hist5y.length) return hist5y.slice(-156);
      return hist1y;
    }
    if (period === "1y") return hist1y;

    const daysMap = { "1mo": 22, "3mo": 64, "6mo": 128 };
    const count = daysMap[period] || hist1y.length;
    return hist1y.slice(-count);
  }

  /* ---------------- Theme ---------------- */
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    const theme = saved || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    applyTheme(theme);

    $("themeToggle").addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next);
      localStorage.setItem(STORAGE_KEYS.theme, next);
      if (mindMap && currentData) mindMap.render();
      if (currentData) redrawCharts();
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    $("themeIcon").textContent = theme === "dark" ? "☀️" : "🌙";
  }

  /* ---------------- Recent History ---------------- */
  function getRecent() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.recent) || "[]");
    } catch {
      return [];
    }
  }

  function saveRecent(code, name) {
    const list = getRecent().filter((item) => item.code !== code);
    list.unshift({ code, name: name.slice(0, 12) });
    localStorage.setItem(STORAGE_KEYS.recent, JSON.stringify(list.slice(0, 6)));
    renderRecentChips();
  }

  function renderRecentChips() {
    const list = getRecent();
    const wrap = $("recentWrap");
    const container = $("recentChips");
    if (!list.length) {
      wrap.classList.add("hidden");
      return;
    }
    wrap.classList.remove("hidden");
    container.innerHTML = list
      .map(
        (item) =>
          `<button type="button" class="chip" data-code="${escapeHtml(item.code)}"><b>${escapeHtml(item.code)}</b> ${escapeHtml(item.name)}</button>`
      )
      .join("");
  }

  /* ---------------- Custom MindMap Nodes Persistence ---------------- */
  function getSavedCustomNodes(code) {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.customNodesPrefix + code) || "[]");
    } catch {
      return [];
    }
  }

  function saveCustomNodeEntry(code, parentId, node) {
    const list = getSavedCustomNodes(code);
    list.push({ parentId, node });
    localStorage.setItem(STORAGE_KEYS.customNodesPrefix + code, JSON.stringify(list));
  }

  function removeCustomNodeEntry(code, nodeId) {
    const list = getSavedCustomNodes(code).filter((item) => item.node.id !== nodeId);
    localStorage.setItem(STORAGE_KEYS.customNodesPrefix + code, JSON.stringify(list));
  }

  function applyCustomNodesToTree(root, code) {
    const saved = getSavedCustomNodes(code);
    if (!saved.length) return root;
    const findNode = (id, cur) => {
      if (cur.id === id) return cur;
      for (const ch of cur.children || []) {
        const f = findNode(id, ch);
        if (f) return f;
      }
      return null;
    };
    saved.forEach(({ parentId, node }) => {
      const target = findNode(parentId, root) || root;
      if (!target.children) target.children = [];
      target.children.push(node);
    });
    return root;
  }

  /* ---------------- Search & Suggest ---------------- */
  function highlightMatch(text, query) {
    const safeText = escapeHtml(text);
    const q = (query || "").trim();
    if (!q) return safeText;
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    if (idx === -1) return safeText;
    const before = escapeHtml(text.slice(0, idx));
    const mid = escapeHtml(text.slice(idx, idx + q.length));
    const after = escapeHtml(text.slice(idx + q.length));
    return `${before}<mark>${mid}</mark>${after}`;
  }

  async function fetchSuggestions(q) {
    const query = (q || "").trim();
    lastSuggestQuery = query;
    const dd = $("suggestDropdown");

    if (modeReadyPromise) await modeReadyPromise;

    // 1. 静的モード（GitHub Pages等）はブラウザ内インデックスから 0ms で即候補表示
    if (!hasLiveApi) {
      suggestItems = searchStaticIndex(query, 10);
      activeSuggestIndex = -1;
      renderSuggestions(query);
      return;
    }

    // 2. ローカルライブAPIモードは東証全銘柄からリアルタイム検索
    if (suggestAbort) {
      suggestAbort.abort();
    }
    suggestAbort = new AbortController();

    if (query.length > 0 && dd.classList.contains("hidden")) {
      dd.innerHTML = `<div class="suggest-header"><span>東証上場企業を検索中...</span></div>`;
      dd.classList.remove("hidden");
    }

    try {
      const res = await fetch(`./api/suggest?q=${encodeURIComponent(query)}`, {
        signal: suggestAbort.signal,
      });
      if (!res.ok) return;
      const items = await res.json();
      if (lastSuggestQuery !== query) return;
      suggestItems = items;
      activeSuggestIndex = -1;
      renderSuggestions(query);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      // API失敗時は静的インデックスへフォールバック
      suggestItems = searchStaticIndex(query, 10);
      renderSuggestions(query);
    }
  }

  function renderSuggestions(query = lastSuggestQuery) {
    const dd = $("suggestDropdown");
    if (!suggestItems.length) {
      if (query) {
        dd.innerHTML = `
          <div class="suggest-header"><span>候補リスト</span></div>
          <div class="suggest-empty">「${escapeHtml(query)}」に一致する日本上場企業が見つかりません</div>`;
        dd.classList.remove("hidden");
      } else {
        dd.classList.add("hidden");
      }
      return;
    }

    const headerTitle = query
      ? `候補 ${suggestItems.length}件（クリック・タップで入力）`
      : "主要銘柄（クリック・タップで入力）";

    dd.innerHTML =
      `<div class="suggest-header"><span>${escapeHtml(headerTitle)}</span></div>` +
      suggestItems
        .map(
          (it, idx) => `
          <div class="suggest-item${idx === activeSuggestIndex ? " active" : ""}" data-code="${escapeHtml(it.code)}" data-name="${escapeHtml(it.name)}" role="option" aria-selected="${idx === activeSuggestIndex}">
            <span class="suggest-code">${escapeHtml(it.code)}</span>
            <div class="suggest-main">
              <span class="suggest-name">${highlightMatch(it.name, query)}</span>
              <span class="suggest-sector">${escapeHtml(it.market || "")}${it.sector && it.sector !== it.market ? ` ・ ${escapeHtml(it.sector)}` : ""}</span>
            </div>
            <span class="suggest-tap-hint">入力</span>
          </div>`
        )
        .join("");
    dd.classList.remove("hidden");
  }

  function selectSuggestion(code, name) {
    const codeInput = $("codeInput");
    codeInput.value = name ? `${code} ${name}` : code;
    codeInput.dataset.selectedCode = code;
    $("clearInputBtn").classList.remove("hidden");
    hideSuggestions();

    // 「実行」ボタンを軽く強調してすぐ押せることを示す
    const runBtn = $("runBtn");
    runBtn.classList.remove("pulse-ready");
    void runBtn.offsetWidth;
    runBtn.classList.add("pulse-ready");
    codeInput.focus();
  }

  function hideSuggestions() {
    $("suggestDropdown").classList.add("hidden");
    activeSuggestIndex = -1;
  }

  /* ---------------- Error & Loading ---------------- */
  function showError(msg, extraLinksHtml = "") {
    $("errorMessage").textContent = msg;
    const extraEl = $("errorExtra");
    if (extraLinksHtml) {
      extraEl.innerHTML = extraLinksHtml;
      extraEl.classList.remove("hidden");
    } else {
      extraEl.innerHTML = "";
      extraEl.classList.add("hidden");
    }
    $("errorBanner").classList.remove("hidden");
  }

  function hideError() {
    $("errorBanner").classList.add("hidden");
    $("errorExtra").classList.add("hidden");
  }

  function setLoading(isLoading, code = "") {
    const runBtn = $("runBtn");
    const spinner = runBtn.querySelector(".btn-spinner");
    const label = runBtn.querySelector(".btn-label");
    runBtn.disabled = isLoading;
    spinner.classList.toggle("hidden", !isLoading);
    label.textContent = isLoading ? "取得中" : "実行";

    if (isLoading) {
      $("loadingTitle").textContent = `「${code}」の企業データ・マインドマップを構築中...`;
      $("loadingState").classList.remove("hidden");
      $("welcomeState").classList.add("hidden");
    } else {
      $("loadingState").classList.add("hidden");
    }
  }

  /* ---------------- Core Fetch & Render ---------------- */
  async function loadStaticCompany(query) {
    let code = extractJpCode(query);
    if (!code) {
      const matched = searchStaticIndex(query, 1);
      if (matched.length > 0) {
        code = matched[0].code;
      }
    }
    if (!code) {
      const err = new Error(
        `「${query}」は現在公開中のデータセット（主要${stocksIndex.length || 100}社）に見つかりませんでした。入力欄の候補リストから選ぶか、4桁の証券コードをお試しください。`
      );
      err.extraHtml = "";
      throw err;
    }

    if (staticCompanyCache.has(code)) {
      return staticCompanyCache.get(code);
    }

    const res = await fetch(`./data/companies/${encodeURIComponent(code)}.json`);
    if (!res.ok) {
      const err = new Error(
        `証券コード「${code}」は現在の静的データセット（主要${stocksIndex.length || 100}社）に未収録です。外部サイトで詳細を確認するか、収録銘柄（候補リスト）からお選びください。`
      );
      err.extraHtml = `
        <a href="https://finance.yahoo.co.jp/quote/${encodeURIComponent(code)}.T" target="_blank" rel="noopener noreferrer">Yahoo!ファイナンス (${escapeHtml(code)}) ↗</a>
        <a href="https://shikiho.toyokeizai.net/stocks/${encodeURIComponent(code)}" target="_blank" rel="noopener noreferrer">会社四季報オンライン ↗</a>
        <a href="https://kabutan.jp/stock/?code=${encodeURIComponent(code)}" target="_blank" rel="noopener noreferrer">株探 (Kabutan) ↗</a>`;
      throw err;
    }
    const payload = await res.json();
    staticCompanyCache.set(code, payload);
    return payload;
  }

  async function analyzeCompany(rawInput) {
    const query = String(rawInput || "").trim();
    if (!query) {
      showError("証券コード（例: 7203）または企業名（例: トヨタ、任天堂）を入力してください。");
      return;
    }
    hideError();
    hideSuggestions();
    $("codeInput").value = query;
    $("clearInputBtn").classList.remove("hidden");
    setLoading(true, query);

    try {
      if (modeReadyPromise) await modeReadyPromise;

      let payload = null;
      if (hasLiveApi) {
        const res = await fetch(
          `./api/company/${encodeURIComponent(query)}?period=${encodeURIComponent(currentPeriod)}`
        );
        const body = await res.json();
        if (!res.ok) {
          throw new Error(body.detail || "企業データの取得に失敗しました。");
        }
        payload = body;
      } else {
        payload = await loadStaticCompany(query);
      }

      currentData = payload;
      currentPriceHistory = hasLiveApi
        ? (payload.price_history || [])
        : sliceHistoryByPeriod(payload, currentPeriod);

      // 解決された証券コード＋企業名を入力欄に反映
      $("codeInput").value = `${payload.code} ${payload.name}`;
      $("codeInput").dataset.selectedCode = payload.code;

      // URL更新（履歴に残す）
      const url = new URL(window.location.href);
      url.searchParams.set("code", payload.code);
      window.history.replaceState({}, "", url.toString());

      // Active chip highlight
      document.querySelectorAll(".chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.code === payload.code);
      });

      saveRecent(payload.code, payload.name);
      renderDashboard(payload);
    } catch (err) {
      showError(err.message || "データの読み込みに失敗しました。", err.extraHtml || "");
      if (!currentData) {
        $("welcomeState").classList.remove("hidden");
      }
    } finally {
      setLoading(false);
    }
  }

  async function changeChartPeriod(period) {
    if (!currentData) return;
    currentPeriod = period;
    document.querySelectorAll("#periodButtons .p-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.period === period);
    });

    if (!hasLiveApi) {
      currentPriceHistory = sliceHistoryByPeriod(currentData, period);
      redrawPriceChart();
      return;
    }

    try {
      const res = await fetch(
        `./api/company/${encodeURIComponent(currentData.code)}/history?period=${encodeURIComponent(period)}`
      );
      if (res.ok) {
        currentPriceHistory = await res.json();
        redrawPriceChart();
      }
    } catch {
      currentPriceHistory = sliceHistoryByPeriod(currentData, period);
      redrawPriceChart();
    }
  }

  function renderDashboard(data) {
    $("welcomeState").classList.add("hidden");
    $("dashboardContent").classList.remove("hidden");
    $("nodeDetailPanel").classList.add("hidden");

    // 1. Header Banner
    $("hdrCode").textContent = data.code;
    $("hdrMarket").textContent = data.market;
    $("hdrSector").textContent = data.sector;
    $("hdrSource").textContent = !hasLiveApi
      ? "GitHub公開データ"
      : data.data_source === "live+curated"
        ? "LIVE + 日本株詳細"
        : data.data_source === "live"
          ? "LIVE取得"
          : "参考データ";
    $("hdrName").textContent = data.name;
    $("hdrIndustry").textContent = data.english_name
      ? `${data.industry}  /  ${data.english_name}`
      : data.industry;

    const q = data.quote || {};
    $("hdrPrice").textContent = q.price !== null && q.price !== undefined ? fmtYen(q.price, 1) : "—";
    const chgEl = $("hdrChange");
    if (q.change !== null && q.change !== undefined && q.change_percent !== null && q.change_percent !== undefined) {
      const isUp = q.change >= 0;
      const arrow = isUp ? "▲" : "▼";
      const sign = isUp ? "+" : "";
      chgEl.textContent = `${arrow} ${sign}${fmtYen(q.change, 1)} (${sign}${q.change_percent.toFixed(2)}%)`;
      chgEl.className = `cb-change ${isUp ? "up" : "down"}`;
    } else {
      chgEl.textContent = "前日比 —";
      chgEl.className = "cb-change";
    }
    $("hdrUpdated").textContent = q.updated_at || "更新時刻 —";
    $("hdrMcap").textContent = fmtOku(data.metrics?.market_cap);

    // 2. 上段：Mind Map
    const treeWithCustom = applyCustomNodesToTree(JSON.parse(JSON.stringify(data.mindmap)), data.code);
    mindMap.setData(treeWithCustom, true);

    // 3. 下段：Quote Strip & 52-week Range
    $("qPrevClose").textContent = q.previous_close != null ? `¥${fmtYen(q.previous_close, 1)}` : "—";
    $("qOpen").textContent = q.open != null ? `¥${fmtYen(q.open, 1)}` : "—";
    $("qHigh").textContent = q.day_high != null ? `¥${fmtYen(q.day_high, 1)}` : "—";
    $("qLow").textContent = q.day_low != null ? `¥${fmtYen(q.day_low, 1)}` : "—";
    $("qVolume").textContent = q.volume != null ? `${fmtInt(q.volume)}株` : "—";
    $("q52Low").textContent = q.fifty_two_week_low != null ? `¥${fmtYen(q.fifty_two_week_low, 1)}` : "—";
    $("q52High").textContent = q.fifty_two_week_high != null ? `¥${fmtYen(q.fifty_two_week_high, 1)}` : "—";

    let posPct = 50;
    if (q.price != null && q.fifty_two_week_low != null && q.fifty_two_week_high != null && q.fifty_two_week_high > q.fifty_two_week_low) {
      posPct = Math.max(0, Math.min(100, ((q.price - q.fifty_two_week_low) / (q.fifty_two_week_high - q.fifty_two_week_low)) * 100));
    }
    $("range52Fill").style.width = `${posPct}%`;
    $("range52Marker").style.left = `${posPct}%`;

    // 4. KPI Metrics & Auto Evaluation Tags
    renderMetrics(data.metrics || {});

    // 5. Shikiho Card
    renderShikiho(data);

    // 6. Financial Table & Charts
    renderFinancialTable(data.shikiho?.financial_history || []);
    requestAnimationFrame(() => redrawCharts());

    // 7. Balance Sheet & Holders
    renderBalanceSheetAndHolders(data.metrics || {}, data.shikiho?.major_shareholders || []);

    // 8. News & User Memo
    renderNews(data.news || []);
    loadUserMemo(data.code);
  }

  function renderMetrics(m) {
    const tags = [];
    if (m.pbr != null && m.pbr < 1.0) tags.push({ text: "PBR 1倍割れ", cls: "warn" });
    if (m.dividend_yield != null && m.dividend_yield >= 3.5) tags.push({ text: `高配当 ${m.dividend_yield.toFixed(1)}%`, cls: "good" });
    if (m.roe != null && m.roe >= 12) tags.push({ text: `高ROE ${m.roe.toFixed(1)}%`, cls: "good" });
    if (m.operating_margin != null && m.operating_margin >= 15) tags.push({ text: "高利益率", cls: "good" });
    if (m.equity_ratio != null && m.equity_ratio >= 50) tags.push({ text: "好財務", cls: "" });

    $("metricAutoTags").innerHTML = tags
      .map((t) => `<span class="auto-tag ${t.cls}">${escapeHtml(t.text)}</span>`)
      .join("");

    const kpis = [
      { label: "時価総額", val: fmtOku(m.market_cap), note: "企業価値規模" },
      { label: "実績PER", val: fmtNum(m.per_trailing, "倍", 1), note: "株価収益率" },
      { label: "予想PER", val: fmtNum(m.per_forward, "倍", 1), note: "アナリスト予想" },
      { label: "PBR", val: fmtNum(m.pbr, "倍", 2), note: "株価純資産倍率" },
      { label: "配当利回り", val: fmtNum(m.dividend_yield, "%", 2), note: m.dividend_rate != null ? `年間 ¥${fmtYen(m.dividend_rate, 1)}` : "年間配当" },
      { label: "ROE", val: fmtNum(m.roe, "%", 1), note: "自己資本利益率" },
      { label: "営業利益率", val: fmtNum(m.operating_margin, "%", 1), note: "本業の稼ぐ力" },
      { label: "自己資本比率", val: fmtNum(m.equity_ratio, "%", 1), note: "財務安全性" },
      { label: "EPS (実績)", val: m.eps_trailing != null ? `¥${fmtYen(m.eps_trailing, 1)}` : "—", note: "1株当たり純利益" },
      { label: "BPS", val: m.bps != null ? `¥${fmtYen(m.bps, 1)}` : "—", note: "1株当たり純資産" },
      { label: "ROA", val: fmtNum(m.roa, "%", 1), note: "総資産利益率" },
      { label: "β値 (ベータ)", val: fmtNum(m.beta, "", 2), note: "市場連動性" },
    ];

    $("kpiGrid").innerHTML = kpis
      .map(
        (k) => `
      <div class="kpi-item">
        <div class="kpi-label">${escapeHtml(k.label)}</div>
        <div class="kpi-value">${escapeHtml(k.val)}</div>
        <div class="kpi-note">${escapeHtml(k.note)}</div>
      </div>`
      )
      .join("");
  }

  function buildSparklineSvg(values, isUp) {
    if (!values || values.length < 2) return "";
    const W = 240;
    const H = 46;
    const pad = 4;
    const minV = Math.min(...values);
    const maxV = Math.max(...values);
    const span = maxV - minV || 1;
    const coords = values.map((v, i) => {
      const x = pad + (i / (values.length - 1)) * (W - pad * 2);
      const y = pad + ((maxV - v) / span) * (H - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const stroke = isUp ? "#059669" : "#e11d48";
    const fill = isUp ? "rgba(5, 150, 105, 0.14)" : "rgba(225, 29, 72, 0.14)";
    const areaD = `M ${pad},${H - pad} L ${coords.join(" L ")} L ${W - pad},${H - pad} Z`;
    return `
      <svg class="ltg-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <path d="${areaD}" fill="${fill}" />
        <path d="M ${coords.join(" L ")}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round" />
      </svg>`;
  }

  function gradeToClass(grade) {
    if (grade === "超高成長") return "ultra";
    if (grade === "高成長") return "high";
    if (grade === "堅調成長") return "steady";
    if (grade === "緩やか成長") return "mild";
    return "down";
  }

  function renderLongTermGrowth(data) {
    const block = $("longTermGrowthBlock");
    const grid = $("longTermGrowthGrid");
    const ltg = data.long_term_growth;

    const cards = [];
    if (ltg?.thirty_year) cards.push(ltg.thirty_year);
    if (ltg?.ten_year) cards.push(ltg.ten_year);

    if (!cards.length) {
      block.classList.add("hidden");
      return;
    }

    block.classList.remove("hidden");
    grid.innerHTML = cards
      .map((m) => {
        const isUp = m.total_return_pct >= 0;
        const sign = isUp ? "+" : "";
        const gradeCls = gradeToClass(m.grade);
        // CAGRゲージ（-5%〜+20%を0〜100%へマップ）
        const meterPct = Math.max(6, Math.min(100, ((m.cagr_pct + 5) / 25) * 100));
        const meterColor =
          m.cagr_pct >= 15
            ? "#059669"
            : m.cagr_pct >= 9
              ? "#0891b2"
              : m.cagr_pct >= 4
                ? "#2563eb"
                : m.cagr_pct >= 0
                  ? "#64748b"
                  : "#e11d48";
        const actualLabel =
          m.actual_years < m.target_years - 0.8
            ? `収録最長 ${m.actual_years.toFixed(1)}年 (${m.start_date}〜${m.end_date})`
            : `${m.actual_years.toFixed(1)}年間 (${m.start_date}〜${m.end_date})`;

        return `
        <div class="ltg-card">
          <div class="ltg-top">
            <div>
              <div class="ltg-title">${escapeHtml(m.label)}の成長度合い</div>
              <div class="ltg-period">${escapeHtml(actualLabel)}</div>
            </div>
            <span class="ltg-grade ${gradeCls}">${escapeHtml(m.grade)}</span>
          </div>
          <div class="ltg-hero">
            <span class="ltg-multiple ${isUp ? "up" : "down"}">${m.multiple.toFixed(2)}倍</span>
            <span class="ltg-return ${isUp ? "up" : "down"}">${sign}${m.total_return_pct.toLocaleString("ja-JP", { maximumFractionDigits: 1 })}%</span>
          </div>
          ${buildSparklineSvg(m.sparkline, isUp)}
          <div class="ltg-meter-wrap">
            <div class="ltg-meter-labels">
              <span>年平均成長率 (CAGR)</span>
              <strong>${m.cagr_pct >= 0 ? "+" : ""}${m.cagr_pct.toFixed(1)}% / 年</strong>
            </div>
            <div class="ltg-meter-bar">
              <div class="ltg-meter-fill" style="width:${meterPct.toFixed(0)}%; background:${meterColor};"></div>
            </div>
          </div>
          <div class="ltg-stats">
            <div class="ltg-stat">
              <span>100万円投資していたら</span>
              <strong>約${m.value_of_1m_yen.toLocaleString("ja-JP")}万円</strong>
            </div>
            <div class="ltg-stat">
              <span>株価推移</span>
              <strong>¥${fmtYen(m.start_price, 0)} → ¥${fmtYen(m.end_price, 0)}</strong>
            </div>
          </div>
        </div>`;
      })
      .join("");
  }

  function renderShikiho(data) {
    const sh = data.shikiho || {};
    $("shHeadline").textContent = sh.commentary_headline || "【企業概要】";
    $("shFeature").textContent = sh.feature || "—";
    $("shCommentary").textContent = sh.commentary || "—";
    renderLongTermGrowth(data);

    // Segments
    const segBlock = $("segmentsBlock");
    const segContainer = $("segmentsChart");
    if (sh.segments && sh.segments.length > 0) {
      segBlock.classList.remove("hidden");
      segContainer.innerHTML = sh.segments
        .map((s, idx) => {
          const pct = s.share != null ? Math.max(2, Math.min(100, s.share)) : 100 / sh.segments.length;
          const color = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
          return `
          <div class="seg-row">
            <div class="seg-top">
              <span class="seg-name">${escapeHtml(s.name)}</span>
              <span class="seg-share">${s.share != null ? `${s.share.toFixed(1)}%` : "主要事業"}</span>
            </div>
            <div class="seg-bar-bg">
              <div class="seg-bar-fill" style="width:${pct}%; background:${color};"></div>
            </div>
            ${s.description ? `<div class="seg-desc">${escapeHtml(s.description)}</div>` : ""}
          </div>`;
        })
        .join("");
    } else {
      segBlock.classList.add("hidden");
    }

    // Strengths / Growth / Risks (fall back to mindmap leaf labels if curated lists empty)
    const getBranchLabels = (branchId) => {
      const b = (data.mindmap?.children || []).find((c) => c.id === branchId);
      return (b?.children || []).map((c) => c.detail || c.label);
    };

    const strengths = sh.strengths?.length ? sh.strengths : getBranchLabels("branch-strength");
    const themes = sh.growth_themes?.length ? sh.growth_themes : getBranchLabels("branch-growth");
    const risks = sh.risks?.length ? sh.risks : getBranchLabels("branch-risk");

    $("listStrengths").innerHTML = strengths.map((s) => `<li>${escapeHtml(s)}</li>`).join("") || "<li>—</li>";
    $("listGrowth").innerHTML = themes.map((s) => `<li>${escapeHtml(s)}</li>`).join("") || "<li>—</li>";
    $("listRisks").innerHTML = risks.map((s) => `<li>${escapeHtml(s)}</li>`).join("") || "<li>—</li>";

    // Profile
    const profiles = [
      ["上場市場", sh.listed_market || data.market],
      ["業種", `${data.sector}（${data.industry}）`],
      ["決算月", sh.fiscal_year_end || "—"],
      ["従業員数", sh.employees ? `${fmtInt(sh.employees)}名` : "—"],
      ["設立", sh.established || "—"],
      ["代表者", sh.ceo || "—"],
      ["本社所在地", sh.headquarters || "—"],
      ["配当性向", fmtNum(data.metrics?.payout_ratio, "%", 1)],
    ];
    $("profileGrid").innerHTML = profiles
      .map(
        ([k, v]) => `
      <div class="pf-row">
        <span class="pf-key">${escapeHtml(k)}</span>
        <span class="pf-val">${escapeHtml(v)}</span>
      </div>`
      )
      .join("");

    // External Links
    const links = data.external_links || {};
    const linkDefs = [
      { label: "Yahoo!ファイナンス", url: links.yahoo_finance_jp },
      { label: "会社四季報オンライン", url: links.shikiho_online },
      { label: "株探 (Kabutan)", url: links.kabutan },
      { label: "IR BANK", url: links.ir_bank },
      { label: "みんかぶ", url: links.minkabu },
    ];
    if (links.company_website) {
      linkDefs.push({ label: "企業公式HP", url: links.company_website });
    }
    $("externalLinks").innerHTML = linkDefs
      .filter((l) => l.url)
      .map(
        (l) =>
          `<a class="ext-link" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label)} ↗</a>`
      )
      .join("");
  }

  function renderFinancialTable(history) {
    const tbody = $("finTableBody");
    if (!history || history.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">決算推移データが見つかりませんでした</td></tr>`;
      return;
    }

    tbody.innerHTML = history
      .map((row) => {
        const gCls =
          row.revenue_growth == null ? "" : row.revenue_growth >= 0 ? "up" : "down";
        const gTxt =
          row.revenue_growth == null
            ? "—"
            : `${row.revenue_growth >= 0 ? "+" : ""}${row.revenue_growth.toFixed(1)}%`;
        return `
        <tr>
          <td><strong>${escapeHtml(row.period)}</strong></td>
          <td class="num">${escapeHtml(fmtOku(row.revenue))}</td>
          <td class="num ${gCls}">${escapeHtml(gTxt)}</td>
          <td class="num">${escapeHtml(fmtOku(row.operating_income))}</td>
          <td class="num">${escapeHtml(fmtNum(row.operating_margin, "%", 1))}</td>
          <td class="num">${escapeHtml(fmtOku(row.net_income))}</td>
          <td class="num">${row.eps != null ? `¥${fmtYen(row.eps, 1)}` : "—"}</td>
        </tr>`;
      })
      .join("");
  }

  function renderBalanceSheetAndHolders(m, holders) {
    const bsItems = [
      { label: "総資産", val: fmtOku(m.total_assets) },
      { label: "自己資本（純資産）", val: fmtOku(m.total_equity) },
      { label: "現金および同等物", val: fmtOku(m.total_cash) },
      { label: "有利子負債", val: fmtOku(m.total_debt) },
      { label: "営業キャッシュフロー", val: fmtOku(m.operating_cashflow) },
      { label: "フリーキャッシュフロー", val: fmtOku(m.free_cashflow) },
    ];
    $("bsGrid").innerHTML = bsItems
      .map(
        (item) => `
      <div class="bs-item">
        <span>${escapeHtml(item.label)}</span>
        <strong>${escapeHtml(item.val)}</strong>
      </div>`
      )
      .join("");

    const hList = $("holdersList");
    if (holders && holders.length > 0) {
      hList.innerHTML = holders
        .map(
          (h) => `
        <div class="holder-row">
          <span>${escapeHtml(h.name)}</span>
          <span class="holder-ratio">${h.ratio != null ? `${h.ratio.toFixed(2)}%` : "—"}</span>
        </div>`
        )
        .join("");
    } else {
      hList.innerHTML = `<p class="empty-note">主要株主の詳細データは外部リンク（IR BANK / 四季報オンライン）から確認できます。</p>`;
    }
  }

  function renderNews(news) {
    const ul = $("newsList");
    if (!news || news.length === 0) {
      ul.innerHTML = `<li class="empty-note">直近の配信ニュースはありません。</li>`;
      return;
    }
    ul.innerHTML = news
      .slice(0, 6)
      .map(
        (n) => `
      <li class="news-item">
        ${
          n.link
            ? `<a href="${escapeHtml(n.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.title)} ↗</a>`
            : `<span>${escapeHtml(n.title)}</span>`
        }
        <div class="news-meta">${escapeHtml(n.publisher || "ニュース")}${n.published_at ? ` ・ ${escapeHtml(n.published_at)}` : ""}</div>
      </li>`
      )
      .join("");
  }

  /* ---------------- User Memo ---------------- */
  function loadUserMemo(code) {
    const saved = localStorage.getItem(STORAGE_KEYS.memoPrefix + code) || "";
    $("userMemo").value = saved;
    $("memoSavedBadge").classList.add("hidden");
  }

  let memoTimer = null;
  function initMemoListener() {
    $("userMemo").addEventListener("input", () => {
      if (!currentData) return;
      clearTimeout(memoTimer);
      memoTimer = setTimeout(() => {
        localStorage.setItem(STORAGE_KEYS.memoPrefix + currentData.code, $("userMemo").value);
        const badge = $("memoSavedBadge");
        badge.classList.remove("hidden");
        setTimeout(() => badge.classList.add("hidden"), 1800);
      }, 350);
    });
  }

  /* ---------------- Charts Redraw ---------------- */
  function getDefaultChartSubtitle() {
    if (currentPeriod === "50y" && currentPriceHistory.length >= 2) {
      const from = currentPriceHistory[0].date.slice(0, 7);
      const to = currentPriceHistory[currentPriceHistory.length - 1].date.slice(0, 7);
      return `超長期チャート・月足（収録期間: ${from} 〜 ${to}）`;
    }
    return "グラフにカーソル・指を合わせて詳細表示";
  }

  function getFullHistoryForPeriod(data, period) {
    if (!data) return currentPriceHistory;
    if (period === "50y" && Array.isArray(data.price_history_50y) && data.price_history_50y.length) {
      return data.price_history_50y;
    }
    if ((period === "3y" || period === "5y") && Array.isArray(data.price_history_5y) && data.price_history_5y.length) {
      return data.price_history_5y;
    }
    if (Array.isArray(data.price_history) && data.price_history.length >= currentPriceHistory.length) {
      return data.price_history;
    }
    return currentPriceHistory;
  }

  function syncSecondaryAxisUI() {
    const checkedRadio = document.querySelector('input[name="secondaryAxis"]:checked');
    if (checkedRadio) {
      currentSecondaryAxis = checkedRadio.value || "volume";
    }
    document.querySelectorAll("#secondaryAxisGroup .radio-pill").forEach((pill) => {
      const inp = pill.querySelector('input[type="radio"]');
      pill.classList.toggle("checked", Boolean(inp && inp.checked));
    });
  }

  function redrawPriceChart() {
    if (!currentPriceHistory || currentPriceHistory.length < 2) return;
    syncSecondaryAxisUI();
    const defaultSub = getDefaultChartSubtitle();
    $("chartHoverInfo").textContent = defaultSub;
    window.StockCharts.renderPriceChart($("priceChartSvg"), currentPriceHistory, {
      fullPoints: getFullHistoryForPeriod(currentData, currentPeriod),
      showMA: Boolean($("maToggle")?.checked),
      showBB: Boolean($("bbToggle")?.checked),
      showIchimoku: Boolean($("ichimokuToggle")?.checked),
      chartStyle: currentChartStyle,
      secondaryAxis: currentSecondaryAxis,
      period: currentPeriod,
      onHover: (text) => {
        $("chartHoverInfo").textContent = text || defaultSub;
      },
    });
  }

  function redrawCharts() {
    if (!currentData) return;
    redrawPriceChart();
    window.StockCharts.renderFinancialChart($("finChartSvg"), currentData.shikiho?.financial_history || []);
  }

  /* ---------------- Mind Map Detail Panel & Add Node Modal ---------------- */
  function showNodeDetail(node) {
    const panel = $("nodeDetailPanel");
    const cat = window.MINDMAP_CATEGORY_COLORS[node.category] || window.MINDMAP_CATEGORY_COLORS.default;
    $("ndpDot").style.background = cat.stroke;
    $("ndpTitle").textContent = node.label;
    $("ndpSub").textContent = [node.badge, node.sublabel].filter(Boolean).join(" / ");
    $("ndpBody").textContent = node.detail || node.label;

    const isCustom = node.category === "custom";
    $("ndpDeleteBtn").classList.toggle("hidden", !isCustom);
    panel.classList.remove("hidden");
  }

  function openAddNodeModal() {
    if (!currentData || !mindMap) return;
    const parent = mindMap.getSelectedNode();
    $("modalParentName").textContent = parent ? parent.label : currentData.name;
    $("newNodeLabel").value = "";
    $("newNodeSub").value = "";
    $("newNodeDetail").value = "";
    $("addNodeModal").classList.remove("hidden");
    setTimeout(() => $("newNodeLabel").focus(), 40);
  }

  function closeAddNodeModal() {
    $("addNodeModal").classList.add("hidden");
  }

  /* ---------------- Lower Tabs ---------------- */
  function initLowerTabs() {
    const tabBtns = document.querySelectorAll(".lower-tabs .tab-btn");
    const groups = document.querySelectorAll("[data-tab-group]");

    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        tabBtns.forEach((b) => b.classList.toggle("active", b === btn));
        groups.forEach((g) => {
          const show = tab === "all" || g.dataset.tabGroup === tab;
          g.classList.toggle("hidden", !show);
        });
        requestAnimationFrame(() => redrawCharts());
      });
    });
  }

  /* ---------------- Event Binding & Init ---------------- */
  function init() {
    modeReadyPromise = initRuntimeMode();
    initTheme();
    renderRecentChips();
    initMemoListener();
    initLowerTabs();

    mindMap = new window.CompanyMindMap($("mindmapViewport"), $("mindmapSvg"), {
      onSelectNode: (node) => showNodeDetail(node),
    });

    // スマホ初期表示は縦に読みやすい右展開ツリーをデフォルトに設定
    if (window.innerWidth < 680) {
      mindMap.layoutMode = "right";
      $("mmLayoutRight").classList.add("active");
      $("mmLayoutRadial").classList.remove("active");
    }

    // 特定の観点のみ表示フィルタバー
    const catFilterBar = $("mmCategoryFilter");
    catFilterBar.addEventListener("click", (e) => {
      const btn = e.target.closest(".cat-filter-btn");
      if (!btn || !mindMap) return;
      const targetCat = btn.dataset.category || "all";
      // 同じ観点を再クリックしたら「すべて」へ戻す
      const nextCat =
        targetCat !== "all" && mindMap.categoryFilter === targetCat ? "all" : targetCat;
      catFilterBar.querySelectorAll(".cat-filter-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.category === nextCat);
      });
      mindMap.setCategoryFilter(nextCat);
    });

    // Search form
    const codeInput = $("codeInput");
    $("searchForm").addEventListener("submit", (e) => {
      e.preventDefault();
      analyzeCompany(codeInput.value);
    });

    codeInput.addEventListener("compositionstart", () => {
      isImeComposing = true;
    });

    codeInput.addEventListener("compositionend", () => {
      isImeComposing = false;
      const val = codeInput.value.trim();
      $("clearInputBtn").classList.toggle("hidden", !val);
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => fetchSuggestions(val), 120);
    });

    codeInput.addEventListener("input", () => {
      delete codeInput.dataset.selectedCode;
      const val = codeInput.value.trim();
      $("clearInputBtn").classList.toggle("hidden", !val);
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => fetchSuggestions(val), 180);
    });

    codeInput.addEventListener("focus", () => {
      const val = codeInput.value.trim();
      // すでに "7203 トヨタ自動車" が確定選択されている場合は一覧を開き直さない
      if (codeInput.dataset.selectedCode && val.startsWith(codeInput.dataset.selectedCode)) {
        return;
      }
      fetchSuggestions(val);
    });

    codeInput.addEventListener("keydown", (e) => {
      if (isImeComposing) return;
      if ($("suggestDropdown").classList.contains("hidden") || !suggestItems.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeSuggestIndex = (activeSuggestIndex + 1) % suggestItems.length;
        renderSuggestions();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeSuggestIndex = (activeSuggestIndex - 1 + suggestItems.length) % suggestItems.length;
        renderSuggestions();
      } else if (e.key === "Enter" && activeSuggestIndex >= 0) {
        e.preventDefault();
        const picked = suggestItems[activeSuggestIndex];
        selectSuggestion(picked.code, picked.name);
      } else if (e.key === "Escape") {
        hideSuggestions();
      }
    });

    // PCクリック・スマホタップの両方で確実に候補を入力欄へ反映（フォーカス喪失による空振り防止）
    const suggestDD = $("suggestDropdown");
    suggestDD.addEventListener("mousedown", (e) => {
      if (e.target.closest(".suggest-item")) {
        e.preventDefault();
      }
    });

    suggestDD.addEventListener("click", (e) => {
      const item = e.target.closest(".suggest-item");
      if (item && item.dataset.code) {
        selectSuggestion(item.dataset.code, item.dataset.name || "");
      }
    });

    document.addEventListener("pointerdown", (e) => {
      if (!e.target.closest(".search-input-wrap")) {
        hideSuggestions();
      }
    });

    $("clearInputBtn").addEventListener("click", () => {
      codeInput.value = "";
      delete codeInput.dataset.selectedCode;
      $("clearInputBtn").classList.add("hidden");
      codeInput.focus();
      fetchSuggestions("");
    });

    $("errorClose").addEventListener("click", hideError);

    // Quick chips & Welcome CTA & Recent chips
    document.addEventListener("click", (e) => {
      const chip = e.target.closest(".chip[data-code]");
      if (chip) {
        analyzeCompany(chip.dataset.code);
        return;
      }
      const cta = e.target.closest("[data-quick]");
      if (cta) {
        analyzeCompany(cta.dataset.quick);
      }
    });

    // Mindmap toolbar
    $("mmLayoutRadial").addEventListener("click", () => {
      $("mmLayoutRadial").classList.add("active");
      $("mmLayoutRight").classList.remove("active");
      mindMap.setLayoutMode("radial");
    });

    $("mmLayoutRight").addEventListener("click", () => {
      $("mmLayoutRight").classList.add("active");
      $("mmLayoutRadial").classList.remove("active");
      mindMap.setLayoutMode("right");
    });

    $("mmZoomIn").addEventListener("click", () => mindMap.zoomBy(1.2));
    $("mmZoomOut").addEventListener("click", () => mindMap.zoomBy(0.82));
    $("mmZoomFit").addEventListener("click", () => mindMap.fitToView({ readableMobile: false }));
    $("mmExpandAll").addEventListener("click", () => mindMap.expandAll());
    $("mmCollapseAll").addEventListener("click", () => mindMap.collapseToPrimary());
    $("mmAddNodeBtn").addEventListener("click", openAddNodeModal);
    $("ndpAddChildBtn").addEventListener("click", openAddNodeModal);

    $("mmExportSvg").addEventListener("click", () => {
      if (!currentData) return;
      mindMap.exportSvg(`${currentData.code}_${currentData.name}_mindmap.svg`);
    });

    $("mmFullscreen").addEventListener("click", () => {
      const card = $("mindmapCard");
      const active = card.classList.toggle("is-fullscreen");
      $("mmFullscreen").classList.toggle("active", active);
      document.body.style.overflow = active ? "hidden" : "";
      requestAnimationFrame(() => mindMap.fitToView());
    });

    $("ndpClose").addEventListener("click", () => {
      $("nodeDetailPanel").classList.add("hidden");
    });

    $("ndpDeleteBtn").addEventListener("click", () => {
      if (!currentData || !mindMap) return;
      const sel = mindMap.getSelectedNode();
      if (!sel || sel.category !== "custom") return;
      mindMap.deleteNodeById(sel.id);
      removeCustomNodeEntry(currentData.code, sel.id);
      mindMap.selectedId = mindMap.data.id;
      mindMap.render();
      $("nodeDetailPanel").classList.add("hidden");
    });

    // Add Node Modal
    $("closeModalBtn").addEventListener("click", closeAddNodeModal);
    $("cancelModalBtn").addEventListener("click", closeAddNodeModal);
    $("addNodeModal").addEventListener("click", (e) => {
      if (e.target === $("addNodeModal")) closeAddNodeModal();
    });

    $("addNodeForm").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!currentData || !mindMap) return;
      const label = $("newNodeLabel").value.trim();
      if (!label) return;
      const sub = $("newNodeSub").value.trim() || null;
      const detail = $("newNodeDetail").value.trim() || label;
      const parent = mindMap.getSelectedNode();
      const parentId = parent ? parent.id : mindMap.data.id;

      const newNode = {
        id: `custom-${Date.now()}`,
        label,
        sublabel: sub,
        category: "custom",
        badge: "メモ",
        detail,
        collapsed: false,
        children: [],
      };
      mindMap.addChildNode(parentId, newNode);
      saveCustomNodeEntry(currentData.code, parentId, newNode);
      closeAddNodeModal();
    });

    // Chart period, style, overlay & secondary axis radio buttons
    document.querySelectorAll("#periodButtons .p-btn").forEach((btn) => {
      btn.addEventListener("click", () => changeChartPeriod(btn.dataset.period));
    });
    document.querySelectorAll("#chartStyleButtons .p-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentChartStyle = btn.dataset.style || "line";
        document.querySelectorAll("#chartStyleButtons .p-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        redrawPriceChart();
      });
    });

    ["maToggle", "bbToggle", "ichimokuToggle"].forEach((id) => {
      const el = $(id);
      if (el) {
        el.addEventListener("change", () => redrawPriceChart());
      }
    });

    document.querySelectorAll('input[name="secondaryAxis"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        if (radio.checked) {
          currentSecondaryAxis = radio.value || "volume";
          syncSecondaryAxisUI();
          redrawPriceChart();
        }
      });
    });
    syncSecondaryAxisUI();

    // Resize handling
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (currentData) {
          redrawCharts();
          mindMap.fitToView();
        }
      }, 180);
    });

    // URLパラメータ ?code=7203 があれば自動実行
    const urlCode = new URLSearchParams(window.location.search).get("code");
    if (urlCode) {
      analyzeCompany(urlCode);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
