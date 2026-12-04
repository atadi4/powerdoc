/**
 * 元件识别
 * 核心思路：不依赖器件库，靠「引脚名」判断这是什么。
 * 因为无论哪家芯片，稳压器的引脚都会叫 VIN/VOUT/SW/FB/EN/PG —— 这是跨厂商稳定的信号。
 * 这样工具在用户什么都不填的情况下也能工作（傻瓜化的前提）。
 */
import { norm } from "./ir.js";

export const PIN = {
  vin: /^(PVIN|VIN|VCC|VDD|VBUS|AVDD|DVDD|VI|IN|PWRIN|VIN[A-Z0-9]+)$/,
  vout: /^(VOUT|VO|OUT|VOO|VOUT[A-Z0-9]+)$/,
  sw: /^(SW|SWITCH|LX|PHASE|SWP|SWN|SW[A-Z0-9]*)$/,
  fb: /^(FB|VFB|ADJ|VSENSE|FB[A-Z0-9]+)$/,
  en: /^(EN|ENABLE|SHDN|RUN|CE|EN[A-Z0-9]+)$/,
  pg: /^(PG|PGOOD|PG[A-Z0-9]+|RESET|RST|RDY)$/,
  ss: /^(SS|SOFTSTART|TR|CSS)$/,
  gnd: /^(GND|AGND|PGND|VSS|DGND|EP|EPAD|PAD)$/,
};

const pinsOf = (component) => (component.pins ?? []).map((p) => ({ ...p, n: norm(p.name) }));
const any = (pins, re) => pins.some((p) => re.test(p.n));

/**
 * @returns {{kind:string, topology?:string, switching?:boolean, adjustable?:boolean,
 *            hasEn?:boolean, hasPg?:boolean, confidence:string, reasons:string[]}}
 */
export function classify(component) {
  const des = norm(component.designator);
  const pins = pinsOf(component);
  const reasons = [];

  const hasVin = any(pins, PIN.vin);
  const hasVout = any(pins, PIN.vout);
  const hasSw = any(pins, PIN.sw);
  const hasFb = any(pins, PIN.fb);
  const hasEn = any(pins, PIN.en);
  const hasPg = any(pins, PIN.pg);

  // 稳压器判据（跨厂商稳定）：
  //   a) 输入 + 输出引脚（LDO / 多数模块）
  //   b) 输入 + 开关节点（buck/boost 芯片常常没有 VOUT 脚，输出从电感推）
  const isRegulator = (hasVin && hasVout) || (hasSw && (hasVin || hasVout));
  if (isRegulator) {
    const switching = hasSw;
    const vinNames = pins.filter((p) => PIN.vin.test(p.n)).map((p) => p.name).join("/");
    const voutNames = pins.filter((p) => PIN.vout.test(p.n)).map((p) => p.name).join("/");
    if (vinNames) reasons.push(`引脚含输入(${vinNames})`);
    if (voutNames) reasons.push(`引脚含输出(${voutNames})`);
    if (switching) reasons.push("含开关节点 SW/LX，判定为开关电源");
    if (hasFb) reasons.push("含反馈脚 FB/ADJ，判定为可调输出");
    return {
      kind: "regulator",
      topology: switching ? "switching" : "linear",
      switching,
      adjustable: hasFb,
      hasEn,
      hasPg,
      confidence: switching && hasFb ? "high" : "medium",
      reasons,
    };
  }

  // 引脚名为空时降级：按器件型号猜（置信度低，但比什么都不做强）
  const text = `${component.deviceName ?? ""} ${component.value ?? ""} ${component.part ?? ""}`;
  const REG_NAME = /LDO|BUCK|BOOST|DC[\s-]?DC|SWITCHER|REGULATOR|CONVERTER|TPS\d|LM\d|MP\d|SGM|RT\d|XL\d|SY\d|MT\d|AMS\d|AP\d|LT\d|MAX\d|TMI|ETA\d|FP\d|SDB|HT\d|L78|L79/i;
  if (/^[UQ]/.test(des) && REG_NAME.test(text)) {
    const switching = /BUCK|BOOST|DC[\s-]?DC|SWITCH|CONVERTER/i.test(text);
    return {
      kind: "regulator",
      topology: switching ? "switching" : "linear",
      switching,
      adjustable: /ADJ|FB/i.test(text),
      hasEn: false,
      hasPg: false,
      confidence: "low",
      reasons: ["没有引脚名，按型号关键词推测为电源芯片"],
    };
  }

  const name = `${des} ${component.deviceName ?? ""} ${component.footprint ?? ""}`;
  if (/^L/.test(des) || /IND|INDUCT/i.test(name)) {
    return { kind: "inductor", confidence: /^L/.test(des) ? "high" : "low", reasons: ["位号或器件名指示电感"] };
  }
  if (/^C/.test(des)) return { kind: "capacitor", confidence: "high", reasons: ["位号 C"] };
  if (/^R/.test(des)) return { kind: "resistor", confidence: "high", reasons: ["位号 R"] };
  if (/^D/.test(des)) return { kind: "diode", confidence: "high", reasons: ["位号 D"] };
  if (/^Q/.test(des)) return { kind: "mosfet", confidence: "medium", reasons: ["位号 Q"] };
  return { kind: "unknown", confidence: "low", reasons: ["无法识别"] };
}

/** 引脚所属网络（按引脚名正则） */
export function netsOfPins(component, re) {
  return (component.pins ?? [])
    .filter((p) => re.test(norm(p.name)))
    .map((p) => p.net)
    .filter(Boolean);
}
