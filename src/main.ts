import './shared/fonts';
import './shared/styles.css';
import './app.css';
import { sb, whoami, errText, type Whoami, can } from './shared/supabase';
import { requireSession, signOut, notice, ensureMfa } from './shared/auth';
import { h, mount, toast, fmtDate, fmtDateTime } from './shared/ui';
import QRCode from 'qrcode';
import { t, lang } from './shared/i18n';
import { shell, card, field, sheet } from './shared/shell';
import { navGroups } from './shared/nav';
import { tx, type TKey } from './text';
import { lessonPlayer, lessonEditor, lessonCard, loadLesson, stopPlayers, closeEditor, forgetPlayer, lx, type Lesson, type LessonInfo } from './lesson';

type Course = { id: string; code: string; title: string; title_th: string | null; kind: string; category: string; description: string | null; link: string | null;
  hours: number | null; provider: string | null; pass_mark: number | null; active: boolean; open_n: number; overdue_n: number; done_n: number; rules_n: number;
  material_path: string | null; self_paced: boolean; quiz_size: number | null; max_attempts: number | null; questions_n: number; featured: boolean };
type Rule = { id: string; course_id: string | null; path_id: string | null; path_title: string | null; scope: 'everyone' | 'unit' | 'position' | 'joiners'; unit_id: string | null; unit_name: string | null; position: string | null;
  due_days: number; repeat_months: number | null; starts_on: string; active: boolean; note: string | null; assigned_n: number };
type Asg = { id: string; course_id: string; course_code: string; course_title: string; course_title_th: string | null; course_kind: string; category: string; course_link: string | null;
  hours: number | null; employee_id: string; employee_no: string | null; full_name: string; position: string | null; unit_id: string | null; unit_name: string | null;
  supervisor_id: string | null; rule_id: string | null; due_on: string; status: 'assigned' | 'done' | 'waived' | 'cancelled'; completed_on: string | null;
  result: string | null; score: number | null; note: string | null; recorded_by_name: string | null; recorded_at: string | null };
type Person = { id: string; employee_no: string | null; full_name: string; position: string | null; unit_id: string | null; unit_name: string | null; supervisor_id: string | null; status: string };
type Unit = { id: string; code: string; name: string; parent_id: string | null };

const TABS = ['dashboard', 'work', 'mine', 'center', 'team', 'courses', 'sessions', 'records', 'licences', 'reports'] as const;
type Tab = typeof TABS[number];
const KINDS = ['classroom', 'online', 'on_the_job', 'external'];
const CATS = ['security_awareness', 'safety', 'compliance', 'onboarding', 'skills', 'leadership', 'other'];

const root = document.getElementById('app')!;
let me: Whoami;
/** The page in the address: Self/Team in the menu opens the overview, shown as #team (old #dashboard links still work). */
const hashKey = () => { const k = location.hash.slice(1); return k === 'team' ? 'dashboard' : k; };
let tab: Tab = (TABS as readonly string[]).includes(hashKey()) ? hashKey() as Tab : 'dashboard';
let courses: Course[] = [], rules: Rule[] = [], asgs: Asg[] = [], people: Person[] = [], units: Unit[] = [];
let courseOpen: Course | null = null;
let lessonEdit: Course | null = null;
let lessonInfos: LessonInfo[] = [];
const lessonData = new Map<string, Lesson | null>();
const lessonOf = (id: string) => lessonInfos.find((x) => x.course_id === id);
let rStatus: 'open' | 'overdue' | 'done' | 'all' = 'open', rCourse = '', rUnit = '', rq = '';
const picked = new Set<string>();

const role = () => (me.access.admin ? 'admin' : me.access.training ?? '');
// what the person may do here (Admin > Users Management > Roles & rights)
const may = (r: string) => can(me, 'training', r);
const isTeam = () => Boolean(role());
const myId = () => me.employee!.id;
const hasReports = () => people.some((p) => p.supervisor_id === myId());
const opt = (v: string, label: string, sel = false) => h('option', { value: v, selected: sel || undefined }, label);
const d = (iso: string | null) => (iso ? fmtDate(iso.slice(0, 10), lang) : '');
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (n: number) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const cTitle = (c: { title?: string; title_th?: string | null; course_title?: string; course_title_th?: string | null }) =>
  (lang === 'th' && (c.title_th ?? c.course_title_th)) || c.title || c.course_title || '';
const late = (a: Asg) => a.status === 'assigned' && a.due_on < today();
const kpi = (v: string | number, l: string, tone = '', go?: () => void) =>
  h(go ? 'button' : 'div', { class: `kpi ${tone}`, onclick: go }, h('div', { class: 'v' }, v), h('div', { class: 'l' }, l));
const pct = (a: number, b: number) => (b ? Math.round(a / b * 100) + '%' : '—');
const goTab = (k: Tab) => { tab = k; courseOpen = null; lessonEdit = null; closeEditor(); stopPlayers(); sesOpen = null; learnOpen = null; pathOpen = null; picked.clear(); history.replaceState(null, '', '#' + k); render(); };
const statusPill = (a: Asg) => h('span', { class: `pill ${a.status === 'done' ? 'grn' : late(a) ? 'red' : a.status === 'assigned' ? 'amb' : ''}` },
  a.status === 'assigned' ? (late(a) ? tx('overdue') : a.result === 'failed' ? tx('failedRetake') : tx('st_assigned')) : a.status === 'done' ? tx(a.result === 'attended' ? 'res_attended' : 'res_passed') : tx(('st_' + a.status) as TKey));
const mineOpen = () => asgs.filter((a) => a.employee_id === myId() && a.status === 'assigned');
const teamLate = () => asgs.filter((a) => a.supervisor_id === myId() && late(a));
const dueCount = () => mineOpen().filter((a) => a.due_on <= addDays(7)).length + (hasReports() ? teamLate().length : 0) + myLicAlerts().length + toCheck().length + toClose().length + myAcksDue().length;

async function rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) { toast(errText(error), 'err'); throw error; }
  return data as T;
}

async function start() {
  await requireSession(root);
  try { me = await whoami(); } catch (e) { notice(root, tx('title'), errText(e)); return; }
  if (!me.employee) { notice(root, tx('title'), t('notLinked'), h('button', { class: 'go', onclick: signOut }, t('signOut'))); return; }
  await loadAll();
  if (!isTeam() && ['courses', 'sessions', 'records', 'licences'].includes(tab)) tab = 'mine';
  if (!isTeam() && tab === 'dashboard' && !hasReports()) tab = 'mine';
  const lh = location.hash.match(/^#learn-([0-9a-f-]{36})$/);
  if (lh) { learnOpen = courses.find((c) => c.id === lh[1]) ?? null; tab = 'mine'; }
  render();
}

async function loadAll() {
  const [c, r, a, p, u, li, st, ss, sp, si, qq, rr, pp, ak, vw, lz, es] = await Promise.all([
    sb.from('trn_courses').select('*').order('code'),
    isTeam() ? sb.from('trn_rules').select('*').order('created_at') : Promise.resolve({ data: [], error: null }),
    sb.from('trn_assignments').select('*').order('due_on').limit(20000),
    sb.rpc('trn_people'),
    isTeam() ? sb.from('units').select('id, code, name, parent_id').eq('active', true).order('code') : Promise.resolve({ data: [], error: null }),
    sb.from('trn_licences').select('*').in('status', ['to_check', 'verified', 'rejected']).order('expires_on').limit(10000),
    sb.rpc('trn_settings'),
    sb.from('trn_sessions').select('*').order('starts_at', { ascending: false }).limit(1000),
    sb.from('trn_session_people').select('*').limit(20000),
    isTeam() ? sb.from('sites').select('id, code, name').order('code') : Promise.resolve({ data: [], error: null }),
    may('lesson.edit') ? sb.from('trn_questions_admin').select('*').limit(5000) : Promise.resolve({ data: [], error: null }),
    sb.from('trn_resources').select('*').order('title'),
    sb.from('trn_paths').select('*').order('title'),
    sb.from('trn_acks').select('resource_id, version, employee_id, acked_at, full_name').limit(50000),
    sb.from('trn_views').select('kind, item_id, employee_id, first_at, last_at, opens').limit(50000),
    sb.from('trn_lessons').select('*'),
    isTeam() ? sb.from('trn_egrc_sends').select('*').order('sent_at', { ascending: false }).limit(500) : Promise.resolve({ data: [], error: null }),
  ]);
  for (const x of [c, r, a, p, u, li, st, ss, sp, si, qq, rr, pp, ak, vw, lz, es]) if (x.error) throw x.error;
  lessonInfos = lz.data as LessonInfo[];
  courses = c.data as Course[]; rules = r.data as Rule[]; asgs = a.data as Asg[]; people = (p.data as Person[]).filter((x) => x.status === 'active'); units = u.data as Unit[]; lics = li.data as Lic[]; questions = qq.data as Question[]; resources = rr.data as Res[]; paths = pp.data as Path[]; acks = ak.data as Ack[]; views = vw.data as View[]; sends = es.data as Send[];
  if (pathOpen) pathOpen = paths.find((x) => x.id === pathOpen!.id) ?? null; if (learnOpen) learnOpen = courses.find((x) => x.id === learnOpen!.id) ?? null;
  sess = ss.data as Ses[]; sesP = sp.data as SesP[]; sites = si.data as Site[];
  if (sesOpen) sesOpen = sess.find((x) => x.id === sesOpen!.id) ?? null;
  remindDays = Number((st.data as { remind_days?: number } | null)?.remind_days ?? 60);
  if (courseOpen) courseOpen = courses.find((x) => x.id === courseOpen!.id) ?? null;
  if (lessonEdit) lessonEdit = courses.find((x) => x.id === lessonEdit!.id) ?? null;
}
async function refresh() { await loadAll(); render(); }

function render() {
  const tabs = TABS.filter((k) => !['dashboard', 'work'].includes(k) && (k !== 'team' || hasReports()) && (!['courses', 'sessions', 'records', 'licences', 'reports'].includes(k) || isTeam()));
  const view = shell({
    root, active: tab === 'dashboard' ? 'dash' : tab === 'work' ? 'work' : 'trn', brand: tx('title'),
    groups: navGroups(me, '../', { dash: { href: undefined, onclick: () => goTab('dashboard') }, work: { href: undefined, onclick: () => goTab('work'), count: dueCount() || undefined } }),
    title: lessonEdit ? `${lessonEdit.code} · ${lx('edLesson')}` : learnOpen ? cTitle(learnOpen) : sesOpen ? `${sesOpen.ref} · ${cTitle(sesOpen)}` : courseOpen ? `${courseOpen.code} · ${cTitle(courseOpen)}` : tx(tab), crumb: tx('title'), user: me.employee?.email ?? '', onLang: render, tab,
    acts: tab === 'courses' && !courseOpen && may('course.edit') ? [h('button', { class: 'btn p', onclick: () => editCourse() }, '+ ' + tx('newCourse'))] : [],
    tabs: tabs.map((k) => ({ key: k, label: tx(k), onclick: () => goTab(k) })),
  });
  if (!learnOpen) stopPlayers();
  mount(view, lessonEdit ? editorView(lessonEdit) : learnOpen ? learnView(learnOpen) : sesOpen ? sessionView(sesOpen) : tab === 'sessions' ? sessionsView() : courseOpen ? courseView(courseOpen) : tab === 'dashboard' ? dashboardView() : tab === 'work' ? workView() : tab === 'mine' ? mineView()
    : tab === 'team' ? teamView() : tab === 'courses' ? coursesView() : tab === 'licences' ? licencesView() : tab === 'center' ? centerView() : tab === 'reports' ? reportsView() : recordsView());
}

// ---------- dashboard ----------
function dashboardView() {
  const scope = isTeam() ? asgs : asgs.filter((a) => a.supervisor_id === myId() || a.employee_id === myId());
  const open = scope.filter((a) => a.status === 'assigned'), overdue = open.filter(late);
  const month = today().slice(0, 7);
  const doneMonth = scope.filter((a) => a.status === 'done' && a.completed_on?.slice(0, 7) === month);
  const live = scope.filter((a) => ['assigned', 'done'].includes(a.status));
  const byUnit = [...new Set(live.map((a) => a.unit_name ?? '—'))].map((u) => { const ls = live.filter((a) => (a.unit_name ?? '—') === u);
    return { u, n: ls.length, done: ls.filter((a) => a.status === 'done').length, late: ls.filter(late).length }; }).sort((a, b) => b.late - a.late || a.u.localeCompare(b.u));
  const bar = (label: string, done: number, n: number, extra: string) => h('li', null, h('div', { class: 'grow' }, h('div', null, label, h('span', { class: 'xs mut' }, ` · ${done}/${n}${extra}`)),
    h('div', { class: 'bar' }, h('i', { 'data-w': String(n ? Math.round(done / n * 100) : 0) }))));
  const out = [
    h('div', { class: 'kpis' },
      kpi(open.length, tx('kpiOpen'), '', isTeam() ? () => { rStatus = 'open'; goTab('records'); } : undefined),
      kpi(overdue.length, tx('kpiOverdue'), overdue.length ? 'red' : '', isTeam() ? () => { rStatus = 'overdue'; goTab('records'); } : undefined),
      kpi(doneMonth.length, tx('kpiDoneMonth'), 'grn'),
      kpi(pct(live.filter((a) => a.status === 'done').length, live.length), tx('kpiRate')),
      isTeam() ? kpi(courses.filter((c) => c.active).length, tx('kpiCourses'), '', () => goTab('courses')) : null),
    h('div', { class: 'grid2' },
      card(tx('byCourse'), courses.filter((c) => c.open_n + c.done_n).length ? h('ul', { class: 'list' }, courses.filter((c) => c.open_n + c.done_n).map((c) => {
        const ls = live.filter((a) => a.course_id === c.id);
        return bar(`${c.code} · ${cTitle(c)}`, ls.filter((a) => a.status === 'done').length, ls.length, ls.filter(late).length ? ` · ${ls.filter(late).length} ${tx('overdueLow')}` : '');
      })) : h('div', { class: 'empty' }, tx('nothing')), { flush: true }),
      card(tx('byUnit'), byUnit.length ? h('ul', { class: 'list' }, byUnit.map((x) => bar(x.u, x.done, x.n, x.late ? ` · ${x.late} ${tx('overdueLow')}` : ''))) : h('div', { class: 'empty' }, tx('nothing')), { flush: true })),
  ];
  requestAnimationFrame(() => document.querySelectorAll<HTMLElement>('.bar i').forEach((i) => { i.style.width = (i.dataset.w ?? '0') + '%'; }));
  return out;
}

// ---------- my work, mine, team ----------
function asgList(list: Asg[], o: { who?: boolean; course?: boolean; pick?: boolean } = {}) {
  if (!list.length) return h('div', { class: 'empty' }, tx('nothing'));
  return h('ul', { class: 'list' }, list.map((a) => {
    const cb = o.pick && a.status === 'assigned' ? h('input', { type: 'checkbox', checked: picked.has(a.id) || undefined,
      onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) picked.add(a.id); else picked.delete(a.id); render(); } }) : null;
    return h('li', { class: isTeam() ? 'r' : '', onclick: isTeam() ? (e: Event) => { if (!['INPUT', 'A', 'BUTTON'].includes((e.target as HTMLElement).tagName)) showAsg(a); } : undefined },
      cb,
      h('div', { class: 'grow' },
        h('div', null, o.who !== false ? [h('b', null, a.full_name), a.unit_name ? ` · ${a.unit_name}` : ''] : null, o.course !== false ? [o.who !== false ? ' · ' : '', h('span', { class: 'ref' }, a.course_code), ' ', cTitle(a)] : null),
        h('div', { class: 'xs mut' }, [a.status === 'assigned' ? `${tx('due')} ${d(a.due_on)}` : a.completed_on ? `${tx('doneOn')} ${d(a.completed_on)}` : null,
          a.score != null ? `${a.score}%` : null, a.hours ? `${a.hours} ${tx('hoursShort')}` : null, a.note].filter(Boolean).join(' · '))),
      a.employee_id === myId() ? learnBtn(a) : null,
      statusPill(a));
  }));
}

