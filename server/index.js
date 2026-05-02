import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const publicDir = path.join(rootDir, "public");
const env = await loadEnv(path.join(rootDir, ".env"));
const PORT = Number(process.env.PORT || env.PORT || 3000);
const MAX_PORT_RETRIES = 20;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    let pathClean = url.pathname.replace(/\/+$/, "") || "/";
    try {
      pathClean = decodeURIComponent(pathClean);
    } catch {
      /* keep pathClean */
    }
    pathClean = pathClean.replace(/\/{2,}/g, "/") || "/";
    const method = String(req.method || "GET").toUpperCase();

    if (method === "OPTIONS" && pathClean.startsWith("/api/")) {
      res.writeHead(204, corsPreflightHeaders(req));
      res.end();
      return;
    }

    if (pathClean === "/api/quote") {
      return json(res, await handleQuote(url));
    }

    if (pathClean === "/api/trend") {
      return json(res, await handleTrend(url));
    }

    if (pathClean === "/api/analyze" && method === "POST") {
      const body = await readJson(req);
      return json(res, await handleAnalyze(body));
    }

    if (pathClean === "/api/forecast") {
      if (method === "POST") {
        const body = await readJson(req);
        return json(res, await handleForecast(body));
      }
      if (method === "GET") {
        const code = url.searchParams.get("code");
        return json(res, await handleForecast({ code }));
      }
      return json(res, { error: "请使用 POST(JSON body) 或 GET(?code=)" }, 405);
    }

    if (pathClean.startsWith("/api/")) {
      return json(res, { error: "接口不存在" }, 404);
    }

    return serveStatic(url.pathname, res);
  } catch (error) {
    console.error(error);
    return json(res, { error: error.message || "服务器异常" }, error.status || 500);
  }
});

startServer(PORT);

function startServer(initialPort) {
  let currentPort = initialPort;
  let hasLogged = false;

  const listen = () => {
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE" && currentPort < initialPort + MAX_PORT_RETRIES) {
        const nextPort = currentPort + 1;
        console.warn(`Port ${currentPort} is in use, retrying on ${nextPort}...`);
        currentPort = nextPort;
        return listen();
      }
      throw error;
    });

    server.listen(currentPort, () => {
      if (!hasLogged) {
        console.log(`Stock Assistant is running at http://localhost:${currentPort}`);
        hasLogged = true;
      }
    });
  };

  listen();
}

async function loadEnv(filePath) {
  try {
    const content = await readFile(filePath, "utf8");
    const result = {};
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const index = line.indexOf("=");
      if (index === -1) continue;
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).trim().replace(/^["']|["']$/g, "");
      result[key] = value;
      process.env[key] ||= value;
    }
    return result;
  } catch {
    return {};
  }
}

async function serveStatic(requestPath, res) {
  const normalized = requestPath === "/" ? "/index.html" : decodeURIComponent(requestPath);
  const filePath = path.resolve(publicDir, `.${normalized}`);

  if (!filePath.startsWith(publicDir)) {
    return json(res, { error: "非法路径" }, 403);
  }

  try {
    const buffer = await readFile(filePath);
    const type = MIME[path.extname(filePath)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(buffer);
  } catch {
    const index = await readFile(path.join(publicDir, "index.html"));
    res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" });
    res.end(index);
  }
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function corsPreflightHeaders(req) {
  const reqHdr = req.headers["access-control-request-headers"];
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers": typeof reqHdr === "string" && reqHdr
      ? reqHdr
      : "Content-Type, Accept, Authorization",
    "Access-Control-Max-Age": "86400"
  };
}

function json(res, data, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization",
    "Cache-Control": "no-store, max-age=0"
  });
  res.end(JSON.stringify(data));
}

function normalizeCode(input) {
  const code = String(input || "").replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(code)) {
    const error = new Error("股票代码必须是 6 位数字");
    error.status = 400;
    throw error;
  }
  return code;
}

