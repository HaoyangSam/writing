#!/usr/bin/env node
/**
 * scripts/call-ai-extract.cjs
 *
 * 用途：让模型直接精读原文，产出风格文件。
 *   - 默认：分析文风 + 2 段示例 -> style/style.md
 *   - --examples-only：只重挑示例 -> style/examples.md；加 --per-piece 则先判定篇目再逐篇各挑一段
 *   - --align-only：不调 API，把已有文件里的引用块回填为原文精确切片
 *
 * 依赖：仅 Node 内置模块与全局 fetch（Node 18+），不引入任何第三方包。
 * 密钥只从 server/.env（或根 .env）读取，绝不打印、绝不写入产物。
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");

const STYLE_SYSTEM_PROMPT = [
  "你是一位顶级文学编辑，擅长从文本内部辨认作者的写作指纹。",
  "请严格按用户要求输出 Markdown，不要寒暄、不要免责声明、不要额外章节。",
  "硬性约束：示例段落必须是原文的逐字摘录，不得改写、扩写、拼接或自行创作；",
  "示例须放在引用块（> ）中，并在引用前用一句话说明它体现了什么特征。",
  "分析要具体到可操作的层面（如句子长短如何交替、对白如何推进信息），避免空泛形容词。",
].join("\n");

const STYLE_USER_PROMPT = [
  "你是一个顶级文学编辑，请分析以下文本的独特文风。",
  "总结其叙事视角、句式节奏、对话特征、修辞习惯、情绪基调。",
  "并严格从文中挑选 2–3 段最具代表性的原文作为示例。",
  "输出格式为 Markdown。",
].join("\n");

const EXAMPLES_SYSTEM_PROMPT = [
  "你是一位顶级文学编辑，只负责从原文中挑出最具风格代表性的段落。",
  "硬性约束：必须逐字摘录，不得改写、扩写、拼接或自行创作；",
  "示例须放在引用块（> ）中，引用前用一句话说明它体现了什么特征。",
  "不要输出整体分析，不要寒暄，不要额外章节。",
].join("\n");

// 默认策略：整份文本整体挑 2–3 段，不假设文本由多篇构成。
const EXAMPLES_USER_PROMPT = [
  "你是一个顶级文学编辑。下面是一份文本。",
  "请严格从原文中挑选 2–3 段最具风格代表性的段落作为示例。",
  "硬性要求：",
  "1. 必须逐字摘录，不得改写、扩写、拼接或自行创作；",
  "2. 每段前用一句话说明它体现了什么文风特征；若文本明显包含多个独立篇目，请标注所属篇目（用该篇的主要人物或场景代称，不要臆造标题）；",
  "3. 示例必须放在引用块（> ）中；",
  "4. 只输出示例及其说明，不要输出整体分析，不要输出其他章节。",
  "输出 Markdown。",
].join("\n");

// --per-piece：先自行判定篇目数量，再逐篇各挑一段。不预设篇数，也不写死任何篇名。
const EXAMPLES_PER_PIECE_PROMPT = [
  "你是一个顶级文学编辑。下面这份文本可能包含多个独立篇目（通常无标题，可按主要人物或场景区分）。",
  "请先判断文本包含几个独立篇目，再为每一个篇目各挑选一段最具代表性的段落作为示例。",
  "硬性要求：",
  "1. 必须逐字摘录，不得改写、扩写、拼接或自行创作；",
  "2. 每段前用一句话说明它体现了什么文风特征，并标注所属篇目（用该篇的主要人物或场景代称，不要臆造标题）；",
  "3. 示例必须放在引用块（> ）中；",
  "4. 只输出各篇示例及其说明，不要重复整体分析，不要输出其他章节。",
  "输出 Markdown。",
].join("\n");

const EXAMPLES_HEADER = [
  "# 文风示例（逐字原文）",
  "",
  "> ⚠️ 仅模仿以下语言特征，绝对禁止复用示例中的任何人名、专有名词及完整原句。",
  "",
].join("\n");

function parseArgs(argv) {
  const opts = {
    source: "samples/source.txt",
    out: "style/style.md",
    maxChars: 10000,
    alignOnly: false,
    examplesOnly: false,
    perPiece: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--source") opts.source = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--max-chars") opts.maxChars = Number(argv[++i]);
    else if (a === "--align-only") opts.alignOnly = true;
    else if (a === "--examples-only") opts.examplesOnly = true;
    else if (a === "--per-piece") opts.perPiece = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        "用法: node scripts/call-ai-extract.cjs [--source samples/source.txt] [--out style/style.md] [--max-chars 10000] [--examples-only --per-piece] [--align-only]"
      );
      process.exit(0);
    } else {
      console.error(`[x] 未知参数: ${a}`);
      process.exit(2);
    }
  }
  if (!Number.isFinite(opts.maxChars) || opts.maxChars < 1000) {
    console.error("[x] --max-chars 必须是不小于 1000 的数字");
    process.exit(2);
  }
  return opts;
}

/** 极简 .env 解析：支持空行、# 注释、单双引号包裹，不做变量展开。 */
function loadEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx < 0) continue;
    const key = trimmed.slice(0, idx).trim().replace(/^export\s+/, "");
    let val = trimmed.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** 按段落边界截断：优先在 maxChars 之前最后一个换行处切。 */
