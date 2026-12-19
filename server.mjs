// 陶仙居 #20 · 图文工坊 AI 助手本地服务
// 零依赖（仅 Node 内置模块）。密钥只在本进程读取，不下发前端、不进交付包。
// 启动：node server.mjs   （或双击 启动AI助手.cmd）
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.TXJ20_PORT || 8731);
const ENDPOINT = 'https://llm.markyin.com/v1/chat/completions';
const MODEL = 'kimi-k3.1-pro';
// ── AI 生图：qwen-image-3.0-pro（与文案助手同一把 SAIG API Key / MarkYin 网关）──
const IMAGE_ENDPOINT = 'https://llm.markyin.com/v1/images/generations';
const IMAGE_MODEL = 'qwen-image-3.0-pro';
const IMAGE_TIMEOUT_MS = 240000; // 实测生图约 1–2 分钟，最长等 4 分钟
const HERE = dirname(fileURLToPath(import.meta.url));
const IMAGE_DIR = join(HERE, 'generated');
let imageBusy = false;

// ── 已核对菜单事实（与 #17 面馆掌柜 lib/store.mjs 的 seed 一致，不得改动）──
const MENU = [
  { name: '鱼籽炸酱面', category: '主食', desc: '鱼籽搭配炸酱，拌匀再吃', price: 18, flavors: true },
  { name: '芝麻热干面', category: '主食', desc: '芝麻酱拌面，趁热拌开', price: 12, flavors: true },
  { name: '鲜肉小馄饨', category: '主食', desc: '鲜肉馅小馄饨，带汤', price: 14, flavors: true },
  { name: '五香卤蛋', category: '小吃', desc: '卤制鸡蛋，每份一枚', price: 2, flavors: false },
  { name: '凉拌黄瓜', category: '小吃', desc: '现拌黄瓜，每份一碟', price: 6, flavors: false },
  { name: '冰豆浆', category: '饮品', desc: '冰镇豆浆，每份一杯', price: 4, flavors: false },
];
const FLAVORS = ['正常', '免葱', '少辣', '免葱、少辣'];
const MENU_PRICES = new Set(MENU.map(d => d.price));

// ── 红线词（#20 验收红线）──
const BANNED = [
  '最正宗', '第一', '正宗', '顶级', '极品', '首选', '绝对', '国家级', '最好', '最强', '最棒', '唯一',
  '养生', '减肥', '治疗', '功效', '健康', '补血', '养颜', '必吃', '爆款', '治愈', '养生',
];
const BANNED_RE = new RegExp(BANNED.join('|'), 'gi');
const FACT_GAP_RE = /(地址|电话|营业时间|人均|排队|百年|老字号|旗舰店)/;
const PRICE_RE = /(\d{1,3})\s*元/g;

const FACTS = [
  '店名：陶仙居（武汉 · 鱼籽炸酱面）',
  '菜单：' + MENU.map(d => `${d.name} ${d.price} 元（${d.desc}）`).join('；'),
  '口味（仅主食可选）：' + FLAVORS.join(' / '),
  '到店堂食，微信扫码点餐',
  '未提供的事实：地址、电话、营业时间、人均、排队情况 —— 一律不得编造',
].join('\n');

const RULES = [
  '你是陶仙居面馆的图文助手。只使用下面事实，不得编造价格、地址、电话、营业时间。',
  '禁止使用极限词（最正宗、第一、正宗、顶级、极品、首选、绝对、国家级）与功效说法（养生、减肥、治疗、健康、补血、养颜）。',
  '不得使用明星肖像或他人作品的说法。',
  '只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。',
].join('\n');

const TASKS = {
  copy: {
    system: RULES + '\n任务：按用户给的一句话主题，写一条小红书图文。返回 {"title":"不超过20字","body":"不超过120字，分句用换行","tags":["不超过8个标签，每个不带#"]}',
    user: t => `事实：\n${FACTS}\n\n主题：${t}`,
    check: o => o && typeof o.title === 'string' && typeof o.body === 'string' && Array.isArray(o.tags)
      && o.title.length <= 24 && o.body.length <= 200 && o.tags.length <= 8
      && o.tags.every(x => typeof x === 'string' && x.length <= 12),
    shape: { title: '', body: '', tags: [] },
  },
  slogan: {
    system: RULES + '\n任务：给当前画面写 3 条短标语。返回 {"slogans":["不超过14字","不超过14字","不超过14字"]}，三条角度不同。',
    user: t => `事实：\n${FACTS}\n\n当前画面上的文字：${t || '（无）'}`,
    check: o => o && Array.isArray(o.slogans) && o.slogans.length === 3
      && o.slogans.every(x => typeof x === 'string' && x.length > 0 && x.length <= 20),
    shape: { slogans: [] },
  },
  check: {
    system: RULES + '\n任务：检查给定文字是否触碰红线或与事实不符。返回 {"ok":true或false,"issues":[{"word":"原文片段","reason":"原因"}]}，没有问题时 issues 为空数组。',
    user: t => `事实：\n${FACTS}\n\n待检文字：${t}`,
    check: o => o && typeof o.ok === 'boolean' && Array.isArray(o.issues)
      && o.issues.every(i => i && typeof i.word === 'string' && typeof i.reason === 'string'),
    shape: { ok: true, issues: [] },
  },
};

