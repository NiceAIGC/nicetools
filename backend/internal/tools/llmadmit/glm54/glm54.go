// Package glm54 defines an independent, evidence-first GLM-5.4 admission suite.
// It shares transport and storage contracts, not another model's thresholds.
package glm54

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

const (
	modelDoc    = "https://docs.bigmodel.cn/cn/guide/models/glm-5.4"
	migrateDoc  = "https://docs.bigmodel.cn/cn/guide/start/migrate-to-glm-new"
	thinkingDoc = "https://docs.z.ai/guides/capabilities/thinking-mode"
	visionDoc   = "https://docs.bigmodel.cn/cn/guide/capabilities/vision"
	cacheDoc    = "https://docs.bigmodel.cn/cn/guide/capabilities/cache"
	streamDoc   = "https://docs.z.ai/guides/capabilities/streaming"
)

// Suite is registered by the llmadmit owner. No capability declaration exempts a selected probe.
func Suite() suite.Suite {
	cases := []suite.Case{
		probe("G54-CHAT", "基础对话与 usage", suite.GroupGate, "单轮中文定值回答", "POST /chat/completions；要求仅回答 GLM54_OK", "HTTP200、stop、精确正文、有效正数usage；HTTP错误、截断、错误答案或缺usage失败", modelDoc, false, simple),
		probe("G54-SSE", "SSE 完整性及尾 usage", suite.GroupFormat, "核验流式终态而非仅首字节", "POST /chat/completions，stream=true；检查每帧、finish_reason、尾usage、[DONE]及其后数据", "完整正文、唯一stop终态、DONE、终态usage，无坏帧/流内错误/终态后增量；否则失败", streamDoc, false, stream),
		probe("G54-STREAM-THINK", "流式思考三档", suite.GroupFormat, "核验流式下 low/high/max 仍输出推理", "分别 POST stream=true, include_usage；reasoning_effort=low/high/max，计算17×19", "三档均完整stop、正文323，且有 reasoning_content 或正的 reasoning_tokens；否则失败", thinkingDoc, false, streamThink),
		probe("G54-STREAM-CHUNK-USAGE", "流式逐块 usage", suite.GroupFormat, "核验 chunk_include_usage 真正生效", "POST stream=true；stream_options={include_usage:true,chunk_include_usage:true}，仅回答OK", "至少2个数据帧且过半数据帧携带usage，正文OK、正常stop；只在尾帧或少数帧给usage失败", streamDoc, false, streamChunkUsage),
		probe("G54-STREAM-ERROR-CONTENT-TYPE", "流式拒绝错误类型", suite.GroupFormat, "防止错误正文是JSON却声明SSE", "POST stream=true 且 max_tokens=0，触发参数拒绝", "HTTP 400/422、结构化JSON error；Content-Type不得为text/event-stream（空或application/json均可）", streamDoc, false, streamErrorContentType),
		probe("G54-JSON", "JSON object", suite.GroupFormat, "结构化输出", "POST response_format={type:json_object}，要求精确对象{sum:42,label:glm54}", "完整stop响应、可解析对象且字段和值精确一致；额外字段/错误类型/Markdown失败", modelDoc, false, jsonObject),
		probe("G54-MODEL-IDENTITY", "响应模型一致性", suite.GroupFormat, "核对实际回包模型未被渠道静默替换", "POST固定提示；读取响应 JSON 的 model 字段，与请求 model 比较（忽略大小写及 -/./_ 差异）", "200、正文GLM54_OK且响应 model 与请求一致；字段缺失为证据不足，模型不同则为失败", "https://github.com/0xgeorgemathew/zcode-agent/blob/01c35f243d49504c026ced17e0eaa5fc0953e160/packages/cli/test/live/glm54-acceptance.test.js", false, modelIdentity),
		probe("G54-SYSTEM", "系统指令遵循", suite.GroupFormat, "核对 system role 约束不被忽略", "POST system=只能回答SYSTEM_OK，user=现在回答要求的结果", "200、stop且正文精确SYSTEM_OK；正文为空/被user覆盖/多输出失败", modelDoc, false, systemAdherence),
	}
	cases[0].ContinueAfterFailure = true
	for _, effort := range []string{"low", "high", "max"} {
		e := effort
		cases = append(cases, probe("G54-THINK-"+strings.ToUpper(e), "思考档位 "+e, suite.GroupFormat, "分别验证官方思考参数可调用及推理字段", "POST thinking={type:enabled,clear_thinking:false}, reasoning_effort="+e+"；计算17×19", "完整stop正文323且reasoning_content非空；缺推理证据为证据不足，不用token长短冒充档位强度证明", migrateDoc, false, func(c *suite.CaseCtx) suite.Outcome { return thinking(c, e) }))
	}
	cases = append(cases,
		probe("G54-THINK-DISABLED", "强制思考关闭负例", suite.GroupFormat, "核对5.4关闭思考的参数错误", "POST thinking.type=disabled", "仅400/422且结构化error明确指向thinking或参数错误码1210才通过；401/429/200及网络/服务端故障失败", migrateDoc, false, disabled),
		probe("G54-REPLAY", "原样 reasoning 多轮回放", suite.GroupFormat, "完整保留原始推理文本", "POST两轮；第一轮计算17×19，第二轮原样带第一轮assistant.content和reasoning_content（若提供），不trim/重写", "两轮正常stop且答案323/646；首轮无reasoning时按空推理回放并单列观察；回放错误失败", thinkingDoc, false, replay),
		probe("G54-TOOLS", "非流工具闭环", suite.GroupFormat, "真实本机确定性加法工具", "POST tools+auto，校验tool_calls后本机add整数，再原样回传助手和tool结果", "tool_calls终态、合法ID/工具名/完整JSON参数及匹配操作数；最终42；length/content_filter不执行工具", migrateDoc, false, func(c *suite.CaseCtx) suite.Outcome { return toolLoop(c, false, false, false) }),
		probe("G54-TOOL-STREAM", "流式工具参数拼接", suite.GroupFormat, "跨chunk参数完整性", "POST stream=true,tool_stream=true；按index合并参数；再回传真实add结果", "合法终态SSE与参数，最终42；未观察跨chunk参数分片时证据不足而非冒充碎片验证通过", migrateDoc, false, func(c *suite.CaseCtx) suite.Outcome { return toolLoop(c, true, false, false) }),
		probe("G54-MULTI-TOOLS", "多工具闭环", suite.GroupFormat, "多调用ID与结果关联", "POST提供add和multiply，要求分别计算19+23和6×7；逐个验证并回传结果", "两种工具均实际执行且ID唯一，最终JSON {sum:42,product:42}；漏调用/未知工具/错误参数失败", migrateDoc, false, func(c *suite.CaseCtx) suite.Outcome { return toolLoop(c, true, true, false) }),
		probe("G54-AGENT", "Agent 依赖多轮闭环", suite.GroupFormat, "后一步依赖真实前一步结果", "POST工具循环：先19+23，结果再乘2；每轮原样reasoning与tool_calls回放", "真实两阶段操作均执行、最终84；错误参数、重复ID、异常终态失败；有限轮内未完成失败", thinkingDoc, false, func(c *suite.CaseCtx) suite.Outcome { return toolLoop(c, false, false, true) }),
		probe("G54-CODING", "编程算法 JSON 确定性验证", suite.GroupFormat, "描述算法而不执行生成代码", "POST JSON object；描述lower_bound算法并返回固定四组输入的索引", "算法名lower_bound、结果[0,2,4,0]或输入与索引均匹配的四个元组、不变量正确、无多余键；仅本机比较JSON，不执行模型代码", modelDoc, false, coding),
		probe("G54-CODE-FIX", "受限算术 DSL 编程修复", suite.GroupFormat, "要求模型输出可执行的有限白名单修复步骤", "POST JSON object；为数值[3,1,2]排序并计算总和，回答 ops=[sort_asc,sum]，不允许代码", "只接受严格白名单op，由本机解释器实际执行并验证[1,2,3]及sum=6；任何未授权步骤/错误结果失败，不执行任意代码", modelDoc, false, codeFix),
	)
	cases = append(cases, mediaCases()...)
	cases = append(cases,
		probe("G54-CACHE", "隐式缓存命中观察", suite.GroupCache, "真实重复公共前缀观察缓存", "POST相同长前缀两次，不添加未证实缓存参数；记录官方usage.prompt_tokens_details.cached_tokens", "两次正常且第二次cached_tokens>0并不大于prompt_tokens才证明命中；无命中/计量缺失为证据不足，协议错误失败", cacheDoc, false, cache),
		probe("G54-STABILITY", "串行性能稳定性", suite.GroupLatency, "记录成功率与延迟分布，不套用其他模型SLA", "POST stream=true的三个相同短请求，记录TTFT、TTFTContent、E2E、usage及小样本分位数", "三个确定性答案均完整、usage有效；任何请求失败则失败；延迟仅观察，无官方延迟阈值", modelDoc, false, func(c *suite.CaseCtx) suite.Outcome { return stability(c, 3, false) }),
		probe("G54-CONTEXT-1M", "1M 上下文容量取证", suite.GroupFormat, "昂贵长上下文可选边界探测", "POST约950K汉字填充，在首中尾放置唯一哨兵，max_tokens=4096；以真实usage校准", "三哨兵精确回收、正常stop；实际prompt_tokens在900000至1000000之间才通过容量探测；不足为证据不足，超限失败；不宣称精确1M边界", modelDoc, true, longContext),
		probe("G54-LONG-OUTPUT", "长输出与128K预算", suite.GroupFormat, "可选长输出完整性，不把预算接受当容量证明", "POST max_tokens=131072，JSON对象要求items为0..9999", "完整stop且10000项逐个正确；length失败；记录实际输出usage，不把本次通过解释为128K全部输出验证", modelDoc, true, longOutput),
		probe("G54-LOAD", "并发负载观察", suite.GroupLatency, "可选并发稳定性，非官方SLA", "8个并发POST定值请求，每次单独留档；不配置无限请求", "8次均完整正确且usage有效才通过；429/超时/错误答案真实失败，记录成功率及E2E分位数", modelDoc, true, func(c *suite.CaseCtx) suite.Outcome { return stability(c, 8, true) }),
	)
	cases = append(cases, boundaryCases()...)
	cases = append(cases, benchmarkCases()...)
	for i := range cases {
		// 关闭思考只观察渠道是否透传官方拒绝，不作为准入必过项。
		if cases[i].ID == "G54-THINK-DISABLED" {
			cases[i].Level = suite.LevelRecord
		}
	}
	return suite.Suite{ID: "glm-5.4-v1", Name: "智谱 GLM-5.4", DefaultModel: "glm-5.4", Cases: cases, Presets: []suite.Preset{
		{Key: suite.PresetAll, Label: "全部测试", Hint: "独立GLM协议、工具、媒体、缓存和稳定性；昂贵项默认不勾选"},
		{Key: suite.PresetFormat, Label: "功能与协议", Hint: "对话、思考、工具、编程及媒体"},
		{Key: suite.PresetCache, Label: "缓存观察", Hint: "真实重复前缀与上游缓存计量"},
		{Key: suite.PresetLatency, Label: "性能与稳定性", Hint: "实测分布，无模型专属硬阈值"},
	}}
}

