// Command server runs the LogSentinel API (and optionally serves the built frontend).
package main

import (
	"bufio"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"logsentinel/internal/ai"
	"logsentinel/internal/api"
	"logsentinel/internal/quota"
)

// loadDotEnv reads KEY=VALUE lines without overriding variables that are already set.
func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.Trim(strings.TrimSpace(v), `"'`)
		if _, set := os.LookupEnv(k); !set && k != "" {
			os.Setenv(k, v)
		}
	}
}

func envInt(k string, d int64) int64 {
	if n, err := strconv.ParseInt(os.Getenv(k), 10, 64); err == nil && n >= 0 {
		return n
	}
	return d
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	static := flag.String("static", "", "directory with the built frontend (optional)")
	preload := flag.String("data", "", "log file to preload at startup (optional)")
	env := flag.String("env", ".env", "dotenv file with API keys")
	flag.Parse()
	loadDotEnv(*env)
	logger := log.New(os.Stderr, "logsentinel ", log.LstdFlags)

	window, err := time.ParseDuration(os.Getenv("AI_WINDOW"))
	if err != nil || window <= 0 {
		window = time.Hour
	}
	q := quota.New(quota.Limits{
		MaxCalls: envInt("AI_MAX_CALLS", 200), MaxTokens: envInt("AI_MAX_TOKENS", 300000),
		UserCalls: envInt("AI_USER_CALLS", 30), UserTokens: envInt("AI_USER_TOKENS", 60000), Window: window,
	})
	client := &http.Client{Transport: &http.Transport{
		Proxy: http.ProxyFromEnvironment, TLSHandshakeTimeout: 3 * time.Second, ResponseHeaderTimeout: 4 * time.Second,
		MaxIdleConns: 20, IdleConnTimeout: 60 * time.Second,
	}}
	providers := ai.FromEnv(os.Getenv, client)
	names := make([]string, len(providers))
	for i, p := range providers {
		names[i] = p.Name()
	}
	logger.Printf("AI providers (in order): %v; quota %d calls/%d tokens per %s", names, q.Limits().MaxCalls, q.Limits().MaxTokens, window)
	if len(providers) == 0 {
		logger.Printf("no API keys found: running with the offline rule-based translator only")
	}

	srv := &api.Server{
		Store: api.NewStore(4), Quota: q, StaticDir: *static, Logger: logger,
		Translator: &ai.Translator{Providers: providers, Quota: q, Total: 7 * time.Second},
	}
	if *preload != "" {
		raw, err := os.ReadFile(*preload)
		if err != nil {
			logger.Fatal(err)
		}
		d, err := srv.AddDataset(raw)
		if err != nil {
			logger.Fatal(err)
		}
		logger.Printf("preloaded %s as dataset %s (%d records, %d malformed)", *preload, d.ID, len(d.Parse.Records), d.Parse.MalformedN)
	}
	if host, _, err := net.SplitHostPort(*addr); err == nil && host != "127.0.0.1" && host != "localhost" {
		logger.Printf("WARNING: listening on %s; the API has no authentication, keep it on localhost or behind a trusted proxy", *addr)
	}
	hs := &http.Server{
		Addr: *addr, Handler: srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 2 * time.Minute, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 16 << 10, ErrorLog: logger,
	}
	logger.Printf("listening on http://%s", *addr)
	logger.Fatal(hs.ListenAndServe())
}
