import type { QuotaInfo } from "../types";

const fmt = (used: number, max: number) => (max > 0 ? `${used}/${max}` : `${used}`);

export default function QuotaBadge({ quota }: { quota: QuotaInfo | null }) {
  if (!quota) return null;
  return (
    <p className="quota" aria-label="AI quota">
      AI quota — shared: {fmt(quota.global.calls, quota.global.max_calls)} calls, {fmt(quota.global.tokens, quota.global.max_tokens)} tokens · you:{" "}
      {fmt(quota.you.calls, quota.you.max_calls)} calls
    </p>
  );
}
