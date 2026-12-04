/**
 * BOM 解析
 * 不依赖 EDA：输入 BOM 文本，输出元件清单。
 * 自定义属性列（Isat / ILoad / Fsw / Vin ...）原样收进 attrs，这是用户补充数据的唯一入口。
 * EDA 导出的 BOM 可能是逗号、制表符或分号分隔，这里自动探测。
 */

/** 探测分隔符：取表头行里出现次数最多的那个 */
export function detectDelimiter(text) {
  const first = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  const candidates = ["\t", ",", ";"];
  let best = ",";
  let bestCount = 0;
  for (const d of candidates) {
    const count = first.split(d).length - 1;
    if (count > bestCount) { bestCount = count; best = d; }
  }
  return best;
}

export function parseCsv(text, delimiter) {
  const sep = delimiter ?? detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const s = String(text ?? "").replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === sep) { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const COL_ALIASES = {
  designator: ["designator", "ref", "reference", "位号", "器件位号", "元件位号"],
  value: ["comment", "value", "值", "参数", "规格"],
  footprint: ["footprint", "封装"],
  part: ["part", "partnumber", "part number", "device", "器件", "型号", "lcsc", "立创编号", "立创料号"],
  quantity: ["quantity", "qty", "数量"],
};

function findColumn(header, kind) {
  const names = COL_ALIASES[kind];
  for (let i = 0; i < header.length; i++) {
    const h = header[i].toLowerCase().replace(/[\s_-]/g, "");
    if (names.some((n) => h === n || h.includes(n))) return i;
  }
  return -1;
}

export function parseBom(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  const idx = {
    designator: findColumn(header, "designator"),
    value: findColumn(header, "value"),
    footprint: findColumn(header, "footprint"),
    part: findColumn(header, "part"),
    quantity: findColumn(header, "quantity"),
  };
  const coreIdx = new Set(Object.values(idx).filter((i) => i >= 0));

  const out = [];
  for (const r of rows.slice(1)) {
    const desigRaw = idx.designator >= 0 ? r[idx.designator] : "";
    const designators = String(desigRaw).split(/[,;/\s]+/).map((s) => s.trim()).filter(Boolean);
    if (!designators.length) continue;

    const attrs = {};
    header.forEach((h, i) => {
      if (coreIdx.has(i) || !h) return;
      const v = (r[i] ?? "").trim();
      if (v !== "") attrs[h] = v;
    });

    const value = idx.value >= 0 ? (r[idx.value] ?? "").trim() : undefined;
    const footprint = idx.footprint >= 0 ? (r[idx.footprint] ?? "").trim() : undefined;
    const part = idx.part >= 0 ? (r[idx.part] ?? "").trim() : undefined;

    for (const d of designators) {
      out.push({
        id: d,
        designator: d,
        deviceName: value,
        value,
        footprint,
        part,
        attrs: { ...attrs },
        pins: [],
      });
    }
  }
  return out;
}
