import { useState } from "react";
import { BookOpen, Download, FileSpreadsheet, Users } from "lucide-react";
import { PageHeader, Panel } from "@/components/app/primitives";
import { Button } from "@/components/ui/button";
import { scheduler } from "@/services/scheduler";
import { toast } from "sonner";

function isTauriApp(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window as any).isTauri ||
    "__TAURI_INTERNALS__" in window ||
    "__TAURI__" in window
  );
}

export function TemplatesPage() {
  const [downloading, setDownloading] = useState<Record<string, boolean>>({});

  const handleDownloadTemplate = async (templateType: "course" | "elective") => {
    try {
      setDownloading((prev) => ({ ...prev, [templateType]: true }));
      const defaultFilename =
        templateType === "course"
          ? "Timetable_Scheduler_Course_Template.xlsx"
          : "Timetable_Scheduler_Elective_Enrollment_Template.xlsx";

      if (isTauriApp() && typeof scheduler.showSaveExcelDialog === "function") {
        const chosenPath = await scheduler.showSaveExcelDialog(defaultFilename);
        if (!chosenPath) {
          // User clicked Cancel in native Save As dialog
          return;
        }
        const toastId = toast.loading(`Saving ${templateType} template...`);
        const res = await scheduler.downloadTemplate?.(templateType, chosenPath);
        if (res && res.status === "success" && res.data?.path) {
          const savedPath = res.data.path;
          toast.success("Template Saved Successfully", {
            id: toastId,
            description: savedPath,
            action: {
              label: "Show in Finder",
              onClick: () => {
                scheduler.revealInFinder?.(savedPath);
              },
            },
          });
        } else if (res && res.status === "failed") {
          toast.error("Failed to Save Template", {
            id: toastId,
            description: res.message || "An error occurred while saving the template.",
          });
        }
      } else {
        // Browser / Demo mode
        const res = await scheduler.downloadTemplate?.(templateType);
        if (res && res.status === "success") {
          toast.success(
            `${templateType === "course" ? "Course" : "Elective"} Template Downloaded`,
            {
              description: res.data?.fileName || defaultFilename,
            }
          );
        } else {
          // Direct fallback if adapter doesn't provide it
          const anchor = document.createElement("a");
          anchor.href = `/templates/${defaultFilename}`;
          anchor.download = defaultFilename;
          document.body.appendChild(anchor);
          anchor.click();
          document.body.removeChild(anchor);
          toast.success("Template Downloaded", {
            description: defaultFilename,
          });
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error("Download Failed", { description: msg });
    } finally {
      setDownloading((prev) => ({ ...prev, [templateType]: false }));
    }
  };

  const templates = [
    {
      key: "course" as const,
      icon: BookOpen,
      title: "Course & Curriculum Template",
      fileName: "Timetable_Scheduler_Course_Template.xlsx",
      description:
        "Canonical Excel template for entering course catalogues, faculty assignments, student batch associations, weekly theory/lab hours, and room requirements. Used in Step 2 of the New Timetable wizard.",
      tags: ["Curriculum", "Faculty", "Batches", "Theory & Lab"],
    },
    {
      key: "elective" as const,
      icon: Users,
      title: "Elective Enrollment Template",
      fileName: "Timetable_Scheduler_Elective_Enrollment_Template.xlsx",
      description:
        "Canonical Excel template for entering student elective course registrations. Enables the elective analyzer to identify non-conflicting basket bundles and shared elective periods in Step 3.",
      tags: ["Elective Baskets", "Student Registrations", "Compatibility"],
    },
  ];

  return (
    <>
      <PageHeader
        title="Templates"
        description="Download canonical Excel templates to format and prepare your timetable data."
      />

      <div className="grid gap-4 md:grid-cols-2" data-tour="templates">
        {templates.map((t) => (
          <Panel key={t.key} title={t.title}>
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-center rounded-lg border border-border/40 bg-surface-2/60 p-8">
                <t.icon className="size-12 text-silver/70" />
              </div>

              <div className="space-y-2">
                <p className="text-[12.5px] text-muted-foreground leading-relaxed">
                  {t.description}
                </p>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {t.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded bg-surface-2 px-2 py-0.5 text-[10.5px] text-subtle border border-border/40 font-mono"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>

              <div className="pt-2 flex items-center justify-between border-t border-border/40">
                <div className="flex items-center gap-1.5 text-[11px] text-subtle font-mono truncate mr-2">
                  <FileSpreadsheet className="size-3.5 shrink-0" />
                  <span className="truncate">{t.fileName}</span>
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  className="shrink-0"
                  onClick={() => handleDownloadTemplate(t.key)}
                  disabled={downloading[t.key]}
                >
                  <Download className="size-3.5 mr-1.5" />
                  {downloading[t.key] ? "Downloading..." : "Download (.xlsx)"}
                </Button>
              </div>
            </div>
          </Panel>
        ))}
      </div>
    </>
  );
}
