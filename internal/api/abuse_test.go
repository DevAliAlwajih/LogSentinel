package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"logsentinel/internal/ai"
	"logsentinel/internal/quota"
)

// A client that dribbles headers (slowloris) must be disconnected by the server's header timeout.
func TestSlowHeaderClientIsDropped(t *testing.T) {
	srv := &Server{Store: NewStore(1), Quota: quota.New(quota.Limits{}), Translator: &ai.Translator{}}
	hs := srv.HTTPServer("127.0.0.1:0")
	if hs.ReadHeaderTimeout <= 0 || hs.ReadTimeout <= 0 || hs.WriteTimeout <= 0 || hs.MaxHeaderBytes <= 0 {
		t.Fatalf("timeouts must be configured: %+v", hs)
	}
	hs.ReadHeaderTimeout = 300 * time.Millisecond
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go hs.Serve(ln)
	defer hs.Close()

	c, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.Write([]byte("POST /api/ask HTTP/1.1\r\nHost: x\r\nX-Slow: "))
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	start := time.Now()
	_, err = io.ReadAll(c) // returns when the server closes the connection
	if ne, ok := err.(net.Error); ok && ne.Timeout() {
		t.Fatal("server kept a half-open header connection alive")
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("took %v to drop the slow client", time.Since(start))
	}
}

func TestPathologicalJSONIsRejectedQuickly(t *testing.T) {
	e := setup(t, nil, nil)
	bodies := map[string]string{
		"deep array":  `{"dataset_id":"` + e.id + `","plan":` + strings.Repeat("[", 60000) + `}`,
		"deep object": `{"dataset_id":"` + e.id + `","plan":` + strings.Repeat(`{"a":`, 20000) + `}`,
		"big numbers": `{"dataset_id":"` + e.id + `","plan":{"steps":[{"op":"threshold","min":` + strings.Repeat("9", 5000) + `}]}}`,
		"nul bytes":   "{\"dataset_id\":\"\x00\x00\",\"plan\":{}}",
	}
	for name, b := range bodies {
		start := time.Now()
		code, _ := e.raw("POST", "/api/execute", []byte(b))
		if code != 400 && code != 404 && code != 413 {
			t.Errorf("%s: status %d", name, code)
		}
		if time.Since(start) > 2*time.Second {
			t.Errorf("%s: took %v", name, time.Since(start))
		}
	}
}

// Only two uploads may be parsed at once (memory protection); a third gets 429 instead of queueing.
func TestConcurrentUploadsAreCapped(t *testing.T) {
	e := setup(t, nil, nil)
	var pipes []*io.PipeWriter
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		pr, pw := io.Pipe()
		pipes = append(pipes, pw)
		wg.Add(1)
		go func() {
			defer wg.Done()
			req, _ := http.NewRequest("POST", e.ts.URL+"/api/load", pr)
			if resp, err := http.DefaultClient.Do(req); err == nil {
				resp.Body.Close()
			}
		}()
		pw.Write([]byte(`{"ts":"2026-03-01T10:00:00Z","ip":"1.1.1.1"}` + "\n")) // upload stays open
	}
	deadline := time.Now().Add(3 * time.Second)
	for len(e.srv.loadSem) < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if code, _ := e.raw("POST", "/api/load", []byte(`{"ts":"2026-03-01T10:00:00Z","ip":"1.1.1.1"}`)); code != http.StatusTooManyRequests {
		t.Fatalf("third concurrent upload: %d", code)
	}
	for _, pw := range pipes {
		pw.Close()
	}
	wg.Wait()
	if code, _ := e.raw("POST", "/api/load", []byte(`{"ts":"2026-03-01T10:00:00Z","ip":"1.1.1.1"}`)); code != 200 {
		t.Fatalf("slots must be released: %d", code)
	}
}

