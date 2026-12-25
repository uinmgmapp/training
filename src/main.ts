import './shared/fonts';
import './shared/styles.css';
import './app.css';
import { sb, whoami, errText, type Whoami } from './shared/supabase';
import { requireSession, signOut, notice, ensureMfa } from './shared/auth';
import { h, mount, toast, fmtDate } from './shared/ui';
import { t, lang } from './shared/i18n';
import { shell, card, field, sheet } from './shared/shell';
import { navGroups } from './shared/nav';
import { tx, type TKey } from './text';

type Course = { id: string; code: string; title: string; title_th: string | null; kind: string; category: string; description: string | null; link: string | null;
  hours: number | null; provider: string | null; pass_mark: number | null; active: boolean; open_n: number; overdue_n: number; done_n: number; rules_n: number };
type Rule = { id: string; course_id: string; scope: 'everyone' | 'unit' | 'position' | 'joiners'; unit_id: string | null; unit_name: string | null; position: string | null;
  due_days: number; repeat_months: number | null; starts_on: string; active: boolean; note: string | null; assigned_n: number };
type Asg = { id: string; course_id: string; course_code: string; course_title: string; course_title_th: string | null; course_kind: string; category: string; course_link: string | null;
  hours: number | null; employee_id: string; employee_no: string | null; full_name: string; position: string | null; unit_id: string | null; unit_name: string | null;
  supervisor_id: string | null; rule_id: string | null; due_on: string; status: 'assigned' | 'done' | 'waived' | 'cancelled'; completed_on: string | null;
  result: string | null; score: number | null; note: string | null; recorded_by_name: string | null; recorded_at: string | null };
type Person = { id: string; employee_no: string | null; full_name: string; position: string | null; unit_id: string | null; unit_name: string | null; supervisor_id: string | null; status: string };
type Unit = { id: string; code: string; name: string; parent_id: string | null };

const TABS = ['dashboard', 'work', 'mine', 'team', 'courses', 'records', 'licences'] as const;
type Tab = typeof TABS[number];
const KINDS = ['classroom', 'online', 'on_the_job', 'external'];
const CATS = ['security_awareness', 'safety', 'compliance', 'onboarding', 'skills', 'leadership', 'other'];

const root = document.getElementById('app')!;
let me: Whoami;
let tab: Tab = (TABS as readonly string[]).includes(location.hash.slice(1)) ? location.hash.slice(1) as Tab : 'dashboard';
let courses: Course[] = [], rules: Rule[] = [], asgs: Asg[] = [], people: Person[] = [], units: Unit[] = [];
let courseOpen: Course | null = null;
let rStatus: 'open' | 'overdue' | 'done' | 'all' = 'open', rCourse = '', rUnit = '', rq = '';
const picked = new Set<string>();

const role = () => (me.access.admin ? 'admin' : me.access.training ?? '');
const isTeam = () => ['admin', 'trainer'].includes(role());
const isAdmin = () => role() === 'admin';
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
const goTab = (k: Tab) => { tab = k; courseOpen = null; picked.clear(); history.replaceState(null, '', '#' + k); render(); };
const statusPill = (a: Asg) => h('span', { class: `pill ${a.status === 'done' ? 'grn' : late(a) ? 'red' : a.status === 'assigned' ? 'amb' : ''}` },
  a.status === 'assigned' ? (late(a) ? tx('overdue') : a.result === 'failed' ? tx('failedRetake') : tx('st_assigned')) : a.status === 'done' ? tx(a.result === 'attended' ? 'res_attended' : 'res_passed') : tx(('st_' + a.status) as TKey));
const mineOpen = () => asgs.filter((a) => a.employee_id === myId() && a.status === 'assigned');
const teamLate = () => asgs.filter((a) => a.supervisor_id === myId() && late(a));
const dueCount = () => mineOpen().filter((a) => a.due_on <= addDays(7)).length + (hasReports() ? teamLate().length : 0) + myLicAlerts().length + toCheck().length;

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
  if (!isTeam() && ['courses', 'records', 'licences'].includes(tab)) tab = 'mine';
  if (!isTeam() && tab === 'dashboard' && !hasReports()) tab = 'mine';
  render();
}

