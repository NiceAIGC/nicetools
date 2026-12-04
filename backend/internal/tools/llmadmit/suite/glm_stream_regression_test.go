package suite

import (
 "context"
 "encoding/json"
 "fmt"
 "net/http"
 "net/http/httptest"
 "strings"
 "testing"
)

func TestGLMStreamRegressionTailAndTruncation(t *testing.T) {
 prefix := "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"},\"finish_reason\":\"stop\"}]}\n\n" +
  "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2,\"total_tokens\":5}}\n\n"
 for _, tc := range []struct{name, tail string; issue, done bool}{
  {"complete_usage_tail", "data: [DONE]\n\n", false, true},
  {"error_after_done", "data: [DONE]\n\ndata: {\"error\":{\"code\":\"1210\"}}\n\n", true, true},
  {"increment_after_done", "data: [DONE]\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"extra\"}}]}\n\n", true, true},
  {"eof_without_done", "", false, false},
 } {
  t.Run(tc.name,func(t *testing.T){
   srv:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){w.Header().Set("Content-Type","text/event-stream");fmt.Fprint(w,prefix+tc.tail)}));defer srv.Close()
   r:=NewClient().ChatStreamAudit(context.Background(),Target{BaseURL:srv.URL,Model:"glm-5.4"},map[string]any{"stream":true,"messages":[]any{}})
   if r.StreamAudit==nil {t.Fatal("missing StreamAudit")}
   if r.StreamAudit.Done!=tc.done {t.Fatalf("done=%v want %v",r.StreamAudit.Done,tc.done)}
   if (len(r.StreamAudit.Issues)>0)!=tc.issue {t.Fatalf("issues=%v",r.StreamAudit.Issues)}
   if r.Content!="OK"||r.FinishReason!="stop"||r.Usage==nil||r.Usage.TotalTokens!=5||len(r.StreamAudit.FinalUsage)==0 {t.Fatalf("content/finish/tail usage lost: %+v",r)}
   if tc.issue&&!strings.Contains(r.Raw,tc.tail){t.Fatal("post-DONE evidence lost")}
  })
 }
}

func TestGLMStreamRegressionSplitToolsAndReasoningReplay(t *testing.T){
 reasoning:="  leading\n思考 \t trailing  "
 frame:=func(delta any,finish any)string{b,_:=json.Marshal(map[string]any{"choices":[]any{map[string]any{"delta":delta,"finish_reason":finish}}});return "data: "+string(b)+"\n\n"}
 tool:=func(index int,id,name,args string)map[string]any{return map[string]any{"index":index,"id":id,"function":map[string]any{"name":name,"arguments":args}}}
 wire:=frame(map[string]any{"reasoning_content":reasoning[:4],"tool_calls":[]any{tool(1,"call-mul","multi","{\"a\":6,"),tool(0,"call-add","a","{\"a\":19,")}},nil)+
 frame(map[string]any{"reasoning_content":reasoning[4:],"tool_calls":[]any{tool(0,"","dd","\"b\":23}"),tool(1,"","ply","\"b\":7}")}},nil)+
 frame(map[string]any{},"tool_calls")+"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":4,\"total_tokens\":11}}\n\ndata: [DONE]\n\n"
 var replayed bool
 srv:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,req *http.Request){
  var body struct{Stream bool `json:"stream"`;Messages []struct{Role string `json:"role"`;Reasoning string `json:"reasoning_content"`;Tools []ToolCall `json:"unused"`} `json:"messages"`}
  if err:=json.NewDecoder(req.Body).Decode(&body);err!=nil{t.Error(err);http.Error(w,"bad json",400);return}
  if body.Stream{w.Header().Set("Content-Type","text/event-stream");fmt.Fprint(w,wire);return}
  if len(body.Messages)!=1||body.Messages[0].Reasoning!=reasoning{t.Errorf("reasoning modified in replay: %+v",body.Messages)}else{replayed=true}
  w.Header().Set("Content-Type","application/json");fmt.Fprint(w,`{"choices":[{"message":{"content":"42"},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":4,"total_tokens":11}}`)
 }));defer srv.Close()
 client:=NewClient();target:=Target{BaseURL:srv.URL,Model:"glm-5.4"}
 got:=client.ChatStreamAudit(context.Background(),target,map[string]any{"stream":true,"messages":[]any{}})
 if got.ErrKind!=""||got.StreamAudit==nil||len(got.StreamAudit.Issues)!=0||!got.StreamAudit.Done{t.Fatalf("invalid complete stream: %+v",got)}
 if got.Reasoning!=reasoning{t.Fatalf("reasoning mismatch %q want %q",got.Reasoning,reasoning)}
 if len(got.ToolCalls)!=2{t.Fatalf("tools=%+v",got.ToolCalls)}
 for i,want:=range []ToolCall{{ID:"call-add",Name:"add",Arguments:`{"a":19,"b":23}`},{ID:"call-mul",Name:"multiply",Arguments:`{"a":6,"b":7}`}}{if got.ToolCalls[i]!=want{t.Fatalf("tool[%d]=%+v want %+v",i,got.ToolCalls[i],want)}}
 r:=client.Chat(context.Background(),target,map[string]any{"messages":[]any{map[string]any{"role":"assistant","content":got.Content,"reasoning_content":got.Reasoning}}},TimeoutNormal)
 if !replayed||r.ErrKind!=""||r.Content!="42"{t.Fatalf("replay failed: %+v",r)}
}
