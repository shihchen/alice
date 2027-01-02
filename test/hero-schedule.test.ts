import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newSession, runner, Stub } from './stub.js';

// One day of Hero's schedule: two operatories, three time blocks, one card, a right-click menu and a toast that fades and leaves within 1.2 s.
const SCHEDULE = `
  <div id="calPane"></div>
  <div time="9:00" style="position:absolute;left:0;top:60px;width:40px;height:30px">9a</div>
  <div time="10:00" style="position:absolute;left:0;top:100px;width:40px;height:30px">10a</div>
  <div time="23:00" style="position:absolute;left:0;top:5000px;width:40px;height:30px">11p</div>
  <div class="scheduleColumn" id="op1" style="position:absolute;left:60px;top:40px;width:200px;height:300px"><span class="scheduleColumnName">Op 1 - Curve Dental</span>
    <div class="apptBorder" id="card" style="margin-top:20px;height:30px"><div class="apptStatus" style="background-color: rgb(139, 0, 139);width:6px;height:6px"></div>
      <div dojoattachpoint="header" class="apptHeader"><span class="apptHeaderText">9:00 am - 9:30 am <span class="patientDisplayName">Totoro Workflow (NP)</span><span class="privacyName">Patient</span></span></div></div></div>
  <div class="scheduleColumn" id="op2" style="position:absolute;left:300px;top:40px;width:200px;height:300px"><span class="scheduleColumnName">Op 2 - Curve Dental</span></div>
  <div id="popupHolder"></div>
  <script>
    let items = [{ name: 'Edit' }, { name: 'Confirmed', off: true }, { name: 'Missed' }];
    const card = document.getElementById('card');
    card.oncontextmenu = (e) => {
      e.preventDefault();
      popupHolder.innerHTML = '<div>' + items.map((i) => '<div class="dijitMenuItem' + (i.off ? ' dijitMenuItemDisabled' : '') + '"><span class="dijitMenuItemLabel">' + i.name + '</span></div>').join('') + '</div>';
      for (const label of popupHolder.querySelectorAll('.dijitMenuItemLabel')) label.onclick = () => {
        popupHolder.innerHTML = '';
        if (label.textContent !== 'Missed') return;
        items = [{ name: 'Hide on scheduler' }];
        const toast = document.createElement('div');
        toast.setAttribute('dojoattachpoint', 'clipNode');
        toast.innerHTML = '<span>Saved</span>';
        document.body.appendChild(toast);
        setTimeout(() => { toast.style.opacity = '0.5'; }, 400);
        setTimeout(() => toast.remove(), 1200);
      };
    };
    document.onkeydown = (e) => { if (e.key === 'Escape') popupHolder.innerHTML = ''; };
    let dragging = false;
    card.querySelector('[dojoattachpoint=header]').onmousedown = () => { dragging = true; };
    document.onmouseup = (e) => {
      if (!dragging) return;
      dragging = false;
      if (window.ignoreDrops) return;
      const column = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.classList.contains('scheduleColumn'));
      if (column) { column.appendChild(card); card.dataset.y = String(Math.round(e.clientY)); }
    };
  </script>`;

vi.setConfig({ testTimeout: 30_000 });

let stub: Stub;
const session = newSession();
const run = runner(session);
const open = () => run('web.open', { url: `${stub.url}/schedule/` });
const deleted: string[] = [];

beforeAll(async () => {
  stub = await Stub.start((r) => {
    if (r.path === '/schedule/') return { html: SCHEDULE };
    if (r.path.startsWith('/cheetah/contacts/search')) return { json: { items: [{ id: 240 }, { id: 222 }] } };
    if (r.path === '/cheetah/clinic') return { json: { objects: [{ id: 1, name: 'Curve Dental' }, { id: 2, name: 'Second Clinic' }] } };
    if (r.path === '/cheetah/clinic/1/operatory') return { json: { objects: [{ id: 3, name: 'Op 1', isActive: true }] } };
    if (r.path === '/cheetah/clinic/2/operatory') return { json: { objects: [{ id: 9, name: 'ChairC', isActive: true }, { id: 8, name: 'Old', isActive: false }] } };
    if (r.path === '/cheetah/staff') return { json: [{ id: '2', username: 'doctor', status: 'Active', firstName: 'Dr. Training', lastName: 'Doctor' }, { id: '83', username: 'gone', status: 'Inactive' }] };
    if (r.path === '/appointment_status/manage') return { html: 'The name is <b>Confirmed</b> <input id="statusColor_2" style="background-color: #00FF00;"> The name is <b>Missed</b> <input id="statusColor_3" style="background-color: #8B008B;">' };
    if (r.method === 'POST' && r.path.startsWith('/appointment?')) return { json: { id: 61 } };
    if (r.path.startsWith('/api/v2/suntory_calendar_event/operatory')) {
      return { json: [
        { id: 70, type: 'Appointment', patient_id: '222', show_on_calendar: true },
        { id: 71, type: 'Appointment', patient_id: '555', show_on_calendar: true },
        { id: 72, type: 'Appointment', patient_id: '222', show_on_calendar: false },
        { id: 73, type: 'Block Booking', patient_id: null, show_on_calendar: true },
        { id: 74, type: 'Appointment', patient_id: '222', show_on_calendar: true, operatory_id: '9', provider_id: '2', starttime_at: '2027-01-05 10:00:00', length: 30 },
        { id: 75, type: 'Appointment', patient_id: '222', show_on_calendar: true, operatory_id: '9', provider_id: '2', starttime_at: '2027-01-05 09:30:00', length: 30 },
      ] };
    }
    if (r.method === 'DELETE' && r.path === '/appointment/75') return { status: 400, json: { not_fixable_errors: [{ message: 'You can not modify this appointment as it has already been checked out.' }] } };
    if (r.method === 'DELETE' && r.path === '/appointment/74') return { status: 400, json: { message: 'missed' } };
    if (r.method === 'DELETE') {
      deleted.push(r.path);
      return { json: {} };
    }
    return { html: '' };
  });
});
afterAll(async () => {
  await session.close();
  await stub.stop();
});

