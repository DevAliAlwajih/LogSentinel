package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"time"

	"logsentinel/internal/ai"
	"logsentinel/internal/engine"
	"logsentinel/internal/ingest"
	"logsentinel/internal/plan"
	"logsentinel/internal/quota"
)

// Limits on what the API accepts and returns.
const (
	MaxJSONBody      = 128 << 10
	MaxRowsPerCall   = 200
	MaxGroupsOut     = 1000
	MaxLinesPerGroup = 1000
	MaxRowLinesOut   = 5000
)

// Server wires the pieces together.
type Server struct {
	Store       *Store
	Translator  *ai.Translator
	Quota       *quota.Manager
	MaxUpload   int64         // bytes (default 256 MiB)
	AskTimeout  time.Duration // hard cap for /api/ask (default 8s)
	ExecTimeout time.Duration // cap for /api/execute (default 5s)
	Ingest      ingest.Options
	StaticDir   string // optional: serve the built frontend
	Logger      *log.Logger
	loadSem     chan struct{}
}

func (s *Server) init() {
	if s.MaxUpload <= 0 {
		s.MaxUpload = 256 << 20
	}
	if s.AskTimeout <= 0 {
		s.AskTimeout = 8 * time.Second
	}
	if s.ExecTimeout <= 0 {
		s.ExecTimeout = 5 * time.Second
	}
	if s.Logger == nil {
		s.Logger = log.New(io.Discard, "", 0)
	}
	if s.loadSem == nil {
		s.loadSem = make(chan struct{}, 2)
	}
}

// Handler returns the HTTP handler.
func (s *Server) Handler() http.Handler {
	s.init()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/load", s.handleLoad)
	mux.HandleFunc("POST /api/ask", s.handleAsk)
	mux.HandleFunc("POST /api/execute", s.handleExecute)
	mux.HandleFunc("POST /api/rows", s.handleRows)
	mux.HandleFunc("GET /api/quota", s.handleQuota)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]string{"status": "ok"}) })
	if s.StaticDir != "" {
		mux.Handle("/", http.FileServer(http.Dir(s.StaticDir)))
	}
	return s.secure(mux)
}

// HTTPServer returns an http.Server with conservative timeouts (slow-client protection).
func (s *Server) HTTPServer(addr string) *http.Server {
	s.init()
	return &http.Server{
		Addr: addr, Handler: s.Handler(), ErrorLog: s.Logger,
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 2 * time.Minute, WriteTimeout: 30 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10,
	}
}

// secure adds headers and recovers from panics so one bad request can never kill the server.
func (s *Server) secure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "no-store")
		}
		defer func() {
			if rec := recover(); rec != nil {
				s.Logger.Printf("panic: %v", rec)
				writeErr(w, 500, "internal error")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// decodeBody strictly decodes a small JSON request body.
func decodeBody(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, MaxJSONBody)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeErr(w, http.StatusRequestEntityTooLarge, "request body too large")
		} else {
			writeErr(w, http.StatusBadRequest, "invalid JSON request")
		}
		return false
	}
	if dec.More() {
		writeErr(w, http.StatusBadRequest, "invalid JSON request")
		return false
	}
	return true
}

// userKey identifies the caller for per-user quota: the TCP peer address (never a spoofable header).
func userKey(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// ---- load ----

type loadResp struct {
	DatasetID    string         `json:"dataset_id"`
	Lines        int            `json:"lines"`
	Records      int            `json:"records"`
	Malformed    int            `json:"malformed"`
	Blank        int            `json:"blank"`
	ByReason     map[string]int `json:"malformed_by_reason"`
	Truncated    bool           `json:"truncated"`
	TruncatedWhy string         `json:"truncated_why,omitempty"`
}

func (s *Server) handleLoad(w http.ResponseWriter, r *http.Request) {
	select {
	case s.loadSem <- struct{}{}:
		defer func() { <-s.loadSem }()
	default:
		writeErr(w, http.StatusTooManyRequests, "too many uploads in progress, retry shortly")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, s.MaxUpload)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeErr(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("file larger than %d MiB", s.MaxUpload>>20))
		} else {
			writeErr(w, http.StatusBadRequest, "could not read upload")
		}
		return
	}
	if len(raw) == 0 {
		writeErr(w, http.StatusBadRequest, "empty file")
		return
	}
	res, err := ingest.Parse(bytes.NewReader(raw), s.Ingest)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "could not parse file")
		return
	}
	d := s.Store.Add(raw, res)
	writeJSON(w, 200, loadResp{DatasetID: d.ID, Lines: res.Lines, Records: len(res.Records), Malformed: res.MalformedN,
		Blank: res.Blank, ByReason: res.ByReason, Truncated: res.Truncated, TruncatedWhy: res.TruncatedWhy})
}

