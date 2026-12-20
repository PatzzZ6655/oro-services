import { calendarHoldMs, calendarMoved } from "@/lib/jobs-app/calendar-menu";

export const calendarDragArmMs = 220;

export type CalendarChipPhase = "pending" | "scroll" | "armed" | "dragging" | "menu";

export function calendarChipPhase(input: {
  elapsedMs: number;
  dx: number;
  dy: number;
  armed: boolean;
  dragging: boolean;
}): CalendarChipPhase {
  if (input.dragging) return "dragging";
  const moved = calendarMoved(input.dx, input.dy);
  if (moved) return input.armed ? "dragging" : "scroll";
  if (input.elapsedMs >= calendarHoldMs) return "menu";
  if (input.armed || input.elapsedMs >= calendarDragArmMs) return "armed";
  return "pending";
}

export function calendarDropStart(clientY: number, top: number, height: number, timed: boolean): string {
  if (!timed || height <= 0) return "09:00";
  const hour = Math.min(23, Math.max(0, Math.floor(((clientY - top) / height) * 24)));
  return `${String(hour).padStart(2, "0")}:00`;
}

export function calendarDropDay(day: string | undefined, timed: string | undefined): { day: string; timed: boolean } | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return { day, timed: timed === "1" };
}
