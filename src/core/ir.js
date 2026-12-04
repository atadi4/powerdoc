/**
 * 中间表示（IR）
 * 适配层把 EasyEDA API 的数据转换成这里的结构，核心分析逻辑不依赖 EDA，
 * 因此可以在 Node 里直接跑单元测试，也能被不同前端（插件 / CLI）复用。
 */

export const norm = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** "4.7u" -> 4.7e-6 ; "100n" -> 1e-7 ; 也接受纯数字 */
export function parseSI(value) {
  if (value == null || value === "") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const m = String(value).trim().match(/^(-?\d+(?:\.\d+)?)\s*([pnuµmkKMGT]?)/);
  if (!m) return undefined;
  const mult = { p: 1e-12, n: 1e-9, u: 1e-6, "µ": 1e-6, m: 1e-3, "": 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 };
  return parseFloat(m[1]) * (mult[m[2]] ?? 1);
}

export function formatSI(v, unit = "", digits = 3) {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const units = [[1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"]];
  for (const [scale, prefix] of units) {
    if (abs >= scale || scale === 1e-12) return `${(v / scale).toFixed(digits).replace(/\.?0+$/, "")}${prefix}${unit}`;
  }
  return `${v}${unit}`;
}

export function indexSchematic(schematic) {
  const components = (schematic.components ?? []).map((c) => ({
    ...c,
    pins: c.pins ?? [],
    attrs: c.attrs ?? {},
  }));
  const byId = new Map(components.map((c) => [c.id, c]));
  /** @type {Map<string, Array<{component: any, pin: any}>>} */
  const pinsByNet = new Map();
  for (const c of components) {
    for (const p of c.pins) {
      if (!p.net) continue;
      if (!pinsByNet.has(p.net)) pinsByNet.set(p.net, []);
      pinsByNet.get(p.net).push({ component: c, pin: p });
    }
  }
  return { components, byId, pinsByNet };
}

/** 从网络名猜电压：+3V3 -> 3.3, 12V -> 12, VCC5 -> 5；猜不到返回 undefined */
export function guessVoltage(netName) {
  const t = String(netName ?? "");
  let m = t.match(/(\d+)V(\d+)/i); // 3V3, 1V8
  if (m) return parseFloat(`${m[1]}.${m[2]}`);
  m = t.match(/(\d+(?:\.\d+)?)\s*V/i); // 12V, 5.0V
  if (m) return parseFloat(m[1]);
  m = t.match(/V(?:CC|DD)(\d*)/i);
  if (m && m[1]) return parseFloat(m[1]);
  return undefined;
}

/** 从型号里读输出电压：AMS1117-3.3 -> 3.3, LM317-1.25 -> 1.25；读不到返回 undefined */
export function voltageFromPart(text) {
  const t = String(text ?? "");
  const m = t.match(/(?:^|[-\s])(\d{1,2})\.(\d{1,2})(?!\d)/);
  if (!m) return undefined;
  return parseFloat(`${m[1]}.${m[2]}`);
}