function sliceAtParagraph(text, maxChars) {
  if (text.length <= maxChars) {
    return { text, truncated: false, cutAt: text.length };
  }
  let cut = text.lastIndexOf("\n", maxChars);
  if (cut < Math.floor(maxChars * 0.8)) cut = maxChars;
  return {
    text: text.slice(0, cut).replace(/\s+$/, ""),
    truncated: true,
    cutAt: cut,
  };
}

/** 去掉空白并把弯引号折成直引号，同时记录每个字符在原文中的下标。 */
function buildNormMap(text) {
  const chars = [];
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    let c = ch;
    if (c === "\u201C" || c === "\u201D") c = '"';
    else if (c === "\u2018" || c === "\u2019") c = "'";
    chars.push(c);
    map.push(i);
  }
  return { norm: chars.join(""), map };
}

/** 按非空行切段，保留每段在原文中的起始位置。 */
function splitParagraphs(text) {
  const out = [];
  const lines = text.split("\n");
  let pos = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, "");
    if (line.trim()) out.push({ text: line, start: pos, end: pos + line.length });
    pos += rawLine.length + 1;
  }
  return out;
}

/** 最长公共子序列，返回匹配长度与匹配坐标对（用于近似定位，不做改写）。 */
function lcsMatch(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return { length: 0, pairs: [] };
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i * width + j] =
        a[i - 1] === b[j - 1]
          ? dp[(i - 1) * width + (j - 1)] + 1
          : Math.max(dp[(i - 1) * width + j], dp[i * width + (j - 1)]);
    }
  }
  let i = n;
  let j = m;
  const pairs = [];
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      pairs.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (dp[(i - 1) * width + j] >= dp[i * width + (j - 1)]) {
      i--;
    } else {
      j--;
    }
  }
  pairs.reverse();
  return { length: dp[n * width + m], pairs };
}

/** 在近似命中时，用原文精确切片回填，保证最终仍是逐字原文。 */
function findNearBlock(blockNorm, paragraphs) {
  let best = null;
  for (const p of paragraphs) {
    if (p.norm.length < blockNorm.length * 0.4) continue;
    const r = lcsMatch(blockNorm, p.norm);
    if (!best || r.length > best.length) best = { ...r, paragraph: p };
  }
  if (!best || best.length / blockNorm.length < 0.75) return null;
  const first = best.pairs[0];
  const last = best.pairs[best.pairs.length - 1];
  if (!first || !last) return null;

  const from = best.paragraph.map[first[1]];
  let to = best.paragraph.map[last[1]] + 1;
  // 若句子结尾标点未被模型带上，补到句末标点为止（不越过引号）。
  while (to < best.paragraph.text.length && /[。！？…]/.test(best.paragraph.text[to])) to++;
  if (to <= from) return null;
  return best.paragraph.text.slice(from, to);
}