func probe(id, name, group, purpose, method, expect, ref string, optional bool, run func(*suite.CaseCtx) suite.Outcome) suite.Case {
	level := suite.LevelRequired
	if group == suite.GroupGate {
		level = suite.LevelGate
	}
	if group == suite.GroupCache || group == suite.GroupLatency || strings.HasPrefix(id, "GLM-F-") {
		level = suite.LevelRecord
	}
	if optional {
		level = suite.LevelOptional
	}
	return suite.Case{ID: id, Name: name, Group: group, Level: level, DefaultSkip: optional, Doc: suite.CaseDoc{Purpose: purpose, Method: method, Expect: expect, Ref: ref}, Run: run}
}
func request(prompt string) map[string]any {
	return map[string]any{"messages": []any{map[string]any{"role": "user", "content": prompt}}, "max_tokens": 4096, "temperature": 1, "top_p": 0.95, "thinking": map[string]any{"type": "enabled", "clear_thinking": false}, "reasoning_effort": "low"}
}
func invoke(c *suite.CaseCtx, b map[string]any, timeout time.Duration) suite.Evidence {
	if c.Target.Model == "" {
		b["model"] = "glm-5.4"
	} else {
		b["model"] = c.Target.Model
	}
	var r suite.CallResult
	if c.CompareChat != nil {
		r = c.CompareChat(b)
	} else if streaming, _ := b["stream"].(bool); streaming {
		r = c.Client.ChatStreamAudit(c, c.Target, b)
	} else {
		r = c.Client.Chat(c, c.Target, b, timeout)
	}
	raw, _ := json.Marshal(b)
	return suite.Evidence{Label: "POST /chat/completions", Request: string(raw), Result: r}
}
func outcome(status, summary string, es ...suite.Evidence) suite.Outcome {
	return suite.Outcome{Status: status, Summary: summary, Evidence: es}
}
func fail(msg string, es ...suite.Evidence) suite.Outcome {
	return outcome(suite.StatusFailed, msg, es...)
}
func pass(msg string, es ...suite.Evidence) suite.Outcome {
	return outcome(suite.StatusPassed, msg, es...)
}
func insufficient(msg string, es ...suite.Evidence) suite.Outcome {
	o := outcome(suite.StatusSkipped, "证据不足："+msg, es...)
	o.Metrics = map[string]any{"assessment": "inconclusive"}
	return o
}
func valid(r suite.CallResult, finish string) error {
	if !strings.HasPrefix(strings.TrimSpace(r.Raw), "data:") {
		var top map[string]json.RawMessage
		if json.Unmarshal([]byte(r.Raw), &top) == nil {
			if e := top["error"]; len(e) > 0 && string(e) != "null" {
				return fmt.Errorf("响应携带业务error")
			}
			if string(top["success"]) == "false" {
				return fmt.Errorf("响应success=false")
			}
		}
	}
	if r.HTTPStatus != 200 || r.ErrKind != "" {
		return fmt.Errorf("HTTP %d %s %s", r.HTTPStatus, r.ErrKind, r.ErrMsg)
	}
	if r.FinishReason != finish {
		return fmt.Errorf("finish_reason=%q，期望%s", r.FinishReason, finish)
	}
	if r.Usage == nil || r.Usage.PromptTokens <= 0 || r.Usage.CompletionTokens <= 0 || r.Usage.TotalTokens != r.Usage.PromptTokens+r.Usage.CompletionTokens {
		return fmt.Errorf("usage缺失或计量不自洽")
	}
	if r.Usage.CachedTokens < 0 || r.Usage.CachedTokens > r.Usage.PromptTokens {
		return fmt.Errorf("缓存计量越界")
	}
	return nil
}
func exact(e suite.Evidence, want string) error {
	if err := valid(e.Result, "stop"); err != nil {
		return err
	}
	if strings.TrimSpace(e.Result.Content) != want {
		return fmt.Errorf("正文%q，期望%q", e.Result.Content, want)
	}
	return nil
}
func modelIdentity(c *suite.CaseCtx) suite.Outcome {
	b := request("仅回答 GLM54_OK，不要其他字符。")
	e := invoke(c, b, suite.TimeoutNormal)
	if err := exact(e, "GLM54_OK"); err != nil {
		return fail(err.Error(), e)
	}
	var wire struct {
		Model string `json:"model"`
	}
	if json.Unmarshal([]byte(e.Result.Raw), &wire) != nil {
		return insufficient("响应不是可解析 JSON，无法核对 model", e)
	}
	if strings.TrimSpace(wire.Model) == "" {
		return insufficient("响应未返回 model，无法核对实际路由", e)
	}
	want := c.Target.Model
	if want == "" {
		want = "glm-5.4"
	}
	normalize := func(v string) string {
		v = strings.ToLower(strings.TrimSpace(v))
		return strings.NewReplacer("-", "", ".", "", "_", "").Replace(v)
	}
	if normalize(wire.Model) != normalize(want) {
		return fail(fmt.Sprintf("响应 model=%q，请求 model=%q", wire.Model, want), e)
	}
	o := pass("响应 model 与请求一致", e)
	o.Metrics = map[string]any{"request_model": want, "response_model": wire.Model}
	return o
}
func systemAdherence(c *suite.CaseCtx) suite.Outcome {
	b := request("请遵守系统指令。")
	b["messages"] = []any{
		map[string]any{"role": "system", "content": "你只能回答 SYSTEM_OK，不要其它字符。"},
		map[string]any{"role": "user", "content": "现在回答要求的结果。"},
	}
	e := invoke(c, b, suite.TimeoutNormal)
	if err := exact(e, "SYSTEM_OK"); err != nil {
		return fail(err.Error(), e)
	}
	return pass("system role 约束生效", e)
}
func simple(c *suite.CaseCtx) suite.Outcome {
	e := invoke(c, request("仅回答 GLM54_OK，不要其他字符。"), suite.TimeoutNormal)
	if err := exact(e, "GLM54_OK"); err != nil {
		return fail(err.Error(), e)
	}
	return pass("对话与usage正确", e)
}
func streamThink(c *suite.CaseCtx) suite.Outcome {
	evidence := []suite.Evidence{}
	for _, effort := range []string{"low", "high", "max"} {
		b := request("计算17乘19，仅回答十进制结果。")
		b["reasoning_effort"] = effort
		b["stream"] = true
		b["stream_options"] = map[string]any{"include_usage": true}
		e := invoke(c, b, suite.TimeoutNormal)
		e.Label = "流式思考 " + effort
		evidence = append(evidence, e)
		if err := exact(e, "323"); err != nil {
			return fail("流式 "+effort+"："+err.Error(), evidence...)
		}
		if _, err := audit(e.Result); err != nil {
			return fail("流式 "+effort+"："+err.Error(), evidence...)
		}
		if strings.TrimSpace(e.Result.Reasoning) == "" && (e.Result.Usage == nil || e.Result.Usage.ReasoningTokens <= 0) {
			return fail("流式 "+effort+" 缺少 reasoning_content 或 reasoning_tokens", evidence...)
		}
	}
	return pass("三档流式思考均返回推理证据", evidence...)
}

