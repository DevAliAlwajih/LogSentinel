import { useState } from "react";

export default function AskBar({ disabled, busy, onAsk }: { disabled: boolean; busy: boolean; onAsk: (q: string) => void }) {
  const [q, setQ] = useState("");
  return (
    <section aria-label="Ask a question">
      <h2>2. Ask a question</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) onAsk(q);
        }}
      >
        <textarea
          aria-label="Question"
          rows={2}
          maxLength={500}
          value={q}
          disabled={disabled}
          placeholder="Which IPs had 5+ failed logins and then hit an admin endpoint within 10 minutes?"
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="primary" disabled={disabled || busy || !q.trim()}>
          {busy ? "Working…" : "Ask"}
        </button>
      </form>
      <p className="hint">Quote any literal values (names, IPs, paths). They are replaced by placeholders before anything is sent to an AI provider, and no log data is ever sent.</p>
    </section>
  );
}