/** 把 Markdown 引用块回填为原文精确切片，保证示例逐字不改。 */
function alignExamples(markdown, source) {
  const lines = markdown.split("\n");
  const src = buildNormMap(source);
  const paragraphs = splitParagraphs(source).map((p) => {
    const nm = buildNormMap(p.text);
    return { ...p, norm: nm.norm, map: nm.map };
  });
  let aligned = 0;
  let near = 0;
  let failed = 0;

  let i = 0;
  while (i < lines.length) {
    if (!/^\s*>\s?/.test(lines[i])) {
      i++;
      continue;
    }
    const start = i;
    const parts = [];
    while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
      parts.push(lines[i].replace(/^\s*>\s?/, ""));
      i++;
    }
    const end = i; // exclusive

    const blockText = parts.join("\n");
    // 护栏行不是示例，直接跳过
    if (blockText.trimStart().startsWith("⚠️")) continue;

    const nb = buildNormMap(blockText).norm;
    if (!nb) continue;

    let exact = null;
    let isNear = false;
    const hit = src.norm.indexOf(nb);
    if (hit >= 0) {
      exact = source.slice(src.map[hit], src.map[hit + nb.length - 1] + 1);
    } else {
      exact = findNearBlock(nb, paragraphs);
      isNear = Boolean(exact);
      if (isNear) near++;
    }

    if (!exact) {
      failed++;
      continue;
    }
    const exactLines = exact.split(/\r?\n/).map((l) => `> ${l}`);
    lines.splice(start, end - start, ...exactLines);
    i = start + exactLines.length;
    if (!isNear) aligned++;
  }

  return { markdown: lines.join("\n"), aligned, near, failed };
}