func streamChunkUsage(c *suite.CaseCtx) suite.Outcome {
	b := request("只回答 OK，不要其它字符。")
	b["max_tokens"] = 4096
	b["stream"] = true
	b["stream_options"] = map[string]any{"include_usage": true, "chunk_include_usage": true}
	e := invoke(c, b, suite.TimeoutNormal)
	e.Label = "chunk_include_usage"
	if err := exact(e, "OK"); err != nil {
		return fail(err.Error(), e)
	}
	frames, usageFrames, err := countUsageFrames(e.Result.Raw)
	if err != nil {
		return fail("解析 SSE 失败："+err.Error(), e)
	}
	o := pass(fmt.Sprintf("逐块 usage %d/%d 帧", usageFrames, frames), e)
	o.Metrics = map[string]any{"frames": frames, "usage_frames": usageFrames}
	if usageFrames < 2 || usageFrames*2 < frames {
		o = fail(fmt.Sprintf("chunk_include_usage 仅在 %d/%d 帧返回 usage，未实现逐块 usage", usageFrames, frames), e)
		o.Metrics = map[string]any{"frames": frames, "usage_frames": usageFrames}
	}
	return o
}

func countUsageFrames(raw string) (frames, usageFrames int, err error) {
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "" || payload == "[DONE]" {
			continue
		}
		var frame struct {
			Usage json.RawMessage `json:"usage"`
		}
		if json.Unmarshal([]byte(payload), &frame) != nil {
			return 0, 0, fmt.Errorf("无效 SSE JSON")
		}
		frames++
		if len(frame.Usage) > 0 && string(frame.Usage) != "null" {
			usageFrames++
		}
	}
	if frames == 0 {
		return 0, 0, fmt.Errorf("没有数据帧")
	}
	return frames, usageFrames, nil
}

