const STORAGE_KEY = "stock-assistant.codes.v1";
const CHART_DEBUG = new URLSearchParams(location.search).get("chartDebug") === "1";
const TODAY_TREND_POLL_MS = 3000;
const $ = (selector) => document.querySelector(selector);

let todayTrendPollTimer = null;

const state = {
  stocks: loadStocks(),
  quotes: new Map(),
  trendsToday: new Map(),
  trends90d: new Map(),
  activeCode: null,
  loading: false,
  trendMode: "today",
  chart: {
    points: [],
    values: [],
    /** @type {{ vx: number, vy: number, close: number, timeLabel: string } | null} */
    hoverSnap: null,
    meta: null
  }
};

const els = {
  form: $("#stockForm"),
  input: $("#stockInput"),
  stockList: $("#stockList"),
  refreshBtn: $("#refreshBtn"),
  analyzeBtn: $("#analyzeBtn"),
  analysisArea: $("#analysisArea"),
  activeTitle: $("#activeTitle"),
  activePrice: $("#activePrice"),
  activeChange: $("#activeChange"),
  metricOpen: $("#metricOpen"),
  metricHigh: $("#metricHigh"),
  metricLow: $("#metricLow"),
  metricTurnover: $("#metricTurnover"),
  chart: $("#trendChart"),
  chartTitle: $("#chartTitle"),
  chartHint: $("#chartHint"),
  todayTrendBtn: $("#todayTrendBtn"),
  ninetyTrendBtn: $("#ninetyTrendBtn"),
  forecastBtn: $("#forecastBtn"),
  forecastArea: $("#forecastArea"),
  currentDate: $("#currentDate"),
  currentTime: $("#currentTime")
};

init();

function init() {
  tickClock();
  setInterval(tickClock, 1000);

  els.form.addEventListener("submit", addStock);
  els.refreshBtn.addEventListener("click", refreshAll);
  els.analyzeBtn.addEventListener("click", analyzeSelected);
  els.todayTrendBtn.addEventListener("click", () => setTrendMode("today"));
  els.ninetyTrendBtn.addEventListener("click", () => setTrendMode("90d"));
  els.forecastBtn.addEventListener("click", forecastActiveStock);
  window.addEventListener("resize", () => drawChart());
  els.chart.addEventListener("mousemove", handleChartMouseMove);
  els.chart.addEventListener("mouseleave", handleChartMouseLeave);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopTodayTrendPoll();
    else {
      pollActiveTodayTrendOnce();
      restartTodayTrendPoll();
    }
  });
  renderTrendMode();

  if (!state.stocks.length) {
    state.stocks = [
      { code: "600519", enabled: true },
      { code: "000001", enabled: true }
    ];
    saveStocks();
  }
  state.activeCode = state.stocks[0]?.code || null;
  renderStocks();
  refreshAll();
}

function loadStocks() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(data) ? data.filter((item) => /^\d{6}$/.test(item.code)) : [];
  } catch {
    return [];
  }
}

function saveStocks() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.stocks));
}

function tickClock() {
  const now = new Date();
  els.currentDate.textContent = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short"
  }).format(now);
  els.currentTime.textContent = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(now);
}

async function addStock(event) {
  event.preventDefault();
  const code = els.input.value.replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(code)) return toast("请输入 6 位 A 股股票代码");
  if (state.stocks.some((item) => item.code === code)) return toast("这只股票已经在列表中");

  state.stocks.unshift({ code, enabled: true });
  state.activeCode = code;
  els.input.value = "";
  saveStocks();
  renderStocks();
  await refreshStock(code);
  setActive(code);
}

function renderStocks() {
  if (!state.stocks.length) {
    els.stockList.innerHTML = `<div class="empty">添加一只 A 股股票开始</div>`;
    return;
  }

  els.stockList.innerHTML = state.stocks.map((stock) => {
    const quote = state.quotes.get(stock.code);
    const change = quote?.changePercent;
    const cls = trendClass(change);
    return `
      <article class="stock-item ${stock.code === state.activeCode ? "active" : ""}" data-code="${stock.code}">
        <input type="checkbox" ${stock.enabled ? "checked" : ""} aria-label="是否分析 ${stock.code}" />
        <button class="stock-main text-button" type="button">
          <div class="stock-name">
            <span>${escapeHtml(quote?.name || stock.code)}</span>
            <small>${stock.code}</small>
          </div>
          <div class="stock-meta ${cls}">${formatPrice(quote?.price)} · ${formatPercent(change)}</div>
        </button>
        <button class="delete-btn" type="button" title="删除 ${stock.code}">×</button>
      </article>
    `;
  }).join("");

  els.stockList.querySelectorAll(".stock-item").forEach((item) => {
    const code = item.dataset.code;
    item.querySelector(".stock-main").addEventListener("click", () => setActive(code));
    item.querySelector("input").addEventListener("change", (event) => {
      const stock = state.stocks.find((entry) => entry.code === code);
      if (stock) stock.enabled = event.target.checked;
      saveStocks();
    });
    item.querySelector(".delete-btn").addEventListener("click", () => deleteStock(code));
  });
}