function marketOf(code) {
  if (code.startsWith("6")) return { market: "SH", secid: `1.${code}` };
  if (code.startsWith("8") || code.startsWith("4")) return { market: "BJ", secid: `0.${code}` };
  return { market: "SZ", secid: `0.${code}` };
}

function numberOrNull(value, scale = 1) {
  if (value === undefined || value === null || value === "-" || Number(value) < -900000000) return null;
  return Number(value) / scale;
}

async function handleQuote(url) {
  const code = normalizeCode(url.searchParams.get("code"));
  return getQuote(code);
}

async function getQuote(code) {
  const { market, secid } = marketOf(code);
  const fields = [
    "f57",
    "f58",
    "f43",
    "f44",
    "f45",
    "f46",
    "f47",
    "f48",
    "f60",
    "f169",
    "f168",
    "f170",
    "f116",
    "f117"
  ].join(",");
  const endpoint = `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=${fields}`;
  const payload = await fetchJson(endpoint);
  const data = payload.data;
  if (!data) throw new Error(`未获取到 ${code} 的行情`);
  const price = numberOrNull(data.f43, 100);
  const previousClose = numberOrNull(data.f60, 100);
  return {
    code,
    market,
    name: data.f58 || code,
    price,
    high: numberOrNull(data.f44, 100),
    low: numberOrNull(data.f45, 100),
    open: numberOrNull(data.f46, 100),
    volume: numberOrNull(data.f47),
    amount: numberOrNull(data.f48),
    previousClose,
    turnoverRate: numberOrNull(data.f168, 100),
    changePercent: numberOrNull(data.f170, 100),
    changeAmount: numberOrNull(data.f169, 100),
    totalValue: numberOrNull(data.f116),
    floatValue: numberOrNull(data.f117),
    updatedAt: new Date().toISOString()
  };
}

async function loadTrendSeries(code, range) {
  const { secid } = marketOf(code);
  if (range === "today") {
    const trendsEndpoint = (ndays) =>
      "https://push2his.eastmoney.com/api/qt/stock/trends2/get"
      + `?secid=${secid}&ndays=${ndays}&iscr=0&iscca=0&fields1=f1,f2,f3,f4,f5`
      + "&fields2=f51,f52,f53,f54,f55,f56,f57,f58";

    const MIN_INTRADAY_POINTS = 30;
    let payload = await fetchJson(trendsEndpoint(1));
    let trends = payload?.data?.trends || [];

    if (trends.length < MIN_INTRADAY_POINTS) {
      payload = await fetchJson(trendsEndpoint(5));
      trends = payload?.data?.trends || [];
    }

    const preClose = Number(
      payload?.data?.preClose
      || payload?.data?.prePrice
      || payload?.data?.f58
      || 0
    );
    const rawPoints = parseTrendTrendsToPoints(trends, preClose);
    const filtered = rawPoints.filter(
      (point) => Number.isFinite(point.close) && point.close > 0 && isTradingMinute(point.date)
    );
    const points = pickLatestTradingSessionPoints(filtered);
    return { code, range, points };
  }

  const endpoint = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
    + `?secid=${secid}&klt=101&fqt=1&beg=0&end=20500101`
    + "&fields1=f1,f2,f3,f4,f5"
    + "&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61";
  const payload = await fetchJson(endpoint);
  const klines = payload?.data?.klines || [];
  return {
    code,
    range,
    points: klines.slice(-90).map((line) => {
      const [date, open, close, high, low, volume, amount, amplitude, changePercent] = line.split(",");
      return {
        date,
        open: Number(open),
        close: Number(close),
        high: Number(high),
        low: Number(low),
        volume: Number(volume),
        amount: Number(amount),
        amplitude: Number(amplitude),
        changePercent: Number(changePercent)
      };
    })
  };
}

