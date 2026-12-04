import test from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "../src/core/checks.js";
import { headline } from "../src/core/report.js";

const pin = (number, name, net) => ({ number, name, net });

/** 12V 直接喂 AMS1117 的经典炸板电路 */
function ldoSchematic({ withCurrent = true } = {}) {
  return {
    components: [
      {
        id: "u1",
        designator: "U1",
        deviceName: "AMS1117-3.3",
        footprint: "SOT-223",
        attrs: withCurrent ? { Iout: "0.5" } : {},
        pins: [pin(1, "GND", "GND"), pin(2, "VOUT", "3V3"), pin(3, "VIN", "12V")],
      },
      { id: "c1", designator: "C1", value: "10uF", pins: [pin(1, "1", "3V3"), pin(2, "2", "GND")] },
      { id: "u2", designator: "U2", deviceName: "MCU", pins: [pin(1, "VDD", "3V3"), pin(2, "GND", "GND")] },
    ],
  };
}

test("LDO 从 12V 降到 3.3V 会被判过热", () => {
  const { items } = runChecks(ldoSchematic());
  const heat = items.find((i) => i.code === "LDO_OVERHEAT");
  assert.ok(heat, "4.35W × 62°C/W 应当触发过热");
  assert.equal(heat.severity, "error");
  assert.match(heat.title, /会过热/);
  // 25 + 4.35*62 ≈ 295
  assert.match(heat.title, /29\d°C/);
});

test("LDO 缺电流时不猜，而是要求补数据", () => {
  const { items } = runChecks(ldoSchematic({ withCurrent: false }));
  const unknown = items.find((i) => i.code === "LDO_NO_DATA");
  assert.ok(unknown);
  assert.ok(unknown.requests.some((r) => r.attr === "Iout"));
  assert.equal(items.some((i) => i.code === "LDO_OVERHEAT"), false);
});

test("没识别到电源时不能说“看起来没问题”", () => {
  const schematic = {
    components: [
      { id: "r1", designator: "R1", value: "10k", pins: [pin(1, "1", "A"), pin(2, "2", "B")] },
    ],
  };
  const { items } = runChecks(schematic);
  assert.ok(items.some((i) => i.code === "NO_RAIL"));
  assert.doesNotMatch(headline(items), /看起来没问题/);
});

test("什么都没读到时直接报错", () => {
  const { items } = runChecks({ components: [] });
  assert.ok(items.some((i) => i.code === "NOTHING_READ" && i.severity === "error"));
});
