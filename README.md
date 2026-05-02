# 股票分析助手（StockAssistant）

一个轻量的 A 股分析助手，提供 **实时行情 + 分时/日线走势 + 新闻检索 + LLM 分析建议 + 短期走势预测**。

## 项目能力概览

- 输入 6 位股票代码，维护自选列表（本地 `localStorage` 持久化）。
- 展示实时行情：现价、涨跌幅、开高低、换手率。
- 查看两类走势图：`今日分时` 与 `近90个交易日`。
- 对勾选股票执行分析：检索新闻并结合行情输出 `利好/利空/中性` + `买入/卖出/观望`。
- 对当前激活股票执行未来 3 个交易日场景预测（概率 + 预估涨跌幅 + 风险提示）。
- 当外部检索或模型不可用时，自动回退到本地规则分析，保证结果可返回。

---

## 项目结构与文件说明

```text
StockAssistant
├── .env                  # 实际运行配置（本地私有，不应提交）
├── .env.example          # 环境变量模板（用于复制生成 .env）
├── .gitignore            # Git 忽略规则
├── package.json          # 项目元信息 + 启动脚本（npm start / npm run dev）
├── package-lock.json     # 依赖锁文件（当前依赖很少，仍建议保留）
├── README.md             # 项目说明文档（当前文件）
├── public
│   ├── index.html        # 页面骨架：侧栏、行情卡片、图表、分析区、预测区
│   ├── styles.css        # 整体 UI 样式：布局、主题、卡片、按钮、图表视觉
│   └── app.js            # 前端主逻辑：状态管理、接口调用、绘图、交互、轮询
└── server
    └── index.js          # Node 服务：静态资源、行情接口、新闻检索、LLM 分析/预测
```

### 各目录职责

- `public`：纯前端静态资源目录，由后端直接托管。
- `server`：后端 API 与数据整合层，统一对接行情、搜索与模型。
- 根目录配置文件：用于启动、环境变量和工程说明。

### 主要接口（后端）

- `GET /api/quote?code=xxxxxx`：获取单只股票最新行情。
- `GET /api/trend?code=xxxxxx&range=today|90d`：获取分时或近 90 日走势。
- `POST /api/analyze`：对勾选股票执行新闻检索 + 模型分析。
- `GET /api/forecast?code=xxxxxx`：获取未来 3 个交易日预测场景。

---

## 快速启动

### 1) 环境要求

- Node.js `>=20`（推荐 20+ 或更高版本）。

### 2) 安装与启动

```bash
npm start
```

启动后访问：`http://localhost:3000`

如果端口占用，可临时指定端口（PowerShell）：

```powershell
$env:PORT=3001
npm start
```

---

## 环境变量配置（重点）

项目会读取根目录的 `.env` 文件。当前仓库新增了 `.env.example` 模板。

### 当路径下没有 `.env` 时

请先把 `.env.example` 复制为 `.env`，再填写真实配置：

**PowerShell**

```powershell
Copy-Item .env.example .env
```

**CMD**

```cmd
copy .env.example .env
```

**Git Bash / macOS / Linux**

```bash
cp .env.example .env
```

然后编辑 `.env`：

```env
LLM_API_KEY=your_api_key
LLM_MODEL=deepseek-v4-flash
LLM_BASE_URL=https://api.deepseek.com
TAVILY_API_KEY=your_tavily_key
SERPAPI_API_KEY=optional_backup_key
PORT=3000
```

### 变量说明

- `LLM_API_KEY`：大模型服务密钥。
- `LLM_MODEL`：模型名称。
- `LLM_BASE_URL`：OpenAI 兼容接口地址（通常是 `/v1` 上游服务）。
- `TAVILY_API_KEY`：新闻/网页检索主通道。
- `SERPAPI_API_KEY`：检索备用密钥（可选）。
- `PORT`：本地服务端口。

---

## 使用流程

1. 输入股票代码（如 `600519`）并点击 `+` 添加到自选列表。
2. 点击左侧任意股票，右侧展示该股票行情和走势图。
3. 切换 `今日走势 / 近90天走势` 查看不同时间尺度。
4. 勾选多个股票后点击 `分析勾选股票`，查看逐只分析结果。
5. 点击 `预测未来走势` 获取当前激活股票的 3 日场景预测。

---

## 效果图

### 1) 今日走势

图片文件：`Images/1777517643878.png`

![今日走势](./Images/1777517643878.png)

### 2) 近 90 天走势

图片文件：`Images/1777517864716.png`

![近90天走势](./Images/1777517864716.png)

### 3) 勾选股票分析结果

图片文件：`Images/1777517693097.png`

![勾选股票分析结果](./Images/1777517693097.png)

### 4) 未来走势预测

图片文件：`Images/1777517742542.png`

![未来走势预测](./Images/1777517742542.png)

---

## 风险提示

本项目输出仅用于学习和研究，不构成任何投资建议。行情、新闻和模型判断均可能存在延迟、偏差或遗漏，请结合官方公告与个人风险承受能力谨慎决策。