async function handleTrend(url) {
  const code = normalizeCode(url.searchParams.get("code"));
  const range = url.searchParams.get("range") === "90d" ? "90d" : "today";
  const debug = url.searchParams.get("debug") === "1";
  const out = await loadTrendSeries(code, range);
  if (debug && range === "today") {
    console.log("[trend-debug] code=%s range=today pts=%d", code, out.points?.length ?? 0);
    console.log("[trend-debug] session-head:", (out.points || []).slice(0, 5));
    console.log("[trend-debug] session-tail:", (out.points || []).slice(-5));
  }
  return out;
}

function buildForecastContext(quote, todayPoints, dailyPoints) {
  const daily = dailyPoints || [];
  const recent = daily.slice(-20);
  const pctChanges = recent
    .map((bar) => Number(bar.changePercent))
    .filter((v) => Number.isFinite(v));
  const mean =
    pctChanges.length > 0
      ? pctChanges.reduce((acc, cur) => acc + cur, 0) / pctChanges.length
      : Number(quote.changePercent) || 0;
  const variance =
    pctChanges.length > 1
      ? pctChanges.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / (pctChanges.length - 1)
      : (Math.abs(mean) ** 2) || 2.25;
  const volatilityDailyPct = Math.sqrt(Math.max(variance, 1e-6));

  let sessionIntraPct = null;
  if (todayPoints?.length >= 2) {
    const c0 = Number(todayPoints[0]?.close);
    const cN = Number(todayPoints[todayPoints.length - 1]?.close);
    if (Number.isFinite(c0) && c0 > 0 && Number.isFinite(cN)) sessionIntraPct = ((cN - c0) / c0) * 100;
  }

  const textSummary =
    `${quote.name || quote.code}（${quote.code}）现价 ${formatPrice(quote.price)}，` +
      `较前收涨跌 ${formatPercent(quote.changePercent)}；日线近 ${pctChanges.length} 个交易日平均单日涨跌约 ${mean.toFixed(2)}%，` +
      `波动估计约 ±${volatilityDailyPct.toFixed(2)}%（统计口径粗略）；分时完整度 ${todayPoints?.length ?? 0} 点。`;

  return {
    textSummary,
    meanRecentDailyPct: mean,
    volatilityDailyPct,
    sampleDailyChanges: pctChanges.slice(-10),
    sessionIntraPct,
    barsToday: todayPoints?.length ?? 0,
    barsDailyRecent: pctChanges.length
  };
}

function buildForecastFallback(ctx) {
  const v = Math.min(6, Math.max(0.6, Number(ctx.volatilityDailyPct) || 1.5));
  const d = Number(ctx.meanRecentDailyPct) || 0;
  /** 粗略 3 日累计情景：乘以 ~sqrt(3) 的体感放大较小，仅用简单倍数示意 */
  const scale = Math.min(5, Math.max(0.15, Math.abs(v) * 2 + Math.abs(d)));
  const up = +(Math.min(v * 3, scale * 3, 12)).toFixed(2);
  const dn = +(Math.min(v * 3, scale * 3, 12)).toFixed(2);

  let scenarios = [
    {
      label: `震荡上行（累计约 +${Math.min(up, 8)}%）`,
      direction: "up",
      movePercent: +(Math.min(up, 8).toFixed(2)),
      probability: d > 0.3 ? 36 : d < -0.3 ? 24 : 32
    },
    {
      label: `区间震荡 / 基本持平（约 ±${(v * 0.8).toFixed(2)}% 内）`,
      direction: "flat",
      movePercent: 0,
      probability: 38
    },
    {
      label: `震荡下行（累计约 -${Math.min(dn, 8)}%）`,
      direction: "down",
      movePercent: -Math.min(dn, 8),
      probability: d > 0.3 ? 24 : d < -0.3 ? 36 : 28
    }
  ];
  scenarios = normalizeScenarioProbabilities(scenarios);
  const sum = scenarios.reduce((a, b) => a + b.movePercent * b.probability, 0) / 100;
  return {
    summary:
      `基于近端波动与趋势的粗估：短期仍可能宽幅震荡，以下为规则生成的参考情景（非预测承诺）。隐含加权平均约 ${sum.toFixed(2)}%\n参照：${ctx.textSummary}`,
    scenarios,
    risks: [
      `统计样本仅覆盖约 ${ctx.barsDailyRecent} 个交易日，波动估计 ${Number(ctx.volatilityDailyPct || 0).toFixed(2)}%。`,
      "情景概率为示意性分拆，与实际市场演化可能偏差极大。",
      "不构成投资建议，决策请独立判断。"
    ]
  };
}

