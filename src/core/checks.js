/**
 * 体检项
 * 每一条检查都必须回答三件事：结论（红/黄/绿）、人话原因、以及"缺什么数据所以算不了"。
 * 宁可不报，不可误报 —— 误报会让用户立刻不信任这个工具。
 */
import { parseSI, formatSI, norm } from "./ir.js";
import { classify, netsOfPins, PIN } from "./detect.js";
import { buildPowerTree } from "./power-tree.js";

const item = (severity, code, title, extra = {}) => ({ severity, code, title, ...extra });

/** 从网络名猜电压：+3V3 -> 3.3, VBUS/12V -> 12 ... 猜不到返回 undefined */
export function guessVoltage(netName) {
  const s = String(netName ?? "");
  let m = s.match(/(\d+)V(\d+)/i); // 3V3, 1V8
  if (m) return parseFloat(`${m[1]}.${m[2]}`);
  m = s.match(/(\d+(?:\.\d+)?)\s*V/i); // 12V, 5.0V
  if (m) return parseFloat(m[1]);
  m = s.match(/V(?:CC|DD)(\d*)/i);
  if (m && m[1]) return parseFloat(m[1]);
  return undefined;
}

const attr = (c, ...keys) => {
  for (const k of keys) {
    const v = c.attrs?.[k] ?? c[k];
    if (v != null && v !== "") return v;
  }
  return undefined;
};

/** 单轨：纹波 + 电感饱和 + 电流余量 */
export function checkRail(rail) {
  const out = [];
  const reg = rail.regulator;
  const des = reg.designator;
  const vout = parseSI(attr(reg, "Vout", "VOUT", "OutputVoltage")) ?? guessVoltage(rail.net);
  // 输入电压：优先取属性，其次按上游网络名，最后从"稳压器引脚上名字像电压的网络"里取最大值
  const vinNets = (reg.pins ?? []).map((p) => p.net).filter((n) => n && n !== rail.net);
  const vinGuesses = vinNets.map(guessVoltage).filter((v) => v != null);
  const vin =
    parseSI(attr(reg, "Vin", "VIN", "InputVoltage")) ??
    guessVoltage(rail.parents?.[0]?.net ?? rail.inputNets?.[0]) ??
    (vinGuesses.length ? Math.max(...vinGuesses) : undefined);
  const iout = parseSI(attr(reg, "Iout", "IOUT", "OutputCurrent", "IoutMax"));
  const fsw = parseSI(attr(reg, "Fsw", "FSW", "SwitchingFrequency"));

  // ---- 输出电流余量 ----
  const iRating = parseSI(attr(reg, "IoutMax", "IoutRating", "RatedCurrent", "Imax"));
  const loads = rail.loads.map(({ component: c }) => ({
    designator: c.designator,
    current: parseSI(attr(c, "ILoad", "Iload", "Icc", "Current")),
  }));
  const knownLoads = loads.filter((l) => l.current != null);
  if (iRating != null && knownLoads.length === loads.length && loads.length > 0) {
    const total = knownLoads.reduce((s, l) => s + l.current, 0);
    const pct = total / iRating;
    if (pct > 1) {
      out.push(item("error", "RAIL_OVERLOAD", `${des} 的输出电流不够用（需要 ${formatSI(total, "A")}，额定 ${formatSI(iRating, "A")}）`, { where: [{ designator: des }], fix: { kind: "advice", text: "换更大电流的稳压器，或把部分负载分到别的电源轨" } }));
    } else if (pct > 0.8) {
      out.push(item("warning", "RAIL_MARGIN_LOW", `${des} 的电流余量偏小（已用 ${Math.round(pct * 100)}%）`, { where: [{ designator: des }], fix: { kind: "advice", text: "建议留到 80% 以下，负载再增长会顶到限流点" } }));
    } else {
      out.push(item("ok", "RAIL_MARGIN", `${des} 电流余量充足（用了 ${Math.round(pct * 100)}%）`));
    }
  } else if (iRating != null && loads.length > 0) {
    out.push(item("unknown", "RAIL_NO_LOAD_CURRENT", `算不了 ${rail.net} 的电流余量：有 ${loads.length - knownLoads.length} 个负载没填电流`, { where: loads.filter((l) => l.current == null).map((l) => ({ designator: l.designator })), requests: loads.filter((l) => l.current == null).map((l) => ({ designator: l.designator, attr: "ILoad", example: "0.1", label: "负载电流" })), fix: { kind: "fill", text: "给这些器件加一个 ILoad 属性（单位 A），或者告诉我它们是干什么的，我来估" } }));
  }

  // ---- 开关电源：纹波与电感饱和 ----
  if (rail.topology === "switching") {
    const L = parseSI(attr(rail.inductor ?? {}, "L", "Inductance")) ?? parseSI(rail.inductor?.value);
    const cout = rail.caps.reduce((sum, { component: c }) => sum + (parseSI(attr(c, "C", "Capacitance")) ?? parseSI(c.value) ?? 0), 0);

    // 缺什么、加到哪个器件、示例填什么 —— 报告要能直接照着做
    const missing = [];
    if (vin == null) missing.push({ label: "输入电压", attr: "Vin", example: "12", at: des });
    if (vout == null) missing.push({ label: "输出电压", attr: "Vout", example: "3.3", at: des });
    if (iout == null) missing.push({ label: "输出电流", attr: "Iout", example: "2", at: des });
    if (fsw == null) missing.push({ label: "开关频率", attr: "Fsw", example: "500k", at: des });
    if (!L) missing.push({ label: "电感值", attr: "L", example: "4.7u", at: rail.inductor?.designator ?? des });
    if (!cout) missing.push({ label: "输出电容", attr: "C", example: "22u", at: rail.caps[0]?.component.designator ?? des });

    if (!missing.length) {
      const duty = 1 - vout / vin;
      const dI = (vout * duty) / (L * fsw); // 电感纹波电流
      const ipeak = iout + dI / 2;
      const vripple = dI / (8 * fsw * cout);

      out.push(item("info", "RIPPLE_CALC", `${rail.net} 计算纹波约 ${formatSI(vripple, "V")}，电感峰值电流 ${formatSI(ipeak, "A")}`));

      const isat = parseSI(attr(rail.inductor ?? {}, "Isat", "ISAT", "SaturationCurrent"));
      if (isat != null) {
        if (ipeak > isat) {
          out.push(item("error", "INDUCTOR_SAT", `电感 ${rail.inductor.designator} 会饱和（峰值 ${formatSI(ipeak, "A")} 超过额定 ${formatSI(isat, "A")}）`, { where: [{ designator: rail.inductor.designator }], fix: { kind: "advice", text: "换饱和电流更大的电感，或降低纹波电流（加大电感量）" } }));
        } else if (ipeak > isat * 0.8) {
          out.push(item("warning", "INDUCTOR_SAT_MARGIN", `电感 ${rail.inductor.designator} 饱和余量偏小（峰值 ${formatSI(ipeak, "A")} / 额定 ${formatSI(isat, "A")}）`, { where: [{ designator: rail.inductor.designator }] }));
        } else {
          out.push(item("ok", "INDUCTOR_SAT", `电感 ${rail.inductor.designator} 饱和余量充足`));
        }
      } else if (rail.inductor) {
        out.push(item("unknown", "INDUCTOR_NO_ISAT", `算不了电感 ${rail.inductor.designator} 会不会饱和：没有饱和电流数据`, {
          where: [{ designator: rail.inductor.designator }],
          fill: [`${rail.inductor.designator} 增加 Isat=3.0`],
          requests: [{ designator: rail.inductor.designator, attr: "Isat", example: "3.0", label: "饱和电流" }],
          fix: { kind: "fill", text: `给电感 ${rail.inductor.designator} 加一个 Isat 属性（单位 A，数据手册里就有）` },
        }));
      }

      if (vripple > vout * 0.05) {
        out.push(item("warning", "RIPPLE_HIGH", `${rail.net} 纹波偏大（约 ${formatSI(vripple, "V")}，超过输出电压的 5%）`, { where: [{ designator: des }], fix: { kind: "advice", text: "加大输出电容，或提高开关频率" } }));
      }
    } else {
      out.push(item("unknown", "RIPPLE_NO_DATA", `算不了 ${rail.net} 的纹波：缺${missing.map((m) => m.label).join("、")}`, {
        where: [...new Set(missing.map((m) => m.at))].map((d) => ({ designator: d })),
        fill: missing.map((m) => `${m.at} 增加 ${m.attr}=${m.example}`),
        requests: missing.map((m) => ({ designator: m.at, attr: m.attr, example: m.example, label: m.label })),
        fix: { kind: "fill", text: `在器件属性里加：${missing.map((m) => `${m.attr}=${m.example}`).join("、")}` },
      }));
    }
  }

  return out;
}

