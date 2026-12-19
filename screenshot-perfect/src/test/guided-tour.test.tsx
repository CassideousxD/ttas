import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import type { ReactNode } from "react";

const navigate = vi.fn();
const routerState = { location: { pathname: "/" } };

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate, state: routerState }),
  useRouterState: ({ select }: { select: (s: typeof routerState) => unknown }) =>
    select(routerState),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

import { TourProvider, TOUR_SEEN_KEY, placeCard, useTour } from "@/features/tour/GuidedTour";
import { tourSteps } from "@/features/tour/steps";
import { HelpPage } from "@/features/help/HelpPage";
import { markSessionBooted, resetBootStateForTesting } from "@/components/app/BootScreen";

function StartButton() {
  const { start } = useTour();
  return <button onClick={start}>open tour</button>;
}

describe("guided tour", () => {
  beforeEach(() => {
    localStorage.clear();
    navigate.mockReset();
    routerState.location.pathname = "/";
    resetBootStateForTesting();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("covers the whole workflow in order", () => {
    expect(tourSteps.map((s) => s.id)).toEqual([
      "welcome",
      "templates",
      "create-workspace",
      "course-sheet",
      "elective-files",
      "analyze",
      "approve",
      "generate",
      "review",
      "export",
      "done",
    ]);
  });

  it("places the card beside the highlight, below it when there is no room, and centred without one", () => {
    const card = { width: 340, height: 180 };
    expect(placeCard({ top: 100, left: 100, width: 200, height: 40 }, card, 1400, 900)).toEqual({
      left: 314,
      top: 100,
    });
    expect(placeCard({ top: 100, left: 1100, width: 280, height: 40 }, card, 1400, 900)).toEqual({
      left: 1048,
      top: 154,
    });
    expect(placeCard(null, card, 1400, 900)).toEqual({ left: 530, top: 360 });
  });

  it("starts by itself on first launch once the boot screen is done, and only once", async () => {
    vi.useFakeTimers();
    const { unmount } = render(
      <TourProvider>
        <div />
      </TourProvider>,
    );
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByTestId("guided-tour")).toBeNull(); // still booting

    markSessionBooted();
    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.getByTestId("guided-tour")).toBeInTheDocument();
    expect(localStorage.getItem(TOUR_SEEN_KEY)).toBe("true");
    unmount();

    render(
      <TourProvider>
        <div />
      </TourProvider>,
    );
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByTestId("guided-tour")).toBeNull();
  });

  it("moves with Next and Back, opens each step's page, and closes on Skip", () => {
    render(
      <TourProvider autoStart={false}>
        <StartButton />
      </TourProvider>,
    );
    fireEvent.click(screen.getByText("open tour"));

    expect(screen.getByRole("dialog")).toHaveTextContent("Welcome to Timetable Scheduler");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Get the course sheet template");
    expect(navigate).toHaveBeenLastCalledWith({ to: "/templates" });

    routerState.location.pathname = "/templates";
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Create a workspace");
    expect(navigate).toHaveBeenLastCalledWith({ to: "/workspaces" });

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Get the course sheet template");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByRole("dialog")).toHaveTextContent("Step 3 of 11");

    fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByTestId("guided-tour")).toBeNull();
  });

  it("closes with Escape and finishes on the last step", () => {
    render(
      <TourProvider autoStart={false}>
        <StartButton />
      </TourProvider>,
    );
    fireEvent.click(screen.getByText("open tour"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("guided-tour")).toBeNull();

    fireEvent.click(screen.getByText("open tour"));
    for (let i = 0; i < tourSteps.length - 1; i++) fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByRole("dialog")).toHaveTextContent("You\u2019re all set");
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(screen.queryByTestId("guided-tour")).toBeNull();
  });

  it("can be replayed from the Help page", () => {
    localStorage.setItem(TOUR_SEEN_KEY, "true");
    render(
      <TourProvider>
        <HelpPage />
      </TourProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /take the guided tour/i }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Welcome to Timetable Scheduler");
  });
});