function normalizeForecastScenariosFromModel(rawList) {
  const list = (Array.isArray(rawList) ? rawList : [])
    .map((item) => {
      const probability = Number(item.probability ?? item.prob ?? item.percent);
      let movePercent = Number(
        item.movePercent ?? item.changePercent ?? item.expectedChangePct ?? item.pctEstimate
      );
      if (!Number.isFinite(movePercent)) {
        const s = String(item.moveRange ?? item.estimatedMove ?? item.range ?? "").replace(/％/g, "%");
        const m = s.match(/([+-]?\d+(?:\.\d+)?)\s*%/);
        if (m) movePercent = Number(m[1]);
      }
      let direction = ["up", "down", "flat"].includes(item.direction)
        ? item.direction
        : "flat";
      if (direction === "flat" && Number.isFinite(movePercent)) {
        if (movePercent > 0.05) direction = "up";
        else if (movePercent < -0.05) direction = "down";
      }
      return {
        label: String(item.label || item.title || item.scenario || "").trim(),
        direction,
        movePercent: Number.isFinite(movePercent) ? movePercent : 0,
        probability: Number.isFinite(probability) ? Math.round(probability) : 0
      };
    })
    .filter((item) => item.label);
  if (!list.length) return [];
  return normalizeScenarioProbabilities(list);
}

function normalizeScenarioProbabilities(scenarios) {
  const base = scenarios
    .filter(Boolean)
    .slice(0, 8)
    .map((item) => ({
      label: String(item.label || "").trim(),
      direction: ["up", "down", "flat"].includes(item.direction) ? item.direction : "flat",
      movePercent: Number.isFinite(Number(item.movePercent)) ? Number(item.movePercent) : 0,
      probability: Math.max(0, Math.round(Number(item.probability)))
    }))
    .filter((item) => item.label);
  if (!base.length) return [];

  let sum = base.reduce((acc, row) => acc + row.probability, 0);
  if (sum <= 0) {
    base.forEach((row, idx) => {
      const n = base.length;
      row.probability = Math.floor(100 / n) + (idx < 100 % n ? 1 : 0);
    });
    return base;
  }
  base.forEach((row) => {
    row.probability = Math.max(1, Math.round((row.probability / sum) * 100));
  });
  sum = base.reduce((acc, row) => acc + row.probability, 0);
  if (sum !== 100 && base.length) base[base.length - 1].probability += 100 - sum;

  return base;
}