async function refreshAll() {
  if (!state.stocks.length) {
    stopTodayTrendPoll();
    clearQuote();
    drawChart([]);
    return;
  }

  setBusy(true, "正在刷新行情");
  try {
    await Promise.all(state.stocks.map((stock) => refreshStock(stock.code)));
    if (!state.activeCode) state.activeCode = state.stocks[0].code;
    setActive(state.activeCode);
    toast("行情已刷新");
  } catch (error) {
    toast(error.message || "行情刷新失败");
  } finally {
    setBusy(false);
  }
}

async function refreshStock(code) {
  const quote = await api(`/api/quote?code=${code}`);
  state.quotes.set(code, quote);
  state.trendsToday.set(code, []);
  state.trends90d.set(code, []);
  await Promise.all([
    fetchTrendMode(code, "today"),
    fetchTrendMode(code, "90d")
  ]);
  renderStocks();
}

function paintActiveQuote(code, quote) {
  if (!quote) {
    stopTodayTrendPoll();
    clearQuote(code);
    return;
  }
  els.activeTitle.textContent = `${quote.name} ${quote.code}`;
  els.activePrice.textContent = formatPrice(quote.price);
  els.activeChange.textContent = `${formatSigned(quote.changeAmount)} / ${formatPercent(quote.changePercent)}`;
  els.activeChange.className = trendClass(quote.changePercent);
  els.metricOpen.textContent = formatPrice(quote.open);
  els.metricHigh.textContent = formatPrice(quote.high);
  els.metricLow.textContent = formatPrice(quote.low);
  els.metricTurnover.textContent = quote.turnoverRate == null ? "--" : `${quote.turnoverRate.toFixed(2)}%`;
}

function setActive(code) {
  if (state.activeCode !== code) {
    els.forecastArea.innerHTML = "";
    els.forecastBtn.classList.remove("active");
  }
  state.activeCode = code;
  renderStocks();
  const quote = state.quotes.get(code);
  if (!quote) {
    stopTodayTrendPoll();
    clearQuote(code);
    return;
  }
  paintActiveQuote(code, quote);
  ensureTrendModeData(code, state.trendMode).finally(() => {
    drawChart(getActiveTrendPoints(code));
    restartTodayTrendPoll();
  });
}

function clearQuote(code = "") {
  els.activeTitle.textContent = code ? `${code} 加载中` : "请选择股票";
  els.activePrice.textContent = "--";
  els.activeChange.textContent = "--";
  els.activeChange.className = "neutral";
  els.metricOpen.textContent = "--";
  els.metricHigh.textContent = "--";
  els.metricLow.textContent = "--";
  els.metricTurnover.textContent = "--";
}

function deleteStock(code) {
  state.stocks = state.stocks.filter((item) => item.code !== code);
  state.quotes.delete(code);
  state.trendsToday.delete(code);
  state.trends90d.delete(code);
  if (state.activeCode === code) state.activeCode = state.stocks[0]?.code || null;
  saveStocks();
  renderStocks();
  if (state.activeCode) setActive(state.activeCode);
  else {
    stopTodayTrendPoll();
    clearQuote();
    drawChart([]);
  }
}

async function forecastActiveStock() {
  const code = state.activeCode;
  if (!code) return toast("请先点击自选中的一只股票");

  setBusy(true, "");
  els.forecastBtn.textContent = "生成中…";
  els.forecastArea.innerHTML = `<div class="forecast-card"><p class="forecast-meta">正在结合当前日线、分时与大模型推演约 3 个交易日情景…</p></div>`;
  try {
    const payload = await api("/api/forecast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code })
    });
    renderForecastCard(payload);
    els.forecastBtn.classList.add("active");
    toast(
      payload.source === "llm" || payload.source === "rule+llm"
        ? "情景已生成（含模型输出）"
        : "情景已生成（本地规则）"
    );
  } catch (error) {
    els.forecastArea.innerHTML = "";
    els.forecastBtn.classList.remove("active");
    toast(error.message || "预测请求失败");
  } finally {
    els.forecastBtn.textContent = "预测未来走势";
    setBusy(false);
  }
}

