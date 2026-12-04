import test from "node:test";
import assert from "node:assert/strict";
import { classify } from "../src/core/detect.js";
import { buildPowerTree } from "../src/core/power-tree.js";
import { parseNetlist } from "../src/core/parse/netlist.js";
import { voltageFromPart } from "../src/core/ir.js";

const pin = (number, name, net) => ({ number, name, net });

test("电流检测放大器（IN+/IN-/OUT）不是稳压器", () => {
  const ina = {
    id: "u5", designator: "U5", deviceName: "INA180A2",
    pins: [pin(1, "OUT", "SIG1"), pin(2, "GND", "GND"), pin(3, "IN+", "SIG2"), pin(4, "IN-", "SIG3"), pin(5, "V+", "5V")],
  };
  assert.notEqual(classify(ina).kind, "regulator");
});

test("LED3 不是电感", () => {
  const led = { id: "led3", designator: "LED3", pins: [pin(1, "A", "5V"), pin(2, "K", "GND")] };
  assert.equal(classify(led).kind, "led");
});

test("CN1 不是电容、R 型位号需带数字", () => {
  assert.equal(classify({ designator: "CN1", pins: [pin(1, "1", "A")] }).kind, "unknown");
  assert.equal(classify({ designator: "C7", pins: [pin(1, "1", "A")] }).kind, "capacitor");
});

test("AMS1117 附近有电感也不会被误判成开关电源", () => {
  const schematic = {
    components: [
      { id: "u1", designator: "U1", deviceName: "AMS1117-5.0", pins: [pin(1, "GND", "GND"), pin(2, "VOUT", "+5V"), pin(3, "VIN", "VIN")] },
      { id: "l4", designator: "L4", value: "10uH", pins: [pin(1, "1", "+5V"), pin(2, "2", "VCC")] },
    ],
  };
  const tree = buildPowerTree(schematic);
  const rail = tree.rails.get("+5V");
  assert.ok(rail, "输出轨应为 +5V");
  assert.equal(rail.topology, "linear");
});

test("网表里的 *SIGNAL* 前缀会被剥掉", () => {
  const nets = parseNetlist(["*SIGNAL* $1N83", "U5-1", "*SIGNAL* +5V", "U13-2"].join("\n"));
  assert.deepEqual(nets.map((n) => n.name), ["$1N83", "+5V"]);
});

test("从型号读输出电压", () => {
  assert.equal(voltageFromPart("AMS1117-3.3"), 3.3);
  assert.equal(voltageFromPart("AMS1117-5.0"), 5);
  assert.equal(voltageFromPart("TPS5430"), undefined);
});

test("型号是 AMS1117 时，旁边挂电感也不按开关电源算", () => {
  const schematic = {
    components: [
      { id: "u1", designator: "U1", deviceName: "AMS1117-5.0", pins: [pin(1, "1", "5V"), pin(2, "2", "+5V"), pin(3, "3", "GND")] },
      { id: "l4", designator: "L4", value: "600R", pins: [pin(1, "1", "+5V"), pin(2, "2", "VCC")] },
    ],
  };
  const tree = buildPowerTree(schematic);
  const rail = [...tree.rails.values()].find((r) => r.regulator.designator === "U1");
  assert.ok(rail, "应识别出 U1 的电源轨");
  assert.equal(rail.topology, "linear");
});

test("引脚名全是编号时，不武断报「输入不高于输出」", async () => {
  const { runChecks } = await import("../src/core/checks.js");
  const schematic = {
    components: [
      { id: "u1", designator: "U1", deviceName: "AMS1117-5.0", attrs: { Iout: "0.4" }, pins: [pin(1, "1", "5V"), pin(2, "2", "+5V"), pin(3, "3", "GND")] },
      { id: "l4", designator: "L4", value: "600R", pins: [pin(1, "1", "+5V"), pin(2, "2", "VCC")] },
    ],
  };
  const { items } = runChecks(schematic);
  assert.equal(items.some((i) => i.code === "LDO_NEGATIVE_DROP"), false);
  assert.ok(items.some((i) => i.code === "LDO_IO_UNKNOWN"));
});
