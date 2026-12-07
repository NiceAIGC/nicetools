package glm54

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"nicetools/backend/internal/tools/llmadmit/suite"
)

func wireReply(w http.ResponseWriter, content, reasoning, finish string, calls []map[string]any, prompt, cached int, stream bool) {
	usage := map[string]any{"prompt_tokens": prompt, "completion_tokens": 8, "total_tokens": prompt + 8, "prompt_tokens_details": map[string]any{"cached_tokens": cached}}
	if !stream {
		msg := map[string]any{"content": content, "reasoning_content": reasoning}
		if calls != nil {
			msg["tool_calls"] = calls
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"model": "glm-5.4", "choices": []any{map[string]any{"message": msg, "finish_reason": finish}}, "usage": usage})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	frame := func(v any) { b, _ := json.Marshal(v); fmt.Fprintf(w, "data: %s\n\n", b) }
	frame(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": content, "reasoning_content": reasoning}}}})
	if prompt >= 4000 {
		w.(http.Flusher).Flush()
		time.Sleep(2 * time.Millisecond)
	}
	for index, call := range calls {
		f := call["function"].(map[string]any)
		args := f["arguments"].(string)
		cut := len(args) / 2
		for part, s := range []string{args[:cut], args[cut:]} {
			tc := map[string]any{"index": index, "function": map[string]any{"arguments": s}}
			if part == 0 {
				tc["id"] = call["id"]
				tc["type"] = "function"
				tc["function"].(map[string]any)["name"] = f["name"]
			}
			frame(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"tool_calls": []any{tc}}}}})
		}
	}
	frame(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{}, "finish_reason": finish}}})
	frame(map[string]any{"choices": []any{}, "usage": usage})
	fmt.Fprint(w, "data: [DONE]\n\n")
}
func tc(id, name, args string) map[string]any {
	return map[string]any{"id": id, "type": "function", "function": map[string]any{"name": name, "arguments": args}}
}

