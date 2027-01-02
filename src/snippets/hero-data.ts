import type { Page } from 'playwright';
import { snippet, text } from './registry.js';
import { list, pageOf, word } from './page.js';

type Args = Record<string, unknown>;
type Row = Record<string, unknown>;

const optional = (args: Args, key: string): string => (typeof args[key] === 'string' || typeof args[key] === 'number' ? String(args[key]) : '');

// Hero answers a bare list or a Collection with its rows under "objects" or "items".
function rows(payload: unknown): Row[] {
  const list = Array.isArray(payload) ? payload : payload && typeof payload === 'object' ? ((payload as Row).objects ?? (payload as Row).items ?? []) : [];
  return (Array.isArray(list) ? list : []).filter((r): r is Row => r !== null && typeof r === 'object');
}

// The window's own sign-in cookies go with the call, so a step file holds no password for Hero's API.
async function callText(page: Page, method: string, path: string, body?: { json?: unknown; form?: Record<string, string> }): Promise<string> {
  const origin = new URL(page.url()).origin;
  if (!/^https?:/.test(origin)) throw new Error('the window shows no Hero page; sign in to Hero in this window first');
  const answer = await page.request.fetch(`${origin}${path}`, { method, data: body?.json, multipart: body?.form, headers: { Accept: 'application/json' } });
  const words = await answer.text();
  if (!answer.ok()) throw new Error(`${method} ${path} answered HTTP ${answer.status()}: ${words.slice(0, 200)}`);
  return words;
}

async function call(page: Page, method: string, path: string, body?: { json?: unknown; form?: Record<string, string> }): Promise<unknown> {
  const words = await callText(page, method, path, body);
  try {
    return words === '' ? {} : JSON.parse(words);
  } catch {
    throw new Error(`${method} ${path} answered something that is not JSON: ${words.slice(0, 120)}`);
  }
}

const date = (value: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`"${value}" is not a date; write year, month and day as 2027-01-31`);
  return value;
};

snippet('hero.findPatient', 'Find a patient in Hero by name through Hero\'s API. with: name, as. saves: id, name', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const name = text(args, 'name');
  // All three keys are needed: Hero answers 400 without them, and "active" alone misses a patient whose status is New.
  const found = rows(await call(page, 'GET', `/cheetah/contacts/search?filter=${encodeURIComponent(name)}&statuses=active,new&fields=dob`));
  const ids = found.map((r) => Number(r.id)).filter(Number.isFinite).sort((a, b) => a - b);
  if (ids.length === 0) throw new Error(`Hero lists no active patient named ${name}`);
  return { value: { id: String(ids[0]), name } };
});

snippet('hero.findOperatory', 'Find an operatory of one clinic through Hero\'s API. with: clinic, operatory, as. saves: id, clinicId, name', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const clinic = rows(await call(page, 'GET', '/cheetah/clinic')).find((c) => c.name === text(args, 'clinic'));
  if (!clinic) throw new Error(`Hero lists no clinic named ${text(args, 'clinic')}`);
  const operatory = rows(await call(page, 'GET', `/cheetah/clinic/${clinic.id}/operatory`)).find((o) => o.name === text(args, 'operatory') && o.isActive !== false);
  if (!operatory) throw new Error(`${text(args, 'clinic')} has no active operatory named ${text(args, 'operatory')}`);
  return { value: { id: String(operatory.id), clinicId: String(clinic.id), name: String(operatory.name) } };
});

snippet('hero.findProvider', 'Find an active provider through Hero\'s API by sign-in name. with: username, as. saves: id, name (first and last name, as Hero\'s provider picker lists the provider)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const username = text(args, 'username');
  const staff = rows(await call(page, 'GET', '/cheetah/staff')).find((s) => s.username === username && String(s.status).toLowerCase() === 'active');
  if (!staff) throw new Error(`Hero lists no active staff member with the sign-in name ${username}`);
  return { value: { id: String(staff.id), name: `${staff.firstName ?? ''} ${staff.lastName ?? ''}`.trim() } };
});

