"use client";

import { useSyncExternalStore } from "react";

const TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const never = () => () => {};

/**
 * A moment in the reader's own time zone, which the server does not know.
 * @param props - The moment.
 * @returns "28 Dec, 23:50", empty until the browser shows it.
 */
export function LocalTime({ at }: { at: Date }) {
  const text = useSyncExternalStore(
    never,
    () => TIME_FORMAT.format(at),
    () => "",
  );
  return <time dateTime={at.toISOString()}>{text}</time>;
}
