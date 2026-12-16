# 海日化工 ERP · 一期可运行版

React + TypeScript + Ant Design + Zustand，NestJS API，PostgreSQL，RustFS 私有附件。当前数据均为明确标识的演示或回归数据。

## 本机入口

| 服务               | 演示环境                         | 独立回归环境                     |
| ------------------ | -------------------------------- | -------------------------------- |
| 中文后台           | http://127.0.0.1:5178            | 回归通过 API 执行                |
| API 健康检查       | http://127.0.0.1:3188/api/health | http://127.0.0.1:3198/api/health |
| PostgreSQL         | 127.0.0.1:55438                  | 127.0.0.1:55439                  |
| RustFS S3 / 控制台 | 59088 / 59089                    | 59188 / 59189                    |
| Compose 项目       | hairi_erp_local                  | hairi_erp_test                   |

管理员用户名 `admin`。密码由初始化脚本安全生成，仅保存在本项目 `.env` 的 `SEED_ADMIN_PASSWORD`；使用编辑器查看该文件，未写入源码或日志。可在第一次执行种子前自行设置至少 12 个字符的密码。种子重复执行不会重置已有管理员密码。

## 启动

需要 Node.js 22.12+（本机使用 24.23.0）、npm 与 Docker Compose。

```sh
cd hairi_erp
npm ci
npm run env:init                 # 仅首次；已有 .env 不会覆盖
docker compose up -d --wait
npm run migrate
npm run seed                    # 仅演示：需 .env 中 DEMO_SEED=true
npm run build
npm run start -w apps/api        # 终端一
```

另开终端：

```sh
cd hairi_erp
npm run dev:web                 # 终端二，127.0.0.1:5178
```

开发 API 可改用 `npm run dev:api`。修改 API 后若本机文件监听未触发重启，停止并重新运行，或重新构建后使用 `start`。前端通过 Vite 代理 `/api`，库存、权限和金额全部来自服务器。

仅首次初始化会创建演示档案，不会直接插入库存或统计数字。若需要完整业务演示数据，在 API 已启动后执行 `npm run demo:flow`：该命令通过真实 API 追加独立批次、演示客户、车间和验收流水，包含故意触发超卖的失败草稿，可能重复追加不同批次；不要对正式业务数据执行。

## 演示流程

