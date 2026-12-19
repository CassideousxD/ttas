import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isSessionBooted } from "@/components/app/BootScreen";
import { tourSteps, type TourStep } from "./steps";

export const TOUR_SEEN_KEY = "timetable-tour-seen-v1";

export function hasSeenTour(): boolean {
  try {
    return localStorage.getItem(TOUR_SEEN_KEY) === "true";
  } catch {
    return true; // storage unavailable: never nag
  }
}

function markTourSeen() {
  try {
    localStorage.setItem(TOUR_SEEN_KEY, "true");
  } catch {
    /* ignore */
  }
}

interface TourApi {
  start: () => void;
  active: boolean;
}

const TourCtx = createContext<TourApi>({ start: () => {}, active: false });
export const useTour = () => useContext(TourCtx);

function findTarget(step: TourStep): { el: HTMLElement; index: number } | null {
  const selectors = step.targets ?? [];
  for (let i = 0; i < selectors.length; i++) {
    const nodes = document.querySelectorAll<HTMLElement>(selectors[i]!);
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { el, index: i };
    }
  }
  return null;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const GAP = 14;
const CARD_W = 340;
const EDGE = 12;

/** Places the card beside the highlight where it fits: right, below, above, left; then clamps it on screen. */
export function placeCard(
  target: Rect | null,
  card: { width: number; height: number },
  vw: number,
  vh: number,
) {
  if (!target)
    return {
      top: Math.max(EDGE, (vh - card.height) / 2),
      left: Math.max(EDGE, (vw - card.width) / 2),
    };
  const clampX = (x: number) => Math.min(Math.max(EDGE, x), Math.max(EDGE, vw - card.width - EDGE));
  const clampY = (y: number) =>
    Math.min(Math.max(EDGE, y), Math.max(EDGE, vh - card.height - EDGE));
  const right = target.left + target.width + GAP;
  if (right + card.width + EDGE <= vw) return { left: right, top: clampY(target.top) };
  const below = target.top + target.height + GAP;
  if (below + card.height + EDGE <= vh) return { left: clampX(target.left), top: below };
  const above = target.top - GAP - card.height;
  if (above >= EDGE) return { left: clampX(target.left), top: above };
  const left = target.left - GAP - card.width;
  if (left >= EDGE) return { left, top: clampY(target.top) };
  return { left: clampX(target.left), top: clampY(vh - card.height - EDGE) };
}

