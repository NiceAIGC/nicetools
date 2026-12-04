package glm54

import (
	"bufio"
	"encoding/json"
	"fmt"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

// audit examines the same captured wire response; it never sends a second request.
// suite.Client remains responsible for content/reasoning/tool fragment assembly.
func audit(r suite.CallResult) (bool, error) {
	if r.RawSHA == "" || strings.Contains(r.Raw, "…[truncated]") {
		return false, fmt.Errorf("SSE原文未完整保留")
	}
	scanner := bufio.NewScanner(strings.NewReader(r.Raw))
	scanner.Buffer(make([]byte, 4096), suite.RawCap)
	var data strings.Builder
	done, finished, tailUsage, fragmented := false, false, false, false
	parts := map[int]int{}
	flush := func() error {
		if data.Len() == 0 {
			return nil
		}
		raw := strings.TrimSpace(data.String())
		data.Reset()
		if done {
			return fmt.Errorf("DONE后有数据")
		}
		if raw == "[DONE]" {
			done = true
			return nil
		}
		var frame struct {
			Choices *[]struct {
				Delta struct {
					Content   string `json:"content"`
					Reasoning string `json:"reasoning_content"`
					Tools     []struct {
						Index    int `json:"index"`
						Function struct {
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
				Finish string `json:"finish_reason"`
			} `json:"choices"`
			Usage *suite.Usage    `json:"usage"`
			Error json.RawMessage `json:"error"`
		}
		if json.Unmarshal([]byte(raw), &frame) != nil {
			return fmt.Errorf("无效SSE JSON")
		}
		if len(frame.Error) > 0 && string(frame.Error) != "null" {
			return fmt.Errorf("SSE流内错误")
		}
		if frame.Choices == nil {
			return fmt.Errorf("SSE缺少choices")
		}
		for _, ch := range *frame.Choices {
			if finished && (ch.Delta.Content != "" || ch.Delta.Reasoning != "" || len(ch.Delta.Tools) > 0 || ch.Finish != "") {
				return fmt.Errorf("终态后增量或重复终态")
			}
			for _, tc := range ch.Delta.Tools {
				if tc.Function.Arguments != "" {
					parts[tc.Index]++
					if parts[tc.Index] > 1 {
						fragmented = true
					}
				}
			}
			if ch.Finish != "" {
				finished = true
			}
		}
		if frame.Usage != nil {
			if !finished {
				return fmt.Errorf("usage仅出现在终态之前")
			}
			tailUsage = true
		}
		return nil
	}
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if err := flush(); err != nil {
				return fragmented, err
			}
			continue
		}
		if v, ok := strings.CutPrefix(line, "data:"); ok {
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimPrefix(v, " "))
		}
	}
	if err := flush(); err != nil {
		return fragmented, err
	}
	if scanner.Err() != nil {
		return fragmented, scanner.Err()
	}
	if !done || !finished || !tailUsage {
		return fragmented, fmt.Errorf("SSE缺少DONE、终态或尾usage")
	}
	return fragmented, nil
}

func definitions() []any {
	out := []any{}
	for _, name := range []string{"add", "multiply"} {
		out = append(out, map[string]any{"type": "function", "function": map[string]any{"name": name, "description": "Deterministic local integer " + name, "parameters": map[string]any{"type": "object", "properties": map[string]any{"a": map[string]any{"type": "integer"}, "b": map[string]any{"type": "integer"}}, "required": []string{"a", "b"}, "additionalProperties": false}}})
	}
	return out
}
func operands(tc suite.ToolCall) (int, int, error) {
	var args map[string]json.RawMessage
	if json.Unmarshal([]byte(tc.Arguments), &args) != nil || len(args) != 2 {
		return 0, 0, fmt.Errorf("工具参数非精确二字段JSON")
	}
	var a, b int
	if json.Unmarshal(args["a"], &a) != nil || json.Unmarshal(args["b"], &b) != nil {
		return 0, 0, fmt.Errorf("工具参数必须为整数")
	}
	if tc.ID == "" || (tc.Name != "add" && tc.Name != "multiply") {
		return 0, 0, fmt.Errorf("工具ID缺失或未声明工具名")
	}
	return a, b, nil
}
func toolLoop(c *suite.CaseCtx, streaming, multiple, agent bool) suite.Outcome {
	prompt := "必须调用add工具计算19+23，然后仅回答42。"
	if multiple {
		prompt = `必须分别调用add计算19+23及multiply计算6乘7。使用工具结果，仅输出JSON对象 {"sum":42,"product":42}。`
	}
	if agent {
		prompt = "必须先调用add计算19+23；拿到真实工具结果后才调用multiply将这个结果乘2；最终仅回答84。"
	}
	b := request(prompt)
	b["tools"] = definitions()
	b["tool_choice"] = "auto"
	b["stream"] = streaming
	if streaming {
		b["tool_stream"] = true
		b["stream_options"] = map[string]any{"include_usage": true}
	}
	messages := b["messages"].([]any)
	evidence := []suite.Evidence{}
	seen := map[string]bool{}
	added, multiplied, fragments, reasoningSeen := false, false, false, false
	for round := 0; round < 6; round++ {
		if c.CheckControl != nil {
			if err := c.CheckControl(); err != nil {
				return fail("任务控制中止："+err.Error(), evidence...)
			}
		}
		b["messages"] = messages
		e := invoke(c, b, suite.TimeoutNormal)
		e.Label = fmt.Sprintf("工具闭环 round %d", round+1)
		evidence = append(evidence, e)
		r := e.Result
		if r.HTTPStatus != 200 || r.ErrKind != "" {
			return fail("工具请求失败", evidence...)
		}
		if streaming {
			fragment, err := audit(r)
			if err != nil {
				return fail(err.Error(), evidence...)
			}
			fragments = fragments || fragment
		}
		if r.FinishReason == "stop" {
			if len(r.ToolCalls) > 0 {
				return fail("stop终态带工具调用，未执行", evidence...)
			}
			if !added || ((multiple || agent) && !multiplied) {
				return fail("缺少实际工具执行", evidence...)
			}
			var err error
			if multiple {
				err = object(e, `{"sum":42,"product":42}`)
			} else if agent {
				err = exact(e, "84")
			} else {
				err = exact(e, "42")
			}
			if err != nil {
				return fail(err.Error(), evidence...)
			}
			if streaming && !fragments {
				return insufficient("闭环成功，但本次未观察参数跨chunk分片", evidence...)
			}
			summary := "确定性工具闭环通过；仅本机整数运算，原样回放推理"
			if !reasoningSeen {
				summary = "确定性工具闭环通过；工具轮未提供 reasoning_content，按空推理回放（观察）"
			}
			o := pass(summary, evidence...)
			o.Metrics = map[string]any{"reasoning_present": reasoningSeen}
			return o
		}
		// Do not execute any tool on length, content_filter, errors or unknown finish reasons.
		if err := valid(r, "tool_calls"); err != nil {
			return fail(err.Error()+"；未执行本轮工具", evidence...)
		}
		if len(r.ToolCalls) == 0 {
			return fail("tool_calls终态无调用", evidence...)
		}
		if r.Reasoning != "" {
			reasoningSeen = true
		}
		wire := []any{}
		results := []any{}
		stageAdded, stageMultiplied := added, multiplied
		for _, tc := range r.ToolCalls {
			a, v, err := operands(tc)
			if err != nil {
				return fail(err.Error(), evidence...)
			}
			if seen[tc.ID] {
				return fail("重复tool_call_id", evidence...)
			}
			seen[tc.ID] = true
			expected := false
			value := 0
			if tc.Name == "add" && !stageAdded && a == 19 && v == 23 {
				expected = true
				value = a + v
				stageAdded = true
			}
			if tc.Name == "multiply" && !stageMultiplied {
				if multiple && a == 6 && v == 7 {
					expected = true
					value = a * v
					stageMultiplied = true
				}
				// agent multiplication must depend on a tool result from a previous round.
				if agent && added && a == 42 && v == 2 {
					expected = true
					value = a * v
					stageMultiplied = true
				}
			}
			if !expected {
				return fail("工具参数/依赖顺序不符合确定性任务；未执行", evidence...)
			}
			wire = append(wire, map[string]any{"id": tc.ID, "type": "function", "function": map[string]any{"name": tc.Name, "arguments": tc.Arguments}})
			results = append(results, map[string]any{"role": "tool", "tool_call_id": tc.ID, "content": fmt.Sprintf(`{"value":%d}`, value)})
		}
		added, multiplied = stageAdded, stageMultiplied
		messages = append(messages, map[string]any{"role": "assistant", "content": r.Content, "reasoning_content": r.Reasoning, "tool_calls": wire})
		messages = append(messages, results...)
	}
	return fail("在6轮执行预算内未闭环", evidence...)
}
