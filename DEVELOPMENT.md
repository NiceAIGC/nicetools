# NiceTools 开发交接

公司 Gitea 的 NiceTools 仓库是本项目的开发入口。开始新任务时先读本页和架构说明，再看对应 Issue 与最新代码。开发约定随仓库维护，需求和缺陷的进度写回 Issues。 [公司仓库](https://git.niceaigc.cn/niceaigc/nicetools) · [Issues](https://git.niceaigc.cn/niceaigc/nicetools/issues) · [架构说明](ARCHITECTURE.md)

## 当前交付

| 功能 | 行为 | 代码入口 |
| --- | --- | --- |
| 批量复测 | 在历史报告选择失败项、选中项或完整范围，确认配置后生成独立任务。部分复测保留独立结论。 | `backend/internal/tools/llmadmit/`、`src/tools-impl/llm-admission/` |
| K3 / K3.1 Pro 准入 | 保留 `k3-v1` 和旧报告。新建 K3.1 Pro 使用 `k3.1-pro-v2`，已保存的 Pro v1 历史保留原标准。 | `backend/internal/tools/llmadmit/k3/` |
| 单项官方对照 | 管理员从用例详情执行。当前支持 M-02、M-16、M-17，沿用原任务供应商凭据，单独保存对照结果。 | `backend/internal/tools/llmadmit/official_comparison.go`、`src/tools-impl/llm-admission/OfficialComparison.tsx` |
| Gemini 连通性 | 在原工具中使用 Gemini 原生协议。支持 JSON、SSE、自定义网关、脱敏 curl；本地记录保存地址和模型。 | `src/tools-impl/llm-connectivity/` |

本轮功能提交为 `bedc168` 和 `75350c2`，开发分支为 `codex/nicetools-batch-retest`。后续任务以远程 `main` 和当时的 Issue 为准。

## 在 Issues 管理需求和缺陷

- 需求记录使用场景、目标行为、涉及工具、验收标准、优先级和待确认项。
- 缺陷记录出现版本或提交、测试条件、复现步骤、实际与预期结果。截图、日志和报告先脱敏，再附到 Issue。
- 同一问题优先更新已有 Issue。实现完成后在合并请求中引用 Issue 编号，并附变更范围、测试结果和已知限制。

## 开发、验证与合并

1. 先检查 `git status --short --branch`，再获取公司远程 `main`。确认当前基线和待合并差异，保留其他工作树的未提交文件。
2. 从确认的提交创建明确命名的开发分支。使用已配置的公司 SSH 或其他获准凭据；密钥、Token、生产配置、数据库和机器本地脚本留在仓库之外。
3. 在仓库根目录运行 `pnpm build`，包含 TypeScript 编译。在 `backend` 目录运行 `go test ./...`。按改动范围回归旧 K3 报告、批量复测、官方对照权限和三种连通性协议。默认用本机 Mock 和临时 SQLite。
4. 提交前核对暂存文件和差异。仅推送开发分支，发起指向 `main` 的合并请求，审阅通过后按公司流程合并。
5. 推送前确认对应分支的 Actions、Webhook 和外部流水线触发条件。正式部署是单独操作，涉及数据库迁移时先备份。官方 Key 从服务端环境注入，测试默认留空；真实付费调用另行确认。
