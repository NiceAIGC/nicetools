package k3

import (
	"encoding/json"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func customerRegressionCases(pro bool) []suite.Case {
	return []suite.Case{
		{ID: "M-63", Name: "JSON Partial 续写（非流式与 SSE）", Group: suite.GroupFormat, Level: suite.LevelRecord, DefaultSkip: true, Run: func(c *suite.CaseCtx) suite.Outcome { return jsonPartial(c, pro) },
			Doc: suite.CaseDoc{Purpose: "发现网关丢弃 partial 或重复前缀", Method: "Chat 末条助手消息固定 JSON 前缀，分别发送流式和非流式请求。", Expect: "只拼接最终正文。两种模式还原唯一 answer=PARIS 的 JSON 对象，SSE 正常结束。", Ref: "Kimi Partial Mode"}},
		{ID: "M-64", Name: "嵌套工具参数与无效 Schema 引用", Group: suite.GroupFormat, Level: suite.LevelRecord, DefaultSkip: true, Run: func(c *suite.CaseCtx) suite.Outcome { return nestedToolSchema(c, pro) },
			Doc: suite.CaseDoc{Purpose: "验证嵌套参数的流式组装，单独记录悬空引用的拒绝行为", Method: "Chat required 调用一项工具；正例要求嵌套参数，负例只替换为未定义的本地引用。", Expect: "正例正常结束，工具名和 ID 完整，拼接参数含 city.name=Paris。负例需取得可归因的 Schema 错误；错误文案和固定拒绝码不设硬门槛。", Ref: "Kimi Tool Calls"}},
	}
}

func completeCustomerStream(r suite.CallResult) bool {
	a := r.StreamAudit
	return a != nil && a.Done && a.Finished && len(a.Issues) == 0
}

func jsonPartial(c *suite.CaseCtx, pro bool) suite.Outcome {
	const prefix = "{\"answer\":"
	var evidence []suite.Evidence
	pending := ""
	for _, stream := range []bool{false, true} {
		body := map[string]any{
			"messages": []any{
				map[string]any{"role": "user", "content": "Return exactly the JSON object {\"answer\":\"PARIS\"}. Continue from the given prefix."},
				map[string]any{"role": "assistant", "content": prefix, "partial": true},
			},
			"max_completion_tokens": 512, "stream": stream,
		}
		if pro {
			body["reasoning_effort"] = "low"
		}
		var r suite.CallResult
		if stream {
			r = c.Client.ChatStreamAudit(c, c.Target, body)
		} else {
			r = c.Client.Chat(c, c.Target, body, suite.TimeoutNormal)
		}
		label := "JSON Partial 非流式"
		if stream {
			label = "JSON Partial SSE"
		}
		evidence = append(evidence, ev(label, body, r, 0))
		if unavailableResponse(r) || r.FinishReason == "length" {
			pending = label + " 未取得完整正文样本"
			continue
		}
		var parsed map[string]any
		if !completeChatText(r) || (stream && !completeCustomerStream(r)) ||
			json.Unmarshal([]byte(prefix+r.Content), &parsed) != nil || len(parsed) != 1 || parsed["answer"] != "PARIS" {
			return protocolFailure(label+" 的正文不能与前缀拼成目标 JSON，或 SSE 缺失终态", evidence...)
		}
	}
	if pending != "" {
		return pendingAudit(pending, evidence...)
	}
	return pass("流式与非流式均可拼成目标 JSON", nil, evidence...)
}

func nestedToolSchema(c *suite.CaseCtx, pro bool) suite.Outcome {
	body := func(invalid, stream bool) map[string]any {
		name := map[string]any{"type": "string"}
		if invalid {
			name = map[string]any{"$ref": "#/$defs/missing"}
		}
		city := map[string]any{"type": "object", "properties": map[string]any{"name": name}, "required": []string{"name"}}
		parameters := map[string]any{"type": "object", "properties": map[string]any{"city": city}, "required": []string{"city"}}
		tools := []any{map[string]any{"type": "function", "function": map[string]any{
			"name": "lookup", "description": "Look up a city by name", "parameters": parameters,
		}}}
		request := map[string]any{"messages": userMsg("Call lookup with city.name exactly Paris."), "tools": tools, "tool_choice": "required",
			"max_completion_tokens": 512, "stream": stream}
		if pro {
			request["reasoning_effort"] = "low"
		}
		return request
	}
	positive := body(false, true)
	resp := c.Client.Chat(c, c.Target, positive, suite.TimeoutNormal)
	evidence := []suite.Evidence{ev("嵌套工具流式正例", positive, resp, 0)}
	if unavailableResponse(resp) || resp.FinishReason == "length" {
		return pendingAudit("未取得嵌套工具的完整流式样本", evidence...)
	}
	var args struct{ City struct{ Name string } }
	ok := len(resp.ToolCalls) == 1 && resp.ToolCalls[0].Name == "lookup" && resp.ToolCalls[0].ID != "" &&
		json.Unmarshal([]byte(resp.ToolCalls[0].Arguments), &args) == nil && args.City.Name == "Paris"
	if resp.HTTPStatus != 200 || resp.ErrKind != "" || resp.FinishReason != "tool_calls" || !completeCustomerStream(resp) || !ok {
		return protocolFailure("嵌套 tool_calls 未正确组装，缺少终态、ID、工具名或 city.name", evidence...)
	}
	negative := body(true, false)
	bad := c.Client.Chat(c, c.Target, negative, suite.TimeoutNormal)
	evidence = append(evidence, ev("无效 Schema 引用负例", negative, bad, 0))
	var envelope struct{ Error struct{ Message string } }
	_ = json.Unmarshal([]byte(bad.Raw), &envelope)
	message := strings.ToLower(envelope.Error.Message)
	if (bad.HTTPStatus == 400 || bad.HTTPStatus == 422) && (strings.Contains(message, "$ref") || strings.Contains(message, "$defs") ||
		strings.Contains(message, "schema") || strings.Contains(message, "reference") || strings.Contains(message, "引用")) {
		return pass("嵌套分片参数正确；悬空引用得到结构化 Schema 拒绝", nil, evidence...)
	}
	return pendingAudit("嵌套工具正例已通过；无效引用的回包不足以确认是否按 Schema 拒绝", evidence...)
}
