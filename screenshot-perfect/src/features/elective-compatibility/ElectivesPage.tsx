import { useMemo, useState, useRef, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileSpreadsheet,
  FileUp,
  Filter,
  FolderOpen,
  GitCompare,
  Info,
  Layers,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState, PageHeader, Panel, SearchInput } from "@/components/app/primitives";
import { DemoBadge, StatusBadge } from "@/components/app/status";
import { GenerationProgress } from "@/components/app/GenerationProgress";
import { WorkspaceEmptyState } from "@/components/app/WorkspaceEmptyState";
import { FileDropZone } from "@/components/ui/file-drop-zone";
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
  activeWorkspaceQuery,
  bundlesQuery,
  electivesQuery,
  reportsQuery,
  timetableQuery,
  validationQuery,
  workspacesQuery,
} from "@/services/scheduler/queries";
import { scheduler } from "@/services/scheduler";
import type { PairOverlap, SchedulingFeasibility } from "@/types/scheduler";
import { cn, readFileBytes } from "@/lib/utils";

type FilterStatus = "all" | "feasible" | "infeasible";

export function cleanOfferingDisplayName(name: string, fallbackCourse?: string, faculty?: string): string {
  if (!name) return fallbackCourse || "";
  // Strip generic bracketed sheet descriptors like [Student Enrollments], [Sheet1], [Data], etc.
  let cleaned = name.replace(/\s*\[(?:student[_\s]*enrollments?|sheet\d+|data|enrollments?|list)\]/gi, "").trim();

  // Strip faculty/teacher name from brackets/parentheses next to the course name if present
  const stripFaculty = (content: string, openChar: string, closeChar: string) => {
    let inner = content;
    if (faculty && faculty.trim()) {
      const escapedFac = faculty.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      inner = inner.replace(new RegExp(escapedFac, "gi"), "");
    }
    inner = inner.replace(/\b(?:dr\.?|prof\.?|mr\.?|mrs\.?|ms\.?)\s*[A-Za-z\s.]+/gi, "");
    inner = inner.replace(/^[,\s\-_]+|[,\s\-_]+$/g, "").replace(/\s+/g, " ").trim();
    return inner ? ` ${openChar}${inner}${closeChar}` : "";
  };

  cleaned = cleaned.replace(/\s*\[(.*?)\]/g, (_, c) => stripFaculty(c, "[", "]"));
  cleaned = cleaned.replace(/\s*\((.*?)\)/g, (_, c) => stripFaculty(c, "(", ")"));
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  return cleaned || fallbackCourse || name;
}

export function getOfferingKey(name: string, fallbackCourse: string, sem?: number, faculty?: string): string {
  const cleaned = cleanOfferingDisplayName(name, fallbackCourse, faculty);
  const parts = [cleaned];
  if (faculty && faculty.trim()) parts.push(faculty.trim().toLowerCase());
  return parts.join("|");
}

function isOfferingInBundle(
  rawCourses: string[],
  secName?: string,
  name?: string,
  course?: string,
  faculty?: string
): boolean {
  const normSec = (secName || "").trim().toLowerCase();
  const normName = (name || "").trim().toLowerCase();
  const normCourse = (course || "").trim().toLowerCase();
  const normFac = (faculty || "").trim().toLowerCase();

  for (const raw of rawCourses) {
    const r = raw.trim().toLowerCase();
    // 1. Exact string match
    if (r === normSec || r === normName) return true;

    // 2. Contains match with faculty consistency check
    if (normSec && (r.includes(normSec) || normSec.includes(r))) {
      if (normFac) {
        if (r.includes(normFac)) return true;
      } else {
        return true;
      }
    }

    // 3. Course + faculty match with batch consistency check
    if (normCourse && normFac && r.includes(normCourse) && r.includes(normFac)) {
      const bSec = normSec.match(/\b(b\d+)\b/i);
      const bRaw = r.match(/\b(b\d+)\b/i);
      if (bSec && bRaw) {
        if (bSec[1]?.toLowerCase() === bRaw[1]?.toLowerCase()) return true;
      } else if (!bSec && !bRaw) {
        return true;
      }
    }
  }
  return false;
}

export function parseOfferingString(s: string): { course: string; sem?: number | undefined; faculty?: string | undefined } {
  const match = s.match(/^(.*?)\s*\[(?:Sem\s*(\d+))?(?:,\s*)?(.*?)\]$/i);
  if (match) {
    const course = match[1]?.trim() || s;
    const sem = match[2] ? parseInt(match[2], 10) : undefined;
    const faculty = match[3]?.trim() || undefined;
    return { course, sem, faculty };
  }
  return { course: s.trim() };
}

function getCanonicalKey(p: PairOverlap): string {
  const offA = getOfferingKey(p.sectionA || p.nameA || p.courseA, p.courseA, p.semA, p.facultyA);
  const offB = getOfferingKey(p.sectionB || p.nameB || p.courseB, p.courseB, p.semB, p.facultyB);
  return offA < offB ? `${offA}:::${offB}` : `${offB}:::${offA}`;
}

function getFeasibilityBadge(feas: SchedulingFeasibility | undefined, isLockedDueToSelection: boolean, lockReason?: string) {
  if (isLockedDueToSelection) {
    return (
      <span
        title={lockReason}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-surface-3 text-muted-foreground border border-border/50"
      >
        <Lock className="size-3 text-subtle" />
        Locked
      </span>
    );
  }

  switch (feas) {
    case "feasible":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-ok/15 text-ok border border-ok/30">
          <CheckCircle2 className="size-3" />
          Feasible
        </span>
      );
    case "student_conflict":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-bad/15 text-bad border border-bad/30">
          <AlertCircle className="size-3" />
          Student Conflict
        </span>
      );
    case "faculty_collision":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-warn/15 text-warn border border-warn/30">
          <AlertTriangle className="size-3" />
          Faculty Collision
        </span>
      );
    case "same_course":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-surface-3 text-subtle border border-border/40">
          Same Course Sections
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-surface-3 text-muted-foreground border border-border/40">
          Infeasible
        </span>
      );
  }
}

interface BundleOffering {
  key: string;
  course: string;
  faculty?: string | undefined;
  semester?: number | undefined;
  displayName: string;
  serialized: string;
  semestersPresent?: number[] | undefined;
  cohortType?: string | undefined;
}

interface BundleGroup {
  offeringKeys: Set<string>;
  offerings: Map<string, BundleOffering>;
  sections: Set<string>;
  courses: Set<string>;
  faculty: Set<string>;
  pairKeys: Set<string>;
  semesterSavings: Map<number, { baseline: number; bundled: number; saved: number }>;
  totalSaved: number;
}

function makeBundleOffering(
  course: string,
  sectionName?: string,
  sem?: number,
  faculty?: string,
  semestersPresent?: number[],
  cohortType?: string
): BundleOffering {
  const cleanCourse = cleanOfferingDisplayName(course);
  const cleanSec = sectionName ? cleanOfferingDisplayName(sectionName, course, faculty) : cleanCourse;
  const key = getOfferingKey(cleanSec, cleanCourse, sem, faculty);

  let serialized = sectionName || cleanSec;
  if (!serialized.includes("[")) {
    const parts: string[] = [];
    if (faculty && faculty.trim()) parts.push(faculty.trim());
    if (parts.length > 0) {
      serialized = `${cleanCourse} [${parts.join(", ")}]`;
    }
  }

  const staffPart = faculty ? faculty.trim() : "";
  const desc = staffPart;
  const displayName = desc ? `${cleanSec} (${desc})` : cleanSec;

  return {
    key,
    course: cleanCourse,
    faculty: faculty?.trim(),
    semester: sem,
    displayName,
    serialized,
    semestersPresent,
    cohortType,
  };
}

export function computeMaximalCandidateBundles(
  pairs: PairOverlap[]
): { id: string; courseNames: string[]; notes?: string[] }[] {
  const adj = new Map<string, Set<string>>();
  const coursesSet = new Set<string>();

  for (const p of pairs) {
    if (p.schedulingFeasibility !== "feasible" || p.sharedCount > 0) continue;
    const cA = cleanOfferingDisplayName(p.courseA);
    const cB = cleanOfferingDisplayName(p.courseB);
    if (!cA || !cB || cA === cB) continue;

    coursesSet.add(cA);
    coursesSet.add(cB);

    if (!adj.has(cA)) adj.set(cA, new Set());
    if (!adj.has(cB)) adj.set(cB, new Set());
    adj.get(cA)!.add(cB);
    adj.get(cB)!.add(cA);
  }

  const cliques: string[][] = [];
  function bronKerbosch(R: Set<string>, P: Set<string>, X: Set<string>) {
    if (P.size === 0 && X.size === 0) {
      if (R.size >= 2) {
        cliques.push(Array.from(R).sort());
      }
      return;
    }
    const pivot = Array.from(P)[0] || Array.from(X)[0]!;
    const pivotNeighbors = adj.get(pivot) || new Set<string>();
    const candidates = Array.from(P).filter((v) => !pivotNeighbors.has(v));

    for (const v of candidates) {
      const vNeighbors = adj.get(v) || new Set<string>();
      const nextR = new Set(R);
      nextR.add(v);
      const nextP = new Set(Array.from(P).filter((u) => vNeighbors.has(u)));
      const nextX = new Set(Array.from(X).filter((u) => vNeighbors.has(u)));
      bronKerbosch(nextR, nextP, nextX);
      P.delete(v);
      X.add(v);
    }
  }

  bronKerbosch(new Set(), new Set(coursesSet), new Set());

  cliques.sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));

  return cliques.map((cNames, i) => ({
    id: String(i + 1),
    courseNames: cNames,
    notes: ["Candidate maximal clique (0 common students)"],
  }));
}

export type BundleSizeFilter = "all" | "4" | "3" | "2";

export interface SubBundle {
  id: string;
  size: number;
  courseNames: string[];
  isMaximal: boolean;
  notes?: string[];
}

export function matchesOffering(
  target: string,
  course: string,
  section?: string,
  name?: string,
  faculty?: string
): boolean {
  const cleanTarget = cleanOfferingDisplayName(target).toLowerCase();
  const baseTarget = cleanTarget.replace(/\s*\[.*?\]$/, "").trim();
  const bracketMatch = cleanTarget.match(/\[(.*?)\]$/);
  const bracketDesc = bracketMatch ? bracketMatch[1]!.trim().toLowerCase() : "";

  const cleanSec = cleanOfferingDisplayName(section || name || "").toLowerCase();
  const cleanCourse = cleanOfferingDisplayName(course).toLowerCase();
  const fac = (faculty || "").toLowerCase();

  // 1. Exact match on section/name or course
  if (cleanSec && cleanSec === cleanTarget) return true;
  if (cleanCourse === cleanTarget) return true;

  // 2. Base course match
  if (cleanCourse === baseTarget) {
    if (!bracketDesc) {
      // No bracket restriction in target: any section of this course matches
      return true;
    }
    // Target has a bracket descriptor (e.g. "b3 dr. p. velvizhy" or "dr. selvamani")
    if (cleanSec.includes(bracketDesc)) return true;
    if (fac && (bracketDesc.includes(fac) || fac.includes(bracketDesc))) return true;

    // Check individual tokens (e.g. section "B3" or faculty name token)
    const tokens = bracketDesc.split(/[\s,]+/).filter((t) => t.length > 1);
    if (tokens.length > 0 && tokens.every((t) => cleanSec.includes(t) || fac.includes(t))) {
      return true;
    }
  }

  return false;
}

