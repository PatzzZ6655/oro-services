"use client";

import { useEffect } from "react";
import { preventTodayPullGesture } from "@/lib/jobs-app/home-refresh";

/** Scope to Today. Keep regular vertical scroll, horizontal gestures and
 * pinch zoom intact. A deliberate Refresh and return-to-page revalidation
 * remain unchanged. */
export function usePreventTodayPullRefresh() {
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const oldHtml = html.style.overscrollBehaviorY;
    const oldBody = body.style.overscrollBehaviorY;
    html.style.overscrollBehaviorY = "none";
    body.style.overscrollBehaviorY = "none";
    let start: { x: number; y: number } | null = null;
    const onStart = (event: TouchEvent) => {
      const t = event.touches[0];
      start = event.touches.length === 1 && t ? {x:t.clientX,y:t.clientY} : null;
    };
    const onMove = (event: TouchEvent) => {
      const t = event.touches[0];
      if (!start || !t || event.touches.length !== 1 || !event.cancelable) return;
      let scrolled = window.scrollY > 0;
      let node = event.target instanceof Element ? event.target : null;
      while (node && !scrolled) {
        if (node instanceof HTMLElement && node.scrollTop > 0) scrolled = true;
        node = node.parentElement;
      }
      if (preventTodayPullGesture({dx:t.clientX-start.x,dy:t.clientY-start.y,scrolled})) event.preventDefault();
    };
    const clear = () => { start = null; };
    document.addEventListener("touchstart", onStart, {passive:true});
    document.addEventListener("touchmove", onMove, {passive:false});
    document.addEventListener("touchend", clear);
    document.addEventListener("touchcancel", clear);
    return () => {
      html.style.overscrollBehaviorY = oldHtml;
      body.style.overscrollBehaviorY = oldBody;
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", clear);
      document.removeEventListener("touchcancel", clear);
    };
  }, []);
}