function workView() {
  const mine = mineOpen().filter((a) => a.due_on <= addDays(30));
  const team = hasReports() ? teamLate() : [];
  const toRecord = isTeam() ? asgs.filter(late) : [];
  const ml = myLicAlerts(), tl = hasReports() ? teamLicAlerts() : [], tc = toCheck(), cl = toClose();
  const ms = mySes().filter((x) => x.s.status === 'planned' && x.s.ends_at >= nowIso()).map((x) => x.s);
  if (!mine.length && !team.length && !toRecord.length && !ml.length && !tl.length && !tc.length && !cl.length && !ms.length && !myAcksDue().length) return h('div', { class: 'empty' }, tx('allClear'));
  return [
    myAcksDue().length ? card(`${tx('toConfirm')} (${myAcksDue().length})`, h('ul', { class: 'list' }, myAcksDue().map(resTile)), { flush: true }) : null,
    cl.length ? card(`${tx('sesToClose')} (${cl.length})`, sesList(cl), { flush: true }) : null,
    ms.length ? card(`${tx('mySessions')} (${ms.length})`, sesList(ms), { flush: true }) : null,
    ml.length ? card(`${tx('yourLicences')} (${ml.length})`, licList(ml, false), { flush: true }) : null,
    tc.length ? card(`${tx('licToCheck')} (${tc.length})`, licList(tc), { flush: true }) : null,
    mine.length ? card(`${tx('yourTraining')} (${mine.length})`, asgList(mine, { who: false }), { flush: true }) : null,
    tl.length ? card(`${tx('teamLicences')} (${tl.length})`, licList(tl), { flush: true }) : null,
    team.length ? card(`${tx('teamOverdue')} (${team.length})`, asgList(team), { flush: true }) : null,
    toRecord.length ? card(`${tx('allOverdue')} (${toRecord.length})`, asgList(toRecord.slice(0, 50)), { flush: true, acts: [h('button', { class: 'btn sm', onclick: () => { rStatus = 'overdue'; goTab('records'); } }, tx('seeAll'))] }) : null,
  ];
}

function mineView() {
  const mine = asgs.filter((a) => a.employee_id === myId());
  const open = mine.filter((a) => a.status === 'assigned'), done = mine.filter((a) => a.status !== 'assigned').sort((a, b) => (b.completed_on ?? '').localeCompare(a.completed_on ?? ''));
  const ms = mySes().sort((a, b) => b.s.starts_at.localeCompare(a.s.starts_at));
  const selfC = courses.filter((c) => c.active && c.self_paced && c.questions_n && !asgs.some((a) => a.course_id === c.id && a.employee_id === myId() && a.status === 'assigned'));
  return [h('div', { class: 'banner info' }, tx('mineHelp')),
    h('div', { class: 'kpis' }, kpi(`${hoursThisYear(myId())} ${tx('hoursShort')}`, tx('myHours'), 'grn'), kpi(open.length, tx('toDo'), open.some(late) ? 'red' : ''), kpi(myAcksDue().length, tx('toConfirm'), myAcksDue().length ? 'amb' : '', () => goTab('center'))),
    myAcksDue().length ? card(`${tx('toConfirm')} (${myAcksDue().length})`, h('ul', { class: 'list' }, myAcksDue().map(resTile)), { flush: true }) : null,
    selfC.length ? card(tx('selfCourses'), h('ul', { class: 'list' }, selfC.map((c) => h('li', null, h('div', { class: 'grow' }, h('div', null, cTitle(c)), h('div', { class: 'xs mut' }, [tx(('cat_' + c.category) as TKey), c.hours ? `${c.hours} ${tx('hoursShort')}` : null].filter(Boolean).join(' · '))),
      asgs.some((a) => a.course_id === c.id && a.employee_id === myId() && a.status === 'done') ? h('span', { class: 'pill grn' }, tx('res_passed')) : null,
      h('button', { class: 'btn sm', onclick: () => openCourse(c) }, tx('startLearning'))))), { flush: true }) : null,
    ms.length ? card(tx('mySessions'), h('ul', { class: 'list' }, ms.map(({ p, s: x }) => h('li', null, h('div', { class: 'grow' }, h('div', null, h('b', null, cTitle(x)), ` · ${dt(x.starts_at)}`),
      h('div', { class: 'xs mut' }, [x.place, x.site_name, x.trainer].filter(Boolean).join(' · '))), ...joinBtns(x, p), p.result ? h('span', { class: 'pill' }, tx(('res_' + p.result) as TKey)) : p.checked_in_at ? h('span', { class: 'pill grn' }, tx('inWord')) : sesPill(x)))), { flush: true }) : null,
    card(`${tx('toDo')} (${open.length})`, asgList(open, { who: false }), { flush: true }),
    card(`${tx('history')} (${done.length})`, asgList(done, { who: false }), { flush: true }),
    card(tx('myLicences'), licList(lics.filter((l) => l.employee_id === myId()), false), { flush: true, acts: [h('button', { class: 'btn sm p', onclick: () => editLic() }, '+ ' + tx('addMyLicence'))] })];
}

function teamView() {
  const team = people.filter((p) => p.supervisor_id === myId());
  return team.map((p) => {
    const ls = asgs.filter((a) => a.employee_id === p.id && ['assigned', 'done'].includes(a.status));
    const pl = lics.filter((l) => l.employee_id === p.id);
    return card(`${p.full_name}${p.position ? ' · ' + p.position : ''}`, [asgList(ls, { who: false }), ...(pl.length ? [licList(pl, false)] : [])], { flush: true,
      acts: [h('span', { class: 'xs mut' }, `${hoursThisYear(p.id)} ${tx('hoursShort')} · ${ls.filter((a) => a.status === 'done').length}/${ls.length}${ls.some(late) ? ' · ' + ls.filter(late).length + ' ' + tx('overdueLow') : ''}`)] });
  });
}

// ---------- courses ----------
function coursesView() {
  if (!courses.length) return [h('div', { class: 'banner info' }, tx('coursesHelp')), h('div', { class: 'empty' }, tx('noCourses'))];
  return [h('div', { class: 'banner info' }, tx('coursesHelp')),
    card(null, h('ul', { class: 'list' }, courses.map((c) => h('li', { class: 'r', onclick: () => { courseOpen = c; picked.clear(); render(); } },
      h('div', { class: 'grow' }, h('div', null, h('span', { class: 'ref' }, c.code), ' ', h('b', null, cTitle(c)), !c.active ? [' ', h('span', { class: 'pill' }, tx('inactive'))] : null),
        h('div', { class: 'xs mut' }, [tx(('cat_' + c.category) as TKey), tx(('k_' + c.kind) as TKey), c.hours ? `${c.hours} ${tx('hoursShort')}` : null,
          `${c.rules_n} ${tx('rulesN')}`, `${c.done_n} ${tx('doneN')}`, `${c.open_n} ${tx('openN')}`].filter(Boolean).join(' · '))),
      c.overdue_n ? h('span', { class: 'pill red' }, `${c.overdue_n} ${tx('overdueLow')}`) : null))), { flush: true })];
}

const scopeText = (r: Rule) => r.scope === 'everyone' ? tx('sc_everyone') : r.scope === 'joiners' ? `${tx('sc_joiners')} ${d(r.starts_on)}`
  : r.scope === 'unit' ? `${tx('sc_unit')}: ${r.unit_name ?? '—'}` : `${tx('sc_position')}: ${r.position}`;

function courseView(c: Course) {
  const ls = asgs.filter((a) => a.course_id === c.id);
  const open = ls.filter((a) => a.status === 'assigned'), done = ls.filter((a) => a.status !== 'assigned');
  const rs = rules.filter((r) => r.course_id === c.id);
  const rowsC: [string, string | null][] = [[tx('category'), tx(('cat_' + c.category) as TKey)], [tx('kind'), tx(('k_' + c.kind) as TKey)], [tx('hours'), c.hours != null ? String(c.hours) : null],
    [tx('provider'), c.provider], [tx('passMark'), c.pass_mark != null ? c.pass_mark + '%' : null], [tx('link'), c.link], [tx('description'), c.description],
    [tx('reading'), c.material_path ? tx('attached') : null], [tx('selfPaced'), c.self_paced ? tx('yesWord') : null], [tx('quizSize'), c.quiz_size ? String(c.quiz_size) : null], [tx('maxAttempts'), c.max_attempts ? String(c.max_attempts) : null]];
  const sel = open.filter((a) => picked.has(a.id));
  return [
    h('div', { class: 'filters' }, h('button', { class: 'btn', onclick: () => { courseOpen = null; picked.clear(); render(); } }, '← ' + tx('courses')),
      may('course.edit') ? h('button', { class: 'btn', onclick: () => editCourse(c) }, t('edit')) : null,
      may('course.edit') ? h('button', { class: 'btn d', onclick: () => delCourse(c) }, tx('delete')) : null,
      may('rule.edit') && c.active ? h('button', { class: 'btn', onclick: () => editRule(c) }, '+ ' + tx('addRule')) : null,
      c.active ? h('button', { class: 'btn', onclick: () => assignPeople(c) }, '+ ' + tx('assignPeople')) : null,
      c.active ? h('button', { class: 'btn', onclick: () => editSession(undefined, c.id) }, '+ ' + tx('newSession')) : null),
    c.category === 'security_awareness' ? h('div', { class: 'banner info' }, tx('awarenessNote')) : null,
    h('div', { class: 'grid2' },
      card(tx('details'), h('dl', { class: 'dl' }, rowsC.filter(([, v]) => v).flatMap(([a, b]) => [h('dt', null, a), h('dd', null, b as string)]))),
      card(`${tx('rules')} (${rs.length})`, rs.length ? h('ul', { class: 'list' }, rs.map((r) => h('li', { class: may('rule.edit') ? 'r' : '', onclick: may('rule.edit') ? () => editRule(c, r) : undefined },
        h('div', { class: 'grow' }, h('div', null, scopeText(r), !r.active ? [' ', h('span', { class: 'pill' }, tx('stopped'))] : null),
          h('div', { class: 'xs mut' }, [`${tx('dueWithin')} ${r.due_days} ${tx('daysWord')}`, r.repeat_months ? `${tx('repeatEvery')} ${r.repeat_months} ${tx('monthsWord')}` : tx('once'),
            `${r.assigned_n} ${tx('assignedN')}`, r.note].filter(Boolean).join(' · ')))))) : h('div', { class: 'empty' }, tx('noRules')), { flush: true })),
    may('lesson.edit') ? lessonCard(lessonOf(c.id), () => openEditor(c), () => { openCourse(c); }) : null,
    may('lesson.edit') ? questionsCard(c) : null,
    card(`${tx('stillToDo')} (${open.length})`, asgList(open, { course: false, pick: true }), { flush: true,
      acts: open.length ? [h('button', { class: 'btn sm', onclick: () => { if (sel.length === open.length) picked.clear(); else open.forEach((a) => picked.add(a.id)); render(); } }, sel.length === open.length ? tx('pickNone') : tx('pickAll')),
        h('button', { class: 'btn sm p', disabled: !sel.length || undefined, onclick: () => recordResults(sel) }, `${tx('recordResults')}${sel.length ? ' (' + sel.length + ')' : ''}`)] : [] }),
    card(`${tx('history')} (${done.length})`, asgList(done.sort((a, b) => (b.completed_on ?? '').localeCompare(a.completed_on ?? '')).slice(0, 200), { course: false }), { flush: true }),
  ];
}

function editCourse(c?: Course) {
  const title = h('input', { required: true, value: c?.title ?? '' }) as HTMLInputElement;
  const titleTh = h('input', { value: c?.title_th ?? '' }) as HTMLInputElement;
  const kind = h('select', null, KINDS.map((k) => opt(k, tx(('k_' + k) as TKey), k === (c?.kind ?? 'classroom')))) as HTMLSelectElement;
  const cat = h('select', null, CATS.map((k) => opt(k, tx(('cat_' + k) as TKey), k === (c?.category ?? 'skills')))) as HTMLSelectElement;
  const hours = h('input', { type: 'number', min: 0, step: 0.5, value: c?.hours ?? '' }) as HTMLInputElement;
  const provider = h('input', { value: c?.provider ?? '', placeholder: tx('providerHint') }) as HTMLInputElement;
  const pass = h('input', { type: 'number', min: 0, max: 100, value: c?.pass_mark ?? '', placeholder: tx('passHint') }) as HTMLInputElement;
  const link = h('input', { type: 'url', value: c?.link ?? '', placeholder: 'https://' }) as HTMLInputElement;
  const desc = h('textarea', { rows: 3 }, c?.description ?? '') as HTMLTextAreaElement;
  const active = h('input', { type: 'checkbox', checked: c ? c.active : true }) as HTMLInputElement;
  const selfP = h('input', { type: 'checkbox', checked: c?.self_paced ?? false }) as HTMLInputElement;
  const featC = h('input', { type: 'checkbox', checked: c?.featured ?? false }) as HTMLInputElement;
  const qsize = h('input', { type: 'number', min: 1, max: 100, value: c?.quiz_size ?? '', placeholder: tx('quizSizeHint') }) as HTMLInputElement;
  const maxA = h('input', { type: 'number', min: 1, max: 20, value: c?.max_attempts ?? '', placeholder: tx('maxAttemptsHint') }) as HTMLInputElement;
  const mat = h('input', { type: 'file', accept: 'application/pdf' }) as HTMLInputElement;
  const rmMat = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const { close } = sheet(c ? `${t('edit')} · ${c.code}` : tx('newCourse'), [
    h('div', { class: 'fg' }, field(tx('courseName'), title), field(tx('courseNameTh'), titleTh), field(tx('category'), cat), field(tx('kind'), kind),
      field(tx('hours'), hours), field(tx('provider'), provider), field(tx('passMark'), pass), field(tx('link'), link, { help: tx('linkHelp') }),
      c ? h('label', { class: 'chk' }, active, ' ', tx('activeCourse')) : null),
    field(tx('description'), desc, { full: true }),
    h('div', { class: 'dsec' }, tx('learningSec')),
    h('div', { class: 'fg' }, field(tx('reading'), mat, { help: c?.material_path ? tx('readingReplace') : tx('readingHelp') }),
      c?.material_path ? h('label', { class: 'chk' }, rmMat, ' ', tx('removeReading')) : null,
      field(tx('quizSize'), qsize, { help: tx('quizSizeHelp') }), field(tx('maxAttempts'), maxA),
      h('label', { class: 'chk' }, selfP, ' ', tx('selfPacedLabel')), h('label', { class: 'chk' }, featC, ' ', tx('showFeatured'))),
  ] as Node[], [h('button', { type: 'submit', class: 'btn p' }, t('save'))], async () => {
    if (!(await ensureMfa(root, render))) return;
    try {
      const f = mat.files?.[0];
      if (f && (f.type !== 'application/pdf' || f.size > 50e6)) { toast(tx('readingBad'), 'err'); return; }
      const p = { id: c?.id ?? '', title: title.value, title_th: titleTh.value, kind: kind.value, category: cat.value, hours: hours.value,
        provider: provider.value, pass_mark: pass.value, link: link.value, description: desc.value, active: active.checked, self_paced: selfP.checked, featured: featC.checked,
        quiz_size: qsize.value, max_attempts: maxA.value, remove_material: rmMat.checked };
      const r = await rpc<Course>('trn_course_save', { p });
      if (f) {
        const path = `${r.id}/${crypto.randomUUID()}.pdf`;
        const up = await sb.storage.from('trn-materials').upload(path, f, { contentType: 'application/pdf', upsert: false });
        if (up.error) { toast(errText(up.error), 'err'); return; }
        await rpc('trn_course_save', { p: { ...p, id: r.id, material_path: path, remove_material: false } });
      }
      close(); toast(tx('saved')); await loadAll(); courseOpen = courses.find((x) => x.id === r.id) ?? null; render();
    } catch { /* shown */ }
  });
}

