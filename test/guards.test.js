import test from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "../src/core/checks.js";

const pin = (number, name, net) => ({ number, name, net });

test("输入低于输出的开关电路不套用降压公式", () => {
  const schematic = {
    components: [
      {
        id: "u1", designator: "U1", deviceName: "MT3608",
        attrs: { Iout: "0.5", Fsw: "1.2M" },
        pins: [pin(1, "VIN", "3V3"), pin(2, "SW", "SW1"), pin(3, "FB", "FB1"), pin(4, "GND", "GND")],
      },
      { id: "l1", designator: "L1", value: "10uH", pins: [pin(1, "1", "SW1"), pin(2, "2", "5V")] },
      { id: "c1", designator: "C1", value: "22uF", pins: [pin(1, "1", "5V"), pin(2, "2", "GND")] },
      { id: "r1", designator: "R1", value: "100k", pins: [pin(1, "1", "5V"), pin(2, "2", "FB1")] },
    ],
  };
  const { items } = runChecks(schematic);
  assert.ok(items.some((i) => i.code === "NOT_BUCK"), "3.3V→5V 应识别为升压并拒绝套用降压公式");
  assert.equal(items.some((i) => i.code === "RIPPLE_CALC"), false);
});

test("两个稳压器输出到同一网络会被报出来", () => {
  const schematic = {
    components: [
      { id: "u1", designator: "U1", deviceName: "LDO", pins: [pin(1, "VIN", "12V"), pin(2, "VOUT", "3V3")] },
      { id: "u2", designator: "U2", deviceName: "LDO", pins: [pin(1, "VIN", "5V"), pin(2, "VOUT", "3V3")] },
      { id: "u3", designator: "U3", deviceName: "MCU", pins: [pin(1, "VDD", "3V3")] },
    ],
  };
  const { items } = runChecks(schematic);
  const conflict = items.find((i) => i.code === "RAIL_CONFLICT");
  assert.ok(conflict, "两路输出硬接到一起应报冲突");
  assert.match(conflict.message, /U1.*U2|U2.*U1/);
});

test("分立 MOSFET 功率级会被识别并说明算不了", () => {
  const schematic = {
    components: [
      { id: "l1", designator: "L1", value: "10uH", pins: [pin(1, "1", "SW1"), pin(2, "2", "SW2")] },
      { id: "q1", designator: "Q1", pins: [pin(1, "G", "G1"), pin(2, "D", "SW1"), pin(3, "S", "GND")] },
      { id: "q2", designator: "Q2", pins: [pin(1, "G", "G2"), pin(2, "D", "SW1"), pin(3, "S", "GND")] },
      { id: "q3", designator: "Q3", pins: [pin(1, "G", "G3"), pin(2, "D", "SW2"), pin(3, "S", "GND")] },
      { id: "q4", designator: "Q4", pins: [pin(1, "G", "G4"), pin(2, "D", "SW2"), pin(3, "S", "GND")] },
    ],
  };
  const { items } = runChecks(schematic);
  const stage = items.find((i) => i.code === "DISCRETE_STAGE");
  assert.ok(stage, "MOSFET + 电感 应被识别为分立功率级");
  assert.match(stage.title, /四开关升降压/);
});
