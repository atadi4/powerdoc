/**
 * 电源树建模
 * 从原理图的连通性里找出「谁给谁供电」，构成一棵树。
 * 输入轨道（rail）由稳压器的输出引脚定义；开关电源的输出轨道从 SW 节点经电感推出。
 */
import { indexSchematic, norm, guessVoltage } from "./ir.js";
import { classify, netsOfPins, PIN } from "./detect.js";

export function buildPowerTree(schematic) {
  const { components, pinsByNet } = indexSchematic(schematic);
  const detections = components.map((c) => ({ component: c, d: classify(c) }));

  const regulators = detections.filter((x) => x.d.kind === "regulator");
  const inductors = detections.filter((x) => x.d.kind === "inductor");
  const caps = detections.filter((x) => x.d.kind === "capacitor");
  const resistors = detections.filter((x) => x.d.kind === "resistor");

  /** @type {Map<string, any>} */
  const rails = new Map();
  const issues = [];

  for (const { component: c, d } of regulators) {
    const vinNets = netsOfPins(c, PIN.vin);
    const voutNets = netsOfPins(c, PIN.vout);
    let outNet = voutNets[0];
    let viaInductor;

    // 尝试从电感推出输出轨道：
    //   优先 SW 节点；没有引脚名时，退化为"除输入轨以外、挂着电感的那条网络"
    if (!outNet) {
      const allNets = (c.pins ?? []).map((p) => p.net).filter(Boolean);
      let candidates = netsOfPins(c, PIN.sw);
      if (!candidates.length) candidates = allNets.filter((n) => !vinNets.includes(n));
      if (!candidates.length) candidates = allNets;

      for (const candNet of candidates) {
        const hit = inductors.find(({ component: L }) => (L.pins ?? []).some((p) => p.net === candNet));
        if (!hit) continue;
        const other = (hit.component.pins ?? []).find((p) => p.net && p.net !== candNet);
        if (other?.net && !vinNets.includes(other.net)) {
          outNet = other.net;
          viaInductor = hit.component;
          break;
        }
      }
    }

    // 线性稳压没有电感可推：若芯片上恰好有两条名字带电压的网络，较低的那条当输出
    if (!outNet) {
      const volted = [...new Set((c.pins ?? []).map((p) => p.net).filter(Boolean))]
        .map((n) => ({ n, v: guessVoltage(n) }))
        .filter((x) => x.v != null && x.v > 0);
      if (volted.length === 2) {
        volted.sort((a, b) => a.v - b.v);
        outNet = volted[0].n;
        vinNets.length = 0;
        vinNets.push(volted[1].n);
      }
    }

    if (!outNet) continue;
    if (rails.has(outNet)) {
      const prev = rails.get(outNet);
      issues.push({
        severity: "error",
        code: "RAIL_CONFLICT",
        message: `${prev.regulator.designator} 和 ${c.designator} 都输出到 ${outNet}，两条电源被硬接到一起`,
      });
      continue;
    }
    rails.set(outNet, {
      net: outNet,
      regulator: c,
      detection: d,
      inputNets: [...new Set(vinNets)],
      inductor: viaInductor,
      topology: d.linearByName ? "linear" : ((viaInductor || d.switching) ? "switching" : d.topology),
      loads: [],
      caps: [],
      resistors: [],
    });
  }

  // 建立上下级关系
  for (const rail of rails.values()) {
    rail.parents = rail.inputNets.map((n) => rails.get(n)).filter(Boolean);
    for (const p of rail.parents) (p.children ??= []).push(rail);
  }

  // 收集每个轨道上挂的东西
  for (const rail of rails.values()) {
    for (const { component: c, pin } of pinsByNet.get(rail.net) ?? []) {
      if (c === rail.regulator || c === rail.inductor) continue;
      const kind = classify(c).kind;
      const entry = { component: c, pin };
      if (kind === "capacitor") rail.caps.push(entry);
      else if (kind === "resistor") rail.resistors.push(entry);
      else if (kind === "inductor") { /* 过滤电感 */ }
      else rail.loads.push(entry);
    }
  }

  // 分立开关电源功率级：电感与 MOSFET 直接相连，但没有被任何集成稳压器占用
  const stages = [];
  for (const { component: L } of inductors) {
    if ([...rails.values()].some((r) => r.inductor === L)) continue;
    const nets = (L.pins ?? []).map((p) => p.net).filter(Boolean);
    const fets = detections
      .filter(({ component: c, d }) => d.kind === "mosfet" && (c.pins ?? []).some((p) => nets.includes(p.net)))
      .map(({ component: c }) => c);
    if (!fets.length) continue;
    stages.push({ inductor: L, mosfets: fets, nets });
  }

  const tree = [...rails.values()].filter((r) => (r.parents ?? []).length === 0);

  // 环路检测
  const state = new Map();
  const walk = (rail, path) => {
    if (state.get(rail) === "visiting") {
      issues.push({ severity: "error", code: "RAIL_CYCLE", message: `电源轨存在环路：${[...path, rail.net].join(" → ")}` });
      return;
    }
    if (state.get(rail) === "done") return;
    state.set(rail, "visiting");
    for (const child of rail.children ?? []) walk(child, [...path, rail.net]);
    state.set(rail, "done");
  };
  for (const root of tree) walk(root, []);

  return { components, detections, regulators, inductors, caps, resistors, rails, tree, stages, issues };
}

/** 拍平成"根 → 叶"的层级清单，便于报告输出 */
export function flatten(tree, depth = 0, out = []) {
  for (const rail of tree) {
    out.push({ rail, depth });
    flatten(rail.children ?? [], depth + 1, out);
  }
  return out;
}