function editRule(c: Course | Path, r?: Rule) {
  const isPath = 'course_ids' in c;
  const scope = h('select', null, ['everyone', 'unit', 'position', 'joiners'].map((s) => opt(s, tx(('sc_' + s) as TKey), s === (r?.scope ?? 'everyone')))) as HTMLSelectElement;
  const unit = h('select', null, units.map((u) => opt(u.id, `${u.code} · ${u.name}`, u.id === r?.unit_id))) as HTMLSelectElement;
  const positions = [...new Set(people.map((p) => p.position).filter((x): x is string => Boolean(x)))].sort();
  const pos = h('input', { list: 'trn-positions', value: r?.position ?? '' }) as HTMLInputElement;
  const posList = h('datalist', { id: 'trn-positions' }, positions.map((p) => h('option', { value: p })));
  const due = h('input', { type: 'number', min: 0, max: 730, required: true, value: r?.due_days ?? 30 }) as HTMLInputElement;
  const repeat = h('input', { type: 'number', min: 1, max: 120, value: r?.repeat_months ?? '', placeholder: tx('repeatHint') }) as HTMLInputElement;
  const starts = h('input', { type: 'date', value: r?.starts_on ?? today() }) as HTMLInputElement;
  const note = h('input', { value: r?.note ?? '' }) as HTMLInputElement;
  const active = h('input', { type: 'checkbox', checked: r ? r.active : true }) as HTMLInputElement;
  const fUnit = field(tx('unit'), unit, { help: tx('unitHelp') }), fPos = field(tx('position'), pos);
  const preview = h('div', { class: 'banner info' });
  const sync = () => {
    fUnit.hidden = scope.value !== 'unit'; fPos.hidden = scope.value !== 'position';
    const tree = (id: string): string[] => [id, ...units.filter((u) => u.parent_id === id).flatMap((u) => tree(u.id))];
    const set = scope.value === 'unit' ? new Set(tree(unit.value)) : null;
    const n = people.filter((p) => scope.value === 'everyone' || (set && p.unit_id && set.has(p.unit_id)) || (scope.value === 'position' && (p.position ?? '').trim().toLowerCase() === pos.value.trim().toLowerCase())).length;
    preview.textContent = scope.value === 'joiners' ? tx('joinersHelp') : tx('coversN').replace('{n}', String(n));
  };
  [scope, unit, pos].forEach((el) => el.addEventListener('input', sync)); sync();
  const { close } = sheet(`${r ? t('edit') : isPath ? tx('givePath') : tx('addRule')} · ${isPath ? rTitle(c as Path) : (c as Course).code}`, [posList, h('div', { class: 'mut sm' }, tx('ruleHelp')),
    h('div', { class: 'fg' }, field(tx('who'), scope), fUnit, fPos, field(tx('dueDays'), due, { help: tx('dueDaysHelp') }), field(tx('repeatMonths'), repeat, { help: tx('repeatHelp') }),
      field(tx('startsOn'), starts), field(tx('note'), note), r ? h('label', { class: 'chk' }, active, ' ', tx('ruleActive')) : null), preview] as Node[],
  [h('button', { type: 'submit', class: 'btn p' }, t('save')), r ? h('button', { type: 'button', class: 'btn d', onclick: () => { close(); delRule(r, isPath ? rTitle(c as Path) : (c as Course).code); } }, tx('delete')) : null].filter((b): b is HTMLButtonElement => Boolean(b)), async () => {
    if (!(await ensureMfa(root, render))) return;
    try {
      const x = await rpc<{ made: number }>('trn_rule_save', { p: { id: r?.id ?? '', course_id: isPath ? '' : c.id, path_id: isPath ? c.id : '', scope: scope.value, unit_id: unit.value, position: pos.value, due_days: due.value,
        repeat_months: repeat.value, starts_on: starts.value, note: note.value, active: active.checked } });
      close(); toast(tx('ruleSaved').replace('{n}', String(x.made))); await refresh();
    } catch { /* shown */ }
  });
}

function assignPeople(c: Course) {
  const chosen = new Set<string>();
  const has = new Set(asgs.filter((a) => a.course_id === c.id && a.status === 'assigned').map((a) => a.employee_id));
  const search = h('input', { type: 'search', placeholder: tx('searchPeople') }) as HTMLInputElement;
  const ul = h('ul', { class: 'list pick' });
  const draw = () => {
    const q = search.value.toLowerCase();
    ul.replaceChildren(...people.filter((p) => !q || [p.full_name, p.employee_no ?? '', p.unit_name ?? '', p.position ?? ''].some((v) => v.toLowerCase().includes(q))).map((p) => {
      const cb = h('input', { type: 'checkbox', checked: chosen.has(p.id) || undefined, disabled: has.has(p.id) || undefined }) as HTMLInputElement;
      cb.addEventListener('change', () => { if (cb.checked) chosen.add(p.id); else chosen.delete(p.id); });
      return h('li', null, h('label', { class: 'chk grow' }, cb, ' ', h('span', null, p.full_name, h('span', { class: 'xs mut' }, ` · ${[p.unit_name, p.position].filter(Boolean).join(' · ')}${has.has(p.id) ? ' · ' + tx('alreadyOpen') : ''}`))));
    }));
  };
  search.addEventListener('input', draw); draw();
  const due = h('input', { type: 'date', required: true, value: addDays(30) }) as HTMLInputElement;
  const note = h('input', { placeholder: tx('assignNoteHint') }) as HTMLInputElement;
  const { close } = sheet(`${tx('assignPeople')} · ${c.code}`, [h('div', { class: 'mut sm' }, tx('assignHelp')), search, ul, h('div', { class: 'fg' }, field(tx('dueOn'), due), field(tx('note'), note))] as Node[],
    [h('button', { type: 'submit', class: 'btn p' }, tx('assign'))], async () => {
      if (!chosen.size) { toast(tx('pickSomeone'), 'err'); return; }
      if (!(await ensureMfa(root, render))) return;
      try { const n = await rpc<number>('trn_assign', { p_course: c.id, p_people: [...chosen], p_due: due.value, p_note: note.value }); close(); toast(tx('assignedDone').replace('{n}', String(n))); await refresh(); } catch { /* shown */ }
    });
}

function recordResults(list: Asg[]) {
  const c = courses.find((x) => x.id === list[0]?.course_id);
  const on = h('input', { type: 'date', required: true, value: today(), max: today() }) as HTMLInputElement;
  const result = h('select', null, ['passed', 'attended', 'failed'].map((r) => opt(r, tx(('res_' + r) as TKey)))) as HTMLSelectElement;
  const score = h('input', { type: 'number', min: 0, max: 100, placeholder: c?.pass_mark != null ? `${tx('passMark')} ${c.pass_mark}%` : '' }) as HTMLInputElement;
  const note = h('input', { placeholder: tx('recordNoteHint') }) as HTMLInputElement;
  const names = new Set(list.map((a) => a.full_name));
  const { close } = sheet(`${tx('recordResults')} (${list.length})`, [h('div', { class: 'mut sm' }, [...names].slice(0, 12).join(', ') + (names.size > 12 ? ` +${names.size - 12}` : '')),
    h('div', { class: 'mut sm' }, tx('recordHelp')),
    h('div', { class: 'fg' }, field(tx('doneOn'), on), field(tx('result'), result), field(tx('score'), score, { help: tx('scoreHelp') }), field(tx('note'), note))] as Node[],
  [h('button', { type: 'submit', class: 'btn p' }, tx('save'))], async () => {
    if (!(await ensureMfa(root, render))) return;
    try { const n = await rpc<number>('trn_record', { p_ids: list.map((a) => a.id), p_on: on.value, p_result: result.value, p_score: score.value === '' ? null : Number(score.value), p_note: note.value });
      close(); picked.clear(); toast(tx('recordedN').replace('{n}', String(n))); await refresh(); } catch { /* shown */ }
  });
}

function showAsg(a: Asg) {
  const rows: [string, string | null][] = [[tx('person'), `${a.full_name}${a.employee_no ? ' · ' + a.employee_no : ''}`], [tx('unit'), a.unit_name], [tx('course'), `${a.course_code} · ${cTitle(a)}`],
    [tx('due'), d(a.due_on)], [tx('status'), statusPill(a).textContent], [tx('doneOn'), d(a.completed_on) || null], [tx('score'), a.score != null ? a.score + '%' : null],
    [tx('note'), a.note], [tx('recordedBy'), a.recorded_by_name ? `${a.recorded_by_name} · ${d(a.recorded_at)}` : null], [tx('source'), a.rule_id ? tx('fromRule') : tx('byHand')]];
  const why = h('input', { placeholder: tx('whyHint') }) as HTMLInputElement;
  const act = async (status: string) => {
    if (status !== 'assigned' && !why.value.trim()) { toast(tx('sayWhy'), 'err'); return; }
    if (!(await ensureMfa(root, render))) return;
    try { await rpc('trn_set_status', { p_id: a.id, p_status: status, p_note: why.value }); close(); toast(tx('saved')); await refresh(); } catch { /* shown */ }
  };
  const { close } = sheet(`${a.course_code} · ${a.full_name}`, [h('dl', { class: 'dl' }, rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v as string)])),
    may('assignment.manage') ? field(tx('whyChange'), why, { full: true }) : null] as Node[], [
    a.status === 'assigned' ? h('button', { type: 'button', class: 'btn p', onclick: () => { close(); recordResults([a]); } }, tx('recordResults')) : null,
    may('assignment.manage') && a.status === 'assigned' ? h('button', { type: 'button', class: 'btn', onclick: () => act('waived') }, tx('waive')) : null,
    may('assignment.manage') && a.status === 'assigned' ? h('button', { type: 'button', class: 'btn d', onclick: () => act('cancelled') }, tx('cancelAsg')) : null,
    may('assignment.manage') && a.status !== 'assigned' ? h('button', { type: 'button', class: 'btn', onclick: () => act('assigned') }, tx('reopen')) : null,
    may('course.edit') ? h('button', { type: 'button', class: 'btn d ghost', onclick: () => { close(); delRecord(a); } }, tx('delete')) : null,
  ].filter((b): b is HTMLButtonElement => Boolean(b)) as Node[]);
}

