import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authoritativeRole, getSupabase, verifyAuth } from '../lib/auth.js';
import { createClient } from '@supabase/supabase-js';
import { withHandler } from '../lib/with-handler.js';
import { getUserInfoBatch } from '../lib/user-names.js';

/**
 * Unified classes endpoint.
 *
 *   GET  /api/class                    → list classes for the current user
 *                                        (teacher: owned; student: joined, unarchived)
 *   GET  /api/class?code=ABCDEF        → public join preview (name, course, teacher_name)
 *   GET  /api/class?id=<uuid>          → full class view, role-scoped:
 *                                        teacher owner: all tasks + members
 *                                        student member: published tasks only
 *   POST /api/class                    → create class (teacher)
 *   POST /api/class {action:'join',code}     → student joins
 *   POST /api/class {action:'leave',class_id}→ student leaves
 *   POST /api/class {action:'archive',class_id}   → teacher archives
 *   POST /api/class {action:'unarchive',class_id} → teacher unarchives
 *   PUT  /api/class                    → update class name/course (teacher owner)
 *   DELETE /api/class                  → delete class + cascade (teacher owner)
 */

function generateCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

type StudentClassTaskState = {
  graded_at: string | null;
  total_mark: number | null;
  submitted_for_marking: boolean;
};

/** Student-safe task projection shared by the route and regression tests. */
export function studentClassTaskView(
  task: any,
  state: StudentClassTaskState | undefined,
  submissionCount = 0,
  feedbackDraftCount = 0,
): any {
  const { notes, lti_line_item_url, ...rest } = task;
  const hideCriteria = !!task.hide_criteria_from_students && !state?.graded_at;
  return {
    ...rest,
    criteria: hideCriteria ? null : rest.criteria,
    criteria_text: hideCriteria ? null : rest.criteria_text,
    my_submission_count: submissionCount,
    my_feedback_draft_count: feedbackDraftCount,
    my_graded_at: state?.graded_at || null,
    my_total_mark: state?.total_mark ?? null,
    my_submitted_for_marking: !!state?.submitted_for_marking,
  };
}

/** Teacher capabilities must come from service-controlled app_metadata. */
export function canManageClasses(
  user: { app_metadata?: Record<string, unknown> | null } | null | undefined,
): boolean {
  return authoritativeRole(user) === 'teacher';
}

async function nameFor(supabase: any, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  try {
    const { data } = await supabase.auth.admin.getUserById(userId);
    const m: any = data?.user?.user_metadata || {};
    return m.display_name || m.full_name || m.name || data?.user?.email || null;
  } catch { return null; }
}

// auth:'none' — each sub-handler does its own verifyAuth + ownership checks.
export default withHandler(
  { methods: ['GET', 'POST', 'PUT', 'DELETE'], auth: 'none', label: 'class' },
  async (req, res) => {
    switch (req.method) {
      case 'GET':    return handleGet(req, res);
      case 'POST':   return handlePost(req, res);
      case 'PUT':    return handleUpdate(req, res);
      case 'DELETE': return handleDelete(req, res);
    }
  },
);