export function findOptimalSectionClique(
  courseNames: string[],
  pairsList: PairOverlap[],
  pairsByKey: Map<string, PairOverlap>
): PairOverlap[] {
  interface SectionOffering {
    course: string;
    section: string;
    sem?: number | undefined;
    faculty?: string | undefined;
    enrollment?: number | undefined;
    key: string;
  }

  const candidatesPerTarget: SectionOffering[][] = courseNames.map((target) => {
    const offeringsMap = new Map<string, SectionOffering>();

    for (const p of pairsList) {
      if (matchesOffering(target, p.courseA, p.sectionA, p.nameA, p.facultyA)) {
        const keyA = getOfferingKey(p.sectionA || p.nameA || p.courseA, p.courseA, p.semA, p.facultyA);
        if (!offeringsMap.has(keyA)) {
          offeringsMap.set(keyA, {
            course: p.courseA,
            section: p.sectionA || p.nameA || p.courseA,
            sem: p.semA,
            faculty: p.facultyA,
            enrollment: p.enrollmentA,
            key: keyA,
          });
        }
      }
      if (matchesOffering(target, p.courseB, p.sectionB, p.nameB, p.facultyB)) {
        const keyB = getOfferingKey(p.sectionB || p.nameB || p.courseB, p.courseB, p.semB, p.facultyB);
        if (!offeringsMap.has(keyB)) {
          offeringsMap.set(keyB, {
            course: p.courseB,
            section: p.sectionB || p.nameB || p.courseB,
            sem: p.semB,
            faculty: p.facultyB,
            enrollment: p.enrollmentB,
            key: keyB,
          });
        }
      }
    }

    return Array.from(offeringsMap.values());
  });

  // Fallback for any target that found no matching offerings
  for (let i = 0; i < courseNames.length; i++) {
    if (candidatesPerTarget[i]!.length === 0) {
      const baseTarget = cleanOfferingDisplayName(courseNames[i]!).replace(/\s*\[.*?\]$/, "").trim().toLowerCase();
      const offeringsMap = new Map<string, SectionOffering>();
      for (const p of pairsList) {
        if (cleanOfferingDisplayName(p.courseA).toLowerCase() === baseTarget) {
          const keyA = getOfferingKey(p.sectionA || p.nameA || p.courseA, p.courseA, p.semA, p.facultyA);
          if (!offeringsMap.has(keyA)) {
            offeringsMap.set(keyA, {
              course: p.courseA,
              section: p.sectionA || p.nameA || p.courseA,
              sem: p.semA,
              faculty: p.facultyA,
              enrollment: p.enrollmentA,
              key: keyA,
            });
          }
        }
        if (cleanOfferingDisplayName(p.courseB).toLowerCase() === baseTarget) {
          const keyB = getOfferingKey(p.sectionB || p.nameB || p.courseB, p.courseB, p.semB, p.facultyB);
          if (!offeringsMap.has(keyB)) {
            offeringsMap.set(keyB, {
              course: p.courseB,
              section: p.sectionB || p.nameB || p.courseB,
              sem: p.semB,
              faculty: p.facultyB,
              enrollment: p.enrollmentB,
              key: keyB,
            });
          }
        }
      }
      candidatesPerTarget[i] = Array.from(offeringsMap.values());
    }
  }

  // Search for tuples with distinct faculty (no faculty collisions)
  function searchTuples(
    idx: number,
    current: SectionOffering[]
  ): SectionOffering[][] {
    if (idx === candidatesPerTarget.length) return [current];
    const res: SectionOffering[][] = [];
    for (const sec of candidatesPerTarget[idx] || []) {
      const facSec = sec.faculty?.trim().toLowerCase();
      let facClash = false;
      for (const prev of current) {
        const facPrev = prev.faculty?.trim().toLowerCase();
        if (facSec && facPrev && facSec === facPrev) {
          facClash = true;
          break;
        }
      }
      if (!facClash) {
        res.push(...searchTuples(idx + 1, [...current, sec]));
      }
    }
    return res;
  }

  const tuples = searchTuples(0, []);
  if (tuples.length === 0) {
    const baseNorm = (s: string) => cleanOfferingDisplayName(s).replace(/\s*\[.*?\]$/, "").trim().toLowerCase();
    const baseNormSet = new Set(courseNames.map(baseNorm));
    return pairsList.filter((p) => {
      const cA = baseNorm(p.courseA);
      const cB = baseNorm(p.courseB);
      return baseNormSet.has(cA) && baseNormSet.has(cB);
    });
  }

  // Score each tuple:
  // 1. Same-semester cohort bonus (+1000 per section in dominant semester)
  // 2. Minimum shared student conflict count
  let bestTuple = tuples[0]!;
  let bestScore = -Infinity;

  for (const t of tuples) {
    const sems = t.map((s) => s.sem).filter((s): s is number => s !== undefined && s > 0);
    const semCounts = new Map<number, number>();
    for (const s of sems) semCounts.set(s, (semCounts.get(s) || 0) + 1);
    const maxSemCount = Math.max(0, ...Array.from(semCounts.values()));

    let totalShared = 0;
    for (let i = 0; i < t.length; i++) {
      for (let j = i + 1; j < t.length; j++) {
        const k = t[i]!.key < t[j]!.key ? `${t[i]!.key}:::${t[j]!.key}` : `${t[j]!.key}:::${t[i]!.key}`;
        const p = pairsByKey.get(k);
        if (p) totalShared += p.sharedCount;
      }
    }

    const score = maxSemCount * 1000 - totalShared;
    if (score > bestScore) {
      bestScore = score;
      bestTuple = t;
    }
  }

  const resultPairs: PairOverlap[] = [];
  for (let i = 0; i < bestTuple.length; i++) {
    for (let j = i + 1; j < bestTuple.length; j++) {
      const k =
        bestTuple[i]!.key < bestTuple[j]!.key
          ? `${bestTuple[i]!.key}:::${bestTuple[j]!.key}`
          : `${bestTuple[j]!.key}:::${bestTuple[i]!.key}`;
      let p = pairsByKey.get(k);
      if (!p) {
        // Fallback: search pairsList by offerings
        p = pairsList.find((cand) => {
          const kCand = getCanonicalKey(cand);
          if (kCand === k) return true;
          const matchA_i = matchesOffering(bestTuple[i]!.section, cand.courseA, cand.sectionA, cand.nameA, cand.facultyA);
          const matchB_j = matchesOffering(bestTuple[j]!.section, cand.courseB, cand.sectionB, cand.nameB, cand.facultyB);
          if (matchA_i && matchB_j) return true;
          const matchA_j = matchesOffering(bestTuple[j]!.section, cand.courseA, cand.sectionA, cand.nameA, cand.facultyA);
          const matchB_i = matchesOffering(bestTuple[i]!.section, cand.courseB, cand.sectionB, cand.nameB, cand.facultyB);
          return matchA_j && matchB_i;
        });
      }
      if (p) resultPairs.push(p);
    }
  }
  return resultPairs;
}

export function computeSubBundles(
  maximalCliques: { id: string; courseNames: string[]; status?: string; notes?: string[] }[],
  pairs: PairOverlap[]
): {
  bundles4: SubBundle[];
  bundles3: SubBundle[];
  bundles2: SubBundle[];
} {
  const norm = (s: string) => cleanOfferingDisplayName(s);

  // Filter out any approved bundles that may be passed in
  const validCliques = maximalCliques.filter((c: any) => c.status !== "approved");

  // 1. Size 4 bundles
  const map4 = new Map<string, SubBundle>();
  for (const c of validCliques) {
    const cleanCourses = Array.from(new Set(c.courseNames.map(norm)));
    if (cleanCourses.length === 4) {
      const sorted = [...cleanCourses].sort();
      const key = sorted.join(":::");
      if (!map4.has(key)) {
        map4.set(key, {
          id: `4-${map4.size + 1}`,
          size: 4,
          courseNames: sorted,
          isMaximal: true,
          notes: ["Maximal 4-course clique (0 common students)"],
        });
      }
    } else if (cleanCourses.length > 4) {
      for (let i = 0; i < cleanCourses.length; i++) {
        for (let j = i + 1; j < cleanCourses.length; j++) {
          for (let k = j + 1; k < cleanCourses.length; k++) {
            for (let l = k + 1; l < cleanCourses.length; l++) {
              const quad = [cleanCourses[i]!, cleanCourses[j]!, cleanCourses[k]!, cleanCourses[l]!].sort();
              const key = quad.join(":::");
              if (!map4.has(key)) {
                map4.set(key, {
                  id: `4-${map4.size + 1}`,
                  size: 4,
                  courseNames: quad,
                  isMaximal: false,
                  notes: [`Sub-bundle from ${cleanCourses.length}-course clique`],
                });
              }
            }
          }
        }
      }
    }
  }

  // 2. Size 3 sub-bundles:
  // (a) Maximal cliques of size 3
  // (b) All 3-combinations from maximal cliques of size >= 4
  const map3 = new Map<string, SubBundle>();
  for (const c of validCliques) {
    const cleanCourses = Array.from(new Set(c.courseNames.map(norm)));
    if (cleanCourses.length === 3) {
      const sorted = [...cleanCourses].sort();
      const key = sorted.join(":::");
      if (!map3.has(key)) {
        map3.set(key, {
          id: `3-${map3.size + 1}`,
          size: 3,
          courseNames: sorted,
          isMaximal: true,
          notes: ["Maximal 3-course clique (0 common students)"],
        });
      }
    } else if (cleanCourses.length > 3) {
      for (let i = 0; i < cleanCourses.length; i++) {
        for (let j = i + 1; j < cleanCourses.length; j++) {
          for (let k = j + 1; k < cleanCourses.length; k++) {
            const triplet = [cleanCourses[i]!, cleanCourses[j]!, cleanCourses[k]!].sort();
            const key = triplet.join(":::");
            if (!map3.has(key)) {
              map3.set(key, {
                id: `3-${map3.size + 1}`,
                size: 3,
                courseNames: triplet,
                isMaximal: false,
                notes: [`Sub-bundle from ${cleanCourses.length}-course clique`],
              });
            }
          }
        }
      }
    }
  }

  // 3. Size 2 sub-bundles (all feasible pairs with 0 student conflict)
  const map2 = new Map<string, SubBundle>();
  for (const p of pairs) {
    if (p.schedulingFeasibility !== "feasible" || p.sharedCount > 0) continue;
    const cA = norm(p.courseA);
    const cB = norm(p.courseB);
    if (!cA || !cB || cA === cB) continue;
    const pair = [cA, cB].sort();
    const key = pair.join(":::");
    if (!map2.has(key)) {
      map2.set(key, {
        id: `2-${map2.size + 1}`,
        size: 2,
        courseNames: pair,
        isMaximal: false,
        notes: ["2-course pair (0 common students)"],
      });
    }
  }

  const sortedBundles3 = Array.from(map3.values()).sort((a, b) => {
    if (a.isMaximal !== b.isMaximal) return a.isMaximal ? -1 : 1;
    return a.courseNames.join().localeCompare(b.courseNames.join());
  });

  return {
    bundles4: Array.from(map4.values()),
    bundles3: sortedBundles3,
    bundles2: Array.from(map2.values()),
  };
}