1. 原料入库：选择供应单位、仓库，填批次、规格、毛皮净重与原料单价。可切换元/kg、元/吨。保存草稿或保存并过账；列表只提供查看、按权限修改。列表展示业务日期、原料、采购订单、内外批次、规格、品种、等级、毛皮净重 kg、数量、各明细原始单价单位和供应单位；多明细按顺序摘要，表格内横向滚动、右侧操作固定。查看仅列出录入字段；未引用且货款未确认的已过账单可安全更正库存和采购参考金额，已有依赖时仅允许更正作业信息。
2. 车间领料：选择库存批次、车间和领料员，过账扣减原料。历史生产入库的原领料来源及关联用量继续保留，并沿用领料可退额度保护。
3. 入库登记：逐笔查看生产入库和退货入库的本次件重，按业务日期筛选。生产入库一批次一张新单，手工填写货品名称（无需预建档案）、规格、批次、重量、件数、实际入库时间及车间/仓库；表单内可搜索多选原料档案，保存原料 ID，不要求领料单、不扣原料库存、不占领料可退额度，不涉及客户或销售财务。退货入库可选关联发货单，带入明细后按实收情况修改，以本次入库批次单独登记库存。历史期初和多批次单据保留追溯。
4. 出库登记：逐笔查看普通/组合出库及客户退货，展示本次交易量、客户、销售员和物流核验状态，组合单保持一笔。顶部「出库」统一使用真实库存选择，既可单批，也可多批组合；「客户退货」直接进入原发货关联退回表单。库存查看的真实批次行仍可发起出库。逐行输入件数、净重和元/kg 单价，客户联系人自动带出，筒管押金单列；筒管首行固定显示，留空可不登记筒管，勾选「免押金」仍保留规格和数量、有效单价及合计保存为 0。具体出库记录的行内「发货」可补充物流费用、运费结算方式（现结、到付）及物流核验信息，查看详情以待发货/已发货表示有效出库状态。库存查看是唯一成品批次/仓库结存汇总入口，支持截止日和追溯，实际出库先重新核对当前库存。
5. 财务：有效销售出库和采购入库无需人工财务确认；从业务行的「登记回款 / 登记付款」微弹窗录入本次金额、真实日期/方式，服务端原子登记并更新余额。回款说明选填，不展示回款来源；采购仍可选择已有未分配款。没有右上全局收付款登记；独立「回款」大窗口只查看逐次记录、维护历史和专项更正。原流水、退货、库存及筒管护栏保持；详见 [逐笔收付与微弹窗验收](docs/财务逐笔收付与微弹窗验收.md)。
6. 筒管：发货自动登记发出；按原发出行归还，数量不得超过余额，应退参考额使用原押金价。
7. 办公物料：入库、领取、关联原领用退回，库存与生产库存分开。
8. 看板可按业务日期、车间和仓库查看出入库、净发货及车间计划与实际产量。每日生产计划在首页车间产量中维护。
9. 字典管理用于维护客户、供应单位、收货单位、物流、车间、销售员、仓库、原料、货品、筒管规格和结算方式。原料、货品和筒管支持按规格型号搜索。新增时自动生成编码，停用后不再供新增业务选择。办公物料在「办公物料」中建档和补库存。
10. 物流管理和销售管理可按物流单位或销售员、出库日期查看并导出发货明细。物流按单合计运费并区分现结和到付，销售净额按货款扣除客户退货冲减，不含运费和筒管押金。

## 业务约束

- 制单后过账。原料入库采用带引用与财务保护的专用修改，保留原单与前后审计；其他模块仍为草稿编辑/作废、已过账由授权人员输入原因及业务日期后冲销并重开。下游退回、用料、核销和筒管归还会阻止不安全冲销。
- PostgreSQL 事务、批次行锁、稳定请求键、唯一约束和最多两次死锁/序列化重试；重复批次逐行累计扣减，任意行失败整单回滚。数量和重量分别校验。已有较晚批次流水时拒绝倒序过账。
- 服务端 Decimal 计算，重量 3 位、单价 4 位、金额四舍五入到分。新出库按净重 kg × 元/kg 单价逐行四舍五入到分后合计。历史按件单据及其退货、对账沿用原计价单位。原料保存原始报价单位和折合元/kg 单价。
- 当前税率未确认，不自动添加税额；税价标志只描述原始报价。所有正式货款需要财务确认。筒管应收/应退参考额不等于已收/已退押金。
- 后端会话校验角色权限、往来方/仓库/车间范围及价格字段。修改用户授权、停用或重置密码即撤销其会话。空范围表示无对应数据权限，`null` 表示全部。
- 日期筛选包含起止日，库存为截至结束日余额。界面以北京时间显示。默认单公司、人民币、kg。

## 回归与备份

```sh
node scripts/init-env.mjs --test         # 仅首次生成 .env.test，独立随机密钥
docker compose --env-file .env.test up -d --wait
ERP_ENV_FILE=.env.test npm run migrate
ERP_ENV_FILE=.env.test npm run seed
ERP_ENV_FILE=.env.test npm run start -w apps/api   # 单独终端
npm test
npx --no-install tsx scripts/navigation-regression.ts
npx --no-install tsx scripts/dictionary-regression.ts # 仅 .env.test/3198，四类 CRUD、引用与权限保护
npx --no-install tsx scripts/dashboard-regression.ts # 仅 .env.test/3198，图表聚合、日期/范围权限与冲销
npx --no-install tsx scripts/raw-in-regression.ts # 仅 .env.test/3198，原料更正、事务回滚、并发、权限与审计
npx --no-install tsx scripts/production-name-regression.ts # 仅 .env.test/3198，手填货品名、稳定身份、并发与回滚
npx --no-install tsx scripts/production-regression.ts # 仅 .env.test/3198，单批次、直接原料关联与历史兼容
npm run test:warehouse # 仅 .env.test/3198，逐笔仓储记录与库存汇总分离、原子保存、更正/撤销、发货核验、并发与依赖保护
npm run typecheck
npm run build
npm audit
ERP_ENV_FILE=.env.test npm run backup -- --verify
```