async function handleGet(req: VercelRequest, res: VercelResponse) {
  // Public: join preview by code
  const codeParam = (req.query.code as string || '').trim().toUpperCase();
  if (codeParam) {
    const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_KEY!);
    const { data, error } = await anon
      .from('classes')
      .select('id, name, course, teacher_id, archived_at')
      .eq('code', codeParam)
      .maybeSingle();
    if (error || !data) return res.status(404).json({ error: 'No class found with that code.' });
    if (data.archived_at) return res.status(404).json({ error: 'That class is archived.' });
    const teacher_name = await nameFor(anon, data.teacher_id);
    return res.status(200).json({ id: data.id, name: data.name, course: data.course, teacher_name });
  }

  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });

  const idParam = (req.query.id as string || '').trim();
  const supabase = getSupabase();

  const teacherAccess = canManageClasses(user);
  if (!idParam) return listForUser(res, user.id, supabase, teacherAccess);

  // Detail mode — role-scoped
  const { data: cls, error: clsErr } = await supabase
    .from('classes').select('*').eq('id', idParam).maybeSingle();
  if (clsErr || !cls) return res.status(404).json({ error: 'Class not found' });

  // Ownership is necessary but not sufficient for teacher capabilities. Older
  // data may contain a class whose teacher_id belongs to a student account, so
  // always pair ownership with the service-controlled authoritative role.
  const isOwner = teacherAccess && cls.teacher_id === user.id;
  const { data: membership } = await supabase
    .from('class_members').select('student_id').eq('class_id', idParam).eq('student_id', user.id).maybeSingle();
  const isMember = !!membership;
  if (!isOwner && !isMember) return res.status(403).json({ error: 'You are not a member of this class.' });

  let taskQuery = supabase
    .from('tasks')
    .select('id, title, question, course, task_type, task_mode, completion_only, total_marks, due_date, outcomes, criteria, criteria_text, hide_criteria_from_students, notes, published_at, created_at, lti_line_item_url')
    .eq('class_id', idParam)
    .order('created_at', { ascending: false });
  if (!isOwner) taskQuery = taskQuery.not('published_at', 'is', null);
  const { data: tasks } = await taskQuery;

  // For students, decorate each task with how many drafts they've submitted
  // plus their current grading state (graded / submitted-for-marking / none).
  let studentSubmissionCounts: Record<string, number> = {};
  // Feedback drafts only — excludes the submit-for-marking row. The "X of 3
  // drafts" progress reflects feedback attempts used, so submitting for marking
  // never bumps the count (a student who used 2 feedback drafts then submitted
  // stays on 2).
  let studentDraftCounts: Record<string, number> = {};
  let studentStateByTask: Record<string, { graded_at: string | null; total_mark: number | null; submitted_for_marking: boolean }> = {};
  if (!isOwner && (tasks || []).length > 0) {
    const taskIds = (tasks || []).map((t: any) => t.id);
    const { data: subs } = await supabase
      .from('submissions')
      .select('task_id, graded_at, total_mark, submitted_for_marking')
      .eq('student_id', user.id)
      .in('task_id', taskIds);
    (subs || []).forEach((s: any) => {
      if (!s.task_id) return;
      studentSubmissionCounts[s.task_id] = (studentSubmissionCounts[s.task_id] || 0) + 1;
      if (!s.submitted_for_marking) {
        studentDraftCounts[s.task_id] = (studentDraftCounts[s.task_id] || 0) + 1;
      }
      const existing = studentStateByTask[s.task_id];
      const next = {
        graded_at: s.graded_at || existing?.graded_at || null,
        total_mark: s.graded_at && s.total_mark != null ? s.total_mark : (existing?.total_mark ?? null),
        submitted_for_marking: !!s.submitted_for_marking || !!existing?.submitted_for_marking,
      };
      studentStateByTask[s.task_id] = next;
    });
  }

  // For the teacher view, decorate each task with per-task marking stats so
  // the class-detail page can show "X submitted · Y marked · Z to mark".
  const teacherStatsByTask: Record<string, { submitted: Set<string>; graded: Set<string>; pending: Set<string> }> = {};
  if (isOwner && (tasks || []).length > 0) {
    const taskIds = (tasks || []).map((t: any) => t.id);
    const { data: allSubs } = await supabase
      .from('submissions')
      .select('task_id, student_id, graded_at, submitted_for_marking')
      .in('task_id', taskIds);
    (allSubs || []).forEach((s: any) => {
      if (!s.task_id || !s.student_id) return;
      if (!teacherStatsByTask[s.task_id]) {
        teacherStatsByTask[s.task_id] = { submitted: new Set(), graded: new Set(), pending: new Set() };
      }
      const bucket = teacherStatsByTask[s.task_id];
      bucket.submitted.add(s.student_id);
      if (s.graded_at) bucket.graded.add(s.student_id);
      else if (s.submitted_for_marking) bucket.pending.add(s.student_id);
    });
  }

  const scrubbedTasks = (tasks || []).map((t: any) => {
    if (isOwner) {
      const stats = teacherStatsByTask[t.id];
      const submitted_count = stats ? stats.submitted.size : 0;
      const marked_count    = stats ? stats.graded.size : 0;
      const to_mark_count   = stats ? Math.max(0, submitted_count - marked_count) : 0;
      const ready_count     = stats ? stats.pending.size : 0;
      return { ...t, submitted_count, marked_count, to_mark_count, ready_count };
    }
    const st = studentStateByTask[t.id];
    return studentClassTaskView(
      t,
      st,
      studentSubmissionCounts[t.id] || 0,
      studentDraftCounts[t.id] || 0,
    );
  });

  let members: Array<{ student_id: string; student_name: string; joined_at: string }> | undefined;
  let teacher_name: string | null = null;
  if (isOwner) {
    const { data: rows } = await supabase
      .from('class_members')
      .select('student_id, joined_at')
      .eq('class_id', idParam)
      .order('joined_at', { ascending: true });
    const studentIds = (rows || []).map(r => r.student_id);
    const ids = [...studentIds];
    if (cls.teacher_id) ids.push(cls.teacher_id);
    const userInfo = await getUserInfoBatch(supabase, ids);
    members = (rows || []).map(r => ({
      student_id: r.student_id,
      student_name: userInfo[r.student_id]?.name || 'Unknown',
      joined_at: r.joined_at,
    }));
    teacher_name = userInfo[cls.teacher_id]?.name || null;
  } else {
    teacher_name = await nameFor(supabase, cls.teacher_id);
  }

  return res.status(200).json({
    class: { ...cls, teacher_name },
    role: isOwner ? 'teacher' : 'student',
    tasks: scrubbedTasks,
    members,
  });
}

