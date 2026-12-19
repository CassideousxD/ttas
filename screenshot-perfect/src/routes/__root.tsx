import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { AppShell } from "@/components/app/AppShell";
import { BootScreen } from "@/components/app/BootScreen";
import { PreferencesProvider } from "@/components/app/preferences";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TourProvider } from "@/features/tour/GuidedTour";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {error instanceof Error ? error.message : "Something went wrong on our end. You can try refreshing or head back home."}
        </p>
        {error instanceof Error && error.stack && (
          <details className="mt-4 text-left">
            <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
              Technical details
            </summary>
            <pre className="mt-2 max-h-40 overflow-auto rounded bg-surface-2 p-2 text-[11px] font-mono text-muted-foreground">
              {error.stack}
            </pre>
          </details>
        )}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Timetable Scheduler" },
      { name: "description", content: "Desktop interface for the Timetable Scheduler C++ engine." },
      { property: "og:title", content: "Timetable Scheduler" },
      { property: "og:description", content: "Desktop interface for the Timetable Scheduler C++ engine." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", href: "/favicon.ico", type: "image/x-icon" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" style={{ backgroundColor: "#08090b" }}>
      <head>
        <HeadContent />
      </head>
      <body style={{ backgroundColor: "#08090b", margin: 0 }}>
        <div
          id="pre-boot-splash"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9998,
            display: "grid",
            placeItems: "center",
            overflow: "hidden",
            background:
              "radial-gradient(ellipse at 50% 39%, rgba(190, 196, 207, 0.12) 0%, rgba(109, 115, 128, 0.055) 23%, transparent 53%), radial-gradient(ellipse at 50% 100%, rgba(255, 255, 255, 0.025), transparent 48%), #08090b",
            color: "#e7e9ee",
            fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', sans-serif",
          }}
        >
          <div
            style={{
              width: "min(420px, calc(100vw - 48px))",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              transform: "translateY(-2vh)",
            }}
          >
            <h1
              style={{
                margin: "0 0 36px 0",
                color: "#eceef2",
                fontSize: "clamp(27px, 4vw, 34px)",
                fontWeight: 560,
                letterSpacing: "-0.045em",
                lineHeight: 1.15,
              }}
            >
              Timetable Scheduler
            </h1>
            <div
              style={{
                width: "100%",
                height: "4px",
                overflow: "hidden",
                borderRadius: "999px",
                background: "rgba(255, 255, 255, 0.09)",
                position: "relative",
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: "35%",
                  borderRadius: "inherit",
                  background: "linear-gradient(90deg, #777d88, #f0f2f6)",
                  boxShadow: "0 0 12px rgba(225, 229, 237, 0.22)",
                }}
              />
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                width: "100%",
                marginTop: "12px",
                color: "#878b95",
                fontSize: "12px",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    width: "5px",
                    height: "5px",
                    borderRadius: "50%",
                    background: "#c9cdd5",
                    boxShadow: "0 0 8px rgba(220, 225, 235, 0.5)",
                  }}
                />
                <span>Starting application</span>
              </span>
              <span style={{ color: "#b4b7bf", fontVariantNumeric: "tabular-nums" }}>0%</span>
            </div>
          </div>
          <div
            style={{
              position: "fixed",
              bottom: "24px",
              left: 0,
              right: 0,
              color: "rgba(160, 164, 174, 0.45)",
              fontSize: "10px",
              letterSpacing: "0.12em",
              textAlign: "center",
              textTransform: "uppercase",
            }}
          >
            Timetable Scheduler
          </div>
          <script
            dangerouslySetInnerHTML={{
              __html: `if(typeof window!=='undefined'&&window.sessionStorage&&window.sessionStorage.getItem('timetable_scheduler_booted')==='true'){var p=document.getElementById('pre-boot-splash');if(p)p.style.display='none';}`,
            }}
          />
        </div>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <PreferencesProvider>
        <TooltipProvider delayDuration={200}>
          <TourProvider>
            <AppShell>
              {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
              <Outlet />
            </AppShell>
          </TourProvider>
          <Toaster theme="dark" position="bottom-right" />
          <BootScreen queryClient={queryClient} />
        </TooltipProvider>
      </PreferencesProvider>
    </QueryClientProvider>
  );
}