function renderForecastCard(payload) {
  const scenarios = Array.isArray(payload.scenarios) ? payload.scenarios : [];
  const list = scenarios.map((row) => {
    const pct = Number(row.movePercent);
    const moveTxt = Number.isFinite(pct)
      ? (pct > 0 ? `+${pct.toFixed(2)}%` : pct === 0 ? `≈0%` : `${pct.toFixed(2)}%`)
      : "--";
    const dc = forecastDirectionClass(row.direction);
    return `
      <li class="forecast-row">
        <div class="forecast-row-top">
          <span>${escapeHtml(row.label || "情景")}</span>
          <span class="forecast-move ${dc}">${escapeHtml(moveTxt)}</span>
        </div>
        <div class="forecast-prob-track">
          <div class="forecast-prob-fill ${dc}" style="width:${Math.max(6, Number(row.probability) || 0)}%">
            ${Number(row.probability) || 0}%
          </div>
        </div>
      </li>
    `;
  }).join("");

  const riskBlock = Array.isArray(payload.risks) && payload.risks.length ? `
    <strong>风险提示</strong>
    <ul class="risk-list">${payload.risks.map((risk) => `<li>${escapeHtml(risk)}</li>`).join("")}</ul>
  ` : "";

  const warn = payload.llmError
    ? `<p class="forecast-meta">${escapeHtml(payload.llmError)}</p>` : "";

  const src = escapeHtml(payload.source || "unknown");
  const when = payload.generatedAt
    ? escapeHtml(new Date(payload.generatedAt).toLocaleString("zh-CN"))
    : "--";

  els.forecastArea.innerHTML = `
    <article class="forecast-card">
      <div class="forecast-head">
        <h3>${escapeHtml(payload.name)} ${escapeHtml(payload.code)} · 情景概率展望</h3>
        <span class="forecast-meta">来源 ${src} · ${when}</span>
      </div>
      ${warn}
      <p class="forecast-summary">${escapeHtml(String(payload.summary || "").trim())}</p>
      <p class="forecast-meta">${escapeHtml(payload.contextHint || "")}</p>
      <strong>未来约 3 个交易日情境（示意）</strong>
      <ul class="forecast-list">${list || `<li class="forecast-meta">未返回情景条目</li>`}</ul>
      ${riskBlock}
    </article>
  `;
}

function forecastDirectionClass(direction) {
  if (direction === "up") return "up";
  if (direction === "down") return "down";
  return "flat";
}

async function analyzeSelected() {
  const selected = state.stocks.filter((stock) => stock.enabled).map((stock) => stock.code);
  if (!selected.length) return toast("请先勾选需要分析的股票");

  setBusy(true, "正在分析");
  els.analysisArea.innerHTML = `<div class="analysis-card">正在检索昨天下午 15:00 之后的消息，并调用模型生成判断...</div>`;
  try {
    const payload = await api("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codes: selected })
    });
    renderAnalysis(payload);
  } catch (error) {
    els.analysisArea.innerHTML = "";
    toast(error.message || "分析失败");
  } finally {
    setBusy(false);
  }
}

function renderAnalysis(payload) {
  const since = new Date(payload.since);
  els.analysisArea.innerHTML = (payload.results || []).map((item) => {
    const sentimentClass = item.sentiment === "利好" ? "good" : item.sentiment === "利空" ? "bad" : "watch";
    const actionClass = item.action === "买入" ? "good" : item.action === "卖出" ? "bad" : "watch";
    const news = (item.news || []).slice(0, 5);
    return `
      <article class="analysis-card">
        <div class="analysis-head">
          <div>
            <h3>${escapeHtml(item.name)} ${item.code}</h3>
            <p>${escapeHtml(item.summary || "")}</p>
          </div>
          <div>
            <span class="tag ${sentimentClass}">${escapeHtml(item.sentiment || "中性")}</span>
            <span class="tag ${actionClass}">${escapeHtml(item.action || "观望")}</span>
          </div>
        </div>
        <div class="analysis-grid">
          <div><span>置信度</span><strong>${Number(item.confidence || 0)}%</strong></div>
          <div><span>现价</span><strong>${formatPrice(item.quote?.price)}</strong></div>
          <div><span>涨跌幅</span><strong>${formatPercent(item.quote?.changePercent)}</strong></div>
        </div>
        <p class="stock-meta">信息窗口：${formatDateTime(since)} 至现在。来源：${escapeHtml(item.source || "unknown")}</p>
        <strong>判断理由</strong>
        <ul>${(item.reasons || []).map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>
        <strong>风险提示</strong>
        <ul>${(item.risks || []).map((risk) => `<li>${escapeHtml(risk)}</li>`).join("")}</ul>
        ${news.length ? `
          <div class="news-links">
            ${news.map((entry) => `<a href="${entry.url}" target="_blank" rel="noreferrer">${escapeHtml(entry.title || entry.url)}</a>`).join("")}
          </div>
        ` : ""}
      </article>
    `;
  }).join("");
}