snippet('hero.findAppointmentStatus', 'Read one appointment status, such as Missed, from Hero\'s status page. with: name, as. saves: id, color', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const name = text(args, 'name');
  // ApiAppointmentStatusUtilities.cs GetAppointmentStatus: Hero has no JSON list of statuses, so the page's own sentence per status is read.
  const words = await callText(page, 'GET', '/appointment_status/manage');
  for (const row of words.matchAll(/name is <b>(.*?)<\/b>.*?id="statusColor_(\d+)".*?background-color: ([^";]*)/gs)) {
    if (row[1].trim() === name) return { value: { id: row[2], color: row[3].trim() } };
  }
  throw new Error(`Hero's status page lists no appointment status named ${name}`);
});

snippet('hero.bookAppointment', 'Book one appointment through Hero\'s API, so a run starts from a known appointment. with: patientId, operatoryId, providerId, date (2027-01-31), time (10:00), minutes (30), description, as. saves: id', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const day = date(text(args, 'date'));
  const time = /^(\d{1,2}):(\d{2})$/.exec(text(args, 'time'));
  if (!time) throw new Error(`"${text(args, 'time')}" is not a time; write hours and minutes as 14:30`);
  const minutes = Number(optional(args, 'minutes') || 30);
  if (!Number.isInteger(minutes) || minutes <= 0) throw new Error('"minutes" is a whole number above 0');
  // forceSave=true books past Hero's warnings, such as a provider outside working hours.
  const made = (await call(page, 'POST', `/appointment?startDate=${day}&endDate=${day}&forceSave=true`, {
    json: {
      type: 'Appointment', patient_id: word(args, 'patientId'), operatory_id: Number(word(args, 'operatoryId')), show_on_calendar: true,
      starttime_at: `${day} ${time[1].padStart(2, '0')}:${time[2]}:00`, length: minutes, provider_id: Number(word(args, 'providerId')),
      line_items: [], appointment_tag_ids: [], description: optional(args, 'description') || 'alice workflow run',
    },
  })) as Row;
  const id = made.id ?? (made.data as Row | undefined)?.id;
  if (id === undefined || id === null) throw new Error(`Hero's answer named no appointment id: ${JSON.stringify(made).slice(0, 200)}`);
  return { value: { id: String(id) } };
});

snippet('hero.addOverdueRecare', 'Give a patient one recare that was due some days ago, through Hero\'s API; the patient\'s recare of that type is used again, and an appointment that an earlier run booked from the recare is deleted. with: patientId, recare (the recare type\'s name), daysOverdue (7), as. saves: id, name, dueOn, reused, deletedAppointment', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const name = text(args, 'recare');
  const patientId = word(args, 'patientId');
  const days = Number(optional(args, 'daysOverdue') || 7);
  if (!Number.isInteger(days) || days <= 0) throw new Error('"daysOverdue" is a whole number above 0');
  const held = rows(await call(page, 'GET', `/cheetah/recare?patientId=${encodeURIComponent(patientId)}`)).find((r) => r.name === name && String(r.patientId) === patientId);
  let id = held ? String(held.id) : '';
  let deletedAppointment = '';
  if (held && held.nextAppointmentId) {
    // A recare with a booked appointment shows as scheduled, and the side panel then offers nothing to drag.
    deletedAppointment = String(held.nextAppointmentId);
    await callText(page, 'DELETE', `/appointment/${deletedAppointment}`);
  }
  if (!held) {
    const tag = rows(await call(page, 'GET', '/api/v2/appointment-tag')).find((t) => t.name === name && t.isActive !== false);
    if (!tag) throw new Error(`Hero lists no active recare type named ${name}`);
    // ApiRecareUtilities.cs AddRecareToPatient and EditRecareOnPatient: Hero takes both as a form with the values in one "json" field.
    const added = (await call(page, 'POST', '/appointment_tag_patient/add', { form: { type: 'form_params', json: JSON.stringify({ patient_id: Number(patientId), appointment_tag_id: Number(tag.id) }) } })) as Row;
    const made = (added.appointment_tag_patient as Row | undefined)?.id;
    if (added.success !== true || made === undefined) throw new Error(`Hero refused the recare: ${JSON.stringify(added).slice(0, 200)}`);
    id = String(made);
  }
  const due = new Date(Date.now() - days * 86_400_000);
  const dueOn = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
  const edited = (await call(page, 'POST', `/appointment_tag_patient/edit/${id}`, { form: { type: 'form_params', json: JSON.stringify({ appointment_tag_patient: { id: Number(id), due_on: dueOn } }) } })) as Row;
  if (edited.success !== true) throw new Error(`Hero refused the recare's due date: ${JSON.stringify(edited).slice(0, 200)}`);
  return { value: { id, name, dueOn, reused: Boolean(held), deletedAppointment } };
});

