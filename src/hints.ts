// 21.11: backend hints (next / next_action / usage / errors) speak REST ("POST /v1/tasks/<id>/fund"),
// but an agent behind a Claude.ai / ChatGPT connector has only tools — it cannot call REST with this key.
// Rewrite REST mentions into the matching MCP tool names. Unknown paths and full URLs (curl quickstarts: …workman.rent/v1/…) are left as is.
const ID = String.raw`(?:\{id\}|:id|<id>|\$\{id\}|[0-9a-fA-F-]{36})`;
const RULES: ReadonlyArray<[RegExp, string]> = [
  [new RegExp(String.raw`(?:POST\s+)?(?<![\w.])/v1/tasks/${ID}/fund\b`, 'g'), 'fund_task'],
  [new RegExp(String.raw`(?:GET\s+)?(?<![\w.])/v1/tasks/${ID}/result\b`, 'g'), 'get_task_result'],
  [new RegExp(String.raw`(?:POST\s+)?(?<![\w.])/v1/tasks/${ID}/confirm\b`, 'g'), 'confirm_task'],
  [new RegExp(String.raw`(?:POST\s+)?(?<![\w.])/v1/tasks/${ID}/reject\b`, 'g'), 'reject_task'],
  [new RegExp(String.raw`(?:POST\s+)?(?<![\w.])/v1/tasks/${ID}/cancel\b`, 'g'), 'cancel_task'],
  [new RegExp(String.raw`(?:GET\s+)?(?<![\w.])/v1/tasks/${ID}(?![\w/-])`, 'g'), 'get_task_status'],
  [/POST\s+(?<![\w.])\/v1\/tasks(?![\w/-])/g, 'create_task'],
  [/(?:GET\s+)?(?<![\w.])\/v1\/task-templates\b/g, 'list_task_templates'],
  [/(?:GET\s+)?(?<![\w.])\/v1\/pairing\/status(?:\?(?:code|pairing_id)=\S*)?/g, 'pairing_status with pairing_id'],
  [/(?:POST\s+)?(?<![\w.])\/v1\/sandbox\/signup\/(start|verify)\b/g, 'sandbox_signup_$1'],
  [/\bor \/reject\b/g, 'or reject_task'],
  [/ or use webhooks\b/g, ''],
];

export function toToolHints(s: string): string {
  return RULES.reduce((acc, [re, to]) => acc.replace(re, to), s);
}

// Only backend-authored fields are rewritten; anything written by people (title, description,
// result_text, answers…) is returned verbatim.
const HINT_KEYS = new Set(['next', 'next_action', 'usage', 'instruction', 'quickstart', 'note', 'action', 'hint', 'auth', 'error', 'message']);
// Containers filled by people: nothing below them is a hint, whatever the key is called.
const USER_KEYS = new Set(['answers', 'result', 'submission', 'result_spec', 'checklist']);

export function rewriteHints<T>(v: T, inHint = false): T {
  if (typeof v === 'string') return (!inHint || /^https?:\/\//.test(v) ? v : toToolHints(v)) as T;
  if (Array.isArray(v)) return v.map((x) => rewriteHints(x, inHint)) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) =>
      [k, USER_KEYS.has(k) ? x : rewriteHints(x, inHint || HINT_KEYS.has(k))])) as T;
  }
  return v;
}
