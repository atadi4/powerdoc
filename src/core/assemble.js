/**
 * 组装
 * 把来自不同来源的数据拼成一张原理图 IR：
 *   - BOM  ：位号、型号、封装、自定义属性（Isat / ILoad / Fsw ...）
 *   - 网表 ：谁和谁连在一起
 *   - 引脚名（可选）：从 EDA 的元件 API 补充 VIN/SW/FB/EN/PG 这些关键信息
 * 引脚名缺失时降级为"按器件型号猜"，功能不完整但不会崩。
 */
import { parseBom } from "./parse/bom.js";
import { parseNetlist } from "./parse/netlist.js";

/** pinNames: Map<"U1:3", "VIN"> */
export function assembleSchematic({ bomText = "", netlistText = "", pinNames } = {}) {
  const components = parseBom(bomText);
  const byDes = new Map(components.map((c) => [c.designator, c]));
  const nets = parseNetlist(netlistText);

  for (const net of nets) {
    for (const p of net.pins) {
      if (!byDes.has(p.designator)) {
        const stub = { id: p.designator, designator: p.designator, attrs: {}, pins: [] };
        components.push(stub);
        byDes.set(p.designator, stub);
      }
      const comp = byDes.get(p.designator);
      comp.pins.push({
        number: p.pin,
        name: pinNames?.get(`${p.designator}:${p.pin}`) ?? "",
        net: net.net ?? net.name,
      });
    }
  }

  return { components, nets };
}
