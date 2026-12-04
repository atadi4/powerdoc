// 演示：不接 EDA，直接用一份「电源树 IR」跑体检，验证报告形态
import { runChecks } from "./src/core/checks.js";
import { renderReport } from "./src/core/report.js";

const pin = (number, name, net) => ({ number, name, net });

const schematic = {
  components: [
    { id: "u1", designator: "U1", deviceName: "TPS5430",
      attrs: { Vin: "12", Vout: "3.3", Iout: "2", IoutMax: "3", Fsw: "500k" },
      pins: [pin(1, "VIN", "12V"), pin(2, "SW", "SW1"), pin(3, "FB", "FB1"), pin(4, "EN", "12V"), pin(5, "GND", "GND")] },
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

const { items, tree } = runChecks(schematic);
console.log(renderReport(items, tree));