async function handleForecast(body) {
  const rawCode = body?.code;
  if (rawCode == null || rawCode === "") {
    const err = new Error("缺少当前股票代码");
    err.status = 400;
    throw err;
  }
  const code = normalizeCode(String(rawCode));

  const [quote, todayData, d90Data] = await Promise.all([
    getQuote(code),
    loadTrendSeries(code, "today"),
    loadTrendSeries(code, "90d")
  ]);

  const context = buildForecastContext(quote, todayData.points, d90Data.points);
  const fallback = buildForecastFallback(context);

  const apiKey = env.LLM_API_KEY || process.env.LLM_API_KEY;
  const baseUrl = (env.LLM_BASE_URL || process.env.LLM_BASE_URL || "").replace(/\/+$/, "");
  const model = env.LLM_MODEL || process.env.LLM_MODEL || "deepseek-chat";

  if (!apiKey || !baseUrl) {
    return {
      code,
      name: quote.name,
      quote,
      contextHint: context.textSummary,
      ...fallback,
      source: "rule",
      generatedAt: new Date().toISOString()
    };
  }

  try {
    const payload = await fetchJson(`${chatCompletionsUrl(baseUrl)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.35,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "你是严谨的 A 股行情分析师。仅依据用户给的成交量价摘要推演未来约 3 个交易日可能的路径分布，必须使用概率表达不确定性，严禁编造未见信息。输出 JSON：summary（字符串）、scenarios（数组，每项含 label、direction(up|down|flat)、movePercent 数字「未来约3个交易日相对现价累计涨跌幅%」可为负、probability 整数 0-100）、risks（字符串数组）。至少 3 条情景，probability 之和尽量为 100；不得写出确定收益。"
          },
          {
            role: "user",
            content: JSON.stringify({
              horizon: "~3个交易日",
              context: context.textSummary,
              extras: {
                meanRecentDailyPct: context.meanRecentDailyPct,
                volatilityDailyPct: context.volatilityDailyPct,
                lastSampleDailyPct: context.sampleDailyChanges.slice(-5),
                sessionIntraPct: context.sessionIntraPct,
                barsToday: context.barsToday
              },
              hint: `参考波动约 ±${context.volatilityDailyPct.toFixed(2)}%/日量级，可自行设定合理情景与概率。`
            })
          }
        ]
      })
    });

    const content = payload?.choices?.[0]?.message?.content || "";
    const parsed = parseModelJson(content);
    const scenarioRaw =
      parsed.scenarios
      || parsed.cases
      || parsed.paths
      || parsed.items
      || parsed.forecast?.scenarios
      || parsed["情景列表"];
    const fromModel = normalizeForecastScenariosFromModel(scenarioRaw);
    const scenarios = fromModel.length >= 3 ? fromModel : fallback.scenarios;
    const risks = Array.isArray(parsed.risks) && parsed.risks.length
      ? parsed.risks.map((r) => String(r))
      : fallback.risks;

    return {
      code,
      name: quote.name,
      quote,
      contextHint: context.textSummary,
      summary: typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : fallback.summary,
      scenarios,
      risks,
      source: fromModel.length >= 3 ? "llm" : "rule+llm",
      generatedAt: new Date().toISOString()
    };
  } catch (error) {
    console.warn(`Forecast LLM failed for ${code}:`, error.message);
    return {
      code,
      name: quote.name,
      quote,
      contextHint: context.textSummary,
      ...fallback,
      source: "rule",
      llmError: "大模型调用失败，以下为本地规则生成",
      generatedAt: new Date().toISOString()
    };
  }
}

async function handleAnalyze(body) {
  const codes = Array.isArray(body.codes) ? body.codes.map(normalizeCode) : [];
  if (!codes.length) {
    const error = new Error("请选择至少一只股票进行分析");
    error.status = 400;
    throw error;
  }

  const since = getSinceBeijingISO();
  const quotes = await Promise.all(codes.map((code) => getQuote(code)));
  const newsGroups = await Promise.all(quotes.map((quote) => searchStockNews(quote, since)));
  const results = await Promise.all(quotes.map((quote, index) => analyzeOne(quote, newsGroups[index], since)));

  return {
    since,
    generatedAt: new Date().toISOString(),
    results
  };
}

function getSinceBeijingISO() {
  const now = new Date();
  const beijingNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const since = new Date(Date.UTC(
    beijingNow.getUTCFullYear(),
    beijingNow.getUTCMonth(),
    beijingNow.getUTCDate() - 1,
    7,
    0,
    0
  ));
  return since.toISOString();
}

async function searchStockNews(quote, since) {
  const key = env.TAVILY_API_KEY || process.env.TAVILY_API_KEY || env.SERPAPI_API_KEY || process.env.SERPAPI_API_KEY;
  if (!key) return [];

  const query = `"${quote.name}" OR "${quote.code}" A股 公告 新闻 研报 利好 利空 ${since} 之后`;
  try {
    const payload = await fetchJson("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${key}` },
      body: JSON.stringify({
        query,
        topic: "news",
        search_depth: "advanced",
        max_results: 8,
        include_answer: false,
        include_raw_content: false
      })
    });

    const sinceTime = Date.parse(since);
    return (payload.results || [])
      .map((item) => ({
        title: item.title || "",
        url: item.url || "",
        content: String(item.content || "").slice(0, 900),
        publishedDate: item.published_date || item.publishedDate || null,
        score: item.score
      }))
      .filter((item) => isRelevantNews(item, quote))
      .filter((item) => {
        const publishedAt = Date.parse(item.publishedDate || "");
        return Number.isNaN(publishedAt) || publishedAt >= sinceTime;
      });
  } catch (error) {
    console.warn(`Tavily search failed for ${quote.code}:`, error.message);
    return [];
  }
}

