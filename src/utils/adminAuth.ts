// Operator session tokens stay strictly in JavaScript memory (never localStorage/sessionStorage).
let memoryToken: string | null = null;
let onUnauthorizedCb: (() => void) | null = null;

export function getOperatorToken(): string | null {
  return memoryToken;
}

export function setOperatorToken(token: string | null): void {
  memoryToken = token;
}

export function onOperatorUnauthorized(cb: (() => void) | null): void {
  onUnauthorizedCb = cb;
}

/**
 * Explicit fetch wrapper for /api/admin/* endpoints that attaches the
 * in-memory operator Bearer token without mutating window.fetch (which is
 * getter-only in sandboxed iframes).
 */
export async function adminFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(
    init?.headers || (input instanceof Request ? input.headers : undefined)
  );
  if (memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  const res = await globalThis.fetch(input, { ...init, headers });
  if (res.status === 401 && memoryToken) {
    memoryToken = null;
    onUnauthorizedCb?.();
  }
  return res;
}

export async function downloadAdminFile(url: string, filename: string): Promise<void> {
  const res = await adminFetch(url);
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
}
