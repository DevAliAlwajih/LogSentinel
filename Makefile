.PHONY: check go-test fe-test gen
check: go-test fe-test
go-test:
	go vet ./...
	go test -race ./...
fe-test:
	cd frontend && npm test --silent
gen:
	go run ./cmd/gen -n 50000 -seed 42 -out data/sample.log