/** 上电时序：EN / PG 链是否闭合、是否有抢跑 */
export function checkSequencing(tree) {
  const out = [];
  if (tree.rails.size < 2) return out;

  const regByPgNet = new Map();
  for (const rail of tree.rails.values()) {
    for (const net of netsOfPins(rail.regulator, PIN.pg)) regByPgNet.set(net, rail);
  }

  const edges = [];
  for (const rail of tree.rails.values()) {
    for (const net of netsOfPins(rail.regulator, PIN.en)) {
      const upstreamReg = regByPgNet.get(net);
      if (upstreamReg) edges.push({ from: upstreamReg, to: rail });
      else {
        const selfInput = rail.inputNets.find((n) => n === net);
        if (selfInput) {
          out.push(item("info", "EN_ALWAYS_ON", `${rail.regulator.designator} 的使能直接接在自己的输入电源上，上电即工作`, { where: [{ designator: rail.regulator.designator }] }));
        }
      }
    }
  }

  // 顺序图成环 = 谁都起不来
  const state = new Map();
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e);
  }
  const dfs = (node, path) => {
    if (state.get(node) === "visiting") {
      const cycle = [...path.slice(path.indexOf(node)), node].map((r) => r.regulator.designator).join(" → ");
      out.push(item("error", "SEQ_DEADLOCK", `上电时序死锁：${cycle} 互相等待对方就绪，这几个电源一个都起不来`, { where: path.slice(path.indexOf(node)).map((r) => ({ designator: r.regulator.designator })) }));
      return;
    }
    if (state.get(node) === "done") return;
    state.set(node, "visiting");
    for (const e of adj.get(node) ?? []) dfs(e.to, [...path, node]);
    state.set(node, "done");
  };
  for (const e of edges) dfs(e.from, []);

  if (edges.length) {
    out.push(item("ok", "SEQ_CHAIN", `检测到 ${edges.length} 条使能时序关系`));
  } else {
    out.push(item("info", "SEQ_NONE", "没有发现依赖就绪信号的上电时序，如果有多路电源，建议确认一下先后顺序"));
  }
  return out;
}

export function runChecks(schematic) {
  const tree = buildPowerTree(schematic);
  const items = [...tree.issues];
  for (const rail of tree.rails.values()) items.push(...checkRail(rail));
  items.push(...checkSequencing(tree));
  return { tree, items };
}
