import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Download, FileText, AlertTriangle, Sparkles, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, KV, PageHeader, Panel, PendingNotice } from "@/components/app/primitives";
import { DemoBadge, StatusBadge } from "@/components/app/status";
import { ResultView } from "@/components/app/ResultView";
import { WorkspaceEmptyState } from "@/components/app/WorkspaceEmptyState";
import { useServiceAction } from "@/components/app/use-service-action";
import { activeWorkspaceQuery, reportsQuery } from "@/services/scheduler/queries";
import { scheduler } from "@/services/scheduler";
import type { ReportEntry } from "@/types/scheduler";
import { cn } from "@/lib/utils";

function isTauriApp(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window as any).isTauri ||
    "__TAURI_INTERNALS__" in window ||
    "__TAURI__" in window
  );
}

const sourceLabel = {
  demo: "Demonstration data",
  file: "Existing project files",
  solver: "C++ solver & validator output",
} as const;

function ReportPreview({
  r,
  onExportPdf,
  isExportingPdf,
}: {
  r: ReportEntry;
  onExportPdf: () => void;
  isExportingPdf: boolean;
}) {
  const isValidation = r.id === "validation";
  const isPdf = r.id === "pdf_export";
  const isElectives = r.id === "electives";

  const totalCollisionsRow = r.rows?.find((row) =>
    row.label.toLowerCase().includes("total collision")
  );
  const isClean =
    totalCollisionsRow &&
    (totalCollisionsRow.value === "0" || totalCollisionsRow.value.toLowerCase().includes("conflict-free"));

  return (
    <div className="relative overflow-hidden rounded-xl border border-border/40 bg-surface-2/60 backdrop-blur-md p-6">
      {r.source === "demo" && (
        <div
          aria-hidden
          className="pointer-events-none absolute top-6 right-[-40px] rotate-45 bg-warn/15 px-12 py-1 text-[10px] font-bold tracking-widest text-warn uppercase"
        >
          Demo preview
        </div>
      )}

      <div className="flex items-center justify-between gap-3 mb-2">
        <div className="text-[11px] font-bold uppercase tracking-wider text-subtle flex items-center gap-1.5">
          <FileText className="size-3 text-silver" />
          Authoritative Report
        </div>
        <StatusBadge
          kind={
            r.status === "available"
              ? "available"
              : r.status === "integration_pending"
              ? "integration_pending"
              : "unavailable"
          }
          label={r.status === "available" ? "Ready" : undefined}
        />
      </div>

      <h3 className="text-[19px] font-semibold tracking-tight text-foreground">{r.title}</h3>
      <p className="mt-1 mb-5 text-[13px] text-muted-foreground">{r.description}</p>

      {r.status === "available" && r.rows && r.rows.length > 0 ? (
        <div className="space-y-5">
          {/* Validation banner */}
          {isValidation && (
            <div
              className={cn(
                "flex items-center gap-2.5 rounded-lg border p-3 text-[12.5px]",
                isClean
                  ? "bg-ok/10 border-ok/30 text-ok"
                  : "bg-bad/10 border-bad/30 text-bad"
              )}
            >
              {isClean ? (
                <>
                  <CheckCircle2 className="size-4 shrink-0" />
                  <span>
                    Independent C++ validator verified 0 constraint violations across batch, faculty, room, and duration boundaries.
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="size-4 shrink-0" />
                  <span>
                    Constraint audit detected collisions requiring schedule adjustment or rescheduling.
                  </span>
                </>
              )}
            </div>
          )}

          {/* Electives banner */}
          {isElectives && (
            <div className="flex items-center gap-2.5 rounded-lg border border-silver/30 bg-silver/5 p-3 text-[12.5px] text-muted-foreground">
              <Layers className="size-4 shrink-0 text-silver" />
              <span>
                Multi-dimensional feasibility matrix distinguishing student cohort overlap from faculty availability and course constraints.
              </span>
            </div>
          )}

          {/* Key Value Rows */}
          <div className="rounded-lg border border-border/30 bg-surface/40 p-4">
            <dl className="divide-y divide-border/20">
              {r.rows.map((row) => (
                <KV key={row.label} label={row.label}>
                  <span className="font-mono text-[12.5px] text-foreground font-medium">
                    {row.value}
                  </span>
                </KV>
              ))}
            </dl>
          </div>

          {/* PDF interactive action */}
          {isPdf && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
              <p className="text-[12px] text-subtle">
                Generates a landscape vector PDF matching the official department layout.
              </p>
              <Button
                size="sm"
                variant="secondary"
                onClick={onExportPdf}
                disabled={isExportingPdf}
                className="shrink-0"
              >
                <Download className="size-3.5 mr-1.5" />
                {isExportingPdf ? "Generating PDF..." : "Export / Generate PDF"}
              </Button>
            </div>
          )}
        </div>
      ) : r.status === "unavailable" ? (
        <div className="rounded-lg border border-border/40 bg-surface/30 p-6 text-center">
          <p className="text-[13px] text-muted-foreground">
            This report is currently unavailable for the active workspace.
          </p>
          <p className="mt-1 text-[11.5px] text-subtle">
            Generate a timetable or import curriculum and elective documents to activate this report.
          </p>
        </div>
      ) : (
        <PendingNotice>
          This report depends on {sourceLabel[r.source]?.toLowerCase() ?? "solver output"}, which is not connected yet.
        </PendingNotice>
      )}
    </div>
  );
}

