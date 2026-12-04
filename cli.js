#!/usr/bin/env node
/**
 * 命令行入口：不打开 EDA 也能体检
 *   node cli.js <示例目录>          # 目录里放 bom.csv / netlist.txt / pins.csv(可选)
 *   node cli.js --bom a.csv --netlist b.txt [--pins p.csv] [--json]
 * 存在 error 级问题时退出码为 1，可直接用于 CI 门禁。
 */
import fs from "node:fs";
import path from "node:path";
import { assembleSchematic } from "./src/core/assemble.js";
import { runChecks } from "./src/core/checks.js";
import { renderReport, headline } from "./src/core/report.js";

const USAGE = `用法:
  node cli.js <目录>                      目录内含 bom.csv、netlist.txt，可选 pins.csv
  node cli.js --bom a.csv --netlist b.txt [--pins p.csv] [--json]`;

function parseArgs(argv) {
  const out = { dir: null, bom: null, netlist: null, pins: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--bom") out.bom = argv[++i];
    else if (a === "--netlist") out.netlist = argv[++i];
    else if (a === "--pins") out.pins = argv[++i];
    else if (a === "--json") out.json = true;
    else if (!a.startsWith("-")) out.dir = a;
  }
  return out;
}

const readIf = (p) => {
  if (!p) return "";
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
};

/** pins.csv: Designator,Pin,Name */
function loadPins(text) {
  const map = new Map();
  const rows = String(text ?? "").split(/\r?\n/).filter((l) => l.trim());
  for (const line of rows.slice(1)) {
    const [d, n, name] = line.split(",").map((s) => (s ?? "").trim());
    if (d && n && name) map.set(`${d}:${n}`, name);
  }
  return map;
}

const args = parseArgs(process.argv.slice(2));
const bomPath = args.bom ?? (args.dir ? path.join(args.dir, "bom.csv") : null);
const netlistPath = args.netlist ?? (args.dir ? path.join(args.dir, "netlist.txt") : null);
const pinsPath = args.pins ?? (args.dir ? path.join(args.dir, "pins.csv") : null);

if (!bomPath || !netlistPath) {
  console.error(USAGE);
  process.exit(2);
}

const bomText = readIf(bomPath);
const netlistText = readIf(netlistPath);
const pinNames = loadPins(readIf(pinsPath));

if (!netlistText.trim()) {
  console.error(`读不到网表：${netlistPath}`);
  process.exit(2);
}

const schematic = assembleSchematic({ bomText, netlistText, pinNames });
const { items, tree } = runChecks(schematic);

if (args.json) {
  console.log(JSON.stringify({ summary: headline(items), items, rails: [...tree.rails.keys()] }, null, 2));
} else {
  console.log(renderReport(items, tree));
}

process.exit(items.some((i) => i.severity === "error") ? 1 : 0);
