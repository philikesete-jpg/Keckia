import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { records } from "../db/schema.ts";
import type { Ticket } from "../src/types.ts";
import { canManageAirClub, canUseAirClub, memberBenefits, rewardLabels, type ClubState, type Reward } from "../shared/airClub.ts";
import type { ApiRequest, ApiResponse, SessionUser } from "./api.ts";

const collection = "airClubLedger";
const ledgerKey = and(eq(records.collection, collection), eq(records.id, "club"));
const initialState = (): ClubState => ({ members: {}, sales: {}, claims: [], flightMiles: 0 });

function travelerId(ticket: Ticket) {
  if (ticket.clientId) return `client:${ticket.clientId}`;
  if (ticket.touristId && !ticket.touristId.startsWith("t-custom-")) return `tourist:${ticket.touristId}`;
  return "";
}

const response = (status: number, error: string): ApiResponse => ({ status, body: { error } });
const success = (body: ClubState): ApiResponse => ({ status: 200, body });

export async function airClub(req: ApiRequest, user: SessionUser): Promise<ApiResponse> {
  if (!canUseAirClub(user.role)) return response(403, "Air Travel Club is restricted to the ticketing team.");
  const db = await getDb();
  const [row] = await db.select().from(records).where(ledgerKey).limit(1);
  const state: ClubState = row?.data.state ?? initialState();
  if (req.method === "GET") return success(state);
  if (req.method !== "POST") return response(405, "Use POST to update the club.");
  const admin = canManageAirClub(user.role);
  const { action, ticketId, referralCode, member, reward, details, claimId, flightMiles, miles, airlineTicketNumber } = req.body ?? {};
  const now = new Date();

  if (action === "register" || action === "confirm" || action === "void") {
    if (action !== "register" && !admin) return response(403, "Ticketing Admin approval is required.");
    if (typeof ticketId !== "string") return response(400, "Select a ticket.");
    const [ticketRow] = await db.select().from(records)
      .where(and(eq(records.collection, "tickets"), eq(records.id, ticketId))).limit(1);
    if (!ticketRow || (!admin && ticketRow.createdBy !== user.username)) return response(404, "Ticket is unavailable.");
    const ticket = ticketRow.data as Ticket;
    const linked = Object.entries(state.sales).find(([, sale]) => sale.ticketId === ticketId);
    const number = linked?.[0] || String(airlineTicketNumber || ticket.ticketNumber || "").replace(/[\s-]/g, "");
    const saleKey = /^[0-9]{13}$/.test(number) ? number : "";
    if (!saleKey || !ticket.airline) return response(400, "An issued airline ticket with a 13-digit e-ticket number is required.");
    const existing = state.sales[saleKey];
    if (action === "void") {
      if (!existing || existing.ticketId !== ticketId) return response(404, "This ticket is absent from the club ledger.");
      existing.voided = true;
    } else {
      const traveler = travelerId(ticket);
      if (!traveler) return response(400, "Link the ticket to an existing traveler profile first.");
      if (["Cancelled", "Refunded"].includes(ticket.status) || ticket.paymentStatus === "Refunded") {
        return response(400, "A canceled or refunded ticket is ineligible.");
      }
      if (action === "register") {
        if (existing) return response(409, "This e-ticket is already recorded.");
        const code = typeof referralCode === "string" ? referralCode.trim().toUpperCase() : "";
        const referrer = code && Object.keys(state.members).find(key => state.members[key].code === code);
        if (code && !referrer) return response(400, "Referral code was not found.");
        if (referrer === traveler) return response(400, "Self-referrals are ineligible.");
        if (referrer) {
          const previous = await db.select().from(records).where(eq(records.collection, "tickets"));
          const earlierSale = previous.some((item: typeof ticketRow) => item.id !== ticketId
            && travelerId(item.data as Ticket) === traveler
            && item.createdAt && ticketRow.createdAt && item.createdAt <= ticketRow.createdAt
            && !["Cancelled", "Refunded"].includes(item.data.status));
          if (earlierSale || Object.values(state.sales).some(sale => sale.traveler === traveler && !sale.voided)) {
            return response(400, "Referral rewards apply to the traveler's first qualifying purchase.");
          }
        }
        if (!state.members[traveler]) {
          state.members[traveler] = {
            id: "EV-AIR-" + randomBytes(8).toString("hex").toUpperCase(),
            code: randomBytes(6).toString("hex").toUpperCase(),
            name: String(ticket.passengerName || ticket.touristName || "Traveler"),
          };
        }
        state.sales[saleKey] = { ticketId, traveler, referrer: referrer || undefined, miles: 0 };
      } else {
        if (!existing || existing.ticketId !== ticketId || existing.traveler !== traveler || existing.voided || existing.confirmedAt) {
          return response(409, "There is no pending club sale for this ticket.");
        }
        const finalDeparture = Date.parse(ticket.returnFlightDate || ticket.returnDate || ticket.departureDate);
        if (!Number.isFinite(finalDeparture) || finalDeparture >= now.getTime() || ticket.paymentStatus !== "Paid") {
          return response(400, "Confirm only after all flights are completed and the ticket is fully paid.");
        }
        if (!Number.isSafeInteger(miles) || miles < 0 || miles > 100000) return response(400, "Enter a valid whole number of Club Miles.");
        existing.confirmedAt = now.toISOString();
        existing.miles = miles;
      }
    }
  } else if (action === "claim") {
    if (typeof member !== "string" || !Object.hasOwn(state.members, member)
      || typeof reward !== "string" || !Object.hasOwn(rewardLabels, reward)
      || typeof details !== "string" || !details.trim() || details.length > 500) {
      return response(400, "Choose a member and reward and enter the booking or pickup details.");
    }
    const benefits = memberBenefits(state, member, now);
    const eligible = reward === "discount" ? benefits.canDiscount
      : reward === "drop-off" ? benefits.canRide
      : state.flightMiles > 0 && benefits.miles >= state.flightMiles;
    if (!eligible) return response(400, "The member does not have this reward available.");
    state.claims.push({
      id: randomUUID(), member, reward: reward as Reward, details: details.trim(), status: "Pending",
      miles: reward === "flight" ? state.flightMiles : 0, year: now.getUTCFullYear(),
      discount: reward === "discount" ? benefits.discount : 0,
    });
  } else if (action === "approve" || action === "decline") {
    if (!admin) return response(403, "Ticketing Admin approval is required.");
    const claim = state.claims.find(item => item.id === claimId && item.status === "Pending");
    if (!claim) return response(409, "This reward is no longer pending.");
    if (action === "approve") {
      claim.status = "Declined";
      const benefits = memberBenefits(state, claim.member, now);
      if (claim.year !== now.getUTCFullYear() ||
        (claim.reward === "flight" && benefits.miles < claim.miles) ||
        (claim.reward === "discount" && (!benefits.canDiscount || benefits.discount < claim.discount)) ||
        (claim.reward === "drop-off" && !benefits.canRide)) {
        return response(409, "The member no longer qualifies. Decline the request to release its reservation.");
      }
    }
    claim.status = action === "approve" ? "Approved" : "Declined";
  } else if (action === "settings") {
    if (!admin) return response(403, "Ticketing Admin approval is required.");
    if (!Number.isSafeInteger(flightMiles) || flightMiles < 0 || flightMiles > 10000000) {
      return response(400, "Enter a valid Club Miles threshold or zero to disable new flight claims.");
    }
    state.flightMiles = flightMiles;
  } else {
    return response(400, "Unknown club action.");
  }

  const data = { revision: randomUUID(), state };
  // Compare revisions so parallel requests cannot spend the same benefit or overwrite each other.
  const result = row
    ? await db.update(records).set({ data, updatedAt: now, updatedBy: user.username })
      .where(and(ledgerKey, sql`${records.data}->>'revision' = ${row.data.revision}`)).returning({ id: records.id })
    : await db.insert(records).values({ collection, id: "club", data, createdBy: user.username, updatedBy: user.username })
      .onConflictDoNothing().returning({ id: records.id });

  return result.length ? success(state) : response(409, "Another staff member updated the club. Refresh and try again.");
}