async function listForUser(
  res: VercelResponse,
  userId: string,
  supabase: any,
  teacherAccess: boolean,
) {
  // Owned classes + memberships are independent — fetch in parallel.
  const [ownedRes, membershipsRes] = await Promise.all([
    teacherAccess
      ? supabase.from('classes').select('*').eq('teacher_id', userId).order('created_at', { ascending: false })
      : Promise.resolve({ data: [] as any[], error: null }),
    supabase.from('class_members').select('class_id, joined_at').eq('student_id', userId),
  ]);
  if (ownedRes.error) throw ownedRes.error;
  const owned = ownedRes.data;
  const memberships = membershipsRes.data;
  const memberIds = (memberships || []).map((m: any) => m.class_id);

  let joined: any[] = [];
  if (memberIds.length > 0) {
    const { data: rows } = await supabase
      .from('classes').select('*').in('id', memberIds);
    joined = rows || [];
  }

  const allClassIds = [ ...((owned || []) as any[]).map(c => c.id), ...joined.map(c => c.id) ];
  const taskCountMap: Record<string, { total: number; published: number }> = {};
  const memberCountMap: Record<string, number> = {};
  let allTasksByClass: Record<string, any[]> = {};
  if (allClassIds.length > 0) {
    // Tasks + member counts are independent — fetch in parallel.
    const [tasksRes, membersRes] = await Promise.all([
      supabase
        .from('tasks')
        .select('id, class_id, title, question, task_type, task_mode, completion_only, total_marks, due_date, published_at, created_at')
        .in('class_id', allClassIds)
        .order('created_at', { ascending: false }),
      supabase.from('class_members').select('class_id').in('class_id', allClassIds),
    ]);
    (tasksRes.data || []).forEach((t: any) => {
      const agg = taskCountMap[t.class_id] || { total: 0, published: 0 };
      agg.total++;
      if (t.published_at) agg.published++;
      taskCountMap[t.class_id] = agg;
      if (!allTasksByClass[t.class_id]) allTasksByClass[t.class_id] = [];
      allTasksByClass[t.class_id].push(t);
    });
    (membersRes.data || []).forEach((m: any) => {
      memberCountMap[m.class_id] = (memberCountMap[m.class_id] || 0) + 1;
    });
  }

  // Student's own submission counts + grading state by task_id, for inline indicators on the dashboard
  let myCounts: Record<string, number> = {};
  // Feedback drafts only — see studentDraftCounts above. Submit-for-marking
  // doesn't count toward the "X of 3 drafts" progress.
  let myDraftCounts: Record<string, number> = {};
  let myStateByTask: Record<string, { graded_at: string | null; total_mark: number | null; submitted_for_marking: boolean }> = {};
  const studentTaskIds: string[] = [];
  Object.values(allTasksByClass).forEach(ts => ts.forEach((t: any) => { if (t.published_at) studentTaskIds.push(t.id); }));

  // The teacher "to mark" scope — needed before the parallel fetch below.
  const toMarkByClass: Record<string, number> = {};
  const toMarkTasksByClass: Record<string, Set<string>> = {};
  const ownedTaskToClass: Record<string, string> = {};
  const ownedTaskIds: string[] = [];
  (owned || []).forEach((c: any) => {
    (allTasksByClass[c.id] || []).forEach((t: any) => {
      if (t.published_at) {
        ownedTaskIds.push(t.id);
        ownedTaskToClass[t.id] = c.id;
      }
    });
  });
  const joinedVisible = joined.filter(c => !c.archived_at);
  const joinedTeacherIds = [...new Set(joinedVisible.map((c: any) => c.teacher_id).filter(Boolean))] as string[];

  // My submissions, pending-marking rows, and teacher names are independent —
  // fetch all three in parallel.
  const [mySubsRes, pendingRes, teacherInfo] = await Promise.all([
    studentTaskIds.length > 0
      ? supabase
        .from('submissions')
        .select('task_id, graded_at, total_mark, submitted_for_marking')
        .eq('student_id', userId).in('task_id', studentTaskIds)
      : Promise.resolve({ data: [] as any[] }),
    ownedTaskIds.length > 0
      ? supabase
        .from('submissions')
        .select('task_id, student_id')
        .in('task_id', ownedTaskIds)
        .eq('submitted_for_marking', true)
        .is('graded_at', null)
      : Promise.resolve({ data: [] as any[] }),
    joinedTeacherIds.length > 0 ? getUserInfoBatch(supabase, joinedTeacherIds) : Promise.resolve({} as Record<string, any>),
  ]);

  if (studentTaskIds.length > 0) {
    const subs = mySubsRes.data;
    (subs || []).forEach((s: any) => {
      if (!s.task_id) return;
      myCounts[s.task_id] = (myCounts[s.task_id] || 0) + 1;
      if (!s.submitted_for_marking) {
        myDraftCounts[s.task_id] = (myDraftCounts[s.task_id] || 0) + 1;
      }
      const existing = myStateByTask[s.task_id];
      myStateByTask[s.task_id] = {
        graded_at: s.graded_at || existing?.graded_at || null,
        total_mark: s.graded_at && s.total_mark != null ? s.total_mark : (existing?.total_mark ?? null),
        submitted_for_marking: !!s.submitted_for_marking || !!existing?.submitted_for_marking,
      };
    });
  }

  // Teacher: per-class "to mark" — submissions submitted for marking but not yet
  // graded — so the dashboard can flag classes with new submissions. Also track
  // which task(s) they're for, so a single-task class can deep-link to it.
  if (ownedTaskIds.length > 0) {
    const pending = pendingRes.data;
    const seen = new Set<string>();  // dedupe to distinct (task, student)
    (pending || []).forEach((s: any) => {
      if (!s.task_id || !s.student_id) return;
      const key = s.task_id + '|' + s.student_id;
      if (seen.has(key)) return;
      seen.add(key);
      const cid = ownedTaskToClass[s.task_id];
      if (!cid) return;
      toMarkByClass[cid] = (toMarkByClass[cid] || 0) + 1;
      (toMarkTasksByClass[cid] || (toMarkTasksByClass[cid] = new Set())).add(s.task_id);
    });
  }

  const decorate = (c: any) => {
    // Latest published task date for the class — used by the dashboards
    // to sort classes with the most recently active class first.
    const tasks = allTasksByClass[c.id] || [];
    let lastTaskPublishedAt: string | null = null;
    for (const t of tasks) {
      if (t.published_at && (!lastTaskPublishedAt || t.published_at > lastTaskPublishedAt)) {
        lastTaskPublishedAt = t.published_at;
      }
    }
    const toMarkTasks = toMarkTasksByClass[c.id];
    return {
      ...c,
      task_count_total: taskCountMap[c.id]?.total || 0,
      task_count_published: taskCountMap[c.id]?.published || 0,
      member_count: memberCountMap[c.id] || 0,
      last_task_published_at: lastTaskPublishedAt,
      to_mark_count: toMarkByClass[c.id] || 0,
      // Deep-link target when a single task holds all the pending submissions.
      to_mark_task_id: (toMarkTasks && toMarkTasks.size === 1) ? Array.from(toMarkTasks)[0] : null,
    };
  };

  const joinedOut: any[] = joinedVisible.map((c: any) => {
    const tasks = (allTasksByClass[c.id] || [])
      .filter((t: any) => t.published_at)
      .map((t: any) => {
        const st = myStateByTask[t.id];
        return {
          ...t,
          my_submission_count: myCounts[t.id] || 0,
          my_feedback_draft_count: myDraftCounts[t.id] || 0,
          my_graded_at: st?.graded_at || null,
          my_total_mark: st?.total_mark ?? null,
          my_submitted_for_marking: !!st?.submitted_for_marking,
        };
      });
    return {
      ...decorate(c),
      teacher_name: teacherInfo[c.teacher_id]?.name || null,
      tasks,
    };
  });

  return res.status(200).json({
    owned: (owned || []).map(decorate),
    joined: joinedOut,
  });
}

