# ToTravel API 契约与权限矩阵 v1

- 版本：v1.0
- 状态：内部契约已评审；本机对象存储验证已通过，腾讯地图仍待 W1-5 真实验证
- 基础路径：本地开发默认 `http://localhost:7101`
- 数据格式：JSON；请求与响应中的 ID 均为字符串

## 1. 通用约定

### 1.1 鉴权与请求头

```text
Authorization: Bearer <access_token>
X-Request-Id: <客户端可选请求 ID>
Idempotency-Key: <端点要求的幂等键>
```

- access token 有效期 2 小时；refresh token 有效期 30 天。
- 刷新时旋转 refresh token；旧 token 重用时撤销整个会话。
- 服务端生成或透传请求 ID，日志、错误和审计使用同一 ID。
- 创建打卡、申请照片上传地址和确认照片上传必须携带 `Idempotency-Key`；其他创建类请求按对应端点约定执行。图片二进制向预签名地址发送 PUT 时不携带 Bearer，鉴权由短时、单对象上传签名承担。

### 1.2 响应结构

成功响应直接返回资源或 `{ "data": ... }`；列表统一：

```json
{
  "data": [],
  "page": { "nextCursor": null, "hasMore": false }
}
```

错误统一：

```json
{
  "error": {
    "code": "INVALID_REQUEST",
    "message": "请求参数不正确",
    "requestId": "req_xxx"
  }
}
```

| HTTP | code                                    | 使用场景                                              |
| ---- | --------------------------------------- | ----------------------------------------------------- |
| 400  | `INVALID_REQUEST`                       | JSON、字段、日期、时区或分页参数不合法                |
| 401  | `UNAUTHORIZED`／`SESSION_EXPIRED`       | 未登录、凭据无效或过期                                |
| 403  | `FORBIDDEN`／`NOT_TRIP_MEMBER`          | 非成员或角色不足                                      |
| 403  | `ACCOUNT_CANCELLED`                     | 账号已注销；客户端清除本机会话，普通权限 403 不清会话 |
| 404  | `NOT_FOUND`                             | 不存在、不可见或已彻底删除；避免泄露私有资源是否存在  |
| 409  | `VERSION_CONFLICT`                      | 乐观锁冲突，响应附 `current` 最新对象                 |
| 409  | `IDEMPOTENCY_KEY_REUSED`                | 同一用户和端点将同一幂等键用于不同请求内容            |
| 409  | `TRIP_MEMBER_LIMIT`                     | 旅行已达到 6 人                                       |
| 409  | `INVITATION_EXPIRED`／`INVITATION_USED` | 邀请不可用                                            |
| 409  | `ALREADY_MEMBER`                        | 用户已是有效成员                                      |
| 409  | `OWNER_TRANSFER_REQUIRED`               | 所有者退出或注销前尚未转让                            |
| 409  | `INVALID_OWNER_TRANSFER_TARGET`         | 目标不是同旅行有效且账号活跃的普通成员                |
| 409  | `USER_NOT_ACTIVE`                       | 审批时申请者账号已不是活跃状态                        |
| 429  | `RATE_LIMITED`                          | 登录、邀请、搜索触发限流                              |
| 500  | `INTERNAL_ERROR`                        | 未预期服务器错误                                      |
| 503  | `DEPENDENCY_UNAVAILABLE`                | 数据库、地图或对象存储暂不可用                        |

实现约束：同一错误语义只能使用一个 HTTP 状态；邀请过期首版采用 `409`，不采用 410。

### 1.3 分页、时间与幂等

- 游标分页：`cursor` 可选，`limit` 默认 20、范围 1–50。
- 日期：`YYYY-MM-DD`；本地时间：`HH:mm`；标准时间：ISO 8601。
- 时区：IANA 名称，如 `Asia/Shanghai`；`occurred_at` 由服务端计算。
- 创建打卡、申请照片上传地址和确认照片上传必须携带 `Idempotency-Key`；相同用户、端点和键重复请求返回第一次结果，同键不同请求内容返回 `409 IDEMPOTENCY_KEY_REUSED`；首次失败不保留幂等记录，可安全重试。

## 2. 权限矩阵