func TestAllCasesMakeRealRequestsAndEvidence(t *testing.T) {
	boundaries := make(map[string]studioBoundary)
	for _, item := range studioBoundaries() {
		boundaries[item.id()] = item
	}
	for _, test := range Suite().Cases {
		t.Run(test.ID, func(t *testing.T) {
			var count atomic.Int32
			withServer(t, func(w http.ResponseWriter, r *http.Request) {
				count.Add(1)
				if r.Method != "POST" || r.URL.Path != "/chat/completions" {
					t.Errorf("wrong endpoint %s %s", r.Method, r.URL.Path)
				}
				var b map[string]any
				if json.NewDecoder(r.Body).Decode(&b) != nil {
					t.Error("request malformed")
					http.Error(w, "bad", 400)
					return
				}
				if b["model"] != "glm-5.4" {
					t.Error("model")
				}
				if boundary, ok := boundaries[test.ID]; ok {
					assertStudioBoundaryWire(t, w, boundary, b)
					return
				}
				if test.ID == "G54-STREAM-CHUNK-USAGE" {
					w.Header().Set("Content-Type", "text/event-stream")
					usage := map[string]any{"prompt_tokens": 20, "completion_tokens": 3, "total_tokens": 23}
					frame := func(v any) { raw, _ := json.Marshal(v); fmt.Fprintf(w, "data: %s\n\n", raw) }
					for _, part := range []string{"O", "K"} {
						frame(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": part}}}, "usage": usage})
					}
					frame(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{}, "finish_reason": "stop"}}, "usage": usage})
					fmt.Fprint(w, "data: [DONE]\n\n")
					return
				}
				if test.ID == "G54-STREAM-ERROR-CONTENT-TYPE" {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(400)
					fmt.Fprint(w, `{"error":{"code":1210,"message":"max_tokens invalid"}}`)
					return
				}
				msgs := b["messages"].([]any)
				stream, _ := b["stream"].(bool)
				content, reason, finish := "GLM54_OK", " reasoning\nverbatim \t", "stop"
				var calls []map[string]any
				prompt, cached := 100, 0
				if size, ok := strings.CutPrefix(test.ID, "GLM-B-"); ok {
					k, _ := strconv.Atoi(strings.TrimSuffix(size, "K"))
					prompt = k * 1000
					time.Sleep(2 * time.Millisecond)
				}
				switch test.ID {
				case "G54-JSON":
					content = `{"sum":42,"label":"glm54"}`
				case "G54-SYSTEM":
					content = "SYSTEM_OK"
				case "G54-STREAM-THINK":
					content = "323"
				case "G54-THINK":
					content = "323"
					if effort, _ := b["reasoning_effort"].(string); effort != "low" && effort != "high" && effort != "max" {
						t.Error("effort")
					}
				case "G54-THINK-DISABLED":
					w.WriteHeader(400)
					fmt.Fprint(w, `{"error":{"code":1210,"message":"thinking disabled is unsupported"}}`)
					return
				case "G54-REPLAY":
					content = "323"
					if len(msgs) > 1 {
						a := msgs[1].(map[string]any)
						if a["reasoning_content"] != reason {
							t.Error("reasoning modified")
						}
						content = "646"
					}
				case "G54-CODE-FIX":
					content = `{"ops":["sort_asc","sum"]}`
				case "G54-CODING":
					content = `{"algorithm":"lower_bound","invariant":"first_ge","results":[0,2,4,0]}`
				case "G54-TOOLS", "G54-TOOL-STREAM", "G54-MULTI-TOOLS", "G54-AGENT":
					toolResults := 0
					for _, m := range msgs {
						m := m.(map[string]any)
						if m["role"] == "assistant" && m["reasoning_content"] != reason {
							t.Error("tool reasoning modified")
						}
						if m["role"] == "tool" {
							toolResults++
							if m["content"] != `{"value":42}` && m["content"] != `{"value":84}` {
								t.Errorf("not actual deterministic result %v", m)
							}
						}
					}
					if toolResults == 0 {
						finish = "tool_calls"
						content = ""
						calls = []map[string]any{tc("a1", "add", `{"a":19,"b":23}`)}
						if test.ID == "G54-MULTI-TOOLS" {
							calls = append(calls, tc("m1", "multiply", `{"a":6,"b":7}`))
						}
					} else if test.ID == "G54-AGENT" && toolResults == 1 {
						finish = "tool_calls"
						content = ""
						calls = []map[string]any{tc("m2", "multiply", `{"a":42,"b":2}`)}
					} else {
						content = "42"
						if test.ID == "G54-AGENT" {
							content = "84"
						}
						if test.ID == "G54-MULTI-TOOLS" {
							content = `{"sum":42,"product":42}`
						}
					}
				case "GLM-I":
					content = "RED-LEFT BLUE-RIGHT"
					parts := msgs[0].(map[string]any)["content"].([]any)
					if parts[0].(map[string]any)["type"] != "image_url" {
						t.Error("image wire")
					}
				case "GLM-I-MULTI":
					content = "RED-BLUE;BLUE-RED"
					if len(msgs[0].(map[string]any)["content"].([]any)) != 3 {
						t.Error("missing second image")
					}
				case "GLM-V":
					parts := msgs[0].(map[string]any)["content"].([]any)
					text := ""
					for _, part := range parts {
						if m, ok := part.(map[string]any); ok && m["type"] == "text" {
							text, _ = m["text"].(string)
						}
					}
					if strings.Contains(text, "变化顺序") {
						content = "RED,BLUE,GREEN"
					} else {
						content = "RED"
					}
				case "GLM-F-URL", "GLM-F-CHAT":
					content = "GLM54 DOC ALPHA"
					kind := "file"
					if test.ID == "GLM-F-URL" {
						kind = "file_url"
					}
					if msgs[0].(map[string]any)["content"].([]any)[0].(map[string]any)["type"] != kind {
						t.Error("file wire")
					}
				case "G54-CACHE":
					if count.Load() > 1 {
						cached = 40
					}
				case "G54-CONTEXT-1M":
					prompt = 950100
					content = "GLM54_BEGIN_A7,GLM54_MIDDLE_B8,GLM54_END_C9"
					if len(msgs[0].(map[string]any)["content"].(string)) < 2500000 {
						t.Error("context not actually sent")
					}
				case "G54-LONG-OUTPUT":
					items := make([]int, 10000)
					for i := range items {
						items[i] = i
					}
					raw, _ := json.Marshal(map[string]any{"items": items})
					content = string(raw)
				}
				wireReply(w, content, reason, finish, calls, prompt, cached, stream)
			}, func(c *suite.CaseCtx) {
				c.MediaURL = func(name string) string { return "https://fixture.example/" + name }
				o := test.Run(c)
				if count.Load() == 0 || len(o.Evidence) == 0 {
					t.Fatal("case performed no request or has no evidence")
				}
				if o.Status != suite.StatusPassed {
					t.Fatalf("positive mock %s: %+v", test.ID, o)
				}
			})
		})
	}
}