// ---------- records ----------
function recordsView() {
  const q = rq.toLowerCase();
  const list = asgs.filter((a) => (rStatus === 'all' || (rStatus === 'open' && a.status === 'assigned') || (rStatus === 'overdue' && late(a)) || (rStatus === 'done' && a.status === 'done'))
    && (!rCourse || a.course_id === rCourse) && (!rUnit || a.unit_id === rUnit) && (!q || [a.full_name, a.employee_no ?? '', a.course_title, a.course_code].some((v) => v.toLowerCase().includes(q))));
  const search = h('input', { type: 'search', placeholder: tx('searchRecords'), value: rq }) as HTMLInputElement;
  search.addEventListener('change', () => { rq = search.value; render(); });
  const unitOpts = [...new Map(asgs.filter((a) => a.unit_id).map((a) => [a.unit_id!, a.unit_name ?? ''])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const sel = list.filter((a) => picked.has(a.id) && a.status === 'assigned');
  const sameCourse = sel.length > 0 && sel.every((a) => a.course_id === sel[0].course_id);
  const csv = () => {
    const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['employee_no', 'name', 'unit', 'position', 'course_code', 'course', 'due_on', 'status', 'completed_on', 'result', 'score', 'note'];
    const rows = list.map((a) => [a.employee_no, a.full_name, a.unit_name, a.position, a.course_code, a.course_title, a.due_on, late(a) ? 'overdue' : a.status, a.completed_on, a.result, a.score, a.note].map(esc).join(','));
    const el = h('a', { href: URL.createObjectURL(new Blob(['\ufeff' + [head.join(','), ...rows].join('\n')], { type: 'text/csv' })), download: `training-${rStatus}-${today()}.csv` });
    document.body.append(el); el.click(); el.remove();
  };
  return [
    h('div', { class: 'filters' }, search,
      h('select', { onchange: (e: Event) => { rStatus = (e.target as HTMLSelectElement).value as typeof rStatus; picked.clear(); render(); } },
        (['open', 'overdue', 'done', 'all'] as const).map((s) => opt(s, tx(('f_' + s) as TKey), rStatus === s))),
      h('select', { onchange: (e: Event) => { rCourse = (e.target as HTMLSelectElement).value; render(); } }, opt('', tx('allCourses'), !rCourse), courses.map((c) => opt(c.id, `${c.code} · ${cTitle(c)}`, c.id === rCourse))),
      unitOpts.length > 1 ? h('select', { onchange: (e: Event) => { rUnit = (e.target as HTMLSelectElement).value; render(); } }, opt('', tx('allUnits'), !rUnit), unitOpts.map(([id, n]) => opt(id, n, id === rUnit))) : null,
      h('button', { class: 'btn sm', onclick: csv }, tx('downloadCsv'))),
    card(`${tx('records')} (${list.length})`, asgList(list.slice(0, 500), { pick: true }), { flush: true,
      acts: [h('button', { class: 'btn sm p', disabled: !sameCourse || undefined, title: sel.length && !sameCourse ? tx('oneCourse') : '', onclick: () => recordResults(sel) },
        `${tx('recordResults')}${sel.length ? ' (' + sel.length + ')' : ''}`)] }),
    list.length > 500 ? h('div', { class: 'mut sm' }, tx('first500')) : null,
  ];
}

// ---------- licences and certificates ----------
type Lic = { id: string; employee_id: string; employee_no: string | null; full_name: string; unit_id: string | null; unit_name: string | null; supervisor_id: string | null;
  name: string; name_th: string | null; issuer: string | null; issued_on: string | null; expires_on: string | null; file_path: string | null; course_id: string | null; course_code: string | null;
  status: 'to_check' | 'verified' | 'rejected' | 'replaced' | 'removed'; live_status: string; renews_id: string | null; note: string | null; check_note: string | null;
  checked_by_name: string | null; checked_at: string | null; created_by_name: string | null; created_at: string };
let lics: Lic[] = [];
let remindDays = 60;
let lTab: 'check' | 'expiring' | 'valid' = 'check';
const LIVE = ['to_check', 'verified', 'rejected'];
const licName = (l: Lic) => (lang === 'th' && l.name_th ? l.name_th : l.name);
const licPill = (l: Lic) => h('span', { class: `pill ${l.live_status === 'valid' ? 'grn' : l.live_status === 'expired' || l.live_status === 'rejected' ? 'red' : 'amb'}` }, tx(('ls_' + l.live_status) as TKey));
const myLicAlerts = () => lics.filter((l) => l.employee_id === myId() && ['expiring', 'expired', 'rejected'].includes(l.live_status));
const teamLicAlerts = () => lics.filter((l) => l.supervisor_id === myId() && ['expiring', 'expired'].includes(l.live_status));
const toCheck = () => (isTeam() ? lics.filter((l) => l.status === 'to_check' && l.employee_id !== myId()) : []);

function licList(list: Lic[], who = true) {
  if (!list.length) return h('div', { class: 'empty' }, tx('noLicences'));
  return h('ul', { class: 'list' }, list.map((l) => h('li', { class: 'r', onclick: () => showLic(l) },
    h('div', { class: 'grow' },
      h('div', null, who ? [h('b', null, l.full_name), ' · '] : null, licName(l)),
      h('div', { class: 'xs mut' }, [l.issuer, l.issued_on ? `${tx('issued')} ${d(l.issued_on)}` : null, l.expires_on ? `${tx('expires')} ${d(l.expires_on)}` : tx('noExpiry'),
        who ? l.unit_name : null].filter(Boolean).join(' · '))),
    licPill(l))));
}

function licencesView() {
  const live = lics.filter((l) => LIVE.includes(l.status));
  const g = { check: toCheck(), expiring: live.filter((l) => ['expiring', 'expired'].includes(l.live_status)).sort((a, b) => (a.expires_on ?? '').localeCompare(b.expires_on ?? '')),
    valid: live.filter((l) => l.live_status === 'valid') };
  const tabs: [typeof lTab, string][] = [['check', tx('lToCheck')], ['expiring', tx('lExpiring')], ['valid', tx('lValid')]];
  const days = h('input', { type: 'number', min: 1, max: 365, value: remindDays, class: 'num' }) as HTMLInputElement;
  return [
    h('div', { class: 'ptabs' }, tabs.map(([k, l]) => h('button', { class: lTab === k ? 'on' : '', onclick: () => { lTab = k; render(); } }, l, h('span', { class: 'n' }, String(g[k].length))))),
    h('div', { class: 'banner info' }, tx('licHelp')),
    may('settings') ? h('div', { class: 'filters' }, h('span', { class: 'sm' }, tx('remindBefore')), days, h('span', { class: 'sm' }, tx('daysWord')),
      h('button', { class: 'btn sm', onclick: async () => { if (!(await ensureMfa(root, render))) return;
        try { const v = await rpc<{ remind_days: number }>('trn_settings_save', { p: { remind_days: days.value } }); remindDays = v.remind_days; toast(tx('saved')); await refresh(); } catch { /* shown */ } } }, t('save'))) : null,
    card(null, licList(g[lTab]), { flush: true, acts: [h('button', { class: 'btn sm p', onclick: () => editLic() }, '+ ' + tx('addLicence'))] }),
  ];
}

async function openLicFile(path: string) {
  const { data, error } = await sb.storage.from('trn-licences').download(path);
  if (error || !data) { toast(tx('fileFail'), 'err'); return; }
  const a = h('a', { href: URL.createObjectURL(data), target: '_blank', rel: 'noopener' }); document.body.append(a); a.click(); a.remove();
}

function showLic(l: Lic) {
  const rows: [string, string | null][] = [[tx('person'), `${l.full_name}${l.employee_no ? ' · ' + l.employee_no : ''}`], [tx('licName'), l.name], [tx('licNameTh'), l.name_th],
    [tx('issuer'), l.issuer], [tx('issued'), d(l.issued_on) || null], [tx('expires'), l.expires_on ? d(l.expires_on) : tx('noExpiry')], [tx('course'), l.course_code],
    [tx('status'), tx(('ls_' + l.live_status) as TKey)], [tx('note'), l.note], [tx('checkNote'), l.check_note],
    [tx('checkedBy'), l.checked_by_name ? `${l.checked_by_name} · ${d(l.checked_at)}` : null], [tx('addedBy'), `${l.created_by_name ?? ''} · ${d(l.created_at)}`]];
  const mine = l.employee_id === myId();
  const note = h('input', { placeholder: tx('whyHint') }) as HTMLInputElement;
  const check = async (ok: boolean) => {
    if (!ok && !note.value.trim()) { toast(tx('sayWhy'), 'err'); return; }
    if (!(await ensureMfa(root, render))) return;
    try { await rpc('trn_licence_check', { p_id: l.id, p_ok: ok, p_note: note.value }); close(); toast(tx('saved')); await refresh(); } catch { /* shown */ }
  };
  const remove = async () => {
    if (may('licence.remove')) { if (!note.value.trim()) { toast(tx('sayWhy'), 'err'); return; } if (!(await ensureMfa(root, render))) return; }
    try { await rpc('trn_licence_remove', { p_id: l.id, p_note: note.value }); close(); toast(tx('saved')); await refresh(); } catch { /* shown */ }
  };
  const canCheck = may('licence.check') && l.status === 'to_check' && !mine;
  const canEdit = may('licence.edit') && !mine ? LIVE.includes(l.status) : mine && ['to_check', 'rejected'].includes(l.status);
  const canRemove = may('licence.remove') ? LIVE.includes(l.status) : mine && ['to_check', 'rejected'].includes(l.status);
  const { close } = sheet(licName(l), [
    l.status === 'rejected' ? h('div', { class: 'banner warn' }, `${tx('ls_rejected')}: ${l.check_note ?? ''}`) : null,
    h('dl', { class: 'dl' }, rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v as string)])),
    canCheck || (may('licence.remove') && canRemove) ? field(tx('whyChange2'), note, { full: true }) : null] as Node[], [
    l.file_path ? h('button', { type: 'button', class: 'btn', onclick: () => openLicFile(l.file_path!) }, tx('openFile')) : null,
    canCheck ? h('button', { type: 'button', class: 'btn p', onclick: () => check(true) }, tx('accept')) : null,
    canCheck ? h('button', { type: 'button', class: 'btn d', onclick: () => check(false) }, tx('turnDown')) : null,
    canEdit ? h('button', { type: 'button', class: 'btn', onclick: () => { close(); editLic(l); } }, t('edit')) : null,
    l.status === 'verified' && (may('licence.edit') || mine) ? h('button', { type: 'button', class: 'btn', onclick: () => { close(); editLic(undefined, l); } }, tx('renew')) : null,
    canRemove ? h('button', { type: 'button', class: 'btn ghost', onclick: remove }, mine && !may('licence.remove') ? tx('withdraw') : tx('removeLic')) : null,
  ].filter((b): b is HTMLButtonElement => Boolean(b)) as Node[]);
}

function editLic(l?: Lic, renews?: Lic) {
  const base = l ?? renews;
  const forOthers = may('licence.edit');
  const who = h('select', { disabled: base ? true : undefined }, people.map((p) => opt(p.id, `${p.full_name}${p.employee_no ? ' · ' + p.employee_no : ''}`, p.id === (base?.employee_id ?? myId())))) as HTMLSelectElement;
  const name = h('input', { required: true, value: base?.name ?? '', list: 'trn-lic-names' }) as HTMLInputElement;
  const names = h('datalist', { id: 'trn-lic-names' }, [...new Set(lics.map((x) => x.name))].map((n) => h('option', { value: n })));
  const nameTh = h('input', { value: base?.name_th ?? '' }) as HTMLInputElement;
  const issuer = h('input', { value: base?.issuer ?? '' }) as HTMLInputElement;
  const issued = h('input', { type: 'date', max: today(), value: renews ? '' : l?.issued_on ?? '' }) as HTMLInputElement;
  const expires = h('input', { type: 'date', value: renews ? '' : l?.expires_on ?? '' }) as HTMLInputElement;
  const course = h('select', null, opt('', '—', !base?.course_id), courses.map((c) => opt(c.id, `${c.code} · ${cTitle(c)}`, c.id === base?.course_id))) as HTMLSelectElement;
  const note = h('input', { value: renews ? '' : l?.note ?? '' }) as HTMLInputElement;
  const file = h('input', { type: 'file', accept: 'application/pdf,image/png,image/jpeg', required: !l?.file_path && !forOthers ? true : undefined }) as HTMLInputElement;
  const { close } = sheet(renews ? `${tx('renew')} · ${licName(renews)}` : l ? `${t('edit')} · ${licName(l)}` : forOthers ? tx('addLicence') : tx('addMyLicence'), [names,
    h('div', { class: 'mut sm' }, renews ? tx('renewHelp') : forOthers ? tx('addLicHelpTeam') : tx('addLicHelpOwn')),
    h('div', { class: 'fg' }, forOthers ? field(tx('person'), who) : null, field(tx('licName'), name, { help: tx('licNameHelp') }), field(tx('licNameTh'), nameTh), field(tx('issuer'), issuer),
      field(tx('issued'), issued), field(tx('expires'), expires, { help: tx('expiresHelp') }), field(tx('fromCourse'), course),
      field(tx('licFile'), file, { help: l?.file_path ? tx('fileReplaceHelp') : tx('licFileHelp') }), field(tx('note'), note))] as Node[],
  [h('button', { type: 'submit', class: 'btn p' }, t('save'))], async () => {
    if (forOthers && !(await ensureMfa(root, render))) return;
    const emp = forOthers ? who.value : myId();
    let path = '';
    const f = file.files?.[0];
    if (f) {
      if (f.size > 10e6) { toast(tx('fileBig'), 'err'); return; }
      path = `${emp}/${crypto.randomUUID()}.${f.type === 'application/pdf' ? 'pdf' : f.type === 'image/png' ? 'png' : 'jpg'}`;
      const up = await sb.storage.from('trn-licences').upload(path, f, { contentType: f.type, upsert: false });
      if (up.error) { toast(errText(up.error), 'err'); return; }
    }
    try {
      await rpc('trn_licence_save', { p: { id: l?.id ?? '', employee_id: emp, name: name.value, name_th: nameTh.value, issuer: issuer.value, issued_on: issued.value, expires_on: expires.value,
        course_id: course.value, note: note.value, file_path: path, renews_id: renews?.id ?? '' } });
      close(); toast(emp === myId() ? tx('sentToCheck') : tx('saved')); await refresh();
    } catch { /* shown */ }
  });
}

// ---------- sessions ----------
type Ses = { id: string; ref: string; course_id: string; course_code: string; course_title: string; course_title_th: string | null; pass_mark: number | null;
  starts_at: string; ends_at: string; place: string | null; site_id: string | null; site_name: string | null; trainer_id: string | null; trainer_name: string | null; trainer: string | null;
  capacity: number | null; status: 'planned' | 'done' | 'cancelled'; note: string | null; people_n: number; checked_n: number; mode: 'onsite' | 'online' | 'hybrid'; meeting_link: string | null };
type SesP = { session_id: string; employee_id: string; employee_no: string | null; full_name: string; position: string | null; unit_name: string | null; invited: boolean;
  checked_in_at: string | null; check_in_how: string | null; result: string | null; score: number | null; needs_it: boolean };
type Site = { id: string; code: string; name: string };
let sess: Ses[] = [], sesP: SesP[] = [], sites: Site[] = [];
let sesOpen: Ses | null = null;
let sTab: 'coming' | 'past' = 'coming';
const nowIso = () => new Date().toISOString();
const dt = (iso: string) => fmtDateTime(iso, lang);
const sesPill = (s: Ses) => h('span', { class: `pill ${s.status === 'done' ? 'grn' : s.status === 'cancelled' ? '' : s.starts_at <= nowIso() && s.ends_at >= nowIso() ? 'amb' : ''}` },
  s.status === 'planned' ? (s.starts_at <= nowIso() && s.ends_at >= nowIso() ? tx('ss_now') : s.ends_at < nowIso() ? tx('ss_toClose') : tx('ss_planned')) : tx(('ss_' + s.status) as TKey));
const mySes = () => sesP.filter((p) => p.employee_id === myId()).map((p) => ({ p, s: sess.find((s) => s.id === p.session_id) })).filter((x): x is { p: SesP; s: Ses } => Boolean(x.s && x.s.status !== 'cancelled'));
const inWindow = (s: Ses) => s.status === 'planned' && Date.parse(s.starts_at) - 30 * 60e3 <= Date.now() && Date.parse(s.ends_at) >= Date.now();
const safeLink = (u: string | null) => (u && /^https:\/\//i.test(u) ? u : null);
function joinBtns(s: Ses, p?: SesP) {
  if (!inWindow(s)) return [];
  return [safeLink(s.meeting_link) && s.mode !== 'onsite' ? h('a', { class: 'btn sm', href: safeLink(s.meeting_link)!, target: '_blank', rel: 'noopener noreferrer' }, tx('joinCall')) : null,
    !p?.checked_in_at ? h('button', { class: 'btn sm p', onclick: () => pinCheckIn(s) }, tx('checkInBtn')) : null];
}
/** Check in by typing the 6-digit code on the trainer's screen. */
function pinCheckIn(s: Ses) {
  const pin = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, pattern: '[0-9]{6}', required: true, class: 'pin', placeholder: '000000' }) as HTMLInputElement;
  const { close } = sheet(`${tx('checkInBtn')} · ${cTitle(s)}`, [h('div', { class: 'mut sm' }, tx('pinHelp')), pin], [h('button', { type: 'submit', class: 'btn p' }, tx('checkInBtn'))], async () => {
    try { const r = await rpc<{ ok: boolean }>('trn_check_in_pin', { p_session: s.id, p_pin: pin.value });
      if (!r.ok) { toast(tx('pinWrong'), 'err'); pin.select(); return; }
      close(); toast(tx('checkedInOk')); await refresh(); } catch { /* shown */ }
  });
  pin.focus();
}
const toClose = () => (may('session.run') ? sess.filter((s) => s.status === 'planned' && s.ends_at < nowIso()) : []);

function sesList(list: Ses[]) {
  if (!list.length) return h('div', { class: 'empty' }, tx('noSessions'));
  return h('ul', { class: 'list' }, list.map((s) => h('li', { class: isTeam() ? 'r' : '', onclick: isTeam() ? (e: Event) => { if (['A', 'BUTTON'].includes((e.target as HTMLElement).tagName)) return; sesOpen = s; tab = 'sessions'; courseOpen = null; render(); } : undefined },
    h('div', { class: 'grow' },
      h('div', null, h('span', { class: 'ref' }, s.ref), ' ', h('b', null, cTitle(s)), ` · ${dt(s.starts_at)}`),
      h('div', { class: 'xs mut' }, [s.mode !== 'onsite' ? tx(('mode_' + s.mode) as TKey) : null, s.place, s.site_name, s.trainer, `${s.people_n}${s.capacity ? '/' + s.capacity : ''} ${tx('peopleWord')}`, s.checked_n ? `${s.checked_n} ${tx('checkedWord')}` : null].filter(Boolean).join(' · '))),
    ...(() => { const me1 = sesP.find((p) => p.session_id === s.id && p.employee_id === myId()); return me1 ? joinBtns(s, me1) : []; })(),
    sesPill(s))));
}

function sessionsView() {
  const coming = sess.filter((s) => s.status === 'planned').sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const past = sess.filter((s) => s.status !== 'planned').sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  return [
    h('div', { class: 'ptabs' }, ([['coming', tx('sComing'), coming.length], ['past', tx('sPast'), past.length]] as const).map(([k, l, n]) =>
      h('button', { class: sTab === k ? 'on' : '', onclick: () => { sTab = k; render(); } }, l, h('span', { class: 'n' }, String(n))))),
    h('div', { class: 'banner info' }, tx('sesHelp')),
    card(null, sesList(sTab === 'coming' ? coming : past.slice(0, 200)), { flush: true, acts: [h('button', { class: 'btn sm p', onclick: () => editSession() }, '+ ' + tx('newSession'))] }),
  ];
}