| 操作                                     |           游客／非成员 |             成员 |           所有者 |
| ---------------------------------------- | ---------------------: | ---------------: | ---------------: |
| 登录、刷新、退出会话、查看本人资料       |                 按端点 |             允许 |             允许 |
| 查看旅行、行程、打卡、地图、时间线、统计 |                   拒绝 |             允许 |             允许 |
| 创建、修改、删除活动与打卡               |                   拒绝 |             允许 |             允许 |
| 查看编辑历史                             |                   拒绝 |             允许 |             允许 |
| 创建／审批／撤销邀请                     |                   拒绝 |             拒绝 |             允许 |
| 申请邀请                                 | 允许申请，不可读取旅行 | 已是成员返回冲突 | 已是成员返回冲突 |
| 移除成员、转让所有权                     |                   拒绝 |             拒绝 |             允许 |
| 退出旅行                                 |                   拒绝 |             允许 |       必须先转让 |
| 归档、删除、恢复旅行                     |                   拒绝 |             拒绝 |             允许 |
| 查看回收站、恢复活动／打卡               |                   拒绝 |             拒绝 |             允许 |
| 修改本人资料、注销本人账号               |                   拒绝 |             允许 |   须先处理所有权 |

所有权限在服务端接口层校验，前端隐藏入口不作为安全措施。

## 3. 鉴权与本人

| 方法与路径                 | 请求                                | 成功响应                                                          |
| -------------------------- | ----------------------------------- | ----------------------------------------------------------------- |
| `POST /auth/login`         | `{ code, nickname?, avatarUrl? }`   | `{ user, accessToken, refreshToken, expiresIn: 7200 }`            |
| `POST /auth/refresh`       | `{ refreshToken }`                  | 新 access／refresh token 与 `expiresIn`                           |
| `POST /auth/logout`        | 鉴权                                | `204`                                                             |
| `GET /me`                  | 鉴权                                | `User`                                                            |
| `PATCH /me`                | `{ nickname?, avatarUrl? }`         | `User`                                                            |
| `GET /me/cancel/preflight` | 鉴权，无查询参数                    | `{ canCancel, ownedTrips }`；只读，不写审计或业务数据             |
| `POST /me/cancel`          | 严格 `{ confirmation: "注销账号" }` | `204`；执行时复核所有权，不满足返回 `409 OWNER_TRANSFER_REQUIRED` |

`User`：`id, nickname, avatarUrl, status, createdAt, updatedAt`。密码、微信 `session_key`、openid 和 token 哈希永不出现在响应中。

注销预检的 `ownedTrips[]` 仅包含当前鉴权用户在所有未删除旅行中担任有效 `owner` 的记录，字段为 `tripId, name, activeMemberCount, requiredAction`；有效成员数大于 1 时动作为 `transfer`，仅本人时为 `delete`。已删除和已到期旅行不进入预检，仍按回收站／恢复／W6 到期清理边界处理。重复预检不得改变任何数据。确认请求只从 Bearer 会话获取用户，额外 `userId` 或其他字段一律 400。

注销事务锁定本人，再按旅行 ID 顺序锁定相关旅行并重新检查所有权。本人创建的全部未删除草稿／正式打卡及本轮未删除关联照片设置同一删除时间和 30 天 `purge_after`，由 W6 清理任务先删对象后删数据库；注销请求不直接调用对象存储。共同旅行、活动、他人打卡／照片、行程日、同伴关系和仍被引用的共享地点保留。本人所有有效 membership 停用、待审批申请撤销、全部会话族撤销，用户行保留但昵称改为“已注销用户”、头像清空；全部 `actor_display` 匿名化并保留白名单删除、成员／申请变化和账号注销事件。旧 access／refresh／幂等键及同微信再次登录均拒绝。资料正常更新不回写历史快照。

## 4. 旅行

`Trip`：`id, name, destinationName, startDate, endDate, status, archivedAt, createdBy, version, createdAt, updatedAt`。`createdBy` 仅是历史创建者，所有权转让不改写它，也不得用它推断当前 owner；当前角色只以有效 `memberships.role` 为准。

| 方法与路径                                                      | 请求                                                         | 成功响应／规则                                         |
| --------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------ |
| `GET /trips?section=active\|completed\|archived&cursor=&limit=` | 鉴权                                                         | 当前用户参与的旅行；按状态和开始日期排序               |
| `POST /trips`                                                   | `{ name, destinationName, startDate, endDate }`              | `201 Trip`；同事务创建所有者成员关系和全部 `trip_days` |
| `GET /trips/:tripId`                                            | 成员                                                         | `Trip`                                                 |
| `PATCH /trips/:tripId`                                          | `{ name?, destinationName?, startDate?, endDate?, version }` | 所有者或成员可编辑基础信息；归档／删除仍仅所有者       |
| `POST /trips/:tripId/archive`                                   | `{ archived: boolean, version }`                             | 所有者；返回 `Trip`                                    |
| `DELETE /trips/:tripId`                                         | `{ version }`                                                | 所有者；软删除并设置 30 天清理时间                     |
| `POST /trips/:tripId/restore`                                   | 无请求体                                                     | 所有者；恢复旅行及级联内容                             |

