// Package ai turns a plain-English question into a validated query plan using free LLM providers.
//
// Zero-leak design: the only text ever sent to a provider is (a) a fixed system prompt describing the
// plan grammar and (b) the analyst's question with every literal (IPs, emails, quoted strings,
// paths, long tokens, long numbers) replaced by placeholders such as {IP_1}. No log row, field value,
// sample or statistic from the loaded file is ever available to this package.
package ai

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// MaxQuestionRunes bounds the question length.
const MaxQuestionRunes = 500

// ErrBadQuestion is returned for empty or oversized questions.
var ErrBadQuestion = errors.New("question must be 1-500 characters of text")

var (
	reDouble = regexp.MustCompile("\"([^\"\\n]{0,200})\"|`([^`\\n]{0,200})`")
	reSingle = regexp.MustCompile(`(^|[\s(\[=,:])'([^'\n]{1,200})'($|[\s)\],.?!;:])`)
	reEmail  = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	reIPv4   = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}(?:/\d{1,2})?\b`)
	reIPv6   = regexp.MustCompile(`\b(?:[0-9A-Fa-f]{1,4}:){2,7}[0-9A-Fa-f]{0,4}(?:/\d{1,3})?`)
	rePath   = regexp.MustCompile(`(^|[\s(\[=,:])(/[A-Za-z0-9_\-./%~]+)`)
	reToken  = regexp.MustCompile(`\b[A-Za-z0-9_\-]{24,}\b`)
	reBigNum = regexp.MustCompile(`\b\d{9,}\b`)
	rePH     = regexp.MustCompile(`\{[A-Z]+_\d+\}`)
)

// Masker replaces literals with placeholders and remembers the mapping locally.
type Masker struct {
	subs  map[string]string // placeholder -> original
	count map[string]int
}

func newMasker() *Masker { return &Masker{subs: map[string]string{}, count: map[string]int{}} }

func (m *Masker) ph(kind, original string) string {
	for p, o := range m.subs { // same literal -> same placeholder
		if o == original && strings.HasPrefix(p, "{"+kind+"_") {
			return p
		}
	}
	m.count[kind]++
	p := fmt.Sprintf("{%s_%d}", kind, m.count[kind])
	m.subs[p] = original
	return p
}

// Sanitize validates and masks a question. The returned text is the ONLY user-derived text that may
// be sent to a provider. The Masker restores placeholders in the model's answer.
func Sanitize(q string) (string, *Masker, error) {
	if !utf8.ValidString(q) {
		return "", nil, ErrBadQuestion
	}
	var b strings.Builder
	for _, r := range q {
		switch {
		case r == '{' || r == '}': // never let the analyst forge a placeholder
			b.WriteRune(' ')
		case unicode.IsControl(r) && r != '\n' && r != '\t':
			b.WriteRune(' ')
		default:
			b.WriteRune(r)
		}
	}
	q = strings.Join(strings.Fields(b.String()), " ")
	if q == "" || utf8.RuneCountInString(q) > MaxQuestionRunes {
		return "", nil, ErrBadQuestion
	}
	m := newMasker()
	q = reDouble.ReplaceAllStringFunc(q, func(s string) string { return m.ph("STR", s[1:len(s)-1]) })
	q = reSingle.ReplaceAllStringFunc(q, func(s string) string {
		sm := reSingle.FindStringSubmatch(s)
		return sm[1] + m.ph("STR", sm[2]) + sm[3]
	})
	// An unterminated quote would leave a literal exposed: mask everything after it.
	if i := strings.IndexAny(q, "\"`"); i >= 0 {
		q = q[:i] + m.ph("STR", q[i+1:])
	}
	q = reEmail.ReplaceAllStringFunc(q, func(s string) string { return m.ph("EMAIL", s) })
	q = reIPv4.ReplaceAllStringFunc(q, func(s string) string { return m.ph("IP", s) })
	q = reIPv6.ReplaceAllStringFunc(q, func(s string) string { return m.ph("IP", s) })
	q = rePath.ReplaceAllStringFunc(q, func(s string) string {
		sm := rePath.FindStringSubmatch(s)
		return sm[1] + m.ph("PATH", sm[2])
	})
	q = reToken.ReplaceAllStringFunc(q, func(s string) string { return m.ph("TOKEN", s) })
	q = reBigNum.ReplaceAllStringFunc(q, func(s string) string { return m.ph("NUM", s) })
	return q, m, nil
}

// maskText masks arbitrary text (e.g. an error message) without keeping the mapping.
func maskText(s string) string {
	if len(s) > 400 {
		s = s[:400]
	}
	out, _, err := Sanitize(s)
	if err != nil {
		return "invalid"
	}
	return out
}

// Restore puts the original literals back into the model's raw JSON text (JSON-escaped) and
// rejects any placeholder the analyst's question did not contain (a hallucination).
func (m *Masker) Restore(raw string) (string, error) {
	for range len(m.subs) + 1 {
		changed := false
		for p, orig := range m.subs {
			if !strings.Contains(raw, p) {
				continue
			}
			esc, _ := json.Marshal(orig)
			raw = strings.ReplaceAll(raw, p, string(esc[1:len(esc)-1]))
			changed = true
		}
		if !changed {
			break
		}
	}
	if left := rePH.FindString(raw); left != "" {
		return "", fmt.Errorf("model used unknown placeholder %s", left)
	}
	return raw, nil
}

// Count reports how many literals were masked.
func (m *Masker) Count() int { return len(m.subs) }
