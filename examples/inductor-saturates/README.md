# 案例 2：电感饱和

与案例 1 相同，只把饱和电流从 5A 换成 2A。

预期：报 `INDUCTOR_SAT` 硬伤——峰值 2.51A 已超过额定 2A。

```bash
node cli.js examples/inductor-saturates
```
