import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import type { Ticket } from "../../types";
import { memberBenefits, rewardLabels, type ClubState } from "../../../shared/airClub";

const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900";
const button = "rounded-lg bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-50";

export function AirClubView({ tickets, admin }: { tickets: Ticket[]; admin: boolean }) {
  const [state, setState] = useState<ClubState>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [member, setMember] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [query, setQuery] = useState("");
  const reload = () => api.get<ClubState>("air-club").then(setState).catch(err => setError(err.message));
  useEffect(() => { void reload(); }, []);
  const submit = async (action: string, values: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setState(await api.post<ClubState>("air-club", { action, ...values }));
      setNotice("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The change could not be saved.");
    } finally {
      setBusy(false);
    }
  };
  const form = (event: FormEvent<HTMLFormElement>, action: string, values: Record<string, unknown> = {}) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const numberFields = ["miles", "flightMiles"];
    void submit(action, { ...data, ...Object.fromEntries(numberFields.filter(key => key in data).map(key => [key, Number(data[key])])), ...values });
  };

  const sales = Object.values(state?.sales ?? {});
  const sale = sales.find(item => item.ticketId === ticketId);
  const selected = state?.members[member];
  const benefits = selected && state ? memberBenefits(state, member) : undefined;
  const results = Object.entries(state?.members ?? {}).filter(([, item]) =>
    [item.name, item.id, item.code].some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
  const claims = state?.claims.filter(claim => admin || claim.member === member) ?? [];

  return (
    <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 text-slate-900">
      <header>
        <h2 className="text-2xl font-bold">Air Travel Club</h2>
        <p className="mt-1 text-sm text-slate-600">Enroll ticket buyers, record direct referrals, and manage Club Miles and rewards.</p>
      </header>
      {error && <p role="alert" className="text-red-700">{error} <button type="button" className="underline" onClick={reload}>Refresh</button></p>}
      {notice && <p role="status" className="text-emerald-800">{notice}</p>}
      {!state && !error && <p>Loading club records…</p>}
      {state && <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          <h3 className="font-semibold">Ticket enrollment</h3>
          <label className="block">Issued ticket
            <select className={field} value={ticketId} onChange={event => setTicketId(event.target.value)}>
              <option value="">Choose a ticket</option>
              {tickets.filter(ticket => ticket.airline).map(ticket => <option key={ticket.id} value={ticket.id}>
                {ticket.passengerName || ticket.touristName} · {ticket.ticketNumber} · {ticket.departureDate}
              </option>)}
            </select>
          </label>
          {ticketId && !sale && <form className="space-y-3" onSubmit={event => form(event, "register", { ticketId })}>
            <label className="block">Airline e-ticket number
              <input className={field} required name="airlineTicketNumber" inputMode="numeric" pattern="[0-9]{13}" maxLength={13} />
            </label>
            <label className="block">Direct referral code (optional)
              <input className={field} name="referralCode" maxLength={24} />
            </label>
            <button className={button} disabled={busy}>Record sale and enroll traveler</button>
          </form>}
          {sale && <p>Club sale status · {sale.voided ? "Voided" : sale.confirmedAt ? "Confirmed" : "Pending verification"}</p>}
          {admin && sale && !sale.voided && !sale.confirmedAt && <form className="space-y-3" onSubmit={event => form(event, "confirm", { ticketId })}>
            <label className="block">Club Miles earned per eligible member
              <input className={field} required type="number" name="miles" min={0} max={100000} step={1} />
            </label>
            <p className="text-sm text-slate-600">Verify that the traveler completed the journey and the fare was reconciled before confirming.</p>
            <button className={button} disabled={busy}>Confirm flown ticket</button>
          </form>}
          {admin && sale && !sale.voided && <button type="button" className={button} disabled={busy} onClick={() => {
            if (window.confirm("Void this club sale and reverse its miles and referral credit?")) void submit("void", { ticketId });
          }}>Void club sale</button>}
          {admin && <form className="space-y-3 border-t pt-4" onSubmit={event => form(event, "settings")}>
            <label className="block">Miles required for a flight reward (0 disables new requests)
              <input key={state.flightMiles} className={field} required type="number" name="flightMiles" min={0} max={10000000} defaultValue={state.flightMiles} />
            </label>
            <button className={button} disabled={busy}>Save flight reward setting</button>
          </form>}
        </div>
        <div className="space-y-4">
          <h3 className="font-semibold">Members and rewards</h3>
          <label className="block">Search by name, member ID, or code
            <input className={field} value={query} onChange={event => setQuery(event.target.value)} />
          </label>
          <label className="block">Member
            <select className={field} value={member} onChange={event => setMember(event.target.value)}>
              <option value="">Choose a member</option>
              {results.map(([key, item]) => <option key={key} value={key}>{item.name} · {item.id}</option>)}
            </select>
          </label>
          {selected && benefits && <div className="space-y-4">
            <div className="rounded-xl bg-slate-900 p-5 text-white">
              <p className="text-sm text-slate-300">EritreaVisit Air Travel Club · {benefits.tier}</p>
              <p className="text-xl font-semibold">{selected.name}</p>
              <p>Member ID {selected.id}</p>
              <p>Referral code {selected.code}</p>
              <p>{benefits.miles.toLocaleString()} Club Miles · {benefits.referrals} qualifying referrals in 12 months</p>
            </div>
            <form className="space-y-3" onSubmit={event => form(event, "claim", { member })}>
              <label className="block">Reward
                <select className={field} required name="reward">
                  <option value="">Choose a reward</option>
                  <option value="discount" disabled={!benefits.canDiscount}>{benefits.discount}% service-fee discount</option>
                  <option value="drop-off" disabled={!benefits.canRide}>{rewardLabels["drop-off"]}</option>
                  <option value="flight" disabled={!state.flightMiles || benefits.miles < state.flightMiles}>{rewardLabels.flight}</option>
                </select>
              </label>
              <label className="block">Booking or pickup details
                <textarea className={field} required maxLength={500} name="details" />
              </label>
              <button className={button} disabled={busy}>Request reward</button>
            </form>
          </div>}
        </div>
      </div>}
      {claims.length > 0 && <div className="space-y-3 border-t pt-4">
        <h3 className="font-semibold">Reward requests</h3>
        {[...claims].reverse().map(claim => <article key={claim.id} className="space-y-2 rounded-lg border p-3">
          <p className="font-medium">{state?.members[claim.member]?.name} · {rewardLabels[claim.reward]} · {claim.status}</p>
          <p className="whitespace-pre-wrap text-sm">{claim.details}</p>
          {claim.discount > 0 && <p className="text-sm">{claim.discount}% of the agency service fee</p>}
          {claim.miles > 0 && <p className="text-sm">{claim.miles} Club Miles · Confirm taxes and any separate charges before issuing.</p>}
          {admin && claim.status === "Pending" && <div className="flex gap-2">
            <button className={button} disabled={busy} onClick={() => submit("approve", { claimId: claim.id })}>Approve</button>
            <button className={button} disabled={busy} onClick={() => submit("decline", { claimId: claim.id })}>Decline</button>
          </div>}
        </article>)}
      </div>}
    </section>
  );
}
