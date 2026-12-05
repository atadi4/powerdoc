/**
 * 体检项
 * 每一条检查都必须回答三件事：结论（红/黄/绿）、人话原因、以及"缺什么数据所以算不了"。
 * 宁可不报，不可误报 —— 误报会让用户立刻不信任这个工具。
 */
import { parseSI, formatSI, norm, guessVoltage, voltageFromPart } from "./ir.js";
import { classify, netsOfPins, PIN } from "./detect.js";
import { buildPowerTree } from "./power-tree.js";

const item = (severity, code, title, extra = {}) => ({ severity, code, title, ...extra });

export { guessVoltage };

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
  const vout = parseSI(attr(reg, "Vout", "VOUT", "OutputVoltage"))
    ?? guessVoltage(rail.net)
    ?? voltageFromPart(reg.deviceName ?? reg.value ?? reg.part);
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
  } else if (iRating == null && knownLoads.length > 0) {
    out.push(item("unknown", "RAIL_NO_RATING", `算不了 ${rail.net} 的电流余量：不知道 ${des} 的额定电流`, {
      where: [{ designator: des }],
      fill: [`${des} 增加 IoutMax=1`],
      requests: [{ designator: des, attr: "IoutMax", example: "1", label: "额定电流" }],
      fix: { kind: "fill", text: `给 ${des} 加一个 IoutMax 属性（单位 A，数据手册里的最大输出电流）` },
    }));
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

    if (!missing.length && vout > vin) {
      // 升压/升降压的纹波公式与降压不同，这里不硬算
      out.push(item("unknown", "NOT_BUCK", `${rail.net} 的输入电压低于输出电压，看起来是升压或升降压电路，当前版本只核算降压`, {
        where: [{ designator: des }],
        fix: { kind: "advice", text: "降压公式不适用，这颗芯片的纹波与电感饱和需要按升压另行核算" },
      }));
    } else if (!missing.length) {
      const duty = 1 - vout / vin;
      const dI = (vout * duty) / (L * fsw); // 电感纹波电流
      const ipeak = iout + dI / 2;
      const vripple = dI / (8 * fsw * cout);

      out.push(item("info", "RIPPLE_CALC", `${rail.net} 计算纹波约 ${formatSI(vripple, "V")}，电感峰值电流 ${formatSI(ipeak, "A")}`, {
        detail: `Vin=${formatSI(vin, "V")}，Vout=${formatSI(vout, "V")}，Iout=${formatSI(iout, "A")}，Fsw=${formatSI(fsw, "Hz")}，L=${formatSI(L, "H")}，Cout=${formatSI(cout, "F")}；纹波只计电容，未计 ESR`,
      }));

      const isat = parseSI(attr(rail.inductor ?? {}, "Isat", "ISAT", "SaturationCurrent"));
      if (isat != null) {
        if (ipeak > isat) {
          out.push(item("error", "INDUCTOR_SAT", `电感 ${rail.inductor.designator} 会饱和（峰值 ${formatSI(ipeak, "A")} 超过额定 ${formatSI(isat, "A")}）`, { where: [{ designator: rail.inductor.designator }], fix: { kind: "advice", text: "换饱和电流更大的电感，或降低纹波电流（加大电感量）" } }));
        } else if (ipeak > isat * 0.8) {
          out.push(item("warning", "INDUCTOR_SAT_MARGIN", `电感 ${rail.inductor.designator} 饱和余量偏小（峰值 ${formatSI(ipeak, "A")} / 额定 ${formatSI(isat, "A")}）`, { where: [{ designator: rail.inductor.designator }] }));
        } else {
          out.push(item("ok", "INDUCTOR_SAT_OK", `电感 ${rail.inductor.designator} 饱和余量充足`));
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

  if (rail.topology !== "switching") {
    out.push(...checkLinear(rail, { vin, vout, iout }));
  }

  return out;
}

/** 常见封装的结到环境热阻（°C/W），取典型值，用于量级判断 */
const THETA_JA = [
  [/SOT[-_ ]?223/i, 62],
  [/SOT[-_ ]?89/i, 100],
  [/SOT[-_ ]?23/i, 250],
  [/TO[-_ ]?252|DPAK/i, 45],
  [/TO[-_ ]?220/i, 50],
  [/SOP[-_ ]?8|SOIC[-_ ]?8|ESOP/i, 90],
  [/DFN|QFN/i, 60],
  [/TO[-_ ]?92/i, 220],
];

function thetaJa(text) {
  const s = String(text ?? "");
  for (const [re, v] of THETA_JA) if (re.test(s)) return v;
  return undefined;
}

/** LDO / 线性稳压：压差、耗散与结温。发热是新手最常见的炸板原因。 */
function checkLinear(rail, ctx) {
  const out = [];
  const reg = rail.regulator;
  const des = reg.designator;
  const vin = ctx?.vin;
  const vout = ctx?.vout;
  const iout = ctx?.iout;
  const worstCase = attr(reg, "Iout", "IOUT", "OutputCurrent") == null && iout != null;
  // 引脚名全是编号时，无法判断哪边是输入、哪边是输出
  const pinNamesMissing = (reg.pins ?? []).every((p) => !p.name || /^\d+$/.test(String(p.name).trim()));

  const missing = [];
  if (vin == null) missing.push({ label: "输入电压", attr: "Vin", example: "5", at: des });
  if (vout == null) missing.push({ label: "输出电压", attr: "Vout", example: "3.3", at: des });
  if (iout == null) missing.push({ label: "输出电流", attr: "Iout", example: "0.3", at: des });

  if (missing.length) {
    out.push(item("unknown", "LDO_NO_DATA", `算不了 ${rail.net} 的发热：缺${missing.map((m) => m.label).join("、")}`, {
      where: [...new Set(missing.map((m) => m.at))].map((d) => ({ designator: d })),
      fill: missing.map((m) => `${m.at} 增加 ${m.attr}=${m.example}`),
      requests: missing,
      fix: { kind: "fill", text: `在器件属性里加：${missing.map((m) => `${m.attr}=${m.example}`).join("、")}` },
    }));
    return out;
  }

  const drop = vin - vout;
  if (drop <= 0) {
    if (pinNamesMissing) {
      // 引脚名缺失时输入输出可能是同一条轨，不能据此判定设计有错
      out.push(item("unknown", "LDO_IO_UNKNOWN", `算不了 ${des} 的压差：这颗芯片的引脚没有名称，判断不出输入和输出`, {
        where: [{ designator: des }],
        fill: [`${des} 增加 Vin=5`, `${des} 增加 Vout=3.3`],
        requests: [
          { designator: des, attr: "Vin", example: "5", label: "输入电压" },
          { designator: des, attr: "Vout", example: "3.3", label: "输出电压" },
        ],
        fix: { kind: "fill", text: "在属性里直接写 Vin 和 Vout，比推断可靠" },
      }));
    } else {
      out.push(item("error", "LDO_NEGATIVE_DROP", `${des} 的输入电压不高于输出电压，线性稳压器无法工作`, { where: [{ designator: des }], fix: { kind: "advice", text: "检查输入电源与输出目标电压是否搞反" } }));
    }
    return out;
  }

  const power = drop * iout;
  const eff = Math.round((vout / vin) * 100);
  out.push(item("info", "LDO_OP", `${rail.net}：压差 ${formatSI(drop, "V")}，耗散约 ${formatSI(power, "W")}${worstCase ? "（按额定电流估算，实际可能更低）" : ""}，效率约 ${eff}%`));

  const theta = thetaJa(reg.footprint ?? reg.deviceName);
  if (theta != null) {
    const tj = 25 + power * theta;
    if (tj > 125) {
      out.push(item("error", "LDO_OVERHEAT", `${des} 会过热：估算结温 ${Math.round(tj)}°C（室温 25°C 起算），超过 125°C`, { where: [{ designator: des }], fix: { kind: "advice", text: "降低输入电压、改用开关电源，或换更大封装并加大铜皮" } }));
    } else if (tj > 100) {
      out.push(item("warning", "LDO_HOT", `${des} 发热偏高：估算结温 ${Math.round(tj)}°C，余量不大`, { where: [{ designator: des }], fix: { kind: "advice", text: "加大铜皮散热，或确认环境温度不会更高" } }));
    } else {
      out.push(item("ok", "LDO_THERMAL", `${des} 结温估算 ${Math.round(tj)}°C，可以接受`));
    }
  } else {
    out.push(item("unknown", "LDO_NO_PACKAGE", `算不了 ${des} 会不会过热：没有封装信息`, { where: [{ designator: des }], fix: { kind: "fill", text: "确认这颗芯片的封装（SOT-223、SOT-23、TO-252 等）" } }));
  }

  if (drop < 0.35) {
    out.push(item("warning", "LDO_DROPOUT", `${des} 的压差只有 ${formatSI(drop, "V")}，多数 LDO 需要更大压差才能稳住输出`, { where: [{ designator: des }], fix: { kind: "advice", text: "确认这颗 LDO 的压差规格（数据手册里的 Vdo）" } }));
  } else if (drop < 1) {
    out.push(item("info", "LDO_DROPOUT_MARGIN", `${des} 的压差 ${formatSI(drop, "V")} 偏小，负载突增时可能跌出稳压`, { where: [{ designator: des }] }));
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

/** 分立开关电源：MOSFET + 电感 + 门极驱动，工况取决于控制策略，本版本只识别不核算 */
export function checkDiscreteStages(tree) {
  const out = [];
  for (const st of tree.stages ?? []) {
    const fets = st.mosfets.map((m) => m.designator).join("、");
    const n = st.mosfets.length;
    const kind = n >= 4 ? "四开关升降压（双向）" : n === 2 ? "两管半桥 / 升降压" : "单管开关";
    out.push(item("unknown", "DISCRETE_STAGE",
      `检测到分立开关电源：电感 ${st.inductor.designator} 与 ${fets} 组成${kind}电路，当前版本不核算它的纹波与饱和`, {
        where: [st.inductor, ...st.mosfets].map((c) => ({ designator: c.designator })),
        fix: { kind: "advice", text: "这是用 MOSFET 自己搭的功率级，工况取决于控制策略；如需核算，请按升压/降压分别用手算或仿真确认" },
      }));
  }
  return out;
}

export function runChecks(schematic) {
  const tree = buildPowerTree(schematic);
  const items = [...tree.issues];

  // 位号重复会让两个不同器件被当成同一个，结论必然错
  const counts = new Map();
  for (const c of schematic.components ?? []) {
    if (!c.designator) continue;
    counts.set(c.designator, (counts.get(c.designator) ?? 0) + 1);
  }
  const dups = [...counts].filter(([, n]) => n > 1).map(([designator, count]) => ({ designator, count }));
  if (dups.length) {
    const sample = dups.slice(0, 5).map((d) => `${d.designator}×${d.count}`).join("、");
    items.push(item("error", "DESIGNATOR_DUPLICATE",
      `位号重复：${sample}${dups.length > 5 ? " 等" : ""}，体检结果不可靠`, {
        where: dups.slice(0, 5).map((d) => ({ designator: d.designator })),
        fix: { kind: "advice", text: "先在 EDA 里重新分配位号，再跑体检" },
      }));
  }

  // 空结果不能显示成"一切正常"——那是最误导人的一种输出
  if (!(schematic.components ?? []).length) {
    items.push(item("error", "NOTHING_READ", "没读到任何元件：BOM 和网表都是空的", {
      fix: { kind: "advice", text: "确认当前打开的是已保存的工程，再点「诊断信息」看看到底读到了什么" },
    }));
  } else if (!tree.rails.size) {
    items.push(item("unknown", "NO_RAIL", "没识别到电源电路：没有找到带输入输出的稳压器", {
      fix: { kind: "advice", text: "常见原因：电源芯片位号不是 U/Q 开头、用的是电源模块、或 BOM 里没有型号。点「诊断信息」查看读取内容" },
    }));
  }
  for (const rail of tree.rails.values()) items.push(...checkRail(rail));
  items.push(...checkSequencing(tree));
  items.push(...checkDiscreteStages(tree));
  return { tree, items };
}
