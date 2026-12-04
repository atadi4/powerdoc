# 案例 3：上电时序死锁

U1 的 PG 接 U2 的 EN，U2 的 PG 又接 U1 的 EN。

预期：报 `SEQ_DEADLOCK` 硬伤——两路电源互相等待，一个都起不来。

```bash
node cli.js examples/sequencing-deadlock
```