// ── 密钥读取：环境变量 → 本机 DPAPI（#17 lib/credentials.mjs 方式）→ 仓库内置 ai-config.json ──
function configKey() {
  try {
    const cfg = JSON.parse(readFileSync(join(HERE, 'ai-config.json'), 'utf8'));
    return typeof cfg?.apiKey === 'string' ? cfg.apiKey.trim() : '';
  } catch { return ''; }
}
function modelKey() {
  const env = process.env.SAIG_API_KEY?.trim() || process.env.MARKYIN_API_KEY?.trim();
  if (env) return env;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const path = join(process.env.LOCALAPPDATA, 'SAIG', 'Taoxianju', 'markyin.dpapi');
    if (existsSync(path)) {
      const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const result = spawnSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'; $v=ConvertTo-SecureString ([IO.File]::ReadAllText($env:TXJ_CRED_PATH)); try {[Console]::Write([Net.NetworkCredential]::new('', $v).Password)} finally {$v.Dispose()}"],
        { env: { SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, TXJ_CRED_PATH: path, PSModulePath: join(ps, '..', 'Modules') }, encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
    }
  }
  return configKey();
}

// ── 本地规则检查（模型输出也要过这一关）──
function localCheck(text) {
  const issues = [];
  const hits = [...new Set(Array.from(text.matchAll(BANNED_RE), m => m[0]))];
  hits.forEach(w => issues.push({ word: w, reason: '红线词（极限词/功效说法）' }));
  const gap = text.match(FACT_GAP_RE);
  if (gap) issues.push({ word: gap[0], reason: '未提供的事实，不得编造' });
  for (const m of text.matchAll(PRICE_RE)) {
    const n = Number(m[1]);
    if (n >= 10 && n <= 30 && !MENU_PRICES.has(n)) {
      issues.push({ word: m[0], reason: `价格与菜单不符（菜单价：${[...MENU_PRICES].join('/')}）` });
    }
  }
  return issues;
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function callModel(task, text, key, timeoutMs = 60000) {
  const spec = TASKS[task];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const r = await fetch(ENDPOINT, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: MODEL, stream: false, max_tokens: 3000,
        messages: [{ role: 'system', content: spec.system }, { role: 'user', content: spec.user(text) }],
      }),
    });
    if (!r.ok) return { ok: false, error: '模型服务返回 ' + r.status };
    const raw = await r.json();
    const choice = raw?.choices?.[0];
    if (!choice || typeof raw?.model !== 'string' || !raw.model.startsWith(MODEL)) return { ok: false, error: '模型返回不完整' };
    console.log(`[ai] ${task} ${Date.now() - started}ms finish=${choice.finish_reason} model=${raw.model}`);
    const content = choice.message?.content;
    if (typeof content !== 'string' || content.length > 4000) return { ok: false, error: '模型返回超长' };
    let parsed;
    try {
      parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    } catch {
      return { ok: false, error: '生成内容被截断，请重试（或让主题更短）' };
    }
    if (!spec.check(parsed)) return { ok: false, error: '模型返回格式不合规' };
    return { ok: true, data: parsed };
  } catch (e) {
    return { ok: false, error: e?.name === 'AbortError' ? '模型响应超时' : '调用失败：' + (e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

async function generateImage(prompt, key) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);
  const started = Date.now();
  try {
    const ask = () => fetch(IMAGE_ENDPOINT, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model: IMAGE_MODEL, prompt, n: 1, stream: false, response_format: 'url' }),
    });
    let r = await ask();
    if (r.status === 429) { // 网关偶发限流：等 3 秒自动重试一次
      await new Promise(resolve => setTimeout(resolve, 3000));
      r = await ask();
    }
    if (!r.ok) return { ok: false, error: r.status === 429 ? '生图服务繁忙被限流（429），请过一会再试' : '生图服务返回 ' + r.status };
    const raw = await r.json();
    const item = Array.isArray(raw?.data) ? raw.data[0] : null;
    const remote = typeof item?.url === 'string' ? item.url : '';
    if (!/^https:\/\//i.test(remote)) return { ok: false, error: '生图服务未返回图片地址' };
    // 上游图片地址是限时签名链接：立即下载到本机 generated/，之后页面/打印都用本地图
    const img = await fetch(remote, { redirect: 'error', signal: controller.signal });
    if (!img.ok) return { ok: false, error: '生成图下载失败 ' + img.status };
    const type = (img.headers.get('content-type') || '').toLowerCase();
    const buf = Buffer.from(await img.arrayBuffer());
    if (!buf.length || buf.length > 30 * 1024 * 1024) return { ok: false, error: '生成图大小异常' };
    const ext = /jpeg|jpg/.test(type) ? '.jpg' : /webp/.test(type) ? '.webp' : '.png';
    mkdirSync(IMAGE_DIR, { recursive: true });
    const name = 'ai-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + ext;
    writeFileSync(join(IMAGE_DIR, name), buf);
    console.log(`[img] ${Date.now() - started}ms ${buf.length}B ${name}`);
    return { ok: true, data: { url: '/generated/' + name, model: IMAGE_MODEL, ms: Date.now() - started, bytes: buf.length, prompt } };
  } catch (e) {
    return { ok: false, error: e?.name === 'AbortError' ? '生图超时（4 分钟）' : '生图调用失败：' + (e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json; charset=utf-8' };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); return res.end(); }

  if (url.pathname === '/api/health') {
    const mk = modelKey();
    return send(res, 200, { ok: true, ai: Boolean(mk), model: MODEL, image: Boolean(mk), imageModel: IMAGE_MODEL, port: PORT });
  }

  // AI 生图：输入一句画面描述 → qwen-image-3.0-pro → 下载到本地 generated/ 并返回本地地址
  if (url.pathname === '/api/image' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 4000) { return send(res, 413, { ok: false, error: '请求过大' }); } }
    let payload;
    try { payload = JSON.parse(body || '{}'); } catch { return send(res, 400, { ok: false, error: '请求不是 JSON' }); }
    const prompt = String(payload.prompt ?? '').replace(/\s+/g, ' ').trim();
    if (prompt.length < 2 || prompt.length > 300) return send(res, 400, { ok: false, error: '请用 2–300 字描述想生成的画面' });
    if (imageBusy) return send(res, 429, { ok: false, error: '正在生成上一张图，请稍候' });
    const key = modelKey();
    if (!key) return send(res, 200, { ok: false, error: '未配置模型密钥，AI 不可用' });
    imageBusy = true;
    try { return send(res, 200, await generateImage(prompt, key)); }
    finally { imageBusy = false; }
  }

  if (url.pathname === '/api/ai' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 8000) { return send(res, 413, { ok: false, error: '请求过大' }); } }
    let payload;
    try { payload = JSON.parse(body || '{}'); } catch { return send(res, 400, { ok: false, error: '请求不是 JSON' }); }
    const { task, text = '' } = payload;
    if (!TASKS[task]) return send(res, 400, { ok: false, error: '未知任务' });
    const clean = String(text).slice(0, 600);

    // 「AI 查红线」：本地规则先跑；本地已发现问题就不再等模型，模型最多等 15 秒
    if (task === 'check') {
      const local = localCheck(clean);
      const key = modelKey();
      let model = null;
      if (key && local.length === 0) model = await callModel('check', clean, key, 15000);
      const merged = [...local];
      if (model && model.ok && Array.isArray(model.data.issues)) {
        for (const i of model.data.issues) if (!merged.some(m => m.word === i.word)) merged.push(i);
      }
      const source = local.length ? '本地规则（即时）'
        : model && model.ok ? '本地规则 + AI'
        : model ? '本地规则（AI 未返回）' : '本地规则（AI 不可用）';
      return send(res, 200, { ok: true, data: { ok: merged.length === 0, issues: merged, source } });
    }

    const key = modelKey();
    if (!key) return send(res, 200, { ok: false, error: '未配置模型密钥，AI 不可用' });
    const out = await callModel(task, clean, key);
    if (!out.ok) return send(res, 200, out);

    // 生成内容再过一次红线词，命中即拦截
    const flat = JSON.stringify(out.data);
    const issues = localCheck(flat);
    if (issues.length) return send(res, 200, { ok: false, error: '生成内容含红线词，已拦截', blocked: issues });
    return send(res, 200, out);
  }

  // 静态文件（可选：也可用 file:// 直接打开工坊）
  if (url.pathname === '/') { res.writeHead(302, { Location: encodeURI('/设计源文件/工坊.html') }); return res.end(); }
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = join(HERE, rel);
  if (!file.startsWith(HERE) || !existsSync(file)) return send(res, 404, { ok: false, error: 'not found' });
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*' });
  res.end(readFileSync(file));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`陶仙居图文工坊 AI 服务已启动：http://127.0.0.1:${PORT}/`);
  console.log(`AI 可用：${modelKey() ? '是（密钥已就绪）' : '否（未配置密钥，生成类功能不可用，查红线仍可用本地规则）'}`);
  console.log(`AI 生图模型：${IMAGE_MODEL}（POST /api/image）`);
  console.log('保持本窗口开启；关闭即停止服务。');
});