export function ReportsPage() {
  const activeWsRes = useQuery(activeWorkspaceQuery);
  const activeWs = activeWsRes.data?.status === "success" ? activeWsRes.data.data : null;
  const hasActiveWorkspace = Boolean(activeWs?.id);

  const reports = useQuery({
    ...reportsQuery,
    enabled: hasActiveWorkspace,
  });
  const [selId, setSelId] = useState("summary");
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const exportPdf = useServiceAction(() => scheduler.exportTimetablePdf(), "PDF exported successfully");
  const isDemo = reports.data?.status === "success" && reports.data.source === "demo";

  const handleExportPdf = async () => {
    if (isDemo) {
      exportPdf.mutate(undefined);
      return;
    }

    try {
      setIsExportingPdf(true);
      const defaultFilename = "Timetable_Scheduler_Department_Report.pdf";

      let chosenPath: string | undefined = undefined;
      if (isTauriApp() && typeof scheduler.showSavePdfDialog === "function") {
        const selected = await scheduler.showSavePdfDialog(defaultFilename);
        if (!selected) {
          // User cancelled native Save As dialog
          return;
        }
        chosenPath = selected;
      }

      const toastId = toast.loading("Exporting department PDF...");
      const res = await scheduler.exportTimetablePdf(chosenPath);

      if (res.status === "success") {
        const outPath = res.data?.path || chosenPath || "timetable_export.pdf";
        toast.success("Timetable PDF Exported", {
          id: toastId,
          description: outPath,
          action: {
            label: "Show in Finder",
            onClick: () => {
              scheduler.revealInFinder?.(outPath);
            },
          },
        });
      } else {
        toast.error("PDF Export Failed", {
          id: toastId,
          description: res.message || "Failed to generate PDF.",
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error("PDF Export Failed", {
        description: msg,
      });
    } finally {
      setIsExportingPdf(false);
    }
  };

  if (!hasActiveWorkspace) {
    return (
      <>
        <PageHeader
          title="Reports"
          description="Timetable validation, resource allocation, and elective compatibility summaries."
          badge={
            <span className="flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] text-muted-foreground">
              <span className="size-1.5 rounded-full bg-muted-foreground/40" />
              No workspace selected
            </span>
          }
        />
        <WorkspaceEmptyState
          title="No workspace selected"
          description="No workspace is selected. Select or create a workspace to view validation, elective compatibility, and allocation reports."
          icon={FileText}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Reports"
        description="Comprehensive summaries of institutional schedules, resource allocations, constraint validation, and elective feasibility."
        badge={isDemo ? <DemoBadge /> : undefined}
        actions={
          <Button
            size="sm"
            variant="secondary"
            onClick={handleExportPdf}
            disabled={isExportingPdf || exportPdf.isPending}
            data-tour="export-pdf"
          >
            <Download className="size-3.5 mr-1.5" />
            {isExportingPdf || exportPdf.isPending ? "Exporting..." : "Export Department PDF"}
          </Button>
        }
      />

      {exportPdf.data?.status === "integration_pending" && (
        <div className="mb-4">
          <PendingNotice title="Export PDF">{exportPdf.data.message}</PendingNotice>
        </div>
      )}

      <ResultView query={reports}>
        {(list) => {
          const sel = list.find((r) => r.id === selId) ?? list[0];
          return (
            <div className="grid gap-5 lg:grid-cols-[340px_1fr]">
              <Panel title="Available Reports" bodyClassName="p-2 space-y-1">
                <ul className="space-y-1">
                  {list.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setSelId(r.id)}
                        aria-current={sel?.id === r.id}
                        className={cn(
                          "w-full rounded-lg border border-transparent p-3 text-left transition-all",
                          "hover:bg-surface-2/80 hover:border-border/30",
                          sel?.id === r.id && "bg-surface-3/80 border-border/50 shadow-sm"
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[13.5px] text-foreground">
                            {r.title}
                          </span>
                          <StatusBadge
                            kind={
                              r.status === "available"
                                ? "available"
                                : r.status === "integration_pending"
                                ? "integration_pending"
                                : "unavailable"
                            }
                            label={r.status === "available" ? "Ready" : undefined}
                          />
                        </div>
                        <div className="text-[11.5px] text-muted-foreground mt-0.5 line-clamp-1">
                          {r.description}
                        </div>
                        <div className="text-[10.5px] text-subtle mt-1.5 flex items-center gap-1 font-mono">
                          <span>Source:</span>
                          <span className="text-silver/80">{sourceLabel[r.source]}</span>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              </Panel>

              <Panel
                title="Report Details"
                actions={
                  sel && (
                    <span className="text-[11.5px] text-muted-foreground">
                      Source: <span className="text-silver">{sourceLabel[sel.source]}</span>
                    </span>
                  )
                }
              >
                {sel ? (
                  <ReportPreview
                    r={sel}
                    onExportPdf={handleExportPdf}
                    isExportingPdf={isExportingPdf || exportPdf.isPending}
                  />
                ) : (
                  <EmptyState icon={FileText} title="Select a report to preview" />
                )}
              </Panel>
            </div>
          );
        }}
      </ResultView>
    </>
  );
}
