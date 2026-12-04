package glm54

import (
	"crypto/rand"
	_ "embed"
	"encoding/base32"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

const chatDoc = "https://docs.z.ai/api-reference/llm/chat-completion.md"

// Request fixtures adapted from LLM Test Studio (Apache-2.0), revision ae79428.
// The fixture contains request data only. Requests and verdicts use NiceTools.
//
//go:embed studio_boundaries.json
var studioFixtures []byte

type studioBoundary struct {
	Source string          `json:"source"`
	Field  string          `json:"field"`
	Rule   string          `json:"rule"`
	Body   json.RawMessage `json:"body"`
}

func (b studioBoundary) id() string { return "G54-STUDIO-" + strings.ToUpper(b.Source) }

func studioBoundaries() []studioBoundary {
	var cases []studioBoundary
	if err := json.Unmarshal(studioFixtures, &cases); err != nil {
		panic(fmt.Errorf("decode embedded GLM boundary fixtures: %w", err))
	}
	return cases
}

func boundaryCases() []suite.Case {
	var cases []suite.Case
	for _, item := range studioBoundaries() {
		expect := "HTTP 400，结构化业务错误消息和 原生或兼容网关的参数类错误码。限流、鉴权、非 JSON 错误或接受无效输入均失败。"
		switch item.Rule {
		case "text":
			expect = "HTTP 200、stop、正文非空、usage 计量自洽。"
		case "length":
			expect = "HTTP 200、length 终态、输出计量恰为 1 Token。"
		case "request_id":
			expect = "HTTP 200、完整正文及有效 usage；request_id 回显只作观察，不要求与请求一致。"
		case "accept":
			expect = "HTTP 200 且无传输错误。官方实测接受该取值，本项只观察渠道是否同样接受。"
		}
		test := probe(item.id(), "边界 · "+item.Source, suite.GroupFormat, "验证 "+item.Field+" 的 GLM Chat Completions 契约",
			"POST /chat/completions，复现 LLM Test Studio GLM53-"+item.Source+"；实际请求体见证据。",
			expect, chatDoc, true, item.run)
		test.DefaultSkip = !defaultStudioBoundary(item.Source)
		cases = append(cases, test)
	}
	return cases
}

func defaultStudioBoundary(source string) bool {
	switch source {
	case "messages-missing", "messages-object", // 序列化漏字段或把数组变成对象
		"stream-type", "format-missing_type", // SSE 开关和 JSON 格式对象
		"tools-missing_function", // 转发不完整工具
		"max_tokens-one":
		return true
	default:
		return false
	}
}

func (b studioBoundary) run(c *suite.CaseCtx) suite.Outcome {
	var body map[string]any
	if err := json.Unmarshal(b.Body, &body); err != nil {
		return fail("读取边界请求失败")
	}
	if b.Rule == "request_id" {
		// The source case assumes a unique ID per request. Use the same length
		// as its fixture without reusing a fixed identifier across test runs.
		generator, _ := body["request_id"].(map[string]any)
		length, _ := generator["length"].(float64)
		if length != 6 && length != 64 {
			return fail("请求 ID 边界素材长度无效")
		}
		var random [40]byte
		if _, err := rand.Read(random[:]); err != nil {
			return fail("生成唯一请求 ID 失败")
		}
		body["request_id"] = base32.StdEncoding.EncodeToString(random[:])[:int(length)]
	}
	e := invoke(c, body, suite.TimeoutNormal)
	r := e.Result
	switch b.Rule {
	case "text":
		if err := valid(r, "stop"); err != nil {
			return fail(err.Error(), e)
		}
		if strings.TrimSpace(r.Content) == "" {
			return fail("正文为空", e)
		}
		return pass("有效边界值返回完整正文", e)
	case "length":
		if err := valid(r, "length"); err != nil {
			return fail(err.Error(), e)
		}
		if r.Usage.CompletionTokens != 1 {
			return fail(fmt.Sprintf("实际输出 %d Token，预算为 1", r.Usage.CompletionTokens), e)
		}
		return pass("长度截断和输出计量符合预算", e)
	case "request_id":
		if err := valid(r, "stop"); err != nil {
			return fail(err.Error(), e)
		}
		if strings.TrimSpace(r.Content) == "" {
			return fail("正文为空", e)
		}
		var envelope struct {
			RequestID string `json:"request_id"`
		}
		_ = json.Unmarshal([]byte(r.Raw), &envelope)
		want, _ := body["request_id"].(string)
		echoed := envelope.RequestID == want
		summary := "接受 request_id 边界长度；响应回显一致"
		if !echoed {
			summary = "接受 request_id 边界长度；响应未回显同一 request_id（观察）"
		}
		o := pass(summary, e)
		o.Metrics = map[string]any{"request_id_echoed": echoed}
		return o
	case "accept":
		if r.HTTPStatus != http.StatusOK || r.ErrKind != "" {
			return fail(fmt.Sprintf("官方实测接受该边界值；渠道返回 HTTP %d %s", r.HTTPStatus, r.ErrKind), e)
		}
		return pass("边界值被接受；官方实测接受，本项只观察兼容性", e)
	default:
		var envelope struct {
			Error struct {
				Code    json.RawMessage `json:"code"`
				Message string          `json:"message"`
			} `json:"error"`
		}
		err := json.Unmarshal([]byte(r.Raw), &envelope)
		code := strings.Trim(string(envelope.Error.Code), "\"")
		if err == nil && (r.HTTPStatus == http.StatusBadRequest || r.HTTPStatus == http.StatusUnprocessableEntity) &&
			strings.TrimSpace(envelope.Error.Message) != "" && boundaryParameterRejection(b.Field, code, envelope.Error.Message) {
			return pass("结构化参数错误 "+code, e)
		}
		return fail(fmt.Sprintf("%s 未得到预期的结构化参数拒绝（HTTP %d，业务码 %q）", b.Field, r.HTTPStatus, code), e)
	}
}

// boundaryParameterRejection accepts structured 4xx parameter errors without
// binding the suite to one gateway's code vocabulary. GLM's native 1210/1213/
// 1214 are always parameter errors; compatibility gateways use codes such as
// MissingParameter, InvalidParameter, invalid_request, VALIDATION_ERROR,
// INVALID_REQUEST_FORMAT or a literal "400", which need a message that still
// points at a malformed parameter. Unrelated 4xx errors must not pass.
func boundaryParameterRejection(field, code, message string) bool {
	code = strings.TrimSpace(code)
	lower := strings.ToLower(strings.TrimSpace(message))
	if lower == "" {
		return false
	}
	for _, unrelated := range []string{
		"unknown model", "invalid model", "model not found", "model does not exist",
		"unsupported model", "rate limit", "too many requests", "unauthorized",
		"authentication", "invalid api key", "invalid token", "token expired",
		"server error", "internal server", "upstream", "timeout", "deadline exceeded",
	} {
		if strings.Contains(lower, unrelated) {
			return false
		}
	}
	switch code {
	case "1210", "1213", "1214":
		return true
	}
	switch strings.ToLower(code) {
	case "missingparameter", "invalidparameter", "invalid_request",
		"validation_error", "invalid_request_format", "parameter_error",
		"bad_request", "400":
	default:
		return false
	}
	if mentionsBoundaryField(field, lower) || isBoundaryParseError(lower) {
		return true
	}
	for _, fragment := range []string{
		"parameter", "参数", "非法", "invalid", "mismatch", "illegal",
		"must be", "cannot be empty", "不能为空", "is required", "missing",
		"unknown variant", "cannot construct", "json parse", "deserialize",
		"not supported", "unsupported", "greater than", "at least",
	} {
		if strings.Contains(lower, fragment) {
			return true
		}
	}
	return false
}

func mentionsBoundaryField(field, message string) bool {
	field = strings.ToLower(strings.TrimSpace(field))
	if field == "" {
		return false
	}
	if strings.Contains(message, field) {
		return true
	}
	parts := strings.FieldsFunc(field, func(r rune) bool {
		return r == '.' || r == '_' || r == '[' || r == ']'
	})
	for _, part := range parts {
		if len(part) > 2 && strings.Contains(message, part) {
			return true
		}
	}
	return false
}

// isBoundaryParseError recognizes parser failures produced before a gateway's
// semantic validation (Go encoding/json, Java/Jackson deserialization, etc.).
func isBoundaryParseError(message string) bool {
	message = strings.ToLower(strings.TrimSpace(message))
	return strings.HasPrefix(message, "json: cannot unmarshal ") ||
		(strings.HasPrefix(message, "field ") && strings.HasSuffix(message, " is required"))
}