async function handlePost(req: VercelRequest, res: VercelResponse) {
  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  const supabase = getSupabase();

  const action = (req.body?.action as string || '').trim();
  if (action === 'join')      return studentJoin(req, res, user.id, supabase);
  if (action === 'leave')     return studentLeave(req, res, user.id, supabase);
  if (!canManageClasses(user)) {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }
  if (action === 'archive')   return teacherArchive(req, res, user.id, supabase, new Date().toISOString());
  if (action === 'unarchive') return teacherArchive(req, res, user.id, supabase, null);

  // Default: create a class
  const { name, course } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Class name is required.' });
  }

  let code = generateCode();
  for (let i = 0; i < 5; i++) {
    const { data: existing } = await supabase.from('classes').select('code').eq('code', code).maybeSingle();
    if (!existing) break;
    code = generateCode();
  }

  const { data, error } = await supabase.from('classes').insert({
    code,
    teacher_id: user.id,
    name: String(name).trim(),
    course: course ? String(course).trim() : null,
  }).select('*').single();
  if (error) throw error;
  return res.status(200).json({ class: data });
}

async function studentJoin(req: VercelRequest, res: VercelResponse, userId: string, supabase: any) {
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'Class code is required.' });
  const { data: cls } = await supabase
    .from('classes').select('id, archived_at').eq('code', code).maybeSingle();
  if (!cls) return res.status(404).json({ error: 'No class found with that code.' });
  if (cls.archived_at) return res.status(400).json({ error: 'That class is archived and not accepting new students.' });

  const { error } = await supabase.from('class_members').upsert(
    { class_id: cls.id, student_id: userId },
    { onConflict: 'class_id,student_id' },
  );
  if (error) throw error;
  return res.status(200).json({ class_id: cls.id });
}

