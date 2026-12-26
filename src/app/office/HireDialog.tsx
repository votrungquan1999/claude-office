import { useState } from "react";
import { MacBlock } from "@/office/offline";
import { CommandFailReason } from "@/shared/commands";
import { isWithin } from "@/shared/companies";
import type { FolderDto } from "@/shared/folders";
import { postHire } from "./hire";
import { type OrderOutcomeWords, orderOutcomeText } from "./order-outcome";
import { useOrderStatus } from "./useOrderStatus";

export interface HireMac {
  machineId: string;
  machineName: string;
  /** Why the Mac cannot take orders; absent when it can. */
  block?: MacBlock;
  /** Whether the Mac's agent opens a hire with no first message. */
  takesBlank: boolean;
}

export interface HireDialogProps {
  macs: HireMac[];
  folders: FolderDto[];
  /** The Mac of the viewed company, picked first when it can take orders. */
  initialMachineId: string | null;
  /** The viewed company's folder, picked first when the Mac knows it. */
  initialFolder: string | null;
  /** The company folders whose leader runs; a hire there gets that leader. */
  leaders?: Array<{ machineId: string; folder: string }>;
  onClose: () => void;
}

const BLOCK_NOTES: Record<MacBlock, string> = {
  [MacBlock.Offline]: "offline",
  [MacBlock.Outdated]: "update this Mac's agent",
};

const FAILURE_TEXT: Record<CommandFailReason, string> = {
  [CommandFailReason.FolderMissing]: "The folder is missing on the Mac.",
  [CommandFailReason.ClaudeNotFound]: "Claude Code was not found on the Mac.",
  [CommandFailReason.LaunchFailed]: "The Mac could not open the window.",
  [CommandFailReason.Interrupted]:
    "The Mac's agent restarted before the window opened.",
  [CommandFailReason.ConversationNotFound]: "The conversation was not found.",
  [CommandFailReason.OpenElsewhere]: "That conversation is open elsewhere.",
  [CommandFailReason.CannotCheckOpen]:
    "The Mac could not check whether that conversation is open elsewhere.",
  [CommandFailReason.InvalidOrder]: "The Mac refused the order as not valid.",
};

/** The hire's own wording for each phase of the order. */
const HIRE_WORDS: OrderOutcomeWords = {
  pending: "Sending to the Mac…",
  lostContact:
    "The office lost contact. The Mac may still run the hire; check the Mac before trying again.",
  checkMac:
    "The Mac took the order but the window has not opened. Check the Mac.",
  failed: (reason) => FAILURE_TEXT[reason],
};

/**
 * Asks the owner for a Mac, a known folder and a first message (or Blank, for none), then follows the order until it resolves.
 * @param props - The Macs, the known folders and what to pick first.
 * @returns The dialog; it closes itself once the Mac opened the window.
 */
