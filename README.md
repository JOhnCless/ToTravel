# ToTravel

ToTravel 是一款微信小程序，用于把多人旅行中的行程、地点和照片整理成完整旅行记录。

当前已完成 W7-T01～T14 的源码、文档与本机开发验证：统计、退出／所有权转让、注销、“我的”、缺陷回归、PRD 覆盖核对及 W8–9 验收计划均已落地。完整本机 CI 通过，服务端 216 项、小程序 106 项，合计 322 项测试 0 失败、0 跳过；临时空库已执行 16 个迁移，单旅行 200 标记本机基准已留存。

上述证据不等于外部验收完成：真实 SeaweedFS 注销照片补充验证，微信登录／AppID／视觉交互，iOS／Android 真机，生产调度／云存储／备份恢复，当前 W6／W7 变更的 GitHub 远程 CI，腾讯地图完整探针和 W9 最终验收仍待关闭；既有远程运行 50966993218 只证明当时版本，M3 尚未完成真实端到端演示验收。W8-A～F 与 W9 计划已定稿但均未执行。

## 当前文档

- [PRD v1](docs/01-需求文档/产品需求文档-v1.md)
- [PRD v1 覆盖与范围核对](docs/01-需求文档/PRD-v1覆盖与范围核对.md)
- [v1.1 独立需求池](docs/01-需求文档/v1.1需求池.md)
- [开发总 TODO](docs/03-计划文档/总TODO.md)
- [系统架构 v1](docs/02-设计文档/系统架构-v1.md)
- [数据模型 v1](docs/02-设计文档/数据模型-v1.md)
- [首周设计评审](docs/02-设计文档/首周设计评审.md)
- [API 契约与权限矩阵 v1](docs/02-设计文档/api-contract-v1.md)
- [第 1 周执行清单](docs/03-计划文档/第1周执行清单.md)
- [第 2 周执行清单](docs/03-计划文档/第2周执行清单.md)
- [第 3 周执行清单](docs/03-计划文档/第3周执行清单.md)
- [第 4 周执行清单](docs/03-计划文档/第4周执行清单.md)
- [第 5 周执行清单](docs/03-计划文档/第5周执行清单.md)
- [第 6 周执行清单](docs/03-计划文档/第6周执行清单.md)
- [第 7 周执行清单](docs/03-计划文档/第7周执行清单.md)
- [云测试与生产部署方案](docs/03-计划文档/云测试与生产部署方案.md)
- [第 1 周回顾](docs/03-计划文档/第1周回顾.md)
- [待确认问题](docs/04-问题跟踪/待确认问题.md)
- [风险清单](docs/04-问题跟踪/风险清单.md)
- [首版缺陷清单](docs/04-问题跟踪/缺陷清单.md)
- [服务器盘点](docs/03-计划文档/服务器环境盘点.md)
- [外部服务验证](docs/03-计划文档/外部服务验证.md)
- [技术决策记录](docs/02-设计文档/技术决策记录.md)

## 目录结构

```text
.
├── docs/                 # 产品、技术、计划和决策文档
├── miniprogram/          # 原生微信小程序
└── server/               # Node.js + TypeScript 后端
```

## 本地环境

当前开发机已确认：

- Node.js：24.21.0
- npm：11.12.1
- Git：2.47.1
- PowerShell：7.7.1（`pwsh`）
- 数据库：PostgreSQL 16.16＋PostGIS 3.7

## 常用命令

```bash
# 安装工作区依赖
npm install

# 首次初始化并启动 Windows 本机 PostgreSQL（PowerShell 7）
pwsh -NoProfile -File scripts/local-postgres.ps1 -Action setup

# 后续启动本机数据库
pwsh -NoProfile -File scripts/local-postgres.ps1 -Action start

# 执行 16 个迁移并验证含迁移元数据在内的 18 张表
npm run db:migrate --workspace @totravel/server
npm run db:verify --workspace @totravel/server

# 新建临时空库、执行全部迁移并验证，结束后删除临时库
npm run db:clean:verify --workspace @totravel/server

# 首次创建本机测试库、执行迁移并写入 TEST_DATABASE_URL
npm run db:test:setup --workspace @totravel/server

# 首次初始化并启动 Windows 本机 S3 对象存储（PowerShell 7）
pwsh -NoProfile -File scripts/local-seaweedfs.ps1 -Action setup

# 已完成首次初始化、但当前终端没有 pwsh 时，复用既有配置启动
node scripts/start-local-seaweedfs.mjs

# 验证真实上传、读取、权限、生命周期配置和删除
npm run storage:verify --workspace @totravel/server

# 腾讯地图密钥配置后验证真实地点搜索
npm run location:verify --workspace @totravel/server

# 启动后端开发服务
npm run dev

# 检查 TypeScript 类型
npm run typecheck

# 本地质量检查：格式、Lint、类型、测试、前后端构建
# 数据库集成测试需先配置 TEST_DATABASE_URL；GitHub CI 会自动启动 PostGIS 并迁移空库
npm run ci

# 查看后端健康检查
curl http://localhost:7101/health
```

## 当前技术边界

- 小程序：原生微信小程序＋TypeScript。
- 后端：Node.js＋TypeScript＋Fastify；本地已验证健康检查和统一错误响应。
- 数据库：PostgreSQL；本机 PostgreSQL 16.16＋PostGIS 3.7 已通过迁移验证。
- 图片：独立对象存储；本机 SeaweedFS 4.57 S3 链路已验证，云供应商待确认。
- 地图：默认验证微信地图能力＋腾讯位置服务，真实额度与费用待确认。

## 开发纪律

- 按 `docs/03-计划文档/总TODO.md` 和对应周执行清单的小任务推进，不让 AI 一次性生成完整系统。
- 新需求先进入 v1.1 需求池，不直接进入首版。
- 权限、数据删除恢复、编辑历史和回归测试不得为赶进度而省略。