async function loadAll() {
  const [c, r, a, p, u, li, st] = await Promise.all([
    sb.from('trn_courses').select('*').order('code'),
    isTeam() ? sb.from('trn_rules').select('*').order('created_at') : Promise.resolve({ data: [], error: null }),
    sb.from('trn_assignments').select('*').order('due_on').limit(20000),
    sb.rpc('trn_people'),
    isTeam() ? sb.from('units').select('id, code, name, parent_id').eq('active', true).order('code') : Promise.resolve({ data: [], error: null }),
    sb.from('trn_licences').select('*').in('status', ['to_check', 'verified', 'rejected']).order('expires_on').limit(10000),
    sb.rpc('trn_settings'),
  ]);
  for (const x of [c, r, a, p, u, li, st]) if (x.error) throw x.error;
  courses = c.data as Course[]; rules = r.data as Rule[]; asgs = a.data as Asg[]; people = (p.data as Person[]).filter((x) => x.status === 'active'); units = u.data as Unit[]; lics = li.data as Lic[]; remindDays = Number((st.data as { remind_days?: number } | null)?.remind_days ?? 60);
  if (courseOpen) courseOpen = courses.find((x) => x.id === courseOpen!.id) ?? null;
}
async function refresh() { await loadAll(); render(); }

function render() {
  const tabs = TABS.filter((k) => !['dashboard', 'work'].includes(k) && (k !== 'team' || hasReports()) && (!['courses', 'records', 'licences'].includes(k) || isTeam()));
  const view = shell({
    root, active: tab === 'dashboard' ? 'dash' : tab === 'work' ? 'work' : 'trn', brand: tx('title'),
    groups: navGroups(me, '../', { dash: { href: undefined, onclick: () => goTab('dashboard') }, work: { href: undefined, onclick: () => goTab('work'), count: dueCount() || undefined } }),
    title: courseOpen ? `${courseOpen.code} · ${cTitle(courseOpen)}` : tx(tab), crumb: tx('title'), user: me.employee?.email ?? '', onLang: render, tab,
    acts: tab === 'courses' && !courseOpen && isAdmin() ? [h('button', { class: 'btn p', onclick: () => editCourse() }, '+ ' + tx('newCourse'))] : [],
    tabs: tabs.map((k) => ({ key: k, label: tx(k), onclick: () => goTab(k) })),
  });
  mount(view, courseOpen ? courseView(courseOpen) : tab === 'dashboard' ? dashboardView() : tab === 'work' ? workView() : tab === 'mine' ? mineView()
    : tab === 'team' ? teamView() : tab === 'courses' ? coursesView() : tab === 'licences' ? licencesView() : recordsView());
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
    return h('li', { class: isTeam() ? 'r' : '', onclick: isTeam() ? (e: Event) => { if ((e.target as HTMLElement).tagName !== 'INPUT' && (e.target as HTMLElement).tagName !== 'A') showAsg(a); } : undefined },
      cb,
      h('div', { class: 'grow' },
        h('div', null, o.who !== false ? [h('b', null, a.full_name), a.unit_name ? ` · ${a.unit_name}` : ''] : null, o.course !== false ? [o.who !== false ? ' · ' : '', h('span', { class: 'ref' }, a.course_code), ' ', cTitle(a)] : null),
        h('div', { class: 'xs mut' }, [a.status === 'assigned' ? `${tx('due')} ${d(a.due_on)}` : a.completed_on ? `${tx('doneOn')} ${d(a.completed_on)}` : null,
          a.score != null ? `${a.score}%` : null, a.hours ? `${a.hours} ${tx('hoursShort')}` : null, a.note].filter(Boolean).join(' · '))),
      !isTeam() && a.status === 'assigned' && a.course_link && /^https:\/\//i.test(a.course_link) ? h('a', { class: 'btn sm', href: a.course_link, target: '_blank', rel: 'noopener noreferrer' }, tx('openCourse')) : null,
      statusPill(a));
  }));
}

