/**
 * 元件识别
 * 核心思路：不依赖器件库，靠「引脚名」判断这是什么。
 * 稳压器的引脚会叫 VIN/VOUT/VCC/SW/FB —— 这是跨厂商稳定的信号。
 * 但信号链器件（运放、电流检测放大器）也有 IN/OUT，所以必须区分强弱判据。
 */
import { norm } from "./ir.js";

export const PIN = {
  vinStrong: /^(PVIN|VIN|VCC|VDD|VBUS|AVDD|DVDD|VI|PWRIN|VIN[A-Z0-9]+)$/,
  vinWeak: /^(IN|IN[0-9]+)$/,
  voutStrong: /^(VOUT|VO|VOO|VOUT[A-Z0-9]+)$/,
  voutWeak: /^(OUT|OUT[0-9]+)$/,
  // 合并版，给"取输入/输出网络"用
  vin: /^(PVIN|VIN|VCC|VDD|VBUS|AVDD|DVDD|VI|PWRIN|VIN[A-Z0-9]+|IN|IN[0-9]+)$/,
  vout: /^(VOUT|VO|VOO|VOUT[A-Z0-9]+|OUT|OUT[0-9]+)$/,
  sw: /^(SW|SWITCH|LX|PHASE|SWP|SWN|SW[A-Z0-9]*)$/,
  fb: /^(FB|VFB|ADJ|VSENSE|FB[A-Z0-9]+)$/,
  en: /^(EN|ENABLE|SHDN|RUN|CE|EN[A-Z0-9]+)$/,
  pg: /^(PG|PGOOD|PG[A-Z0-9]+|RESET|RST|RDY)$/,
  ss: /^(SS|SOFTSTART|TR|CSS)$/,
  gnd: /^(GND|AGND|PGND|VSS|DGND|EP|EPAD|PAD)$/,
};

const pinsOf = (component) => (component.pins ?? []).map((p) => ({ ...p, n: norm(p.name) }));
const any = (pins, re) => pins.some((p) => re.test(p.n));

/** 差分输入（IN+/IN-）是运放/电流检测放大器的特征，不是稳压器 */
function hasDifferentialInput(component) {
  const names = (component.pins ?? []).map((p) => String(p.name ?? ""));
  return names.some((n) => n.includes("+")) && names.some((n) => n.includes("-"));
}

export function classify(component) {
  const des = norm(component.designator);
  const pins = pinsOf(component);
  const reasons = [];
  const rawText = `${component.deviceName ?? ""} ${component.value ?? ""} ${component.part ?? ""}`;
  // 坏的 BOM 会把几十个值拼成一串，这种文本不能当型号用
  const text = (rawText.length > 80 || (rawText.match(/,/g) ?? []).length >= 6) ? "" : rawText;

  const strongVin = any(pins, PIN.vinStrong);
  const strongVout = any(pins, PIN.voutStrong);
  const weakVin = any(pins, PIN.vinWeak);
  const weakVout = any(pins, PIN.voutWeak);
  const hasVin = strongVin || weakVin;
  const hasVout = strongVout || weakVout;
  const hasSw = any(pins, PIN.sw);
  const hasFb = any(pins, PIN.fb);
  const hasEn = any(pins, PIN.en);
  const hasPg = any(pins, PIN.pg);

  // 稳压器判据：强输入 + 任一种输出；或弱输入 + 强输出；或开关节点
  const isRegulator = !hasDifferentialInput(component) && (
    (strongVin && (strongVout || weakVout))
    || (weakVin && strongVout)
    || (hasSw && (hasVin || hasVout))
  );

  if (isRegulator) {
    const switching = hasSw;
    const vinNames = pins.filter((p) => PIN.vinStrong.test(p.n) || PIN.vinWeak.test(p.n)).map((p) => p.name).join("/");
    const voutNames = pins.filter((p) => PIN.voutStrong.test(p.n) || PIN.voutWeak.test(p.n)).map((p) => p.name).join("/");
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
      confidence: switching && hasFb ? "high" : (strongVin && strongVout ? "high" : "medium"),
      reasons,
    };
  }

  // 引脚名为空时降级：按器件型号猜（置信度低，但比什么都不做强）
  const REG_NAME = /LDO|BUCK|BOOST|DC[\s-]?DC|SWITCHER|REGULATOR|CONVERTER|TPS\d|LM\d|MP\d|SGM|RT\d|XL\d|SY\d|MT\d|AMS\d|AP\d|LT\d|MAX\d|TMI|ETA\d|FP\d|SDB|HT\d|L78|L79/i;
  // 已知的线性稳压家族：即使旁边挂着电感，也不按开关电源算
  const LINEAR_NAME = /1117|LDO|78\d\d|79\d\d|LM317|LM337|SPX|HT7\d|XC62|MIC5\d|LP29\d|TLV7\d/i;
  if (/^[UQ]\d/.test(des) && REG_NAME.test(text)) {
    const linearByName = LINEAR_NAME.test(text);
    const switching = !linearByName && /BUCK|BOOST|DC[\s-]?DC|SWITCH|CONVERTER/i.test(text);
    return {
      kind: "regulator",
      topology: switching ? "switching" : "linear",
      switching,
      adjustable: /ADJ|FB/i.test(text),
      hasEn: false,
      hasPg: false,
      confidence: "low",
      linearByName,
      reasons: ["没有引脚名，按型号关键词推测为电源芯片"],
    };
  }

  const fp = String(component.footprint ?? "");

  // 位号必须带数字，避免 LED3 被当成电感、CN1 被当成电容
  if (/^LED\d/i.test(des)) return { kind: "led", confidence: "high", reasons: ["位号 LED"] };

  // 电感：位号 L1，或封装/型号写明 IND-TH / IND-SMD / INDUCTOR
  const byFootprint = /(^|[\s_-])IND([-_ ]|$)/i.test(fp);
  if (/^L\d/i.test(des) || /INDUCT/i.test(text) || byFootprint) {
    const byDesignator = /^L\d/i.test(des);
    return { kind: "inductor", confidence: byDesignator ? "high" : "medium", reasons: [byDesignator ? "位号指示电感" : "封装或器件名指示电感"] };
  }

  if (/^C\d/i.test(des)) return { kind: "capacitor", confidence: "high", reasons: ["位号 C"] };
  if (/^R\d/i.test(des)) return { kind: "resistor", confidence: "high", reasons: ["位号 R"] };
  if (/^D\d/i.test(des)) return { kind: "diode", confidence: "high", reasons: ["位号 D"] };
  if (/^Q\d/i.test(des)) return { kind: "mosfet", confidence: "medium", reasons: ["位号 Q"] };
  return { kind: "unknown", confidence: "low", reasons: ["无法识别"] };
}

/** 引脚所属网络（按引脚名正则） */
export function netsOfPins(component, re) {
  return (component.pins ?? [])
    .filter((p) => re.test(norm(p.name)))
    .map((p) => p.net)
    .filter(Boolean);
}
