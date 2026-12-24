// Above ₹2,000 the app asks for a second yes before placing an order. A double-click is
// one decision, not two: a click this soon after the question appeared doesn't answer it.
export const SECOND_YES_AFTER_MS = 700;

/** True once the "confirm ₹X once more" question has been on screen long enough to have been read. */
export const answersSecondAsk = (askedAt: number, now = Date.now()) => now - askedAt >= SECOND_YES_AFTER_MS;