function workView() {
  const mine = mineOpen().filter((a) => a.due_on <= addDays(30));
  const team = hasReports() ? teamLate() : [];
  const toRecord = isTeam() ? asgs.filter(late) : [];
  const ml = myLicAlerts(), tl = hasReports() ? teamLicAlerts() : [], tc = toCheck();
  if (!mine.length && !team.length && !toRecord.length && !ml.length && !tl.length && !tc.length) return h('div', { class: 'empty' }, tx('allClear'));
  return [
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
  return [h('div', { class: 'banner info' }, tx('mineHelp')),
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
      acts: [h('span', { class: 'xs mut' }, `${ls.filter((a) => a.status === 'done').length}/${ls.length}${ls.some(late) ? ' · ' + ls.filter(late).length + ' ' + tx('overdueLow') : ''}`)] });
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
    [tx('provider'), c.provider], [tx('passMark'), c.pass_mark != null ? c.pass_mark + '%' : null], [tx('link'), c.link], [tx('description'), c.description]];
  const sel = open.filter((a) => picked.has(a.id));
  return [
    h('div', { class: 'filters' }, h('button', { class: 'btn', onclick: () => { courseOpen = null; picked.clear(); render(); } }, '← ' + tx('courses')),
      isAdmin() ? h('button', { class: 'btn', onclick: () => editCourse(c) }, t('edit')) : null,
      isAdmin() && c.active ? h('button', { class: 'btn', onclick: () => editRule(c) }, '+ ' + tx('addRule')) : null,
      c.active ? h('button', { class: 'btn', onclick: () => assignPeople(c) }, '+ ' + tx('assignPeople')) : null),
    c.category === 'security_awareness' ? h('div', { class: 'banner info' }, tx('awarenessNote')) : null,
    h('div', { class: 'grid2' },
      card(tx('details'), h('dl', { class: 'dl' }, rowsC.filter(([, v]) => v).flatMap(([a, b]) => [h('dt', null, a), h('dd', null, b as string)]))),
      card(`${tx('rules')} (${rs.length})`, rs.length ? h('ul', { class: 'list' }, rs.map((r) => h('li', { class: isAdmin() ? 'r' : '', onclick: isAdmin() ? () => editRule(c, r) : undefined },
        h('div', { class: 'grow' }, h('div', null, scopeText(r), !r.active ? [' ', h('span', { class: 'pill' }, tx('stopped'))] : null),
          h('div', { class: 'xs mut' }, [`${tx('dueWithin')} ${r.due_days} ${tx('daysWord')}`, r.repeat_months ? `${tx('repeatEvery')} ${r.repeat_months} ${tx('monthsWord')}` : tx('once'),
            `${r.assigned_n} ${tx('assignedN')}`, r.note].filter(Boolean).join(' · ')))))) : h('div', { class: 'empty' }, tx('noRules')), { flush: true })),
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
  const { close } = sheet(c ? `${t('edit')} · ${c.code}` : tx('newCourse'), [
    h('div', { class: 'fg' }, field(tx('courseName'), title), field(tx('courseNameTh'), titleTh), field(tx('category'), cat), field(tx('kind'), kind),
      field(tx('hours'), hours), field(tx('provider'), provider), field(tx('passMark'), pass), field(tx('link'), link, { help: tx('linkHelp') }),
      c ? h('label', { class: 'chk' }, active, ' ', tx('activeCourse')) : null),
    field(tx('description'), desc, { full: true }),
  ] as Node[], [h('button', { type: 'submit', class: 'btn p' }, t('save'))], async () => {
    if (!(await ensureMfa(root, render))) return;
    try {
      const r = await rpc<Course>('trn_course_save', { p: { id: c?.id ?? '', title: title.value, title_th: titleTh.value, kind: kind.value, category: cat.value, hours: hours.value,
        provider: provider.value, pass_mark: pass.value, link: link.value, description: desc.value, active: active.checked } });
      close(); toast(tx('saved')); await loadAll(); courseOpen = courses.find((x) => x.id === r.id) ?? null; render();
    } catch { /* shown */ }
  });
}

