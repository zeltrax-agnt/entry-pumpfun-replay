// Pump.fun Replay Sprint — fresh-launch momentum bot.
//
// Idea: most pump.fun coins die within minutes, but the ones that run, run
// fast. The dev window shows ~23% of coins reach a 2x peak price, and a coin
// that is already up >=1.3x within its first ~30 slots reaches a 2x peak
// about two thirds of the time, while the median coin barely moves. So we
// only buy coins that prove early demand: a fast rise off creation with
// buy-side flow dominating, inside a short age window, and ideally a crowd
// of distinct buyers behind it (the 5x coins in the dev window had dozens
// of distinct traders; wash flow from one wallet does not count). We then
// take profit in one stage (sell everything at +30%), cut losers on a hard
// stop, trail the winners once they clear the second target, and exit stale
// positions that never move.
//
// Everything here is deterministic: every decision comes from the batch
// state (slots, reserves, fills). No clock, no randomness, no environment.

import {
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

export interface Params {
  /** SOL staked per fresh entry (clamped down by the per-mint size cap). */
  stakeSol: number;
  /** Smallest buy we bother with (guardrail needs round trips >= 0.01 SOL). */
  minBuySol: number;
  /** Entry age window, in slots after the CreateEvent. */
  minAgeSlots: number;
  maxAgeSlots: number;
  /** Price multiple vs creation price needed to enter. */
  minEntryMult: number;
  /** Price must still be within this share of the coin's peak since creation. */
  nearPeakKeep: number;
  /** Trades observed on the coin before we may enter. */
  minTrades: number;
  /** Distinct wallets seen trading the coin before we may enter. */
  minUsers: number;
  /** Buy SOL must be at least this multiple of sell SOL in observed flow. */
  buyDominance: number;
  /** First take-profit: multiple vs entry cost; fraction of entry tokens sold. */
  tp1Mult: number;
  tp1Frac: number;
  /** Second take-profit: multiple vs entry cost; fraction of entry tokens sold. */
  tp2Mult: number;
  tp2Frac: number;
  /** Hard stop: multiple vs entry cost; sell everything below this. */
  stopMult: number;
  /** After tp2, sell everything if price retraces to this share of the peak. */
  trailKeep: number;
  /** Multiple vs entry cost at which the trailing stop arms. */
  trailArmMult: number;
  /** Extra stake (SOL) added when a winner confirms (0 = off). */
  addStakeSol: number;
  /** Multiple vs entry cost that triggers the add-on buy. */
  addAtMult: number;
  /** Latest age (slots held) at which the add-on may still fire. */
  addMaxAgeSlots: number;
  /** Stale exit: slots held without clearing this multiple -> sell all. */
  staleSlots: number;
  staleMult: number;
  /** Cap a sell so its quote-out stays under this share of real reserves. */
  sellReserveShare: number;
  /** Slippage guards on fills (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  stakeSol: 0.15,
  minBuySol: 0.02,
  minAgeSlots: 100,
  maxAgeSlots: 200,
  minEntryMult: 1.8,
  nearPeakKeep: 0.95,
  minTrades: 10,
  minUsers: 8,
  buyDominance: 1.5,
  tp1Mult: 1.3,
  tp1Frac: 1.0,
  tp2Mult: 99,
  tp2Frac: 0.3,
  stopMult: 0.92,
  trailKeep: 0.75,
  trailArmMult: 2.0,
  addStakeSol: 0,
  addAtMult: 1.5,
  addMaxAgeSlots: 1200,
  staleSlots: 600,
  staleMult: 1.1,
  sellReserveShare: 0.85,
  buySlippageBps: 1000,
  sellSlippageBps: 10000,
};

interface Candidate {
  createdSlot: number;
  createPrice: number; // SOL per token at creation (virtual quote / virtual token)
  trades: number;
  users: Set<string>; // distinct wallets seen trading it
  buySol: bigint;
  sellSol: bigint;
  lastPrice: number;
  peakPrice: number; // best price since creation
  decided: boolean; // entry attempted (or aged out)
}

interface Held {
  entryTokens: bigint; // tokens held when first seen (before any partial sale)
  entrySlot: number;
  peakMult: number; // best multiple vs entry basis seen so far
  tp1Done: boolean;
  tp2Done: boolean;
  added: boolean; // pyramid add-on buy already placed
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

export function createStrategy(p: Params): Bot {
  const stake = BigInt(Math.round(p.stakeSol * 1e9));
  const minBuy = BigInt(Math.round(p.minBuySol * 1e9));
  const candidates = new Map<string, Candidate>();
  const held = new Map<string, Held>();

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const slot = batch.slot;
      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();
      let openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // --- fold this batch's events into candidate flow stats ---
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          if (!candidates.has(e.mint)) {
            const at = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
            candidates.set(e.mint, {
              createdSlot: e.slot,
              createPrice: at,
              trades: 0,
              users: new Set<string>(),
              buySol: 0n,
              sellSol: 0n,
              lastPrice: at,
              peakPrice: at,
              decided: false,
            });
          }
        } else if (e.event === 'TradeEvent') {
          const c = candidates.get(e.mint);
          if (c === undefined) continue;
          c.trades += 1;
          c.users.add(e.user);
          if (e.is_buy) c.buySol += BigInt(e.sol_amount);
          else c.sellSol += BigInt(e.sol_amount);
          const curve = state.curves.get(e.mint);
          if (curve !== undefined) {
            c.lastPrice = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
            if (c.lastPrice > c.peakPrice) c.peakPrice = c.lastPrice;
          }
        } else if (e.event === 'CompleteEvent') {
          const c = candidates.get(e.mint);
          if (c !== undefined) c.decided = true;
          held.delete(e.mint);
        }
      }

      // --- exits first: free slots and cash for fresh entries ---
      // Tokens already promised by pending sells, so a second sell can never
      // overdraw the position (that used to strand exits as rejections).
      const pendingSell = new Map<string, bigint>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') {
          pendingSell.set(po.order.mint, (pendingSell.get(po.order.mint) ?? 0n) + BigInt(po.order.token_amount));
        }
      }
      for (const [mint, pos] of state.positions) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) {
          held.delete(mint);
          continue;
        }
        let h = held.get(mint);
        const tokens = pos.token_amount;
        const basis = Number(pos.cost_lamports) / Number(tokens);
        if (h === undefined) {
          h = { entryTokens: tokens, entrySlot: slot, peakMult: 1, tp1Done: false, tp2Done: false, added: false };
          held.set(mint, h);
        }
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || basis <= 0) continue;
        // basis is the live average cost per token (the harness keeps it
        // proportional on sells, so it only moves when a buy fills).
        const mult = price / basis;
        if (mult > h.peakMult) h.peakMult = mult;

        let sellTokens = 0n;
        if (!h.tp1Done && mult >= p.tp1Mult) {
          // Take-profit fractions are of the tokens currently held, so a
          // pyramid add-on is banked in the same proportions.
          sellTokens = (tokens * BigInt(Math.round(p.tp1Frac * 1000))) / 1000n;
          if (sellTokens > tokens) sellTokens = tokens;
          h.tp1Done = true;
        } else if (!h.tp2Done && mult >= p.tp2Mult) {
          sellTokens = (tokens * BigInt(Math.round(p.tp2Frac * 1000))) / 1000n;
          if (sellTokens > tokens) sellTokens = tokens;
          h.tp2Done = true;
        } else if (h.peakMult >= p.trailArmMult && mult <= h.peakMult * p.trailKeep) {
          sellTokens = tokens;
        } else if (mult <= p.stopMult) {
          sellTokens = tokens;
        } else if (slot - h.entrySlot >= p.staleSlots && mult < p.staleMult) {
          sellTokens = tokens;
        }
        if (sellTokens > 0n) {
          // Never sell more than the tokens not already promised away.
          const promised = pendingSell.get(mint) ?? 0n;
          if (sellTokens > tokens - promised) sellTokens = tokens - promised;
          // A sell whose quote-out exceeds the curve's real SOL reserves is
          // refused outright, so cap the sale to what the curve can pay:
          // q = t*vq/(vt+t) <= share*rq  =>  t <= share*rq*vt/(vq - share*rq).
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          const rq = curve.real_quote_reserves;
          const shareQ = (BigInt(Math.round(p.sellReserveShare * 1000)) * rq) / 1000n;
          if (vq > shareQ) {
            const maxT = (shareQ * vt) / (vq - shareQ);
            if (sellTokens > maxT) sellTokens = maxT;
          }
          // Dust sells are not worth a transaction fee; wait for a better print.
          if (sellTokens < tokens / 100n) sellTokens = 0n;
        }
        if (sellTokens > 0n && orders.length < maxOrders && free >= tx) {
          orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: p.sellSlippageBps });
          free -= tx;
          pendingSell.set(mint, (pendingSell.get(mint) ?? 0n) + sellTokens);
          if (sellTokens >= tokens) held.delete(mint);
        }
      }

      // --- pyramid: add to a winner that confirms, once ---
      // Losers only ever carry the first stake; winners earn a second one.
      const addStake = BigInt(Math.round(p.addStakeSol * 1e9));
      if (addStake > 0n) {
        for (const [mint, pos] of state.positions) {
          if (orders.length >= maxOrders) break;
          const h = held.get(mint);
          if (h === undefined || h.added || h.tp1Done) continue;
          if (slot - h.entrySlot > p.addMaxAgeSlots) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          const basis = Number(pos.cost_lamports) / Number(pos.token_amount);
          if (price <= 0 || basis <= 0 || price / basis < p.addAtMult) continue;
          const cap = state.maxBuyLamports(mint);
          if (cap < minBuy) continue;
          const amount = cap < addStake ? cap : addStake;
          if (free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
          free -= amount + tx;
          h.added = true;
        }
      }

      // --- entries: fresh coins proving early demand ---
      if (openSlots > 0) {
        for (const [mint, c] of candidates) {
          if (orders.length >= maxOrders || openSlots <= 0) break;
          if (c.decided) continue;
          const age = slot - c.createdSlot;
          if (age > p.maxAgeSlots) {
            c.decided = true;
            continue;
          }
          if (age < p.minAgeSlots) continue;
          if (state.positions.has(mint)) {
            c.decided = true;
            continue;
          }
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) {
            c.decided = true;
            continue;
          }
          if (c.trades < p.minTrades) continue;
          if (c.users.size < p.minUsers) continue; // crowd breadth beats wash flow
          if (c.createPrice <= 0 || c.lastPrice <= 0) continue;
          if (c.lastPrice / c.createPrice < p.minEntryMult) continue;
          // Momentum must still be alive: no buying a coin that already
          // faded well off its peak since creation.
          if (c.lastPrice < c.peakPrice * p.nearPeakKeep) continue;
          // Buy flow must clearly dominate sell flow in observed trades.
          if (c.buySol * 100n < c.sellSol * BigInt(Math.round(p.buyDominance * 100))) continue;
          const cap = state.maxBuyLamports(mint);
          if (cap < minBuy) continue;
          const amount = cap < stake ? cap : stake;
          if (free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
          free -= amount + tx;
          openSlots -= 1;
          c.decided = true;
        }
      }

      // prune dead candidates so the map stays small (deterministic order kept)
      if (candidates.size > 5000) {
        for (const [mint, c] of candidates) {
          if (slot - c.createdSlot > p.maxAgeSlots + 600) candidates.delete(mint);
          if (candidates.size <= 5000) break;
        }
      }
      return orders;
    },
  };
}
