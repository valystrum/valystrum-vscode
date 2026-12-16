/** A person's note that a finding or its advice is wrong: what the editor offers and takes. No editor imports. */
import { LIMITS, type FeedbackReason } from "./contract.ts";

export const FEEDBACK_LABEL: Record<FeedbackReason, string> = { not_a_problem: "Not a real problem", advice_wrong: "The advice is wrong", advice_unclear: "The advice is unclear", other: "Other" };

/** undefined when the note may be sent, else why not. */
export const checkNote = (v: string): string | undefined => (v.length > LIMITS.feedbackNoteChars ? `At most ${LIMITS.feedbackNoteChars} characters.` : undefined);
