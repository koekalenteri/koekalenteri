/**
 * Release switches: a feature that is built and testable on dev but held back from a release.
 *
 * Flip a switch here, not by unwiring the feature: the routes, data and tests stay in place, and
 * the next release turns it on with one line.
 */

/**
 * Whether the live view is on show (KOE-1259): the results page's link to the live entry view, the
 * public start list's live section and the calendar's Live chip. Held back from 1.11.0 at the
 * testers' request; the view, its token link and the turn endpoints stay in place.
 */
export const liveViewEnabled = false

/**
 * Whether the outcome control also asks for the format's hylkäävät virheet (KOE-1299), and offers the
 * handler's withdrawal in the qualitative formats too. That is still being thought through: who wants the
 * reason, and whether the secretary reliably has it. Until then a round scored at posts (NOWT) asks how
 * it ended, the handler's withdrawal, an injury, an illness or the judge's stop (KOE-1669), and the
 * other formats only whether the judge stopped the trial (KOE-1300).
 *
 * The write boundary already accepts what the switch would offer (`eliminatingFaults`,
 * `retirementCauses`), but flipping this is not all that is left. An elimination does not yet end the
 * round for `endedBefore` and the post's queue, fill in a qualitative type's nought or carry a mark in
 * `resultMarks`.
 */
export const outcomeReasonEnabled = false