function getActiveTrendPoints(code = state.activeCode) {
  if (!code) return [];
  if (state.trendMode === "today") return state.trendsToday.get(code) || [];
  return state.trends90d.get(code) || [];
}

function setTrendMode(mode) {
  if (mode !== "today" && mode !== "90d") return;
  if (state.trendMode === mode) return;
  state.trendMode = mode;
  els.forecastBtn.classList.remove("active");
  renderTrendMode();
  ensureTrendModeData(state.activeCode, mode).finally(() => {
    drawChart(getActiveTrendPoints());
    restartTodayTrendPoll();
  });
}

function renderTrendMode() {
  const isToday = state.trendMode === "today";
  els.todayTrendBtn.classList.toggle("active", isToday);
  els.ninetyTrendBtn.classList.toggle("active", !isToday);
  els.chartTitle.textContent = isToday ? "今日分时走势" : "近 90 个交易日走势";
  els.chartHint.textContent = isToday ? "分时价格（分钟）" : "收盘价（日线）";
}

function drawChart(points = getActiveTrendPoints()) {
  const series = points.filter((point) => Number.isFinite(Number(point?.close)));
  state.chart.points = series;
  const canvas = els.chart;
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(900, Math.floor(rect.width * ratio));
  canvas.height = Math.max(360, Math.floor(rect.height * ratio));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

  const width = canvas.width / ratio;
  const height = canvas.height / ratio;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const pad = { left: 54, right: 62, top: 24, bottom: 38 };
  const values = series.map((point) => Number(point.close));
  if (CHART_DEBUG && state.trendMode === "today") {
    console.log("[chart-debug] today sample", series.slice(0, 5), series.slice(-5));
  }
  state.chart.values = values;
  if (values.length < 2) {
    state.chart.meta = null;
    state.chart.hoverSnap = null;
    renderTrendMode();
    ctx.fillStyle = "#667085";
    ctx.font = "16px Microsoft YaHei, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("暂无走势数据", width / 2, height / 2);
    return;
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || max * 0.05 || 1;
  const previousClose = Number(state.quotes.get(state.activeCode)?.previousClose);
  const pctBase = Number.isFinite(previousClose) && previousClose > 0
    ? previousClose
    : values[0];
  const y = (value) => pad.top + (max - value) / range * (height - pad.top - pad.bottom);
  const x = buildXMapper(series, values.length, width, pad, state.trendMode);
  if (CHART_DEBUG && state.trendMode === "today") {
    const probe = [0, Math.floor(values.length / 2), values.length - 1]
      .filter((idx) => idx >= 0)
      .map((idx) => ({ idx, date: series[idx]?.date, close: values[idx], x: x(idx) }));
    console.log("[chart-debug] x mapping probe", probe);
  }
  state.chart.meta = { width, height, pad, x, y, pctBase, mode: state.trendMode };

  ctx.strokeStyle = "#e6ebf3";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#667085";
  ctx.font = "12px Microsoft YaHei, sans-serif";
  ctx.textAlign = "right";
  drawTodayVerticalGridLines(ctx, x, height, pad, state.trendMode);
  for (let i = 0; i <= 4; i += 1) {
    const value = min + range * i / 4;
    const yy = y(value);
    ctx.beginPath();
    ctx.moveTo(pad.left, yy);
    ctx.lineTo(width - pad.right, yy);
    ctx.stroke();
    ctx.fillText(value.toFixed(2), pad.left - 8, yy + 4);

    const pct = ((value - pctBase) / pctBase) * 100;
    ctx.textAlign = "left";
    ctx.fillStyle = pct > 0 ? "#c81e1e" : pct < 0 ? "#0f9d58" : "#667085";
    ctx.fillText(`${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`, width - pad.right + 8, yy + 4);
    ctx.textAlign = "right";
    ctx.fillStyle = "#667085";
  }

  drawXAxisTicks(ctx, series, x, height, pad, state.trendMode);

  const gradient = ctx.createLinearGradient(0, pad.top, 0, height - pad.bottom);
  gradient.addColorStop(0, "rgba(28,100,242,0.22)");
  gradient.addColorStop(1, "rgba(28,100,242,0)");

  ctx.beginPath();
  values.forEach((value, index) => {
    const xx = x(index);
    const yy = y(value);
    if (index === 0 || shouldBreakLine(series[index - 1], series[index], state.trendMode)) ctx.moveTo(xx, yy);
    else ctx.lineTo(xx, yy);
  });
  ctx.lineTo(x(values.length - 1), height - pad.bottom);
  ctx.lineTo(x(0), height - pad.bottom);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();

  ctx.beginPath();
  values.forEach((value, index) => {
    const xx = x(index);
    const yy = y(value);
    if (index === 0 || shouldBreakLine(series[index - 1], series[index], state.trendMode)) ctx.moveTo(xx, yy);
    else ctx.lineTo(xx, yy);
  });
  ctx.strokeStyle = "#1c64f2";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  const latest = series[series.length - 1];
  const modeHint = state.trendMode === "today" ? "分时价格（分钟）" : "收盘价（日线）";
  const latestLabel = formatAxisFooter(latest?.date, state.trendMode);
  els.chartHint.textContent = latestLabel ? `${modeHint} · 最新 ${latestLabel}` : modeHint;

  drawCrosshair(ctx);
}

/**
 * 垂距阈值：略大一些，陡坡/折线拐角处仍可选中；远端空白区因垂足卡在端点附近仍远大于阈值不会误触
 */
const CROSSHAIR_MAX_DISTANCE_PX = 52;

function closestPointOnSegment(ax, ay, bx, by, px, py) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 1e-12) {
    t = ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
  }
  const fx = ax + t * dx;
  const fy = ay + t * dy;
  const distSq = (px - fx) ** 2 + (py - fy) ** 2;
  return { t, fx, fy, distSq };
}