func TestPanicMiddlewareReturns500AndServerSurvives(t *testing.T) {
	s := &Server{}
	s.init()
	h := s.secure(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/api/x", nil))
	if rec.Code != 500 || !strings.Contains(rec.Body.String(), "internal error") || strings.Contains(rec.Body.String(), "boom") {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
}

func TestStoreByteCapEvictsLeastRecentlyUsed(t *testing.T) {
	s := NewStoreBytes(10, 25)
	a := s.Add(bytes.Repeat([]byte("a"), 10), nil)
	time.Sleep(2 * time.Millisecond)
	b := s.Add(bytes.Repeat([]byte("b"), 10), nil)
	time.Sleep(2 * time.Millisecond)
	c := s.Add(bytes.Repeat([]byte("c"), 10), nil) // 30 > 25: evict a
	if _, ok := s.Get(a.ID); ok {
		t.Fatal("oldest must be evicted to honour the byte cap")
	}
	if _, ok := s.Get(b.ID); !ok {
		t.Fatal("b must stay")
	}
	if _, ok := s.Get(c.ID); !ok {
		t.Fatal("c must stay")
	}
	big := s.Add(bytes.Repeat([]byte("z"), 100), nil) // alone exceeds the cap: still stored, everything else evicted
	if _, ok := s.Get(big.ID); !ok || len(s.m) != 1 || s.bytes != 100 {
		t.Fatalf("newest must be kept alone: n=%d bytes=%d", len(s.m), s.bytes)
	}
}

// Datasets are evicted while other requests use them: every response is 200/404, never a panic or 5xx.
func TestEvictionWhileInUseIsSafe(t *testing.T) {
	e := setup(t, nil, func(s *Server) { s.Store = NewStore(1) })
	small := []byte(`{"ts":"2026-03-01T10:00:00Z","ip":"1.1.1.1","event":"login_failed"}` + "\n")
	var wg sync.WaitGroup
	var bad int64
	ids := make(chan string, 64)
	ids <- e.id
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func() { // uploaders keep evicting each other
			defer wg.Done()
			for j := 0; j < 10; j++ {
				code, body := e.raw("POST", "/api/load", small)
				if code == 200 {
					select {
					case ids <- string(body[strings.Index(string(body), `"dataset_id":"`)+14 : strings.Index(string(body), `"dataset_id":"`)+14+24]):
					default:
					}
				} else if code != 429 {
					atomic.AddInt64(&bad, 1)
				}
			}
		}()
		go func() { // askers use whatever id they last saw
			defer wg.Done()
			for j := 0; j < 10; j++ {
				id := e.id
				select {
				case id = <-ids:
				default:
				}
				code, _ := e.raw("POST", "/api/ask", []byte(fmt.Sprintf(`{"dataset_id":"%s","question":"top 3 ips by failed logins"}`, id)))
				if code != 200 && code != 404 {
					atomic.AddInt64(&bad, 1)
				}
			}
		}()
	}
	wg.Wait()
	if bad != 0 {
		t.Fatalf("%d responses were neither 200/404/429", bad)
	}
}

// A browser that disconnects mid-question must not leave the server stuck or the quota leaked.
func TestClientDisconnectDuringAsk(t *testing.T) {
	hang := &stub{fn: func(ctx context.Context, r ai.Request) (ai.Response, error) {
		<-ctx.Done()
		return ai.Response{}, ctx.Err()
	}}
	e := setup(t, hang, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", e.ts.URL+"/api/ask", strings.NewReader(fmt.Sprintf(`{"dataset_id":"%s","question":"explain the weather"}`, e.id)))
	_, err := http.DefaultClient.Do(req)
	if err == nil {
		t.Fatal("client should have timed out")
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if s := e.srv.Quota.Stats(); s.Calls == 1 && s.Tokens > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if s := e.srv.Quota.Stats(); s.Calls != 1 || s.Tokens == 0 {
		t.Fatalf("the in-flight call must settle as charged: %+v", s)
	}
	if code, _ := e.raw("GET", "/api/health", nil); code != 200 {
		t.Fatal("server must stay healthy")
	}
}

// 200 concurrent questions against a flaky, a hanging and a healthy provider with a tight shared budget:
// no 5xx, every answer inside the hard cap, and the providers together never exceed the budget.
func TestMixedFailureStormRespectsCapsAndBudget(t *testing.T) {
	var flakyN int64
	rng := rand.New(rand.NewSource(5))
	var rmu sync.Mutex
	flaky := &stub{fn: func(ctx context.Context, r ai.Request) (ai.Response, error) {
		atomic.AddInt64(&flakyN, 1)
		rmu.Lock()
		fail := rng.Intn(2) == 0
		rmu.Unlock()
		if fail {
			return ai.Response{}, &ai.CallError{Provider: "stub", Status: 429, Err: errors.New("rate limited")}
		}
		return ai.Response{Text: seqJSON, TokensIn: 50, TokensOut: 20}, nil
	}}
	hang := &stub{fn: func(ctx context.Context, r ai.Request) (ai.Response, error) {
		<-ctx.Done()
		return ai.Response{}, ctx.Err()
	}}
	good := goodStub()
	const budget = 60
	e := setup(t, nil, func(s *Server) {
		s.Quota = quota.New(quota.Limits{MaxCalls: budget, UserCalls: 1000})
		s.AskTimeout = 3 * time.Second
		s.Translator = &ai.Translator{Providers: []ai.Provider{flaky, hang, good}, Quota: s.Quota, Total: 2500 * time.Millisecond, Margin: 100 * time.Millisecond, PerProvider: 250 * time.Millisecond, Cooldown: time.Hour}
	})
	var wg sync.WaitGroup
	var fiveXX, slow, ok int64
	// At most 32 requests in flight: this still overlaps heavily, but keeps the client's own connection
	// backlog (SYN retransmits after ~3s on Windows) from being mistaken for server slowness.
	gate := make(chan struct{}, 32)
	for i := 0; i < 200; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			gate <- struct{}{}
			defer func() { <-gate }()
			q := fmt.Sprintf("which ips had %d failed logins then admin within %d minutes", i%20+1, i/20+1)
			start := time.Now()
			code, _ := e.raw("POST", "/api/ask", []byte(fmt.Sprintf(`{"dataset_id":"%s","question":"%s"}`, e.id, q)))
			if time.Since(start) > 3500*time.Millisecond {
				atomic.AddInt64(&slow, 1)
			}
			switch {
			case code >= 500:
				atomic.AddInt64(&fiveXX, 1)
			case code == 200:
				atomic.AddInt64(&ok, 1)
			}
		}(i)
	}
	wg.Wait()
	calls := flaky.hits + hang.hits + good.hits
	if fiveXX != 0 || slow != 0 || ok != 200 {
		t.Fatalf("5xx=%d slow=%d ok=%d/200", fiveXX, slow, ok)
	}
	if calls > budget {
		t.Fatalf("providers received %d calls, the shared budget is %d", calls, budget)
	}
	if s := e.srv.Quota.Stats(); s.Calls > budget {
		t.Fatalf("quota accounting exceeded budget: %+v", s)
	}
}