func assertStudioBoundaryWire(t *testing.T, w http.ResponseWriter, boundary studioBoundary, body map[string]any) {
	t.Helper()
	var fixture map[string]any
	if err := json.Unmarshal(boundary.Body, &fixture); err != nil {
		t.Fatal(err)
	}
	fixture["model"] = "glm-5.4"
	if boundary.Rule == "request_id" {
		got, ok := body["request_id"].(string)
		length := fixture["request_id"].(map[string]any)["length"].(float64)
		if !ok || len(got) != int(length) {
			t.Errorf("request ID was not generated at the required length: %q", got)
		}
		fixture["request_id"] = got
	}
	want, _ := json.Marshal(fixture)
	got, _ := json.Marshal(body)
	if string(got) != string(want) {
		t.Errorf("wire request differs from the source fixture: got %s, want %s", got, want)
	}
	switch boundary.Rule {
	case "reject":
		w.WriteHeader(400)
		fmt.Fprint(w, `{"error":{"code":1210,"message":"invalid parameter"}}`)
	case "length":
		fmt.Fprint(w, `{"choices":[{"message":{"role":"assistant","content":""},"finish_reason":"length"}],"usage":{"prompt_tokens":20,"completion_tokens":1,"total_tokens":21}}`)
	case "request_id":
		fmt.Fprintf(w, `{"request_id":%q,"choices":[{"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":1,"total_tokens":21}}`, body["request_id"])
	default:
		wireReply(w, "GLM_OK", "", "stop", nil, 20, 0, false)
	}
}

func TestStudioBoundaryRejectsUnrelatedErrors(t *testing.T) {
	for _, response := range []struct {
		status int
		body   string
	}{
		{401, `{"error":{"code":1210,"message":"not authorized"}}`},
		{429, `{"error":{"code":1210,"message":"rate limited"}}`},
		{500, `{"error":{"code":1210,"message":"server error"}}`},
		{400, `{"error":{"code":1301,"message":"unrelated error"}}`},
		{400, "<html>Bad request</html>"},
		{400, `{"error":{"code":"InvalidParameter","message":"unknown model"}}`},
		{400, `{"error":{"code":"invalid_request","message":"unknown model"}}`},
		{400, `{"error":{"code":"VALIDATION_ERROR","message":"unknown model"}}`},
		{400, `{"error":{"code":"INVALID_REQUEST_FORMAT","message":"unknown model"}}`},
		{200, `{"choices":[{"message":{"content":"accepted invalid input"},"finish_reason":"stop"}]}`},
	} {
		withServer(t, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(response.status)
			fmt.Fprint(w, response.body)
		}, func(c *suite.CaseCtx) {
			for _, item := range studioBoundaries() {
				if item.Source == "messages-empty" {
					out := item.run(c)
					if out.Status != suite.StatusFailed || len(out.Evidence) != 1 {
						t.Fatalf("unrelated error should fail with one evidence entry: %+v", out)
					}
					return
				}
			}
			t.Fatal("messages-empty fixture missing")
		})
	}
}