async function studentLeave(req: VercelRequest, res: VercelResponse, userId: string, supabase: any) {
  const classId = String(req.body?.class_id || '').trim();
  if (!classId) return res.status(400).json({ error: 'class_id is required.' });
  const { error } = await supabase.from('class_members')
    .delete().eq('class_id', classId).eq('student_id', userId);
  if (error) throw error;
  return res.status(200).json({ ok: true });
}

async function teacherArchive(req: VercelRequest, res: VercelResponse, userId: string, supabase: any, archivedAt: string | null) {
  const classId = String(req.body?.class_id || req.body?.id || '').trim();
  if (!classId) return res.status(400).json({ error: 'class_id is required.' });
  const { data: cls } = await supabase
    .from('classes').select('id, teacher_id').eq('id', classId).maybeSingle();
  if (!cls) return res.status(404).json({ error: 'Class not found.' });
  if (cls.teacher_id !== userId) return res.status(403).json({ error: 'You can only modify your own classes.' });
  const { error } = await supabase.from('classes').update({ archived_at: archivedAt }).eq('id', classId);
  if (error) throw error;
  return res.status(200).json({ ok: true });
}

async function handleUpdate(req: VercelRequest, res: VercelResponse) {
  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if (!canManageClasses(user)) {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }
  const { id, name, course } = req.body || {};
  if (!id) return res.status(400).json({ error: 'Class id is required.' });

  const supabase = getSupabase();
  const { data: existing } = await supabase
    .from('classes').select('teacher_id').eq('id', id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'Class not found.' });
  if (existing.teacher_id !== user.id) return res.status(403).json({ error: 'You can only update your own classes.' });

  const patch: any = {};
  if (typeof name === 'string' && name.trim()) patch.name = name.trim();
  if (typeof course === 'string') patch.course = course.trim() || null;
  if (Object.keys(patch).length === 0) return res.status(400).json({ error: 'Nothing to update.' });

  const { error } = await supabase.from('classes').update(patch).eq('id', id);
  if (error) throw error;
  return res.status(200).json({ ok: true });
}

