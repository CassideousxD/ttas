import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Filter,
  Grid,
  Info,
  Layers,
  Loader2,
  MapPin,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  User,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { EmptyState, KV, LoadingState, PageHeader, Panel, PendingNotice, SearchInput } from "@/components/app/primitives";
import { DemoBadge, StatusBadge } from "@/components/app/status";
import { useServiceAction } from "@/components/app/use-service-action";
import { usePreferences } from "@/components/app/preferences";
import { GenerationProgress } from "@/components/app/GenerationProgress";
import { WorkspaceEmptyState } from "@/components/app/WorkspaceEmptyState";
import { scheduler } from "@/services/scheduler";
import { activeWorkspaceQuery, reportsQuery, timetableQuery, validationQuery } from "@/services/scheduler/queries";
import { DAYS, PERIOD_LABELS } from "@/config/timetable";
import { cn } from "@/lib/utils";
import type { CollisionPair, Timetable, ValidationReport } from "@/types/scheduler";
import { TimetableGrid, type GridSession } from "./TimetableGrid";
import { useTimetableData } from "./useTimetableData";
import { buildSessions } from "./build-sessions";
import {
  findCohortGroup,
  groupCompositeBatches,
  resolveCohortSelectionId,
} from "./cohort-groups";
import {
  buildCandidateTimetable,
  getValidStartPeriods,
  isValidSlotPlacement,
} from "./reschedule-helpers";

function isTauriApp(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window as any).isTauri ||
    "__TAURI_INTERNALS__" in window ||
    "__TAURI__" in window
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="h-8 w-44 bg-surface-2 text-[12.5px]">
        <SelectValue placeholder={placeholder ?? label} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All {label.toLowerCase()}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface PendingMoveProposal {
  candidateTimetable: Timetable;
  originalSession: GridSession;
  targetDay: number;
  targetPeriod: number;
  status: "validating" | "conflict_free" | "has_conflicts";
  validationReport?: ValidationReport;
  error?: string;
}

