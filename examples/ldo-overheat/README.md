# 案例 4：12V 直接喂 AMS1117

预期：报 `LDO_OVERHEAT` 硬伤——压差 8.7V、0.5A，耗散 4.35W，
SOT-223 估算结温约 295°C。这是最常见的炸板方式之一。

```bash
node cli.js examples/ldo-overheat
```
