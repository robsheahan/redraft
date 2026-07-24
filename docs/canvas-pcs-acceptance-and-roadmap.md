# Canvas PCS acceptance and lifecycle roadmap

## Live acceptance test

**Status:** requires an authorised Penrith Christian School teacher and a Canvas
course where creating a real assignment is acceptable. This cannot be completed
from the repository alone because it creates LMS-side state and student-facing
To Do/Grades entries.

Use a Canvas sandbox course if available. If a live course must be used, agree
on the test title, timing and cleanup with the school first.

### Preconditions

- The intended teacher launches ProofReady once from the Canvas course so the
  course-level AGS `lineitems` URL is captured.
- The course contains a safe test student account.
- Vercel is on the intended SHA and `/health` confirms it.
- The tester knows that ProofReady currently leaves Canvas assignments in place
  on ProofReady unpublish/delete; cleanup must be performed in Canvas.

### Test

1. Create a clearly labelled ProofReady test task with a known mark total and
   due date; publish it.
2. Click **Sync with Canvas Assignments** and accept the one-way-sync warning.
3. Confirm exactly one Canvas Assignment exists with:
   - correct title;
   - correct points;
   - correct Sydney end-of-day due date;
   - external-tool submission type;
   - a Grades column and student To Do entry.
4. Click the Canvas assignment as the test student and confirm the LTI launch
   reaches the correct ProofReady task.
5. Submit test work, mark it in ProofReady, and verify AGS grade passback lands
   in the correct Canvas student/column.
6. Change the title, marks and due date in ProofReady before student work locks
   those fields; confirm the existing Canvas assignment updates rather than a
   duplicate being created.
7. Trigger sync again and confirm idempotency: still exactly one assignment.
8. Unpublish the ProofReady task and confirm the warning accurately states that
   Canvas is unchanged.
9. Clean up the Canvas assignment manually, then delete the ProofReady test task.

Record the date, tester, course, ProofReady SHA, task id, Canvas assignment id,
pass/fail for each step, and screenshots of Assignments, Grades and To Do.

## Near-term lifecycle policy

ProofReady remains the source of truth for task title, marks and due date after
opt-in sync. Canvas-side edits are not imported. This boundary is now explicit
in the task UI.

Before adding destructive Canvas actions, choose and document one policy:

1. **Recommended for the pilot:** add separate, explicit “Unpublish in Canvas”
   and “Delete from Canvas” actions with their own confirmations. Never couple
   LMS deletion implicitly to ProofReady deletion.
2. Automatically mirror ProofReady unpublish/delete to Canvas. Simpler, but a
   much higher accidental-data-loss risk.
3. Leave lifecycle management permanently manual.

Importing arbitrary Canvas-side edits is a separate feature, not the inverse of
AGS update. It needs conflict rules, a fetch/webhook mechanism and a clear
authority model. Do not promise bidirectional sync until those are designed.

## Co-teaching design

The current `classes.teacher_id` model has one owner and every task, marking,
insights and export authorization check assumes that owner. Adding a second
teacher only in the launch handler would be unsafe and incomplete.

Recommended design:

- Add `class_teachers(class_id, teacher_id, role, created_at)` with roles
  `owner` and `co_teacher`; backfill every `classes.teacher_id` as owner.
- Centralise `canManageClass` / `canManageTask` helpers and migrate every API
  ownership check to them.
- Update RLS policies to use `class_teachers` as defence in depth.
- Let verified Canvas Instructor/TeachingAssistant launches join the mapped
  class as `co_teacher`; do not grant access from email/domain alone.
- Reserve class deletion, ownership transfer and Canvas connection changes for
  the owner initially. Co-teachers can create tasks, view submissions and mark.
- Decide whether teacher-scoped insights attribute shared classes to both
  teachers or only the owner before changing analytics.
- Add audit fields for who created/graded/changed a shared task.
- Test removal: a teacher removed from the Canvas course must not retain
  indefinite access.

Until that migration is implemented end-to-end, the second-teacher launch page
correctly blocks access and directs ownership-transfer requests to support.