function sessionView(s: Ses) {
  const ps = sesP.filter((p) => p.session_id === s.id).sort((a, b) => a.full_name.localeCompare(b.full_name));
  const open = s.status === 'planned';
  const started = s.starts_at <= nowIso();
  const rows: [string, string | null][] = [[tx('course'), `${s.course_code} · ${cTitle(s)}`], [tx('when'), `${dt(s.starts_at)} – ${fmtDateTime(s.ends_at, lang).slice(-5)}`],
    [tx('mode'), tx(('mode_' + s.mode) as TKey)], [tx('meetingLink'), s.meeting_link], [tx('place'), [s.place, s.site_name].filter(Boolean).join(' · ') || null], [tx('trainerWho'), s.trainer], [tx('capacity'), s.capacity ? String(s.capacity) : null], [tx('note'), s.note]];
  return [
    h('div', { class: 'filters' }, h('button', { class: 'btn', onclick: () => { sesOpen = null; render(); } }, '← ' + tx('sessions')),
      open ? h('button', { class: 'btn p', onclick: () => showQr(s) }, '▣ ' + tx('showQr')) : null,
      open && safeLink(s.meeting_link) && s.mode !== 'onsite' ? h('a', { class: 'btn', href: safeLink(s.meeting_link)!, target: '_blank', rel: 'noopener noreferrer' }, tx('joinCall')) : null,
      open ? h('button', { class: 'btn', onclick: () => inviteNeeds(s) }, tx('inviteNeeds')) : null,
      open ? h('button', { class: 'btn', onclick: () => invitePick(s) }, '+ ' + tx('invitePeople')) : null,
      open ? h('button', { class: 'btn', onclick: () => editSession(s) }, t('edit')) : null,
      s.status !== 'done' ? h('button', { class: 'btn d', onclick: () => delSession(s) }, tx('delete')) : null,
      open && started ? h('button', { class: 'btn p', onclick: () => closeSession(s, ps) }, tx('closeSession')) : null,
      open ? h('button', { class: 'btn ghost', onclick: () => cancelSession(s) }, tx('cancelSession')) : null),
    h('div', { class: 'row' }, sesPill(s)),
    card(null, h('dl', { class: 'dl' }, rows.filter(([, v]) => v).flatMap(([a, b]) => [h('dt', null, a), h('dd', null, b as string)]))),
    card(`${tx('attendees')} (${ps.length}) · ${ps.filter((p) => p.checked_in_at).length} ${tx('checkedWord')}`, ps.length ? h('ul', { class: 'list' }, ps.map((p) => h('li', null,
      h('div', { class: 'grow' }, h('div', null, h('b', null, p.full_name), p.unit_name ? ` · ${p.unit_name}` : '', !p.invited ? [' ', h('span', { class: 'pill' }, tx('walkIn'))] : null),
        h('div', { class: 'xs mut' }, [p.checked_in_at ? `${tx('inAt')} ${fmtDateTime(p.checked_in_at, lang).slice(-5)} (${tx(p.check_in_how === 'qr' ? 'byQr' : p.check_in_how === 'code' ? 'byCode' : 'byTrainer')})` : tx('notIn'),
          p.result ? tx(('res_' + p.result) as TKey) + (p.score != null ? ` ${p.score}%` : '') : null, !p.needs_it && !p.result ? tx('notNeeded') : null].filter(Boolean).join(' · '))),
      open ? h('button', { class: p.checked_in_at ? 'btn sm' : 'btn sm p', onclick: () => markPresent(s, p.employee_id, !p.checked_in_at) }, p.checked_in_at ? tx('unmark') : tx('markPresent')) : null,
      open && !p.checked_in_at ? h('button', { class: 'btn sm ghost', title: tx('uninvite'), onclick: () => uninvite(s, p.employee_id) }, '×') : null))) : h('div', { class: 'empty' }, tx('noAttendees')), { flush: true }),
  ];
}

function editSession(s?: Ses, courseId?: string) {
  const local = (iso: string) => { const x = new Date(new Date(iso).getTime() + 7 * 3600e3); return x.toISOString().slice(0, 16); };
  const toIso = (v: string) => new Date(v + ':00+07:00').toISOString();
  const course = h('select', { required: true }, courses.filter((c) => c.active || c.id === s?.course_id).map((c) => opt(c.id, `${c.code} · ${cTitle(c)}`, c.id === (s?.course_id ?? courseId)))) as HTMLSelectElement;
  const start = h('input', { type: 'datetime-local', required: true, value: s ? local(s.starts_at) : `${addDays(7)}T09:00` }) as HTMLInputElement;
  const end = h('input', { type: 'datetime-local', required: true, value: s ? local(s.ends_at) : `${addDays(7)}T12:00` }) as HTMLInputElement;
  const place = h('input', { value: s?.place ?? '', placeholder: tx('placeHint') }) as HTMLInputElement;
  const site = h('select', null, opt('', '—', !s?.site_id), sites.map((x) => opt(x.id, `${x.code} · ${x.name}`, x.id === s?.site_id))) as HTMLSelectElement;
  const trainer = h('select', null, opt('', tx('outsideTrainer'), !s?.trainer_id), people.map((p) => opt(p.id, p.full_name, p.id === s?.trainer_id))) as HTMLSelectElement;
  const tname = h('input', { value: s?.trainer_name ?? '', placeholder: tx('trainerNameHint') }) as HTMLInputElement;
  const cap = h('input', { type: 'number', min: 1, value: s?.capacity ?? '' }) as HTMLInputElement;
  const note = h('input', { value: s?.note ?? '' }) as HTMLInputElement;
  const mode = h('select', null, ['onsite', 'online', 'hybrid'].map((m) => opt(m, tx(('mode_' + m) as TKey), m === (s?.mode ?? 'onsite')))) as HTMLSelectElement;
  const link = h('input', { type: 'url', value: s?.meeting_link ?? '', placeholder: 'https://' }) as HTMLInputElement;
  const fLink = field(tx('meetingLink'), link, { help: tx('meetingHelp') });
  const syncMode = () => { fLink.hidden = mode.value === 'onsite'; link.required = mode.value !== 'onsite'; };
  mode.addEventListener('change', syncMode); syncMode();
  const { close } = sheet(s ? `${t('edit')} · ${s.ref}` : tx('newSession'), [h('div', { class: 'fg' }, field(tx('course'), course), field(tx('startsAt'), start), field(tx('endsAt'), end),
    field(tx('mode'), mode), fLink, field(tx('place'), place), field(tx('site'), site), field(tx('trainerWho'), trainer), field(tx('trainerName'), tname), field(tx('capacity'), cap, { help: tx('capacityHelp') }), field(tx('note'), note))] as Node[],
  [h('button', { type: 'submit', class: 'btn p' }, t('save'))], async () => {
    if (!(await ensureMfa(root, render))) return;
    try {
      const r = await rpc<Ses>('trn_session_save', { p: { id: s?.id ?? '', course_id: course.value, starts_at: toIso(start.value), ends_at: toIso(end.value), place: place.value, site_id: site.value,
        trainer_id: trainer.value, trainer_name: trainer.value ? '' : tname.value, capacity: cap.value, note: note.value, mode: mode.value, meeting_link: mode.value === 'onsite' ? '' : link.value } });
      close(); toast(tx('saved')); await loadAll(); tab = 'sessions'; courseOpen = null; sesOpen = sess.find((x) => x.id === r.id) ?? null; render();
    } catch { /* shown */ }
  });
}

async function inviteNeeds(s: Ses) {
  if (!(await ensureMfa(root, render))) return;
  try { const n = await rpc<number>('trn_session_invite', { p_session: s.id, p_people: null }); toast(tx('invitedN').replace('{n}', String(n))); await refresh(); } catch { /* shown */ }
}

function invitePick(s: Ses) {
  const chosen = new Set<string>();
  const on = new Set(sesP.filter((p) => p.session_id === s.id).map((p) => p.employee_id));
  const needs = new Set(asgs.filter((a) => a.course_id === s.course_id && a.status === 'assigned').map((a) => a.employee_id));
  const search = h('input', { type: 'search', placeholder: tx('searchPeople') }) as HTMLInputElement;
  const ul = h('ul', { class: 'list pick' });
  const draw = () => {
    const q = search.value.toLowerCase();
    ul.replaceChildren(...people.filter((p) => !q || [p.full_name, p.employee_no ?? '', p.unit_name ?? ''].some((v) => v.toLowerCase().includes(q)))
      .sort((a, b) => Number(needs.has(b.id)) - Number(needs.has(a.id)) || a.full_name.localeCompare(b.full_name)).map((p) => {
        const cb = h('input', { type: 'checkbox', checked: chosen.has(p.id) || undefined, disabled: on.has(p.id) || undefined }) as HTMLInputElement;
        cb.addEventListener('change', () => { if (cb.checked) chosen.add(p.id); else chosen.delete(p.id); });
        return h('li', null, h('label', { class: 'chk grow' }, cb, ' ', h('span', null, p.full_name, h('span', { class: 'xs mut' },
          ` · ${[p.unit_name, needs.has(p.id) ? tx('needsIt') : null, on.has(p.id) ? tx('onList') : null].filter(Boolean).join(' · ')}`))));
      }));
  };
  search.addEventListener('input', draw); draw();
  const { close } = sheet(`${tx('invitePeople')} · ${s.ref}`, [search, ul], [h('button', { type: 'submit', class: 'btn p' }, tx('invite'))], async () => {
    if (!chosen.size) { toast(tx('pickSomeone'), 'err'); return; }
    if (!(await ensureMfa(root, render))) return;
    try { const n = await rpc<number>('trn_session_invite', { p_session: s.id, p_people: [...chosen] }); close(); toast(tx('invitedN').replace('{n}', String(n))); await refresh(); } catch { /* shown */ }
  });
}

async function markPresent(s: Ses, emp: string, present: boolean) {
  if (!(await ensureMfa(root, render))) return;
  try { await rpc('trn_session_mark', { p_session: s.id, p_emp: emp, p_present: present }); await refresh(); } catch { /* shown */ }
}
async function uninvite(s: Ses, emp: string) {
  if (!(await ensureMfa(root, render))) return;
  try { await rpc('trn_session_uninvite', { p_session: s.id, p_emp: emp }); await refresh(); } catch { /* shown */ }
}

/** A big check-in QR that changes every minute, so a photo of it stops working. People scan it with the field app. */
function showQr(s: Ses) {
  const img = h('img', { class: 'bigqr', alt: tx('showQr') }) as HTMLImageElement;
  const count = h('div', { class: 'sm' });
  const pinEl = h('div', { class: 'bigpin' });
  let timer = 0;
  const draw = async () => {
    try {
      const codes = await rpc<{ qr: string; pin: string }>('trn_session_codes', { p_session: s.id });
      img.src = await QRCode.toDataURL(codes.qr, { margin: 1, width: 520, errorCorrectionLevel: 'M' });
      pinEl.textContent = codes.pin.replace(/(\d{3})(\d{3})/, '$1 $2');
      const { data } = await sb.from('trn_session_people').select('employee_id', { count: 'exact', head: false }).eq('session_id', s.id).not('checked_in_at', 'is', null);
      count.textContent = `${(data ?? []).length} ${tx('checkedWord')}`;
    } catch { window.clearInterval(timer); }
  };
  const { close } = sheet(`${s.ref} · ${cTitle(s)}`, [h('div', { class: 'qrbox' }, img, h('div', { class: 'mut sm' }, tx('qrHelp')), h('div', { class: 'sm' }, tx('orType')), pinEl, h('div', { class: 'mut sm' }, tx('pinScreenHelp')), count)],
    [h('button', { type: 'button', class: 'btn', onclick: () => { window.clearInterval(timer); close(); void refresh(); } }, tx('doneBtn'))]);
  void draw(); timer = window.setInterval(draw, 15_000);
  const dlg = document.querySelector('dialog.sheet:last-of-type');
  dlg?.addEventListener('close', () => window.clearInterval(timer));
}

function closeSession(s: Ses, ps: SesP[]) {
  const rowsIn = ps.map((p) => {
    const res = h('select', null, ['passed', 'attended', 'failed', 'absent'].map((r) => opt(r, tx(('res_' + r) as TKey), r === (p.checked_in_at ? (s.pass_mark != null ? 'passed' : 'attended') : 'absent')))) as HTMLSelectElement;
    const sc = h('input', { type: 'number', min: 0, max: 100, class: 'num', placeholder: s.pass_mark != null ? `≥ ${s.pass_mark}` : '' }) as HTMLInputElement;
    return { p, res, sc, row: h('li', null, h('div', { class: 'grow' }, h('div', null, p.full_name), h('div', { class: 'xs mut' }, p.checked_in_at ? tx('inWord') : tx('notIn'))), res, sc) };
  });
  const { close } = sheet(`${tx('closeSession')} · ${s.ref}`, [h('div', { class: 'mut sm' }, tx('closeHelp')), h('ul', { class: 'list' }, rowsIn.map((r) => r.row))] as Node[],
    [h('button', { type: 'submit', class: 'btn p' }, tx('closeSession'))], async () => {
      if (!(await ensureMfa(root, render))) return;
      try {
        const n = await rpc<number>('trn_session_close', { p_session: s.id, p_results: rowsIn.map((r) => ({ employee_id: r.p.employee_id, result: r.res.value, score: r.sc.value })) });
        close(); toast(tx('closedN').replace('{n}', String(n))); await refresh();
      } catch { /* shown */ }
    });
}

function cancelSession(s: Ses) {
  const why = h('input', { required: true, placeholder: tx('whyHint') }) as HTMLInputElement;
  const { close } = sheet(`${tx('cancelSession')} · ${s.ref}`, [field(tx('whyHint'), why, { full: true })], [h('button', { type: 'submit', class: 'btn d' }, tx('cancelSession'))], async () => {
    if (!(await ensureMfa(root, render))) return;
    try { await rpc('trn_session_cancel', { p_session: s.id, p_note: why.value }); close(); toast(tx('saved')); await refresh(); } catch { /* shown */ }
  });
}

// ---------- self-learning and quizzes ----------
type Question = { id: string; course_id: string; section_id: string | null; sort: number; text: string; text_th: string | null; multi: boolean; options: { key: string; en: string; th?: string | null }[]; answer: string[]; active: boolean };
type QuizQ = { id: string; text: string; text_th: string | null; multi: boolean; options: { key: string; en: string; th: string | null }[] };
let questions: Question[] = [];
let learnOpen: Course | null = null;
const optText = (o: { en: string; th?: string | null }) => (lang === 'th' && o.th ? o.th : o.en);
const qText = (q: { text: string; text_th: string | null }) => (lang === 'th' && q.text_th ? q.text_th : q.text);
const hasLearning = (c: Course | undefined) => Boolean(c && (c.questions_n || c.material_path || c.link || lessonOf(c.id)));

function learnBtn(a: Asg) {
  const c = courses.find((x) => x.id === a.course_id);
  if (a.status === 'assigned' && hasLearning(c)) return h('button', { class: 'btn sm p', onclick: () => openCourse(c!) }, c!.questions_n ? tx('startLearning') : tx('openCourse'));
  if (a.status === 'done' && a.result !== 'failed') return h('button', { class: 'btn sm', onclick: () => printCert(a) }, tx('certificate'));
  return null;
}

async function openMaterial(path: string) {
  const { data, error } = await sb.storage.from('trn-materials').download(path);
  if (error || !data) { toast(tx('fileFail'), 'err'); return; }
  const a = h('a', { href: URL.createObjectURL(data), target: '_blank', rel: 'noopener' }); document.body.append(a); a.click(); a.remove();
}

function lessonBlock(c: Course) {
  if (!lessonOf(c.id)) return null;
  if (!lessonData.has(c.id)) {
    void loadLesson(c.id).then((ls) => { lessonData.set(c.id, ls); if (learnOpen?.id === c.id) render(); }).catch(() => lessonData.set(c.id, null));
    return card(null, h('div', { class: 'empty' }, h('span', { class: 'spin sm', role: 'status', 'aria-label': '…' })));
  }
  const ls = lessonData.get(c.id);
  return ls ? card(null, lessonPlayer(ls, { title: cTitle(c), onFinal: () => void takeQuiz(c) }), { flush: true }) : null;
}

