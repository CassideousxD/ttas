import { useState, useMemo, useRef, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as TanStackRouter from "@tanstack/react-router";

const useNoopRouter = (_opts?: { warn?: boolean }) => undefined;
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Building2,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckCircle2,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FileUp,
  FolderOpen,
  Info,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PageHeader, Panel, SummaryCard } from "@/components/app/primitives";
import { GenerationProgress } from "@/components/app/GenerationProgress";
import { FileDropZone } from "@/components/ui/file-drop-zone";
import {
  activeWorkspaceQuery,
  statusQuery,
  timetableQuery,
  workspacesQuery,
} from "@/services/scheduler/queries";
import { scheduler } from "@/services/scheduler";
import { getWorkspaceLifecycle } from "@/services/scheduler/lifecycle";
import { readFileBytes } from "@/lib/utils";
import { toast } from "sonner";
import type {
  ElectiveAnalysisSummary,
  NormalizeResult,
  WorkspaceItem,
} from "@/types/scheduler";

function isTauriApp(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window as any).isTauri ||
    "__TAURI_INTERNALS__" in window ||
    "__TAURI__" in window
  );
}

export function WorkspacesPage() {
  const queryClient = useQueryClient();
  const workspacesRes = useQuery(workspacesQuery);

  const manifest = workspacesRes.data?.status === "success" ? workspacesRes.data.data : null;
  const activeId = manifest?.activeWorkspaceId;
  const allWorkspaces = manifest?.workspaces ?? [];

  // Selected workspace for inspection & preparation panel (defaults to active workspace)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);

  const selectedWorkspace = useMemo(() => {
    if (selectedWorkspaceId) {
      const found = allWorkspaces.find((w) => w.id === selectedWorkspaceId);
      if (found) return found;
    }
    return (
      (activeId ? allWorkspaces.find((w) => w.id === activeId) : null) ??
      null
    );
  }, [allWorkspaces, selectedWorkspaceId, activeId]);

  // Create Workspace Modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("Spring 2027 Timetable");
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false);
  const [initialCurriculumFile, setInitialCurriculumFile] = useState<File | null>(null);

  const hasUseRouter = Object.prototype.hasOwnProperty.call(TanStackRouter, "useRouter");
  const useMaybeRouter = hasUseRouter ? TanStackRouter.useRouter : useNoopRouter;
  const router = useMaybeRouter({ warn: false }) as unknown as {
    state?: { location?: { search?: Record<string, unknown> } };
    navigate?: (opts: { to: string; search?: Record<string, unknown>; replace?: boolean }) => void;
  } | undefined;
  const routerSearch = router?.state?.location?.search ?? {};

  // Check URL query parameters for ?create=true
  useEffect(() => {
    if (routerSearch["create"]) {
      setShowCreateModal(true);
    } else if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (
        params.get("create") === "true" ||
        params.get("action") === "new" ||
        params.get("create") === "1" ||
        params.has("create")
      ) {
        setShowCreateModal(true);
      }
    }
  }, [routerSearch]);

  // Delete Workspace Dialog state
  const [workspaceToDelete, setWorkspaceToDelete] = useState<WorkspaceItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // In-flight operation states for selected workspace
  const [isNormalizing, setIsNormalizing] = useState(false);
  const [normResult, setNormResult] = useState<NormalizeResult | null>(null);
  const [normError, setNormError] = useState<string | null>(null);

  const [isUploadingCurriculum, setIsUploadingCurriculum] = useState(false);
  const [isUploadingElectives, setIsUploadingElectives] = useState(false);
  const [isAnalyzingElectives, setIsAnalyzingElectives] = useState(false);
  const [electiveSummary, setElectiveSummary] = useState<ElectiveAnalysisSummary | null>(null);

  const [isGenerating, setIsGenerating] = useState(false);
  const [generateResult, setGenerateResult] = useState<{ status: "success" | "failed"; message?: string } | null>(null);

  const curriculumInputRef = useRef<HTMLInputElement>(null);
  const electiveInputRef = useRef<HTMLInputElement>(null);

  // 1. Set Active Workspace
  const handleSetActive = async (ws: WorkspaceItem) => {
    try {
      const res = await scheduler.setActiveWorkspace(ws.id);
      if (res.status === "success") {
        toast.success("Active Workspace Updated", {
          description: `Switched active workspace to "${ws.name}".`,
        });
        setSelectedWorkspaceId(ws.id);
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      } else {
        toast.error("Failed to Switch Workspace", { description: res.message });
      }
    } catch (err: unknown) {
      toast.error("Failed to Switch Workspace", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // 2. Create Workspace
  const handleCreateWorkspace = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = newWorkspaceName.trim();
    if (!trimmed) {
      toast.error("Please enter a workspace name");
      return;
    }
    setIsCreatingWorkspace(true);
    try {
      const res = await scheduler.createWorkspace(trimmed);
      if (res.status === "success") {
        const createdWs = res.data;
        toast.success("Workspace Created", {
          description: `"${createdWs.name}" is ready for document staging.`,
        });

        // If user also attached a curriculum file in the creation dialog, stage it immediately
        if (initialCurriculumFile) {
          const bytes = await readFileBytes(initialCurriculumFile);
          await scheduler.uploadWorkspaceFile({
            workspaceId: createdWs.id,
            role: "curriculum",
            fileName: initialCurriculumFile.name,
            bytes,
            sourcePath: (initialCurriculumFile as any).sourcePath,
          });
        }

        // If there was no active workspace, activate the newly created workspace
        const activeRes = await scheduler.getActiveWorkspace();
        if (activeRes.status !== "success" || !activeRes.data?.id) {
          await scheduler.setActiveWorkspace(createdWs.id);
        }

        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
        setSelectedWorkspaceId(createdWs.id);
        setShowCreateModal(false);
        setInitialCurriculumFile(null);
        setNewWorkspaceName("Spring 2027 Timetable");
      } else {
        toast.error("Failed to Create Workspace", { description: res.message });
      }
    } catch (err: unknown) {
      toast.error("Failed to Create Workspace", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsCreatingWorkspace(false);
    }
  };

  // 3. Delete Workspace
  const handleDeleteWorkspace = async () => {
    if (!workspaceToDelete) return;
    setIsDeleting(true);
    try {
      const res = await scheduler.deleteWorkspace(workspaceToDelete.id);
      if (res.status === "success") {
        toast.success("Workspace Deleted", {
          description: `"${workspaceToDelete.name}" (${workspaceToDelete.id}) was permanently removed.`,
        });

        // If the deleted workspace was the active workspace, clear authoritative active reference
        const wasActive = workspaceToDelete.id === activeId || res.data.activeWorkspaceId === "";
        if (wasActive) {
          queryClient.setQueryData(activeWorkspaceQuery.queryKey, () => ({
            status: "success" as const,
            source: "file" as const,
            data: null,
          }));
        }

        // Clean out cached scheduler data associated with the deleted workspace
        queryClient.removeQueries({ queryKey: ["scheduler", "summary"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "timetable"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "validation"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "courses"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "faculty"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "rooms"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "batches"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "electives"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "bundles"] });
        queryClient.removeQueries({ queryKey: ["scheduler", "reports"] });

        await queryClient.invalidateQueries({ queryKey: ["scheduler", "workspaces"] });
        await queryClient.invalidateQueries({ queryKey: ["scheduler", "activeWorkspace"] });

        if (selectedWorkspaceId === workspaceToDelete.id) {
          setSelectedWorkspaceId(null);
        }
        setWorkspaceToDelete(null);
      } else {
        toast.error("Failed to Delete Workspace", {
          description: res.message,
        });
      }
    } catch (err: unknown) {
      toast.error("Failed to Delete Workspace", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  // 4. Upload/Stage Curriculum File
  const handleUploadCurriculum = async (fileOrFiles: File | File[]) => {
    if (!selectedWorkspace) return;
    const file = Array.isArray(fileOrFiles) ? fileOrFiles[0] : fileOrFiles;
    if (!file) return;

    setIsUploadingCurriculum(true);
    setNormError(null);
    setNormResult(null);
    try {
      const bytes = await readFileBytes(file);
      const res = await scheduler.uploadWorkspaceFile({
        workspaceId: selectedWorkspace.id,
        role: "curriculum",
        fileName: file.name,
        bytes,
        sourcePath: (file as any).sourcePath,
      });

      if (res.status === "success") {
        toast.success("Curriculum Workbook Staged", {
          description: `Staged "${file.name}" in workspace "${selectedWorkspace.name}".`,
        });
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      } else {
        toast.error("Failed to Stage Workbook", { description: res.message });
      }
    } catch (err: unknown) {
      toast.error("Upload Error", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsUploadingCurriculum(false);
    }
  };

  // 5. Remove Curriculum File
  const handleRemoveCurriculum = async () => {
    if (!selectedWorkspace || !selectedWorkspace.sourceFiles?.curriculumFile) return;
    const fileName = selectedWorkspace.sourceFiles.curriculumFile;
    try {
      const res = await scheduler.removeWorkspaceFile({
        workspaceId: selectedWorkspace.id,
        role: "curriculum",
        fileName,
      });
      if (res.status === "success") {
        toast.success("Curriculum Removed", {
          description: `Removed "${fileName}". Workspace returned to empty state.`,
        });
        setNormResult(null);
        setNormError(null);
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      } else {
        toast.error("Failed to Remove Curriculum", { description: res.message });
      }
    } catch (err: unknown) {
      toast.error("Error", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // 6. Normalize Curriculum
  const handleNormalize = async () => {
    if (!selectedWorkspace) return;
    const curriculumFile =
      selectedWorkspace.sourceFiles?.curriculumFile ||
      selectedWorkspace.sourceFiles?.curriculumWorkbook;
    if (!curriculumFile) {
      toast.error("No curriculum workbook staged in this workspace");
      return;
    }

    setIsNormalizing(true);
    setNormError(null);
    try {
      const res = await scheduler.normalizeCurriculum({
        workspaceId: selectedWorkspace.id,
        curriculumFile,
      });

      if (res.status === "success") {
        setNormResult(res.data);
        toast.success("Normalization Completed", {
          description: `Extracted ${res.data.courses} courses, ${res.data.staff} faculty, and ${res.data.batches} batches.`,
        });
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      } else {
        const msg = res.message || "Failed to normalize curriculum workbook.";
        setNormError(msg);
        toast.error("Normalization Error", { description: msg });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setNormError(msg);
      toast.error("Normalization Failed", { description: msg });
    } finally {
      setIsNormalizing(false);
    }
  };

  // 7. Upload Elective Files
  const handleUploadElectiveFiles = async (files: File[]) => {
    if (!selectedWorkspace || files.length === 0) return;
    setIsUploadingElectives(true);
    try {
      for (const file of files) {
        const bytes = await readFileBytes(file);
        await scheduler.uploadWorkspaceFile({
          workspaceId: selectedWorkspace.id,
          role: "elective",
          fileName: file.name,
          bytes,
          sourcePath: (file as any).sourcePath,
        });
      }
      toast.success("Elective Files Staged", {
        description: `Added ${files.length} elective file${files.length === 1 ? "" : "s"}.`,
      });
      queryClient.invalidateQueries({ queryKey: ["scheduler"] });
    } catch (err: unknown) {
      toast.error("Elective Upload Failed", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsUploadingElectives(false);
    }
  };

  // 8. Remove Elective File
  const handleRemoveElectiveFile = async (fileName: string) => {
    if (!selectedWorkspace) return;
    try {
      const res = await scheduler.removeWorkspaceFile({
        workspaceId: selectedWorkspace.id,
        role: "elective",
        fileName,
      });
      if (res.status === "success") {
        toast.success("Elective File Removed", {
          description: `Removed "${fileName}". Stale analysis invalidated.`,
        });
        setElectiveSummary(null);
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      }
    } catch (err: unknown) {
      toast.error("Remove Error", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // 9. Run Elective Analyzer
  const handleAnalyzeElectives = async () => {
    if (!selectedWorkspace) return;
    setIsAnalyzingElectives(true);
    try {
      const res = await scheduler.analyzeWorkspaceElectives({
        workspaceId: selectedWorkspace.id,
      });
      if (res.status === "success") {
        setElectiveSummary(res.data);
        toast.success("Elective Analysis Complete", {
          description: `Identified ${res.data.candidateBundles} candidate bundles across ${res.data.courses} elective courses.`,
        });
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      } else {
        toast.error("Elective Analysis Failed", { description: res.message });
      }
    } catch (err: unknown) {
      toast.error("Analysis Failed", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsAnalyzingElectives(false);
    }
  };

  // 10. Generate Timetable (First time or Reschedule)
  const handleGenerateTimetable = async () => {
    if (!selectedWorkspace || isGenerating) return;
    setGenerateResult(null);
    setIsGenerating(true);
    const toastId = toast.loading(`Generating timetable for "${selectedWorkspace.name}"...`);
    try {
      const res = await scheduler.generateWorkspaceTimetable({
        workspaceId: selectedWorkspace.id,
      });

      if (res.status === "success") {
        setGenerateResult({
          status: "success",
          message: `Schedule is conflict-free and verified with C++ solver.`,
        });
        toast.success("Timetable Generated Successfully", {
          id: toastId,
          description: `Schedule is conflict-free and verified with C++ solver.`,
          action: {
            label: "Open Timetable",
            onClick: () => {
              const navigateToTimetable = () => {
                if (router && typeof router.navigate === "function") {
                  router.navigate({ to: "/timetable" });
                } else if (typeof window !== "undefined") {
                  window.location.href = "/timetable";
                }
              };

              if (selectedWorkspace.id !== activeId) {
                scheduler.setActiveWorkspace(selectedWorkspace.id).then(() => {
                  queryClient.invalidateQueries({ queryKey: ["scheduler"] });
                  navigateToTimetable();
                });
              } else {
                navigateToTimetable();
              }
            },
          },
        });
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      } else {
        const failMsg = res.message || "CSP Solver could not satisfy all constraints.";
        setGenerateResult({
          status: "failed",
          message: failMsg,
        });
        toast.error("Timetable Generation Failed", {
          id: toastId,
          description: failMsg,
        });
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setGenerateResult({
        status: "failed",
        message: errMsg,
      });
      toast.error("Generation Error", {
        id: toastId,
        description: errMsg,
      });
    } finally {
      setIsGenerating(false);
    }
  };

  // Download templates
  const handleDownloadTemplate = async (templateType: "course" | "elective") => {
    const defaultFilename =
      templateType === "course"
        ? "Timetable_Scheduler_Course_Template.xlsx"
        : "Timetable_Scheduler_Elective_Enrollment_Template.xlsx";
    try {
      if (isTauriApp() && typeof scheduler.showSaveExcelDialog === "function") {
        const chosenPath = await scheduler.showSaveExcelDialog(defaultFilename);
        if (!chosenPath) return;
        const res = await scheduler.downloadTemplate?.(templateType, chosenPath);
        if (res && res.status === "success" && res.data?.path) {
          const savedPath = res.data.path;
          toast.success("Template Saved", {
            description: savedPath,
            action: {
              label: "Show in Finder",
              onClick: () => scheduler.revealInFinder?.(savedPath),
            },
          });
        }
      } else {
        await scheduler.downloadTemplate?.(templateType);
        toast.success("Template Downloaded", { description: defaultFilename });
      }
    } catch (e) {
      toast.error("Download Error", { description: String(e) });
    }
  };

  const selectedLifecycle = selectedWorkspace
    ? getWorkspaceLifecycle(selectedWorkspace, { isGenerating, isNormalizing, isAnalyzing: isAnalyzingElectives })
    : null;

  return (
    <>
      <PageHeader
        title="Workspaces"
        description="Create, configure, stage documents, and manage isolated scheduling workspaces."
        actions={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-2.5 text-[12px]"
              onClick={() => queryClient.invalidateQueries({ queryKey: ["scheduler"] })}
              disabled={workspacesRes.isFetching}
            >
              <RefreshCw
                className={`size-3.5 mr-1.5 ${workspacesRes.isFetching ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
            <Button
              size="sm"
              variant="default"
              className="h-8 px-3 text-[12px] bg-primary text-primary-foreground font-medium shadow-sm"
              onClick={() => setShowCreateModal(true)}
              data-tour="create-workspace"
            >
              <Plus className="size-3.5 mr-1.5" />
              Create Workspace
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* ========================================================================= */}
        {/* LEFT COLUMN: ALL WORKSPACES LIST (4 cols) */}
        {/* ========================================================================= */}
        <div className="lg:col-span-5 space-y-4">
          <Panel
            tourId="workspace-list"
            title="All Workspaces"
            actions={
              <Badge variant="outline" className="text-[11px] font-mono">
                {allWorkspaces.length} workspace{allWorkspaces.length === 1 ? "" : "s"}
              </Badge>
            }
          >
            <div className="space-y-3">
              <p className="text-[12px] text-muted-foreground leading-relaxed">
                Workspaces isolate raw workbooks, normalized courses, room capacities, and generated timetables.
              </p>

              <div className="space-y-2">
                {allWorkspaces.length === 0 && !workspacesRes.isFetching && (
                  <div className="rounded-xl border border-dashed border-border/70 bg-surface-2/30 p-8 text-center space-y-3">
                    <div className="size-10 rounded-full bg-surface-2 border border-border/80 flex items-center justify-center mx-auto text-silver shadow-sm">
                      <Layers className="size-5 text-silver" />
                    </div>
                    <div>
                      <h4 className="text-[14px] font-semibold text-foreground">No workspaces yet</h4>
                      <p className="text-[12px] text-muted-foreground mt-1 leading-relaxed">
                        Create a new workspace to start building a timetable.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      onClick={() => setShowCreateModal(true)}
                      className="bg-primary text-primary-foreground text-[12px] h-8 px-3.5 shadow-sm font-medium"
                    >
                      <Plus className="size-3.5 mr-1.5" />
                      Create Workspace
                    </Button>
                  </div>
                )}

                {allWorkspaces.map((ws) => {
                  const isActive = ws.id === activeId;
                  const isSelected = selectedWorkspace?.id === ws.id;
                  const isDefault = ws.id === "default";
                  const lc = getWorkspaceLifecycle(ws);

                  return (
                    <div
                      key={ws.id}
                      role={isActive ? undefined : "button"}
                      tabIndex={isActive ? undefined : 0}
                      aria-label={
                        isActive
                          ? `Current workspace: ${ws.name}`
                          : `Switch to workspace ${ws.name}`
                      }
                      onClick={() => {
                        setSelectedWorkspaceId(ws.id);
                        if (!isActive) {
                          handleSetActive(ws);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (!isActive && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          setSelectedWorkspaceId(ws.id);
                          handleSetActive(ws);
                        }
                      }}
                      className={`group rounded-lg border p-3.5 transition-all text-left ${
                        isActive
                          ? "border-primary/50 bg-primary/5 cursor-default ring-1 ring-primary/20"
                          : isSelected
                          ? "border-silver/40 bg-surface-2 cursor-pointer ring-1 ring-silver/20"
                          : "border-border/60 bg-surface-2/50 hover:bg-surface-2 hover:border-primary/30 cursor-pointer"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[13px] font-semibold text-foreground truncate">
                              {ws.name}
                            </span>
                            {isActive && (
                              <Badge
                                variant="default"
                                className="text-[10px] h-4 px-1.5 bg-silver/20 text-silver border-silver/40"
                              >
                                Active
                              </Badge>
                            )}
                            <span className="font-mono text-[10.5px] text-muted-foreground">
                              {ws.id}
                            </span>
                          </div>

                          {/* Lifecycle state badge */}
                          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${lc.badgeClass}`}
                            >
                              <span className={`size-1.5 rounded-full ${lc.dotColor}`} />
                              {lc.label}
                            </span>

                            {ws.stats && ws.stats.coursesCount ? (
                              <span className="text-[11px] text-muted-foreground">
                                {ws.stats.coursesCount} courses · {ws.stats.batchesCount} batches
                              </span>
                            ) : ws.sourceFiles?.curriculumFile ? (
                              <span className="text-[11px] text-muted-foreground truncate max-w-[140px]">
                                {ws.sourceFiles.curriculumFile}
                              </span>
                            ) : (
                              <span className="text-[11px] text-subtle italic">No documents</span>
                            )}
                          </div>
                        </div>

                        {/* Action buttons */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isActive && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-[11.5px]"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSetActive(ws);
                              }}
                            >
                              <Check className="size-3 mr-1" />
                              Set Active
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                            disabled={
                              isDeleting ||
                              ((isGenerating || isNormalizing || isAnalyzingElectives || isUploadingCurriculum) && selectedWorkspace?.id === ws.id)
                            }
                            title={
                              (isGenerating || isNormalizing || isAnalyzingElectives || isUploadingCurriculum) && selectedWorkspace?.id === ws.id
                                ? "Cannot delete workspace while an operation is in progress"
                                : "Delete workspace"
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              setWorkspaceToDelete(ws);
                            }}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </Panel>
        </div>

        {/* ========================================================================= */}
        {/* RIGHT COLUMN: WORKSPACE DETAILS & LIFECYCLE MANAGEMENT (7 cols) */}
        {/* ========================================================================= */}
        <div className="lg:col-span-7 space-y-4">
          {selectedWorkspace ? (
            <>
              {/* Workspace Header Panel */}
              <Panel
                title={
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-foreground text-[14px]">
                      Workspace: {selectedWorkspace.name}
                    </span>
                    {selectedWorkspace.id === activeId ? (
                      <Badge variant="default" className="text-[10.5px] h-4.5 bg-silver/20 text-silver border-silver/40">
                        Active Workspace
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10.5px] h-4.5 text-muted-foreground">
                        Staged Workspace
                      </Badge>
                    )}
                    <span className="font-mono text-[11px] text-muted-foreground">
                      ({selectedWorkspace.id})
                    </span>
                  </div>
                }
                actions={
                  <div className="flex items-center gap-2">
                    {selectedWorkspace.id !== activeId && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 text-[11.5px]"
                        onClick={() => handleSetActive(selectedWorkspace)}
                      >
                        <Check className="size-3 mr-1" />
                        Set Active
                      </Button>
                    )}
                    {selectedLifecycle?.hasTimetable && (
                      <Button size="sm" variant="outline" className="h-7 text-[11.5px]" asChild>
                        <Link to="/timetable">
                          <CalendarDays className="size-3 mr-1" />
                          View Timetable
                        </Link>
                      </Button>
                    )}
                  </div>
                }
              >
                <div className="space-y-4">
                  {/* Derived Lifecycle Banner */}
                  <div
                    className={`rounded-lg border p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${
                      selectedLifecycle?.state === "validated" || selectedLifecycle?.state === "generated"
                        ? "border-ok/30 bg-ok/10 text-foreground"
                        : selectedLifecycle?.state === "ready_for_scheduling" || selectedLifecycle?.state === "ready_with_elective_analysis"
                        ? "border-primary/40 bg-primary/10 text-foreground"
                        : selectedLifecycle?.state === "curriculum_imported" || selectedLifecycle?.state === "needs_normalization"
                        ? "border-amber-500/30 bg-amber-500/10 text-foreground"
                        : "border-border/60 bg-surface-2/60 text-foreground"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className={`size-2 rounded-full ${selectedLifecycle?.dotColor}`} />
                        <span className="font-semibold text-[13px]">
                          {selectedLifecycle?.label}
                        </span>
                      </div>
                      <p className="text-[12px] text-muted-foreground leading-relaxed">
                        {selectedLifecycle?.description}
                      </p>
                    </div>

                    {/* Quick action button for the current state */}
                    {selectedLifecycle?.state === "curriculum_imported" || selectedLifecycle?.state === "needs_normalization" ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0 h-8 text-[12px]"
                        onClick={handleNormalize}
                        disabled={isNormalizing}
                      >
                        <Sparkles className={`size-3.5 mr-1.5 ${isNormalizing ? "animate-spin" : ""}`} />
                        {isNormalizing ? "Normalizing..." : "Normalize Now"}
                      </Button>
                    ) : selectedLifecycle?.state === "ready_for_scheduling" || selectedLifecycle?.state === "ready_with_elective_analysis" ? (
                      <Button
                        size="sm"
                        variant="default"
                        className="shrink-0 h-8 text-[12px] bg-primary text-primary-foreground font-medium shadow-sm"
                        onClick={handleGenerateTimetable}
                        disabled={isGenerating}
                      >
                        <Play className={`size-3.5 mr-1.5 ${isGenerating ? "animate-spin" : ""}`} />
                        {isGenerating ? "Generating..." : "Generate Timetable"}
                      </Button>
                    ) : selectedLifecycle?.state === "elective_analysis_pending" ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0 h-8 text-[12px]"
                        onClick={handleAnalyzeElectives}
                        disabled={isAnalyzingElectives}
                      >
                        <Sparkles className={`size-3.5 mr-1.5 ${isAnalyzingElectives ? "animate-spin" : ""}`} />
                        {isAnalyzingElectives ? "Analyzing..." : "Analyze Electives"}
                      </Button>
                    ) : selectedLifecycle?.state === "validated" || selectedLifecycle?.state === "generated" ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0 h-8 text-[12px]"
                        onClick={handleGenerateTimetable}
                        disabled={isGenerating}
                      >
                        <RotateCcw className={`size-3 mr-1.5 ${isGenerating ? "animate-spin" : ""}`} />
                        Reschedule
                      </Button>
                    ) : null}
                  </div>

                  {/* Reschedule Loading & Status Panel matching Timetable page */}
                  <GenerationProgress
                    className="mt-3"
                    title={`Generating timetable for "${selectedWorkspace.name}"…`}
                    isPending={isGenerating}
                    isSuccess={generateResult?.status === "success"}
                    successMessage={generateResult?.message || "Timetable generated and verified with C++ solver."}
                    autoDismissMs={4000}
                    error={generateResult?.status === "failed" ? generateResult.message : null}
                    onRetry={handleGenerateTimetable}
                    onDismiss={() => setGenerateResult(null)}
                  />

                  {/* Summary Metric Cards (shown when real data exists) */}
                  {selectedWorkspace.stats && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                      <div className="rounded-lg border border-border/50 bg-surface-2/40 p-2.5">
                        <span className="text-[10.5px] uppercase tracking-wider text-muted-foreground block font-medium">
                          Courses
                        </span>
                        <span className="text-[18px] font-bold text-foreground">
                          {selectedWorkspace.stats.coursesCount ?? 0}
                        </span>
                      </div>
                      <div className="rounded-lg border border-border/50 bg-surface-2/40 p-2.5">
                        <span className="text-[10.5px] uppercase tracking-wider text-muted-foreground block font-medium">
                          Faculty
                        </span>
                        <span className="text-[18px] font-bold text-foreground">
                          {selectedWorkspace.stats.facultyCount ?? 0}
                        </span>
                      </div>
                      <div className="rounded-lg border border-border/50 bg-surface-2/40 p-2.5">
                        <span className="text-[10.5px] uppercase tracking-wider text-muted-foreground block font-medium">
                          Batches
                        </span>
                        <span className="text-[18px] font-bold text-foreground">
                          {selectedWorkspace.stats.batchesCount ?? 0}
                        </span>
                      </div>
                      <div className="rounded-lg border border-border/50 bg-surface-2/40 p-2.5">
                        <span className="text-[10.5px] uppercase tracking-wider text-muted-foreground block font-medium">
                          Classrooms / Labs
                        </span>
                        <span className="text-[18px] font-bold text-foreground">
                          {selectedWorkspace.stats.roomsCount ?? 9}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </Panel>

              {/* SECTION 1: CURRICULUM DOCUMENTS */}
              <Panel
                tourId="curriculum"
                title="1. Curriculum Documents"
                actions={
                  selectedWorkspace.sourceFiles?.curriculumFile ? (
                    <Badge variant="outline" className="text-[10.5px] border-ok/30 text-ok bg-ok/10">
                      Staged
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10.5px] text-muted-foreground">
                      Required
                    </Badge>
                  )
                }
              >
                <div className="space-y-4">
                  {selectedWorkspace.sourceFiles?.curriculumFile ? (
                    <div className="rounded-lg border border-border/60 bg-surface-2/60 p-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="size-10 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
                            <FileSpreadsheet className="size-5" />
                          </div>
                          <div>
                            <div className="text-[13px] font-semibold text-foreground">
                              {selectedWorkspace.sourceFiles.curriculumFile}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              Course workbook staged in raw storage
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-8 text-[12px]"
                            onClick={handleNormalize}
                            disabled={isNormalizing}
                          >
                            <Sparkles className={`size-3.5 mr-1.5 ${isNormalizing ? "animate-spin" : ""}`} />
                            {isNormalizing ? "Normalizing..." : "Normalize Workbook"}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 text-[12px]"
                            onClick={() => curriculumInputRef.current?.click()}
                            disabled={isUploadingCurriculum || isNormalizing}
                          >
                            <Upload className="size-3.5 mr-1.5" />
                            Replace
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                            onClick={handleRemoveCurriculum}
                            title="Remove workbook"
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </div>

                      {/* Hidden File Input for Replace */}
                      <input
                        type="file"
                        ref={curriculumInputRef}
                        accept=".xlsx,.xls"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleUploadCurriculum(file);
                          e.target.value = "";
                        }}
                      />

                      {/* Normalization warnings or info */}
                      {normError && (
                        <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-[12px] text-destructive">
                          <strong>Error:</strong> {normError}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <FileDropZone
                        label="Add Curriculum Workbook"
                        description="Drop course curriculum Excel workbook here (.xlsx, .xls) to stage for normalization."
                        accept=".xlsx,.xls"
                        onFilesSelected={handleUploadCurriculum}
                        onFileSelected={handleUploadCurriculum}
                        disabled={isUploadingCurriculum}
                      />
                      <div className="flex items-center justify-between text-[11.5px] text-muted-foreground pt-1">
                        <span>Need the official curriculum format?</span>
                        <Button
                          variant="link"
                          size="sm"
                          className="h-auto p-0 text-[11.5px] text-primary"
                          onClick={() => handleDownloadTemplate("course")}
                        >
                          <Download className="size-3 mr-1" />
                          Download Course Template
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </Panel>

              {/* SECTION 2: ELECTIVE ENROLLMENTS (OPTIONAL) */}
              <Panel
                tourId="electives-upload"
                title="2. Elective Enrollments"
                actions={
                  <Badge variant="outline" className="text-[10.5px] text-muted-foreground">
                    Optional
                  </Badge>
                }
              >
                <div className="space-y-4">
                  {selectedWorkspace.sourceFiles?.electiveFiles &&
                  selectedWorkspace.sourceFiles.electiveFiles.length > 0 ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] text-muted-foreground font-medium">
                          {selectedWorkspace.sourceFiles.electiveFiles.length} staged file
                          {selectedWorkspace.sourceFiles.electiveFiles.length === 1 ? "" : "s"}
                        </span>
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7.5 text-[11.5px]"
                            onClick={handleAnalyzeElectives}
                            disabled={isAnalyzingElectives}
                            data-tour="run-analyzer"
                          >
                            <Sparkles className={`size-3.5 mr-1.5 ${isAnalyzingElectives ? "animate-spin" : ""}`} />
                            {isAnalyzingElectives ? "Analyzing..." : "Run Elective Analyzer"}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7.5 text-[11.5px]"
                            onClick={() => electiveInputRef.current?.click()}
                            disabled={isUploadingElectives}
                          >
                            <Plus className="size-3 mr-1" />
                            Add More
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7.5 text-[11.5px]" asChild>
                            <Link to="/electives">
                              Compatibility Page
                              <ArrowRight className="size-3 ml-1" />
                            </Link>
                          </Button>
                        </div>
                      </div>

                      <div className="divide-y divide-border/40 rounded-lg border border-border/60 bg-surface-2/40 max-h-48 overflow-y-auto">
                        {selectedWorkspace.sourceFiles.electiveFiles.map((file) => (
                          <div
                            key={file}
                            className="flex items-center justify-between p-2.5 text-[12px]"
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1 pr-2">
                              <FileText className="size-4 shrink-0 text-muted-foreground" />
                              <span className="truncate font-medium text-foreground">{file}</span>
                            </div>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                              onClick={() => handleRemoveElectiveFile(file)}
                              title={`Remove ${file}`}
                            >
                              <X className="size-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>

                      <input
                        type="file"
                        ref={electiveInputRef}
                        accept=".xlsx,.xls"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          if (e.target.files) {
                            handleUploadElectiveFiles(Array.from(e.target.files));
                          }
                          e.target.value = "";
                        }}
                      />
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="rounded-lg border border-dashed border-border/60 bg-surface-2/30 p-6 text-center space-y-2">
                        <FileText className="size-8 mx-auto text-muted-foreground/60" />
                        <div className="text-[13px] font-medium text-foreground">
                          No elective enrollment files staged yet
                        </div>
                        <p className="text-[12px] text-muted-foreground max-w-sm mx-auto">
                          Elective enrollments allow the solver to detect student clashes and schedule compatible electives concurrently.
                        </p>
                        <div className="pt-2 flex items-center justify-center gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => electiveInputRef.current?.click()}
                            disabled={isUploadingElectives}
                          >
                            <Plus className="size-3.5 mr-1.5" />
                            Add Elective Files
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleDownloadTemplate("elective")}
                          >
                            <Download className="size-3.5 mr-1.5" />
                            Download Elective Template
                          </Button>
                        </div>
                      </div>

                      <input
                        type="file"
                        ref={electiveInputRef}
                        accept=".xlsx,.xls"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          if (e.target.files) {
                            handleUploadElectiveFiles(Array.from(e.target.files));
                          }
                          e.target.value = "";
                        }}
                      />
                    </div>
                  )}
                </div>
              </Panel>

              {/* SECTION 3: TIMETABLE GENERATION & SCHEDULING */}
              <Panel
                tourId="generate"
                title="3. Timetable Generation"
                actions={
                  selectedLifecycle?.hasTimetable ? (
                    <Badge variant="default" className="text-[10.5px] bg-ok/15 text-ok border-ok/30">
                      Timetable Ready
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10.5px] text-muted-foreground">
                      Not Generated
                    </Badge>
                  )
                }
              >
                <div className="space-y-4">
                  {!selectedLifecycle?.hasNormalizedDataset ? (
                    <div className="rounded-lg border border-border/60 bg-surface-2/40 p-5 text-center text-muted-foreground text-[12.5px]">
                      Curriculum documents must be staged and normalized before a timetable can be generated.
                    </div>
                  ) : (
                    <div className="rounded-lg border border-border/60 bg-surface-2/50 p-4 space-y-3">
                      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                        <div>
                          <div className="text-[13px] font-semibold text-foreground">
                            {selectedLifecycle.hasTimetable
                              ? "Conflict-Free Timetable Generated"
                              : "Ready to Generate Timetable"}
                          </div>
                          <p className="text-[12px] text-muted-foreground mt-0.5">
                            {selectedLifecycle.hasTimetable
                              ? "Schedule is persisted in workspace and ready for export or inspection."
                              : "Invoke the C++ CSP solver to place classes into conflict-free periods and rooms."}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="default"
                            className="h-8 text-[12px] bg-primary text-primary-foreground font-medium shadow-sm"
                            onClick={handleGenerateTimetable}
                            disabled={isGenerating}
                          >
                            {selectedLifecycle.hasTimetable ? (
                              <>
                                <RotateCcw className={`size-3.5 mr-1.5 ${isGenerating ? "animate-spin" : ""}`} />
                                {isGenerating ? "Rescheduling..." : "Reschedule Timetable"}
                              </>
                            ) : (
                              <>
                                <Play className={`size-3.5 mr-1.5 ${isGenerating ? "animate-spin" : ""}`} />
                                {isGenerating ? "Generating..." : "Generate Timetable"}
                              </>
                            )}
                          </Button>
                          {selectedLifecycle.hasTimetable && (
                            <Button size="sm" variant="outline" className="h-8 text-[12px]" asChild>
                              <Link to="/timetable">
                                <CalendarDays className="size-3.5 mr-1.5" />
                                Open Timetable
                              </Link>
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </Panel>
            </>
          ) : (
            <Panel title="Workspace Details">
              <div className="py-12 text-center text-muted-foreground text-[12.5px]">
                Select a workspace on the left to view its documents and lifecycle status.
              </div>
            </Panel>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* CREATE WORKSPACE MODAL */}
      {/* ========================================================================= */}
      <Dialog open={showCreateModal} onOpenChange={setShowCreateModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <CalendarPlus className="size-5 text-primary" />
              Create New Workspace
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Create an isolated scheduling workspace. You can start with an empty workspace and upload curriculum documents now or at any time later.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateWorkspace} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="ws-name" className="text-xs font-semibold">
                Timetable Project Name
              </Label>
              <Input
                id="ws-name"
                value={newWorkspaceName}
                onChange={(e) => setNewWorkspaceName(e.target.value)}
                placeholder="e.g. Fall 2027 Timetable"
                className="h-9 text-xs"
                autoFocus
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold flex items-center justify-between">
                <span>Curriculum Workbook (Optional)</span>
                <span className="text-[11px] text-muted-foreground font-normal">Can be added later</span>
              </Label>
              <FileDropZone
                label={initialCurriculumFile ? initialCurriculumFile.name : "Select or Drop Course Workbook"}
                description={
                  initialCurriculumFile
                    ? `${(initialCurriculumFile.size / 1024).toFixed(1)} KB staged`
                    : "Drag Excel workbook (.xlsx, .xls) here or skip to create empty"
                }
                accept=".xlsx,.xls"
                onFilesSelected={(files) => files[0] && setInitialCurriculumFile(files[0])}
                onFileSelected={(file) => setInitialCurriculumFile(file)}
              />
              {initialCurriculumFile && (
                <div className="flex justify-end pt-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 text-[11px] text-muted-foreground"
                    onClick={() => setInitialCurriculumFile(null)}
                  >
                    Clear selected file
                  </Button>
                </div>
              )}
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowCreateModal(false)}
                disabled={isCreatingWorkspace}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={isCreatingWorkspace || !newWorkspaceName.trim()}
                className="bg-primary text-primary-foreground font-medium"
              >
                {isCreatingWorkspace ? (
                  <>
                    <Loader2 className="size-3.5 mr-1.5 animate-spin" />
                    Creating...
                  </>
                ) : (
                  "Create Workspace"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ========================================================================= */}
      {/* DELETE WORKSPACE CONFIRMATION DIALOG */}
      {/* ========================================================================= */}
      <AlertDialog
        open={!!workspaceToDelete}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setWorkspaceToDelete(null);
        }}
      >
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-4 shrink-0" />
              Delete Workspace
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-3 text-left" asChild>
              <div>
                <p className="text-[13px] text-foreground">
                  Are you sure you want to permanently delete{" "}
                  <strong>{workspaceToDelete?.name}</strong> (
                  <code className="text-xs bg-surface-2 px-1 py-0.5 rounded font-mono text-silver">
                    {workspaceToDelete?.id}
                  </code>
                  )?
                </p>

                <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-[12px] space-y-1.5 text-muted-foreground">
                  <p className="font-semibold text-destructive">
                    The following workspace data will be permanently removed:
                  </p>
                  <ul className="list-disc list-inside space-y-0.5 text-[11.5px] leading-relaxed">
                    <li>Uploaded curriculum workbooks & elective enrollment spreadsheets</li>
                    <li>Normalized curriculum datasets and faculty records</li>
                    <li>Elective compatibility analysis & approved cohort bundles</li>
                    <li>Configured classroom and laboratory capacities</li>
                    <li>Generated timetables, validator results, and export artifacts</li>
                  </ul>
                </div>

                {workspaceToDelete?.id === activeId && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[12px] text-amber-200 space-y-1">
                    <p className="font-semibold text-amber-300">
                      Active Workspace Deletion Notice:
                    </p>
                    <p className="text-[11.5px] leading-relaxed">
                      {allWorkspaces.length <= 1
                        ? "This is your active workspace and the last remaining workspace. Deleting it will leave the application with zero workspaces. You can create a new workspace at any time to begin again."
                        : "This is your currently active workspace. Deleting it will immediately deactivate it, and the application will return to an unselected workspace state until you choose another workspace."}
                    </p>
                  </div>
                )}

                <p className="text-[11.5px] font-medium text-destructive/90">
                  This action is permanent and cannot be undone through the application.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteWorkspace}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90 font-medium"
            >
              {isDeleting ? "Deleting Workspace..." : "Delete Workspace"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
