import type { RoleKey } from "./roles";

export const canManageAirClub = (role: RoleKey) => role === "CEO" || role === "TICKETING_ADMIN";
export const canUseAirClub = (role: RoleKey) => canManageAirClub(role) || role === "TICKETING";

export interface ClubMember {
  id: string;
  name: string;
  code: string;
}

export type Reward = "discount" | "drop-off" | "flight";
export const rewardLabels: Record<Reward, string> = {
  discount: "Service-fee discount",
  "drop-off": "Asmara airport drop-off",
  flight: "Flight base-fare reward",
};

export interface ClubState {
  members: Record<string, ClubMember>;
  sales: Record<string, {
    ticketId: string;
    traveler: string;
    referrer?: string;
    confirmedAt?: string;
    voided?: boolean;
    miles: number;
  }>;
  claims: { id: string; member: string; reward: Reward; details: string; status: "Pending" | "Approved" | "Declined"; miles: number; year: number; discount: number }[];
  flightMiles: number;
}

export function memberBenefits(state: ClubState, traveler: string, now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  const sales = Object.values(state.sales).filter(sale => sale.confirmedAt && !sale.voided);
  const referrals = new Set(sales.filter(sale => sale.referrer === traveler && sale.confirmedAt! >= cutoff.toISOString()).map(sale => sale.traveler)).size;
  const tier = referrals >= 12 ? "Platinum" : referrals >= 6 ? "Gold" : referrals >= 3 ? "Silver" : "Member";
  const claims = state.claims.filter(claim => claim.member === traveler && claim.status !== "Declined");
  const miles = sales.reduce((total, sale) => total + (sale.traveler === traveler || sale.referrer === traveler ? sale.miles : 0), 0)
    - claims.reduce((total, claim) => total + claim.miles, 0);
  const currentClaims = claims.filter(claim => claim.year === now.getUTCFullYear());
  const discount = referrals >= 12 ? 100 : referrals >= 6 ? 50 : referrals >= 3 ? 25 : 0;
  return {
    tier, referrals, miles, discount,
    canDiscount: discount > 0 && !currentClaims.some(claim => claim.reward === "discount"),
    canRide: currentClaims.filter(claim => claim.reward === "drop-off").length < (referrals >= 12 ? 2 : referrals >= 6 ? 1 : 0),
  };
}