async function handleDelete(req: VercelRequest, res: VercelResponse) {
  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if (!canManageClasses(user)) {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }
  const id = String(req.body?.id || '').trim();
  if (!id) return res.status(400).json({ error: 'Class id is required.' });

  const supabase = getSupabase();
  const { data: existing } = await supabase
    .from('classes').select('teacher_id').eq('id', id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'Class not found.' });
  if (existing.teacher_id !== user.id) return res.status(403).json({ error: 'You can only delete your own classes.' });

  const { data: taskIds } = await supabase.from('tasks').select('id').eq('class_id', id);
  const ids = (taskIds || []).map((t: any) => t.id);
  if (ids.length > 0) {
    // Mark the cached longitudinal profile of every affected student stale BEFORE
    // deleting their submissions — otherwise the profile keeps describing work
    // that no longer exists (profileNeedsRegen can't detect deletions on its own).
    const { data: affected } = await supabase
      .from('submissions').select('student_id').in('task_id', ids).not('student_id', 'is', null);
    const studentIds = [...new Set((affected || []).map((s: any) => s.student_id).filter(Boolean))];
    if (studentIds.length > 0) {
      await supabase
        .from('student_profile_synthesis').update({ stale: true }).in('student_id', studentIds);
    }
    await supabase.from('submissions').delete().in('task_id', ids);
    await supabase.from('tasks').delete().in('id', ids);
  }
  await supabase.from('class_members').delete().eq('class_id', id);
  const { error } = await supabase.from('classes').delete().eq('id', id);
  if (error) throw error;
  return res.status(200).json({ ok: true });
}
