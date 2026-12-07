import { conflict } from '../kernel/errors.js';

export const ORDER_NEXT = {
  pending_payment: ['placed', 'cancelled'],
  open: ['placed', 'held', 'cancelled'],
  held: ['open', 'cancelled'],
  placed: ['preparing', 'ready', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['served', 'out_for_delivery', 'completed', 'cancelled'],
  served: ['completed'],
  out_for_delivery: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export const TERMINAL = new Set(['completed', 'cancelled']);

export function assertMove(from, to) {
  if (!(ORDER_NEXT[from] ?? []).includes(to)) throw conflict(`Order cannot move from ${from} to ${to}`, { from, to });
}
