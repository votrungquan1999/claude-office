import { useRef, useState } from "react";
import { WAKE_ALL_MAX } from "@/shared/commands";
import { TagFilterKind, type TagFilterView } from "@/shared/tag-filter";

/** What the Wake all pop-up says and the desks it counted when it opened. */
export interface WakeAllTarget {
  /** The company's name. */
  company: string;
  /** The Mac the Terminal windows open on. */
  machine: string;
  /** How the tag filter narrows the desks, such as "tagged api"; absent without a pick. */
  narrowedBy?: string;
  /** The desks counted when the pop-up opened, at most the request's limit. */
  keys: string[];
}

/** What a company's Wake all is worked out from. */
interface WakeAllSource {
  company: { name: string; machineId: string };
  macs: Array<{ machineId: string; machineName: string }>;
  /** The tag filter the desks were narrowed with. */
  tags: Pick<TagFilterView, "selection" | "labels">;
  /** The company's desks that can be woken now. */
  keys: string[];
  /** Opens the pop-up. */
  ask: (target: WakeAllTarget) => void;
}

/**
 * A company's Wake all as the palette offers it.
 * @param source - The company, the Macs, the tag filter, the desks that can be woken and how to ask.
 * @returns How many desks one request would wake, the company's name and what opens the pop-up; undefined with nobody to wake.
 */
export function wakeAllOffer({
  company,
  macs,
  tags: { selection, labels },
  keys,
  ask,
}: WakeAllSource) {
  if (keys.length === 0) return undefined;
  const narrowedBy = {
    [TagFilterKind.All]: undefined,
    [TagFilterKind.NoTag]: "with no tag",
    [TagFilterKind.Tag]: `tagged ${labels.get(selection.key ?? "")}`,
  }[selection.kind];
  const target: WakeAllTarget = {
    company: company.name,
    machine:
      macs.find((mac) => mac.machineId === company.machineId)?.machineName ??
      "",
    narrowedBy,
    // One request carries at most the route's limit; a later run wakes the rest
    keys: keys.slice(0, WAKE_ALL_MAX),
  };
  return {
    count: target.keys.length,
    company: target.company,
    run: () => ask(target),
  };
}

/** One opened pop-up; each opening gets its own id. */
interface OpenWakeAllPopup {
  id: number;
  target: WakeAllTarget;
}

/**
 * Which Wake all pop-up is open. An answer closes only the pop-up that sent it, so a late one never closes a newer one.
 * @returns The open pop-up, how to open one, and how to close the one with a given id.
 */
export function useWakeAllPopup() {
  const [popup, setPopup] = useState<OpenWakeAllPopup | null>(null);
  const lastId = useRef(0);
  // A ref, because the answer calls the close of the render that sent it, whose state is out of date by then
  const openId = useRef<number | null>(null);
  // Closing hands the focus back to what had it before the pop-up
  const openedFrom = useRef<Element | null>(null);
  return {
    popup,
    show: (target: WakeAllTarget) => {
      openedFrom.current = document.activeElement;
      lastId.current += 1;
      openId.current = lastId.current;
      setPopup({ id: lastId.current, target });
    },
    close: (id: number) => {
      if (openId.current !== id) return;
      openId.current = null;
      setPopup(null);
      if (openedFrom.current instanceof HTMLElement) openedFrom.current.focus();
    },
  };
}