export function TimetablePage() {
  const queryClient = useQueryClient();
  const data = useTimetableData();
  const { prefs, set: setPrefs } = usePreferences();
  const { data: activeWsRes } = useQuery(activeWorkspaceQuery);
  const activeWsData = activeWsRes?.status === "success" ? activeWsRes.data : null;
  const hasActiveWorkspace = Boolean(activeWsData?.id);
  const activeWsName = activeWsData?.id ? activeWsData.name : "No Workspace Selected";

  // Derive regular and elective batches
  const regularBatches = useMemo(
    () => data.batches.filter((b) => b.semester != null && b.semester > 0),
    [data.batches]
  );

  const regularSemesters = useMemo(
    () => [...new Set(regularBatches.map((b) => b.semester))].sort((a, b) => a - b),
    [regularBatches]
  );

  const compositeBatches = useMemo(
    () =>
      data.batches.filter(
        (b) => b.semester === -1 || (b.contributingBatchIds && b.contributingBatchIds.length > 0)
      ),
    [data.batches]
  );

  const compositeCohortGroups = useMemo(
    () => groupCompositeBatches(compositeBatches),
    [compositeBatches]
  );

  // Default Semester selection: earliest regular semester (e.g. Sem 2) or saved preference
  const defaultSemester = useMemo(() => {
    if (prefs.lastSemester != null) {
      if (
        regularSemesters.includes(prefs.lastSemester) ||
        (prefs.lastSemester === -1 && compositeCohortGroups.length > 0)
      ) {
        return prefs.lastSemester;
      }
    }
    return (regularSemesters.length > 0 ? regularSemesters[0] : compositeCohortGroups.length > 0 ? -1 : 1) ?? 1;
  }, [prefs.lastSemester, regularSemesters, compositeCohortGroups]);

  const [selectedSemester, setSelectedSemester] = useState<number>(defaultSemester);

  // Batches / cohort groups available for chosen semester
  const availableBatchOptions = useMemo(() => {
    if (selectedSemester === -1) {
      return compositeCohortGroups.map((g) => ({
        id: g.id,
        label: g.optionLabel,
      }));
    }
    return regularBatches
      .filter((b) => b.semester === selectedSemester)
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
      .map((b) => ({
        id: b.id,
        label: `Batch ${b.label} (${b.studentCount} students)`,
      }));
  }, [selectedSemester, regularBatches, compositeCohortGroups]);

  // Default Batch selection within semester
  const defaultBatchId = useMemo(() => {
    if (selectedSemester === -1) {
      return resolveCohortSelectionId(compositeCohortGroups, prefs.lastBatchId);
    }
    if (prefs.lastBatchId && availableBatchOptions.some((b) => b.id === prefs.lastBatchId)) {
      return prefs.lastBatchId;
    }
    return availableBatchOptions[0]?.id ?? "";
  }, [selectedSemester, prefs.lastBatchId, compositeCohortGroups, availableBatchOptions]);

  const [selectedBatchId, setSelectedBatchId] = useState<string>(defaultBatchId);

  // When available batches change, ensure selection is valid and canonicalized
  useEffect(() => {
    if (selectedSemester === -1) {
      const canonicalId = resolveCohortSelectionId(compositeCohortGroups, selectedBatchId);
      if (canonicalId !== selectedBatchId) {
        setSelectedBatchId(canonicalId);
        if (canonicalId) {
          setPrefs({ lastBatchId: canonicalId });
        }
      }
      return;
    }
    if (!availableBatchOptions.some((b) => b.id === selectedBatchId)) {
      const fallbackId = availableBatchOptions[0]?.id ?? "";
      setSelectedBatchId(fallbackId);
      if (fallbackId) {
        setPrefs({ lastBatchId: fallbackId });
      }
    }
  }, [selectedSemester, compositeCohortGroups, availableBatchOptions, selectedBatchId, setPrefs]);

  const [includeElectives, setIncludeElectives] = useState<boolean>(
    () => prefs.includeElectivesInBatch ?? true
  );

  const handleToggleElectives = (checked: boolean) => {
    setIncludeElectives(checked);
    setPrefs({ includeElectivesInBatch: checked });
  };

  const handleSemesterChange = (val: string) => {
    const sem = Number(val);
    setSelectedSemester(sem);
    const newBatchId =
      sem === -1
        ? compositeCohortGroups[0]?.id ?? ""
        : regularBatches
            .filter((b) => b.semester === sem)
            .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))[0]
            ?.id ?? "";
    setSelectedBatchId(newBatchId);
    setPrefs({ lastSemester: sem, lastBatchId: newBatchId });
  };

  const handleBatchChange = (batchId: string) => {
    setSelectedBatchId(batchId);
    setPrefs({ lastBatchId: batchId });
  };

  // Secondary filters
  const [faculty, setFaculty] = useState<string>("all");
  const [room, setRoom] = useState<string>("all");
  const [course, setCourse] = useState<string>("all");
  const [q, setQ] = useState<string>("");
  const [selectedSession, setSelectedSession] = useState<GridSession | null>(null);
  const [showCollisionsDetail, setShowCollisionsDetail] = useState(false);
  const [isRescheduleProgressOpen, setIsRescheduleProgressOpen] = useState(false);

  // Collision highlight state (auto-dismisses after 4.5s)
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!highlightedKey) return;
    const t = setTimeout(() => setHighlightedKey(null), 4500);
    return () => clearTimeout(t);
  }, [highlightedKey]);

  // Monotonic sequence counter to prevent stale async validations from racing
  const moveValidationSeq = useRef(0);
  const [isValidatingMove, setIsValidatingMove] = useState(false);
  const activeMoveOpRef = useRef<{
    key: string;
    toastId: string | number;
    seq: number;
  } | null>(null);

  // PDF Export in-flight state
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  // Accessible move picker state for selected session
  const [accessibleTargetDay, setAccessibleTargetDay] = useState<number>(0);
  const [accessibleTargetPeriod, setAccessibleTargetPeriod] = useState<number>(0);

  useEffect(() => {
    if (selectedSession) {
      setAccessibleTargetDay(selectedSession.day);
      setAccessibleTargetPeriod(selectedSession.period);
    }
  }, [selectedSession]);

  // Mutations
  const generate = useServiceAction(
    () => scheduler.generateTimetable(),
    "Timetable rescheduled successfully",
    [timetableQuery.queryKey, validationQuery.queryKey]
  );
  const validate = useServiceAction(
    () => scheduler.validateTimetable(),
    "",
    [timetableQuery.queryKey, validationQuery.queryKey]
  );

  const handleValidate = async () => {
    try {
      const res = await validate.mutateAsync(undefined);
      if (res.status === "success" && res.data) {
        const collisions = res.data.collisions ?? [];
        const bundles = res.data.bundleViolations ?? [];
        if (res.data.valid && collisions.length === 0 && bundles.length === 0) {
          toast.success("Timetable Validated: 100% Conflict-Free", {
            description: "No faculty, student, room, or elective collisions detected across all batches.",
          });
        } else {
          const total = collisions.length + bundles.length;
          toast.warning("Validation Issues Detected", {
            description: `Found ${total} constraint issue${total === 1 ? "" : "s"}. Check highlighted slots and collision panel.`,
          });
        }
      }
    } catch (err) {
      toast.error("Validation Error", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const exportPdf = useServiceAction(
    () => scheduler.exportTimetablePdf(),
    "PDF exported"
  );

  const handleExportPdf = async () => {
    if (data.isDemo) {
      exportPdf.mutate(undefined);
      return;
    }

    try {
      setIsExportingPdf(true);
      const sanitizedWorkspace = (activeWsName || "Timetable").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
      const defaultFilename = `Timetable_Scheduler_${sanitizedWorkspace}_Timetable.pdf`;

      let chosenPath: string | undefined = undefined;
      if (isTauriApp() && typeof scheduler.showSavePdfDialog === "function") {
        const selected = await scheduler.showSavePdfDialog(defaultFilename);
        if (!selected) {
          // User clicked cancel in native dialog; exit cleanly
          return;
        }
        chosenPath = selected;
      }

      const toastId = toast.loading("Exporting timetable PDF...");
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
          description: res.message || "Failed to generate timetable PDF.",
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

  const handleReschedule = () => {
    setIsRescheduleProgressOpen(true);
    generate.mutate(undefined);
  };

  const activeCohortGroup = useMemo(
    () =>
      selectedSemester === -1
        ? findCohortGroup(compositeCohortGroups, selectedBatchId)
        : undefined,
    [selectedSemester, compositeCohortGroups, selectedBatchId]
  );

  const activeBatchObj = useMemo(
    () => data.batches.find((b) => b.id === selectedBatchId),
    [data.batches, selectedBatchId]
  );

  // All collisions from validator
  const allCollisions = useMemo(
    () => data.validationReport?.collisions ?? [],
    [data.validationReport]
  );

  const globalCollisionsCount = allCollisions.length;
  const isOverallValid =
    data.validated || (data.validationReport ? data.validationReport.valid : false);

  // Base sessions for current batch or global filtered sessions
  const filteredSessions = useMemo(() => {
    const term = q.trim().toLowerCase();
    const hasSecondary = Boolean(term || faculty !== "all" || room !== "all" || course !== "all");

    return data.sessions.filter((s) => {
      // 1. If NO filter or search is active, scope strictly to the selected semester & batch
      if (!hasSecondary) {
        if (selectedSemester === -1) {
          return activeCohortGroup ? activeCohortGroup.batchIdSet.has(String(s.batchId)) : false;
        }
        if (!selectedBatchId) return false;

        const isDirectBatch = String(s.batchId) === String(selectedBatchId);
        const isParticipatingElective =
          includeElectives &&
          activeBatchObj != null &&
          activeBatchObj.semester > 0 &&
          s.contributingBatchIds?.map(String).includes(String(selectedBatchId));

        if (!isDirectBatch && !isParticipatingElective) return false;
        return true;
      }

      // 2. When a filter or search IS active (e.g. staff Faculty23, course, room, or text search),
      // match across ALL semesters and batches irrespective of current batch tab selection.
      const sec = data.sections.find((x) => String(x.id) === String(s.sectionId));

      if (faculty !== "all") {
        const targetStaffId = String(faculty);
        const matchesStaffId =
          s.facultyStaffIds && s.facultyStaffIds.length > 0
            ? s.facultyStaffIds.map(String).includes(targetStaffId)
            : Boolean(sec?.faculty?.some((f) => String(f.staffId) === targetStaffId));
        if (!matchesStaffId) return false;
      }

      if (course !== "all") {
        const matchesCourse =
          String(sec?.courseId) === String(course) ||
          String(s.courseCode) === String(course);
        if (!matchesCourse) return false;
      }

      if (room !== "all" && s.room !== room) return false;

      if (
        term &&
        ![s.courseName, s.courseCode, s.faculty, s.room, s.batch].some((v) =>
          v.toLowerCase().includes(term)
        )
      ) {
        return false;
      }

      return true;
    });
  }, [
    data.sessions,
    data.sections,
    selectedSemester,
    selectedBatchId,
    activeCohortGroup,
    activeBatchObj,
    includeElectives,
    faculty,
    room,
    course,
    q,
  ]);

  // Display sessions directly from verified schedule state
  const displaySessions = filteredSessions;
  const proposedSessionKey = null;

  const rooms = useMemo(
    () => [...new Set(data.sessions.map((s) => s.room))].sort(),
    [data.sessions]
  );

  const anySecondaryFilter =
    q || faculty !== "all" || room !== "all" || course !== "all";

  const clearSecondaryFilters = () => {
    setQ("");
    setFaculty("all");
    setRoom("all");
    setCourse("all");
  };

  const displayedSectionIds = useMemo(
    () => new Set(filteredSessions.map((s) => s.sectionId)),
    [filteredSessions]
  );

  const batchCollisions = useMemo(
    () =>
      allCollisions.filter(
        (c) => displayedSectionIds.has(c.sectionA) || displayedSectionIds.has(c.sectionB)
      ),
    [allCollisions, displayedSectionIds]
  );

  const externalCollisions = useMemo(
    () =>
      allCollisions.filter(
        (c) => !displayedSectionIds.has(c.sectionA) && !displayedSectionIds.has(c.sectionB)
      ),
    [allCollisions, displayedSectionIds]
  );

  const electivesForSelectedBatchCount = useMemo(() => {
    if (!activeBatchObj || activeBatchObj.semester <= 0) return 0;
    return data.sessions.filter((s) =>
      s.contributingBatchIds?.map(String).includes(String(selectedBatchId))
    ).length;
  }, [data.sessions, activeBatchObj, selectedBatchId]);

  const selSection =
    selectedSession && data.sections.find((s) => s.id === selectedSession.sectionId);
  const selSectionCollisions =
    selectedSession && allCollisions.length > 0
      ? allCollisions.filter(
          (c) =>
            c.sectionA === selectedSession.sectionId || c.sectionB === selectedSession.sectionId
        )
      : [];

  const batchDisplayName =
    selectedSemester === -1 && activeCohortGroup
      ? activeCohortGroup.optionLabel
      : activeBatchObj
        ? activeBatchObj.semester > 0
          ? `Sem ${activeBatchObj.semester} - Batch ${activeBatchObj.label}`
          : activeBatchObj.label
        : "Batch";

  // Collision navigation helper: jumps seamlessly across batches and highlights
  const navigateToCollision = (c: CollisionPair, targetSectionId?: string) => {
    const secId = targetSectionId || c.sectionA || c.sectionB;
    if (!secId) return;

    const sec = data.sections.find((s) => s.id === secId);
    if (sec) {
      const batch = data.batches.find((b) => b.id === sec.batchId);
      if (batch) {
        const isComposite =
          batch.semester == null ||
          batch.semester <= 0 ||
          compositeBatches.some((cb) => cb.id === batch.id);
        const targetSem = isComposite ? -1 : batch.semester;
        const targetBatchId = isComposite
          ? resolveCohortSelectionId(compositeCohortGroups, batch.id)
          : batch.id;
        setSelectedSemester(targetSem);
        setSelectedBatchId(targetBatchId);
        setPrefs({ lastSemester: targetSem, lastBatchId: targetBatchId });
      }
    }

    const day = c.day ?? sec?.slots[0]?.day;
    const period = c.period ?? sec?.slots[0]?.period;

    if (day != null && period != null) {
      const key = `${secId}-${day}-${period}`;
      setHighlightedKey(key);

      const sess = data.sessions.find(
        (s) => s.sectionId === secId && s.day === day && s.period === period
      );
      if (sess) {
        setSelectedSession(sess);
      }

      setTimeout(() => {
        const el =
          document.getElementById(`session-tile-${key}`) ||
          document.getElementById(`grid-cell-${day}-${period}`);
        el?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      }, 120);
    }
  };

  // Immediate drag-and-drop & reschedule move handler with authoritative C++ validation
  const handleProposeMove = async (
    session: GridSession,
    targetDay: number,
    targetPeriod: number
  ) => {
    if (data.isDemo) {
      toast.info("Rescheduling is disabled in demo mode", {
        description: "Launch the native desktop app with C++ solver to reschedule.",
      });
      return;
    }
    if (session.day === targetDay && session.period === targetPeriod) return;

    const isLab = session.isLab ?? session.type.toLowerCase().includes("lab");
    if (!isValidSlotPlacement(targetPeriod, session.span, isLab)) {
      toast.error("Invalid Slot Placement — Timetable Preserved", {
        description: `A ${session.span}-period ${isLab ? "lab" : "class"} cannot start at P${targetPeriod} (exceeds grid boundary or straddles lunch/break).`,
      });
      return;
    }

    const moveKey = `${session.key || session.sectionId || session.courseCode}:${session.day}-${session.period}->${targetDay}-${targetPeriod}`;
    if (activeMoveOpRef.current && activeMoveOpRef.current.key === moveKey) {
      // Identical move operation already in flight; ignore duplicate trigger
      return;
    }

    // If an earlier move is in flight, cleanly dismiss its toast
    if (activeMoveOpRef.current) {
      toast.dismiss(activeMoveOpRef.current.toastId);
      activeMoveOpRef.current = null;
    }

    const seq = ++moveValidationSeq.current;
    setIsValidatingMove(true);
    const toastId = toast.loading(
      `Validating move for ${session.courseCode} with C++ engine...`
    );
    activeMoveOpRef.current = { key: moveKey, toastId, seq };

    const candidate = buildCandidateTimetable(
      data.sections,
      session,
      targetDay,
      targetPeriod,
      { classroomCount: 5, version: 1 }
    );

    try {
      const res = await scheduler.validateCandidateTimetable(candidate);
      if (seq !== moveValidationSeq.current) {
        toast.dismiss(toastId);
        return;
      }

      if (res.status === "success") {
        if (res.data.valid && res.data.collisions.length === 0) {
          // Valid move: commit immediately and update timetable
          const saveRes = await scheduler.saveTimetable(candidate);
          if (seq !== moveValidationSeq.current) {
            toast.dismiss(toastId);
            return;
          }

          if (saveRes.status === "success") {
            queryClient.invalidateQueries({ queryKey: timetableQuery.queryKey });
            queryClient.invalidateQueries({ queryKey: validationQuery.queryKey });
            queryClient.invalidateQueries({ queryKey: reportsQuery.queryKey });
            toast.success(
              `Moved ${session.courseCode} to ${DAYS[targetDay]} P${targetPeriod}`,
              {
                id: toastId,
                description: `Verified conflict-free by authoritative C++ constraint engine.`,
              }
            );
            setSelectedSession(null);
          } else {
            toast.error("Failed to Save Move", {
              id: toastId,
              description: saveRes.message,
            });
          }
        } else {
          // Invalid move: reject immediately, preserve previous schedule
          const primaryCollision = res.data.collisions[0];
          const reason =
            primaryCollision?.detail ||
            primaryCollision?.reason ||
            "Constraint collision detected";
          toast.error("Move Rejected — Timetable Preserved", {
            id: toastId,
            description: `${session.courseCode} cannot be placed at ${DAYS[targetDay]} P${targetPeriod}: ${reason}`,
          });
        }
      } else {
        toast.error("Validation Failed — Timetable Preserved", {
          id: toastId,
          description: res.message || "Native validator was unavailable.",
        });
      }
    } catch (err: unknown) {
      if (seq !== moveValidationSeq.current) {
        toast.dismiss(toastId);
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      toast.error("Move Rejected", {
        id: toastId,
        description: `Error: ${msg}. Previous timetable preserved.`,
      });
    } finally {
      if (activeMoveOpRef.current?.seq === seq) {
        activeMoveOpRef.current = null;
      }
      if (seq === moveValidationSeq.current) {
        setIsValidatingMove(false);
      }
    }
  };

  const [isNormalizing, setIsNormalizing] = useState(false);
  const handleNormalizeCurriculum = async () => {
    if (!data.workspace || !data.workspace.sourceFiles?.curriculumFile) return;
    setIsNormalizing(true);
    try {
      const res = await scheduler.normalizeCurriculum({
        workspaceId: data.workspace.id,
        curriculumFile: data.workspace.sourceFiles.curriculumFile,
      });
      if (res.status === "success") {
        toast.success("Curriculum Normalized Successfully", {
          description: `Extracted ${res.data.courses} courses, ${res.data.staff} faculty, and ${res.data.batches} batches.`,
        });
        queryClient.invalidateQueries({ queryKey: ["scheduler"] });
      } else {
        toast.error("Normalization Failed", { description: res.message });
      }
    } catch (e) {
      toast.error("Normalization Failed", {
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setIsNormalizing(false);
    }
  };

  if (!hasActiveWorkspace) {
    return (
      <>
        <PageHeader
          title="Timetable"
          description="Weekly schedule by day and period."
          badge={
            <span className="flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] text-muted-foreground">
              <span className="size-1.5 rounded-full bg-muted-foreground/40" />
              No workspace selected
            </span>
          }
        />
        <WorkspaceEmptyState
          title="No timetable available"
          description="Select or create a workspace and prepare the required curriculum data to view and edit timetables."
          icon={CalendarDays}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Timetable"
        description="Weekly schedule by day and period."
        badge={
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] text-muted-foreground">
              <span className="size-1.5 rounded-full bg-ok shadow-[0_0_6px_0_oklch(0.7_0.2_145)]" />
              Workspace: {activeWsName}
            </span>
            {data.isDemo && <DemoBadge />}
          </div>
        }
        actions={
          <div className="flex items-center gap-2" data-tour="timetable-actions">
            {data.hasTimetable ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleReschedule}
                  disabled={generate.isPending}
                  title="Reschedule timetable using current workspace documents and constraints"
                  aria-label="Reschedule timetable using current workspace documents and constraints"
                >
                  <RotateCcw className={`size-3.5 ${generate.isPending ? "animate-spin" : ""}`} />
                  {generate.isPending ? "Rescheduling…" : "Reschedule"}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleValidate}
                  disabled={validate.isPending}
                  title="Validate timetable constraints and detect collisions"
                  aria-label="Validate timetable constraints and detect collisions"
                >
                  <ShieldCheck className={`size-3.5 ${validate.isPending ? "animate-spin" : ""}`} />
                  {validate.isPending ? "Validating…" : "Validate"}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleExportPdf}
                  disabled={isExportingPdf || exportPdf.isPending}
                >
                  <Download className="size-3.5" />
                  {isExportingPdf || exportPdf.isPending ? "Exporting…" : "Export PDF"}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="secondary" asChild>
                <Link to="/workspaces" search={{}}>
                  <Layers className="size-3.5 mr-1.5" />
                  Manage Workspace
                </Link>
              </Button>
            )}
          </div>
        }
      />

      {/* Minimal Reschedule Loading Indicator */}
      <GenerationProgress
        className="mb-4"
        title="Rescheduling timetable…"
        isPending={generate.isPending}
        isSuccess={generate.data?.status === "success"}
        successMessage="Timetable rescheduled and verified with C++ solver."
        autoDismissMs={4000}
        error={
          generate.data?.status === "failed"
            ? generate.data.message
            : generate.error
            ? (generate.error instanceof Error ? generate.error.message : String(generate.error))
            : null
        }
        onRetry={handleReschedule}
        onDismiss={() => generate.reset()}
      />

      {(generate.data?.status === "integration_pending" ||
        validate.data?.status === "integration_pending" ||
        exportPdf.data?.status === "integration_pending") && (
        <div className="mb-4 grid gap-2">
          {[generate.data, validate.data, exportPdf.data].map(
            (r, i) =>
              r?.status === "integration_pending" && (
                <PendingNotice key={i} title={r.operation}>
                  {r.message}
                </PendingNotice>
              )
          )}
        </div>
      )}

      {/* Truthful Collision Banner with Click-to-Inspect and Direct Navigation */}
      {data.hasTimetable && globalCollisionsCount > 0 && (
        <div
          className={
            batchCollisions.length > 0
              ? "mb-4 rounded-lg border border-bad/40 bg-bad/10 p-3"
              : "mb-4 rounded-lg border border-silver/30 bg-surface-2 p-3"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-medium">
              {batchCollisions.length > 0 ? (
                <>
                  <AlertTriangle className="size-4 shrink-0 text-bad" />
                  <span className="text-bad">
                    {`Validator detected ${batchCollisions.length} collision${
                      batchCollisions.length > 1 ? "s" : ""
                    } affecting ${batchDisplayName}`}
                  </span>
                  {externalCollisions.length > 0 && (
                    <span className="text-muted-foreground text-[12px]">
                      ({externalCollisions.length} additional across other batches)
                    </span>
                  )}
                </>
              ) : (
                <>
                  <CheckCircle2 className="size-4 shrink-0 text-ok" />
                  <span className="text-ok">
                    No collisions in selected batch ({batchDisplayName}).
                  </span>
                  <span className="text-muted-foreground text-[12px]">
                    Note: {globalCollisionsCount} collision
                    {globalCollisionsCount > 1 ? "s exist" : " exists"} in other batches across the
                    institution.
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-[12px]"
                onClick={() => setShowCollisionsDetail(!showCollisionsDetail)}
              >
                {showCollisionsDetail
                  ? "Hide details"
                  : `Inspect ${
                      batchCollisions.length > 0
                        ? `${batchCollisions.length} batch collision${batchCollisions.length > 1 ? "s" : ""}`
                        : `${globalCollisionsCount} institutional collision${globalCollisionsCount > 1 ? "s" : ""}`
                    }`}
              </Button>
            </div>
          </div>

          {showCollisionsDetail && (
            <div className="mt-3 divide-y divide-border/40 border-t border-border/40 pt-2 text-[12px]">
              {allCollisions.map((c, i) => {
                const isRelevantToBatch =
                  displayedSectionIds.has(c.sectionA) || displayedSectionIds.has(c.sectionB);
                const secA = data.sections.find((s) => s.id === c.sectionA);
                const secB = data.sections.find((s) => s.id === c.sectionB);
                const batchA = data.batches.find((b) => b.id === secA?.batchId);
                const batchB = data.batches.find((b) => b.id === secB?.batchId);

                return (
                  <div key={i} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex-1 min-w-[280px]">
                      <div className="flex items-center gap-2 flex-wrap">
                        {c.sectionA && (
                          <button
                            type="button"
                            onClick={() => navigateToCollision(c, c.sectionA)}
                            className="font-semibold text-silver hover:underline hover:text-silver/90 cursor-pointer text-left"
                            title={`Jump to Section ${c.sectionA} in ${batchA ? `Batch ${batchA.label}` : "batch"}`}
                          >
                            Section {c.sectionA}
                            {batchA && (
                              <span className="ml-1 text-[11px] text-muted-foreground font-normal">
                                ({batchA.label})
                              </span>
                            )}
                          </button>
                        )}
                        {c.sectionB && (
                          <>
                            <span className="text-muted-foreground">&amp;</span>
                            <button
                              type="button"
                              onClick={() => navigateToCollision(c, c.sectionB)}
                              className="font-semibold text-silver hover:underline hover:text-silver/90 cursor-pointer text-left"
                              title={`Jump to Section ${c.sectionB} in ${batchB ? `Batch ${batchB.label}` : "batch"}`}
                            >
                              Section {c.sectionB}
                              {batchB && (
                                <span className="ml-1 text-[11px] text-muted-foreground font-normal">
                                  ({batchB.label})
                                </span>
                              )}
                            </button>
                          </>
                        )}

                        {c.day !== undefined && c.period !== undefined && (
                          <span className="text-[11px] font-mono text-muted-foreground bg-surface-3 px-1.5 py-0.2 rounded">
                            {DAYS[c.day]} P{c.period}
                          </span>
                        )}

                        {isRelevantToBatch && (
                          <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-bad/20 text-bad uppercase tracking-tight">
                            Affects this batch
                          </span>
                        )}
                      </div>
                      <div className="text-muted-foreground text-[11.5px] mt-1 leading-snug">
                        {c.detail}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="shrink-0 uppercase text-[10px] font-mono px-1.5 py-0.5 rounded bg-bad/20 text-bad border border-bad/30">
                        {c.reason}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6.5 text-[11px] px-2"
                        onClick={() => navigateToCollision(c)}
                      >
                        Navigate
                        <ArrowRight className="size-3 ml-1" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <Panel bodyClassName="p-0">
        {data.isLoading ? (
          <div className="p-8">
            <LoadingState label="Loading timetable…" />
          </div>
        ) : !data.hasNormalizedDataset ? (
          data.lifecycle.state === "empty" ? (
            <div className="py-16 px-6 text-center max-w-lg mx-auto space-y-4">
              <div className="size-14 rounded-full bg-silver/10 border border-silver/20 flex items-center justify-center mx-auto text-silver shadow-[0_0_15px_0_oklch(0.9_0.01_275/0.1)]">
                <CalendarDays className="size-7" />
              </div>
              <div>
                <h3 className="text-[17px] font-semibold text-foreground">No timetable available yet</h3>
                <p className="text-[13px] text-muted-foreground mt-1.5 leading-relaxed">
                  Curriculum data must be imported and normalized before a timetable can be generated for &ldquo;{data.workspace?.name || activeWsName}&rdquo;.
                </p>
              </div>
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
                <Button size="sm" asChild>
                  <Link to="/workspaces" search={{}}>
                    <Layers className="size-3.5 mr-1.5" />
                    Add Curriculum Documents
                  </Link>
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/templates">
                    <Download className="size-3.5 mr-1.5" />
                    Get Excel Templates
                  </Link>
                </Button>
              </div>
            </div>
          ) : (
            <div className="py-16 px-6 text-center max-w-lg mx-auto space-y-4">
              <div className="size-14 rounded-full bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto text-amber-300 shadow-[0_0_15px_0_oklch(0.7_0.15_70/0.1)]">
                <FileSpreadsheet className="size-7" />
              </div>
              <div>
                <h3 className="text-[17px] font-semibold text-foreground">Curriculum Normalization Required</h3>
                <p className="text-[13px] text-muted-foreground mt-1.5 leading-relaxed">
                  Source curriculum {data.workspace?.sourceFiles?.curriculumFile ? `"${data.workspace.sourceFiles.curriculumFile}"` : ""} is staged in &ldquo;{data.workspace?.name || activeWsName}&rdquo;, but course offerings have not been normalized yet.
                </p>
              </div>
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
                <Button size="sm" onClick={handleNormalizeCurriculum} disabled={isNormalizing}>
                  <Sparkles className={`size-3.5 mr-1.5 ${isNormalizing ? "animate-spin" : ""}`} />
                  {isNormalizing ? "Normalizing..." : "Normalize Workbook"}
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/workspaces" search={{}}>
                    <Layers className="size-3.5 mr-1.5" />
                    Manage in Workspaces
                  </Link>
                </Button>
              </div>
            </div>
          )
        ) : !data.hasTimetable ? (
          <div className="py-16 px-6 text-center max-w-lg mx-auto space-y-4">
            <div className="size-14 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mx-auto text-primary shadow-[0_0_15px_0_oklch(0.7_0.2_200/0.1)]">
              <Sparkles className="size-7" />
            </div>
            <div>
              <h3 className="text-[17px] font-semibold text-foreground">Timetable Not Generated Yet</h3>
              <p className="text-[13px] text-muted-foreground mt-1.5 leading-relaxed">
                Curriculum course offerings and faculty models are normalized and ready. Generate the first conflict-free schedule for &ldquo;{data.workspace?.name || activeWsName}&rdquo;.
              </p>
            </div>
            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
              <Button size="sm" onClick={handleReschedule} disabled={generate.isPending}>
                <Play className={`size-3.5 mr-1.5 ${generate.isPending ? "animate-spin" : ""}`} />
                {generate.isPending ? "Generating..." : "Generate Timetable"}
              </Button>
              <Button size="sm" variant="outline" asChild>
                <Link to="/workspaces" search={{}}>
                  <Layers className="size-3.5 mr-1.5" />
                  Workspace Details
                </Link>
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* ROW 1: PRIMARY BATCH & SEMESTER SELECTORS */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-surface/30 px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* Semester Selector */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11.5px] font-bold uppercase tracking-wider text-muted-foreground">
                Semester
              </span>
              <Select
                value={String(selectedSemester)}
                onValueChange={handleSemesterChange}
              >
                <SelectTrigger className="h-8.5 w-36 bg-surface-2 font-medium text-[13px] border-silver/20 hover:border-silver/40">
                  <SelectValue placeholder="Semester" />
                </SelectTrigger>
                <SelectContent>
                  {regularSemesters.map((s) => (
                    <SelectItem key={s} value={String(s)}>
                      Semester {s}
                    </SelectItem>
                  ))}
                  {compositeBatches.length > 0 && (
                    <SelectItem value="-1">Elective Cohorts</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>

            {/* Batch Selector */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11.5px] font-bold uppercase tracking-wider text-muted-foreground">
                Batch
              </span>
              <Select
                value={selectedBatchId}
                onValueChange={handleBatchChange}
                disabled={availableBatchOptions.length === 0}
              >
                <SelectTrigger className="h-8.5 min-w-44 bg-surface-2 font-medium text-[13px] border-silver/20 hover:border-silver/40">
                  <SelectValue placeholder="Select Batch" />
                </SelectTrigger>
                <SelectContent>
                  {availableBatchOptions.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Optional Include Elective Sessions for regular batches */}
            {selectedSemester > 0 && electivesForSelectedBatchCount > 0 && (
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-surface-2 border border-border/50 text-[11.5px]">
                <Switch
                  id="inc-electives"
                  checked={includeElectives}
                  onCheckedChange={handleToggleElectives}
                  className="scale-75"
                />
                <Label
                  htmlFor="inc-electives"
                  className="cursor-pointer font-medium text-muted-foreground select-none"
                >
                  Include electives ({electivesForSelectedBatchCount})
                </Label>
              </div>
            )}
          </div>

          {/* Counts & Validation Status Pill */}
          <div className="flex items-center gap-3">
            {/* Color Tag Legend */}
            <div className="hidden sm:flex items-center gap-3 text-[11px] text-muted-foreground mr-1 border-r border-border/60 pr-3">
              <span className="flex items-center gap-1.5">
                <span className="h-3 w-0.5 bg-lecture" />
                Theory
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-3 w-0.5 bg-lab" />
                Lab
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-3 w-0.5 bg-silver" />
                Elective
              </span>
            </div>

            {isOverallValid ? (
              <StatusBadge kind="validated" label="Institution Valid" />
            ) : globalCollisionsCount > 0 ? (
              <button
                type="button"
                onClick={() => setShowCollisionsDetail(!showCollisionsDetail)}
                className="cursor-pointer"
                title="Click to view institutional collisions"
              >
                <StatusBadge
                  kind="conflict"
                  label={`${globalCollisionsCount} institution conflict${
                    globalCollisionsCount > 1 ? "s" : ""
                  }`}
                />
              </button>
            ) : (
              <StatusBadge kind="unvalidated" />
            )}

            <div className="text-right">
              <span className="tnum text-[12.5px] font-semibold text-silver">
                {displaySessions.length} session{displaySessions.length === 1 ? "" : "s"}
              </span>
              <span className="text-[11px] text-muted-foreground block">
                {anySecondaryFilter
                  ? "filtered across all batches"
                  : `in ${batchDisplayName} (${data.sessions.length} total)`}
              </span>
            </div>
          </div>
        </div>

        {/* ROW 2: SECONDARY FILTERS & SEARCH */}
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-[12.5px]">
          <SearchInput value={q} onChange={setQ} placeholder="Search course, faculty, room…" />

          <FilterSelect
            label="Faculty"
            value={faculty}
            onChange={setFaculty}
            options={data.staff.map((s) => ({ value: s.id, label: s.name }))}
          />

          <FilterSelect
            label="Rooms"
            value={room}
            onChange={setRoom}
            options={rooms.map((r) => ({ value: r, label: r }))}
          />

          <FilterSelect
            label="Courses"
            value={course}
            onChange={setCourse}
            options={data.courses.map((c) => ({
              value: c.id,
              label: `${c.code} · ${c.name}`,
            }))}
          />

          {anySecondaryFilter && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                Filtered across all batches
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={clearSecondaryFilters}
                className="h-8 px-2 text-[12px]"
              >
                <X className="size-3.5 mr-1" />
                Clear filters
              </Button>
            </div>
          )}
        </div>

        {/* TIMETABLE CONTENT */}
        {data.isLoading ? (
          <LoadingState label="Loading timetable…" />
        ) : data.pending ? (
          <div className="p-4">
            <PendingNotice>
              {data.pending.status !== "success" ? data.pending.message : ""}
            </PendingNotice>
          </div>
        ) : data.batches.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No batch information available"
            description="The loaded dataset contains no usable batch records. Verify dataset.json."
          />
        ) : data.sessions.length === 0 ? (
          <EmptyState
            icon={CalendarDays}
            title="No timetable data"
            description="Reschedule timetable using current workspace documents and constraints."
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={handleReschedule}
                disabled={generate.isPending}
                title="Reschedule timetable using current workspace documents and constraints"
                aria-label="Reschedule timetable using current workspace documents and constraints"
              >
                <RotateCcw className={`mr-1.5 size-3.5 ${generate.isPending ? "animate-spin" : ""}`} />
                Reschedule
              </Button>
            }
          />
        ) : displaySessions.length === 0 ? (
          <EmptyState
            title={
              anySecondaryFilter
                ? "No sessions match active filters"
                : `No sessions scheduled for ${batchDisplayName}`
            }
            description={
              anySecondaryFilter
                ? "Try adjusting or clearing your search or filter selections."
                : "This batch has no classes assigned in the current schedule."
            }
            action={
              anySecondaryFilter ? (
                <Button size="sm" variant="secondary" onClick={clearSecondaryFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <TimetableGrid
            sessions={displaySessions}
            onSelect={setSelectedSession}
            selectedKey={selectedSession?.key}
            highlightedKey={highlightedKey}
            proposedKey={proposedSessionKey}
            showTimes={prefs.showPeriodTimes}
            isDemo={data.isDemo}
            onSessionMove={handleProposeMove}
            onConflictInspect={(sess) => {
              const matchingCollision = allCollisions.find(
                (c) => c.sectionA === sess.sectionId || c.sectionB === sess.sectionId
              );
              if (matchingCollision) {
                setShowCollisionsDetail(true);
              }
            }}
          />
        )}
          </>
        )}
      </Panel>

      {/* INSPECTOR DETAILS SHEET */}
      <Sheet open={!!selectedSession} onOpenChange={(o) => !o && setSelectedSession(null)}>
        <SheetContent className="w-[420px] border-l sm:max-w-[420px] p-0 flex flex-col h-full max-h-screen overflow-hidden">
          {selectedSession && (
            <div className="flex flex-col h-full min-h-0 overflow-hidden">
              {/* FIXED HEADER */}
              <div className="shrink-0 border-b border-border/40 p-6 pr-14 bg-surface-1/40 backdrop-blur-md">
                <SheetHeader className="text-left space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="tnum font-mono text-[12px] font-bold text-silver">
                      {selectedSession.courseCode}
                    </span>
                    {selectedSession.isElectiveCohort && (
                      <span
                        className={cn(
                          "text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border",
                          selectedSession.isLab
                            ? "bg-lab/10 text-lab border-lab/30"
                            : "bg-silver/10 text-silver border-silver/30"
                        )}
                      >
                        {selectedSession.isLab ? "Lab (Elective)" : "Elective Cohort"}
                      </span>
                    )}
                    {data.isDemo && <DemoBadge />}
                  </div>
                  <SheetTitle className="text-[17px] font-bold leading-tight">
                    {selectedSession.courseName}
                  </SheetTitle>
                  <SheetDescription>Section {selectedSession.sectionId}</SheetDescription>
                </SheetHeader>
              </div>

              {/* SCROLLABLE BODY */}
              <div
                tabIndex={0}
                role="region"
                aria-label="Course section details and collisions"
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-6 space-y-5 focus:outline-none focus-visible:ring-1 focus-visible:ring-silver/40"
              >
                <dl className="divide-y divide-border/20 rounded-lg border border-border/30 bg-surface-2/40 p-3">
                  <KV label="Course code">{selectedSession.courseCode}</KV>
                  <KV label="Course title">{selectedSession.courseName}</KV>
                  <KV label="Session type">
                    <span className="capitalize">
                      {selectedSession.isElectiveCohort
                        ? selectedSession.isLab
                          ? "Lab (Elective)"
                          : "Elective"
                        : selectedSession.type === "TheoryIntLab" || selectedSession.type?.toLowerCase() === "theoryintlab"
                        ? selectedSession.isLab
                          ? "Lab"
                          : "Theory"
                        : selectedSession.type?.toLowerCase() === "lecture" || selectedSession.type?.toLowerCase() === "theory"
                        ? "Theory"
                        : selectedSession.type?.toLowerCase() === "lab"
                        ? "Lab"
                        : selectedSession.type}
                    </span>
                  </KV>
                  <KV label="When">
                    {DAYS[selectedSession.day]}, P{selectedSession.period}
                    {selectedSession.span > 1
                      ? `–P${selectedSession.period + selectedSession.span - 1}`
                      : ""}{" "}
                    · {PERIOD_LABELS[selectedSession.period]}
                  </KV>
                  <KV label="Duration">
                    {selectedSession.span} period{selectedSession.span > 1 ? "s" : ""}
                  </KV>
                  <KV label="Batch / Cohort">{selectedSession.batch}</KV>
                  {selectedSession.isElectiveCohort &&
                    selectedSession.contributingBatchIds &&
                    selectedSession.contributingBatchIds.length > 0 && (
                      <KV label="Contributing batches">
                        {selectedSession.contributingBatchIds
                          .map((bid) => {
                            const b = data.batches.find((x) => x.id === bid);
                            return b ? `Batch ${b.label}` : bid;
                          })
                          .join(", ")}
                      </KV>
                    )}
                  <KV label="Faculty">{selectedSession.faculty}</KV>
                  <KV label="Room">{selectedSession.room}</KV>
                  <KV label="Weekly section slots">{selSection?.slots.length ?? 0} periods</KV>
                  <KV label="Validation status">
                    {selectedSession.conflict ? (
                      <StatusBadge
                        kind="conflict"
                        label={
                          selSectionCollisions.length > 0
                            ? `${selSectionCollisions.length} collision(s) detected`
                            : "Conflict detected"
                        }
                      />
                    ) : (
                      <StatusBadge
                        kind={data.validated ? "available" : "not_run"}
                        label={data.validated ? "Valid" : "Unvalidated"}
                      />
                    )}
                  </KV>
                </dl>

                {/* ACCESSIBLE MOVE PICKER (Fallback for Non-Drag / Screen Reader) */}
                <div className="rounded-lg border border-border/40 bg-surface-2/30 p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-semibold text-silver flex items-center gap-1.5">
                      <CalendarDays className="size-3.5 text-silver/80" />
                      Reschedule Session
                    </span>
                    {data.isDemo && (
                      <span className="text-[10px] text-muted-foreground uppercase font-mono px-1.5 py-0.5 rounded bg-surface-3">
                        Desktop Only
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] text-muted-foreground leading-relaxed">
                    Propose moving this session to a new day and period. Evaluated by C++ solver across the entire institution.
                  </p>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <Label className="text-[11px] text-muted-foreground mb-1 block">
                        Target Day
                      </Label>
                      <Select
                        value={String(accessibleTargetDay)}
                        onValueChange={(v) => setAccessibleTargetDay(Number(v))}
                        disabled={data.isDemo}
                      >
                        <SelectTrigger className="h-8 bg-surface-2 text-[12px]">
                          <SelectValue placeholder="Day" />
                        </SelectTrigger>
                        <SelectContent>
                          {DAYS.map((d, idx) => (
                            <SelectItem key={idx} value={String(idx)}>
                              {d}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div>
                      <Label className="text-[11px] text-muted-foreground mb-1 block">
                        Target Period
                      </Label>
                      <Select
                        value={String(accessibleTargetPeriod)}
                        onValueChange={(v) => setAccessibleTargetPeriod(Number(v))}
                        disabled={data.isDemo}
                      >
                        <SelectTrigger className="h-8 bg-surface-2 text-[12px]">
                          <SelectValue placeholder="Period" />
                        </SelectTrigger>
                        <SelectContent>
                          {getValidStartPeriods(
                            selectedSession.span,
                            Boolean(selectedSession.isLab ?? selectedSession.type?.toLowerCase().includes("lab"))
                          ).map((p) => (
                            <SelectItem key={p} value={String(p)}>
                              P{p} ({PERIOD_LABELS[p]})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="secondary"
                    className="w-full text-[12px] h-8 mt-1"
                    disabled={
                      data.isDemo ||
                      isValidatingMove ||
                      (accessibleTargetDay === selectedSession.day &&
                        accessibleTargetPeriod === selectedSession.period)
                    }
                    onClick={() =>
                      handleProposeMove(
                        selectedSession,
                        accessibleTargetDay,
                        accessibleTargetPeriod
                      )
                    }
                  >
                    Move to {DAYS[accessibleTargetDay]} P{accessibleTargetPeriod}
                  </Button>
                </div>

                {/* Specific Collisions for this Section with Direct Jump Action */}
                {selSectionCollisions.length > 0 && (
                  <div>
                    <h4 className="text-[12px] font-bold text-bad flex items-center gap-1.5 mb-2.5">
                      <AlertTriangle className="size-3.5" />
                      Detected Collisions ({selSectionCollisions.length})
                    </h4>
                    <div className="space-y-2.5">
                      {selSectionCollisions.map((c, i) => {
                        const otherSecId =
                          c.sectionA === selectedSession.sectionId ? c.sectionB : c.sectionA;
                        const otherSec = data.sections.find((s) => s.id === otherSecId);
                        const otherCourse = data.courses.find(
                          (x) => x.id === otherSec?.courseId
                        );
                        const otherBatch = data.batches.find((b) => b.id === otherSec?.batchId);

                        return (
                          <div
                            key={i}
                            className="rounded-lg border border-bad/30 bg-bad/10 p-3 text-[11.5px]"
                          >
                            <div className="font-semibold text-silver flex items-center justify-between">
                              <span>With Section {otherSecId}</span>
                              <span className="text-[9.5px] uppercase font-mono px-1 py-0.2 rounded bg-bad/20 text-bad">
                                {c.reason}
                              </span>
                            </div>
                            {otherCourse && (
                              <div className="text-muted-foreground text-[11px] mt-0.5">
                                {otherCourse.code} · {otherCourse.name}{" "}
                                {otherBatch && `(${otherBatch.label})`}
                              </div>
                            )}
                            <div className="text-muted-foreground mt-1 leading-relaxed">
                              {c.detail}
                            </div>

                            {/* Direct cross-batch navigation control */}
                            <Button
                              size="sm"
                              variant="outline"
                              className="mt-2.5 w-full text-[11px] h-7 bg-surface-2/60 hover:bg-surface-2 flex items-center justify-between"
                              onClick={() => navigateToCollision(c, otherSecId)}
                            >
                              <span>
                                Switch to conflicting Section {otherSecId}{" "}
                                {otherBatch ? `in Batch ${otherBatch.label}` : ""}
                              </span>
                              <ArrowRight className="size-3 ml-1" />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {data.isDemo && (
                  <div>
                    <PendingNotice>
                      Results for this section will reflect the C++ validator when running native
                      desktop mode.
                    </PendingNotice>
                  </div>
                )}
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
