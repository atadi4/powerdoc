/**
 * 网表解析
 * 不同 EDA 导出的网表格式差异很大（PROTEL / PADS / 各类自定义），
 * 所以这里不绑定某一种格式，而是按「引脚记号」逐行识别，尽量兼容。
 * 产出：每个网络上挂了哪些「位号-引脚号」。
 */

const PIN_SEP = /^([A-Za-z_][\w$.-]*?)\s*[-–.]\s*([A-Za-z0-9]+)$/;
const PIN_SPACE = /^([A-Za-z_][\w$.-]*?)\s+([A-Za-z0-9]+)$/;
const HEADER = /^(netlist|protel|pads|designator|component|reference|pin\s*name|net\s*name)\b/i;

export function parseNetlist(text) {
  const lines = String(text ?? "").split(/\r?\n/).map((l) => l.trim());
  const nets = [];
  let cur = null;
  const startNet = (name) => {
    cur = { name: String(name).trim().replace(/^["']|["']$/g, ""), pins: [] };
    nets.push(cur);
    return cur;
  };

  let skipping = false;

  for (const raw of lines) {
    let line = raw.replace(/[,;]$/, "").trim();
    if (!line) continue;
    if (/^[(){}[\]]+$/.test(line)) continue;
    if (HEADER.test(line)) continue;
    if (line.startsWith("!")) continue; // PADS 文件头

    // PADS 的 *PART* / *REMARK* 是分区，里面的行不是连接关系
    if (/^\*\s*(PART|REMARK|ROUTE|LAYER|VIA|DEVICE)\b/i.test(line)) { skipping = true; continue; }
    if (/^\*\s*(NET|SIGNAL)\s*\*/i.test(line)) skipping = false;
    if (skipping) continue;

    // 显式网络标记：*NET* VCC / NET=VCC / NET VCC
    let m = line.match(/^\*\s*(?:NET|SIGNAL)\s*\*\s*(.+)$/i) || line.match(/^NET\s*[=:]\s*(.+)$/i) || line.match(/^NET\s+(.+)$/i);
    if (m) { startNet(m[1]); continue; }

    // 一行多个 U1-1 R2-3 形式
    const tokens = line.split(/\s+/);
    const pins = [];
    let allPins = true;
    for (const t of tokens) {
      const mm = t.match(PIN_SEP);
      if (!mm) { allPins = false; break; }
      pins.push({ designator: mm[1], pin: mm[2] });
    }
    if (allPins && pins.length) {
      (cur ?? startNet(`NET_${nets.length + 1}`)).pins.push(...pins);
      continue;
    }

    // PADS 风格：U1 1
    if (tokens.length === 2) {
      const mm = line.match(PIN_SPACE);
      if (mm && /^[A-Za-z]/.test(mm[1])) {
        (cur ?? startNet(`NET_${nets.length + 1}`)).pins.push({ designator: mm[1], pin: mm[2] });
        continue;
      }
    }

    // 其余视为网络名
    startNet(line);
  }

  return nets.filter((n) => n.pins.length > 0);
}