snippet('hero.deletePatientAppointments', 'Clear the appointments that one patient has on the schedule on some days, in every clinic, so a run starts from empty days: delete each one, hide a missed or cancelled one that Hero refuses to delete, and keep a checked-out one, which Hero never removes. with: patientId, dates (a list of days, each 2027-01-31), as. saves: deleted, hidden, kept (lists of ids), count', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const patientId = word(args, 'patientId');
  const operatories: string[] = [];
  for (const clinic of rows(await call(page, 'GET', '/cheetah/clinic'))) {
    for (const operatory of rows(await call(page, 'GET', `/cheetah/clinic/${clinic.id}/operatory`))) operatories.push(`&opIds[]=${operatory.id}`);
  }
  const deleted: string[] = [];
  const hidden: string[] = [];
  const kept: string[] = [];
  for (const day of list(args, 'dates').map(date)) {
    // One day a call: Hero refuses a wide range with "Maximum date range exceeded".
    const events = rows(await call(page, 'GET', `/api/v2/suntory_calendar_event/operatory?startDate=${day}&endDate=${day}&minusOffset=0&plusOffset=0${operatories.join('')}`));
    for (const event of events) {
      if (event.type !== 'Appointment' || String(event.patient_id) !== patientId || event.show_on_calendar === false) continue;
      const refused = await callText(page, 'DELETE', `/appointment/${event.id}`).then(() => '', (e: Error) => e.message);
      if (refused === '') {
        deleted.push(String(event.id));
        continue;
      }
      // Hero keeps a checked-out appointment on the schedule for good; a later step names its own card by the time.
      if (refused.includes('already been checked out')) {
        kept.push(String(event.id));
        continue;
      }
      // Appointment.js _hideAppointment: Hero keeps a missed or cancelled appointment and takes the card off the schedule.
      const hiddenCopy = { type: 'Appointment', patient_id: event.patient_id, operatory_id: event.operatory_id, provider_id: event.provider_id, starttime_at: event.starttime_at, length: event.length, show_on_calendar: false };
      await callText(page, 'PUT', `/appointment/${event.id}?startDate=${day}&endDate=${day}&forceSave=true`, { json: hiddenCopy }).catch((e: Error) => {
        throw new Error(`Hero refused to delete appointment ${event.id} (${refused}) and to hide the appointment (${e.message})`);
      });
      hidden.push(String(event.id));
    }
  }
  return { value: { deleted, hidden, kept, count: deleted.length + hidden.length } };
});

snippet('hero.findFreeTime', 'Find the first time on one day when an operatory has no appointment or block, for a step that books there. with: operatoryId, date (2027-01-31), from (10:00), to (15:00), minutes (30), as. saves: time (10:30)', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const day = date(word(args, 'date'));
  const minutes = args.minutes === undefined ? 30 : Number(args.minutes);
  const clock = (value: unknown, fallback: string): number => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(typeof value === 'string' ? value : fallback);
    if (!m) throw new Error(`"${value}" is not a time; write hours and minutes as 14:30`);
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const taken = rows(await call(page, 'GET', `/api/v2/suntory_calendar_event/operatory?startDate=${day}&endDate=${day}&minusOffset=0&plusOffset=0&opIds[]=${word(args, 'operatoryId')}`))
    .filter((event) => event.show_on_calendar !== false && /\d{2}:\d{2}/.test(String(event.starttime_at).slice(11, 16)))
    .map((event) => {
      const start = clock(String(event.starttime_at).slice(11, 16), '');
      return { start, end: start + Number(event.length ?? 0) };
    });
  for (let start = clock(args.from, '10:00'); start + minutes <= clock(args.to, '15:00'); start += 15) {
    if (taken.every((t) => start + minutes <= t.start || start >= t.end)) return { value: { time: `${Math.floor(start / 60)}:${String(start % 60).padStart(2, '0')}` } };
  }
  throw new Error(`the operatory has no free ${minutes} minutes on ${day}`);
});
