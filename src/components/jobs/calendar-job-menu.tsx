"use client";

import Link from "next/link";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { ActionHint } from "@/components/jobs/action-hint";
import { calendarDragArmMs } from "@/lib/jobs-app/calendar-drag";
import { calendarHoldMs, calendarMenuActions, calendarMenuContactActions, calendarMenuHeaderContacts, calendarMoved, type CalendarMenuJob } from "@/lib/jobs-app/calendar-menu";
import { TemporaryBadge } from "@/components/jobs/temporary-badge";
import { writeCallPending } from "@/components/jobs/step-trigger";

const jobTouchClass = "select-none [-webkit-touch-callout:none] [-webkit-user-select:none]";

export function JobPressButton({
  job,
  className,
  style,
  draggable,
  onDragStart,
  onOpen,
  onMenu,
  touchDrag,
  onTouchDrop,
  children,
}: {
  job: CalendarMenuJob | null;
  className: string;
  style?: CSSProperties;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void;
  onOpen: () => void;
  onMenu: (job: CalendarMenuJob) => void;
  touchDrag?: boolean;
  onTouchDrop?: (clientX: number, clientY: number) => void;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const hold = useRef({ timer: 0, arm: 0, x: 0, y: 0, opened: false, dragged: false, armed: false, dragging: false, pointer: -1, touch: false });
  const dropAt = useRef(onTouchDrop);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const [lifted, setLifted] = useState(false);

  useEffect(() => {
    dropAt.current = onTouchDrop;
  }, [onTouchDrop]);

  function clearTimers() {
    if (hold.current.timer) window.clearTimeout(hold.current.timer);
    if (hold.current.arm) window.clearTimeout(hold.current.arm);
    hold.current.timer = 0;
    hold.current.arm = 0;
  }

  function restoreDrag() {
    if (button.current) button.current.draggable = Boolean(draggable);
  }

  function resetTouch() {
    hold.current.armed = false;
    hold.current.dragging = false;
    hold.current.pointer = -1;
    hold.current.touch = false;
    setGhost(null);
    setLifted(false);
    restoreDrag();
  }

  function openMenu() {
    if (!job) return;
    hold.current.opened = true;
    clearTimers();
    resetTouch();
    onMenu(job);
  }

  function armDrag() {
    hold.current.arm = 0;
    if (!hold.current.touch || hold.current.opened || hold.current.dragging) return;
    hold.current.armed = true;
    setLifted(true);
    const node = button.current;
    if (node && hold.current.pointer >= 0) {
      try {
        node.setPointerCapture(hold.current.pointer);
      } catch {
        /* capture is optional when the browser already tracks the pointer */
      }
    }
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!job || event.button !== 0) return;
    clearTimers();
    hold.current = { timer: 0, arm: 0, x: event.clientX, y: event.clientY, opened: false, dragged: false, armed: false, dragging: false, pointer: event.pointerId, touch: Boolean(touchDrag && event.pointerType !== "mouse") };
    hold.current.timer = window.setTimeout(openMenu, calendarHoldMs);
    if (!hold.current.touch) return;
    event.currentTarget.draggable = false;
    hold.current.arm = window.setTimeout(armDrag, calendarDragArmMs);
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const dx = event.clientX - hold.current.x;
    const dy = event.clientY - hold.current.y;
    if (hold.current.dragging) {
      event.preventDefault();
      setGhost({ x: event.clientX, y: event.clientY });
      return;
    }
    if (hold.current.armed && calendarMoved(dx, dy)) {
      clearTimers();
      hold.current.dragging = true;
      hold.current.dragged = true;
      setGhost({ x: event.clientX, y: event.clientY });
      event.preventDefault();
      return;
    }
    if (!hold.current.timer && !hold.current.arm) return;
    if (calendarMoved(dx, dy)) {
      clearTimers();
      if (hold.current.touch && !hold.current.armed) resetTouch();
    }
  }

  function finishPointer(event: PointerEvent<HTMLButtonElement>, drop: boolean) {
    const dragged = hold.current.dragging;
    const x = event.clientX;
    const y = event.clientY;
    clearTimers();
    if (dragged && drop) onTouchDrop?.(x, y);
    if (dragged) hold.current.dragged = true;
    resetTouch();
  }

  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    finishPointer(event, true);
  }

  function onPointerCancel(event: PointerEvent<HTMLButtonElement>) {
    finishPointer(event, false);
  }

  function onPointerLeave() {
    if (hold.current.armed || hold.current.dragging) return;
    clearTimers();
  }

  useEffect(() => {
    if (!touchDrag) return;
    const move = (event: globalThis.PointerEvent) => {
      if (!hold.current.touch || event.pointerId !== hold.current.pointer) return;
      const dx = event.clientX - hold.current.x;
      const dy = event.clientY - hold.current.y;
      if (hold.current.dragging) {
        event.preventDefault();
        setGhost({ x: event.clientX, y: event.clientY });
        return;
      }
      if (hold.current.armed && calendarMoved(dx, dy)) {
        clearTimers();
        hold.current.dragging = true;
        hold.current.dragged = true;
        setGhost({ x: event.clientX, y: event.clientY });
        event.preventDefault();
      }
    };
    const up = (event: globalThis.PointerEvent) => {
      if (!hold.current.touch || event.pointerId !== hold.current.pointer) return;
      if (!hold.current.armed && !hold.current.dragging) return;
      const dragged = hold.current.dragging;
      clearTimers();
      if (dragged) dropAt.current?.(event.clientX, event.clientY);
      if (dragged) hold.current.dragged = true;
      hold.current.armed = false;
      hold.current.dragging = false;
      hold.current.pointer = -1;
      hold.current.touch = false;
      setGhost(null);
      setLifted(false);
      if (button.current) button.current.draggable = Boolean(draggable);
    };
    const cancel = (event: globalThis.PointerEvent) => {
      if (!hold.current.touch || event.pointerId !== hold.current.pointer) return;
      if (!hold.current.armed && !hold.current.dragging) return;
      clearTimers();
      hold.current.armed = false;
      hold.current.dragging = false;
      hold.current.pointer = -1;
      hold.current.touch = false;
      setGhost(null);
      setLifted(false);
      if (button.current) button.current.draggable = Boolean(draggable);
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [draggable, touchDrag]);

  function onContextMenu(event: MouseEvent<HTMLButtonElement>) {
    if (!job) return;
    event.preventDefault();
    openMenu();
  }

  function onClick(event: MouseEvent<HTMLButtonElement>) {
    if (hold.current.opened || hold.current.dragged) {
      event.preventDefault();
      event.stopPropagation();
      hold.current.opened = false;
      hold.current.dragged = false;
      return;
    }
    onOpen();
  }

  useEffect(() => {
    const node = button.current;
    if (!node || !touchDrag) return;
    const blockScroll = (event: TouchEvent) => {
      if (hold.current.armed || hold.current.dragging) event.preventDefault();
    };
    node.addEventListener("touchmove", blockScroll, { passive: false });
    return () => node.removeEventListener("touchmove", blockScroll);
  }, [touchDrag]);

  return (
    <>
      <button
        ref={button}
        type="button"
        draggable={draggable}
        onDragStart={onDragStart}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onContextMenu={onContextMenu}
        onClick={onClick}
        className={`${className}${job ? ` ${jobTouchClass}` : ""}${touchDrag ? " touch-pan-x" : ""}${lifted ? " touch-none ring-2 ring-brand-orange" : ""}`}
        style={style}
      >
        {children}
      </button>
      {ghost && typeof document !== "undefined" ? createPortal(
        <div
          className="pointer-events-none fixed z-50 max-w-[70vw] truncate rounded-full border border-brand-orange bg-orange-50 px-3 py-2 text-sm font-semibold shadow-lg"
          style={{ left: ghost.x + 12, top: ghost.y - 28 }}
        >
          {children}
        </div>,
        document.body,
      ) : null}
    </>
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
  const contactActions = calendarMenuContactActions(job);
  const headerContacts = calendarMenuHeaderContacts(job);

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
        {headerContacts.length > 0 ? (
          <div className="mt-2 flex flex-col gap-1">
            {headerContacts.map((contact) => (
              <p key={`${contact.role ?? ""}-${contact.name}`} className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                {contact.role === "other" ? <TemporaryBadge business={job.business} note={contact.note} /> : null}
                <span>{contact.name}</span>
              </p>
            ))}
          </div>
        ) : null}
        <div className="mt-3 flex flex-col gap-1">
          {contactActions.map((action) => {
            const native = action.href.startsWith("tel:") || action.href.startsWith("sms:");
            const className = "flex min-h-11 items-center gap-2 text-base font-semibold";
            const label = (
              <>
                {action.badge ? <TemporaryBadge business={job.business} note={action.note} /> : null}
                <span>{action.label}</span>
              </>
            );
            return (
              <div key={action.id} className="flex flex-col">
                {native ? (
                  <a className={className} href={action.href} onClick={() => { if (action.href.startsWith("tel:")) writeCallPending(job.jobId, job.business); onClose(); }}>{label}</a>
                ) : (
                  <Link className={className} href={action.href} onClick={onClose}>{label}</Link>
                )}
                <ActionHint id={action.hint} />
              </div>
            );
          })}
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
            const external = action.href.startsWith("http") || action.href.startsWith("tel:") || action.href.startsWith("sms:");
            const className = "flex min-h-11 items-center text-base font-semibold";
            return (
              <div key={action.id} className="flex flex-col">
                {external ? (
                  <a className={className} href={action.href} {...(action.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})} onClick={onClose}>{action.label}</a>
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