function snapCrosshairToPolyline(meta, series, values, localX, localY) {
  const n = values.length;
  if (!meta || n < 2 || !series.length) return null;
  const { pad } = meta;
  if (
    localY < pad.top
    || localY > meta.height - pad.bottom
    || localX < pad.left
    || localX > meta.width - pad.right
  ) {
    return null;
  }

  const maxSq = CROSSHAIR_MAX_DISTANCE_PX * CROSSHAIR_MAX_DISTANCE_PX;
  let best = null;
  let bestDistSq = Infinity;

  for (let i = 0; i < n - 1; i += 1) {
    if (shouldBreakLine(series[i], series[i + 1], meta.mode)) continue;
    const xa = meta.x(i);
    const xb = meta.x(i + 1);
    if (!Number.isFinite(xa) || !Number.isFinite(xb)) continue;
    const ya = meta.y(values[i]);
    const yb = meta.y(values[i + 1]);
    const { t, fx, fy, distSq } = closestPointOnSegment(xa, ya, xb, yb, localX, localY);
    if (distSq > maxSq || distSq > bestDistSq) continue;
    const denom = xb - xa;
    const close = values[i] + t * (values[i + 1] - values[i]);
    if (!Number.isFinite(close)) continue;
    const timeLabel =
      meta.mode === "today" && Math.abs(denom) >= 1e-9
        ? interpolateTimeLabel(series[i]?.date, series[i + 1]?.date, t)
        : (t <= 0.5
          ? formatAxisTime(series[i]?.date, meta.mode)
          : formatAxisTime(series[i + 1]?.date, meta.mode));
    bestDistSq = distSq;
    best = { vx: fx, vy: fy, close, timeLabel };
  }

  /** 首尾样本点（拐角或极短线段时垂足可能偏离顶点） */
  const cornerIdx = new Set([0, n - 1]);
  for (const idx of cornerIdx) {
    const xv = meta.x(idx);
    const yv = meta.y(values[idx]);
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
    const distSq = (localX - xv) ** 2 + (localY - yv) ** 2;
    if (distSq <= maxSq && distSq < bestDistSq) {
      bestDistSq = distSq;
      best = {
        vx: xv,
        vy: yv,
        close: values[idx],
        timeLabel: formatAxisTime(series[idx]?.date, meta.mode)
      };
    }
  }

  return best;
}

function interpolateTimeLabel(a, b, t) {
  const ma = String(a || "").match(/(\d{2}):(\d{2})\s*$/);
  const mb = String(b || "").match(/(\d{2}):(\d{2})\s*$/);
  if (ma && mb) {
    const mida = Number(ma[1]) * 60 + Number(ma[2]);
    const midb = Number(mb[1]) * 60 + Number(mb[2]);
    const mid = Math.round(mida + t * (midb - mida));
    const hh = Math.floor(mid / 60);
    const mm = mid % 60;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  }
  return formatAxisTime(t <= 0.5 ? a : b, "today");
}

function handleChartMouseMove(event) {
  const { meta, values, points } = state.chart;
  if (!meta || values.length < 2 || !points.length) return;
  const rect = els.chart.getBoundingClientRect();
  const localX = event.clientX - rect.left;
  const localY = event.clientY - rect.top;
  const snap = snapCrosshairToPolyline(meta, points, values, localX, localY);
  const prev = state.chart.hoverSnap;
  const same =
    (snap == null && prev == null)
    || (snap && prev && Math.abs(snap.vx - prev.vx) < 0.5 && Math.abs(snap.vy - prev.vy) < 0.5
      && Math.abs(snap.close - prev.close) < 1e-6 && snap.timeLabel === prev.timeLabel);
  if (same) return;
  state.chart.hoverSnap = snap;
  drawChart(state.chart.points);
}