`npm test` 默认只连接 `.env.test` 的 API，不连接其他项目数据库。生成 `var/regression-report.json`；备份恢复结果写入 `var/backup-verification.json`。`backup --verify` 会在所选项目 PostgreSQL 容器内新建唯一临时数据库，恢复并比对关键表记录数，最后仅删除该临时数据库。

PostgreSQL 备份**不包含 RustFS 对象内容**。附件实测范围为私有桶、签名上传、大小/类型确认、签名下载、内容一致及匿名拒绝，尚未完成对象存储灾难恢复演练。`docker compose down` 仅停止本项目服务，命名数据卷保留；不要使用 `down -v` 清理业务数据。

## 目录与隔离

`apps/web/src` 为业务页面，`apps/api/src` 为鉴权、字典、单据、库存、财务、筒管、看板、附件和系统模块；原料、成品、办公物料共享带类型分支的单据/流水引擎。`apps/api/migrations` 为带校验和的版本迁移，`scripts` 为初始化、演示验收与备份工具。

依赖用 `package-lock.json` 锁定，PostgreSQL 与 RustFS 镜像以 digest 锁定。Compose 仅管理本项目 PostgreSQL/RustFS，本机 API/前端端口和两套命名数据卷与已有项目隔离。`.env*`、`var`、构建产物不入版本控制；没有初始化 Git 或操作其他项目服务。

实现时核对的官方资料：[NestJS 迁移与运行要求](https://docs.nestjs.com/migration-guide)、[Ant Design](https://ant.design/docs/react/introduce)、[Ant Design Charts](https://ant-design-charts.antgroup.com/en/manual/introduction)（统计图按需加载，`@ant-design/plots` 锁定 2.6.8）、[PostgreSQL 行锁](https://www.postgresql.org/docs/18/explicit-locking.html)、[RustFS Docker 配置](https://docs.rustfs.com/en/installation/container/docker)。


## 仿真业务与部署

在基础档案初始化且本机 API 启动后，使用 `node --env-file=.env scripts/simulate.mjs`。仅供演示库，要求 `DEMO_SEED=true`。脚本按农历 2026 年登记 20 批原料、27 批成品及配套业务，生成的单据备注含“仿真·纺丝业务2026”。每笔使用固定请求标识。

推送 main 后，GitHub Actions 执行工作台测试、`npm run build`、API 镜像构建及仿真业务检查。通过后将镜像按提交 SHA 推至 GHCR，同时提供带 SHA256 校验的 API 镜像和前端静态包。生产前端使用 `/hairi_erp/`，开发时仍使用根路径。

服务器使用 `deploy/compose.yaml`，在同目录的私有 .env 中设置 API_IMAGE、POSTGRES_PASSWORD、RUSTFS_ACCESS_KEY、RUSTFS_SECRET_KEY、SEED_ADMIN_PASSWORD。请使用独立的随机十六进制密钥，限制文件权限为 600。
先启动 postgres、rustfs，再运行 `docker compose run --rm api node dist/migrate.js`。首次部署演示库时运行 `docker compose run --rm -e DEMO_SEED=true api node dist/seed.js`，然后运行 `docker compose up -d --wait`。如需仿真流水，执行 `docker compose exec -T -e DEMO_SEED=true api node --input-type=module < scripts/simulate.mjs`。
前端包解压到 `/opt/hairi_erp/web/hairi_erp/`，在站点的 HTTPS server 中包含 `deploy/hairi_erp.conf`，检查 Nginx 配置后再重载。后续更新保留数据卷，只执行迁移和版本更新。