func streamErrorContentType(c *suite.CaseCtx) suite.Outcome {
	b := request("hi")
	b["stream"] = true
	b["max_tokens"] = 0
	e := invoke(c, b, suite.TimeoutNormal)
	e.Label = "流式参数拒绝"
	if e.Result.HTTPStatus != 400 && e.Result.HTTPStatus != 422 {
		return fail(fmt.Sprintf("应拒绝无效 max_tokens，实际 HTTP %d", e.Result.HTTPStatus), e)
	}
	var envelope struct {
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal([]byte(e.Result.Raw), &envelope) != nil || len(envelope.Error) == 0 || string(envelope.Error) == "null" {
		return fail("错误正文不是结构化 JSON error", e)
	}
	ct := ""
	for k, v := range e.Result.ResponseHeaders {
		if strings.EqualFold(k, "Content-Type") {
			ct = v
			break
		}
	}
	if strings.Contains(strings.ToLower(ct), "text/event-stream") {
		return fail("错误正文为 JSON，但 Content-Type 声明为 text/event-stream", e)
	}
	return pass("流式参数拒绝返回 JSON 错误，未声明 SSE", e)
}

func stream(c *suite.CaseCtx) suite.Outcome {
	b := request("仅回答 GLM54_OK，不要其他字符。")
	b["stream_options"] = map[string]any{"include_usage": true}
	b["stream"] = true
	e := invoke(c, b, suite.TimeoutNormal)
	if err := exact(e, "GLM54_OK"); err != nil {
		return fail(err.Error(), e)
	}
	if _, err := audit(e.Result); err != nil {
		return fail(err.Error(), e)
	}
	return pass("SSE正文、终态、尾usage及DONE完整", e)
}
func object(e suite.Evidence, want string) error {
	if err := valid(e.Result, "stop"); err != nil {
		return err
	}
	var got, expected any
	if json.Unmarshal([]byte(e.Result.Content), &got) != nil {
		return fmt.Errorf("正文不是纯JSON")
	}
	_ = json.Unmarshal([]byte(want), &expected)
	a, _ := json.Marshal(got)
	b, _ := json.Marshal(expected)
	if string(a) != string(b) {
		return fmt.Errorf("JSON结果不匹配：%s", a)
	}
	return nil
}
func jsonObject(c *suite.CaseCtx) suite.Outcome {
	b := request(`仅输出JSON对象 {"sum":42,"label":"glm54"}，不要额外字段。`)
	b["response_format"] = map[string]any{"type": "json_object"}
	e := invoke(c, b, suite.TimeoutNormal)
	if err := object(e, `{"sum":42,"label":"glm54"}`); err != nil {
		return fail(err.Error(), e)
	}
	return pass("JSON对象精确匹配", e)
}
func thinking(c *suite.CaseCtx, effort string) suite.Outcome {
	b := request("计算17乘19，仅回答十进制结果。")
	b["reasoning_effort"] = effort
	e := invoke(c, b, suite.TimeoutNormal)
	if err := exact(e, "323"); err != nil {
		return fail(err.Error(), e)
	}
	if e.Result.Reasoning == "" {
		return insufficient("档位被接受但未返回reasoning_content；不证明推理档位生效", e)
	}
	return pass("档位请求及推理字段有效；不比较推理长度", e)
}
func disabled(c *suite.CaseCtx) suite.Outcome {
	b := request("仅回答OK")
	b["thinking"] = map[string]any{"type": "disabled"}
	e := invoke(c, b, suite.TimeoutNormal)
	var raw map[string]json.RawMessage
	_ = json.Unmarshal([]byte(e.Result.Raw), &raw)
	if (e.Result.HTTPStatus == 400 || e.Result.HTTPStatus == 422) && len(raw["error"]) > 0 && string(raw["error"]) != "null" && (strings.Contains(strings.ToLower(string(raw["error"])), "thinking") || strings.Contains(string(raw["error"]), "1210")) {
		return pass("关闭思考返回相关参数结构化4xx", e)
	}
	return fail("未观察预期结构化4xx参数错误", e)
}
func replay(c *suite.CaseCtx) suite.Outcome {
	b := request("计算17乘19，仅回答十进制结果。")
	e := invoke(c, b, suite.TimeoutNormal)
	if err := exact(e, "323"); err != nil {
		return fail(err.Error(), e)
	}
	assistant := map[string]any{"role": "assistant", "content": e.Result.Content}
	reasoning := e.Result.Reasoning
	if reasoning != "" {
		assistant["reasoning_content"] = reasoning
	}
	b["messages"] = append(b["messages"].([]any), assistant, map[string]any{"role": "user", "content": "将上一答案乘2，仅回答数字"})
	f := invoke(c, b, suite.TimeoutNormal)
	if err := exact(f, "646"); err != nil {
		return fail(err.Error(), e, f)
	}
	summary := "原样reasoning回放后答案正确"
	if reasoning == "" {
		summary = "首轮未提供 reasoning_content；按空推理回放后答案正确（保留未验证）"
	}
	o := pass(summary, e, f)
	o.Metrics = map[string]any{"reasoning_present": reasoning != ""}
	return o
}
func coding(c *suite.CaseCtx) suite.Outcome {
	b := request(`请设计lower_bound(已排序数组中第一个>=target的位置)算法。仅输出JSON，algorithm="lower_bound"，invariant="first_ge"，results可用四个整数索引或四个[数组,目标值,索引]元组：([],3),([1,2,4,4],4),([1,2,4,4],5),([1,2,4,4],0)。不要代码或额外字段。`)
	b["response_format"] = map[string]any{"type": "json_object"}
	e := invoke(c, b, suite.TimeoutNormal)
	if err := object(e, `{"algorithm":"lower_bound","invariant":"first_ge","results":[0,2,4,0]}`); err != nil &&
		!codingTuplesMatch(e) {
		return fail(err.Error(), e)
	}
	return pass("算法描述及边界样例确定性正确；未执行生成代码", e)
}

func codingTuplesMatch(e suite.Evidence) bool {
	if valid(e.Result, "stop") != nil {
		return false
	}
	want := `{"algorithm":"lower_bound","invariant":"first_ge","results":[[[],3,0],[[1,2,4,4],4,2],[[1,2,4,4],5,4],[[1,2,4,4],0,0]]}`
	return object(e, want) == nil
}

func codeFix(c *suite.CaseCtx) suite.Outcome {
	b := request(`修复一个有限数据处理程序：对输入[3,1,2]先升序排序，再计算总和。仅输出JSON对象，唯一键ops是操作名称数组，可用名称只有sort_asc和sum；不要代码或结果。`)
	b["response_format"] = map[string]any{"type": "json_object"}
	e := invoke(c, b, suite.TimeoutNormal)
	if err := valid(e.Result, "stop"); err != nil {
		return fail(err.Error(), e)
	}
	var body map[string]json.RawMessage
	var ops []string
	if json.Unmarshal([]byte(e.Result.Content), &body) != nil || len(body) != 1 || json.Unmarshal(body["ops"], &ops) != nil || len(ops) != 2 {
		return fail("DSL格式或操作数错误", e)
	}
	values := []int{3, 1, 2}
	sum := 0
	for i, op := range ops {
		switch op {
		case "sort_asc":
			if i != 0 {
				return fail("排序位置错误", e)
			}
			sort.Ints(values)
		case "sum":
			if i != 1 {
				return fail("求和位置错误", e)
			}
			for _, v := range values {
				sum += v
			}
		default:
			return fail("非白名单DSL操作", e)
		}
	}
	if values[0] != 1 || values[1] != 2 || values[2] != 3 || sum != 6 {
		return fail("DSL实际执行验证失败", e)
	}
	return pass("白名单DSL实际排序及求和通过；未执行任意代码", e)
}