function isRelevantNews(item, quote) {
  const haystack = `${item.title} ${item.content} ${item.url}`.toLowerCase();
  return haystack.includes(quote.code.toLowerCase()) || haystack.includes(String(quote.name || "").toLowerCase());
}

async function analyzeOne(quote, news, since) {
  const fallback = buildFallbackAnalysis(quote, news, since);
  const apiKey = env.LLM_API_KEY || process.env.LLM_API_KEY;
  if (!apiKey) return fallback;

  const baseUrl = (env.LLM_BASE_URL || process.env.LLM_BASE_URL || "").replace(/\/+$/, "");
  const model = env.LLM_MODEL || process.env.LLM_MODEL || "deepseek-chat";
  if (!baseUrl) return fallback;

  const prompt = {
    quote,
    since,
    news,
    task: "只基于 since 之后的信息和当前行情，判断 A 股股票短线消息面偏利好/利空/中性，并给出买入/卖出/观望建议。不要编造新闻。输出 JSON。"
  };

  try {
    const payload = await fetchJson(`${chatCompletionsUrl(baseUrl)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "你是谨慎的 A 股投研助手。你的输出必须是合法 JSON：sentiment 为 利好/利空/中性 之一，action 为 买入/卖出/观望 之一，confidence 为 0-100，summary 为短结论，reasons 为字符串数组，risks 为字符串数组。不要提供确定收益承诺。"
          },
          { role: "user", content: JSON.stringify(prompt) }
        ]
      })
    });

    const content = payload?.choices?.[0]?.message?.content || "";
    const parsed = parseModelJson(content);
    if (!news.length && Number(parsed.confidence) > 65) {
      parsed.confidence = 60;
      parsed.risks = [
        ...new Set([...(parsed.risks || []), "未检索到严格匹配该股票且处于指定时间窗口内的新闻，置信度已下调。"])
      ];
    }
    return {
      code: quote.code,
      name: quote.name,
      quote,
      news,
      ...fallback,
      ...parsed,
      source: news.length ? "search+llm" : "quote+llm"
    };
  } catch (error) {
    console.warn(`LLM analysis failed for ${quote.code}:`, error.message);
    return {
      ...fallback,
      llmError: "大模型调用失败，已使用本地规则生成简版判断"
    };
  }
}

function chatCompletionsUrl(baseUrl) {
  return baseUrl.endsWith("/v1") ? `${baseUrl}/chat/completions` : `${baseUrl}/v1/chat/completions`;
}

function buildFallbackAnalysis(quote, news, since) {
  const change = quote.changePercent ?? 0;
  const score = Math.max(-3, Math.min(3, change / 2)) + Math.min(2, news.length * 0.25);
  const sentiment = score > 1 ? "利好" : score < -1 ? "利空" : "中性";
  const action = sentiment === "利好" ? "观望" : sentiment === "利空" ? "卖出" : "观望";
  return {
    code: quote.code,
    name: quote.name,
    quote,
    news,
    sentiment,
    action,
    confidence: Math.round(Math.min(75, 45 + Math.abs(score) * 8)),
    summary: `从 ${since} 之后的可用信息和当前涨跌幅看，短线暂判为${sentiment}，建议${action}。`,
    reasons: [
      `当前涨跌幅 ${formatPercent(change)}，现价 ${formatPrice(quote.price)}。`,
      news.length ? `检索到 ${news.length} 条相关信息，需重点核对公告原文。` : "未检索到足够的新近消息，判断主要来自行情表现。"
    ],
    risks: [
      "公开搜索结果可能存在延迟或遗漏。",
      "该建议仅用于辅助分析，不构成投资承诺。"
    ],
    source: news.length ? "search+rule" : "quote+rule"
  };
}

function parseModelJson(content) {
  try {
    return JSON.parse(content);
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) return {};
    try {
      return JSON.parse(match[0]);
    } catch {
      return {};
    }
  }
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "User-Agent": "Mozilla/5.0 StockAssistant/1.0",
      "Accept": "application/json,text/plain,*/*",
      ...(options.headers || {})
    }
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response.json();
}

function formatPrice(value) {
  return value === null || Number.isNaN(value) ? "--" : Number(value).toFixed(2);
}

function formatPercent(value) {
  return value === null || Number.isNaN(value) ? "--" : `${Number(value).toFixed(2)}%`;
}

function pickPriceCandidate(values, preClose) {
  const finite = values
    .map((item) => Number(item))
    .filter((item) => Number.isFinite(item) && item > 0);
  if (!finite.length) return null;
  if (Number.isFinite(preClose) && preClose > 0) {
    const lower = preClose * 0.7;
    const upper = preClose * 1.3;
    const bounded = finite.filter((item) => item >= lower && item <= upper);
    if (bounded.length) return bounded[0];
  }
  return finite.find((item) => item < 100000) ?? finite[0];
}

/** trends2/get 单行 -> 时间点 */
function parseTrendTrendsToPoints(trends, preClose) {
  return trends.map((line) => {
    const parts = String(line || "").split(",").map((item) => item.trim());
    const date = parts[0] || "";
    const close = Number(parts[1]);
    const avgPrice = Number(parts[7] || parts[2]);
    const volume = Number(parts[5]);
    const amount = Number(parts[6]);
    const changePercent = Number.isFinite(preClose) && preClose > 0 && Number.isFinite(close)
      ? (close - preClose) / preClose * 100
      : null;
    return {
      date,
      close: Number.isFinite(close) ? close : pickPriceCandidate(parts, preClose),
      avgPrice: Number.isFinite(avgPrice) ? avgPrice : null,
      changePercent,
      volume: Number.isFinite(volume) ? volume : null,
      amount: Number.isFinite(amount) ? amount : null
    };
  });
}

function calendarDayFromTrendDate(dateStr) {
  const prefix = String(dateStr || "").trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return prefix ? prefix[1] : "";
}

/** ndays>1 合并多日分时：仅保留数据中最后一个交易日的分钟线（通常是最近一笔已收盘的行情） */
function pickLatestTradingSessionPoints(points) {
  const byDay = new Map();
  for (const point of points) {
    const day = calendarDayFromTrendDate(point.date);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(point);
  }
  const sortedDays = [...byDay.keys()].sort();
  if (!sortedDays.length) return [];
  const latestDay = sortedDays[sortedDays.length - 1];
  const slice = [...(byDay.get(latestDay) || [])];
  slice.sort((a, b) => String(a.date).localeCompare(String(b.date), "zh-Hans-CN"));
  return slice;
}

function isTradingMinute(value) {
  const match = String(value || "").match(/(\d{2}):(\d{2})/);
  if (!match) return true;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const minute = hh * 60 + mm;
  const morningStart = 9 * 60 + 30;
  const morningEnd = 11 * 60 + 30;
  const afternoonStart = 13 * 60;
  const afternoonEnd = 15 * 60;
  return (minute >= morningStart && minute <= morningEnd) || (minute >= afternoonStart && minute <= afternoonEnd);
}