function openEditor(c: Course) {
  lessonEdit = c; render();
  if (!lessonData.has(c.id) && lessonOf(c.id)) void loadLesson(c.id).then((ls) => { lessonData.set(c.id, ls); if (lessonEdit?.id === c.id) render(); });
}

function editorView(c: Course) {
  if (lessonOf(c.id) && !lessonData.has(c.id)) return [h('div', { class: 'empty' }, h('span', { class: 'spin sm', role: 'status', 'aria-label': '…' }))];
  return lessonEditor(c.id, lessonData.get(c.id) ?? null, {
    ensureMfa: () => ensureMfa(root, render),
    questions: () => questions.filter((q) => q.course_id === c.id),
    editQuestion: (sid, q) => editQuestion(c, q as Question | undefined, sid),
    onBack: () => { lessonEdit = null; courseOpen = c; render(); },
    onPreview: () => { closeEditor(); lessonEdit = null; openCourse(c); },
    onSaved: async () => { lessonData.delete(c.id); await loadAll(); const ls = lessonOf(c.id) ? await loadLesson(c.id) : null; lessonData.set(c.id, ls); render(); },
    rerender: render,
    readPdf: async (f, on) => (await import('./slidepdf')).pdfPages(f, on),
  });
}

function learnView(c: Course) {
  const mine = asgs.find((a) => a.course_id === c.id && a.employee_id === myId() && a.status === 'assigned');
  const hasLesson = Boolean(lessonOf(c.id));
  return [
    h('div', { class: 'filters' }, h('button', { class: 'btn', onclick: () => { learnOpen = null; render(); } }, '← ' + tx('mine'))),
    lessonBlock(c),
    card(cTitle(c), [
      c.description ? h('p', { class: 'pre' }, c.description) : null,
      h('div', { class: 'xs mut' }, [mine ? `${tx('due')} ${d(mine.due_on)}` : null, c.hours ? `${c.hours} ${tx('hoursShort')}` : null,
        c.questions_n ? `${tx('passMark')} ${c.pass_mark ?? 80}%` : null, c.max_attempts ? `${c.max_attempts} ${tx('triesWord')}` : null].filter(Boolean).join(' · ')),
      h('div', { class: 'row pad0' },
        c.material_path ? h('button', { class: 'btn', onclick: () => openMaterial(c.material_path!) }, tx('openReading')) : null,
        c.link && /^https:\/\//i.test(c.link) ? h('a', { class: 'btn', href: c.link, target: '_blank', rel: 'noopener noreferrer' }, tx('openVideo')) : null,
        c.questions_n ? h('button', { class: hasLesson ? 'btn' : 'btn p', onclick: () => takeQuiz(c) }, hasLesson ? lx('takeFinal') : tx('takeQuiz')) : null),
      h('div', { class: 'mut sm' }, hasLesson ? lx('edHelpLearner') : c.questions_n ? tx('learnHelp') : tx('learnNoQuiz')),
    ] as Node[]),
  ];
}

async function takeQuiz(c: Course) {
  let st: { attempt_id: string; pass_mark: number; questions: QuizQ[] };
  try { st = await rpc('trn_quiz_start', { p_course: c.id }); } catch { return; }
  const picks = new Map<string, Set<string>>();
  const body = st.questions.map((q, i) => h('div', { class: 'qz' }, h('div', { class: 'qzq' }, `${i + 1}. ${qText(q)}`, q.multi ? h('span', { class: 'xs mut' }, ` (${tx('pickAllRight')})`) : null),
    q.options.map((o) => {
      const inp = h('input', { type: q.multi ? 'checkbox' : 'radio', name: 'q' + q.id, value: o.key }) as HTMLInputElement;
      inp.addEventListener('change', () => {
        const set = q.multi ? (picks.get(q.id) ?? new Set<string>()) : new Set<string>();
        if (inp.checked) set.add(o.key); else set.delete(o.key);
        picks.set(q.id, set);
      });
      return h('label', { class: 'chk qzo' }, inp, ' ', optText(o));
    })));
  const { close } = sheet(`${tx('quiz')} · ${cTitle(c)}`, [h('div', { class: 'mut sm' }, tx('quizHelp').replace('{p}', String(st.pass_mark))), ...body] as Node[],
    [h('button', { type: 'submit', class: 'btn p' }, tx('handIn'))], async () => {
      const missing = st.questions.filter((q) => !(picks.get(q.id)?.size)).length;
      if (missing && !confirm(tx('unanswered').replace('{n}', String(missing)))) return;
      const answers = Object.fromEntries([...picks].map(([k, v]) => [k, [...v]]));
      try {
        const r = await rpc<{ score: number; passed: boolean; pass_mark: number; right: number; total: number }>('trn_quiz_submit', { p_attempt: st.attempt_id, p_answers: answers });
        close(); await loadAll(); render();
        const done = asgs.filter((a) => a.course_id === c.id && a.employee_id === myId() && a.status === 'done').sort((a, b) => (b.completed_on ?? '').localeCompare(a.completed_on ?? ''))[0];
        const res = sheet(r.passed ? tx('quizPassed') : tx('quizFailed'), [h('div', { class: 'kpis' }, kpi(`${r.score}%`, tx('yourScore'), r.passed ? 'grn' : 'red'), kpi(`${r.right}/${r.total}`, tx('rightAnswers')), kpi(`${r.pass_mark}%`, tx('passMark'))),
          h('div', { class: 'mut sm' }, r.passed ? tx('passedHelp') : tx('failedHelp'))] as Node[],
          [r.passed && done ? h('button', { type: 'button', class: 'btn p', onclick: () => { res.close(); printCert(done); } }, tx('certificate')) : null,
            !r.passed ? h('button', { type: 'button', class: 'btn p', onclick: () => { res.close(); void takeQuiz(c); } }, tx('tryAgain')) : null].filter((b): b is HTMLButtonElement => Boolean(b)) as Node[]);
        if (r.passed) learnOpen = null;
      } catch { /* shown */ }
    });
}

/** A printable certificate for finished training. */
function printCert(a: Asg) {
  document.querySelector('.printdoc')?.remove();
  const name = lang === 'th' && people.find((p) => p.id === a.employee_id) ? a.full_name : a.full_name;
  const doc = h('div', { class: 'printdoc cert' },
    h('div', { class: 'certbox' },
      h('div', { class: 'certk' }, tx('certTitle')),
      h('div', { class: 'certs' }, tx('certThis')),
      h('div', { class: 'certn' }, name),
      a.employee_no ? h('div', { class: 'certs' }, `${tx('empNo')} ${a.employee_no}`) : null,
      h('div', { class: 'certs' }, a.result === 'attended' ? tx('certAttended') : tx('certPassed')),
      h('div', { class: 'certc' }, `${a.course_code} · ${cTitle(a)}`),
      h('div', { class: 'certs' }, [a.completed_on ? `${tx('certOn')} ${d(a.completed_on)}` : null, a.score != null ? `${tx('score')} ${a.score}%` : null, a.hours ? `${a.hours} ${tx('hoursShort')}` : null].filter(Boolean).join(' · ')),
      h('div', { class: 'certf' }, h('div', null, tx('certBy')), h('div', { class: 'xs' }, `${tx('certRef')} ${a.id.slice(0, 8).toUpperCase()}`))));
  document.body.append(doc);
  window.print();
}

// ---------- question editing (Training admins) ----------
function questionsCard(c: Course) {
  const qs = questions.filter((q) => q.course_id === c.id && q.active && !q.section_id).sort((a, b) => a.sort - b.sort);
  return card(`${lessonOf(c.id) ? lx('finalCard') : tx('quiz')} (${qs.length})`, qs.length ? h('ul', { class: 'list' }, qs.map((q, i) => h('li', { class: 'r', onclick: () => editQuestion(c, q) },
    h('div', { class: 'grow' }, h('div', null, `${i + 1}. ${qText(q)}`),
      h('div', { class: 'xs mut' }, q.options.map((o) => (q.answer.includes(o.key) ? '✓ ' : '') + optText(o)).join(' · ')))))) : h('div', { class: 'empty' }, tx('noQuestions')),
    { flush: true, acts: [h('button', { class: 'btn sm', onclick: () => editQuestion(c) }, '+ ' + tx('addQuestion'))] });
}

function editQuestion(c: Course, q?: Question, sectionId?: string) {
  const text = h('textarea', { rows: 2, required: true }, q?.text ?? '') as HTMLTextAreaElement;
  const textTh = h('textarea', { rows: 2 }, q?.text_th ?? '') as HTMLTextAreaElement;
  const multi = h('input', { type: 'checkbox', checked: q?.multi ?? false }) as HTMLInputElement;
  const rows: { key: string; en: HTMLInputElement; th: HTMLInputElement; ok: HTMLInputElement }[] = [];
  const box = h('div', { class: 'qopts' });
  const add = (o?: { key: string; en: string; th?: string | null }, ok = false) => {
    const key = o?.key ?? 'k' + Math.random().toString(36).slice(2, 7);
    const r = { key, en: h('input', { value: o?.en ?? '', placeholder: tx('answerEn') }) as HTMLInputElement, th: h('input', { value: o?.th ?? '', placeholder: tx('answerTh') }) as HTMLInputElement,
      ok: h('input', { type: 'checkbox', checked: ok || undefined, title: tx('rightOne') }) as HTMLInputElement };
    rows.push(r);
    const line = h('div', { class: 'qopt' }, h('label', { class: 'chk' }, r.ok, ' ', tx('right')), r.en, r.th,
      h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { if (rows.length <= 2) return; rows.splice(rows.indexOf(r), 1); line.remove(); } }, '×'));
    box.append(line);
  };
  (q?.options ?? [{ key: 'a', en: '' }, { key: 'b', en: '' }, { key: 'c', en: '' }]).forEach((o) => add(o, q?.answer.includes(o.key)));
  const { close } = sheet(q ? tx('editQuestion') : tx('addQuestion'), [h('div', { class: 'fg' }, field(tx('questionEn'), text, { full: true }), field(tx('questionTh'), textTh, { full: true })),
    h('label', { class: 'chk' }, multi, ' ', tx('multiRight')), h('div', { class: 'mut sm' }, tx('answersHelp')), box,
    h('button', { type: 'button', class: 'btn sm', onclick: () => { if (rows.length < 8) add(); } }, '+ ' + tx('addAnswer'))] as Node[], [
    q ? h('button', { type: 'button', class: 'btn d', onclick: async () => { if (!(await ensureMfa(root, render))) return;
      try { await rpc('trn_question_delete', { p_id: q.id }); close(); toast(tx('saved')); await refresh(); } catch { /* shown */ } } }, tx('removeQuestion')) : null,
    h('button', { type: 'submit', class: 'btn p' }, t('save'))].filter((b): b is HTMLButtonElement => Boolean(b)) as Node[], async () => {
    if (!(await ensureMfa(root, render))) return;
    const opts = rows.map((r) => ({ key: r.key, en: r.en.value.trim(), th: r.th.value.trim() || null }));
    try {
      await rpc('trn_question_save', { p: { id: q?.id ?? '', course_id: c.id, section_id: sectionId ?? q?.section_id ?? null, text: text.value, text_th: textTh.value, multi: multi.checked, options: opts,
        answer: rows.filter((r) => r.ok.checked).map((r) => r.key) } });
      close(); toast(tx('saved')); await refresh();
    } catch { /* shown */ }
  });
}

// ---------- Self-learning Center ----------
type Res = { id: string; title: string; title_th: string | null; kind: 'document' | 'video' | 'recording' | 'link'; category: string; language: 'en' | 'th' | 'both';
  description: string | null; file_path: string | null; link: string | null; featured: boolean; active: boolean; ack_scope: 'none' | 'everyone' | 'unit' | 'position';
  ack_unit_id: string | null; ack_unit_name: string | null; ack_position: string | null; ack_days: number; version: number; version_at: string; needs_my_ack: boolean; ack_due_on: string;
  counts: { covered: number; acked: number; opened: number } | null };
type Path = { id: string; title: string; title_th: string | null; description: string | null; featured: boolean; active: boolean; course_ids: string[] };
type Ack = { resource_id: string; version: number; employee_id: string; acked_at: string; full_name: string };
type View = { kind: string; item_id: string; employee_id: string; first_at: string; last_at: string; opens: number };
let resources: Res[] = [], paths: Path[] = [], acks: Ack[] = [], views: View[] = [];
let cTab: 'courses' | 'paths' | 'resources' = 'courses', cq = '', cCat = '';
let pathOpen: Path | null = null;
const rTitle = (x: { title: string; title_th: string | null }) => (lang === 'th' && x.title_th ? x.title_th : x.title);
const myAcksDue = () => resources.filter((r) => r.needs_my_ack);
const hoursThisYear = (emp: string) => asgs.filter((a) => a.employee_id === emp && a.status === 'done' && a.completed_on?.slice(0, 4) === today().slice(0, 4))
  .reduce((s, a) => s + Number(a.hours ?? 0), 0);
/** Where I stand on a course: to do, passed, started (opened), or not started. */
function myCourseState(c: Course) {
  const mine = asgs.filter((a) => a.course_id === c.id && a.employee_id === myId());
  const open = mine.find((a) => a.status === 'assigned');
  const done = mine.filter((a) => a.status === 'done').sort((a, b) => (b.completed_on ?? '').localeCompare(a.completed_on ?? ''))[0];
  if (open) return { key: 'todo', label: `${tx('st_assigned')} · ${tx('due')} ${d(open.due_on)}`, tone: open.due_on < today() ? 'red' : 'amb' };
  if (done) return { key: 'done', label: `${tx('res_passed')} · ${d(done.completed_on)}`, tone: 'grn' };
  if (views.some((v) => v.kind === 'course' && v.item_id === c.id && v.employee_id === myId())) return { key: 'started', label: tx('started'), tone: 'amb' };
  return { key: 'new', label: tx('notStarted'), tone: '' };
}
const libCourses = () => courses.filter((c) => c.active && (c.self_paced || asgs.some((a) => a.course_id === c.id && a.employee_id === myId() && a.status === 'assigned')) && hasLearning(c));
const matches = (txt: string, cat: string) => (!cq || txt.toLowerCase().includes(cq.toLowerCase())) && (!cCat || cat === cCat);

