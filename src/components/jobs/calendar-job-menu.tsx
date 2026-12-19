"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { ActionHint } from "@/components/jobs/action-hint";
import { calendarHoldMs, calendarMenuActions, calendarMoved, type CalendarMenuJob } from "@/lib/jobs-app/calendar-menu";

const jobTouchClass = "select-none [-webkit-touch-callout:none] [-webkit-user-select:none]";

export function JobPressButton({
  job,
  className,
  style,
  draggable,
  onDragStart,
  onOpen,
  onMenu,
  children,
}: {
  job: CalendarMenuJob | null;
  className: string;
  style?: CSSProperties;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void;
  onOpen: () => void;
  onMenu: (job: CalendarMenuJob) => void;
  children: ReactNode;
}) {
  const hold = useRef({ timer: 0, x: 0, y: 0, opened: false });

  function clearHold() {
    if (hold.current.timer) window.clearTimeout(hold.current.timer);
    hold.current.timer = 0;
  }

  function openMenu() {
    if (!job) return;
    hold.current.opened = true;
    clearHold();
    onMenu(job);
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!job || event.button !== 0) return;
    hold.current = { timer: 0, x: event.clientX, y: event.clientY, opened: false };
    hold.current.timer = window.setTimeout(openMenu, calendarHoldMs);
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (!hold.current.timer) return;
    if (calendarMoved(event.clientX - hold.current.x, event.clientY - hold.current.y)) clearHold();
  }

  function onPointerEnd() {
    clearHold();
  }

  function onContextMenu(event: MouseEvent<HTMLButtonElement>) {
    if (!job) return;
    event.preventDefault();
    openMenu();
  }

  function onClick(event: MouseEvent<HTMLButtonElement>) {
    if (hold.current.opened) {
      event.preventDefault();
      event.stopPropagation();
      hold.current.opened = false;
      return;
    }
    onOpen();
  }

  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={onDragStart}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onPointerLeave={onPointerEnd}
      onContextMenu={onContextMenu}
      onClick={onClick}
      className={`${className}${job ? ` ${jobTouchClass}` : ""}`}
      style={style}
    >
      {children}
    </button>
  );
}

export function CalendarJobMenu({
  job,
  onClose,
}: {
  job: CalendarMenuJob;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState("");
  const openedAt = useRef(Date.now());
  const actions = calendarMenuActions(job);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  function closeFromBackdrop() {
    if (Date.now() - openedAt.current < 400) return;
    onClose();
  }

  async function copyAddress() {
    if (!job.address) {
      setCopied("No address");
      return;
    }
    try {
      await navigator.clipboard.writeText(job.address);
      setCopied("Copied");
    } catch {
      setCopied("Could not copy");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/30" onClick={closeFromBackdrop}>
      <section
        role="dialog"
        aria-label={job.address || job.title}
        className="w-full rounded-t-2xl bg-white px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Job</p>
        <p className="mt-1 text-lg font-semibold">{job.address || job.title}</p>
        <div className="mt-3 flex flex-col gap-1">
          {actions.map((action) => {
            const disabled = (action.id === "maps" || action.id === "copy") && !job.address;
            if (action.id === "copy") {
              return (
                <div key={action.id} className="flex flex-col">
                  <button type="button" disabled={disabled} className="min-h-11 text-left text-base font-semibold disabled:opacity-40" onClick={() => void copyAddress()}>
                    {copied || action.label}
                  </button>
                  <ActionHint id={action.hint} />
                </div>
              );
            }
            if (!action.href || disabled) {
              return (
                <div key={action.id} className="flex flex-col">
                  <p className="min-h-11 text-base font-semibold text-slate-400">{action.label}</p>
                  <ActionHint id={action.hint} />
                </div>
              );
            }
            const external = action.href.startsWith("http");
            const className = "flex min-h-11 items-center text-base font-semibold";
            return (
              <div key={action.id} className="flex flex-col">
                {external ? (
                  <a className={className} href={action.href} target="_blank" rel="noopener noreferrer" onClick={onClose}>{action.label}</a>
                ) : (
                  <Link className={className} href={action.href} onClick={onClose}>{action.label}</Link>
                )}
                <ActionHint id={action.hint} />
              </div>
            );
          })}
        </div>
        <button type="button" className="mt-3 min-h-11 underline" onClick={onClose}>Close</button>
      </section>
    </div>
  );
}