export function isBundleActiveInGroup(
  courseNames: string[],
  group: BundleGroup
): boolean {
  const baseNorm = (s: string) => cleanOfferingDisplayName(s).replace(/\s*\[.*?\]$/, "").trim().toLowerCase();
  const groupBaseCourses = new Set(Array.from(group.courses).map(baseNorm));
  const groupSections = new Set(Array.from(group.sections).map((s) => cleanOfferingDisplayName(s).trim().toLowerCase()));

  return courseNames.every((c) => {
    const cNorm = cleanOfferingDisplayName(c).trim().toLowerCase();
    const cBase = baseNorm(c);
    if (c.includes("[")) {
      return (
        groupSections.has(cNorm) ||
        (!Array.from(group.sections).some((s) => s.includes("[")) && groupBaseCourses.has(cBase))
      );
    }
    return groupBaseCourses.has(cBase);
  });
}

export function ElectivesPage() {
  const queryClient = useQueryClient();
  const activeWsRes = useQuery(activeWorkspaceQuery);
  const activeWs = activeWsRes.data?.status === "success" ? activeWsRes.data.data : null;
  const analysis = useQuery({
    ...electivesQuery,
    enabled: Boolean(activeWs?.id),
  });
  const bundlesRes = useQuery({
    ...bundlesQuery,
    enabled: Boolean(activeWs?.id),
  });
  const approvedBundles = useMemo(() => {
    if (bundlesRes.data?.status === "success" && Array.isArray(bundlesRes.data.data)) {
      return bundlesRes.data.data.filter((b: any) => b.status === "approved");
    }
    return [];
  }, [bundlesRes.data]);

  const hasHydratedRef = useRef(false);
  const stagedFiles = activeWs?.sourceFiles?.electiveFiles ?? [];

  const [search, setSearch] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [isRescheduling, setIsRescheduling] = useState(false);
  const [rescheduleResult, setRescheduleResult] = useState<{ status: "success" | "failed"; message?: string } | null>(null);

  // File management & In-Place Analysis state
  const [isUploading, setIsUploading] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzerError, setAnalyzerError] = useState<string | null>(null);
  const [fileToRemove, setFileToRemove] = useState<string | null>(null);
  const [replaceTargetFile, setReplaceTargetFile] = useState<string | null>(null);
  const [showAddDropZone, setShowAddDropZone] = useState(false);
  const [showManageFiles, setShowManageFiles] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);

  const isDemo = analysis.data?.status === "success" && analysis.data.source === "demo";
  const pairsList = useMemo(() => (analysis.data?.status === "success" ? analysis.data.data.pairs : []), [analysis.data]);

  // Determine actual lifecycle state
  const isMissingData = useMemo(() => {
    if (pairsList.length > 0) return false;
    if (!activeWs) {
      if (analysis.data?.status === "failed") return true;
      return false;
    }
    if (stagedFiles.length === 0) return true;
    if (activeWs.electiveAnalyzed === false) return true;
    if (analysis.data?.status === "failed") {
      const msg = (analysis.data.message || "").toLowerCase();
      if (
        msg.includes("course_enrollments.json") ||
        msg.includes("run the elective analyzer first") ||
        msg.includes("could not load") ||
        msg.includes("not found")
      ) {
        return true;
      }
    }
    return false;
  }, [activeWs, stagedFiles, analysis.data, pairsList.length]);

  const isGenuineError = useMemo(() => {
    if (pairsList.length > 0) return false;
    if (isMissingData) return false;
    if (analyzerError) return true;
    if (analysis.data?.status === "failed") return true;
    if (analysis.isError) return true;
    return false;
  }, [isMissingData, analyzerError, analysis.data, analysis.isError, pairsList.length]);

  const isAnalyzed = (Boolean(activeWs?.electiveAnalyzed) || pairsList.length > 0) && analysis.data?.status === "success";
  const isZeroResults = isAnalyzed && pairsList.length === 0;

  // File handling actions
  const handleFilesSelected = async (files: File[]) => {
    if (!activeWs || files.length === 0) return;
    setIsUploading(true);
    try {
      let uploadedCount = 0;
      for (const file of files) {
        const bytes = await readFileBytes(file);
        const sourcePath = (file as any).sourcePath;
        const res = await scheduler.uploadWorkspaceFile({
          workspaceId: activeWs.id,
          role: "elective",
          fileName: file.name,
          bytes,
          sourcePath,
        });
        if (res.status === "success") {
          uploadedCount++;
        }
      }
      queryClient.invalidateQueries({ queryKey: activeWorkspaceQuery.queryKey });
      queryClient.invalidateQueries({ queryKey: workspacesQuery.queryKey });
      setShowAddDropZone(false);
      toast.success("Elective Documents Staged", {
        description: `Staged ${uploadedCount} file(s) for "${activeWs.name}". Click "Run Elective Analyzer" to analyze them.`,
      });
    } catch (err: unknown) {
      toast.error("Upload Failed", { description: String(err) });
    } finally {
      setIsUploading(false);
    }
  };

  const handleRemoveFileConfirmed = async () => {
    if (!activeWs || !fileToRemove) return;
    try {
      const res = await scheduler.removeWorkspaceFile({
        workspaceId: activeWs.id,
        role: "elective",
        fileName: fileToRemove,
      });
      if (res.status === "success") {
        toast.success("File Removed", {
          description: `"${fileToRemove}" was removed. Results derived from it are marked stale.`,
        });
        queryClient.invalidateQueries({ queryKey: activeWorkspaceQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: workspacesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: electivesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: bundlesQuery.queryKey });
        setFileToRemove(null);
      } else {
        toast.error("Failed to Remove File", { description: res.message });
      }
    } catch (err: unknown) {
      toast.error("Failed to Remove File", { description: String(err) });
    }
  };

  const handleReplaceFile = async (newFile: File) => {
    if (!activeWs || !replaceTargetFile) return;
    setIsUploading(true);
    try {
      const bytes = await readFileBytes(newFile);
      const sourcePath = (newFile as any).sourcePath;
      const res = await scheduler.uploadWorkspaceFile({
        workspaceId: activeWs.id,
        role: "elective",
        fileName: newFile.name,
        bytes,
        sourcePath,
      });
      if (res.status === "success") {
        if (newFile.name !== replaceTargetFile) {
          await scheduler.removeWorkspaceFile({
            workspaceId: activeWs.id,
            role: "elective",
            fileName: replaceTargetFile,
          });
        }
        queryClient.invalidateQueries({ queryKey: activeWorkspaceQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: workspacesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: electivesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: bundlesQuery.queryKey });
        toast.success("File Replaced", {
          description: `Replaced "${replaceTargetFile}" with "${newFile.name}". Please re-run the analyzer.`,
        });
        setReplaceTargetFile(null);
      }
    } catch (err: unknown) {
      toast.error("Replacement Failed", { description: String(err) });
    } finally {
      setIsUploading(false);
    }
  };

  const handleRunAnalyzer = async () => {
    if (!activeWs || isAnalyzing) return;
    setIsAnalyzing(true);
    setAnalyzerError(null);
    try {
      const res = await scheduler.analyzeWorkspaceElectives({ workspaceId: activeWs.id });
      if (res.status === "success") {
        toast.success("Elective Analysis Complete", {
          description: `Discovered ${res.data.courses} course(s), ${res.data.safePairs} feasible pair(s), and ${res.data.candidateBundles} candidate bundle(s).`,
        });
        queryClient.invalidateQueries({ queryKey: electivesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: bundlesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: activeWorkspaceQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: workspacesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: reportsQuery.queryKey });
      } else {
        setAnalyzerError(res.message || "Elective analysis failed. Check workbook format.");
        toast.error("Analysis Failed", { description: res.message });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setAnalyzerError(msg);
      toast.error("Analysis Error", { description: msg });
    } finally {
      setIsAnalyzing(false);
    }
  };

  // Map of all pairs by canonical key
  const pairsByKey = useMemo(() => {
    const map = new Map<string, PairOverlap>();
    for (const p of pairsList) {
      map.set(getCanonicalKey(p), p);
    }
    return map;
  }, [pairsList]);

  // Persistent approved bundle pair keys (pairs already preserved/scheduled in active timetable)
  const approvedPairKeys = useMemo(() => {
    const set = new Set<string>();
    for (const bundle of approvedBundles) {
      const rawCourses = bundle.courseNames || bundle.courseIds || [];
      if (!Array.isArray(rawCourses) || rawCourses.length < 2) continue;

      for (const p of pairsList) {
        const mA = isOfferingInBundle(rawCourses, p.sectionA, p.nameA, p.courseA, p.facultyA);
        const mB = isOfferingInBundle(rawCourses, p.sectionB, p.nameB, p.courseB, p.facultyB);
        if (mA && mB) {
          set.add(getCanonicalKey(p));
        }
      }
    }
    return set;
  }, [approvedBundles, pairsList]);

  // Breakdown of all pairs into genuine slot-saving candidates vs excluded categories
  const diagnosticsSummary = useMemo(() => {
    let differentSchedulingGroup = 0;
    let zeroSavings = 0;
    let studentConflict = 0;
    let facultyCollision = 0;
    let mixedCohortIndivisible = 0;
    let insufficientRooms = 0;
    let otherExcluded = 0;

    const excludedPairs: PairOverlap[] = [];

    pairsList.forEach((p) => {
      const k = getCanonicalKey(p);
      const isPreserved = approvedPairKeys.has(k);
      const isEligible = isPreserved || (p.slotSavingEligible !== undefined
        ? Boolean(p.slotSavingEligible && (p.slotsSaved ?? 0) > 0)
        : Boolean(p.schedulingGroupCompatible !== false && p.schedulingFeasibility === "feasible" && (p.slotsSaved ?? 1) > 0));

      if (!isEligible) {
        excludedPairs.push(p);
        const reason = p.exclusionReason || (
          p.schedulingGroupCompatible === false ? "DIFFERENT_SCHEDULING_GROUP" :
          p.schedulingFeasibility === "student_conflict" ? "STUDENT_CONFLICT" :
          p.schedulingFeasibility === "faculty_collision" ? "FACULTY_COLLISION" :
          "OTHER"
        );

        if (reason === "DIFFERENT_SCHEDULING_GROUP") differentSchedulingGroup++;
        else if (reason === "ZERO_INCREMENTAL_SLOT_SAVINGS") zeroSavings++;
        else if (reason === "STUDENT_CONFLICT") studentConflict++;
        else if (reason === "FACULTY_COLLISION") facultyCollision++;
        else if (reason === "MIXED_COHORT_INDIVISIBLE") mixedCohortIndivisible++;
        else if (reason === "INSUFFICIENT_ROOMS") insufficientRooms++;
        else otherExcluded++;
      }
    });

    return {
      totalEvaluated: pairsList.length,
      eligibleCount: pairsList.length - excludedPairs.length,
      totalExcluded: excludedPairs.length,
      differentSchedulingGroup,
      zeroSavings,
      studentConflict,
      facultyCollision,
      mixedCohortIndivisible,
      insufficientRooms,
      otherExcluded,
      excludedPairs,
    };
  }, [pairsList, approvedPairKeys]);

  // Auto-hydrate selectedKeys from persistent approvedBundles on initial load / navigation return
  useEffect(() => {
    if (hasHydratedRef.current) return;
    if (approvedBundles.length === 0 || pairsList.length === 0) return;

    if (approvedPairKeys.size > 0) {
      setSelectedKeys(new Set(approvedPairKeys));
      hasHydratedRef.current = true;
    }
  }, [approvedBundles, pairsList, approvedPairKeys]);

  useEffect(() => {
    hasHydratedRef.current = false;
  }, [activeWs?.id]);

  // Selected pairs
  const selectedPairs = useMemo(() => {
    const res: PairOverlap[] = [];
    for (const key of selectedKeys) {
      const p = pairsByKey.get(key);
      if (p) res.push(p);
    }
    return res;
  }, [selectedKeys, pairsByKey]);

  // Construct concurrent bundle groups from selected pairs (enforces complete clique for same-slot groups)
  const bundleGroups = useMemo(() => {
    const groups: BundleGroup[] = [];
    if (selectedPairs.length === 0) return groups;

    // Step 1: Map all unique offerings and their selected pair edges
    const offeringsMap = new Map<string, BundleOffering>();
    const pairMap = new Map<string, PairOverlap>();
    const adj = new Map<string, Set<string>>();

    for (const p of selectedPairs) {
      const offA = getOfferingKey(p.sectionA || p.nameA || p.courseA, p.courseA, p.semA, p.facultyA);
      const offB = getOfferingKey(p.sectionB || p.nameB || p.courseB, p.courseB, p.semB, p.facultyB);
      const pKey = getCanonicalKey(p);

      if (!offeringsMap.has(offA)) {
        offeringsMap.set(offA, makeBundleOffering(p.courseA, p.sectionA || p.nameA, p.semA, p.facultyA, p.semestersPresentA, p.cohortTypeA));
      }
      if (!offeringsMap.has(offB)) {
        offeringsMap.set(offB, makeBundleOffering(p.courseB, p.sectionB || p.nameB, p.semB, p.facultyB, p.semestersPresentB, p.cohortTypeB));
      }

      pairMap.set(pKey, p);
      if (!adj.has(offA)) adj.set(offA, new Set());
      if (!adj.has(offB)) adj.set(offB, new Set());
      adj.get(offA)!.add(offB);
      adj.get(offB)!.add(offA);
    }

    // Step 2: Find connected components of offerings
    const visited = new Set<string>();
    const components: string[][] = [];

    for (const off of offeringsMap.keys()) {
      if (visited.has(off)) continue;
      const comp: string[] = [];
      const queue = [off];
      visited.add(off);

      while (queue.length > 0) {
        const curr = queue.shift()!;
        comp.push(curr);
        const neighbors = adj.get(curr) || new Set();
        for (const n of neighbors) {
          if (!visited.has(n)) {
            visited.add(n);
            queue.push(n);
          }
        }
      }
      components.push(comp);
    }

    // Step 3: For each component, verify clique integrity
    for (const comp of components) {
      if (comp.length < 2) continue;

      // Check if comp is a valid same-slot bundle: all pairs must be mutually feasible
      const compPairs: string[] = [];
      let isCompleteClique = true;

      for (let i = 0; i < comp.length; ++i) {
        for (let j = i + 1; j < comp.length; ++j) {
          const oA = comp[i]!;
          const oB = comp[j]!;
          const crossKey = oA < oB ? `${oA}:::${oB}` : `${oB}:::${oA}`;
          if (pairMap.has(crossKey)) {
            compPairs.push(crossKey);
          }
          const crossPair = pairsByKey.get(crossKey);
          const isFeasibleEdge = pairMap.has(crossKey) || (crossPair && crossPair.schedulingFeasibility === "feasible");
          if (!isFeasibleEdge) {
            isCompleteClique = false;
          }
        }
      }

      let bundleOfferings = comp;
      let bundlePairKeys = compPairs;

      if (!isCompleteClique) {
        // If not a complete clique, find the largest subset in comp where all pairs are mutually feasible
        let maxClique: string[] = [];
        const n = comp.length;
        const totalSubsets = 1 << n;
        for (let mask = totalSubsets - 1; mask >= 1; --mask) {
          const subset: string[] = [];
          for (let bit = 0; bit < n; ++bit) {
            if ((mask & (1 << bit)) !== 0) subset.push(comp[bit]!);
          }
          if (subset.length <= maxClique.length) continue;

          let isClique = true;
          for (let i = 0; i < subset.length; ++i) {
            for (let j = i + 1; j < subset.length; ++j) {
              const oA = subset[i]!;
              const oB = subset[j]!;
              const crossKey = oA < oB ? `${oA}:::${oB}` : `${oB}:::${oA}`;
              const crossPair = pairsByKey.get(crossKey);
              const isFeasibleEdge = pairMap.has(crossKey) || (crossPair && crossPair.schedulingFeasibility === "feasible");
              if (!isFeasibleEdge) {
                isClique = false;
                break;
              }
            }
            if (!isClique) break;
          }
          if (isClique && subset.length > maxClique.length) {
            maxClique = subset;
          }
        }

        if (maxClique.length >= 2) {
          bundleOfferings = maxClique;
          bundlePairKeys = [];
          for (let i = 0; i < maxClique.length; ++i) {
            for (let j = i + 1; j < maxClique.length; ++j) {
              const oA = maxClique[i]!;
              const oB = maxClique[j]!;
              const crossKey = oA < oB ? `${oA}:::${oB}` : `${oB}:::${oA}`;
              if (pairMap.has(crossKey)) bundlePairKeys.push(crossKey);
            }
          }
        } else {
          continue; // No valid clique of size >= 2
        }
      }

      const semSavings = new Map<number, { baseline: number; bundled: number; saved: number }>();
      const allSems = new Set<number>();
      for (const k of bundleOfferings) {
        const off = offeringsMap.get(k)!;
        const sems = off.semestersPresent && off.semestersPresent.length > 0 ? off.semestersPresent : (off.semester ? [off.semester] : []);
        for (const s of sems) allSems.add(s);
      }
      for (const s of allSems) {
        const countInSem = bundleOfferings.filter((k) => {
          const off = offeringsMap.get(k)!;
          const sems = off.semestersPresent && off.semestersPresent.length > 0 ? off.semestersPresent : (off.semester ? [off.semester] : []);
          return sems.includes(s);
        }).length;
        if (countInSem > 0) {
          semSavings.set(s, {
            baseline: countInSem,
            bundled: 1,
            saved: Math.max(0, countInSem - 1),
          });
        }
      }

      const newGroup: BundleGroup = {
        offeringKeys: new Set(bundleOfferings),
        offerings: new Map(bundleOfferings.map((k) => [k, offeringsMap.get(k)!])),
        sections: new Set(bundleOfferings.map((k) => offeringsMap.get(k)!.serialized)),
        courses: new Set(bundleOfferings.map((k) => offeringsMap.get(k)!.course)),
        faculty: new Set(
          bundleOfferings
            .map((k) => offeringsMap.get(k)!.faculty?.trim().toLowerCase())
            .filter(Boolean) as string[]
        ),
        pairKeys: new Set(bundlePairKeys),
        semesterSavings: semSavings,
        totalSaved: Math.max(0, bundleOfferings.length - 1),
      };

      groups.push(newGroup);
    }

    return groups;
  }, [selectedPairs, pairsByKey]);

  // Check locking status for unselected pairs against active selection
  const pairLockStatus = useMemo(() => {
    const statusMap = new Map<string, { isLockedDueToSelection: boolean; isInfeasible: boolean; reason?: string; shortReason?: string }>();

    for (const p of pairsList) {
      const k = getCanonicalKey(p);
      if (selectedKeys.has(k)) {
        statusMap.set(k, { isLockedDueToSelection: false, isInfeasible: false });
        continue;
      }

      if (p.schedulingFeasibility !== "feasible") {
        const fullReason =
          p.schedulingFeasibility === "same_course"
            ? "Sections of the same course cannot be bundled together."
            : p.schedulingFeasibility === "faculty_collision"
            ? `Faculty collision: ${p.facultyA || "assigned instructor"} teaches both sections.`
            : p.schedulingFeasibility === "student_conflict"
            ? `Student conflict: ${p.sharedCount} shared students enrolled.`
            : "Infeasible for same-slot scheduling.";
        const shortReason =
          p.schedulingFeasibility === "same_course"
            ? "Same course sections"
            : p.schedulingFeasibility === "faculty_collision"
            ? "Faculty collision"
            : p.schedulingFeasibility === "student_conflict"
            ? `${p.sharedCount} shared students`
            : "Infeasible";
        statusMap.set(k, {
          isLockedDueToSelection: false,
          isInfeasible: true,
          reason: fullReason,
          shortReason,
        });
        continue;
      }

      const offA = getOfferingKey(p.sectionA || p.nameA || p.courseA, p.courseA, p.semA, p.facultyA);
      const offB = getOfferingKey(p.sectionB || p.nameB || p.courseB, p.courseB, p.semB, p.facultyB);
      const courseA = p.courseA;
      const courseB = p.courseB;
      const facA = p.facultyA?.trim().toLowerCase();
      const facB = p.facultyB?.trim().toLowerCase();

      // Find which active bundle slots contain either offering
      const gA = bundleGroups.find((g) => g.offeringKeys.has(offA));
      const gB = bundleGroups.find((g) => g.offeringKeys.has(offB));

      let locked = false;
      let lockReason = "";
      let lockShortReason = "";

      // 1. Cross-slot offering duplication check:
      // An individual offering cannot be scheduled in multiple different slots.
      for (let gi = 0; gi < bundleGroups.length; ++gi) {
        const grp = bundleGroups[gi]!;
        if (grp === gA || grp === gB) continue;

        if (grp.offeringKeys.has(offA)) {
          locked = true;
          lockShortReason = `Conflicts with active bundle (Slot #${gi + 1})`;
          lockReason = `Conflicts with active bundle (Slot #${gi + 1}): Offering '${cleanOfferingDisplayName(p.sectionA || p.nameA)}' is already scheduled in Slot #${gi + 1}.`;
          break;
        }
        if (grp.offeringKeys.has(offB)) {
          locked = true;
          lockShortReason = `Conflicts with active bundle (Slot #${gi + 1})`;
          lockReason = `Conflicts with active bundle (Slot #${gi + 1}): Offering '${cleanOfferingDisplayName(p.sectionB || p.nameB)}' is already scheduled in Slot #${gi + 1}.`;
          break;
        }
      }

      if (!locked) {
        if (gA && gB && gA === gB) {
          // Both are already in the same concurrent slot bundle
        } else if (gA && gB && gA !== gB) {
          // Selecting this pair would merge slot bundles gA and gB into a single slot
          const slotA = bundleGroups.indexOf(gA) + 1;
          const slotB = bundleGroups.indexOf(gB) + 1;

          // Check for faculty collision between the two slots
          for (const f of gA.faculty) {
            if (gB.faculty.has(f)) {
              locked = true;
              lockShortReason = `Conflicts with active bundles: Cannot merge Slot #${slotA} & #${slotB} (faculty clash)`;
              lockReason = `Conflicts with active bundles: Cannot merge Slot #${slotA} and Slot #${slotB} (faculty clash across slots).`;
              break;
            }
          }

          // Check pairwise clique compatibility for all offerings between gA and gB
          if (!locked) {
            for (const oA of gA.offeringKeys) {
              for (const oB of gB.offeringKeys) {
                const crossKey = oA < oB ? `${oA}:::${oB}` : `${oB}:::${oA}`;
                const crossPair = pairsByKey.get(crossKey);
                if (!crossPair || crossPair.schedulingFeasibility !== "feasible") {
                  locked = true;
                  const clashReason = crossPair?.schedulingFeasibility === "faculty_collision"
                    ? "faculty clash"
                    : crossPair?.schedulingFeasibility === "student_conflict"
                    ? "student conflict"
                    : "incompatible";
                  lockShortReason = `Conflicts with active bundles: Cannot merge Slot #${slotA} & #${slotB} (${clashReason})`;
                  lockReason = `Conflicts with active bundles: Cannot merge Slot #${slotA} and Slot #${slotB} (${clashReason} between offerings).`;
                  break;
                }
              }
              if (locked) break;
            }
          }
        } else if (gA && !gB) {
          // Adding offB to existing slot bundle gA
          const slotA = bundleGroups.indexOf(gA) + 1;
          if (facB && gA.faculty.has(facB)) {
            locked = true;
            lockShortReason = `Conflicts with active bundle (Slot #${slotA}: faculty clash)`;
            lockReason = `Conflicts with active bundle (Slot #${slotA}): faculty member (${p.facultyB}) already teaching in this slot.`;
          } else {
            for (const existingOff of gA.offeringKeys) {
              const crossKey = offB < existingOff ? `${offB}:::${existingOff}` : `${existingOff}:::${offB}`;
              const crossPair = pairsByKey.get(crossKey);
              if (!crossPair || crossPair.schedulingFeasibility !== "feasible") {
                locked = true;
                const clashReason = crossPair?.schedulingFeasibility === "faculty_collision"
                  ? "faculty clash"
                  : crossPair?.schedulingFeasibility === "student_conflict"
                  ? "student conflict"
                  : "incompatible";
                lockShortReason = `Conflicts with active bundle (Slot #${slotA}: ${clashReason})`;
                lockReason = `Conflicts with active bundle (Slot #${slotA}): incompatible with ${cleanOfferingDisplayName(existingOff)} in bundle (${clashReason}).`;
                break;
              }
            }
          }
        } else if (gB && !gA) {
          // Adding offA to existing slot bundle gB
          const slotB = bundleGroups.indexOf(gB) + 1;
          if (facA && gB.faculty.has(facA)) {
            locked = true;
            lockShortReason = `Conflicts with active bundle (Slot #${slotB}: faculty clash)`;
            lockReason = `Conflicts with active bundle (Slot #${slotB}): faculty member (${p.facultyA}) already teaching in this slot.`;
          } else {
            for (const existingOff of gB.offeringKeys) {
              const crossKey = offA < existingOff ? `${offA}:::${existingOff}` : `${existingOff}:::${offA}`;
              const crossPair = pairsByKey.get(crossKey);
              if (!crossPair || crossPair.schedulingFeasibility !== "feasible") {
                locked = true;
                const clashReason = crossPair?.schedulingFeasibility === "faculty_collision"
                  ? "faculty clash"
                  : crossPair?.schedulingFeasibility === "student_conflict"
                  ? "student conflict"
                  : "incompatible";
                lockShortReason = `Conflicts with active bundle (Slot #${slotB}: ${clashReason})`;
                lockReason = `Conflicts with active bundle (Slot #${slotB}): incompatible with ${cleanOfferingDisplayName(existingOff)} in bundle (${clashReason}).`;
                break;
              }
            }
          }
        }
      }

      statusMap.set(k, { isLockedDueToSelection: locked, isInfeasible: false, reason: lockReason, shortReason: lockShortReason });
    }

    return statusMap;
  }, [pairsList, selectedKeys, bundleGroups, pairsByKey]);

  // Candidate bundles: use backend discovered maximal cliques if present, else compute directly from pairsList
  const candidateBundles = useMemo(() => {
    if (bundlesRes.data?.status === "success" && bundlesRes.data.data.length > 0) {
      const candidates = bundlesRes.data.data.filter((b: any) => b.status === "candidate" || !b.status);
      if (candidates.length > 0) return candidates;
    }
    if (pairsList.length > 0) {
      return computeMaximalCandidateBundles(pairsList);
    }
    return [];
  }, [bundlesRes.data, pairsList]);

  // Lookup map of course names to course offering info (faculty, semester, enrollment)
  const courseInfoMap = useMemo(() => {
    const map = new Map<string, { faculty?: string | undefined; sem?: number | undefined; enrollment?: number | undefined }>();
    for (const p of pairsList) {
      const cA = cleanOfferingDisplayName(p.courseA).toLowerCase();
      const cB = cleanOfferingDisplayName(p.courseB).toLowerCase();
      if (!map.has(cA) && (p.facultyA || p.semA || p.enrollmentA)) {
        map.set(cA, { faculty: p.facultyA, sem: p.semA, enrollment: p.enrollmentA });
      }
      if (!map.has(cB) && (p.facultyB || p.semB || p.enrollmentB)) {
        map.set(cB, { faculty: p.facultyB, sem: p.semB, enrollment: p.enrollmentB });
      }
    }
    return map;
  }, [pairsList]);

  // Toggle selection for an entire multi-course bundle (selects/deselects all constituent pairs for distinct section clique)
  const toggleBundle = (courseNames: string[]) => {
    const bundlePairs = findOptimalSectionClique(courseNames, pairsList, pairsByKey);
    const bundlePairKeys = bundlePairs.map(getCanonicalKey);
    const baseNorm = (c: string) => cleanOfferingDisplayName(c).replace(/\s*\[.*?\]$/, "").trim().toLowerCase();
    const bBaseNorm = new Set(courseNames.map(baseNorm));

    // Find if any active bundle group in bundleGroups matches these courses
    const activeParentGroup = bundleGroups.find((g) => isBundleActiveInGroup(courseNames, g));

    const isExactMatch = Boolean(
      activeParentGroup && activeParentGroup.courses.size === courseNames.length
    );
    const isSubBundleOfActive = Boolean(
      activeParentGroup && activeParentGroup.courses.size > courseNames.length
    );

    // Case 1: Exact Match — Deselect this active bundle completely
    if (isExactMatch) {
      const next = new Set(selectedKeys);
      // Remove all pairs in this active bundle group
      for (const k of activeParentGroup!.pairKeys) {
        next.delete(k);
      }
      for (const k of bundlePairKeys) {
        next.delete(k);
      }
      setSelectedKeys(next);
      toast.info("Bundle Deselected", {
        description: `Deselected ${courseNames.length} courses from concurrent scheduling.`,
      });
      return;
    }

    // Case 2: Sub-bundle of an active larger bundle (e.g. user clicks 3-bundle while 4-bundle is active)
    // The user wants to switch / trim the active slot to this sub-bundle!
    if (isSubBundleOfActive) {
      const next = new Set(selectedKeys);
      // Remove all pairs from the active parent group that involve courses NOT in this sub-bundle
      for (const k of activeParentGroup!.pairKeys) {
        const pair = pairsByKey.get(k);
        if (pair) {
          const cA = baseNorm(pair.courseA);
          const cB = baseNorm(pair.courseB);
          if (!bBaseNorm.has(cA) || !bBaseNorm.has(cB)) {
            next.delete(k);
          }
        }
      }
      // Ensure all pairs of this sub-bundle are selected
      for (const k of bundlePairKeys) {
        next.add(k);
      }
      setSelectedKeys(next);
      toast.success("Sub-Bundle Selected", {
        description: `Trimmed Slot #${bundleGroups.indexOf(activeParentGroup!) + 1} to ${courseNames.length} courses (${bundlePairKeys.length} pairs).`,
      });
      return;
    }

    // Case 3: If all pairs are already selected, deselect them and any connected pairs in that slot
    const allSelected = bundlePairKeys.length > 0 && bundlePairKeys.every((k) => selectedKeys.has(k));
    if (allSelected) {
      const next = new Set(selectedKeys);
      for (const k of bundlePairKeys) {
        next.delete(k);
      }
      // Also remove any dangling pairs in selectedKeys that connect to any of these courses
      for (const k of Array.from(next)) {
        const pair = pairsByKey.get(k);
        if (pair) {
          const cA = baseNorm(pair.courseA);
          const cB = baseNorm(pair.courseB);
          if (bBaseNorm.has(cA) || bBaseNorm.has(cB)) {
            next.delete(k);
          }
        }
      }
      setSelectedKeys(next);
      toast.info("Bundle Deselected", {
        description: `Deselected ${courseNames.length} courses from concurrent scheduling.`,
      });
      return;
    }

    // Case 4: New bundle selection — check for lock conflicts
    for (const k of bundlePairKeys) {
      const lock = pairLockStatus.get(k);
      if (lock?.isLockedDueToSelection) {
        toast.error("Cannot select bundle", {
          description: lock.reason || "Conflicts with an already active slot bundle. Deselect the conflicting slot first.",
        });
        return;
      }
    }

    const next = new Set(selectedKeys);
    for (const k of bundlePairKeys) {
      next.add(k);
    }
    setSelectedKeys(next);
    toast.success("Bundle Selected", {
      description: `Selected all ${courseNames.length} courses for concurrent same-slot scheduling (${bundlePairKeys.length} pairs).`,
    });
  };

  // Toggle selection for pairwise offerings
  const togglePair = (p: PairOverlap) => {
    const k = getCanonicalKey(p);
    const lock = pairLockStatus.get(k);

    const offA = getOfferingKey(p.sectionA || p.nameA || p.courseA, p.courseA, p.semA, p.facultyA);
    const offB = getOfferingKey(p.sectionB || p.nameB || p.courseB, p.courseB, p.semB, p.facultyB);

    const gA = bundleGroups.find((g) => g.offeringKeys.has(offA));
    const gB = bundleGroups.find((g) => g.offeringKeys.has(offB));

    // Deselection: unchecking an already selected pair
    if (selectedKeys.has(k)) {
      const next = new Set(selectedKeys);
      const g = gA || gB;

      if (!g || g.offeringKeys.size <= 2) {
        // Standard 2-course pair: simply remove this pair
        next.delete(k);
      } else {
        // Multi-course bundle (> 2 offerings):
        // Removing this pair removes offB from the concurrent slot bundle g,
        // deleting all edges in g involving offB so the remaining members form a complete clique.
        const offToRemove = offB;
        for (const other of g.offeringKeys) {
          if (other !== offToRemove) {
            const crossKey = other < offToRemove ? `${other}:::${offToRemove}` : `${offToRemove}:::${other}`;
            next.delete(crossKey);
          }
        }
      }

      setSelectedKeys(next);
      return;
    }

    // Selection: verifying lock status
    if (lock?.isInfeasible || lock?.isLockedDueToSelection) {
      toast.error("Pair cannot be selected", { description: lock.reason });
      return;
    }

    const next = new Set(selectedKeys);

    if (gA && !gB) {
      // Extending existing slot bundle gA by adding offB:
      // Connect offB to all existing members in gA to maintain a complete concurrent clique
      for (const existingOff of gA.offeringKeys) {
        const crossKey = existingOff < offB ? `${existingOff}:::${offB}` : `${offB}:::${existingOff}`;
        next.add(crossKey);
      }
    } else if (gB && !gA) {
      // Extending existing slot bundle gB by adding offA:
      // Connect offA to all existing members in gB to maintain a complete concurrent clique
      for (const existingOff of gB.offeringKeys) {
        const crossKey = existingOff < offA ? `${existingOff}:::${offA}` : `${offA}:::${existingOff}`;
        next.add(crossKey);
      }
    } else if (gA && gB && gA !== gB) {
      // Merging two distinct active slot bundles into one concurrent slot
      for (const oA of gA.offeringKeys) {
        for (const oB of gB.offeringKeys) {
          const crossKey = oA < oB ? `${oA}:::${oB}` : `${oB}:::${oA}`;
          next.add(crossKey);
        }
      }
    } else {
      // Brand new slot bundle
      next.add(k);
    }

    setSelectedKeys(next);
  };

  const clearSelection = () => {
    setSelectedKeys(new Set());
  };

  // Reschedule handler
  const handleReschedule = async () => {
    if (isDemo) {
      toast.info("Reschedule disabled in Demo Mode", {
        description: "Launch the native desktop app with C++ solver to execute rescheduling.",
      });
      return;
    }

    if (selectedKeys.size === 0) {
      toast.info("Select at least one feasible pair to reschedule.");
      return;
    }

    setRescheduleResult(null);
    setIsRescheduling(true);

    try {
      const rawBundles: string[][] = bundleGroups.map((g) => Array.from(g.sections));

      // Pre-flight validation: check that no offering is scheduled in multiple slots
      const seenOfferings = new Map<string, number>();
      for (let gi = 0; gi < bundleGroups.length; ++gi) {
        const grp = bundleGroups[gi]!;
        for (const off of grp.offeringKeys) {
          if (seenOfferings.has(off)) {
            const prevSlot = seenOfferings.get(off)! + 1;
            const curSlot = gi + 1;
            const failMsg = `Offering duplication conflict: '${cleanOfferingDisplayName(off)}' is selected in both Slot #${prevSlot} and Slot #${curSlot}.`;
            setRescheduleResult({ status: "failed", message: failMsg });
            toast.error("Invalid Bundle Selection", { description: failMsg });
            setIsRescheduling(false);
            return;
          }
          seenOfferings.set(off, gi);
        }
      }

      const saveRes = await scheduler.setApprovedBundles(rawBundles);
      if (saveRes.status !== "success") {
        const failMsg = saveRes.message || "Failed to persist bundle selection";
        setRescheduleResult({ status: "failed", message: failMsg });
        toast.error("Failed to persist bundle selection", { description: saveRes.message });
        setIsRescheduling(false);
        return;
      }

      toast.loading("Running C++ solver with approved bundle constraints...", { id: "reschedule-toast" });
      const solveRes = await scheduler.generateTimetable();

      if (solveRes.status === "success") {
        queryClient.invalidateQueries({ queryKey: timetableQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: validationQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: reportsQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: bundlesQuery.queryKey });
        queryClient.invalidateQueries({ queryKey: electivesQuery.queryKey });

        const successMsg = `Updated schedule with ${selectedPairs.length} approved elective pair(s) across ${bundleGroups.length} concurrent slot(s).`;
        setRescheduleResult({ status: "success", message: successMsg });
        toast.success("Timetable Rescheduled Successfully!", {
          id: "reschedule-toast",
          description: successMsg,
        });
      } else {
        const failMsg =
          solveRes.message ||
          "The C++ CSP solver could not satisfy all hard constraints with the selected bundle combination. The existing timetable was left unmodified.";
        setRescheduleResult({ status: "failed", message: failMsg });
        toast.error("Reschedule Failed — Previous Timetable Preserved", {
          id: "reschedule-toast",
          description: failMsg,
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setRescheduleResult({
        status: "failed",
        message: `Unexpected failure during rescheduling: ${msg}. Previous timetable preserved.`,
      });
      toast.error("Reschedule Error", {
        id: "reschedule-toast",
        description: `Unexpected failure during rescheduling: ${msg}. Previous timetable preserved.`,
      });
    } finally {
      setIsRescheduling(false);
    }
  };

  // Filtered and searched pairs (shows verified slot-saving eligible pairs AND preserved bundles)
  const displayPairs = useMemo(() => {
    const term = search.trim().toLowerCase();

    return pairsList.filter((p) => {
      const k = getCanonicalKey(p);
      const isPreserved = approvedPairKeys.has(k);

      // Must be slot-saving eligible with measurable positive savings, OR an active preserved bundle
      const isEligible = isPreserved || (p.slotSavingEligible !== undefined
        ? Boolean(p.slotSavingEligible && (p.slotsSaved ?? 0) > 0)
        : Boolean(p.schedulingGroupCompatible !== false && p.schedulingFeasibility === "feasible" && (p.slotsSaved ?? 1) > 0));
      if (!isEligible) return false;

      // Search filter
      if (term) {
        const secA = (p.sectionA || p.nameA || p.courseA).toLowerCase();
        const secB = (p.sectionB || p.nameB || p.courseB).toLowerCase();
        const courseA = p.courseA.toLowerCase();
        const courseB = p.courseB.toLowerCase();
        const facA = (p.facultyA || "").toLowerCase();
        const facB = (p.facultyB || "").toLowerCase();
        const semA = p.semA ? `sem ${p.semA}` : "";
        const semB = p.semB ? `sem ${p.semB}` : "";

        const match =
          secA.includes(term) ||
          secB.includes(term) ||
          courseA.includes(term) ||
          courseB.includes(term) ||
          facA.includes(term) ||
          facB.includes(term) ||
          semA.includes(term) ||
          semB.includes(term);

        if (!match) return false;
      }

      return true;
    });
  }, [pairsList, search, approvedPairKeys]);

  if (!activeWs?.id) {
    return (
      <>
        <PageHeader
          title="Elective Compatibility"
          description="Pairwise student enrollment overlap and conflict-free cohort bundling."
          badge={
            <span className="flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] text-muted-foreground">
              <span className="size-1.5 rounded-full bg-muted-foreground/40" />
              No workspace selected
            </span>
          }
        />
        <WorkspaceEmptyState
          title="No workspace selected"
          description="Select or create a workspace before uploading elective enrollment files or running the compatibility analyzer."
          icon={GitCompare}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Elective Compatibility"
        description="Search, evaluate and select feasible elective pairs for concurrent same-slot scheduling. Distinguishes student enrollment overlap from institutional scheduling constraints."
        badge={isDemo ? <DemoBadge /> : undefined}
      />

      {/* Reschedule Loading & Status Panel matching Timetable page */}
      <GenerationProgress
        className="mb-4"
        title="Rescheduling timetable with approved elective bundles…"
        isPending={isRescheduling}
        isSuccess={rescheduleResult?.status === "success"}
        successMessage={rescheduleResult?.message || "Timetable rescheduled and verified with approved elective pairs."}
        autoDismissMs={4000}
        error={rescheduleResult?.status === "failed" ? rescheduleResult.message : null}
        onRetry={handleReschedule}
        onDismiss={() => setRescheduleResult(null)}
      />

      {/* Hidden File Inputs for native/web fallback */}
      <input
        type="file"
        ref={fileInputRef}
        multiple
        accept=".xlsx,.xls"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleFilesSelected(Array.from(e.target.files));
            e.target.value = "";
          }
        }}
      />
      <input
        type="file"
        ref={replaceInputRef}
        accept=".xlsx,.xls"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files[0]) {
            handleReplaceFile(e.target.files[0]);
            e.target.value = "";
          }
        }}
      />

      {/* --------------------------------------------------------------------- */}
      {/* 1. RUNNING ANALYSIS STATE (State 4) */}
      {/* --------------------------------------------------------------------- */}
      {isAnalyzing && (
        <div className="mb-6 rounded-xl border border-silver/40 bg-surface-2/80 backdrop-blur-md p-8 text-center space-y-4 shadow-sm">
          <div className="flex items-center justify-center gap-2 text-silver font-semibold text-[14px]">
            <RefreshCw className="size-4 animate-spin" />
            Running Elective Analyzer with Python Engine...
          </div>
          <p className="text-[12.5px] text-muted-foreground max-w-lg mx-auto leading-relaxed">
            Extracting student registration rosters, parsing course offerings, detecting cross-enrollment overlaps,
            and computing maximal conflict-free section bundles.
          </p>
          <div className="h-1.5 w-64 mx-auto bg-surface-3 rounded-full overflow-hidden">
            <div className="h-full bg-silver animate-pulse w-3/4 mx-auto rounded-full" />
          </div>
        </div>
      )}

      {/* --------------------------------------------------------------------- */}
      {/* 2. GENUINE ERROR STATE (State 6) */}
      {/* --------------------------------------------------------------------- */}
      {!isAnalyzing && isGenuineError && (
        <div className="mb-6 rounded-xl border border-destructive/40 bg-destructive/10 p-5 space-y-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="size-5 text-destructive shrink-0 mt-0.5" />
            <div className="flex-1">
              <h4 className="text-[14px] font-semibold text-destructive">Elective Analysis Error</h4>
              <p className="text-[12.5px] text-foreground mt-1 leading-relaxed">
                {analyzerError || (analysis.data?.status === "failed" ? analysis.data.message : String(analysis.error))}
              </p>
              <div className="mt-3 flex items-center gap-2 flex-wrap">
                <Button size="sm" variant="secondary" onClick={handleRunAnalyzer}>
                  <RotateCcw className="size-3.5 mr-1.5" />
                  Retry Analysis
                </Button>
                <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
                  <Plus className="size-3.5 mr-1.5" />
                  Add or Replace Workbooks
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --------------------------------------------------------------------- */}
      {/* 3. MISSING OR SKIPPED DATA EMPTY STATE (States 1 & 2) */}
      {/* --------------------------------------------------------------------- */}
      {!isAnalyzing && !isGenuineError && !isAnalyzed && stagedFiles.length === 0 && (
        <Panel title="Elective Compatibility Status" className="mb-6">
          <div className="py-10 px-4 text-center max-w-lg mx-auto space-y-4">
            <div className="size-12 rounded-full bg-silver/10 border border-silver/20 flex items-center justify-center mx-auto text-silver">
              <FileSpreadsheet className="size-6" />
            </div>
            <div>
              <h3 className="text-[16px] font-semibold text-foreground">No data found</h3>
              <p className="text-[12.5px] text-muted-foreground mt-1.5 leading-relaxed">
                No elective enrollment files have been analyzed for this workspace yet.
              </p>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setShowAddDropZone(true);
                  fileInputRef.current?.click();
                }}
                disabled={isUploading}
              >
                <Plus className="size-3.5 mr-1.5" />
                Add Elective Files
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link to="/templates">
                  <Download className="size-3.5 mr-1.5" />
                  Download Elective Template
                </Link>
              </Button>
            </div>

            {showAddDropZone && (
              <div className="mt-6 text-left border-t border-border/40 pt-4">
                <FileDropZone
                  label="Upload Elective Workbooks"
                  description="Drop elective enrollment Excel sheets here (.xlsx, .xls)"
                  multiple={true}
                  accept=".xlsx,.xls"
                  onFilesSelected={handleFilesSelected}
                  disabled={isUploading}
                />
              </div>
            )}
          </div>
        </Panel>
      )}

      {/* --------------------------------------------------------------------- */}
      {/* 4. FILES UPLOADED BUT NOT YET ANALYZED (State 3) */}
      {/* --------------------------------------------------------------------- */}
      {!isAnalyzing && !isGenuineError && stagedFiles.length > 0 && !isAnalyzed && (
        <Panel
          title="Staged Elective Files — Awaiting Analysis"
          actions={
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading || isAnalyzing}
              >
                <Plus className="size-3.5 mr-1.5" />
                Add More Files
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="font-medium"
                onClick={handleRunAnalyzer}
                disabled={isAnalyzing}
              >
                <Play className={`size-3.5 mr-1.5 ${isAnalyzing ? "animate-spin" : "fill-current"}`} />
                {isAnalyzing ? "Analyzing..." : "Run Elective Analyzer"}
              </Button>
            </div>
          }
          className="mb-6"
        >
          <div className="space-y-4">
            <p className="text-[12.5px] text-muted-foreground">
              {stagedFiles.length} elective enrollment workbook(s) are staged in this workspace. Run the elective analyzer
              to extract students, compute cross-enrollment conflicts, and discover safe same-slot scheduling bundles.
            </p>

            <div className="divide-y divide-border/30 rounded-lg border border-border/50 bg-surface-2/40 overflow-hidden">
              {stagedFiles.map((file) => (
                <div key={file} className="flex items-center justify-between p-3 text-[12px]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileSpreadsheet className="size-4 text-silver shrink-0" />
                    <span className="font-medium text-foreground truncate">{file}</span>
                    <Badge variant="outline" className="text-[10px] h-4 text-muted-foreground border-border/60">
                      Staged — Awaiting Analysis
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => {
                        setReplaceTargetFile(file);
                        replaceInputRef.current?.click();
                      }}
                    >
                      Replace
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                      onClick={() => setFileToRemove(file)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-2">
              <FileDropZone
                label="Add additional elective workbooks"
                description="Drop Excel files here or click to browse"
                multiple={true}
                accept=".xlsx,.xls"
                onFilesSelected={handleFilesSelected}
                disabled={isUploading}
              />
            </div>
          </div>
        </Panel>
      )}

      {/* --------------------------------------------------------------------- */}
      {/* 5. ANALYSIS COMPLETED WITH ZERO RESULTS (State 5) */}
      {/* --------------------------------------------------------------------- */}
      {!isAnalyzing && !isGenuineError && isZeroResults && (
        <Panel title="Elective Compatibility Results" className="mb-6">
          <div className="py-10 px-4 text-center max-w-lg mx-auto space-y-3">
            <div className="size-12 rounded-full bg-surface-3 flex items-center justify-center mx-auto text-muted-foreground">
              <Users className="size-6" />
            </div>
            <h3 className="text-[16px] font-semibold text-foreground">No qualifying elective pairs found</h3>
            <p className="text-[12.5px] text-muted-foreground leading-relaxed">
              The elective analyzer completed successfully, but found no concurrent course or section pairings for this
              workspace. All enrolled cohorts have hard scheduling collisions or distinct requirements.
            </p>
            <div className="pt-3 flex items-center justify-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => fileInputRef.current?.click()}>
                <Plus className="size-3.5 mr-1.5" />
                Add More Elective Files
              </Button>
              <Button size="sm" variant="outline" onClick={handleRunAnalyzer}>
                <RefreshCw className="size-3.5 mr-1.5" />
                Re-run Analyzer
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* --------------------------------------------------------------------- */}
      {/* 6. NORMAL STREAMLINED RESULTS TABLE (State 5 with Pairs) */}
      {/* --------------------------------------------------------------------- */}
      {!isAnalyzing && !isGenuineError && isAnalyzed && pairsList.length > 0 && (
        <>
          {/* SELECTION AND RESCHEDULE CONTROL BAR */}
          <div className="mb-5 rounded-xl border border-border/50 bg-surface-2/80 backdrop-blur-md p-4 shadow-sm" data-tour="approve-bundles">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="size-10 rounded-lg bg-silver/10 border border-silver/20 flex items-center justify-center shrink-0">
                  <Layers className="size-5 text-silver" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="text-[14px] font-semibold text-foreground">
                      Same-Slot Selection ({selectedKeys.size} pairs selected)
                    </h4>
                    {selectedKeys.size > 0 && (
                      <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-silver/15 text-silver font-semibold">
                        {bundleGroups.length} concurrent bundle{bundleGroups.length === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] text-muted-foreground mt-0.5">
                    {selectedKeys.size === 0
                      ? "Select mutually feasible elective pairs from the table below to schedule them in the same time slot."
                      : "Selected pairs are dynamically verified for mutual compatibility across courses, faculty, and student rosters."}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 w-full md:w-auto justify-end flex-wrap">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowManageFiles((prev) => !prev)}
                  className="text-[12px]"
                >
                  <FileSpreadsheet className="size-3.5 mr-1.5 text-silver" />
                  {showManageFiles ? "Hide Source Files" : `Manage Source Files (${stagedFiles.length})`}
                </Button>

                {selectedKeys.size > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={clearSelection}
                    disabled={isRescheduling}
                    className="text-muted-foreground hover:text-foreground text-[12px]"
                  >
                    <X className="size-3.5 mr-1.5" />
                    Clear selection
                  </Button>
                )}

                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleReschedule}
                  disabled={selectedKeys.size === 0 || isRescheduling || isDemo}
                  className="font-medium text-[12px] shadow-sm px-4"
                >
                  <RefreshCw className={cn("size-3.5 mr-1.5", isRescheduling && "animate-spin")} />
                  {isRescheduling
                    ? "Rescheduling..."
                    : `Reschedule with Selected Pairs (${selectedKeys.size})`}
                </Button>
              </div>
            </div>

            {/* Selected Bundle Members Pill List */}
            {bundleGroups.length > 0 && (
              <div className="mt-3.5 pt-3 border-t border-border/30 flex flex-col gap-2">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-semibold text-subtle">
                    Concurrent Slot Bundles ({bundleGroups.length}):
                  </span>
                  <span className="text-[11px] text-muted-foreground font-mono">
                    Formed from {selectedKeys.size} selected pair{selectedKeys.size === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2 items-center">
                  {bundleGroups.map((g, i) => {
                    const isPreservedBundle = g.pairKeys.size > 0 && Array.from(g.pairKeys).every((pk) => approvedPairKeys.has(pk));
                    return (
                      <div
                        key={i}
                        className={cn(
                          "inline-flex flex-col gap-1 px-3 py-1.5 rounded-md text-[11.5px] text-foreground border",
                          isPreservedBundle
                            ? "bg-emerald-950/20 border-emerald-500/30"
                            : "bg-surface/60 border-silver/30"
                        )}
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={cn("font-bold", isPreservedBundle ? "text-emerald-400" : "text-silver")}>
                            Slot #{i + 1}:
                          </span>
                          <span className="font-mono font-medium text-foreground">
                            {Array.from(g.courses).join(" + ")}
                          </span>
                          {isPreservedBundle && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                              <CheckCircle2 className="size-2.5" />
                              Preserved in Schedule
                            </span>
                          )}
                          <span className="text-[10px] text-muted-foreground font-mono">
                            ({g.offerings.size} section offerings · {g.pairKeys.size} pair{g.pairKeys.size === 1 ? "" : "s"})
                          </span>
                          {g.offerings.size > 1 && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-surface-2 text-foreground/80 border border-border/50">
                              {g.offerings.size} slots → 1 slot ({g.offerings.size - 1} saved · {Math.round(((g.offerings.size - 1) / g.offerings.size) * 100)}%)
                            </span>
                          )}
                          {Array.from(g.semesterSavings.entries()).filter(([_, sv]) => sv.saved > 0).map(([sem, sv]) => (
                            <span key={sem} className="px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-surface-2 text-foreground/80 border border-border/50">
                              Sem {sem}: {sv.saved} saved
                            </span>
                          ))}
                        </div>
                        <div className="text-[10.5px] text-muted-foreground pl-1 font-mono flex flex-wrap gap-x-2">
                          {Array.from(g.offerings.values()).map((o, oi) => (
                            <span key={oi} className="inline-flex items-center">
                              • {o.displayName}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Collapsible Source Files Management Panel */}
          {showManageFiles && (
            <Panel
              title={`Staged Source Files (${stagedFiles.length})`}
              className="mb-5"
              actions={
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 text-[11.5px]"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploading || isAnalyzing}
                  >
                    <Plus className="size-3 mr-1" />
                    Add File
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 text-[11.5px] font-medium"
                    onClick={handleRunAnalyzer}
                    disabled={isAnalyzing}
                  >
                    <RefreshCw className={cn("size-3 mr-1", isAnalyzing && "animate-spin")} />
                    Re-run Analyzer
                  </Button>
                </div>
              }
            >
              <div className="space-y-3">
                <div className="divide-y divide-border/20 rounded-lg border border-border/50 bg-surface-2/40 overflow-hidden">
                  {stagedFiles.map((file) => (
                    <div key={file} className="flex items-center justify-between p-2.5 text-[12px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileSpreadsheet className="size-4 text-silver shrink-0" />
                        <span className="font-medium text-foreground truncate">{file}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => {
                            setReplaceTargetFile(file);
                            replaceInputRef.current?.click();
                          }}
                        >
                          Replace
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                          onClick={() => setFileToRemove(file)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>

                <FileDropZone
                  label="Add more workbooks"
                  description="Drop elective enrollment sheets (.xlsx) to stage for next analysis"
                  multiple={true}
                  accept=".xlsx,.xls"
                  onFilesSelected={handleFilesSelected}
                  disabled={isUploading}
                />
              </div>
            </Panel>
          )}

          {/* Main Pairs Table */}
          <Panel
            title={`Pairwise Elective Offerings (${displayPairs.length})`}
            actions={
              <div className="w-64 sm:w-80">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="Search course, section, faculty..."
                />
              </div>
            }
            bodyClassName="p-0 overflow-hidden"
          >
            {displayPairs.length === 0 ? (
              <div className="p-12 text-center">
                <p className="text-[13.5px] text-muted-foreground">
                  No elective pairs match the current search query.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  className="mt-3"
                  onClick={() => setSearch("")}
                >
                  Clear search
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12.5px] border-collapse min-w-[680px]">
                  <thead>
                    <tr className="border-b border-border/40 bg-surface/40 text-[11px] uppercase tracking-wider text-subtle font-semibold">
                      <th className="py-2.5 px-3.5 w-12 text-center shrink-0">Select</th>
                      <th className="py-2.5 px-3.5 w-[36%]">Offering A</th>
                      <th className="py-2.5 px-3.5 w-[36%]">Offering B</th>
                      <th className="py-2.5 px-3.5 w-44 text-center shrink-0">Slot Reduction</th>
                      <th className="py-2.5 px-3.5 w-28 text-center shrink-0">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/20">
                    {displayPairs.map((p) => {
                      const k = getCanonicalKey(p);
                      const isSelected = selectedKeys.has(k);
                      const isPreserved = approvedPairKeys.has(k);
                      const lock = pairLockStatus.get(k);
                      const isInfeasible = Boolean(lock?.isInfeasible) || p.schedulingFeasibility !== "feasible";
                      const isLockedDueToSelection = Boolean(lock?.isLockedDueToSelection);
                      const isDisabled = (isInfeasible || isLockedDueToSelection) && !isSelected;
                      const secA = cleanOfferingDisplayName(p.sectionA || p.nameA || p.courseA, p.courseA, p.facultyA);
                      const secB = cleanOfferingDisplayName(p.sectionB || p.nameB || p.courseB, p.courseB, p.facultyB);

                      return (
                        <tr
                          key={k}
                          onClick={() => {
                            if (!isDisabled) togglePair(p);
                          }}
                          className={cn(
                            "transition-colors",
                            isSelected
                              ? "bg-silver/10 hover:bg-silver/15"
                              : isPreserved
                              ? "bg-emerald-950/10 hover:bg-emerald-950/20"
                              : isLockedDueToSelection
                              ? "opacity-60 bg-surface/[0.05]"
                              : isInfeasible
                              ? "opacity-60 bg-surface/[0.03]"
                              : "hover:bg-surface-2/60 cursor-pointer"
                          )}
                        >
                          {/* Checkbox */}
                          <td className="py-2.5 px-3.5 text-center shrink-0" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => togglePair(p)}
                              disabled={isDisabled}
                              aria-label={`Select pair ${secA} and ${secB}`}
                              className={cn(
                                "size-5 rounded grid place-items-center transition-all",
                                isSelected
                                  ? "bg-silver text-surface-0 shadow-sm"
                                  : isDisabled
                                  ? "cursor-not-allowed text-border border border-border/40"
                                  : "border border-border/70 hover:border-silver text-transparent hover:text-muted-foreground"
                              )}
                            >
                              {isSelected ? <Check className="size-3.5 stroke-[3]" /> : null}
                            </button>
                          </td>

                          {/* Offering A */}
                          <td className="py-2.5 px-3.5">
                            <div className="flex items-center gap-1.5 max-w-[360px]">
                              <span className="font-semibold text-foreground truncate" title={secA}>{secA}</span>
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5 truncate max-w-[360px]">
                              {p.facultyA ? (
                                <span className="flex items-center gap-1 truncate" title={p.facultyA}>
                                  <User className="size-2.5 text-subtle shrink-0" />
                                  <span className="truncate">{p.facultyA}</span>
                                </span>
                              ) : (
                                <span className="text-subtle">Unassigned faculty</span>
                              )}
                              <span className="font-mono text-subtle shrink-0">({p.enrollmentA} enrolled)</span>
                            </div>
                          </td>

                          {/* Offering B */}
                          <td className="py-2.5 px-3.5">
                            <div className="flex items-center gap-1.5 max-w-[360px]">
                              <span className="font-semibold text-foreground truncate" title={secB}>{secB}</span>
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5 truncate max-w-[360px]">
                              {p.facultyB ? (
                                <span className="flex items-center gap-1 truncate" title={p.facultyB}>
                                  <User className="size-2.5 text-subtle shrink-0" />
                                  <span className="truncate">{p.facultyB}</span>
                                </span>
                              ) : (
                                <span className="text-subtle">Unassigned faculty</span>
                              )}
                              <span className="font-mono text-subtle shrink-0">({p.enrollmentB} enrolled)</span>
                            </div>
                          </td>

                          {/* Slot Reduction */}
                          <td className="py-2.5 px-3.5 text-center shrink-0 whitespace-nowrap">
                            {isPreserved ? (() => {
                              const baseSlots = (p.baselineOccupiedSlots && p.baselineOccupiedSlots > (p.bundledOccupiedSlots ?? 1))
                                ? p.baselineOccupiedSlots
                                : (p.bundledOccupiedSlots || 3) * 2;
                              const bundleSlots = p.bundledOccupiedSlots || 1;
                              const savedSlots = (p.slotsSaved ?? 0) > 0 ? p.slotsSaved! : Math.max(1, baseSlots - bundleSlots);
                              return (
                                <div className="flex flex-col items-center">
                                  <span className="font-mono text-[11.5px] font-medium text-foreground">
                                    {baseSlots} → {bundleSlots} slot{bundleSlots === 1 ? "" : "s"}
                                  </span>
                                  <span className="font-mono text-[10.5px] text-emerald-400 font-medium">
                                    {savedSlots} saved (Preserved)
                                  </span>
                                </div>
                              );
                            })() : (p.slotsSaved ?? 0) > 0 ? (
                              <div className="flex flex-col items-center">
                                <span className="font-mono text-[11.5px] font-medium text-foreground">
                                  {p.baselineOccupiedSlots ?? 2} → {p.bundledOccupiedSlots ?? 1} slot{p.bundledOccupiedSlots === 1 ? "" : "s"}
                                </span>
                                <span className="font-mono text-[10.5px] text-muted-foreground">
                                  {p.slotsSaved ?? 1} saved ({Math.round(p.slotReductionPercentage ?? 50)}%)
                                </span>
                              </div>
                            ) : (
                              <span className="font-mono text-[11px] text-subtle">—</span>
                            )}
                          </td>

                          {/* Status: Preserved / Locked / Infeasible / Feasible */}
                          <td className="py-2.5 px-3.5 text-center shrink-0 whitespace-nowrap">
                            {isPreserved ? (
                              <span
                                title="Active bundle preserved in current timetable schedule"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                              >
                                <CheckCircle2 className="size-3 text-emerald-400" />
                                Preserved
                              </span>
                            ) : isLockedDueToSelection ? (
                              <span
                                title={lock?.reason || "Locked due to active bundle selection"}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-warn/15 text-warn border border-warn/30 cursor-help"
                              >
                                <Lock className="size-3" />
                                Locked
                              </span>
                            ) : isInfeasible ? (
                              <span
                                title={lock?.reason || "Infeasible for same-slot scheduling"}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-surface-3 text-muted-foreground border border-border/50 cursor-help"
                              >
                                <AlertTriangle className="size-3 text-warn" />
                                Infeasible
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-ok/15 text-ok border border-ok/30">
                                <CheckCircle2 className="size-3" />
                                Feasible
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* Collapsible Diagnostics Summary */}
          <div className="mt-4 rounded-lg border border-border/40 bg-surface/30 p-3.5 text-[12px]">
            <div
              className="flex items-center justify-between cursor-pointer select-none"
              onClick={() => setShowDiagnostics((prev) => !prev)}
            >
              <div className="flex items-center gap-2">
                <Info className="size-4 text-silver" />
                <span className="font-semibold text-foreground">
                  Audit Diagnostics & Slot-Saving Analysis
                </span>
                <span className="text-[11px] text-muted-foreground font-mono">
                  ({diagnosticsSummary.totalEvaluated} pairs evaluated · {diagnosticsSummary.eligibleCount} slot-saving eligible · {diagnosticsSummary.totalExcluded} excluded)
                </span>
              </div>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-muted-foreground">
                {showDiagnostics ? (
                  <span className="flex items-center gap-1">Hide breakdown <ChevronUp className="size-3" /></span>
                ) : (
                  <span className="flex items-center gap-1">Show breakdown <ChevronDown className="size-3" /></span>
                )}
              </Button>
            </div>

            {showDiagnostics && (
              <div className="mt-3 pt-3 border-t border-border/20 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 text-[11px]">
                  <div className="p-2.5 rounded bg-surface-2/50 border border-border/30">
                    <div className="text-muted-foreground text-[10px]">Different Semesters</div>
                    <div className="text-[14px] font-mono font-bold text-foreground mt-0.5">
                      {diagnosticsSummary.differentSchedulingGroup}
                    </div>
                    <div className="text-[9.5px] text-subtle">Independent timetables</div>
                  </div>
                  <div className="p-2.5 rounded bg-surface-2/50 border border-border/30">
                    <div className="text-muted-foreground text-[10px]">Zero Slot Savings</div>
                    <div className="text-[14px] font-mono font-bold text-foreground mt-0.5">
                      {diagnosticsSummary.zeroSavings}
                    </div>
                    <div className="text-[9.5px] text-subtle">Already co-scheduled</div>
                  </div>
                  <div className="p-2.5 rounded bg-surface-2/50 border border-border/30">
                    <div className="text-muted-foreground text-[10px]">Student Conflicts</div>
                    <div className="text-[14px] font-mono font-bold text-destructive mt-0.5">
                      {diagnosticsSummary.studentConflict}
                    </div>
                    <div className="text-[9.5px] text-subtle">Shared student rosters</div>
                  </div>
                  <div className="p-2.5 rounded bg-surface-2/50 border border-border/30">
                    <div className="text-muted-foreground text-[10px]">Faculty Collisions</div>
                    <div className="text-[14px] font-mono font-bold text-warn mt-0.5">
                      {diagnosticsSummary.facultyCollision}
                    </div>
                    <div className="text-[9.5px] text-subtle">Same instructor</div>
                  </div>
                  <div className="p-2.5 rounded bg-surface-2/50 border border-border/30">
                    <div className="text-muted-foreground text-[10px]">Mixed-Cohort Indivisible</div>
                    <div className="text-[14px] font-mono font-bold text-foreground mt-0.5">
                      {diagnosticsSummary.mixedCohortIndivisible}
                    </div>
                    <div className="text-[9.5px] text-subtle">Crosses semesters</div>
                  </div>
                  <div className="p-2.5 rounded bg-surface-2/50 border border-border/30">
                    <div className="text-muted-foreground text-[10px]">Eligible Candidates</div>
                    <div className="text-[14px] font-mono font-bold text-emerald-400 mt-0.5">
                      {diagnosticsSummary.eligibleCount}
                    </div>
                    <div className="text-[9.5px] text-subtle">Positive slot savings</div>
                  </div>
                </div>

                <div className="text-[11px] text-subtle leading-relaxed bg-surface-2/20 p-2.5 rounded border border-border/20">
                  <p>
                    <strong>Why were {diagnosticsSummary.differentSchedulingGroup} pairs excluded for Different Semesters?</strong> In academic timetabling, offerings belonging to separate semesters (e.g. Semester 5 and Semester 7) naturally occur concurrently in separate cohort timetables and share no students. Forcing them into the same slot creates artificial solver coupling without freeing up any timetable slot within Semester 5 or Semester 7. Only offerings within the same scheduling group are eligible for timetable consolidation.
                  </p>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Remove File Confirmation Dialog */}
      <AlertDialog open={!!fileToRemove} onOpenChange={(open) => !open && setFileToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-4" />
              Remove Elective Workbook
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-2 text-left" asChild>
              <div>
                <div>
                  Are you sure you want to remove <strong>{fileToRemove}</strong> from this workspace?
                </div>
                <div className="text-muted-foreground text-xs leading-relaxed">
                  Removing this file will delete the workspace copy and invalidate current elective compatibility results.
                  You will need to re-run the elective analyzer to update rosters and candidate bundles.
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemoveFileConfirmed}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove File
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