function editRule(c: Course, r?: Rule) {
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
  const { close } = sheet(`${r ? t('edit') : tx('addRule')} · ${c.code}`, [posList, h('div', { class: 'mut sm' }, tx('ruleHelp')),
    h('div', { class: 'fg' }, field(tx('who'), scope), fUnit, fPos, field(tx('dueDays'), due, { help: tx('dueDaysHelp') }), field(tx('repeatMonths'), repeat, { help: tx('repeatHelp') }),
      field(tx('startsOn'), starts), field(tx('note'), note), r ? h('label', { class: 'chk' }, active, ' ', tx('ruleActive')) : null), preview] as Node[],
  [h('button', { type: 'submit', class: 'btn p' }, t('save'))], async () => {
    if (!(await ensureMfa(root, render))) return;
    try {
      const x = await rpc<{ made: number }>('trn_rule_save', { p: { id: r?.id ?? '', course_id: c.id, scope: scope.value, unit_id: unit.value, position: pos.value, due_days: due.value,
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
    isAdmin() ? field(tx('whyChange'), why, { full: true }) : null] as Node[], [
    a.status === 'assigned' ? h('button', { type: 'button', class: 'btn p', onclick: () => { close(); recordResults([a]); } }, tx('recordResults')) : null,
    isAdmin() && a.status === 'assigned' ? h('button', { type: 'button', class: 'btn', onclick: () => act('waived') }, tx('waive')) : null,
    isAdmin() && a.status === 'assigned' ? h('button', { type: 'button', class: 'btn d', onclick: () => act('cancelled') }, tx('cancelAsg')) : null,
    isAdmin() && a.status !== 'assigned' ? h('button', { type: 'button', class: 'btn', onclick: () => act('assigned') }, tx('reopen')) : null,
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
    isAdmin() ? h('div', { class: 'filters' }, h('span', { class: 'sm' }, tx('remindBefore')), days, h('span', { class: 'sm' }, tx('daysWord')),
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
    if (isAdmin()) { if (!note.value.trim()) { toast(tx('sayWhy'), 'err'); return; } if (!(await ensureMfa(root, render))) return; }
    try { await rpc('trn_licence_remove', { p_id: l.id, p_note: note.value }); close(); toast(tx('saved')); await refresh(); } catch { /* shown */ }
  };
  const canCheck = isTeam() && l.status === 'to_check' && !mine;
  const canEdit = isTeam() && !mine ? LIVE.includes(l.status) : mine && ['to_check', 'rejected'].includes(l.status);
  const canRemove = isAdmin() ? LIVE.includes(l.status) : mine && ['to_check', 'rejected'].includes(l.status);
  const { close } = sheet(licName(l), [
    l.status === 'rejected' ? h('div', { class: 'banner warn' }, `${tx('ls_rejected')}: ${l.check_note ?? ''}`) : null,
    h('dl', { class: 'dl' }, rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v as string)])),
    canCheck || (isAdmin() && canRemove) ? field(tx('whyChange2'), note, { full: true }) : null] as Node[], [
    l.file_path ? h('button', { type: 'button', class: 'btn', onclick: () => openLicFile(l.file_path!) }, tx('openFile')) : null,
    canCheck ? h('button', { type: 'button', class: 'btn p', onclick: () => check(true) }, tx('accept')) : null,
    canCheck ? h('button', { type: 'button', class: 'btn d', onclick: () => check(false) }, tx('turnDown')) : null,
    canEdit ? h('button', { type: 'button', class: 'btn', onclick: () => { close(); editLic(l); } }, t('edit')) : null,
    l.status === 'verified' && (isTeam() || mine) ? h('button', { type: 'button', class: 'btn', onclick: () => { close(); editLic(undefined, l); } }, tx('renew')) : null,
    canRemove ? h('button', { type: 'button', class: 'btn ghost', onclick: remove }, mine && !isAdmin() ? tx('withdraw') : tx('removeLic')) : null,
  ].filter((b): b is HTMLButtonElement => Boolean(b)) as Node[]);
}

function editLic(l?: Lic, renews?: Lic) {
  const base = l ?? renews;
  const forOthers = isTeam();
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

start().catch((e) => mount(root, h('div', { class: 'auth' }, h('div', { class: 'box' }, errText(e), h('button', { class: 'go', onclick: () => location.reload() }, t('retry'))))));