日期必填且 `endDate >= startDate`；日期缩短时响应增加 `outOfRangeDays`，不得静默删除活动。

## 5. 行程与活动

`Activity`：`id, tripId, tripDayId, title, note, placeId, startTime, endTime, sortOrder, outOfRange, version, createdBy, updatedBy, createdAt, updatedAt`。

| 方法与路径                               | 请求                                                          | 成功响应／规则                        |
| ---------------------------------------- | ------------------------------------------------------------- | ------------------------------------- |
| `GET /trips/:tripId/days`                | 成员                                                          | 日期列表，包含各自活动和 `outOfRange` |
| `POST /trips/:tripId/activities`         | `{ tripDayId, title, note?, placeId?, startTime?, endTime? }` | 成员；`201 Activity`                  |
| `PATCH /activities/:activityId`          | 可编辑字段＋`version`                                         | 成员；冲突返回 409                    |
| `DELETE /activities/:activityId`         | `{ version }`                                                 | 成员；进入回收站                      |
| `POST /trips/:tripId/activities/reorder` | `{ tripDayId, activityIds: string[] }`                        | 成员；原子更新当日完整顺序            |

名称去空格后必填；结束时间早于开始时间时返回 400，不隐式解释为跨天。

## 6. 地点

`Place`：`id, tripId, source, sourcePlaceId, name, address, city, province, coordinateSystem, latitude, longitude, createdAt`。响应中的 `coordinateSystem` 固定为 `WGS84`；来源坐标系和来源坐标只在服务端安全摘要中保留。

| 方法与路径                                           | 请求                                                                                                          | 成功响应／规则                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `GET /places/search?tripId=&q=&city=&cursor=&limit=` | 当前 `tripId` 的有效成员；`limit` 默认 10、范围 1–20                                                          | 搜索候选地点；不自动写入地点库                     |
| `POST /places`                                       | `{ tripId, source, sourcePlaceId?, name, address?, city?, province?, coordinateSystem, latitude, longitude }` | 确认搜索地点或创建手动地点；服务端转换并保存 WGS84 |

定位授权不是搜索和手动选点的前置条件；境外地点允许手动记录，不保证搜索完整。`source` 首版仅 `tencent/manual`，腾讯地点必须有 `sourcePlaceId`，手动地点不得携带外部 ID；同一旅行内按 `source + sourcePlaceId` 幂等去重，其他旅行的地点 ID 不可引用。

## 7. 打卡与照片

`Checkin`：`id, tripId, tripDayId, activityId, type, status, title, note, rating, placeId, occurredOn, occurredTimeLocal, occurredTimezone, occurredAt, photos, companions, version, createdBy, updatedBy, createdAt, updatedAt`。`status` 仅 `draft/published`，草稿不进入正式列表、地图或统计。`photos[]` 包含 `id, mimeType, sizeBytes, width, height, sortOrder, status`，未删除的 `uploaded` 照片可带短时 `url`。

| 方法与路径                                    | 请求                                                                                   | 成功响应／规则                                        |
| --------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `GET /trips/:tripId/checkins?cursor=&limit=`  | 成员                                                                                   | 按 `occurredAt, id` 倒序分页                          |
| `POST /trips/:tripId/checkins`                | 核心字段＋`companionMembershipIds`；必须携带 `Idempotency-Key`                         | 成员；`201 draft Checkin`；重复请求复用首次结果       |
| `GET /checkins/:checkinId`                    | 成员                                                                                   | `Checkin`；为已上传照片生成短时下载 URL               |
| `PATCH /checkins/:checkinId`                  | 可编辑字段＋`version`                                                                  | 成员；照片和同伴变化写历史；版本冲突返回 409          |
| `DELETE /checkins/:checkinId`                 | `{ version }`                                                                          | 成员；`204`；软删除并设置 30 天清理时间               |
| `POST /checkins/:checkinId/photos/upload-url` | `{ files: [{ fileName, mimeType, sizeBytes }] }`＋`Idempotency-Key`                    | 成员；返回受限预签名 PUT 地址、照片 ID 和服务端对象键 |
| `POST /checkins/:checkinId/photos/confirm`    | `{ uploads: [{ photoId, objectKey, sizeBytes, width?, height? }] }`＋`Idempotency-Key` | HEAD 校验对象后标记 `uploaded`；满足条件时发布；幂等  |
| `DELETE /checkin-photos/:photoId`             | `{ checkinVersion }`                                                                   | 成员；软删除 30 天；正式打卡至少保留一张已上传照片    |

