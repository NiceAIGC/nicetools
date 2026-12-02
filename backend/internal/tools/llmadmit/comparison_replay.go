package llmadmit

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

const (
	comparisonBodyLimit   = 128 << 10
	comparisonOutputLimit = 8192
)

type comparisonRequest struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Protocol    string `json:"protocol"`
	Stream      bool   `json:"stream"`
	MaxTokens   int    `json:"max_tokens"`
	Reason      string `json:"reason,omitempty"`
	payload     []byte
	supplierURL string
}

func replayRequests(run Run, row CaseResult) []comparisonRequest {
	var evidence []suite.Evidence
	if json.Unmarshal([]byte(row.Evidence), &evidence) != nil {
		return nil
	}
	var requests []comparisonRequest
	evidenceHash := sha256Of(row.Evidence)
	for i, e := range evidence {
		request := replayRequest(run, e)
		request.ID = sha256Of(strconv.Itoa(i) + ":" + evidenceHash)
		request.Label = e.Label
		requests = append(requests, request)
	}
	return requests
}

func replayRequest(run Run, e suite.Evidence) comparisonRequest {
	fail := func(reason string) comparisonRequest { return comparisonRequest{Reason: reason} }
	base := strings.TrimSuffix(run.BaseURL, "/")
	root := strings.TrimSuffix(strings.TrimSuffix(base, "/v1"), "/anthropic")
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") ||
		u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return fail("原任务未保存可用的供应商地址")
	}
	var r comparisonRequest
	switch e.Result.Endpoint {
	case "/chat/completions":
		r.Protocol, r.supplierURL = "chat", base+"/chat/completions"
	case base + "/responses":
		r.Protocol, r.supplierURL = "responses", e.Result.Endpoint
	case base + "/messages", base + "/v1/messages", root + "/v1/messages", root + "/anthropic/v1/messages":
		r.Protocol, r.supplierURL = "messages", e.Result.Endpoint
	default:
		return fail("官方对照不支持此端点，或历史记录未保存实际端点")
	}
	if len(e.Request) == 0 || len(e.Request) > comparisonBodyLimit {
		return fail("请求体缺失或超过 128 KiB 对照预算")
	}
	decoder := json.NewDecoder(strings.NewReader(e.Request))
	decoder.UseNumber()
	var body map[string]any
	if !json.Valid([]byte(e.Request)) || decoder.Decode(&body) != nil || body == nil || body["model"] != run.Model {
		return fail("历史请求体不完整，或请求模型与原任务不一致")
	}
	r.payload, err = json.Marshal(body)
	if err != nil {
		return fail("历史请求体不能还原")
	}
	// Older reports did not record a wire digest. Their serialized body must
	// match the byte length the HTTP client actually sent.
	if e.Result.RequestSHA != "" {
		if sha256Of(string(r.payload)) != e.Result.RequestSHA {
			return fail("留档请求与原请求校验值不一致")
		}
	} else if size, _ := strconv.Atoi(e.Result.RequestHeaders["Content-Length"]); size <= 0 || size != len(r.payload) {
		return fail("历史请求只保存了摘要或截断内容")
	}
	if reason := unsafeReplayBody(body); reason != "" {
		return fail(reason)
	}
	if tools, _ := body["tools"].([]any); len(tools) > 0 {
		for _, tool := range tools {
			definition, _ := tool.(map[string]any)
			if definition["type"] != "function" {
				return fail("请求包含服务端内置工具，无法限制额外调用或计费")
			}
		}
	}
	if n, found := body["n"]; found && n != json.Number("1") {
		return fail("对照只允许单候选请求")
	}
	for _, limit := range []string{"max_tokens", "max_completion_tokens", "max_output_tokens"} {
		if n, exists := body[limit]; exists {
			value, ok := n.(json.Number)
			count, parseErr := value.Int64()
			if !ok || parseErr != nil || count < 1 || count > comparisonOutputLimit {
				return fail("原请求的输出预算无效或超过 8192 Token")
			}
			r.MaxTokens = max(r.MaxTokens, int(count))
		}
	}
	if r.MaxTokens == 0 {
		return fail("原请求未限定输出 Token，无法安全按原条件发起对照")
	}
	if stream, exists := body["stream"]; exists {
		var ok bool
		r.Stream, ok = stream.(bool)
		if !ok {
			return fail("原请求没有有效的 stream 参数")
		}
	}
	if r.Protocol != "chat" && r.Stream {
		return fail("当前 Responses、Messages 只支持非流式留档对照")
	}
	return r
}

func unsafeReplayBody(item any) string {
	switch v := item.(type) {
	case map[string]any:
		for key, child := range v {
			switch strings.ToLower(key) {
			case "previous_response_id", "conversation", "file_id", "container", "prompt_cache_key":
				return "原请求依赖供应商专属状态，无法在官方按同条件重放"
			case "authorization", "api_key", "apikey", "x-api-key", "access_token", "cookie":
				return "请求体含凭据字段"
			case "server_url":
				return "请求包含外部工具服务，禁止自动重放"
			}
			if reason := unsafeReplayBody(child); reason != "" {
				return reason
			}
		}
	case []any:
		for _, child := range v {
			if reason := unsafeReplayBody(child); reason != "" {
				return reason
			}
		}
	case string:
		if strings.Contains(v, "…[base64 ") || strings.HasPrefix(v, "ms://") || strings.HasPrefix(v, "file://") ||
			strings.HasPrefix(v, "http://") || strings.HasPrefix(v, "https://") {
			return "请求依赖远程媒体或截断的素材，不能按原条件重放"
		}
	}
	return ""
}

func callComparisonRequest(ctx context.Context, client *suite.Client, target suite.Target, r comparisonRequest, officialBase string) suite.CallResult {
	endpoint := r.supplierURL
	if officialBase != "" {
		switch r.Protocol {
		case "chat":
			target.BaseURL = officialBase
		case "responses":
			endpoint = officialBase + "/responses"
		case "messages":
			endpoint = strings.TrimSuffix(officialBase, "/v1") + "/anthropic/v1/messages"
		}
	}
	if r.Protocol == "chat" {
		return client.ReplayChat(ctx, target, r.payload, r.Stream, 40*time.Second)
	}
	return client.ReplayJSON(ctx, target, endpoint, r.payload, 40*time.Second, r.Protocol == "messages")
}
