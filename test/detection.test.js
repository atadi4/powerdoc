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

test("制表符分隔的 BOM 也能解析", async () => {
  const { parseBom } = await import("../src/core/parse/bom.js");
  const tsv = ["Designator\tComment\tFootprint\tPart\tIsat", "L1\t10uH\tIND-TH_L23\tXR6826\t3.0"].join("\n");
  const comps = parseBom(tsv);
  assert.equal(comps.length, 1);
  assert.equal(comps[0].designator, "L1");
  assert.equal(comps[0].value, "10uH");
  assert.equal(comps[0].attrs.Isat, "3.0");
});

test("封装写着 IND-TH 的器件即使位号是 U1 也算电感", () => {
  const toroid = { designator: "U1", footprint: "IND-TH_L23.0-W11.0-XR6826TS151MVL8", pins: [pin(1, "1", "A"), pin(2, "2", "B")] };
  assert.equal(classify(toroid).kind, "inductor");
});

test("PADS 网表的 *PART* 分区不会被当成网络", () => {
  const text = [
    "!PADS-POWERPCB-V9.0-MILS-CP936!",
    "*REMARK* Schematic",
    "*PART* ITEMS",
    "D2 SMA_L4.4-W2.8",
    "U1 IND-TH_L23.0",
    "*NET*",
    "*SIGNAL* +5V",
    "U13.2",
    "C7.1",
  ].join("\n");
  const nets = parseNetlist(text);
  assert.equal(nets.length, 1);
  assert.equal(nets[0].name, "+5V");
  assert.equal(nets[0].pins.length, 2);
});

test("整列拼成一行导出的坏 BOM 不会造出一堆稳压器", async () => {
  const { parseBom } = await import("../src/core/parse/bom.js");
  const garbage = "0Ω,0.1uF,1kΩ,4.7uH,5mΩ,MP2225GJ-Z,INA240A2DR,IR2110STRPBF,STM32F103,150uH";
  const bom = ["Designator\tComment\tFootprint", `U1,U2,U3\t${garbage}\tC0603,C0805`].join("\n");
  const comps = parseBom(bom);
  assert.equal(comps.length, 3);
  for (const c of comps) {
    assert.notEqual(classify(c).kind, "regulator", `${c.designator} 不应被判为稳压器`);
  }
});

test("INA240 电流检测放大器不是稳压器", () => {
  const ina = {
    designator: "U1",
    deviceName: "INA240A2DR",
    pins: [pin(1, "IN+", "A"), pin(2, "IN-", "B"), pin(3, "REF1", "C"), pin(4, "REF2", "C"), pin(5, "OUT", "D"), pin(6, "V+", "5V"), pin(7, "GND", "GND"), pin(8, "NC", "")],
  };
  assert.notEqual(classify(ina).kind, "regulator");
});

test("位号重复会报错，而不是悄悄合并", async () => {
  const { runChecks } = await import("../src/core/checks.js");
  const schematic = {
    components: [
      { id: "c1a", designator: "C1", value: "10uF", pins: [pin(1, "1", "A"), pin(2, "2", "GND")] },
      { id: "c1b", designator: "C1", value: "100nF", pins: [pin(1, "1", "B"), pin(2, "2", "GND")] },
    ],
  };
  const { items } = runChecks(schematic);
  const dup = items.find((i) => i.code === "DESIGNATOR_DUPLICATE");
  assert.ok(dup, "重复位号必须报出来");
  assert.equal(dup.severity, "error");
});