核心字段：`tripDayId?/activityId?/type/title/note?/rating?/placeId/occurredOn/occurredTimeLocal/occurredTimezone`。`type` 仅 `food` 或 `attraction`；评分为 1–5 的整数；草稿可暂无照片，正式发布每条必须有 1–9 张已上传图片；同伴必须是当前旅行有效成员。地点、行程日和活动必须同属当前旅行；仅提供 `activityId` 时继承活动行程日，同时提供时二者必须一致。正式列表只包含 `published`，游标绑定用户和旅行，并按 `occurredAt, id` 倒序稳定分页。

创建打卡、申请上传地址和确认上传都强制使用幂等键。预签名上传仅允许 `image/jpeg`、`image/png`、`image/webp`，上传地址短时、单对象且限定 PUT；客户端不能指定桶或任意路径。HEAD 核对对象存在、大小和 MIME，全部照片上传成功且数量为 1–9 时才发布，部分失败保留 `pending/failed` 状态供单张重试。

详情和列表中的 `photos[].url` 是短时预签名 GET，不是永久资源标识；刷新打卡数据可获取新 URL，客户端不得把它写入历史或当作长期凭据。普通响应不返回存储桶或永久存储凭据。

更新与删除必须匹配 `version`；版本冲突返回 `409 VERSION_CONFLICT`，错误的 `error.current` 携带最新打卡对象，客户端据此展示差异并由用户主动查看最新，不得静默覆盖。打卡和照片删除均为软删除，普通详情、列表、地图和统计不返回已删除内容；独立删除与旅行级联删除分别记录，恢复和到期清理由 W6 实现。

## 8. 成员与邀请

| 方法与路径                                      | 请求                                   | 成功响应／规则                                                      |
| ----------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| `GET /trips/:tripId/members`                    | 成员                                   | 有效成员及角色、用户展示资料                                        |
| `POST /trips/:tripId/invitations`               | 无请求体                               | 所有者；仅此处返回一次明文 token 和过期时间                         |
| `POST /invitations/apply`                       | `{ token }`                            | 已登录非成员；只返回申请状态，不返回旅行内容                        |
| `GET /trips/:tripId/invitations?status=pending` | 所有者                                 | 申请列表                                                            |
| `POST /invitations/:invitationId/respond`       | `{ decision: "approved"\|"rejected" }` | 所有者；批准时锁申请者并复核活跃，同事务建成员、审计并检查 6 人上限 |
| `POST /invitations/:invitationId/revoke`        | 无请求体                               | 所有者                                                              |
| `DELETE /trips/:tripId/members/:membershipId`   | 无请求体                               | 所有者；立即失效并写历史                                            |
| `POST /trips/:tripId/owner-transfer`            | `{ membershipId }`                     | 所有者；`204`；锁旅行和双方关系，原子先降级后升级                   |
| `POST /trips/:tripId/leave`                     | 无请求体                               | 普通成员；`204`；所有者返回 `OWNER_TRANSFER_REQUIRED`               |

退出在同一事务中锁定旅行与本人成员关系，设置 `active=false/left_at/left_by` 并写一条 `leave` 成员历史；既有行程、打卡和历史不删除。重复或并发重放按已退出返回 404，不重复写审计。所有权转让只接受同一旅行当前有效、`users.status=active` 的普通成员；非成员、待审批或已退出目标按防枚举规则返回 404，所有者自身或注销目标返回 409。事务先降级旧所有者再升级目标，只写一条 `transfer_ownership` 历史，白名单前后值包含双方 membership/user ID 和角色；提交后旧 token 仅保留普通成员权限。成员页与详情页均根据当前成员列表中本人的 `membership.role` 展示所有者能力，不使用历史 `createdBy` 推断当前角色。

## 9. 历史、回收站与回顾

| 方法与路径                                                        | 请求者 | 返回                                                           |
| ----------------------------------------------------------------- | ------ | -------------------------------------------------------------- |
| `GET /trips/:tripId/history?cursor=&limit=&objectType=&objectId=` | 成员   | 操作者快照、动作、对象、请求 ID、白名单前后值和时间            |
| `GET /trips/:tripId/trash?cursor=&limit=`                         | 所有者 | 服务端聚合的活动与打卡，包含删除者和清理时间                   |
| `POST /trash/:objectType/:objectId/restore`                       | 所有者 | 恢复对象及必要关联；`objectType` 仅 `activity/checkin`         |
| `GET /trips/:tripId/timeline?from=&to=&cursor=&limit=`            | 成员   | 扁平的活动和打卡条目；小程序按 `occurredOn` 分组               |
| `GET /trips/:tripId/map`                                          | 成员   | W4 已实现活动／已发布打卡标记；W6 增加仅由打卡点组成的有序连线 |
| `GET /trips/:tripId/stats?from=&to=`                              | 成员   | `days, cities, places, checkins, photos, foodCheckins`         |

