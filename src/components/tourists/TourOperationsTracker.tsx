import { useState, type FormEvent } from 'react';
import type { WebsiteEnquiry } from '../../types';
import { BRAND } from '../../../shared/brand';
import { isAdmin } from '../../../shared/roles';
import { api } from '../../lib/api';
import { useWorkspace } from '../../lib/workspace';

type Service = 'hotel' | 'guide' | 'driver' | 'vehicle' | 'island' | 'visa' | 'permit' | 'transfer';
type Readiness = 'Pending' | 'Requested' | 'Confirmed' | 'Not needed';
type ServiceEntry = { state: Readiness; detail: string };
type Checklist = {
  acceptance: string;
  paymentEvidence: string;
  services: Partial<Record<Service, ServiceEntry>>;
  islandPlan?: { departure: string; returnDate: string; boats: string; passengers: string };
};
type TrackedEnquiry = WebsiteEnquiry & { tourChecklist?: Checklist };
type Draft = { owner: string; followUp: string; arrival: string; departure: string; checklist: Checklist };

const services: { key: Service; label: string; instruction: string }[] = [
  { key: 'hotel', label: 'Hotel rooms', instruction: 'Please confirm the hotel, room count and categories, check-in and check-out, nightly rate, meals, cancellation terms and reservation reference.' },
  { key: 'guide', label: 'Guide', instruction: 'Please confirm guide availability, language, itinerary, meeting times, phone number and backup coverage.' },
  { key: 'driver', label: 'Driver', instruction: 'Please confirm driver availability, pickup roster, route, contact number and backup arrangements.' },
  { key: 'vehicle', label: 'Vehicle', instruction: 'Please confirm vehicle registration, seating and luggage capacity, dates, fuel arrangements and backup vehicle.' },
  { key: 'island', label: 'Island / boat', instruction: 'Please confirm the island route, operator and boat, departure and return times, capacity, permits, emergency contact, weather contingency and rates.' },
  { key: 'visa', label: 'Visa authorization', instruction: 'Please verify the immigration authorization reference and check that it covers every traveler. Use the designated secure channel for passport and authorization documents.' },
  { key: 'permit', label: 'Travel permit', instruction: 'Please review the proposed route and travel dates and advise what authorization is required. Traveler and vehicle documents will be supplied through the designated secure channel.' },
  { key: 'transfer', label: 'Airport transfer', instruction: 'Please confirm flight number, local date and time, airport meeting point, passenger and baggage counts, hotel, driver and vehicle.' },
];
const stages = ['Inquiry', 'Quote sent', 'Accepted · verify payment', 'Secured', 'Closed'] as const;
type Stage = typeof stages[number];
const stageColors: Record<Stage, string> = {
  Inquiry: '#64748b',
  'Quote sent': '#4f46e5',
  'Accepted · verify payment': '#a16207',
  Secured: '#047857',
  Closed: '#94a3b8',
};
const inputClass = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const buttonClass = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold';
const emptyService: ServiceEntry = { state: 'Pending', detail: '' };
const emptyIslandPlan = { departure: '', returnDate: '', boats: '', passengers: '' };
const seatsPerBoat = 8;
const maxBoats = 3;

function islandIssue(checklist: Checklist, start: string, end: string): string {
  const plan = checklist.islandPlan;
  const state = checklist.services.island?.state;
  if (state === 'Not needed' || (!plan && state !== 'Confirmed')) return '';
  const boats = Number(plan?.boats);
  const passengers = Number(plan?.passengers);
  if (!plan?.departure || !plan.returnDate || !Number.isInteger(boats) || boats < 1 || boats > maxBoats
      || !Number.isInteger(passengers) || passengers < 1) {
    return 'Enter both sailing dates, a passenger count, and 1 to 3 boats.';
  }
  if (plan.returnDate < plan.departure || (start && plan.departure < start) || (end && plan.returnDate > end)) {
    return 'Sailing dates must be in order and within the tour dates.';
  }
  return passengers > boats * seatsPerBoat
    ? `${passengers} travelers exceed the ${boats * seatsPerBoat} seats on ${boats} boats.`
    : '';
}

function localToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Asmara', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function openServices(lead: TrackedEnquiry) {
  const checklist = lead.tourChecklist;
  return services.filter(({ key }) => {
    const entry = checklist?.services[key];
    return !(entry?.state === 'Not needed' || (entry?.state === 'Confirmed' && entry.detail?.trim()
      && (key !== 'island' || !islandIssue(checklist!, arrival(lead).slice(0, 10), (lead.expectedReturnDate || '').slice(0, 10)))));
  });
}

function salesStage(lead: TrackedEnquiry): Stage {
  const stage = lead.stage || lead.crmStage;
  const ops = lead.operationalBookingStatus;
  if (lead.status === 'Closed' || ops === 'Cancelled' || ops === 'Completed' || stage === 'Completed') return 'Closed';
  const accepted = Boolean(lead.tourChecklist?.acceptance?.trim());
  if (accepted && lead.tourChecklist?.paymentEvidence?.trim() && lead.paymentStatus !== 'Refunded') return 'Secured';
  if (accepted || stage === 'Booked' || lead.status === 'Converted') return 'Accepted · verify payment';
  return stage === 'Quotation Sent' || stage === 'Negotiation' || lead.status === 'Quoted' ? 'Quote sent' : 'Inquiry';
}

function arrival(lead: WebsiteEnquiry) {
  return lead.expectedTravelDate || lead.preferredDate || '';
}

function editDraft(lead: TrackedEnquiry): Draft {
  return {
    owner: lead.assignedAgent || lead.assignedTo || '',
    followUp: lead.nextFollowUpDate || '',
    arrival: arrival(lead).slice(0, 10),
    departure: (lead.expectedReturnDate || '').slice(0, 10),
    checklist: lead.tourChecklist || { acceptance: '', paymentEvidence: '', services: {} },
  };
}

