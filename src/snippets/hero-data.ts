import type { Page } from 'playwright';
import { snippet, text } from './registry.js';
import { pageOf, word } from './page.js';

type Args = Record<string, unknown>;
type Row = Record<string, unknown>;

const optional = (args: Args, key: string): string => (typeof args[key] === 'string' || typeof args[key] === 'number' ? String(args[key]) : '');

// Hero answers a bare list or a Collection with its rows under "objects" or "items".
function rows(payload: unknown): Row[] {
  const list = Array.isArray(payload) ? payload : payload && typeof payload === 'object' ? ((payload as Row).objects ?? (payload as Row).items ?? []) : [];
  return (Array.isArray(list) ? list : []).filter((r): r is Row => r !== null && typeof r === 'object');
}

// The window's own sign-in cookies go with the call, so a step file holds no password for Hero's API.
async function call(page: Page, method: string, path: string, body?: { json?: unknown; form?: Record<string, string> }): Promise<unknown> {
  const origin = new URL(page.url()).origin;
  if (!/^https?:/.test(origin)) throw new Error('the window shows no Hero page; sign in to Hero in this window first');
  const answer = await page.request.fetch(`${origin}${path}`, { method, data: body?.json, multipart: body?.form, headers: { Accept: 'application/json' } });
  const words = await answer.text();
  if (!answer.ok()) throw new Error(`${method} ${path} answered HTTP ${answer.status()}: ${words.slice(0, 200)}`);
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

snippet('hero.findPatient', 'Find a patient in Hero by name through Hero\'s API. with: name, as. saves: id, name. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const name = text(args, 'name');
  // All three keys are needed: Hero answers 400 without them, and "active" alone misses a patient whose status is New.
  const found = rows(await call(page, 'GET', `/cheetah/contacts/search?filter=${encodeURIComponent(name)}&statuses=active,new&fields=dob`));
  const ids = found.map((r) => Number(r.id)).filter(Number.isFinite).sort((a, b) => a - b);
  if (ids.length === 0) throw new Error(`Hero lists no active patient named ${name}`);
  return { value: { id: String(ids[0]), name } };
});

snippet('hero.findOperatory', 'Find an operatory of one clinic through Hero\'s API. with: clinic, operatory, as. saves: id, clinicId, name. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const clinic = rows(await call(page, 'GET', '/cheetah/clinic')).find((c) => c.name === text(args, 'clinic'));
  if (!clinic) throw new Error(`Hero lists no clinic named ${text(args, 'clinic')}`);
  const operatory = rows(await call(page, 'GET', `/cheetah/clinic/${clinic.id}/operatory`)).find((o) => o.name === text(args, 'operatory') && o.isActive !== false);
  if (!operatory) throw new Error(`${text(args, 'clinic')} has no active operatory named ${text(args, 'operatory')}`);
  return { value: { id: String(operatory.id), clinicId: String(clinic.id), name: String(operatory.name) } };
});

snippet('hero.findProvider', 'Find an active provider through Hero\'s API by sign-in name. with: username, as. saves: id, name (first and last name, as Hero\'s provider picker lists the provider). unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const username = text(args, 'username');
  const staff = rows(await call(page, 'GET', '/cheetah/staff')).find((s) => s.username === username && String(s.status).toLowerCase() === 'active');
  if (!staff) throw new Error(`Hero lists no active staff member with the sign-in name ${username}`);
  return { value: { id: String(staff.id), name: `${staff.firstName ?? ''} ${staff.lastName ?? ''}`.trim() } };
});

snippet('hero.findAppointmentStatus', 'Read one appointment status, such as Missed, through Hero\'s API. with: name, as. saves: id, color. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const name = text(args, 'name');
  const payload = await call(page, 'GET', '/cheetah/appointment_status');
  const status = rows(payload).concat(rows((payload as Row)?.appointmentStatuses)).find((s) => s.name === name);
  if (!status) throw new Error(`Hero lists no appointment status named ${name}`);
  return { value: { id: String(status.id), color: String(status.color ?? '') } };
});

snippet('hero.bookAppointment', 'Book one appointment through Hero\'s API, so a run starts from a known appointment. with: patientId, operatoryId, providerId, date (2027-01-31), time (10:00), minutes (30), description, as. saves: id. unproven', async (ctx, args) => {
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

snippet('hero.addOverdueRecare', 'Give a patient one recare that was due some days ago, through Hero\'s API. with: patientId, recare (the recare type\'s name), daysOverdue (7), as. saves: id, name, dueOn. unproven', async (ctx, args) => {
  const page = await pageOf(ctx, args);
  const name = text(args, 'recare');
  const days = Number(optional(args, 'daysOverdue') || 7);
  if (!Number.isInteger(days) || days <= 0) throw new Error('"daysOverdue" is a whole number above 0');
  const tag = rows(await call(page, 'GET', '/api/v2/appointment-tag')).find((t) => t.name === name && t.isActive !== false);
  if (!tag) throw new Error(`Hero lists no active recare type named ${name}`);
  // ApiRecareUtilities.cs AddRecareToPatient and EditRecareOnPatient: Hero takes both as a form with the values in one "json" field.
  const added = (await call(page, 'POST', '/appointment_tag_patient/add', { form: { type: 'form_params', json: JSON.stringify({ patient_id: Number(word(args, 'patientId')), appointment_tag_id: Number(tag.id) }) } })) as Row;
  const id = (added.appointment_tag_patient as Row | undefined)?.id;
  if (added.success !== true || id === undefined) throw new Error(`Hero refused the recare: ${JSON.stringify(added).slice(0, 200)}`);
  const due = new Date(Date.now() - days * 86_400_000);
  const dueOn = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
  const edited = (await call(page, 'POST', `/appointment_tag_patient/edit/${id}`, { form: { type: 'form_params', json: JSON.stringify({ appointment_tag_patient: { id: Number(id), due_on: dueOn } }) } })) as Row;
  if (edited.success !== true) throw new Error(`Hero refused the recare's due date: ${JSON.stringify(edited).slice(0, 200)}`);
  return { value: { id: String(id), name, dueOn } };
});