async function requestCompletion({ apiKey, baseURL, model, system, user }) {
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(`${baseURL.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.3,
        max_tokens: 3000,
        stream: false,
      }),
      signal: AbortSignal.timeout(180000),
    });
  } catch (err) {
    const reason =
      err && err.name === "TimeoutError" ? "请求超时（180s）" : `网络错误: ${err.message}`;
    throw new Error(reason);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let hint = `HTTP ${res.status}`;
    if (res.status === 401) hint = "API Key 无效或已过期（401）";
    else if (res.status === 402) hint = "账户余额不足（402）";
    else if (res.status === 429) hint = "触发限流，请稍后重试（429）";
    else if (res.status >= 500) hint = `上游服务异常（${res.status}）`;
    throw new Error(`${hint}${body ? `\n${body.slice(0, 500)}` : ""}`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error("上游返回的不是合法 JSON");
  }

  const content = (data?.choices?.[0]?.message?.content || "").trim();
  if (!content) throw new Error("模型返回内容为空");

  return {
    content: content.replace(/\r\n/g, "\n"),
    usage: data?.usage ?? null,
    finishReason: data?.choices?.[0]?.finish_reason ?? null,
    elapsedMs: Date.now() - t0,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  // 根 .env 先读，server/.env 覆盖（与后端 dotenv 行为一致）
  const env = {
    ...loadEnv(path.join(ROOT, ".env")),
    ...loadEnv(path.join(ROOT, "server", ".env")),
  };

  const apiKey = (env.DEEPSEEK_API_KEY || "").trim();
  const baseURL = (env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").trim();
  const model = (env.DEEPSEEK_MODEL || "deepseek-chat").trim();

  if (!apiKey) {
    console.error("[x] 未找到 DEEPSEEK_API_KEY，请检查 server/.env");
    process.exit(1);
  }

  const srcPath = path.resolve(ROOT, opts.source);
  if (!fs.existsSync(srcPath)) {
    console.error(`[x] 源文件不存在: ${opts.source}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(srcPath, "utf8").replace(/^\uFEFF/, "");
  const outPath =
    opts.examplesOnly && opts.out === "style/style.md"
      ? path.resolve(ROOT, "style", "examples.md")
      : path.resolve(ROOT, opts.out);

  // --align-only：不调 API，只把已有文件的引用块回填为原文精确切片
  if (opts.alignOnly) {
    if (!fs.existsSync(outPath)) {
      console.error(`[x] 待对齐文件不存在: ${opts.out}`);
      process.exit(1);
    }
    const existing = fs.readFileSync(outPath, "utf8");
    const r = alignExamples(existing, raw);
    fs.writeFileSync(outPath, r.markdown.replace(/\r\n/g, "\n"), "utf8");
    console.log(`[ok] 对齐完成：精确 ${r.aligned} 段，近似修复 ${r.near} 段，未命中 ${r.failed} 段`);
    if (r.failed > 0) console.log("[!] 存在未命中段落，请人工复核输出");
    return;
  }

  const sliced = sliceAtParagraph(raw, opts.maxChars);

  const system = opts.examplesOnly ? EXAMPLES_SYSTEM_PROMPT : STYLE_SYSTEM_PROMPT;
  const userPrompt = opts.examplesOnly
    ? opts.perPiece
      ? EXAMPLES_PER_PIECE_PROMPT
      : EXAMPLES_USER_PROMPT
    : STYLE_USER_PROMPT;
  const prompt = `${userPrompt}\n\n以下是原文：\n\n${sliced.text}`;

  console.log(
    `[..] 正在调用 ${model}（${
      opts.examplesOnly ? (opts.perPiece ? "仅示例·每篇各一段" : "仅示例·整体挑选") : "文风分析"
    }，送入 ${sliced.text.length} 字符，截断=${sliced.truncated ? "是" : "否"}）`
  );

  let result;
  try {
    result = await requestCompletion({ apiKey, baseURL, model, system, user: prompt });
  } catch (err) {
    console.error(`[x] 调用失败：${err.message}`);
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const alignedResult = alignExamples(result.content, raw);
  const body =
    (opts.examplesOnly ? `${EXAMPLES_HEADER}\n${alignedResult.markdown}` : alignedResult.markdown) + "\n";
  fs.writeFileSync(outPath, body, "utf8");

  const meta = {
    generatedAt: new Date().toISOString(),
    mode: opts.examplesOnly ? "examples-only" : "style-analysis",
    perPiece: opts.examplesOnly ? opts.perPiece : false,
    model,
    baseURLHost: (() => {
      try {
        return new URL(baseURL).host;
      } catch {
        return baseURL;
      }
    })(),
    source: opts.source,
    sourceSha256_16: crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16),
    sourceChars: raw.length,
    sentChars: sliced.text.length,
    truncated: sliced.truncated,
    cutAt: sliced.cutAt,
    outputFile: path.relative(ROOT, outPath).replace(/\\/g, "/"),
    outputChars: body.length,
    alignedExamples: alignedResult.aligned,
    nearAlignedExamples: alignedResult.near,
    unalignedExamples: alignedResult.failed,
    elapsedMs: result.elapsedMs,
    finishReason: result.finishReason,
    usage: result.usage,
  };
  const metaName = opts.examplesOnly ? "extract-examples-meta.json" : "extract-meta.json";
  const metaPath = path.join(path.dirname(outPath), metaName);
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

  console.log("[ok] 提取完成");
  console.log(`     产物  ${path.relative(ROOT, outPath).replace(/\\/g, "/")}（${body.length} 字符）`);
  console.log(`     示例对齐 精确 ${alignedResult.aligned} 段 / 近似修复 ${alignedResult.near} 段 / 未命中 ${alignedResult.failed} 段`);
  console.log(`     元信息 ${metaName}`);
  console.log(`     耗时  ${(result.elapsedMs / 1000).toFixed(1)}s`);
  if (result.usage) {
    console.log(
      `     tokens prompt=${result.usage.prompt_tokens ?? "?"} completion=${result.usage.completion_tokens ?? "?"} total=${result.usage.total_tokens ?? "?"}`
    );
  }
  console.log(`     finish_reason=${result.finishReason}`);
  if (alignedResult.failed > 0) console.log("[!] 有示例未能在原文中精确定位，请人工复核");
}

main().catch((err) => {
  console.error(`[x] 未预期错误: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
