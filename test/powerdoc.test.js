import test from "node:test";
import assert from "node:assert/strict";
import { parseSI, formatSI } from "../src/core/ir.js";
import { classify } from "../src/core/detect.js";
import { buildPowerTree } from "../src/core/power-tree.js";
import { guessVoltage, runChecks } from "../src/core/checks.js";
import { headline, renderReport } from "../src/core/report.js";

const pin = (number, name, net) => ({ number, name, net });

/** 12V → 3.3V 同步 buck，带负载和电感 */
function buckSchematic() {
  return {
    components: [
      {
        id: "u1", designator: "U1", deviceName: "TPS5430",
        attrs: { Vin: "12", Vout: "3.3", Iout: "2", IoutMax: "3", Fsw: "500k" },
        pins: [pin(1, "VIN", "12V"), pin(2, "SW", "SW1"), pin(3, "FB", "FB1"),
               pin(4, "EN", "12V"), pin(5, "GND", "GND")],
      },
      { id: "l1", designator: "L1", value: "4.7u", attrs: { L: "4.7u", Isat: "3.0" },
        pins: [pin(1, "1", "SW1"), pin(2, "2", "3V3")] },
      { id: "c1", designator: "C1", value: "22u", pins: [pin(1, "1", "3V3"), pin(2, "2", "GND")] },
      { id: "c2", designator: "C2", value: "22u", pins: [pin(1, "1", "3V3"), pin(2, "2", "GND")] },
      { id: "r1", designator: "R1", value: "10k", pins: [pin(1, "1", "3V3"), pin(2, "2", "FB1")] },
      { id: "r2", designator: "R2", value: "3.3k", pins: [pin(1, "1", "FB1"), pin(2, "2", "GND")] },
      { id: "u2", designator: "U2", deviceName: "MCU", attrs: { ILoad: "2" },
        pins: [pin(1, "VDD", "3V3"), pin(2, "GND", "GND")] },
    ],
  };
}

/** 两路电源 PG→EN 互相等待 */
function deadlockSchematic() {
  return {
    components: [
      { id: "u1", designator: "U1", attrs: {}, pins: [pin(1, "VIN", "5V"), pin(2, "VOUT", "3V3"), pin(3, "PG", "PG1"), pin(4, "EN", "PG2")] },
      { id: "u2", designator: "U2", attrs: {}, pins: [pin(1, "VIN", "3V3"), pin(2, "VOUT", "1V8"), pin(3, "PG", "PG2"), pin(4, "EN", "PG1")] },
    ],
  };
}

test("数值解析与格式化", () => {
  assert.equal(parseSI("4.7u"), 4.7e-6);
  assert.ok(Math.abs(parseSI("100n") - 1e-7) < 1e-18);
  assert.equal(parseSI("500k"), 5e5);
  assert.equal(parseSI("12"), 12);
  assert.equal(formatSI(1e-6, "F"), "1µF");
});

test("猜电压", () => {
  assert.equal(guessVoltage("+3V3"), 3.3);
  assert.equal(guessVoltage("12V"), 12);
  assert.equal(guessVoltage("VBUS"), undefined);
});

test("靠引脚名识别稳压器，不依赖器件库", () => {
  const c = { designator: "U1", pins: [pin(1, "VIN", "12V"), pin(2, "SW", "SW1"), pin(3, "FB", "FB1"), pin(4, "VOUT", "3V3")] };
  const d = classify(c);
  assert.equal(d.kind, "regulator");
  assert.equal(d.switching, true);
  assert.equal(d.confidence, "high");
});

test("从 SW 经电感推出输出电源轨", () => {
  const tree = buildPowerTree(buckSchematic());
  assert.equal(tree.rails.size, 1);
  const rail = tree.rails.get("3V3");
  assert.ok(rail);
  assert.equal(rail.regulator.designator, "U1");
  assert.equal(rail.inductor.designator, "L1");
  assert.equal(rail.caps.length, 2);
  assert.equal(rail.loads.length, 1);
  assert.equal(rail.loads[0].component.designator, "U2");
});

test("纹波与电感饱和核算", () => {
  const { items } = runChecks(buckSchematic());
  const calc = items.find((i) => i.code === "RIPPLE_CALC");
  assert.ok(calc, "应输出纹波计算");
  assert.match(calc.title, /电感峰值电流 2\.5\d*A/);
  const sat = items.find((i) => i.code === "INDUCTOR_SAT_MARGIN");
  assert.ok(sat, "2.51A / 3.0A = 84% 应触发饱和余量警告");
  assert.equal(items.filter((i) => i.severity === "error").length, 0);
});

test("上电时序死锁能被识别", () => {
  const { items } = runChecks(deadlockSchematic());
  const dead = items.find((i) => i.code === "SEQ_DEADLOCK");
  assert.ok(dead, "PG→EN 成环应报死锁");
  assert.equal(dead.severity, "error");
  assert.match(dead.title, /死锁/);
});

test("报告有明确结论", () => {
  const { items, tree } = runChecks(buckSchematic());
  const h = headline(items);
  assert.match(h, /隐患|硬伤|没问题/);
  const text = renderReport(items, tree);
  assert.match(text, /电源树/);
  assert.match(text, /3V3  ← U1/);
});
