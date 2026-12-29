const BUTTON = "min-h-[48px] cursor-pointer border-2 disabled:opacity-50";

/** The one press a card is about. */
export const PRIMARY_BUTTON = `${BUTTON} min-w-[104px] border-accent-bright bg-accent px-24 font-bold text-white hover:bg-active-bg`;

/** Any other press. */
export const PLAIN_BUTTON = `${BUTTON} min-w-[104px] border-border bg-btn-bg px-20 hover:bg-btn-hover`;

/** A press that should not draw the eye. */
export const QUIET_BUTTON =
  "min-h-[44px] cursor-pointer text-link underline underline-offset-4 disabled:opacity-50";

/** The field for the owner's comment. */
export const COMMENT_FIELD =
  "w-full border-2 border-border bg-bg-dark px-12 py-8 text-xs text-text";