// AddDataset registers an already-read file (used to preload a sample at startup).
func (s *Server) AddDataset(raw []byte) (*Dataset, error) {
	s.init()
	res, err := ingest.Parse(bytes.NewReader(raw), s.Ingest)
	if err != nil {
		return nil, err
	}
	return s.Store.Add(raw, res), nil
}

// ---- results ----

// GroupDTO is a group with a bounded list of supporting line numbers.
type GroupDTO struct {
	Key        string `json:"key"`
	Count      int    `json:"count"`
	Lines      []int  `json:"lines"`
	LinesTotal int    `json:"lines_total"`
	Detail     string `json:"detail,omitempty"`
}

// ResultDTO is the bounded, UI-friendly form of engine.Result.
type ResultDTO struct {
	Kind       string             `json:"kind"`
	Total      int                `json:"total"`
	Lines      []int              `json:"lines,omitempty"`
	LinesTotal int                `json:"lines_total"`
	Groups     []GroupDTO         `json:"groups,omitempty"`
	Trace      []engine.StepTrace `json:"trace"`
	Truncated  bool               `json:"truncated"`
	ElapsedMs  float64            `json:"elapsed_ms"`
}

func toDTO(res *engine.Result, elapsed time.Duration) *ResultDTO {
	d := &ResultDTO{Kind: res.Kind, Total: res.Total, Trace: res.Trace, ElapsedMs: float64(elapsed.Microseconds()) / 1000}
	if res.Kind == "rows" {
		d.LinesTotal = len(res.Lines)
		d.Lines = res.Lines
		if len(d.Lines) > MaxRowLinesOut {
			d.Lines, d.Truncated = d.Lines[:MaxRowLinesOut], true
		}
		return d
	}
	d.Groups = []GroupDTO{}
	for i, g := range res.Groups {
		if i >= MaxGroupsOut {
			d.Truncated = true
			break
		}
		lines := g.Lines
		if len(lines) > MaxLinesPerGroup {
			lines, d.Truncated = lines[:MaxLinesPerGroup], true
		}
		d.Groups = append(d.Groups, GroupDTO{Key: g.Key, Count: g.Count, Lines: lines, LinesTotal: len(g.Lines), Detail: g.Detail})
	}
	return d
}

func (s *Server) dataset(w http.ResponseWriter, id string) (*Dataset, bool) {
	d, ok := s.Store.Get(id)
	if !ok {
		writeErr(w, http.StatusNotFound, "unknown dataset: load a file first")
	}
	return d, ok
}

func (s *Server) run(ctx context.Context, d *Dataset, p *plan.Plan) (*ResultDTO, error) {
	t0 := time.Now()
	res, err := engine.Run(ctx, d.Parse.Records, p)
	if err != nil {
		return nil, err
	}
	return toDTO(res, time.Since(t0)), nil
}

// ---- ask ----

type askReq struct {
	DatasetID string `json:"dataset_id"`
	Question  string `json:"question"`
}

type askResp struct {
	Plan      *plan.Plan `json:"plan"`
	Source    string     `json:"source"`
	Degraded  bool       `json:"degraded"`
	Sanitized string     `json:"sanitized"`
	Notes     []string   `json:"notes"`
	Result    *ResultDTO `json:"result"`
	ElapsedMs int64      `json:"elapsed_ms"`
}

