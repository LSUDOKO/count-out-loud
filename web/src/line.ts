export type Line = { number: string | null; browser: boolean };

export const line: Promise<Line> = fetch("/api/line")
  .then((r) => (r.ok ? (r.json() as Promise<Line>) : Promise.reject(new Error(String(r.status)))))
  .catch(() => ({ number: null, browser: false }));

/** +15551234567 reads better as +1 555 123 4567. */
export const pretty = (n: string) => n.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 $1 $2 $3");

export async function showNumber(selector: string) {
  const { number } = await line;
  if (!number) return;
  const p = document.querySelector<HTMLElement>(selector)!;
  const a = p.querySelector("a")!;
  a.href = `tel:${number}`;
  a.textContent = pretty(number);
  p.hidden = false;
}