历史和时间线均使用 `{ data, page: { nextCursor, hasMore } }`，默认 `limit=20`、范围 1–50，且每次请求重新校验当前有效成员和未删除旅行。历史按 `(createdAt,id)` 倒序稳定分页；`objectType/objectId` 必须成对出现，单对象仅支持 `activity/checkin`，打卡照片事件归入 `checkin`，软删除对象的历史仍保留。历史游标绑定用户、旅行和对象筛选，响应重新投影白名单，不透出对象键、token、EXIF、原始外部响应或版本号噪音。

时间线的 `from/to` 是包含边界的合法 `YYYY-MM-DD`，只组合未删除活动和已发布打卡。条目按业务日期、本地时间（未知置后）、来源（活动先于打卡）、活动 `sortOrder`（空置后）、对象 ID 升序稳定分页；游标绑定用户、旅行、日期范围和完整排序键。活动日期来自行程日，打卡日期来自 `occurredOn`；小程序合并跨页的相同日期，不生成空日期。封面仅取未删除 `uploaded` 照片并签发短时 URL，签名或加载失败降级为无封面，不影响其他条目。

W4 地图输出 `{ data: markers[] }`，每个标记包含 `source: activity/checkin`、对象和地点摘要以及 GCJ-02 坐标；只包含当前旅行未删除活动和已发布打卡，无关联地点的活动不返回标记，当前响应不包含连线。W6 才增加打卡连线，顺序与 `occurredAt, id` 一致，未打卡活动不得参与连线。

统计的 `from/to` 均可独立省略，必须是合法 `YYYY-MM-DD` 且 `from <= to`，边界包含在结果内；活动按 `trip_days.trip_date` 筛选，打卡及其照片按用户确认的 `occurred_on` 筛选，不按 `occurred_at` 或服务器时区换日。倒置范围和非法日期返回 `400 INVALID_REQUEST`。六项口径冻结如下：

| 字段           | 固定口径与明细来源                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `days`         | 当前旅行 `endDate - startDate + 1`，含首尾；不受 `from/to` 或内容为空影响，也不以保留下来的越界 `trip_days` 数量计算                                                     |
| `cities`       | 范围内有效活动与正式打卡关联地点的城市去重数；城市先做 Unicode NFKC、去首尾空白并转小写，`NULL` 或规范化后为空不计；无城市手动地点不计城市，有规范城市的手动地点正常计入 |
| `places`       | 范围内有效活动与正式打卡的 `place_id` 合并去重数；同一地点被多项活动／打卡复用只计一次，地点必须属于当前旅行                                                             |
| `checkins`     | 范围内 `status = published` 且未删除的打卡数；草稿、回收站内容不计                                                                                                       |
| `photos`       | 上述被统计打卡下 `status = uploaded` 且未删除的照片数；`pending/failed/purged`、已删除照片以及草稿／已删除打卡的照片均不计                                               |
| `foodCheckins` | 上述被统计打卡中 `type = food` 的数量，与打卡明细的美食类型一致                                                                                                          |

活动和正式打卡共同参与城市／地点统计；删除活动不计。每次请求必须在数据库实时校验当前有效成员和未删除旅行，归档旅行仍可查询，其他成员状态与跨旅行 ID 按防枚举约定返回 404。仓储使用当前旅行的数据库聚合，不逐条查询或跨旅行汇总；成功响应只有上述六个数字，不包含地点原始响应、用户字段、存储桶、对象键或照片签名 URL。时间线使用相同日期来源和内容排除规则，可用于逐项回查；地图提供当前完整旅行的地点明细，不冒充已应用统计日期筛选。

## 10. 实现前检查

- 每个 `/trips/:tripId/*` 和可由对象定位旅行的路由统一经过成员资格校验。
- 多表写操作使用事务；权限检查与成员上限检查在同一事务内完成。
- 更新、删除携带 `version`；审计与业务变更在同一事务提交。
- 响应字段不得包含密钥、token 哈希、原始外部响应或对象存储永久凭据。
- 本契约不授权提前进入 W2 业务开发；M1 出口满足后按 TODO 逐模块实现。
