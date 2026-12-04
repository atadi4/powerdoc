# 可运行测试案例

每个目录都包含 `bom.csv`、`netlist.txt`，部分含 `pins.csv`（引脚名）。
不需要打开 EDA，一条命令就能跑：

```bash
node cli.js examples/buck-12v-to-3v3
```

| 案例 | 电路 | 预期结论 |
|---|---|---|
| `buck-12v-to-3v3` | 健康的 12V→3.3V 同步降压 | 无硬伤 |
| `inductor-saturates` | 同上，饱和电流只有 2A | `INDUCTOR_SAT` 硬伤 |
| `sequencing-deadlock` | 两路电源 PG→EN 互相等待 | `SEQ_DEADLOCK` 硬伤 |
| `ldo-overheat` | 12V 直接喂 AMS1117-3.3 | `LDO_OVERHEAT` 硬伤 |

存在硬伤时 `cli.js` 退出码为 1，可直接当 CI 门禁用。
`test/examples.test.js` 会对这四个案例逐一断言。
