.PHONY: check go-test fe-test gen fuzz build run
check: go-test fe-test
go-test:
	go vet ./...
	go test -race ./...
fe-test:
	cd frontend && npm test --silent
gen:
	go run ./cmd/gen -n 50000 -seed 42 -out data/sample.log
# Short fuzzing session on every fuzz target (FUZZTIME=2m for a longer one).
FUZZTIME ?= 30s
fuzz:
	go test -run '^$$' -fuzz '^FuzzSanitize$$' -fuzztime $(FUZZTIME) ./internal/ai
	go test -run '^$$' -fuzz '^FuzzParse$$' -fuzztime $(FUZZTIME) ./internal/ingest
	go test -run '^$$' -fuzz '^FuzzDecode$$' -fuzztime $(FUZZTIME) ./internal/plan
	go test -run '^$$' -fuzz '^FuzzRunPlan$$' -fuzztime $(FUZZTIME) ./internal/engine
build:
	cd frontend && npm run build
run: build gen
	go run ./cmd/server -static frontend/dist -data data/sample.log