describe('Hero schedule snippets', () => {
  it('finds a card by operatory and patient while privacy mode shows a stand-in name', async () => {
    await open();
    expect((await run('hero.waitForAppointment', { operatory: 'Op 1', patient: 'Totoro' })).value.start).toBe('9:00 am');
    await run('hero.waitForAppointment', { operatory: 'Op 1', patient: 'Totoro', time: '9:00' });
    const late = await run('hero.waitForAppointment', { operatory: 'Op 1', patient: 'Totoro', time: '13:30', timeoutMs: 300 }).catch((x) => x);
    expect(late.message).toBe('Op 1 shows no appointment for Totoro at 1:30 pm');
    await run('hero.waitForAppointment', { operatory: 'Op 2', patient: 'Totoro', state: 'gone', timeoutMs: 300 });
    const unknown = await run('hero.waitForAppointment', { operatory: 'Op 9', patient: 'Totoro', state: 'gone', timeoutMs: 300 }).catch((x) => x);
    expect(unknown.message).toBe('Hero\'s schedule shows no operatory Op 9');
    const e = await run('hero.waitForAppointment', { operatory: 'Op 2', patient: 'Totoro', timeoutMs: 300 }).catch((x) => x);
    expect(e.message).toBe('Op 2 shows no appointment for Totoro');
  });

  it('reads the menu, refuses a greyed item and names the items on a missing one', async () => {
    await open();
    const menu = await run('hero.readAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro' });
    expect(menu.value).toEqual({ items: ['Edit', 'Confirmed', 'Missed'], disabled: ['Confirmed'], count: 3 });
    const off = await run('hero.pressAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro', item: 'Confirmed' }).catch((x) => x);
    expect(off.message).toBe('the appointment menu shows "Confirmed" greyed out');
    await run('hero.readAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro' });
    const none = await run('hero.pressAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro', item: 'Delete' }).catch((x) => x);
    expect(none.message).toBe('the appointment menu offers no "Delete"; the menu offers Edit, Confirmed, Missed');
  });

  it('counts a toast that faded before the toast step ran, and counts the toast once', async () => {
    await open();
    await run('hero.pressAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro', item: 'Missed' });
    await new Promise((r) => setTimeout(r, 1_800));
    expect((await run('hero.waitForToast', { text: 'Saved' })).value.text).toBe('Saved');
    const again = await run('hero.waitForToast', { text: 'Saved', timeoutMs: 300 }).catch((x) => x);
    expect(again.message).toBe('Hero showed no "Saved" toast');
    await run('hero.readAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro', only: ['Hide on scheduler'] });
    const more = await run('hero.readAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro', only: ['Edit'] }).catch((x) => x);
    expect(more.message).toBe('the appointment menu offers Hide on scheduler; the step wants only Edit');
  });

  it('counts a toast once when the toast step runs before the fade', async () => {
    await open();
    await run('hero.pressAppointmentMenu', { operatory: 'Op 1', patient: 'Totoro', item: 'Missed' });
    await run('hero.waitForToast', { text: 'Saved' });
    await new Promise((r) => setTimeout(r, 700));
    const again = await run('hero.waitForToast', { text: 'Saved', timeoutMs: 300 }).catch((x) => x);
    expect(again.message).toBe('Hero showed no "Saved" toast');
  });

  it('fails a drag that Hero swallowed', async () => {
    await open();
    await (await session.page()).evaluate(() => { (window as unknown as { ignoreDrops: boolean }).ignoreDrops = true; });
    const e = await run('hero.moveAppointment', { operatory: 'Op 1', patient: 'Totoro', toOperatory: 'Op 2', toTime: '10:00' }).catch((x) => x);
    expect(e.message).toBe('the drag to Op 2 left no new appointment and no Save Anyway question');
  });

  it('drags a card to another operatory at a time block, and refuses a time that the window does not show', async () => {
    await open();
    await run('hero.moveAppointment', { operatory: 'Op 1', patient: 'Totoro', toOperatory: 'Op 2', toTime: '10:00' });
    await run('hero.waitForAppointment', { operatory: 'Op 2', patient: 'Totoro' });
    const page = await session.page();
    expect(Number(await page.locator('#card').getAttribute('data-y'))).toBe(115);
    const late = await run('hero.moveAppointment', { operatory: 'Op 2', patient: 'Totoro', toOperatory: 'Op 1', toTime: '23:00' }).catch((x) => x);
    expect(late.message).toBe('23:00 is outside the hours that the window shows for Op 1; pick a time that the schedule shows without scrolling');
  });

  it('reads the status colour and fails on another colour', async () => {
    await open();
    expect((await run('hero.readAppointmentStatusColor', { operatory: 'Op 1', patient: 'Totoro', color: '#8B008B' })).value.color).toBe('rgb(139, 0, 139)');
    const e = await run('hero.readAppointmentStatusColor', { operatory: 'Op 1', patient: 'Totoro', color: '#00FF00' }).catch((x) => x);
    expect(e.message).toBe('the status mark is rgb(139, 0, 139); the step wants #00FF00');
  }, 40_000);
});

