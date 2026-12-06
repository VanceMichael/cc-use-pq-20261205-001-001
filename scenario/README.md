# 局部更正情景（pq-20261205-001-001）

本目录保存“一单两件外套 · 局部更正（可修 + 不可修两分支）”的可复现情景产物。

## 运行

```sh
npm run correction
# 等价于：npm run build && node dist/tests/correction-scenario.js
```

驱动通过真实 HTTP 网关（`src/http/gateway.ts`）+ 真实 SQLite（`src/ledger.ts`）逐笔发送命令，
使用与 `tests/harness.ts` 相同的临时数据库、独立密钥与可控时钟；任何断言失败都会以非零码退出。

## 文件

- `out/correction-report.json`：最近一次运行的结构化核对结果，含两个分支的：
  - 种子数据（版型、布卷、m1/m2 量体、q1 报价与全部裁片段/成本）；
  - 每一步命令日志（`steps`）；
  - 终态实时视图（`evidence.production / summary / corrections / interventions / measurements / history`）；
  - 两件各自的材料、处置、工票/试身凭据、下一项工作与顾客价款。
- 中文核对报告：`../docs/局部更正受理核对报告.md`。
- 专项单元/集成测试：`../tests/correction.test.ts`（随 `npm test` 运行，3 个用例）。
- 情景驱动源码：`../tests/correction-scenario.ts`。

## 两分支概要

| 分支 | 补量 arm | 袖用布 Δ | 已裁外套1余量 | 处置 | 顾客认可差价 | 新工期 |
|---|---:|---:|---:|---|---:|---|
| A 可修（主单） | 520→540mm | +20mm（830→850） | 30mm，够用 | g1 `alter`→修整票 `adj-1`→`v-ok` 新验证 pass；g2 `replan` 按 850mm | +25 分 | 2026-12-19 18:00 |
| B 不可修 | 520→580mm | +60mm（830→890） | 30mm，不足 | 错误 `alter` 被 `allowance-insufficient` 拒；g1 `recut`、g2 `replan` | +154 分 | 2026-12-20 18:00 |

两分支均验证：旧到店凭据不能替代新验证（`fitting-visit`/`appointment-stale`）、
冻结期剪件被 `intervention` 挡、静默重报价/整单取消被拒、量体必须从最新版本续链、
兄弟订单 `o-keep` 的预约与工票不受影响。
