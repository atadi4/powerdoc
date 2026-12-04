import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv, parseBom } from "../src/core/parse/bom.js";
import { parseNetlist } from "../src/core/parse/netlist.js";
import { assembleSchematic } from "../src/core/assemble.js";
import { buildPowerTree } from "../src/core/power-tree.js";
import { runChecks } from "../src/core/checks.js";

const BOM = `Designator,Comment,Footprint,Quantity,Isat,Fsw
"U1","TPS5430","SOIC-8",1,,500k
"L1","4.7uH","IND-6x6",1,3.0,
"C1,C2","22uF","0805",2,,
"R1","10k","0603",1,,"
"R2","3.3k","0603",1,,"
"U2","MCU","QFN-48",1,,"
`;

const PROTEL = `(
NETLIST netlist
(
12V
U1-1
C1-1
)
(
SW1
U1-2
L1-1
)
(
3V3
L1-2
C2-1
U2-1
U1-4
)
(
FB1
U1-3
R1-2
)
(
GND
C1-2
C2-2
R2-2
U2-2
)
)
`;

const PADS = `*NET* 5V
U1 1
C1 1
*NET* 1V8
U1 2
L1 1
*NET* 1V8_OUT
L1 2
U2 1
`;

test("CSV 解析支持引号、多列", () => {
  const rows = parseCsv('a,"b,c",d\n1,2,3\n');
  assert.deepEqual(rows[0], ["a", "b,c", "d"]);
});

test("BOM 解析：位号展开、自定义属性入 attrs", () => {
  const comps = parseBom(BOM);
  const des = comps.map((c) => c.designator);
  assert.ok(des.includes("C1") && des.includes("C2"), "C1,C2 应展开为两个");
  const l1 = comps.find((c) => c.designator === "L1");
  assert.equal(l1.value, "4.7uH");
  assert.equal(l1.attrs.Isat, "3.0");
  const u1 = comps.find((c) => c.designator === "U1");
  assert.equal(u1.attrs.Fsw, "500k");
});

test("PROTEL 风格网表", () => {
  const nets = parseNetlist(PROTEL);
  const sw = nets.find((n) => n.name === "SW1");
  assert.ok(sw);
  assert.deepEqual(sw.pins.map((p) => `${p.designator}-${p.pin}`).sort(), ["L1-1", "U1-2"]);
  assert.equal(nets.find((n) => n.name === "3V3").pins.length, 4);
});

test("PADS 风格网表", () => {
  const nets = parseNetlist(PADS);
  assert.equal(nets.length, 3);
  assert.equal(nets[1].name, "1V8");
  assert.deepEqual(nets[1].pins.map((p) => `${p.designator}-${p.pin}`).sort(), ["L1-1", "U1-2"]);
});

test("只有网表没有引脚名时，仍能靠型号推测出电源树", () => {
  const s = assembleSchematic({ bomText: BOM, netlistText: PROTEL });
  const u1 = s.components.find((c) => c.designator === "U1");
  assert.ok(u1.pins.length >= 3);
  const tree = buildPowerTree(s);
  assert.equal(tree.rails.size, 1, "应识别出 3V3 一条轨道");
  assert.equal(tree.rails.get("3V3").inductor.designator, "L1");
});

test("完整链路：网表 + BOM 也能出体检结论", () => {
  const s = assembleSchematic({ bomText: BOM, netlistText: PROTEL });
  const { items } = runChecks(s);
  assert.ok(items.length > 0);
  assert.ok(items.some((i) => i.code === "RIPPLE_NO_DATA" || i.code === "RIPPLE_CALC"));
});