func (s *Server) handleAsk(w http.ResponseWriter, r *http.Request) {
	var req askReq
	if !decodeBody(w, r, &req) {
		return
	}
	d, ok := s.dataset(w, req.DatasetID)
	if !ok {
		return
	}
	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), s.AskTimeout) // strict total response cap
	defer cancel()
	out, err := s.Translator.Translate(ctx, userKey(r), req.Question)
	if err != nil {
		code, msg := http.StatusUnprocessableEntity, err.Error()
		switch {
		case errors.Is(err, ai.ErrBadQuestion):
			code = http.StatusBadRequest
		case errors.Is(err, context.DeadlineExceeded):
			code, msg = http.StatusGatewayTimeout, "timed out"
		}
		resp := map[string]any{"error": msg}
		if out != nil {
			resp["notes"], resp["sanitized"] = out.Notes, out.Sanitized
		}
		writeJSON(w, code, resp)
		return
	}
	result, err := s.run(ctx, d, out.Plan)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
			writeErr(w, http.StatusGatewayTimeout, "timed out while executing the plan")
		} else {
			writeErr(w, http.StatusUnprocessableEntity, err.Error())
		}
		return
	}
	writeJSON(w, 200, askResp{Plan: out.Plan, Source: out.Source, Degraded: out.Degraded, Sanitized: out.Sanitized,
		Notes: out.Notes, Result: result, ElapsedMs: time.Since(start).Milliseconds()})
}

// ---- execute (no AI) ----

type execReq struct {
	DatasetID string          `json:"dataset_id"`
	Plan      json.RawMessage `json:"plan"`
}

func (s *Server) handleExecute(w http.ResponseWriter, r *http.Request) {
	var req execReq
	if !decodeBody(w, r, &req) {
		return
	}
	d, ok := s.dataset(w, req.DatasetID)
	if !ok {
		return
	}
	p, err := plan.Decode(bytes.NewReader(req.Plan))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.ExecTimeout)
	defer cancel()
	result, err := s.run(ctx, d, p)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			writeErr(w, http.StatusGatewayTimeout, "timed out while executing the plan")
		} else {
			writeErr(w, http.StatusUnprocessableEntity, err.Error())
		}
		return
	}
	writeJSON(w, 200, map[string]any{"plan": p, "result": result})
}

// ---- raw rows ----

type rowsReq struct {
	DatasetID string `json:"dataset_id"`
	Lines     []int  `json:"lines"`
}

// RowDTO is one raw log line. Text is data: the UI must render it as plain text.
type RowDTO struct {
	Line      int    `json:"line"`
	Raw       string `json:"raw"`
	Truncated bool   `json:"truncated,omitempty"`
}

func (s *Server) handleRows(w http.ResponseWriter, r *http.Request) {
	var req rowsReq
	if !decodeBody(w, r, &req) {
		return
	}
	if len(req.Lines) == 0 || len(req.Lines) > MaxRowsPerCall {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("lines must contain 1-%d line numbers", MaxRowsPerCall))
		return
	}
	d, ok := s.dataset(w, req.DatasetID)
	if !ok {
		return
	}
	rows := make([]RowDTO, 0, len(req.Lines))
	for _, n := range req.Lines {
		raw, trunc, found := d.RawLine(n)
		if !found {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("line %d does not exist", n))
			return
		}
		rows = append(rows, RowDTO{Line: n, Raw: raw, Truncated: trunc})
	}
	writeJSON(w, 200, map[string]any{"rows": rows})
}

// ---- quota ----

func (s *Server) handleQuota(w http.ResponseWriter, r *http.Request) {
	g, u, l := s.Quota.Stats(), s.Quota.UserStats(userKey(r)), s.Quota.Limits()
	writeJSON(w, 200, map[string]any{
		"global": map[string]int64{"calls": g.Calls, "tokens": g.Tokens, "max_calls": l.MaxCalls, "max_tokens": l.MaxTokens},
		"you":    map[string]int64{"calls": u.Calls, "tokens": u.Tokens, "max_calls": l.UserCalls, "max_tokens": l.UserTokens},
	})
}
