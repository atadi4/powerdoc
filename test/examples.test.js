import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { assembleSchematic } from "../src/core/assemble.js";
import { runChecks } from "../src/core/checks.js";

const readIf = (p) => {
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
};

function loadPins(text) {
  const map = new Map();
  for (const line of String(text).split(/\r?\n/).filter((l) => l.trim()).slice(1)) {
    const [d, n, name] = line.split(",").map((s) => (s ?? "").trim());
    if (d && n && name) map.set(`${d}:${n}`, name);
  }
  return map;
}

function runExample(name) {
  const dir = path.join("examples", name);
  const schematic = assembleSchematic({
    bomText: readIf(path.join(dir, "bom.csv")),
    netlistText: readIf(path.join(dir, "netlist.txt")),
    pinNames: loadPins(readIf(path.join(dir, "pins.csv"))),
  });
  return runChecks(schematic);
}

const CASES = [
  { name: "buck-12v-to-3v3", must: [], mustNot: ["INDUCTOR_SAT", "LDO_OVERHEAT"], rails: ["3V3"] },
  { name: "inductor-saturates", must: ["INDUCTOR_SAT"], mustNot: [], rails: ["3V3"] },
  { name: "sequencing-deadlock", must: ["SEQ_DEADLOCK"], mustNot: [], rails: ["3V3", "1V8"] },
  { name: "ldo-overheat", must: ["LDO_OVERHEAT"], mustNot: [], rails: ["3V3"] },
];

for (const c of CASES) {
  test(`示例 ${c.name}`, () => {
    const { items, tree } = runExample(c.name);
    const codes = items.map((i) => i.code);
    for (const code of c.must) assert.ok(codes.includes(code), `${c.name} 应出现 ${code}`);
    for (const code of c.mustNot) assert.ok(!codes.includes(code), `${c.name} 不应出现 ${code}`);
    assert.deepEqual([...tree.rails.keys()].sort(), c.rails.slice().sort());
  });
}
