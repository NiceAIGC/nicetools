# 智谱 GLM-5.4 本地准入标准依据

核查日期：2026-12-04。本轮只进行本地 Mock，不调用真实模型，不部署。

## 接续基线

- Gitea 主线：`c58ec39`，合入 #8「明确准入书面回填项的报告口径」。
- 最近已合并：#7 勾选项实际执行、#6 抽屉独立滚动、#5 抽屉布局、#4 报告评分和通用官方对照。
- 个人/共享官方 Key 已在远端 `codex/nicetools-official-key-release` 的 `cb8597b`；它含 `31134ce` 的主线内容，尚未合入 main。
- 本轮隔离分支从 `cb8597b` 继续；不覆盖现有 Agent 工作树，不复制其未提交改动。

## 官方协议

1. https://docs.bigmodel.cn/cn/guide/models/glm-5.4
   - `glm-5.4`；文本/图片/视频/文件输入、文本输出；1M 上下文、128K 最大输出。
   - 文本参数同 GLM-5.3；`image_url.url` 支持 URL/Base64 Data URL。
   - `thinking.type` 仅 `enabled`；建议 `clear_thinking:false`；流式工具同时开启 `stream` 和 `tool_stream`。
2. https://docs.bigmodel.cn/cn/guide/start/migrate-to-glm-new
   - `reasoning_effort` 为 low/high/max；默认 max。
   - 不发送 Kimi 的 `max_completion_tokens`、medium effort、Kimi 专用缓存 TTL 参数。
3. https://docs.z.ai/guides/capabilities/thinking-mode
   - Preserved Thinking：历史 reasoning_content 完整、原序回放，不编辑或丢弃。
4. https://docs.z.ai/guides/capabilities/streaming.md
   - SSE data JSON、finish_reason、usage 及 DONE；usage-only 尾帧不得丢弃。
5. https://docs.z.ai/guides/capabilities/struct-output.md
   - `response_format:{type:"json_object"}`；完整正文 JSON 解析和业务字段分别验证。
   - 未确认 5.4 支持原生严格 json_schema，不将该能力列为必过项。
6. https://docs.z.ai/guides/capabilities/function-calling
7. https://docs.z.ai/guides/capabilities/stream-tool
   - 按 index 拼接 tool call name/arguments，完整终态后校验参数并执行确定性本地工具。
8. https://docs.bigmodel.cn/cn/guide/capabilities/cache
   - 隐式缓存，读取 `usage.prompt_tokens_details.cached_tokens`；未命中不伪报命中。
9. https://docs.bigmodel.cn/cn/guide/capabilities/vision
10. https://docs.z.ai/api-reference/llm/chat-completion.md
   - 文件 wire 存在文档分歧：视觉指南使用 `type:file_url,file_url:{url}`；API 参考使用 `type:file,file:{file_url}`。独立请求、独立存证，不静默换格式后报原请求通过。
   - 不从旧视觉模型搬用未确认的尺寸、时长、purpose 限制。

## 官方和开源项目的真实测试代码

- 官方 ZCode： https://github.com/zai-org/ZCode
  - 研究读取的 main SHA：`fec975905a2abd4c07e35c40d51fa097a2258ec9`。
  - https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/packages/adapters/tests/model-execution.test.ts
  - 本地 HTTP/fake fetch 验证 HTTP200 内嵌业务 error、SSE error、1305/retry-after、TLS 分类和 body 清理。
  - 这些是客户端单测，不是 GLM5.4 线上能力实测。旧 `test-model.mjs` 使用 glm-4，不作为5.4标准。
- 社区 glm-acp-agent： https://github.com/stefandevo/glm-acp-agent
  - https://github.com/stefandevo/glm-acp-agent/blob/main/src/tests/glm-client.test.ts
  - https://github.com/stefandevo/glm-acp-agent/blob/main/src/tests/agent.test.ts
  - 参考：tool参数跨chunk重组、终态后多余帧、usage-only、断流、length/content_filter不执行工具、reasoning原样回放。
  - 社区注释对 extra effort/disabled 的说法与官方不同，本标准取官方 low/high/max + enabled。