function openCourse(c: Course) { void sb.rpc('trn_touch', { p_kind: 'course', p_id: c.id }); if (learnOpen?.id !== c.id) { lessonData.delete(c.id); forgetPlayer(c.id); } learnOpen = c; render(); }
async function openRes(r: Res) {
  void sb.rpc('trn_touch', { p_kind: 'resource', p_id: r.id }).then(() => { if (!views.some((v) => v.item_id === r.id && v.employee_id === myId())) views.push({ kind: 'resource', item_id: r.id, employee_id: myId(), first_at: nowIso(), last_at: nowIso(), opens: 1 }); });
  if (r.file_path) await openMaterial(r.file_path);
  else if (r.link && /^https:\/\//i.test(r.link)) window.open(r.link, '_blank', 'noopener,noreferrer');
}
async function ackRes(r: Res) {
  if (!views.some((v) => v.kind === 'resource' && v.item_id === r.id && v.employee_id === myId())) { toast(tx('openFirst'), 'err'); return; }
  if (!confirm(tx('ackConfirm').replace('{t}', rTitle(r)))) return;
  try { await rpc('trn_ack', { p_res: r.id }); toast(tx('ackDone')); await refresh(); } catch { /* shown */ }
}

function courseTile(c: Course) {
  const st = myCourseState(c);
  return h('li', { class: 'r', onclick: () => openCourse(c) },
    h('div', { class: 'grow' }, h('div', null, h('b', null, cTitle(c)), c.featured ? [' ', h('span', { class: 'pill' }, tx('featured'))] : null),
      h('div', { class: 'xs mut' }, [tx(('cat_' + c.category) as TKey), tx(('k_' + c.kind) as TKey), c.hours ? `${c.hours} ${tx('hoursShort')}` : null, c.questions_n ? tx('hasQuiz') : null].filter(Boolean).join(' · '))),
    h('span', { class: `pill ${st.tone}` }, st.label));
}
function pathProgress(p: Path) {
  const done = p.course_ids.filter((id) => asgs.some((a) => a.course_id === id && a.employee_id === myId() && a.status === 'done')).length;
  return { done, total: p.course_ids.length };
}
function pathTile(p: Path) {
  const pr = pathProgress(p);
  return h('li', { class: 'r', onclick: () => { pathOpen = p; render(); } },
    h('div', { class: 'grow' }, h('div', null, h('b', null, rTitle(p)), !p.active ? [' ', h('span', { class: 'pill' }, tx('inactive'))] : null),
      h('div', { class: 'xs mut' }, `${p.course_ids.length} ${tx('coursesWord')}`), h('div', { class: 'bar' }, h('i', { 'data-w': String(pr.total ? Math.round(pr.done / pr.total * 100) : 0) }))),
    h('span', { class: `pill ${pr.done === pr.total ? 'grn' : pr.done ? 'amb' : ''}` }, `${pr.done}/${pr.total}`));
}
function resTile(r: Res) {
  const seen = views.some((v) => v.kind === 'resource' && v.item_id === r.id && v.employee_id === myId());
  return h('li', null,
    h('div', { class: 'grow' }, h('div', null, h('b', null, rTitle(r)), r.featured ? [' ', h('span', { class: 'pill' }, tx('featured'))] : null, !r.active ? [' ', h('span', { class: 'pill' }, tx('inactive'))] : null),
      h('div', { class: 'xs mut' }, [tx(('rk_' + r.kind) as TKey), tx(('cat_' + r.category) as TKey), tx(('lg_' + r.language) as TKey),
        r.needs_my_ack ? `${tx('confirmBy')} ${d(r.ack_due_on)}` : null,
        isTeam() && r.counts && r.ack_scope !== 'none' ? `${r.counts.acked}/${r.counts.covered} ${tx('confirmedWord')}` : null, isTeam() && r.counts ? `${r.counts.opened} ${tx('openedWord')}` : null].filter(Boolean).join(' · ')),
      r.description ? h('div', { class: 'sm' }, r.description) : null),
    h('button', { class: 'btn sm', onclick: () => openRes(r) }, tx('openRes')),
    r.needs_my_ack ? h('button', { class: seen ? 'btn sm p' : 'btn sm', onclick: () => ackRes(r) }, tx('iHaveRead')) : null,
    isTeam() && r.ack_scope !== 'none' ? h('button', { class: 'btn sm ghost', onclick: () => whoRead(r) }, tx('whoRead')) : null,
    may('resource.edit') ? h('button', { class: 'btn sm ghost', onclick: () => editResource(r) }, t('edit')) : null);
}

function centerView() {
  if (pathOpen) return pathView(pathOpen);
  const search = h('input', { type: 'search', placeholder: tx('searchCenter'), value: cq }) as HTMLInputElement;
  search.addEventListener('change', () => { cq = search.value; render(); });
  const lc = libCourses().filter((c) => matches(`${c.title} ${c.title_th ?? ''} ${c.description ?? ''}`, c.category));
  const lp = paths.filter((p) => (p.active || may('course.edit')) && matches(`${p.title} ${p.title_th ?? ''}`, ''));
  const lr = resources.filter((r) => matches(`${r.title} ${r.title_th ?? ''} ${r.description ?? ''}`, r.category));
  const feat = [...courses.filter((c) => c.featured && c.active && hasLearning(c)).map(courseTile), ...paths.filter((p) => p.featured && p.active).map(pathTile), ...resources.filter((r) => r.featured && r.active).map(resTile)];
  const due = myAcksDue();
  const out = [
    h('div', { class: 'ptabs' }, ([['courses', tx('cCourses'), lc.length], ['paths', tx('cPaths'), lp.length], ['resources', tx('cResources'), lr.length]] as const).map(([k, l, n]) =>
      h('button', { class: cTab === k ? 'on' : '', onclick: () => { cTab = k; render(); } }, l, h('span', { class: 'n' }, String(n))))),
    h('div', { class: 'kpis' }, kpi(`${hoursThisYear(myId())} ${tx('hoursShort')}`, tx('myHours'), 'grn'),
      kpi(asgs.filter((a) => a.employee_id === myId() && a.status === 'done' && a.completed_on?.slice(0, 4) === today().slice(0, 4)).length, tx('coursesDoneYear')),
      kpi(due.length, tx('toConfirm'), due.length ? 'amb' : '', due.length ? () => { cTab = 'resources'; render(); } : undefined)),
    due.length ? card(`${tx('toConfirm')} (${due.length})`, h('ul', { class: 'list' }, due.map(resTile)), { flush: true }) : null,
    feat.length && !cq && !cCat ? card(tx('featured'), h('ul', { class: 'list' }, feat), { flush: true }) : null,
    h('div', { class: 'filters' }, search, cTab !== 'paths' ? h('select', { onchange: (e: Event) => { cCat = (e.target as HTMLSelectElement).value; render(); } },
      opt('', tx('allCats'), !cCat), CATS.map((k) => opt(k, tx(('cat_' + k) as TKey), k === cCat))) : null),
    cTab === 'courses' ? card(null, lc.length ? h('ul', { class: 'list' }, lc.map(courseTile)) : h('div', { class: 'empty' }, tx('noLibCourses')), { flush: true,
      acts: may('resource.edit') ? [h('span', { class: 'xs mut' }, tx('libHelpAdmin'))] : [] })
      : cTab === 'paths' ? card(null, lp.length ? h('ul', { class: 'list' }, lp.map(pathTile)) : h('div', { class: 'empty' }, tx('noPaths')), { flush: true,
        acts: may('course.edit') ? [h('button', { class: 'btn sm p', onclick: () => editPath() }, '+ ' + tx('newPath'))] : [] })
      : card(null, lr.length ? h('ul', { class: 'list' }, lr.map(resTile)) : h('div', { class: 'empty' }, tx('noResources')), { flush: true,
        acts: may('resource.edit') ? [h('button', { class: 'btn sm p', onclick: () => editResource() }, '+ ' + tx('newResource'))] : [] }),
  ];
  requestAnimationFrame(() => document.querySelectorAll<HTMLElement>('.bar i').forEach((i) => { i.style.width = (i.dataset.w ?? '0') + '%'; }));
  return out;
}

function pathView(p: Path) {
  const cs = p.course_ids.map((id) => courses.find((c) => c.id === id)).filter((c): c is Course => Boolean(c));
  const pr = pathProgress(p);
  const prs = rules.filter((r) => (r as Rule & { path_id?: string | null }).path_id === p.id);
  return [
    h('div', { class: 'filters' }, h('button', { class: 'btn', onclick: () => { pathOpen = null; render(); } }, '← ' + tx('center')),
      may('course.edit') ? h('button', { class: 'btn', onclick: () => editPath(p) }, t('edit')) : null,
      may('rule.edit') && p.active ? h('button', { class: 'btn', onclick: () => editRule(p) }, '+ ' + tx('givePath')) : null),
    card(rTitle(p), [p.description ? h('p', { class: 'pre' }, p.description) : null, h('div', { class: 'sm' }, `${pr.done}/${pr.total} ${tx('coursesDone')}`)] as Node[]),
    card(tx('cCourses'), h('ol', { class: 'list' }, cs.map((c, i) => { const st = myCourseState(c); return h('li', { class: 'r', onclick: () => openCourse(c) },
      h('div', { class: 'grow' }, h('div', null, `${i + 1}. `, h('b', null, cTitle(c))), h('div', { class: 'xs mut' }, [c.hours ? `${c.hours} ${tx('hoursShort')}` : null, c.questions_n ? tx('hasQuiz') : null].filter(Boolean).join(' · '))),
      h('span', { class: `pill ${st.tone}` }, st.label)); })), { flush: true }),
    isTeam() ? card(`${tx('rules')} (${prs.length})`, prs.length ? h('ul', { class: 'list' }, prs.map((r) => h('li', { class: may('rule.edit') ? 'r' : '', onclick: may('rule.edit') ? () => editRule(p, r) : undefined },
      h('div', { class: 'grow' }, h('div', null, scopeText(r)), h('div', { class: 'xs mut' }, `${tx('dueWithin')} ${r.due_days} ${tx('daysWord')} · ${r.assigned_n} ${tx('assignedN')}`))))) : h('div', { class: 'empty' }, tx('noPathRules')), { flush: true }) : null,
  ];
}

function editPath(p?: Path) {
  const title = h('input', { required: true, value: p?.title ?? '' }) as HTMLInputElement;
  const titleTh = h('input', { value: p?.title_th ?? '' }) as HTMLInputElement;
  const desc = h('textarea', { rows: 2 }, p?.description ?? '') as HTMLTextAreaElement;
  const feat = h('input', { type: 'checkbox', checked: p?.featured ?? false }) as HTMLInputElement;
  const active = h('input', { type: 'checkbox', checked: p ? p.active : true }) as HTMLInputElement;
  const chosen: string[] = [...(p?.course_ids ?? [])];
  const list = h('ol', { class: 'list' });
  const add = h('select', null) as HTMLSelectElement;
  const draw = () => {
    list.replaceChildren(...chosen.map((id, i) => { const c = courses.find((x) => x.id === id);
      return h('li', null, h('div', { class: 'grow' }, `${i + 1}. ${c ? `${c.code} · ${cTitle(c)}` : '?'}`),
        h('button', { type: 'button', class: 'btn sm ghost', disabled: i === 0 || undefined, onclick: () => { [chosen[i - 1], chosen[i]] = [chosen[i], chosen[i - 1]]; draw(); } }, '↑'),
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { chosen.splice(i, 1); draw(); } }, '×')); }));
    add.replaceChildren(opt('', tx('addCourseToPath'), true), ...courses.filter((c) => c.active && !chosen.includes(c.id)).map((c) => opt(c.id, `${c.code} · ${cTitle(c)}`)));
  };
  add.addEventListener('change', () => { if (add.value) { chosen.push(add.value); draw(); } });
  draw();
  const { close } = sheet(p ? `${t('edit')} · ${rTitle(p)}` : tx('newPath'), [h('div', { class: 'fg' }, field(tx('pathName'), title), field(tx('pathNameTh'), titleTh)),
    field(tx('description'), desc, { full: true }), h('div', { class: 'dsec' }, tx('cCourses')), list, add,
    h('label', { class: 'chk' }, feat, ' ', tx('showFeatured')), p ? h('label', { class: 'chk' }, active, ' ', tx('pathActive')) : null] as Node[],
  [h('button', { type: 'submit', class: 'btn p' }, t('save')), p ? h('button', { type: 'button', class: 'btn d', onclick: () => { close(); delPath(p); } }, tx('delete')) : null].filter((b): b is HTMLButtonElement => Boolean(b)), async () => {
    if (!(await ensureMfa(root, render))) return;
    try { const r = await rpc<Path>('trn_path_save', { p: { id: p?.id ?? '', title: title.value, title_th: titleTh.value, description: desc.value, featured: feat.checked, active: active.checked, course_ids: chosen } });
      close(); toast(tx('saved')); await loadAll(); pathOpen = paths.find((x) => x.id === r.id) ?? null; cTab = 'paths'; render(); } catch { /* shown */ }
  });
}

function editResource(r?: Res) {
  const title = h('input', { required: true, value: r?.title ?? '' }) as HTMLInputElement;
  const titleTh = h('input', { value: r?.title_th ?? '' }) as HTMLInputElement;
  const kind = h('select', null, ['document', 'video', 'recording', 'link'].map((k) => opt(k, tx(('rk_' + k) as TKey), k === (r?.kind ?? 'document')))) as HTMLSelectElement;
  const cat = h('select', null, CATS.map((k) => opt(k, tx(('cat_' + k) as TKey), k === (r?.category ?? 'other')))) as HTMLSelectElement;
  const lg = h('select', null, ['both', 'en', 'th'].map((k) => opt(k, tx(('lg_' + k) as TKey), k === (r?.language ?? 'both')))) as HTMLSelectElement;
  const desc = h('textarea', { rows: 2 }, r?.description ?? '') as HTMLTextAreaElement;
  const link = h('input', { type: 'url', value: r?.link ?? '', placeholder: 'https://' }) as HTMLInputElement;
  const file = h('input', { type: 'file', accept: 'application/pdf' }) as HTMLInputElement;
  const feat = h('input', { type: 'checkbox', checked: r?.featured ?? false }) as HTMLInputElement;
  const active = h('input', { type: 'checkbox', checked: r ? r.active : true }) as HTMLInputElement;
  const scope = h('select', null, ['none', 'everyone', 'unit', 'position'].map((k) => opt(k, tx(('as_' + k) as TKey), k === (r?.ack_scope ?? 'none')))) as HTMLSelectElement;
  const unit = h('select', null, units.map((u) => opt(u.id, `${u.code} · ${u.name}`, u.id === r?.ack_unit_id))) as HTMLSelectElement;
  const pos = h('input', { list: 'trn-positions2', value: r?.ack_position ?? '' }) as HTMLInputElement;
  const posList = h('datalist', { id: 'trn-positions2' }, [...new Set(people.map((p) => p.position).filter((x): x is string => Boolean(x)))].map((p) => h('option', { value: p })));
  const days = h('input', { type: 'number', min: 1, max: 365, value: r?.ack_days ?? 14 }) as HTMLInputElement;
  const again = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const fUnit = field(tx('unit'), unit), fPos = field(tx('position'), pos), fDays = field(tx('ackDays'), days);
  const sync = () => { fUnit.hidden = scope.value !== 'unit'; fPos.hidden = scope.value !== 'position'; fDays.hidden = scope.value === 'none'; };
  scope.addEventListener('change', sync); sync();
  const { close } = sheet(r ? `${t('edit')} · ${rTitle(r)}` : tx('newResource'), [posList,
    h('div', { class: 'fg' }, field(tx('resName'), title), field(tx('resNameTh'), titleTh), field(tx('kind'), kind), field(tx('category'), cat), field(tx('languageF'), lg),
      field(tx('resFile'), file, { help: r?.file_path ? tx('readingReplace') : tx('resFileHelp') }), field(tx('link'), link, { help: tx('resLinkHelp') })),
    field(tx('description'), desc, { full: true }),
    h('div', { class: 'dsec' }, tx('ackSec')),
    h('div', { class: 'fg' }, field(tx('ackWho'), scope, { help: tx('ackWhoHelp') }), fUnit, fPos, fDays),
    r && r.ack_scope !== 'none' ? h('label', { class: 'chk' }, again, ' ', tx('askAgain')) : null,
    h('label', { class: 'chk' }, feat, ' ', tx('showFeatured')), r ? h('label', { class: 'chk' }, active, ' ', tx('resActive')) : null] as Node[],
  [h('button', { type: 'submit', class: 'btn p' }, t('save')), r ? h('button', { type: 'button', class: 'btn d', onclick: () => { close(); delResource(r); } }, tx('delete')) : null].filter((b): b is HTMLButtonElement => Boolean(b)), async () => {
    const f = file.files?.[0];
    if (f && (f.type !== 'application/pdf' || f.size > 50e6)) { toast(tx('readingBad'), 'err'); return; }
    if (!f && !link.value.trim() && !r?.file_path) { toast(tx('resNeedOne'), 'err'); return; }
    if (!(await ensureMfa(root, render))) return;
    const p = { id: r?.id ?? '', title: title.value, title_th: titleTh.value, kind: kind.value, category: cat.value, language: lg.value, description: desc.value, link: link.value,
      featured: feat.checked, active: active.checked, ack_scope: scope.value, ack_unit_id: unit.value, ack_position: pos.value, ack_days: days.value, ask_again: again.checked };
    try {
      const x = await rpc<Res>('trn_resource_save', { p });
      if (f) {
        const path = `${x.id}/${crypto.randomUUID()}.pdf`;
        const up = await sb.storage.from('trn-materials').upload(path, f, { contentType: 'application/pdf', upsert: false });
        if (up.error) { toast(errText(up.error), 'err'); return; }
        await rpc('trn_resource_save', { p: { ...p, id: x.id, file_path: path, ask_again: false } });
      }
      close(); toast(tx('saved')); cTab = 'resources'; await refresh();
    } catch { /* shown */ }
  });
}

