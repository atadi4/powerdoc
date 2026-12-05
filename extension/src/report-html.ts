/**
 * 把文本报告渲染成一张自包含的 HTML 页面。
 * 不依赖 iframe 与扩展之间的通信：数据直接写进页面里，
 * 这样即使客户端不提供 eda 对象，图文报告也能显示。
 */

function esc(s: string): string {
	return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

const SEV: Record<string, string> = { "❌": "error", "⚠️": "warning", "✅": "ok", "ℹ️": "info", "❔": "unknown" };

export function buildPanelHtml(text: string, summary: string): string {
	const blocks = String(text ?? "").split(/\n\n+/);
	let tree = "";
	let needs = "";
	const items: string[] = [];

	for (const b of blocks) {
		const t = b.trim();
		if (t.startsWith("电源树")) tree = t.replace(/^电源树[：:]\s*/, "");
		else if (t.startsWith("需要补的数据")) needs = t;
		else if (/^[❌⚠️✅ℹ️❔]/u.test(t)) items.push(t);
	}

	const parts: string[] = [];
	parts.push('<div class="summary">' + esc(summary) + "</div>");
	if (tree) parts.push('<pre class="tree">' + esc(tree) + "</pre>");
	if (needs) {
		const lines = needs.split("\n").slice(1).map((l) => l.replace(/^\s*[·•]\s*/, ""));
		parts.push('<div class="needs"><div class="needs-title">需要补的数据（补上就能算）</div>' +
			lines.map((l) => "<div>· " + esc(l) + "</div>").join("") + "</div>");
	}
	for (const item of items) {
		const lines = item.split("\n");
		const first = lines[0];
		const mark = first.slice(0, 2).trim();
		const sev = SEV[mark] ?? "info";
		const title = first.replace(/^[❌⚠️✅ℹ️❔]\uFE0F?\s*/u, "");
		const rest = lines.slice(1).map((l) => l.trim());
		parts.push(
			'<div class="row"><div class="mark">' + esc(mark) + '</div><div class="body">' +
			'<div class="title ' + sev + '">' + esc(title) + "</div>" +
			rest.map((l) => '<div class="' + (l.startsWith("位置") ? "where" : "fix") + '">' + esc(l) + "</div>").join("") +
			"</div></div>",
		);
	}

	const css = `
  :root{--bg:#fff;--fg:#1a1a1a;--muted:#6b7280;--line:#e5e7eb;--card:#f9fafb;
        --err:#dc2626;--warn:#d97706;--ok:#16a34a;--info:#2563eb;--unk:#7c3aed}
  @media (prefers-color-scheme:dark){:root{--bg:#1e1e1e;--fg:#e5e7eb;--muted:#9ca3af;--line:#333;--card:#262626;
        --err:#f87171;--warn:#fbbf24;--ok:#4ade80;--info:#60a5fa;--unk:#c084fc}}
  *{box-sizing:border-box}
  body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:13px/1.6 "Microsoft YaHei","PingFang SC",system-ui,sans-serif}
  h1{font-size:15px;margin:0 0 10px;font-weight:600}
  .summary{padding:10px 12px;border-radius:8px;background:var(--card);border:1px solid var(--line);margin-bottom:14px;font-weight:600}
  pre.tree{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px;overflow:auto;font:12px/1.6 ui-monospace,Consolas,monospace}
  .needs{background:var(--card);border:1px dashed var(--line);border-radius:8px;padding:10px 12px;margin:12px 0;font-size:12px}
  .needs-title{font-weight:600;margin-bottom:4px}
  .row{display:flex;gap:10px;padding:10px 0;border-bottom:1px solid var(--line);align-items:flex-start}
  .row:last-child{border-bottom:none}
  .mark{flex:0 0 18px;font-size:14px}
  .body{flex:1}
  .title{font-weight:600}
  .title.error{color:var(--err)}.title.warning{color:var(--warn)}.title.ok{color:var(--ok)}
  .title.info{color:var(--info)}.title.unknown{color:var(--unk)}
  .fix{color:var(--muted);margin-top:2px}.where{color:var(--muted);font-size:12px;margin-top:2px}
  .foot{color:var(--muted);font-size:11px;margin-top:14px}`;

	return "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\" />"
		+ "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" /><title>电源体检</title>"
		+ "<style>" + css + "</style></head><body>"
		+ "<h1>电源体检</h1>" + parts.join("")
		+ '<div class="foot">离线静态分析。缺数据时会明确说"算不了"，不会瞎猜。</div>'
		+ "</body></html>";
}