export function TourOperationsTracker({ enquiries, onUpdate }: {
  enquiries: TrackedEnquiry[];
  onUpdate: (lead: TrackedEnquiry) => void;
}) {
  const { user, status: storageStatus, lastError, reload } = useWorkspace();
  const admin = isAdmin(user.role);
  const canEdit = admin || user.role === 'TOUR_OPS' || user.role === 'OPERATIONS';
  const [saving, setSaving] = useState(false);
  const [previousOps, setPreviousOps] = useState<unknown[]>([]);
  const [search, setSearch] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [stageFilter, setStageFilter] = useState<Stage | ''>('');
  const [priority, setPriority] = useState<'all' | 'arrivals' | 'follow-ups'>('all');
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [letterType, setLetterType] = useState<Service>('hotel');
  const [letter, setLetter] = useState('');
  const [message, setMessage] = useState('');
  const today = localToday();
  const horizon = new Date(today + 'T00:00:00Z');
  horizon.setUTCDate(horizon.getUTCDate() + 14);
  const upcomingThrough = horizon.toISOString().slice(0, 10);
  const leads = enquiries.map(lead => ({
    lead,
    stage: salesStage(lead),
    date: arrival(lead).slice(0, 10),
    blockers: openServices(lead),
    month: /^\d{4}-\d{2}/.test(arrival(lead)) ? arrival(lead).slice(0, 7) : 'Dates open',
  }));
  const months = [...new Set(leads.map(row => row.month))].sort();
  const monthCounts = months.map(month => {
    const entries = leads.filter(row => row.month === month);
    return { month, total: entries.length, counts: stages.map(stage => entries.filter(row => row.stage === stage).length) };
  });
  const maxCount = Math.max(1, ...monthCounts.map(row => row.total));
  const needle = search.trim().toLowerCase();
  const departuresAtRisk = leads.filter(({ stage, date, blockers }) =>
    stage !== 'Closed' && date >= today && date <= upcomingThrough && blockers.length > 0);
  const dueFollowUps = leads.filter(({ lead, stage }) =>
    stage !== 'Closed' && Boolean(lead.nextFollowUpDate && lead.nextFollowUpDate.slice(0, 10) <= today));
  const priorityRows = priority === 'arrivals' ? departuresAtRisk : priority === 'follow-ups' ? dueFollowUps : leads;
  const visible = priorityRows.filter(({ lead, stage, month }) =>
    (!monthFilter || month === monthFilter) && (!stageFilter || stage === stageFilter) &&
    (!needle || [lead.fullName, lead.email, lead.id].some(value => value?.toLowerCase().includes(needle)))
  ).sort((a, b) => {
    if (priority === 'arrivals') return a.date.localeCompare(b.date);
    if (priority === 'follow-ups') return (a.lead.nextFollowUpDate || '').localeCompare(b.lead.nextFollowUpDate || '');
    return 0;
  });
  const selected = enquiries.find(lead => lead.id === selectedId);

  function select(lead: TrackedEnquiry) {
    setSelectedId(lead.id);
    setDraft(editDraft(lead));
    setPreviousOps([
      lead.assignedAgent || lead.assignedTo || '', lead.nextFollowUpDate || '',
      arrival(lead), lead.expectedReturnDate || '', lead.tourChecklist?.services ?? {},
      lead.tourChecklist?.islandPlan ?? null,
    ]);
    setLetter('');
    setMessage('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || !selected || !draft || saving) return;
    if (draft.arrival && draft.departure && draft.departure < draft.arrival) {
      setMessage('Departure must be on or after arrival.');
      return;
    }
    const unverified = services.find(({ key }) => {
      const entry = draft.checklist.services[key];
      return entry?.state === 'Confirmed' && !entry.detail.trim();
    });
    if (unverified) {
      setMessage(unverified.label + ' needs an assignment or confirmation reference.');
      return;
    }
    const capacityIssue = islandIssue(draft.checklist, draft.arrival, draft.departure);
    if (capacityIssue && draft.checklist.services.island?.state === 'Confirmed') {
      setMessage(capacityIssue);
      return;
    }
    if (!admin) {
      setSaving(true);
      setMessage('');
      try {
        await api.patch('tour-readiness/' + encodeURIComponent(selected.id), { ...draft, previousOps });
        await reload();
        setSelectedId('');
        setDraft(null);
        setMessage('Progress saved.');
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'Unable to save progress.');
      } finally {
        setSaving(false);
      }
      return;
    }
    onUpdate({
      ...selected,
      assignedAgent: draft.owner.trim(),
      nextFollowUpDate: draft.followUp || undefined,
      expectedTravelDate: draft.arrival || undefined,
      expectedReturnDate: draft.departure || undefined,
      tourChecklist: draft.checklist,
    });
    setMessage('Changes submitted.');
  }

  function prepareLetter() {
    if (!draft || !selected) return;
    const service = services.find(item => item.key === letterType);
    if (!service) return;
    setLetter([
      service.label + ' request | ' + selected.fullName,
      '',
      'Dear [recipient],',
      '',
      'We are preparing arrangements for ' + selected.fullName +
        (selected.partySize ? ' (' + selected.partySize + ' travelers).' : '.'),
      'Tour dates: ' + (draft.arrival || '[arrival date]') + ' to ' + (draft.departure || '[departure date]'),
      'Requested arrangements: ' + (draft.checklist.services[service.key]?.detail.trim() || '[enter the specific dates, duties and requested arrangements]'),
      '',
      ...(service.key === 'island' && draft.checklist.islandPlan?.departure
        ? [`Sailing: ${draft.checklist.islandPlan.departure} to ${draft.checklist.islandPlan.returnDate || '[return date]'} · ${draft.checklist.islandPlan.passengers || '[passenger count]'} travelers · ${draft.checklist.islandPlan.boats || '[boat count]'} boats.`] : []),
      service.instruction,
      '',
      'Kind regards,',
      BRAND.name + ' | Tour Operations',
      BRAND.email,
    ].join('\n'));
  }

  return (
    <details className="rounded-2xl border border-slate-200 bg-white p-5 text-slate-900">
      <summary className="cursor-pointer text-base font-bold">Booking progress and operations</summary>
      <div className="mt-4 space-y-4">
        <p className="text-sm text-slate-600">Sales progress for CRM inquiries, with separate supplier and assignment checks.</p>
        <div className="flex flex-wrap gap-2" aria-label="Operational priorities">
          {([
            ['all', 'All inquiries', leads.length],
            ['arrivals', 'Arrivals needing action in the next 14 days', departuresAtRisk.length],
            ['follow-ups', 'Follow-ups due', dueFollowUps.length],
          ] as const).map(([key, label, count]) => (
            <button type="button" key={key} aria-pressed={priority === key}
              className={buttonClass + ' aria-pressed:bg-indigo-50 aria-pressed:border-indigo-500'}
              onClick={() => { setPriority(key); setMonthFilter(''); setStageFilter(''); }}>
              {label} · {count}
            </button>
          ))}
        </div>
        {monthCounts.length > 0 && (
          <div className="space-y-2" aria-label="CRM pipeline by arrival month">
            {monthCounts.map(({ month, total, counts }) => (
              <div key={month} className="grid grid-cols-[6.5rem_1fr_2rem] items-center gap-2 text-xs">
                <button type="button" className="text-left font-medium hover:underline" onClick={() => { setMonthFilter(month); setStageFilter(''); }}>{month}</button>
                <div className="flex h-5 overflow-hidden rounded bg-slate-100">
                  {counts.map((count, index) => count > 0 && (
                    <button key={stages[index]} type="button"
                      title={stages[index] + ' · ' + count}
                      aria-label={month + ' ' + stages[index] + ' ' + count}
                      style={{ width: (count / maxCount * 100) + '%', backgroundColor: stageColors[stages[index]] }}
                      onClick={() => { setMonthFilter(month); setStageFilter(stages[index]); }}
                    />
                  ))}
                </div>
                <span>{total}</span>
              </div>
            ))}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {stages.map(stage => <span key={stage} className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: stageColors[stage] }} />
                {stage}
              </span>)}
            </div>
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="text-sm">Find a client<input className={inputClass} value={search} onChange={event => setSearch(event.target.value)} /></label>
          <label className="text-sm">Arrival month<select className={inputClass} value={monthFilter} onChange={event => setMonthFilter(event.target.value)}>
            <option value="">All months</option>{months.map(month => <option key={month}>{month}</option>)}
          </select></label>
          <label className="text-sm">Sales stage<select className={inputClass} value={stageFilter} onChange={event => setStageFilter(event.target.value as Stage | '')}>
            <option value="">All stages</option>{stages.map(stage => <option key={stage}>{stage}</option>)}
          </select></label>
        </div>
        <div className="max-h-60 overflow-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-slate-100"><tr><th className="p-2">Client</th><th className="p-2">Arrival</th><th className="p-2">Stage</th><th className="p-2">Next follow-up</th><th className="p-2">Operations</th></tr></thead>
            <tbody>{visible.map(({ lead, stage, blockers }) => (
              <tr key={lead.id} className="border-t border-slate-100">
                <td className="p-2"><button type="button" className="font-semibold text-indigo-700 hover:underline" onClick={() => select(lead)}>{lead.fullName}</button></td>
                <td className="p-2">{arrival(lead) || 'Open'}</td><td className="p-2">{stage}</td>
                <td className="p-2">{lead.nextFollowUpDate || 'Open'}{(lead.assignedAgent || lead.assignedTo) && <span className="block text-xs text-slate-500">{lead.assignedAgent || lead.assignedTo}</span>}</td>
                <td className="p-2 text-xs">{stage === 'Closed' ? 'Closed' : blockers.length ? blockers.map(item => item.label).join(', ') : 'All services checked'}</td>
              </tr>
            ))}</tbody>
          </table>
          {!visible.length && <p className="p-3 text-sm text-slate-600">No matching CRM inquiries.</p>}
        </div>
        {!selected && message && <p role="status" className="text-sm">{message}</p>}
        {selected && draft && (
          <div className="space-y-3 rounded-lg border border-slate-200 p-3">
            <h3 className="font-bold">{selected.fullName}</h3>
            <form onSubmit={save}>
              <fieldset disabled={!canEdit || saving || storageStatus === 'saving'} className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-4">
                  {([{ key: 'owner', label: 'Follow-up owner', type: 'text' }, { key: 'followUp', label: 'Next follow-up', type: 'date' },
                     { key: 'arrival', label: 'Arrival', type: 'date' }, { key: 'departure', label: 'Departure', type: 'date' }] as const).map(({ key, label, type }) => (
                    <label className="text-sm" key={key}>{label}<input className={inputClass} type={type} value={draft[key]}
                      onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></label>
                  ))}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="text-sm">Written acceptance reference<input className={inputClass} readOnly={!admin} value={draft.checklist.acceptance || ''}
                    onChange={event => setDraft({ ...draft, checklist: { ...draft.checklist, acceptance: event.target.value } })} /></label>
                  <label className="text-sm">Verified payment or approved exception<input className={inputClass} readOnly={!admin} value={draft.checklist.paymentEvidence || ''}
                    onChange={event => setDraft({ ...draft, checklist: { ...draft.checklist, paymentEvidence: event.target.value } })} /></label>
                </div>
                {services.map(({ key, label }) => {
                  const entry = draft.checklist.services[key] || emptyService;
                  function updateService(patch: Partial<ServiceEntry>) {
                    setDraft(current => current && {
                      ...current,
                      checklist: { ...current.checklist, services: { ...current.checklist.services, [key]: { ...entry, ...patch } } },
                    });
                  }
                  return <div key={key} className="grid gap-2 sm:grid-cols-[12rem_1fr]">
                    <label className="text-sm">{label}
                      <select className={inputClass} value={entry.state} onChange={event => updateService({ state: event.target.value as Readiness })}>
                        {(['Pending', 'Requested', 'Confirmed', 'Not needed'] as const).map(value => <option key={value}>{value}</option>)}
                      </select>
                    </label>
                    <label className="text-sm">{label} details or reference<input className={inputClass} value={entry.detail} onChange={event => updateService({ detail: event.target.value })} /></label>
                  </div>;
                })}
                {['Requested', 'Confirmed'].includes(draft.checklist.services.island?.state || '') && (
                  <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/50 p-3">
                    <h4 className="text-sm font-semibold">Dahlak sailing plan</h4>
                    <div className="grid gap-2 sm:grid-cols-4">
                      {([
                        ['departure', 'Sailing date', 'date'], ['returnDate', 'Return date', 'date'],
                        ['passengers', 'Travelers on boats', 'number'], ['boats', 'Boats', 'number'],
                      ] as const).map(([key, label, type]) => (
                        <label key={key} className="text-sm">{label}
                          <input className={inputClass} type={type} min={type === 'number' ? 1 : undefined}
                            max={key === 'boats' ? maxBoats : undefined}
                            value={draft.checklist.islandPlan?.[key] || ''}
                            onChange={event => {
                              const value = event.target.value;
                              setDraft(current => current && ({
                                ...current,
                                checklist: {
                                  ...current.checklist,
                                  islandPlan: { ...(current.checklist.islandPlan || emptyIslandPlan), [key]: value },
                                },
                              }));
                            }} />
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-slate-600">
                      {seatsPerBoat} travelers per standard boat · Up to {maxBoats} boats per plan
                      {draft.checklist.islandPlan?.boats ? ` · ${Number(draft.checklist.islandPlan.boats) * seatsPerBoat} seats planned` : ''}
                    </p>
                    {islandIssue(draft.checklist, draft.arrival, draft.departure) && (
                      <p className="text-sm text-amber-800">{islandIssue(draft.checklist, draft.arrival, draft.departure)}</p>
                    )}
                  </div>
                )}
                {canEdit && <button type="submit"  className={buttonClass}>{saving || storageStatus === 'saving' ? 'Saving…' : 'Save progress'}</button>}
              </fieldset>
              <p role="status" className="mt-2 text-sm">{storageStatus === 'error' ? lastError || 'Unable to save.' : message}</p>
            </form>
            <div className="border-t border-slate-200 pt-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-sm">Supplier or assignment letter<select className={inputClass} value={letterType} onChange={event => { setLetterType(event.target.value as Service); setLetter(''); }}>
                  {services.map(service => <option key={service.key} value={service.key}>{service.label}</option>)}
                </select></label>
                <button type="button" className={buttonClass} onClick={prepareLetter}>Prepare draft</button>
              </div>
              {letter && <label className="mt-2 block text-sm">Review and copy the draft<textarea className={inputClass} rows={10} value={letter} onChange={event => setLetter(event.target.value)} /></label>}
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
