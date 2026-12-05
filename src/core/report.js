/**
 * 报告渲染
 * 三层信息架构：
 *   第一层 结论  —— 红/黄/绿 + 一句话
 *   第二层 原因  —— 人话解释，不出现公式
 *   第三层 依据  —— 展开才看，数字、公式、位置
 * 傻瓜化的核心不是删掉专业内容，而是把它藏到第三层。
 */
import { flatten } from "./power-tree.js";
import { formatSI } from "./ir.js";

const SEV_ORDER = { error: 0, warning: 1, unknown: 2, info: 3, ok: 4 };
const SEV_MARK = { error: "❌", warning: "⚠️ ", info: "ℹ️ ", ok: "✅", unknown: "❔" };

export function summarize(items) {
  const count = (s) => items.filter((i) => i.severity === s).length;
  return { error: count("error"), warning: count("warning"), unknown: count("unknown"), info: count("info"), ok: count("ok") };
}

export function headline(items) {
  const s = summarize(items);
  if (s.error) return `❌ 发现 ${s.error} 项硬伤，${s.warning + s.unknown} 项待确认`;
  if (s.warning) return `⚠️  发现 ${s.warning} 项隐患；${s.unknown} 项因缺数据没算`;
  if (s.unknown) {
    const checked = s.ok + s.info;
    return checked > 0
      ? `❔ 已检查的部分没问题，但还有 ${s.unknown} 项缺数据没算`
      : `❔ 体检没做完：${s.unknown} 项缺数据，补上就能算`;
  }
  return "✅ 看起来没问题";
}

export function renderTree(tree) {
  const lines = [];
  for (const { rail, depth } of flatten(tree.tree)) {
    const v = rail.net;
    const reg = rail.regulator.designator;
    const loads = rail.loads.length;
    lines.push(`${"  ".repeat(depth)}${depth ? "└─ " : ""}${v}  ← ${reg}${loads ? `  (${loads} 个负载)` : ""}`);
  }
  return lines.join("\n");
}

export function renderReport(items, tree) {
  const sorted = [...items].sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9));
  const lines = [];

  lines.push("┌────────────────────────────────────────────────┐");
  lines.push(`  电源体检   ${headline(items)}`);
  lines.push("└────────────────────────────────────────────────┘");

  if (tree) {
    lines.push("");
    lines.push("电源树：");
    lines.push(renderTree(tree));
  }

  const fills = [...new Set(items.flatMap((i) => i.fill ?? []))];
  if (fills.length) {
    lines.push("");
    lines.push("需要补的数据（补上就能算）：");
    for (const f of fills) lines.push(`  · ${f}`);
  }

  const shown = sorted.filter((i) => i.severity !== "ok" || items.length <= 6);
  for (const i of shown) {
    lines.push("");
    lines.push(`${SEV_MARK[i.severity]} ${i.title}`);
    if (i.fix?.text) lines.push(`   解决：${i.fix.text}`);
    if (i.where?.length) lines.push(`   位置：${i.where.map((w) => w.designator).join("、")}`);
    if (i.detail) lines.push(`   依据：${i.detail}`);
  }
  return lines.join("\n");
}

export function toMarkdown(items, tree) {
  const out = [`# 电源体检报告`, "", `**结论：${headline(items)}**`, ""];
  if (tree) {
    out.push("## 电源树", "", "```", renderTree(tree), "```", "");
  }
  out.push("## 问题清单", "");
  for (const i of [...items].sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9))) {
    out.push(`- ${SEV_MARK[i.severity]} **${i.title}**${i.fix?.text ? ` — ${i.fix.text}` : ""}`);
  }
  return out.join("\n");
}
