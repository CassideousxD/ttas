import type { NavPath } from "@/config/navigation";

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** Page the step is shown on. Omit to stay on the current page. */
  route?: NavPath;
  /** Selectors tried in order; the first visible match is highlighted. None found: the card is centred. */
  targets?: string[];
  /** Shown instead of body when only a later (fallback) target was found. */
  fallbackBody?: string;
}

const nav = (to: NavPath) => `[data-nav-key="${to}"]`;
const tour = (id: string) => `[data-tour="${id}"]`;

/** The walkthrough shown on first launch and from Help. Order follows the real workflow. */
export const tourSteps: TourStep[] = [
  {
    id: "welcome",
    title: "Welcome to Timetable Scheduler",
    body: "This short tour walks you through building a timetable: get the template, add your course sheet and elective files, approve elective bundles, generate, then review and export. It takes about a minute.",
  },
  {
    id: "templates",
    title: "1. Get the course sheet template",
    body: "Download the course workbook here and fill in your courses, faculty, hours and batches in Excel. The elective enrollment template is here too.",
    route: "/templates",
    targets: [tour("templates"), nav("/templates")],
  },
  {
    id: "create-workspace",
    title: "2. Create a workspace",
    body: "A workspace holds one timetable, for example \u201cOdd Semester 2026\u201d. Choose Create Workspace and give it a name. Each workspace keeps its own files and results.",
    route: "/workspaces",
    targets: [tour("create-workspace"), nav("/workspaces")],
  },
  {
    id: "course-sheet",
    title: "3. Import the course sheet",
    body: "Drop your filled course workbook here, then choose Normalize Workbook. The app reads it and tells you about anything it could not understand.",
    fallbackBody:
      "Pick a workspace in this list (or create one). Its details open on the right, starting with box 1, Curriculum Documents, where you drop your course workbook and choose Normalize Workbook.",
    route: "/workspaces",
    targets: [tour("curriculum"), tour("workspace-list")],
  },
  {
    id: "elective-files",
    title: "4. Import elective files",
    body: "If students choose electives, add their elective enrollment workbooks here. You can add several at once. Skip this if there are no electives.",
    fallbackBody:
      "Once a workspace is selected, box 2, Elective Enrollments, appears on the right. Add the elective enrollment workbooks there, or skip it if there are no electives.",
    route: "/workspaces",
    targets: [tour("electives-upload"), tour("workspace-list")],
  },
  {
    id: "analyze",
    title: "5. Analyze electives",
    body: "Choose Run Elective Analyzer. It checks which students take which electives and finds electives that can safely share the same time slot.",
    fallbackBody:
      "After adding elective files, choose Run Elective Analyzer in box 2. It finds electives that can safely share the same time slot.",
    route: "/workspaces",
    targets: [tour("run-analyzer"), tour("electives-upload"), tour("workspace-list")],
  },
  {
    id: "approve",
    title: "6. Approve elective bundles",
    body: "Tick the elective pairs you want taught at the same time, then choose Reschedule with Selected Pairs. The timetable is rebuilt with those bundles kept together.",
    fallbackBody:
      "The Elective Compatibility page lists the suggested pairs after you run the analyzer. Tick the ones you want at the same time and choose Reschedule with Selected Pairs.",
    route: "/electives",
    targets: [tour("approve-bundles"), nav("/electives")],
  },
  {
    id: "generate",
    title: "7. Generate the timetable",
    body: "Choose Generate Timetable (it reads Reschedule Timetable once one exists). It takes a few seconds, and the result is checked for clashes of staff, rooms and batches before it is shown.",
    fallbackBody:
      "When the course sheet is normalized, box 3, Timetable Generation, appears on the right of the selected workspace. Choose Generate Timetable there.",
    route: "/workspaces",
    targets: [tour("generate"), tour("workspace-list")],
  },
  {
    id: "review",
    title: "8. Review and adjust",
    body: "The Timetable page shows the week by batch, faculty or room. Use Validate to recheck clashes and Reschedule after changing files.",
    route: "/timetable",
    targets: [tour("timetable-actions"), nav("/timetable")],
  },
  {
    id: "export",
    title: "9. Export the PDF",
    body: "Choose Export Department PDF to save the timetable for printing or sharing. Reports also summarise rooms, faculty load and electives.",
    route: "/reports",
    targets: [tour("export-pdf"), nav("/reports")],
  },
  {
    id: "done",
    title: "You\u2019re all set",
    body: "You can replay this tour any time from the Help page. Help also covers backups and what to do if something goes wrong.",
    route: "/help",
    targets: [tour("replay-tour"), nav("/help")],
  },
];