/** Who has confirmed the current version of a resource, and who still needs to. */
function whoRead(r: Res) {
  const tree = (id: string): string[] => [id, ...units.filter((u) => u.parent_id === id).flatMap((u) => tree(u.id))];
  const set = r.ack_scope === 'unit' && r.ack_unit_id ? new Set(tree(r.ack_unit_id)) : null;
  const covered = people.filter((p) => r.ack_scope === 'everyone' || (set && p.unit_id && set.has(p.unit_id)) || (r.ack_scope === 'position' && (p.position ?? '').trim().toLowerCase() === (r.ack_position ?? '').trim().toLowerCase()));
  const done = new Map(acks.filter((a) => a.resource_id === r.id && a.version === r.version).map((a) => [a.employee_id, a]));
  const waiting = covered.filter((p) => !done.has(p.id)), yes = covered.filter((p) => done.has(p.id));
  const csv = () => {
    const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = covered.map((p) => [p.employee_no, p.full_name, p.unit_name, done.get(p.id)?.acked_at ?? ''].map(esc).join(','));
    const a = h('a', { href: URL.createObjectURL(new Blob(['\ufeff' + ['employee_no,name,unit,confirmed_at', ...rows].join('\n')], { type: 'text/csv' })), download: `read-confirmations-v${r.version}-${today()}.csv` });
    document.body.append(a); a.click(); a.remove();
  };
  sheet(`${rTitle(r)} · v${r.version}`, [h('div', { class: 'kpis' }, kpi(`${yes.length}/${covered.length}`, tx('confirmedWord'), yes.length === covered.length ? 'grn' : 'amb'), kpi(waiting.length, tx('notYet'), waiting.length ? 'red' : ''),
      kpi(d(r.ack_due_on), tx('confirmBy'))),
    card(`${tx('notYet')} (${waiting.length})`, waiting.length ? h('ul', { class: 'list' }, waiting.map((p) => h('li', null, h('div', { class: 'grow' }, p.full_name, h('span', { class: 'xs mut' }, ` · ${p.unit_name ?? ''}`))))) : h('div', { class: 'empty' }, tx('everyoneRead')), { flush: true }),
    card(`${tx('confirmedWord')} (${yes.length})`, yes.length ? h('ul', { class: 'list' }, yes.map((p) => h('li', null, h('div', { class: 'grow' }, p.full_name, h('span', { class: 'xs mut' }, ` · ${fmtDateTime(done.get(p.id)!.acked_at, lang)}`))))) : h('div', { class: 'empty' }, tx('nothing')), { flush: true })] as Node[],
  [h('button', { type: 'button', class: 'btn', onclick: csv }, tx('downloadCsv'))]);
}

// ---------- delete ----------
type DelKind = 'course' | 'session' | 'record' | 'rule' | 'path' | 'resource';
/** One confirm step for every delete: says what goes with it, asks the authenticator, and logs a reason. */
function delItem(o: { kind: DelKind; id: string; name: string; warn: string; needReason?: boolean; openCount?: number; after?: () => void }) {
  const why = h('input', { placeholder: o.needReason ? tx('delWhyNeeded') : tx('delWhyHint') }) as HTMLInputElement;
  const also = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const { close } = sheet(`${tx('delete')} · ${o.name}`, [h('div', { class: 'banner warn' }, o.warn), field(tx('delWhy'), why, { full: true }),
    o.openCount ? h('label', { class: 'chk' }, also, ' ', tx('delAlsoCancel').replace('{n}', String(o.openCount))) : null, h('div', { class: 'mut sm' }, tx('delLogged'))] as Node[],
  [h('button', { type: 'submit', class: 'btn d' }, tx('delete'))], async () => {
    if (o.needReason && !why.value.trim()) { toast(tx('delWhyNeeded'), 'err'); return; }
    if (!(await ensureMfa(root, render))) return;
    try {
      const r = await rpc<{ file: string | null }>('trn_delete', { p: { kind: o.kind, id: o.id, reason: why.value, cancel_open: also.checked } });
      if (r.file) await sb.storage.from('trn-materials').remove([r.file]);
      close(); toast(tx('deleted')); o.after?.(); await refresh();
    } catch { /* shown */ }
  });
}
function delCourse(c: Course) {
  const ls = asgs.filter((a) => a.course_id === c.id);
  if (ls.some((a) => a.status === 'done') || sess.some((s) => s.course_id === c.id && s.status === 'done') || lics.some((l) => l.course_id === c.id)) { toast(tx('delCourseKept'), 'err'); return; }
  const n = ls.filter((a) => a.status === 'assigned').length, nr = rules.filter((r) => r.course_id === c.id).length, ns = sess.filter((s) => s.course_id === c.id).length;
  delItem({ kind: 'course', id: c.id, name: c.code, warn: tx('delCourseWarn').replace('{a}', String(n)).replace('{r}', String(nr)).replace('{s}', String(ns)), after: () => { courseOpen = null; } });
}
function delRule(r: Rule, name: string) {
  const n = asgs.filter((a) => a.rule_id === r.id && a.status === 'assigned').length;
  delItem({ kind: 'rule', id: r.id, name, warn: tx('delRuleWarn'), openCount: n });
}
function delSession(s: Ses) {
  if (s.status === 'done') { toast(tx('delSesKept'), 'err'); return; }
  const n = sesP.filter((p) => p.session_id === s.id).length;
  delItem({ kind: 'session', id: s.id, name: s.ref, warn: tx('delSesWarn').replace('{n}', String(n)), after: () => { sesOpen = null; } });
}
function delRecord(a: Asg) {
  if (a.employee_id === myId()) { toast(tx('delOwnRecord'), 'err'); return; }
  delItem({ kind: 'record', id: a.id, name: `${a.course_code} · ${a.full_name}`, warn: a.status === 'done' ? tx('delRecDoneWarn') : tx('delRecWarn'), needReason: a.status === 'done' });
}
function delPath(p: Path) {
  const ids = new Set(rules.filter((r) => r.path_id === p.id).map((r) => r.id));
  const n = asgs.filter((a) => a.rule_id && ids.has(a.rule_id) && a.status === 'assigned').length;
  delItem({ kind: 'path', id: p.id, name: rTitle(p), warn: tx('delPathWarn'), openCount: n, after: () => { pathOpen = null; } });
}
function delResource(r: Res) {
  const n = acks.filter((a) => a.resource_id === r.id).length;
  delItem({ kind: 'resource', id: r.id, name: rTitle(r), warn: tx('delResWarn').replace('{n}', String(n)) });
}

// ---------- reports ----------
type Send = { id: string; course_id: string; year: number; sent_at: string; sent_by_name: string | null; summary: { expected: number; completed: number; rate: number } };
let sends: Send[] = [];
let repYear = Number(today().slice(0, 4)), repCourse = '', repUnit = '';
/** A training item counts for a year when it was due that year or finished that year (waived and cancelled ones don't count). */
const inYear = (a: Asg, y: number) => (a.status === 'assigned' || a.status === 'done') && (a.due_on.slice(0, 4) === String(y) || a.completed_on?.slice(0, 4) === String(y));
type Agg = { key: string; label: string; due: number; done: number; onTime: number; late: number; hours: number };
function aggregate(list: Asg[], keyOf: (a: Asg) => [string, string]) {
  const m = new Map<string, Agg>();
  for (const a of list) {
    const [k, l] = keyOf(a);
    const g = m.get(k) ?? { key: k, label: l, due: 0, done: 0, onTime: 0, late: 0, hours: 0 };
    g.due++;
    if (a.status === 'done') { g.done++; if (a.completed_on && a.completed_on <= a.due_on) g.onTime++; g.hours += Number(a.hours ?? 0); }
    else if (a.due_on < today()) g.late++;
    m.set(k, g);
  }
  return [...m.values()].sort((x, y) => x.label.localeCompare(y.label));
}
const rpct = (g: { due: number; done: number }) => (g.due ? Math.round(g.done / g.due * 100) : 0);
function aggTable(rows: Agg[], first: string) {
  return h('div', { class: 'tw' }, h('table', { class: 't' },
    h('thead', null, h('tr', null, [first, tx('repDue'), tx('repDone'), '%', tx('repOnTime'), tx('repLate'), tx('hoursShort')].map((x) => h('th', null, x)))),
    h('tbody', null, rows.map((g) => h('tr', null, h('td', null, g.label), h('td', null, String(g.due)), h('td', null, String(g.done)),
      h('td', null, h('span', { class: `pill ${rpct(g) >= 90 ? 'grn' : rpct(g) >= 60 ? 'amb' : 'red'}` }, rpct(g) + '%')), h('td', null, String(g.onTime)),
      h('td', null, g.late ? h('b', { class: 'red' }, String(g.late)) : '0'), h('td', null, String(Math.round(g.hours * 10) / 10)))))));
}
function aggCsv(name: string, first: string, rows: Agg[]) {
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [[first, 'due', 'done', 'percent', 'on_time', 'overdue', 'hours'].join(','), ...rows.map((g) => [g.label, g.due, g.done, rpct(g), g.onTime, g.late, g.hours].map(esc).join(','))];
  const a = h('a', { href: URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv' })), download: `${name}-${repYear}.csv` });
  document.body.append(a); a.click(); a.remove();
}
async function sendAwareness(c: Course) {
  if (!confirm(tx('repSendConfirm').replace('{c}', `${c.code} · ${cTitle(c)}`).replace('{y}', String(repYear)))) return;
  if (!(await ensureMfa(root, render))) return;
  try { await rpc('trn_awareness_send', { p_course: c.id, p_year: repYear }); toast(tx('repSent')); await refresh(); } catch { /* shown */ }
}
function reportsView() {
  const tree = (id: string): string[] => [id, ...units.filter((u) => u.parent_id === id).flatMap((u) => tree(u.id))];
  const uset = repUnit ? new Set(tree(repUnit)) : null;
  const list = asgs.filter((a) => inYear(a, repYear) && (!repCourse || a.course_id === repCourse) && (!uset || (a.unit_id && uset.has(a.unit_id))));
  const all = aggregate(list, () => ['all', ''])[0] ?? { due: 0, done: 0, onTime: 0, late: 0, hours: 0 };
  const byUnit = aggregate(list, (a) => [a.unit_id ?? '-', a.unit_name ?? tx('noUnit')]);
  const byCourse = aggregate(list, (a) => [a.course_id, `${a.course_code} · ${cTitle(a)}`]);
  const late = list.filter((a) => a.status === 'assigned' && a.due_on < today()).sort((a, b) => a.due_on.localeCompare(b.due_on));
  const lic = lics.filter((l) => ['expiring', 'expired'].includes(l.live_status) && (!uset || (l.unit_id && uset.has(l.unit_id))));
  const aw = courses.filter((c) => c.category === 'security_awareness');
  const years = [...new Set([Number(today().slice(0, 4)), ...asgs.map((a) => Number(a.due_on.slice(0, 4)))])].filter((y) => y <= Number(today().slice(0, 4))).sort((a, b) => b - a);
  const sel = (v: string, opts: Node[], on: (x: string) => void) => { const s = h('select', null, opts) as HTMLSelectElement; s.value = v; s.addEventListener('change', () => { on(s.value); render(); }); return s; };
  return [
    h('div', { class: 'filters' },
      sel(String(repYear), years.map((y) => opt(String(y), String(y))), (x) => { repYear = Number(x); }),
      sel(repCourse, [opt('', tx('allCourses')), ...courses.map((c) => opt(c.id, `${c.code} · ${cTitle(c)}`))], (x) => { repCourse = x; }),
      sel(repUnit, [opt('', tx('allUnits')), ...units.map((u) => opt(u.id, `${u.code} · ${u.name}`))], (x) => { repUnit = x; })),
    h('div', { class: 'kpis' }, kpi(`${rpct(all)}%`, tx('repRate'), rpct(all) >= 90 ? 'grn' : 'amb'), kpi(`${all.done}/${all.due}`, tx('repDoneOfDue')),
      kpi(all.late, tx('repLate'), all.late ? 'red' : ''), kpi(`${Math.round(all.hours * 10) / 10} ${tx('hoursShort')}`, tx('repHours')), kpi(lic.length, tx('repLicWarn'), lic.length ? 'amb' : '')),
    aw.length ? card(tx('repAwareness'), h('ul', { class: 'list' }, aw.map((c) => {
      const ls = asgs.filter((a) => a.course_id === c.id && inYear(a, repYear)); const g = aggregate(ls, () => ['x', ''])[0];
      const last = sends.filter((s) => s.course_id === c.id && s.year === repYear).sort((a, b) => b.sent_at.localeCompare(a.sent_at))[0];
      return h('li', null, h('div', { class: 'grow' }, h('div', null, h('b', null, `${c.code} · ${cTitle(c)}`)),
        h('div', { class: 'xs mut' }, [g ? `${g.done}/${g.due} · ${rpct(g)}%` : tx('repNobodyDue'),
          last ? `${tx('repLastSent')} ${fmtDateTime(last.sent_at, lang)} (${last.summary.completed}/${last.summary.expected})${last.sent_by_name ? ' · ' + last.sent_by_name : ' · ' + tx('repMonthly')}` : tx('repNotSent')].join(' · '))),
        may('awareness.send') && g ? h('button', { class: 'btn sm', onclick: () => sendAwareness(c) }, tx('repSend')) : null);
    })), { flush: true, acts: [h('span', { class: 'xs mut' }, tx('repAwarenessHelp'))] }) : null,
    card(tx('repByUnit'), byUnit.length ? aggTable(byUnit, tx('unit')) : h('div', { class: 'empty' }, tx('nothing')), { flush: true, acts: byUnit.length ? [h('button', { class: 'btn sm', onclick: () => aggCsv('training-by-unit', 'unit', byUnit) }, 'CSV')] : [] }),
    card(tx('repByCourse'), byCourse.length ? aggTable(byCourse, tx('course')) : h('div', { class: 'empty' }, tx('nothing')), { flush: true, acts: byCourse.length ? [h('button', { class: 'btn sm', onclick: () => aggCsv('training-by-course', 'course', byCourse) }, 'CSV')] : [] }),
    late.length ? card(`${tx('repLateList')} (${late.length})`, asgList(late.slice(0, 50), { who: true, course: true }), { flush: true }) : null,
    lic.length ? card(`${tx('repLicWarn')} (${lic.length})`, licList(lic), { flush: true }) : null,
  ];
}

start().catch((e) => mount(root, h('div', { class: 'auth' }, h('div', { class: 'box' }, errText(e), h('button', { class: 'go', onclick: () => location.reload() }, t('retry'))))));
