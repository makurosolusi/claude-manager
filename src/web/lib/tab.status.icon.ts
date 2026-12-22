import type { TabStatus } from "./tab.status.ts";

/** Canvas edge in px (2x the 16px tab slot, for sharp high-DPI tabs). */
export const ICON_SIZE = 32;
/** Frames in one working loop (a spinning ring, one step per frame). */
export const FRAME_COUNT = 8;
/** The count is drawn only when it fits the badge at 16px: a single digit. */
export const MAX_LEGIBLE_COUNT = 9;
const COLORS = { amber: "#f59e0b", red: "#dc2626", ring: "#3b82f6", fallback: "#7544cd" } as const;

/** The slice of CanvasRenderingContext2D the renderer uses (tests pass a recorder). */
export type Ctx = Pick<CanvasRenderingContext2D, "clearRect" | "drawImage" | "beginPath" | "arc" | "fill" | "stroke" | "fillText" | "save" | "restore" | "translate" | "rotate" | "fillStyle" | "strokeStyle" | "lineWidth" | "lineCap" | "font" | "textAlign" | "textBaseline">;

/** Whether the count fits the badge at 16px; a bigger one is left out. */
export const countLegible = (count: number): boolean => count >= 1 && count <= MAX_LEGIBLE_COUNT;

/** Draws the logo, then the frame of the status (a bobbing logo with a spinning ring while working) and the badge dot with the count for "needs" and "unread". `frame` is ignored for steady modes. */
export function drawIcon(ctx: Ctx, logo: CanvasImageSource | null, status: TabStatus, frame: number): void {
  const S = ICON_SIZE;
  ctx.clearRect(0, 0, S, S);
  const working = status.mode === "working";
  const turn = (frame / FRAME_COUNT) * Math.PI * 2;
  const bob = working ? Math.round(Math.sin(turn) * 1.5) : 0;
  if (logo) ctx.drawImage(logo, 0, bob, S, S);
  else { ctx.fillStyle = COLORS.fallback; ctx.beginPath(); ctx.arc(S / 2, S / 2 + bob, S / 2 - 2, 0, Math.PI * 2); ctx.fill(); }
  if (working) {
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.rotate(turn);
    ctx.strokeStyle = COLORS.ring; ctx.lineWidth = 3; ctx.lineCap = "round";
    ctx.beginPath(); ctx.arc(0, 0, S / 2 - 2, 0, Math.PI * 0.6); ctx.stroke();
    ctx.restore();
  }
  if (status.mode !== "needs" && status.mode !== "unread") return;
  const r = S * 0.3;
  ctx.fillStyle = status.mode === "unread" ? COLORS.ring : COLORS[status.severity ?? "amber"];
  ctx.beginPath(); ctx.arc(S - r, r, r, 0, Math.PI * 2); ctx.fill();
  if (!countLegible(status.count)) return;
  ctx.fillStyle = "#ffffff"; ctx.font = `bold ${Math.round(r * 1.5)}px sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(String(status.count), S - r, r + 1);
}