function handleChartMouseLeave() {
  if (state.chart.hoverSnap === null) return;
  state.chart.hoverSnap = null;
  drawChart(state.chart.points);
}

function drawCrosshair(ctx) {
  const { hoverSnap, meta } = state.chart;
  if (!meta || !hoverSnap || !Number.isFinite(hoverSnap.close)) return;

  const xx = hoverSnap.vx;
  const yy = hoverSnap.vy;
  const priceLabel = hoverSnap.close.toFixed(2);
  const timeLabel = hoverSnap.timeLabel;
  const pct = ((hoverSnap.close - meta.pctBase) / meta.pctBase) * 100;
  const pctLabel = `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;

  ctx.save();
  ctx.strokeStyle = "rgba(23,32,51,0.45)";
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(meta.pad.left, yy);
  ctx.lineTo(meta.width - meta.pad.right, yy);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(xx, meta.pad.top);
  ctx.lineTo(xx, meta.height - meta.pad.bottom);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = "#1f2937";
  ctx.fillRect(6, yy - 10, 42, 20);
  ctx.fillStyle = pct > 0 ? "#c81e1e" : pct < 0 ? "#0f9d58" : "#1f2937";
  ctx.fillRect(meta.width - meta.pad.right + 6, yy - 10, 52, 20);
  ctx.fillRect(xx - 26, meta.height - meta.pad.bottom + 6, 52, 18);

  ctx.fillStyle = "#ffffff";
  ctx.font = "12px Microsoft YaHei, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(priceLabel, 27, yy);
  ctx.fillText(pctLabel, meta.width - meta.pad.right + 32, yy);
  ctx.fillText(timeLabel, xx, meta.height - meta.pad.bottom + 15);
  ctx.restore();
}

async function api(url, options = {}) {
  if (
    typeof location !== "undefined"
    && location.protocol === "file:"
    && String(url || "").startsWith("/api/")
  ) {
    throw new Error(
      "无法请求接口：请在本项目目录运行 npm start，用浏览器打开终端里提示的 http://localhost:端口，不要双击本地 HTML 文件"
    );
  }
  let response = await fetch(url, {
    cache: "no-store",
    ...options,
    headers: { Accept: "application/json", ...(options.headers || {}) }
  });

  /** 极少数环境下 POST 未命中路由时，forecast 可走 GET ?code= 兜底 */
  if (
    !response.ok
    && response.status === 404
    && String(options.method || "").toUpperCase() === "POST"
    && String(url || "").includes("/api/forecast")
  ) {
    let codeFallback = "";
    try {
      const body = typeof options.body === "string" ? JSON.parse(options.body) : {};
      codeFallback = String(body.code || "").replace(/\D/g, "").slice(0, 6);
    } catch {
      /* skip */
    }
    if (/^\d{6}$/.test(codeFallback)) {
      response = await fetch(`/api/forecast?code=${encodeURIComponent(codeFallback)}`, {
        cache: "no-store",
        headers: { Accept: "application/json" }
      });
    }
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `请求失败：${response.status}`);
  return payload;
}

function setBusy(value, text = "") {
  state.loading = value;
  els.analyzeBtn.disabled = value;
  els.refreshBtn.disabled = value;
  els.forecastBtn.disabled = value;
  els.analyzeBtn.textContent = value ? text : "分析勾选股票";
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}

function trendClass(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) return "neutral";
  return number > 0 ? "up" : "down";
}

function formatPrice(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "--";
}

function formatPercent(value) {
  return Number.isFinite(Number(value)) ? `${Number(value).toFixed(2)}%` : "--";
}

function formatSigned(value) {
  if (!Number.isFinite(Number(value))) return "--";
  return Number(value) > 0 ? `+${Number(value).toFixed(2)}` : Number(value).toFixed(2);
}

function formatDateTime(value) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(value);
}

function formatAxisTime(value, mode = "today") {
  if (!value) return "--:--";
  const text = String(value).trim();
  if (mode === "today") {
    if (text.includes(":")) {
      const parts = text.split(" ");
      return parts[parts.length - 1].slice(0, 5);
    }
    return text.slice(-5);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text.slice(5);
  if (text.includes(" ")) return text.split(" ")[0].slice(5);
  return text.slice(0, 10).slice(5);
}

function formatAxisFooter(value, mode = "today") {
  if (!value) return "";
  const text = String(value).trim();
  if (mode === "today") return text;
  return text.slice(0, 10);
}

async function ensureTrendModeData(code, mode) {
  if (!code) return;
  const points = mode === "today"
    ? (state.trendsToday.get(code) || [])
    : (state.trends90d.get(code) || []);
  if (mode === "today") {
    if (isTodaySeriesValid(points)) return;
    await fetchTrendMode(code, mode);
    return;
  }
  if (points.length > 0) return;
  await fetchTrendMode(code, mode);
}

async function fetchTrendMode(code, mode) {
  try {
    const payload = await api(`/api/trend?code=${code}&range=${mode}`);
    const points = Array.isArray(payload.points) ? payload.points : [];
    if (mode === "today") state.trendsToday.set(code, points);
    else state.trends90d.set(code, points);
  } catch {
    if (mode === "today") state.trendsToday.set(code, []);
    else state.trends90d.set(code, []);
  }
}

function stopTodayTrendPoll() {
  if (todayTrendPollTimer != null) {
    clearInterval(todayTrendPollTimer);
    todayTrendPollTimer = null;
  }
}

function restartTodayTrendPoll() {
  stopTodayTrendPoll();
  if (state.trendMode !== "today") return;
  const code = state.activeCode;
  if (!code || !state.quotes.has(code)) return;
  void pollActiveTodayTrendOnce();
  todayTrendPollTimer = setInterval(() => void pollActiveTodayTrendOnce(), TODAY_TREND_POLL_MS);
}

let pollActiveTodayInFlight = false;

async function pollActiveTodayTrendOnce() {
  const code = state.activeCode;
  if (!code || state.trendMode !== "today") return;
  if (state.loading) return;
  if (!state.quotes.has(code)) return;
  if (pollActiveTodayInFlight) return;
  pollActiveTodayInFlight = true;
  try {
    const [payload] = await Promise.all([
      api(`/api/trend?code=${code}&range=today`),
      refreshQuoteQuiet(code)
    ]);
    const points = Array.isArray(payload?.points) ? payload.points : [];
    state.trendsToday.set(code, points);
    if (code !== state.activeCode || state.trendMode !== "today") return;
    const quote = state.quotes.get(code);
    if (quote) paintActiveQuote(code, quote);
    renderStocks();
    drawChart(getActiveTrendPoints(code));
  } catch {
    /* 轮询失败不弹窗，下次再试 */
  } finally {
    pollActiveTodayInFlight = false;
  }
}

async function refreshQuoteQuiet(code) {
  try {
    const quote = await api(`/api/quote?code=${code}`);
    state.quotes.set(code, quote);
  } catch {
    /* 保持上次报价 */
  }
}

function buildTodayAxisTimeSlots(stepMinutes) {
  const out = [];
  const pushRange = (startMin, endMin) => {
    let cursor = startMin;
    while (cursor <= endMin) {
      const hh = Math.floor(cursor / 60);
      const mm = cursor % 60;
      out.push(`${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`);
      cursor += stepMinutes;
    }
  };
  pushRange(9 * 60 + 30, 11 * 60 + 30);
  pushRange(13 * 60, 15 * 60);
  return out;
}

function isTodayMajorVerticalSlot(hhmm) {
  const m = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  if (m >= 9 * 60 + 30 && m <= 11 * 60 + 30) {
    return (m - (9 * 60 + 30)) % 30 === 0;
  }
  if (m >= 13 * 60 && m <= 15 * 60) {
    return (m - 13 * 60) % 30 === 0;
  }
  return false;
}

/** 今日：15 分钟细竖线（绘图区）+ 整点/:30 加重，便于对齐选点 */
function drawTodayVerticalGridLines(ctx, xMapper, height, pad, mode) {
  if (mode !== "today") return;
  const slots = buildTodayAxisTimeSlots(15);
  for (const hhmm of slots) {
    const xx = xMapper(hhmm);
    if (!Number.isFinite(xx)) continue;
    const major = isTodayMajorVerticalSlot(hhmm);
    ctx.beginPath();
    ctx.strokeStyle = major ? "rgba(230, 235, 243, 0.95)" : "rgba(230, 235, 243, 0.45)";
    ctx.lineWidth = major ? 1 : 0.65;
    ctx.moveTo(xx + 0.5, pad.top);
    ctx.lineTo(xx + 0.5, height - pad.bottom);
    ctx.stroke();
  }
}

function drawXAxisTicks(ctx, points, x, height, pad, mode) {
  ctx.textAlign = "center";
  ctx.fillStyle = "#667085";
  ctx.strokeStyle = "#d8e1ee";
  if (mode === "today") {
    const slots = buildTodayAxisTimeSlots(15);
    slots.forEach((label) => {
      const xx = x(label);
      const mins = Number(label.slice(0, 2)) * 60 + Number(label.slice(3, 5));
      const showText = label.endsWith(":00") || label.endsWith(":30");
      ctx.beginPath();
      ctx.strokeStyle = showText ? "#c5cedd" : "#e6ebf3";
      const tickLen = showText ? 5 : 3;
      ctx.moveTo(xx, height - pad.bottom);
      ctx.lineTo(xx, height - pad.bottom + tickLen);
      ctx.stroke();
      if (showText) {
        ctx.font = mins % 60 === 0
          ? "11px Microsoft YaHei, sans-serif"
          : "10px Microsoft YaHei, sans-serif";
        ctx.fillStyle = "#667085";
        ctx.fillText(label, xx, height - 9);
      }
    });
    return;
  }
  const tickCount = 9;
  for (let i = 0; i <= tickCount; i += 1) {
    const index = Math.round(i / tickCount * (points.length - 1));
    const xx = x(index);
    ctx.beginPath();
    ctx.moveTo(xx, height - pad.bottom);
    ctx.lineTo(xx, height - pad.bottom + 4);
    ctx.stroke();
    ctx.fillText(formatAxisTime(points[index]?.date, mode), xx, height - 10);
  }
}

function buildXMapper(points, length, width, pad, mode) {
  const innerWidth = width - pad.left - pad.right;
  if (mode !== "today") {
    return (index) => pad.left + index / Math.max(length - 1, 1) * innerWidth;
  }
  const morningWeight = 0.46;
  const afternoonStart = 0.54;
  const minuteByIndex = points.map((point) => minuteOfTradingDay(point.date));
  const fromLabel = (label) => {
    const minute = minuteOfTradingLabel(label);
    if (!Number.isFinite(minute)) return pad.left;
    if (minute <= 120) return pad.left + (minute / 120) * (innerWidth * morningWeight);
    return pad.left + (innerWidth * afternoonStart) + ((minute - 120) / 120) * (innerWidth * morningWeight);
  };
  const hasValidMinute = minuteByIndex.some((item) => Number.isFinite(item));
  if (!hasValidMinute) {
    return (indexOrLabel) => {
      if (typeof indexOrLabel === "string") return fromLabel(indexOrLabel);
      return pad.left + indexOrLabel / Math.max(length - 1, 1) * innerWidth;
    };
  }
  const fromMinute = (minute) => {
    if (minute == null) return pad.left;
    if (minute <= 120) return pad.left + (minute / 120) * (innerWidth * morningWeight);
    return pad.left + (innerWidth * afternoonStart) + ((minute - 120) / 120) * (innerWidth * morningWeight);
  };
  return (indexOrLabel) => {
    if (typeof indexOrLabel === "string") return fromLabel(indexOrLabel);
    const minute = minuteByIndex[indexOrLabel];
    if (!Number.isFinite(minute)) {
      return pad.left + indexOrLabel / Math.max(length - 1, 1) * innerWidth;
    }
    return fromMinute(minute);
  };
}

function minuteOfTradingDay(value) {
  const hm = extractHourMinute(value);
  if (!hm) return null;
  const { hh, mm } = hm;
  const minute = hh * 60 + mm;
  const morningStart = 9 * 60 + 30;
  const morningEnd = 11 * 60 + 30;
  const afternoonStart = 13 * 60;
  const afternoonEnd = 15 * 60;
  if (minute < morningStart || minute > afternoonEnd) return null;
  if (minute <= morningEnd) return minute - morningStart;
  if (minute < afternoonStart) return null;
  return 120 + (minute - afternoonStart);
}

function minuteOfTradingLabel(label) {
  const [h, m] = label.split(":").map(Number);
  const minute = h * 60 + m;
  const morningStart = 9 * 60 + 30;
  const afternoonStart = 13 * 60;
  if (minute <= 11 * 60 + 30) return minute - morningStart;
  return 120 + (minute - afternoonStart);
}

function shouldBreakLine(prev, next, mode) {
  if (mode !== "today" || !prev || !next) return false;
  const prevMinute = minuteOfTradingDay(prev.date);
  const nextMinute = minuteOfTradingDay(next.date);
  if (prevMinute == null || nextMinute == null) return true;
  return (prevMinute <= 120 && nextMinute > 120) || (nextMinute - prevMinute > 45);
}

function isTodaySeriesValid(points) {
  const sample = points.slice(0, 30);
  if (!sample.length) return false;
  let good = 0;
  for (const point of sample) {
    const minute = minuteOfTradingDay(point?.date);
    if (Number.isFinite(Number(point?.close)) && Number.isFinite(minute)) good += 1;
  }
  return good >= Math.max(5, Math.floor(sample.length * 0.5));
}

function extractHourMinute(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const colonMatch = text.match(/(\d{2}):(\d{2})/);
  if (colonMatch) {
    return { hh: Number(colonMatch[1]), mm: Number(colonMatch[2]) };
  }
  const digits = text.replace(/\D/g, "");
  if (digits.length >= 4) {
    const hh = Number(digits.slice(-4, -2));
    const mm = Number(digits.slice(-2));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return { hh, mm };
  }
  return null;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[char]));
}
