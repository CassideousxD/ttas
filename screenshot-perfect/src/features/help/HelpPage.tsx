import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Compass } from "lucide-react";
import { PageHeader, Panel } from "@/components/app/primitives";
import { Button } from "@/components/ui/button";
import { useTour } from "@/features/tour/GuidedTour";

function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-[13px] leading-relaxed text-muted-foreground marker:text-silver">{children}</ol>;
}

function Strong({ children }: { children: ReactNode }) {
  return <span className="font-medium text-foreground">{children}</span>;
}

export function HelpPage() {
  const tour = useTour();
  return (
    <>
      <PageHeader
        title="Help"
        description="Set up Timetable Scheduler and build your first timetable."
        actions={
          <Button size="sm" variant="secondary" onClick={tour.start} data-tour="replay-tour">
            <Compass className="size-3.5 mr-1.5" />
            Take the guided tour
          </Button>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="grid content-start gap-4">
          <Panel title="Build your first timetable">
            <Steps>
              <li>
                Download the course workbook from <Link to="/templates" className="text-foreground underline underline-offset-2">Templates</Link>, fill it in
                with your courses, faculty and batches, and save it as an Excel (.xlsx) file.
              </li>
              <li>
                Open <Link to="/workspaces" className="text-foreground underline underline-offset-2">Workspaces</Link> and choose <Strong>Create Workspace</Strong>.
                Give it a name such as the semester and year.
              </li>
              <li>Add your course workbook. The app checks it and tells you about anything it could not read.</li>
              <li>
                If students choose electives, add the elective enrollment workbooks too, then review and approve the suggested same-slot bundles. You can skip
                this step.
              </li>
              <li>
                Generate the timetable. Generation takes a few seconds, and the result is checked for clashes of staff, rooms and batches before it is shown.
              </li>
              <li>
                Open <Link to="/timetable" className="text-foreground underline underline-offset-2">Timetable</Link> to view or adjust it, and
                {" "}<Link to="/reports" className="text-foreground underline underline-offset-2">Reports</Link> to export the PDF.
              </li>
            </Steps>
          </Panel>

          <Panel title="What you need on your computer">
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              Nothing else. Timetable Scheduler includes everything it needs to read your Excel workbooks and build timetables, so there is nothing to install
              and no internet connection is required.
            </p>
          </Panel>
        </div>

        <div className="grid content-start gap-4">
          <Panel title="Opening the app for the first time">
            <p className="mb-2 text-[13px] leading-relaxed text-muted-foreground">
              Your computer may warn you because the app is not from an app store. This is expected for department tools; the steps below let you open it once, and it
              opens normally afterwards.
            </p>
            <p className="text-[13px] font-medium text-foreground">Mac</p>
            <Steps>
              <li>Drag Timetable Scheduler into your Applications folder.</li>
              <li>
                <Strong>Right-click</Strong> (or Control-click) the app and choose <Strong>Open</Strong>, then choose <Strong>Open</Strong> again in the warning.
              </li>
              <li>
                If macOS still refuses, open <Strong>System Settings &gt; Privacy &amp; Security</Strong>, scroll to the message about Timetable Scheduler and choose
                {" "}<Strong>Open Anyway</Strong>.
              </li>
            </Steps>
            <p className="mt-3 text-[13px] font-medium text-foreground">Windows</p>
            <Steps>
              <li>Run the installer. If a blue &quot;Windows protected your PC&quot; window appears, choose <Strong>More info</Strong>.</li>
              <li>Choose <Strong>Run anyway</Strong>.</li>
            </Steps>
          </Panel>

          <Panel title="Keeping your work safe">
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              Your workspaces are stored on this computer only. Go to <Link to="/settings" className="text-foreground underline underline-offset-2">Settings</Link> and use
              {" "}<Strong>Back up all workspaces</Strong> to save everything into one file; copy that file to a USB drive or cloud folder. To get your work back, use
              {" "}<Strong>Restore from backup</Strong>. Restoring adds the saved workspaces next to your current ones and never overwrites them.
            </p>
          </Panel>

          <Panel title="If something goes wrong">
            <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-muted-foreground marker:text-silver">
              <li>
                <Strong>&quot;Not a valid Excel file&quot;:</Strong> open the file in Excel and use Save As &gt; Excel Workbook (.xlsx), then add it again.
              </li>
              <li>
                <Strong>&quot;Doesn&apos;t match the template&quot;:</Strong> download a fresh template from Templates and copy your data into it.
              </li>
              <li>
                <Strong>&quot;The built-in importer could not start&quot;:</Strong> the app files are incomplete. Reinstall Timetable Scheduler from the copy you were given.
              </li>
              <li>
                <Strong>The timetable cannot be generated:</Strong> the message names the course that cannot fit. Check its hours and lab length, or whether too many
                classes share one teacher or room.
              </li>
              <li>
                Still stuck? In <Link to="/settings" className="text-foreground underline underline-offset-2">Settings</Link>, choose <Strong>Diagnose System</Strong> and share the
                saved report with whoever supports your department.
              </li>
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}