describe('Hero data snippets', () => {
  it('finds the oldest patient, an active operatory, an active provider and a status colour through the window', async () => {
    await open();
    expect((await run('hero.findPatient', { name: 'Totoro Workflow' })).value).toEqual({ id: '222', name: 'Totoro Workflow' });
    expect(stub.seen.at(-1)!.path).toBe('/cheetah/contacts/search?filter=Totoro%20Workflow&statuses=active,new&fields=dob');
    expect((await run('hero.findOperatory', { clinic: 'Second Clinic', operatory: 'ChairC' })).value).toEqual({ id: '9', clinicId: '2', name: 'ChairC' });
    const old = await run('hero.findOperatory', { clinic: 'Second Clinic', operatory: 'Old' }).catch((x) => x);
    expect(old.message).toBe('Second Clinic has no active operatory named Old');
    expect((await run('hero.findProvider', { username: 'doctor' })).value).toEqual({ id: '2', name: 'Dr. Training Doctor' });
    expect((await run('hero.findAppointmentStatus', { name: 'Missed' })).value).toEqual({ id: '3', color: '#8B008B' });
  });

  it('books an appointment with Hero\'s own field names', async () => {
    await open();
    const out = await run('hero.bookAppointment', { patientId: '222', operatoryId: 3, providerId: '2', date: '2027-01-05', time: '9:30' });
    expect(out.value).toEqual({ id: '61' });
    const sent = stub.seen.at(-1)!;
    expect(sent.path).toBe('/appointment?startDate=2027-01-05&endDate=2027-01-05&forceSave=true');
    expect(sent.body).toMatchObject({ type: 'Appointment', patient_id: '222', operatory_id: 3, provider_id: 2, starttime_at: '2027-01-05 09:30:00', length: 30 });
  });

  it('deletes only the patient\'s own shown appointments and hides one that Hero refuses to delete', async () => {
    await open();
    deleted.length = 0;
    const out = await run('hero.deletePatientAppointments', { patientId: '222', dates: ['2027-01-05'] });
    expect(out.value).toEqual({ deleted: ['70'], hidden: ['74'], kept: ['75'], count: 2 });
    expect((await run('hero.findFreeTime', { operatoryId: '9', date: '2027-01-05', from: '9:30', to: '12:00' })).value).toEqual({ time: '10:30' });
    expect(deleted).toEqual(['/appointment/70']);
    const hide = stub.seen.find((s) => s.method === 'PUT')!;
    expect(hide.path).toBe('/appointment/74?startDate=2027-01-05&endDate=2027-01-05&forceSave=true');
    expect(hide.body).toMatchObject({ patient_id: '222', show_on_calendar: false });
    expect(stub.seen.find((s) => s.path.startsWith('/api/v2/suntory_calendar_event'))!.path).toContain('&opIds[]=3&opIds[]=9&opIds[]=8');
  });

  it('makes a weekday after today and counts days from a given date', async () => {
    const tuesday = (await run('make.date', { weekday: 'Tuesday' })).value as string;
    const [y, m, d] = tuesday.split('-').map(Number);
    const made = new Date(y, m - 1, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    expect(made.getDay()).toBe(2);
    expect(made.getTime()).toBeGreaterThan(today.getTime());
    expect((made.getTime() - today.getTime()) / 86_400_000).toBeLessThanOrEqual(7.5);
    expect((await run('make.date', { from: '2027-01-31', days: 1 })).value).toBe('2027-02-01');
  });
});
