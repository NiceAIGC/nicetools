package suite

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"
)

// StreamAudit is collected only by bounded admission protocol probes.
type StreamAudit struct {
	Done        bool            `json:"done"`
	Finished    bool            `json:"finished"`
	Frames      int             `json:"frames"`
	FinalUsage  json.RawMessage `json:"final_usage,omitempty"`
	Issues      []string        `json:"issues,omitempty"`
	TailChecked bool            `json:"tail_checked"`
}

func (c *Client) ChatStreamAudit(ctx context.Context, target Target, body map[string]any) CallResult {
	if _, ok := body["model"]; !ok {
		body["model"] = target.Model
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return CallResult{ErrKind: "client", ErrMsg: err.Error()}
	}
	r := c.doChat(ctx, target, bytes.NewReader(payload), int64(len(payload)), true, TimeoutNormal, true)
	r.RequestSHA = fmt.Sprintf("%x", sha256.Sum256(payload))
	return r
}

func (c *Client) ReplayChat(ctx context.Context, target Target, payload []byte, stream bool, timeout time.Duration) CallResult {
	return c.doChat(ctx, target, bytes.NewReader(payload), int64(len(payload)), stream, timeout, stream)
}

func readAuditedSSE(body io.Reader, cancel context.CancelFunc, r *CallResult, start time.Time) {
	var raw bytes.Buffer
	limited := &io.LimitedReader{R: body, N: RawCap + 1}
	scanner := bufio.NewScanner(io.TeeReader(limited, &raw))
	scanner.Buffer(make([]byte, 4096), RawCap)
	audit := &StreamAudit{}
	r.StreamAudit = audit
	var data, content, reasoning strings.Builder
	toolCalls := map[int]*ToolCall{}
	var lastFrame time.Time
	var tail *time.Timer
	issue := func(name string) {
		for _, previous := range audit.Issues {
			if previous == name {
				return
			}
		}
		audit.Issues = append(audit.Issues, name)
	}
	flush := func() {
		if data.Len() == 0 {
			return
		}
		payload := strings.TrimSpace(data.String())
		data.Reset()
		if audit.Done {
			issue("DONE 后仍有数据")
			return
		}
		if payload == "[DONE]" {
			audit.Done = true
			// Inspect trailing events without waiting indefinitely on a keepalive connection.
			tail = time.AfterFunc(250*time.Millisecond, cancel)
			return
		}
		var frame struct {
			Error   json.RawMessage `json:"error"`
			Choices *[]struct {
				Delta        json.RawMessage `json:"delta"`
				FinishReason string          `json:"finish_reason"`
			} `json:"choices"`
			Usage json.RawMessage `json:"usage"`
		}
		if json.Unmarshal([]byte(payload), &frame) != nil {
			issue("无效 SSE JSON 帧")
			return
		}
		if len(frame.Error) > 0 && string(frame.Error) != "null" {
			issue("流内错误")
			return
		}
		if frame.Choices == nil {
			issue("SSE 帧缺少有效 choices")
			return
		}
		if audit.Frames == 0 {
			r.TTFTMs = ms(start)
		}
		audit.Frames++
		now := time.Now()
		if !lastFrame.IsZero() && len(r.ITLMsa) < 4096 {
			r.ITLMsa = append(r.ITLMsa, now.Sub(lastFrame).Milliseconds())
		}
		lastFrame = now
		finishedThisFrame := false
		for _, choice := range *frame.Choices {
			var delta struct {
				Content   string `json:"content"`
				Reasoning string `json:"reasoning_content"`
				Tools     []struct {
					Index    int    `json:"index"`
					ID       string `json:"id"`
					Function struct {
						Name      string `json:"name"`
						Arguments string `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			}
			if len(choice.Delta) > 0 && json.Unmarshal(choice.Delta, &delta) != nil {
				issue("无效 SSE delta")
				continue
			}
			if audit.Finished && (delta.Content != "" || delta.Reasoning != "" || len(delta.Tools) > 0) {
				issue("结束帧后仍有正文或工具增量")
			}
			if delta.Content != "" && content.Len() == 0 {
				r.TTFTContentMs = ms(start)
			}
			content.WriteString(delta.Content)
			reasoning.WriteString(delta.Reasoning)
			for _, tc := range delta.Tools {
				item := toolCalls[tc.Index]
				if item == nil {
					item = &ToolCall{}
					toolCalls[tc.Index] = item
				}
				if tc.ID != "" {
					item.ID = tc.ID
				}
				item.Name += tc.Function.Name
				item.Arguments += tc.Function.Arguments
			}
			if choice.FinishReason != "" {
				if audit.Finished {
					issue("重复的结束帧")
				}
				r.FinishReason = choice.FinishReason
				finishedThisFrame = true
			}
		}
		audit.Finished = audit.Finished || finishedThisFrame
		if len(frame.Usage) > 0 && string(frame.Usage) != "null" {
			var usage *Usage
			if json.Unmarshal(frame.Usage, &usage) != nil || usage == nil {
				issue("无效 SSE usage")
				return
			}
			r.Usage = usage
			if finishedThisFrame || (audit.Finished && len(*frame.Choices) == 0) {
				audit.FinalUsage = frame.Usage
			}
		}
	}
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			flush()
			continue
		}
		if value, ok := strings.CutPrefix(line, "data:"); ok {
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimPrefix(value, " "))
		}
	}
	scanErr := scanner.Err()
	flush()
	audit.TailChecked = audit.Done && scanErr == nil && limited.N > 0
	if tail != nil {
		tail.Stop()
	}
	if limited.N <= 0 {
		issue("SSE 响应超过诊断字节上限")
	}
	if scanErr != nil && !(audit.Done && errors.Is(scanErr, context.Canceled)) {
		r.ErrKind, r.ErrMsg = "transport", scanErr.Error()
	}
	r.Content = content.String()
	r.Reasoning = reasoning.String()
	if len(toolCalls) > 0 {
		indexes := make([]int, 0, len(toolCalls))
		for index := range toolCalls {
			indexes = append(indexes, index)
		}
		sort.Ints(indexes)
		for _, index := range indexes {
			r.ToolCalls = append(r.ToolCalls, *toolCalls[index])
		}
	}
	r.Chunks = audit.Frames
	for _, gap := range r.ITLMsa {
		if gap > r.MaxITLMs {
			r.MaxITLMs = gap
		}
	}
	r.E2EMs = ms(start)
	finalizeRaw(r, raw.Bytes())
}