export function HireDialog({
  macs,
  folders,
  initialMachineId,
  initialFolder,
  leaders = [],
  onClose,
}: HireDialogProps) {
  const pickable = macs.filter((mac) => !mac.block);
  const [pickedMac, setPickedMac] = useState(
    pickable.find((mac) => mac.machineId === initialMachineId)?.machineId ??
      pickable[0]?.machineId ??
      "",
  );
  const [pickedFolder, setPickedFolder] = useState(initialFolder ?? "");
  const [message, setMessage] = useState("");
  const [blank, setBlank] = useState(false);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  // True from the click until the server answers, so a second click cannot send a second order.
  const [posting, setPosting] = useState(false);
  // The Mac opened the window; the new desk shows up by itself.
  const phase = useOrderStatus(orderId, onClose);

  // Switched-off folders stay: they are known start folders; deleted ones are not offered.
  const macFolders = folders
    .filter(
      (folder) =>
        folder.machineId === pickedMac && folder.existsOnMac !== false,
    )
    .map((folder) => folder.path);
  const folder = macFolders.includes(pickedFolder)
    ? pickedFolder
    : (macFolders[0] ?? "");
  // Unknown trust gives no warning: the Mac could not read it.
  const untrusted = folders.some(
    (record) =>
      record.machineId === pickedMac &&
      record.path === folder &&
      record.cliTrusted === false,
  );
  const joinsLeader = leaders.some(
    (leader) =>
      leader.machineId === pickedMac && isWithin(leader.folder, folder),
  );
  const sending = posting || phase.phase === "pending";
  const takesBlank =
    macs.find((mac) => mac.machineId === pickedMac)?.takesBlank === true;
  // An older agent would fail a blank hire, so Blank counts only on a Mac that takes it.
  const blankOn = blank && takesBlank;
  const canSubmit =
    !sending &&
    pickedMac !== "" &&
    folder !== "" &&
    (blankOn || message.trim() !== "");

  const submit = async () => {
    setRefusal(null);
    setPosting(true);
    // A blank hire leaves the typed text in the box, unsent.
    const result = await postHire(
      blankOn
        ? { machineId: pickedMac, folder, blank: true }
        : { machineId: pickedMac, folder, firstMessage: message },
    );
    setPosting(false);
    if (result.ok) setOrderId(result.order.orderId);
    else setRefusal(result.error);
  };

  const outcome = refusal ?? orderOutcomeText(phase, HIRE_WORDS);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Hire an employee"
      data-testid="hire-dialog"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-12 pt-[calc(12px+var(--safe-top))]"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) void submit();
        }}
        // Scrolls inside the overlay, so the button stays reachable on a short screen or with the keyboard up.
        className="flex max-h-full w-[420px] max-w-full flex-col gap-10 overflow-y-auto border-2 border-border bg-bg p-12 text-sm"
      >
        <div className="flex items-center justify-between gap-8">
          <h2 className="text-lg font-bold">Hire an employee</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="shrink-0 px-8 text-lg leading-none hover:bg-btn-hover"
          >
            ×
          </button>
        </div>
        <label className="flex flex-col gap-4">
          Mac
          <select
            data-testid="hire-mac"
            value={pickedMac}
            disabled={sending}
            onChange={(event) => setPickedMac(event.target.value)}
            className="border-2 border-border bg-bg-dark p-6"
          >
            {macs.map((mac) => (
              <option
                key={mac.machineId}
                value={mac.machineId}
                disabled={mac.block !== undefined}
              >
                {mac.block
                  ? `${mac.machineName} · ${BLOCK_NOTES[mac.block]}`
                  : mac.machineName}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-4">
          Folder
          <select
            data-testid="hire-folder"
            value={folder}
            disabled={sending}
            onChange={(event) => setPickedFolder(event.target.value)}
            className="border-2 border-border bg-bg-dark p-6"
          >
            {macFolders.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-4">
          First message
          <textarea
            data-testid="hire-message"
            // Focus inside the dialog is what makes Escape reach its key handler.
            // biome-ignore lint/a11y/noAutofocus: a modal dialog's first field takes focus
            autoFocus
            value={message}
            disabled={sending || blankOn}
            rows={4}
            onChange={(event) => setMessage(event.target.value)}
            className="border-2 border-border bg-bg-dark p-6"
          />
        </label>
        <label className="flex items-center gap-6">
          <input
            type="checkbox"
            data-testid="hire-blank"
            checked={blankOn}
            disabled={sending || !takesBlank}
            onChange={(event) => setBlank(event.target.checked)}
          />
          Blank
        </label>
        {!takesBlank && pickedMac !== "" && (
          <p data-testid="hire-blank-note" className="text-xs">
            Update this Mac's agent to hire with no first message.
          </p>
        )}
        {untrusted && (
          <p data-testid="hire-trust-warning" className="text-xs">
            Claude Code has not trusted this folder yet: the new employee will
            wait at the Mac for you to trust this folder.
          </p>
        )}
        {joinsLeader && (
          <p data-testid="hire-leader-note" className="text-xs">
            The new employee belongs to this company's leader: the leader
            answers its questions, and you still can too.
          </p>
        )}
        {outcome && (
          <p
            role="status"
            data-testid="hire-outcome"
            className="text-xs font-bold"
          >
            {outcome}
          </p>
        )}
        <button
          type="submit"
          data-testid="hire-submit"
          disabled={!canSubmit}
          className="h-40 border-2 border-border bg-btn-bg px-10 hover:bg-btn-hover disabled:opacity-50"
        >
          {phase.phase === "notSent" ||
          phase.phase === "failed" ||
          phase.phase === "lostContact" ||
          phase.phase === "checkMac"
            ? "Try again"
            : "Hire"}
        </button>
      </form>
    </div>
  );
}