func TestNegativeEvidenceNotPassed(t *testing.T) {
	for _, which := range []string{"json", "business-error", "reasoning", "cache-missing", "cache-zero", "cache-conflict", "media-wrong", "tool-length", "sse-postdone"} {
		t.Run(which, func(t *testing.T) {
			var requests atomic.Int32
			withServer(t, func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				switch which {
				case "business-error":
					fmt.Fprint(w, `{"error":{"message":"failure"},"choices":[{"message":{"content":"GLM54_OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":8,"total_tokens":18}}`)
				case "json":
					wireReply(w, `{"sum":"42","label":"glm54"}`, "r", "stop", nil, 100, 0, false)
				case "reasoning":
					wireReply(w, "323", "", "stop", nil, 100, 0, false)
				case "media-wrong":
					wireReply(w, "BLUE", "r", "stop", nil, 100, 0, false)
				case "cache-missing", "cache-conflict":
					fmt.Fprint(w, `{"choices":[{"message":{"content":"GLM54_OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":8,"total_tokens":108,"cached_tokens":90}}`)
				case "cache-zero":
					wireReply(w, "GLM54_OK", "r", "stop", nil, 100, 0, false)
				case "tool-length":
					wireReply(w, "", "r", "length", []map[string]any{tc("a1", "add", `{"a":19,"b":23}`)}, 100, 0, false)
				case "sse-postdone":
					wireReply(w, "GLM54_OK", "r", "stop", nil, 100, 0, true)
					fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"BAD\"}}]}\n\n")
				}
			}, func(c *suite.CaseCtx) {
				var o suite.Outcome
				c.MediaURL = func(string) string { return "https://fixture.example/video.mp4" }
				switch which {
				case "business-error":
					o = simple(c)
				case "json":
					o = jsonObject(c)
				case "reasoning":
					o = thinkingTiers(c)
				case "media-wrong":
					o = video(c)
				case "tool-length":
					o = toolLoop(c, false, false, false)
				case "sse-postdone":
					o = stream(c)
				default:
					o = cache(c)
				}
				if o.Status == suite.StatusPassed {
					t.Fatalf("negative passed: %+v", o)
				}
				if len(o.Evidence) == 0 || requests.Load() == 0 {
					t.Fatal("missing real evidence")
				}
				if which == "tool-length" && requests.Load() != 1 {
					t.Fatal("length tool was executed/replayed")
				}
			})
		})
	}
}

func TestBoundaryProductionRejectionReplay(t *testing.T) {
	for _, sample := range []struct{ source, body string }{
		{"thinking-type", `{"error":{"code":"MissingParameter","message":"missing thinking.type parameter"}}`},
		{"max_tokens-zero", `{"error":{"code":"InvalidParameter","message":"max_completion_tokens must be greater than 0"}}`},
		{"messages-empty", `{"error":{"code":"invalid_request","message":"field messages is required"}}`},
		{"messages-object", `{"error":{"code":"invalid_request","message":"json: cannot unmarshal object into Go struct field messages"}}`},
		{"thinking-type", `{"error":{"code":"VALIDATION_ERROR","message":"***.type must be enabled, adaptive, or disabled"}}`},
		{"message-user-content_type", `{"error":{"code":"INVALID_REQUEST_FORMAT","message":"Invalid request: messages[0]: data did not match any variant"}}`},
		{"stop-type", `{"error":{"code":"400","message":"JSON parse error: Cannot construct instance of java.util.ArrayList"}}`},
	} {
		withServer(t, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(400)
			fmt.Fprint(w, sample.body)
		}, func(c *suite.CaseCtx) {
			for _, item := range studioBoundaries() {
				if item.Source == sample.source {
					if got := item.run(c); got.Status != suite.StatusPassed {
						t.Fatalf("structured parameter rejection: %s", got.Summary)
					}
					return
				}
			}
			t.Fatal("production replay fixture missing")
		})
	}
}