function TourOverlay({
  index,
  onIndex,
  onClose,
}: {
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const step = tourSteps[index]!;
  const [usedFallback, setUsedFallback] = useState(false);
  const [settled, setSettled] = useState(false);
  const [hasTarget, setHasTarget] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const spotRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  // Animation state lives in refs and is written straight to the DOM each frame, so moving the
  // highlight never re-renders React or restarts a CSS transition mid-flight.
  const anim = useRef<{
    spot: Rect | null;
    card: { left: number; top: number } | null;
    last: number;
  }>({
    spot: null,
    card: null,
    last: 0,
  });
  const isLast = index === tourSteps.length - 1;

  // Go to the step's page.
  useEffect(() => {
    if (step.route && path !== step.route) void router.navigate({ to: step.route });
  }, [step.route, path, router]);

  // Find the target (pages render after navigation and transitions), then glide the highlight and card onto it.
  useEffect(() => {
    setSettled(false);
    let raf = 0;
    let el: HTMLElement | null = null;
    let scrolled = false;
    let goal: Rect | null = null; // where the highlight should be
    let ready = false;
    const startedAt = performance.now();
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    const tick = (now: number) => {
      const current = router.state.location.pathname.replace(/\/$/, "") || "/";
      const onPage = !step.route || current === (step.route.replace(/\/$/, "") || "/");
      if (onPage) {
        const found = findTarget(step);
        // Wait briefly for the preferred target; settle for a fallback only after that.
        const waited = now - startedAt > 900;
        if (found && (found.index === 0 || waited)) {
          if (found.el !== el) {
            el = found.el;
            scrolled = false;
          }
          if (!scrolled) {
            scrolled = true;
            const r0 = el.getBoundingClientRect();
            if (r0.top < 0 || r0.bottom > window.innerHeight)
              el.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
          }
          const r = el.getBoundingClientRect();
          goal = {
            top: r.top - PAD,
            left: r.left - PAD,
            width: r.width + PAD * 2,
            height: r.height + PAD * 2,
          };
          setUsedFallback(found.index > 0);
          setHasTarget(true);
          ready = true;
        } else if (!found && waited) {
          el = null;
          goal = null;
          setUsedFallback(false);
          setHasTarget(false);
          ready = true;
        }
      }

      if (ready) {
        const a = anim.current;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // No target: the hole closes to a point in the middle, which dims the whole page.
        const spotGoal = goal ?? { top: vh / 2, left: vw / 2, width: 0, height: 0 };
        const card = cardRef.current;
        const size = card
          ? { width: card.offsetWidth, height: card.offsetHeight }
          : { width: CARD_W, height: 200 };
        const cardGoal = placeCard(goal, size, vw, vh);
        // Frame-rate independent easing: covers ~90% of the remaining distance every ~160 ms.
        const dt = a.last ? Math.min(now - a.last, 64) : 16;
        const k = reduceMotion ? 1 : 1 - Math.exp(-dt / 70);
        const lerp = (from: number, to: number) =>
          Math.abs(to - from) < 0.3 ? to : from + (to - from) * k;
        a.spot = a.spot
          ? {
              top: lerp(a.spot.top, spotGoal.top),
              left: lerp(a.spot.left, spotGoal.left),
              width: lerp(a.spot.width, spotGoal.width),
              height: lerp(a.spot.height, spotGoal.height),
            }
          : spotGoal;
        a.card = a.card
          ? { left: lerp(a.card.left, cardGoal.left), top: lerp(a.card.top, cardGoal.top) }
          : cardGoal;
        a.last = now;
        const s = spotRef.current;
        if (s) {
          s.style.transform = `translate3d(${a.spot.left}px, ${a.spot.top}px, 0)`;
          s.style.width = `${a.spot.width}px`;
          s.style.height = `${a.spot.height}px`;
        }
        if (card) card.style.transform = `translate3d(${a.card.left}px, ${a.card.top}px, 0)`;
        setSettled(true);
      } else {
        anim.current.last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [step, router]);

  useEffect(() => {
    if (settled) nextRef.current?.focus({ preventScroll: true });
  }, [settled, index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (isLast) onClose();
        else onIndex(index + 1);
      } else if (e.key === "ArrowLeft" && index > 0) {
        e.preventDefault();
        onIndex(index - 1);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, isLast, onClose, onIndex]);

  const body = usedFallback && step.fallbackBody ? step.fallbackBody : step.body;

  return (
    <div className="fixed inset-0 z-[200]" data-testid="guided-tour">
      {/* Click shield: the page stays visible but inert while the tour is open. */}
      <div className="absolute inset-0" aria-hidden onClick={(e) => e.stopPropagation()} />
      <div
        ref={spotRef}
        aria-hidden
        className="pointer-events-none fixed top-0 left-0 rounded-xl"
        style={{
          width: 0,
          height: 0,
          willChange: "transform, width, height",
          // A spread shadow with no blur: cheap to repaint while the highlight moves.
          boxShadow: "0 0 0 9999px rgba(4, 5, 7, 0.68)",
          opacity: settled ? 1 : 0,
          transition: "opacity 160ms ease-out",
        }}
      >
        <div
          className="absolute inset-0 rounded-xl border-2 border-silver/80"
          style={{ opacity: hasTarget ? 1 : 0, transition: "opacity 160ms ease-out" }}
        />
      </div>
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="panel fixed top-0 left-0 flex flex-col gap-3 p-4 shadow-2xl"
        style={{
          width: CARD_W,
          maxWidth: `calc(100vw - ${EDGE * 2}px)`,
          willChange: "transform",
          opacity: settled ? 1 : 0,
          transition: "opacity 160ms ease-out",
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="tour-title" className="text-[14px] font-semibold text-foreground">
            {step.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close tour"
            className="-mt-1 -mr-1 rounded-md p-1 text-muted-foreground hover:bg-surface-2 hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
        <p id="tour-body" className="text-[12.5px] leading-relaxed text-muted-foreground">
          {body}
        </p>
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="tnum text-[11px] text-subtle" aria-live="polite">
            Step {index + 1} of {tourSteps.length}
          </span>
          <div className="flex items-center gap-1.5">
            {!isLast && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2.5 text-[12px] text-muted-foreground"
                onClick={onClose}
              >
                Skip tour
              </Button>
            )}
            {index > 0 && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-[12px]"
                onClick={() => onIndex(index - 1)}
              >
                Back
              </Button>
            )}
            <Button
              ref={nextRef}
              size="sm"
              className="h-7 px-3 text-[12px]"
              onClick={() => (isLast ? onClose() : onIndex(index + 1))}
            >
              {isLast ? "Finish" : index === 0 ? "Start" : "Next"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Hosts the guided walkthrough: starts it once on first launch (after the boot screen) and lets any page restart it. */
export function TourProvider({
  children,
  autoStart = true,
}: {
  children: ReactNode;
  autoStart?: boolean;
}) {
  const [index, setIndex] = useState<number | null>(null);

  const start = useCallback(() => {
    markTourSeen();
    setIndex(0);
  }, []);
  const close = useCallback(() => setIndex(null), []);

  useEffect(() => {
    if (!autoStart || hasSeenTour()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = setInterval(() => {
      if (!isSessionBooted()) return;
      clearInterval(poll);
      timer = setTimeout(() => {
        if (!hasSeenTour()) start();
      }, 700);
    }, 250);
    return () => {
      clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
  }, [autoStart, start]);

  const api = useMemo(() => ({ start, active: index !== null }), [start, index]);

  return (
    <TourCtx.Provider value={api}>
      {children}
      {index !== null && <TourOverlay index={index} onIndex={setIndex} onClose={close} />}
    </TourCtx.Provider>
  );
}