- 社区 zcode-agent 的 [GLM-5.4 验收源码](https://github.com/0xgeorgemathew/zcode-agent/blob/01c35f243d49504c026ced17e0eaa5fc0953e160/packages/cli/test/live/glm54-acceptance.test.js) 检查引擎实际请求的模型 ID、恢复会话后的模型选择，以及生成 PNG 中的数字能否被准确读出。NiceTools 沿用「可确定真值的合成媒体＋核对实际请求 model」思路，未运行其付费 live tests。

## 官方反馈仓库中的社区报告

- https://github.com/zai-org/feedback/issues/1637
  - 长多轮工具历史中 reasoning 缺失/混入 content/耗尽预算。候选诱因包括长历史、压缩、跨模型回放；不是已确认根因，无官方修复承诺。
  - 本地负例模拟 reasoning 丢失、length 和流异常；重上下文保留为可选专项。
- https://github.com/zai-org/feedback/issues/1642
  - 大量 MCP schema、HTTP200 SSE1210。作者补充日志使用 Anthropic 兼容接口。
  - 不把这一报告直接当 ChatCompletion 固定 schema/工具数量限制，也不将 schema 规范化静默掩盖原请求失败。

## 执行与证据约束

- 复用现有 Runner/SQLite 任务历史/暂停恢复、suite.Client/SSE审计、Evidence 与导出，不新建测试系统。
- GLM 独立请求与判据；不同于 Kimi 的参数、缓存字段和性能阈值不混用。
- 所有勾选用例真实请求；失败、证据不足、仅观察与未执行分离。Mock 通过只证明执行器和判据有效，不证明目标模型线上通过。
- GLM 基础对话失败也继续执行其他选项。缺少公开媒体地址仍保留请求和响应，语义结论记待核实。文件请求两套官方示例形态的 400/422 各自留证待核实。
- 基础性能记录首块 TTFT、首正文时间、E2E、usage和稳定性；官方宣传速度不当硬 SLA。
- 长上下文/长输出/高负载默认不勾选，显式勾选才执行并留档。
- 官方配置弹窗复用原个人/共享 Key API 与加密/权限/CSRF；共享 Key 仍通过原服务端配置管理。GLM不自动使用Kimi官方Key。

## LLM Test Studio GLM-5.3 迁移盘点

- 来源：[LLM Test Studio ae79428](https://github.com/894x/llm-test-studio/tree/ae79428/data/cases/openai-chat)，逐条读取 `GLM53-*/case.json`。目录有 212 条定义，实际 `enabled:true` 为 158 条，其余 54 条禁用。源 README 仍写 165/47，迁移统计以定义为准。
- 158 条启用定义中，53 条沿用原请求形态和 HTTP 400 参数错误判据，11 条按 GLM-5.4 的协议调整，19 条对应原有 NiceTools 用例，75 条排除。54 条禁用模板未直接移植，其中长上下文与长输出已有独立 GLM 5.4 专项。
- 44 条迁移探针覆盖消息结构、采样、参数类型、工具配置、流式开关、输出预算、思考参数、请求 ID 和用户 ID。保留原有 26 条，增加 2 条开源基线（响应模型一致性、系统指令遵循），加八档可选性能测试，共 78 条，默认 27 条。
- 默认范围为 27 条，包含原来的 23 条、4 条单请求边界探针、2 条开源基线和 3 条流式能力；已合并重复执行项的计数按合并后用例计算。补测 messages 缺失/对象形态、缺工具定义和 1 Token 输出截断；clear_thinking 类型和命名工具选择保留为手动兼容性观察。其余重复边界、上限及高成本专项需手动选择。调整只涉及默认勾选状态。
- 参数拒绝的判断以 Studio 原有 `HTTP 400` 和结构化业务错误规则为基础。限流、鉴权、上游故障、非 JSON 错误页和无效请求被受理均不能通过负向用例。每条发送一次并保存实际请求、结果与判定。
- 2026-12-05 对智谱官方 `glm-5.4` 实测后，参数拒绝只保留官方实际拒绝的边界：`max_tokens` 越界/零、`request_id` 与 `user_id` 长度、消息结构、工具类型、思考类型等。官方接受或忽略且无契约价值的 20 条探针删除：`do_sample` 2 条、function name 形态 4 条、小数 `max_tokens`、stop 元素类型、`tool_choice` 非法类型、temperature 越界/空值 3 条、top_p 越界/空值 3 条、缺失/非法 `response_format`、`stream` 类型、未知 `tool_choice`、`tool_stream` 类型；这些条目仍保留在 Studio 映射中，但不进入运行集。clear_thinking 类型、命名工具选择等剩余官方接受项改为 `accept` 兼容性观察。网关原生错误码按消息中的字段/参数语义识别，不绑定单一供应商 code 表。
- GLM 官方在简单问答和工具调用轮可能不返回 `reasoning_content`；工具闭环和 reasoning 回放用例在缺推理时按空推理继续，仅记录 `reasoning_present`，不再因此判证据不足。1M 上下文和 128K 输出使用独立的响应头超时；传输超时记为证据不足，不记为模型失败。
- 关闭思考负例降为 P2 记录项：官方会拒绝 `thinking.type=disabled`，但它是渠道语义观察，不作为准入必过项。
- 新增 `G54-STREAM-THINK`（流式 low/high/max 思考）、`G54-STREAM-CHUNK-USAGE`（`chunk_include_usage` 逐块 usage）、`G54-STREAM-ERROR-CONTENT-TYPE`（流式拒绝不得用 JSON 正文声明 SSE）。三项均先在官方和内部供应商实测：官方通过，供应商只在后两项暴露真实差异。
- 合并同一请求的重复用例：`G54-CHAT` 吸收响应 model 校验；三档思考合并为 `G54-THINK`；图片 Base64/URL 合并为 `GLM-I`；视频内容/时序合并为 `GLM-V`。用例总数 78，默认 27；旧 ID 不再保留，历史报告仍按原 ID 展示。
- 2026-12-05 对照 zai-org/ZCode、glm-acp-agent 与 zcode-agent 的公开测试补充两条基础准入：`G54-MODEL-IDENTITY` 核对响应 model 未被渠道静默替换，`G54-SYSTEM` 核对 system role 约束。两者均以官方 `glm-5.4` 实测通过；其余公开测试属于客户端重试、TLS、流空闲和会话恢复等 harness 行为，不纳入模型准入。
- 源代码可复用的是请求场景与断言思路。继续使用 NiceTools 的客户端、SSE 解析、执行器和报告；没有导入 Studio 的断言执行框架或生命周期模板。
- 不迁移旧档位别名的固定拒绝判据、严格 JSON Schema 假设、只适用于独立端点或预置资源的内建工具/MCP/知识库、依赖失效凭据或供应商状态的鉴权过期与限流模板。相同字段的重复空值/正常值保留代表性探针。
- 逐条去向见 [GLM54-STUDIO-MAPPING.csv](GLM54-STUDIO-MAPPING.csv)。`existing` 指已有可比探针，覆盖目的相同，但请求轮数和独立断言未必相同。
- `studio_boundaries.json` 请求素材源自 LLM Test Studio，按 [Apache-2.0](https://github.com/894x/llm-test-studio/blob/ae79428/LICENSE) 使用。已改编为 NiceTools 的 GLM-5.4 请求，逐条注明源 case。