func TestVideoOrderToleratesSpacing(t *testing.T) {
	for _, tc := range []struct {
		content string
		pass    bool
	}{
		{"RED,BLUE,GREEN", true},
		{"RED, BLUE, GREEN", true},
		{"RED, BLUE, GREEN.", true},
		{"BLUE,RED,GREEN", false},
	} {
		withServer(t, func(w http.ResponseWriter, _ *http.Request) {
			wireReply(w, tc.content, "", "stop", nil, 20, 0, false)
		}, func(c *suite.CaseCtx) {
			c.MediaURL = func(name string) string { return "https://fixture.example/" + name }
			got := videoOrder(c)
			if (got.Status == suite.StatusPassed) != tc.pass {
				t.Fatalf("content %q: %+v", tc.content, got)
			}
		})
	}
}

func TestStreamChunkUsageRejectsTailOnly(t *testing.T) {
	withServer(t, func(w http.ResponseWriter, _ *http.Request) {
		wireReply(w, "OK", "", "stop", nil, 20, 0, true)
	}, func(c *suite.CaseCtx) {
		if got := streamChunkUsage(c); got.Status != suite.StatusFailed {
			t.Fatalf("tail-only usage must fail: %+v", got)
		}
	})
}

func TestStreamErrorContentTypeRejectsSSEFlag(t *testing.T) {
	withServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(400)
		fmt.Fprint(w, `{"error":{"code":1210,"message":"invalid"}}`)
	}, func(c *suite.CaseCtx) {
		if got := streamErrorContentType(c); got.Status != suite.StatusFailed {
			t.Fatalf("SSE content type on JSON error must fail: %+v", got)
		}
	})
}

func TestBoundaryAcceptRequiresHTTP200(t *testing.T) {
	var item *studioBoundary
	for _, candidate := range studioBoundaries() {
		if candidate.Source == "tool_choice-none" {
			c := candidate
			item = &c
			break
		}
	}
	if item == nil || item.Rule != "accept" {
		t.Fatalf("accept fixture missing: %+v", item)
	}
	withServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(400)
		fmt.Fprint(w, `{"error":{"code":"INVALID_REQUEST_FORMAT","message":"top_p must be in (0, 1]"}}`)
	}, func(c *suite.CaseCtx) {
		if got := item.run(c); got.Status != suite.StatusFailed {
			t.Fatalf("accepting a rejected official value must fail: %+v", got)
		}
	})
}

func TestBoundaryRequestIDWithoutEchoIsObservation(t *testing.T) {
	var item *studioBoundary
	for _, candidate := range studioBoundaries() {
		if candidate.Source == "request_id-length_6" {
			c := candidate
			item = &c
			break
		}
	}
	if item == nil {
		t.Fatal("request_id fixture missing")
	}
	withServer(t, func(w http.ResponseWriter, _ *http.Request) {
		wireReply(w, "GLM_OK", "", "stop", nil, 20, 0, false)
	}, func(c *suite.CaseCtx) {
		got := item.run(c)
		if got.Status != suite.StatusPassed {
			t.Fatalf("length acceptance without echo should pass: %+v", got)
		}
		if got.Metrics["request_id_echoed"] != false {
			t.Fatalf("echo metric missing: %+v", got.Metrics)
		}
	})
}

func TestCodingTupleResult(t *testing.T) {
	for _, index := range []int{2, 3} {
		withServer(t, func(w http.ResponseWriter, _ *http.Request) {
			wireReply(w, fmt.Sprintf(`{"algorithm":"lower_bound","invariant":"first_ge","results":[[[],3,0],[[1,2,4,4],4,%d],[[1,2,4,4],5,4],[[1,2,4,4],0,0]]}`, index), "", "stop", nil, 20, 0, false)
		}, func(c *suite.CaseCtx) {
			if got := coding(c); (got.Status == suite.StatusPassed) != (index == 2) {
				t.Fatalf("index %d: %s", index, got.Summary)
			}
		})
	}
}
