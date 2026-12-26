"use client";

import { useEffect, useRef, useState } from "react";
import { loadOfficeAssets } from "@/office/assetLoader";
import { OfficeCanvas } from "@/office/components/OfficeCanvas";
import { ToolOverlay } from "@/office/components/ToolOverlay";
import { OfficeState } from "@/office/engine/officeState";
import { fitZoom } from "@/office/fitZoom";
import { useHasMouse } from "@/office/hooks/useHasMouse";
import { useIsMobile } from "@/office/hooks/useIsMobile";
import { useIsPhone } from "@/office/hooks/useIsPhone";
import {
  dismissClosesWindow,
  macBlock,
  offlineMachineIds,
  startsLeader,
  takesBlankHire,
} from "@/office/offline";
import { createSceneSync } from "@/office/sceneSync";
import { installTestHooks } from "@/office/testHooks";
import {
  dayStartOf,
  searchableSessions,
  todaysDepartures,
  wentHomeRowsOf,
} from "@/office/wentHome";
import { boardGroups } from "@/shared/board";
import type { FolderDto } from "@/shared/folders";
import { resolveSelection } from "@/shared/overview";
import {
  type ChangesResponse,
  isLeader,
  leaderIsThinking,
  type MachineDto,
  type SessionDto,
  sessionKey,
} from "@/shared/session";
import { SHOW_ALL, type TagFilterSelection } from "@/shared/tag-filter";
import type { StripId } from "./board/BoardStrips";
import { StatusBoard } from "./board/StatusBoard";
import { useBoardFolds } from "./board/useBoardFolds";
import { CompanyDrawer } from "./CompanyDrawer";
import { CompanyStrip } from "./CompanyStrip";
import { ConnectionStatus } from "./ConnectionStatus";
import { readCollapsedMacs, storeCollapsedMacs } from "./collapsedMacs";
import { postCompanyMode } from "./companyMode";
import { DetailsPanel, type OrderClickState } from "./DetailsPanel";
import { postDismiss } from "./dismiss";
import { postDisplayName } from "./displayName";
import { postEmployeeName, settleEmployeeNames } from "./employeeName";
import { HireDialog, type HireMac } from "./HireDialog";
import { companyRowsOf } from "./list/companyRows";
import { ListPanel } from "./list/ListPanel";
import { buildPaletteCommands, paletteCompanies } from "./list/paletteCommands";
import { settleRanks } from "./list/pendingRanks";
import { SearchPalette } from "./list/SearchPalette";
import { useListModel } from "./list/useListModel";
import { useReviewMoves } from "./list/useReviewMoves";
import { useRowMoves } from "./list/useRowMoves";
import { useSearchPalette } from "./list/useSearchPalette";
import { useSeenRows } from "./list/useSeenRows";
import {
  type OfficeData,
  overviewOf,
  shownSessions,
  type TagPick,
  tagFilterOf,
} from "./officeData";
import {
  acceptName,
  type ModeOverrides,
  mergeSessions,
  type NameOverrides,
  overrideKey,
  refuseName,
  type SessionMap,
  settleNames,
  settleOverrides,
} from "./officeStore";
import { PhoneOffice } from "./PhoneOffice";
import { QuickWakeProvider } from "./QuickWake";
import { RoomSigns } from "./RoomSigns";
import { settleReviewMoves } from "./reviewSeen";
import { StartLeaderButton } from "./StartLeaderButton";
import {
  type StartLeaderCompany,
  StartLeaderDialog,
} from "./StartLeaderDialog";
import {
  storeDeviceSettings,
  useDeviceSettings,
} from "./settings/deviceSettings";
import { SettingsSheet } from "./settings/SettingsSheet";
import { useAgentRestarts } from "./settings/useAgentRestarts";
import { useSettingsPanel } from "./settings/useSettingsPanel";
import { TagChipBar } from "./TagChipBar";
import { useCardTop } from "./useCardTop";
import { useOfficeChanges } from "./useOfficeChanges";
import { useOrderPhases } from "./useOrderStatus";
import {
  useWakeAllPopup,
  wakeAllOffers,
  wakeableSleepers,
} from "./useWakeAllPopup";
import { WakeAllPopup } from "./WakeAllPopup";
import { postWake, postWakeAll, wakeRefusalText } from "./wake";

const COMPANY_STORAGE_KEY = "claude-office.company";

/**
 * The company picked last time in this browser.
 * @returns Its key, or null when none is stored or storage is unavailable.
 */
function readStoredCompany(): string | null {
  try {
    return window.localStorage.getItem(COMPANY_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Remembers the picked company in this browser.
 * @param key - The company key.
 */
function storeCompany(key: string): void {
  try {
    window.localStorage.setItem(COMPANY_STORAGE_KEY, key);
  } catch {
    // The pick still works for this visit.
  }
}

const STATUS_LINES = {
  working: "Working",
  needsPermission: "Needs permission",
  waitingForYou: "Waiting for you",
  review: "Review",
  idle: "Idle",
  wentHome: "Went home",
} as const;

/**
 * The label's status line for a session.
 * @param session - The session behind an employee.
 * @returns Its office state in plain words; a working session adds the step it is on.
 */
function statusLine(session: SessionDto): string {
  if (leaderIsThinking(session)) return "Leader is thinking";
  const line = STATUS_LINES[session.state];
  const step = session.runningSteps?.at(-1)?.text;
  return session.state === "working" && step ? `${line}: ${step}` : line;
}

/**
 * The office: the canvas, its room signs and the employee labels.
 * @returns The office view, filling its parent.
 */
export function OfficeView() {
  const [officeState] = useState(() => new OfficeState());
  const [loaded, setLoaded] = useState(false);
  const [sceneSync] = useState(() => createSceneSync(officeState));
  const [agentIds, setAgentIds] = useState<number[]>([]);
  const [sessions, setSessions] = useState<SessionMap>(new Map());
  const [offlineIds, setOfflineIds] = useState<ReadonlySet<string>>(new Set());
  const [machines, setMachines] = useState<MachineDto[]>([]);
  const [folders, setFolders] = useState<FolderDto[]>([]);
  const [overrides, setOverrides] = useState<ModeOverrides>(new Map());
  const [names, setNames] = useState<NameOverrides>(new Map());
  const [switchError, setSwitchError] = useState<string | null>(null);
  // The company whose last rename was refused; its own state so a switch error never wipes it.
  const [renameError, setRenameError] = useState<{
    machineId: string;
    path: string;
    message: string;
  } | null>(null);
  const [companyKey, setCompanyKey] = useState<string | null>(null);
  const [tagPick, setTagPick] = useState<TagPick>({
    companyKey: null,
    selection: SHOW_ALL,
  });
  // Read at first render (the view loads client-only) so a reload never flashes the folded Macs open.
  const [collapsedMacs, setCollapsedMacs] =
    useState<ReadonlySet<string>>(readCollapsedMacs);
  // One right-hand panel at a time, so switching is a single state change.
  const [rightPanel, setRightPanel] = useState<"companies" | null>(null);
  // The board's strip whose popup is open; held here so a card, Settings or the drawer can close it
  const [openStrip, setOpenStrip] = useState<StripId | null>(null);
  const drawerOpen = rightPanel === "companies";
  const [hireOpen, setHireOpen] = useState(false);
  // The company the Start leader box is open for; held apart from the view, so the box follows its order to the end
  const [leaderStart, setLeaderStart] = useState<StartLeaderCompany | null>(
    null,
  );
  // Wake orders by session, so selecting another employee and back shows the same pending order and outcome.
  const [wakes, setWakes] = useState<Map<string, OrderClickState>>(new Map());
  // One poll per wake order for every row, tile and Wake all, instead of one per button
  const wakePhases = useOrderPhases(
    [...wakes.values()].flatMap((wake) => (wake.orderId ? [wake.orderId] : [])),
  );
  // Dismiss orders by session, kept apart from wakes for the same reason.
  const [dismisses, setDismisses] = useState<Map<string, OrderClickState>>(
    new Map(),
  );
  const drawerButtonRef = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(() => new Date());
  // How far the server's clock is ahead of this browser's, from the latest answer.
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  /** The last earlier departure picked in a search. */
  const [pastPick, setPastPick] = useState<SessionDto | null>(null);
  // The refresh runs from a callback that would see a stale pastPick
  const pastPickRef = useRef<SessionDto | null>(null);
  /** Remembers an earlier departure the owner picked, for its card and for the refresh. */
  const pickPast = (session: SessionDto) => {
    pastPickRef.current = session;
    setPastPick(session);
  };
  const seen = useSeenRows();
  // The employee last picked in the office; the list scrolls its row into view.
  const [reveal, setReveal] = useState<{ key: string; token: number } | null>(
    null,
  );
  const [zoom, setZoom] = useState(1);
  const panRef = useRef({ x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const containerRef = useRef<HTMLDivElement>(null);
  const { chipRowRef, cardTop } = useCardTop(containerRef);
  // Once the owner zooms by hand, resizing no longer re-fits the office.
  const userZoomed = useRef(false);
  const isMobile = useIsMobile();
  const isPhone = useIsPhone();
  const hasMouse = useHasMouse();
  const dataRef = useRef<OfficeData>({
    sessions: new Map(),
    machines: [],
    folders: [],
    overrides: new Map(),
    names: new Map(),
    reviewMoves: new Map(),
    employeeNames: new Map(),
    ranks: new Map(),
    offline: new Set(),
  });
  // The poll reads refs only, so the picked company lives in one too.
  const companyRef = useRef<string | null>(null);
  const tagPickRef = useRef<TagPick>({ companyKey: null, selection: SHOW_ALL });
  // The office has no seats until its layout is in, so the scene is left alone until then.
  const picturesInRef = useRef(false);
  // The loader's callback holds the first render's closure, so it reads the open card through a ref.
  const selectedKeyRef = useRef<string | null>(null);
  selectedKeyRef.current = selectedKey;
  // Numbers each rename request, so an answer to an old one never touches a newer name.
  const renameTokenRef = useRef(0);
  // The browser's own midnight decides which departures count as today.
  const [dayStart] = useState(() => dayStartOf(new Date()).toISOString());

  /**
   * Forgets any tag pick and shows everyone in a company.
   * @param key - The company the reset pick belongs to.
   */
  const resetTagPick = (key: string | null) => {
    const pick = { companyKey: key, selection: SHOW_ALL };
    tagPickRef.current = pick;
    setTagPick(pick);
  };

  /**
   * Shows only the picked company's employees in the scene.
   * @param data - What the browser knows.
   * @param key - The picked company.
   * @param options - `sitDown` seats everyone without a spawn effect, as on a first load.
   */
  const showCompany = (
    data: OfficeData,
    key: string | null,
    options: { sitDown: boolean },
  ) => {
    const overview = overviewOf(data, new Date());
    const shown = shownSessions(data);
    const sessionList = [...shown.values()];
    const filter = tagFilterOf(
      shown,
      overview.tree.companyOf,
      key,
      tagPickRef.current,
    );
    // The tag filter narrows who stands in the office; a session that went home is never there anyway.
    const only = new Set(
      sessionList
        .filter(
          (s) =>
            overview.tree.companyOf(s)?.companyKey === key &&
            (s.state === "wentHome" || filter.matches(s)),
        )
        .map(sessionKey),
    );
    if (picturesInRef.current) {
      sceneSync.apply(sessionList, {
        firstLoad: options.sitDown,
        offlineMachineIds: data.offline,
        only,
        companyOf: overview.tree.companyOf,
      });
      setAgentIds(sceneSync.agentIds());
    }
    // An earlier day's departure is never in a refresh, so the one the owner picked stays open in its own company.
    const past = pastPickRef.current;
    const pastKey =
      past && overview.tree.companyOf(past)?.companyKey === key
        ? sessionKey(past)
        : null;
    // A panel left open on a session outside the company would point at nobody on screen.
    setSelectedKey((open) =>
      open && (only.has(open) || open === pastKey) ? open : null,
    );
  };

  /**
   * Makes data the browser's state and shows the company it resolves to.
   * @param data - What the browser now knows.
   * @param sitDown - Seat everyone without a spawn effect, as on a first load.
   */
  const commit = (data: OfficeData, sitDown: boolean) => {
    dataRef.current = data;
    const shown = shownSessions(data);
    setSessions(shown);
    setOfflineIds(data.offline);
    setMachines(data.machines);
    setFolders(data.folders);
    setOverrides(data.overrides);
    setNames(data.names);
    // Resolved here from the merged data, so the first paint already shows the right company.
    const overview = overviewOf(data, new Date());
    // A pick read back from storage holds only while its company is active; one made in this page holds while it exists.
    const picked = resolveSelection(
      overview,
      companyRef.current ?? readStoredCompany(),
      { restored: companyRef.current === null },
    );
    const changed = picked !== companyRef.current;
    // A pick that stopped applying (tag gone, other company) is dropped so it cannot return later.
    const inForce = tagFilterOf(
      shown,
      overview.tree.companyOf,
      picked,
      tagPickRef.current,
    ).selection;
    const pick = tagPickRef.current.selection;
    if (inForce.kind !== pick.kind || inForce.key !== pick.key) {
      resetTagPick(picked);
    }
    companyRef.current = picked;
    setCompanyKey(picked);
    showCompany(data, picked, { sitDown: sitDown || changed });
  };

  /** Folds one answer into the sessions and the scene. */
  const onAnswer = (
    answer: ChangesResponse,
    firstLoad: boolean,
    poll: number,
  ) => {
    setServerOffsetMs(Date.parse(answer.serverNow) - Date.now());
    const sessions = mergeSessions(
      firstLoad ? new Map() : dataRef.current.sessions,
      answer.sessions,
    );
    if (firstLoad) seen.load([...sessions.keys()]);
    commit(
      {
        sessions,
        machines: answer.machines,
        folders: answer.folders,
        // A switch stays in force until an answer agrees, so a poll already in flight cannot flip it back.
        overrides: settleOverrides(dataRef.current.overrides, answer.folders),
        names: settleNames(dataRef.current.names, answer.folders, poll),
        // A move stays in force until an answer shows something other than the Review the owner saw.
        reviewMoves: settleReviewMoves(dataRef.current.reviewMoves, sessions),
        // A name stays in force until an answer shows it, so a poll already in flight cannot put the old one back.
        employeeNames: settleEmployeeNames(
          dataRef.current.employeeNames,
          sessions,
          poll,
        ),
        // A place stays in force until an answer to a poll started after the save, so a poll already in flight cannot put the row back.
        ranks: settleRanks(dataRef.current.ranks, sessions, poll),
        // Judged against the server's clock: the phone's may be minutes off.
        offline: offlineMachineIds(answer.machines, answer.serverNow, [
          ...[...sessions.values()].map((session) => session.machineId),
          ...answer.folders.map((folder) => folder.machineId),
        ]),
      },
      firstLoad,
    );
  };

  /** Switches company mode at once and sends it; a refused request puts the old value back. */
  const setCompanyMode = async (
    machineId: string,
    path: string,
    companyMode: boolean,
  ) => {
    const key = overrideKey(machineId, path);
    setSwitchError(null);
    const pickBefore = companyRef.current;
    commit(
      {
        ...dataRef.current,
        overrides: new Map(dataRef.current.overrides).set(key, companyMode),
      },
      false,
    );
    const pickDuring = companyRef.current;
    const sent = await postCompanyMode({ machineId, path, companyMode });
    if (sent) return;
    // A later press on the same folder owns the pending value now, so this failure leaves it alone.
    if (dataRef.current.overrides.get(key) !== companyMode) return;
    const reverted = new Map(dataRef.current.overrides);
    reverted.delete(key);
    // The switch may have made the viewed company vanish and moved the pick; the owner has not chosen since, so the revert puts it back.
    if (companyRef.current === pickDuring) companyRef.current = pickBefore;
    commit({ ...dataRef.current, overrides: reverted }, false);
    setSwitchError("Could not change company mode. Try again.");
  };

  /** Names a company at once and sends it; a refused request puts the old name back. */
  const renameCompany = async (
    machineId: string,
    path: string,
    displayName: string | null,
  ) => {
    const key = overrideKey(machineId, path);
    const token = ++renameTokenRef.current;
    setRenameError(null);
    commit(
      {
        ...dataRef.current,
        names: new Map(dataRef.current.names).set(key, {
          name: displayName,
          token,
          storedAfterPoll: null,
        }),
      },
      false,
    );
    const sent = await postDisplayName({ machineId, path, displayName });
    if (sent) {
      // The server holds it now; an answer to a poll started from here on is the truth, whatever name it shows.
      commit(
        {
          ...dataRef.current,
          names: acceptName(
            dataRef.current.names,
            key,
            token,
            lastStartedPoll(),
          ),
        },
        false,
      );
      return;
    }
    // A later rename of the same company owns the pending name now, so this failure leaves it alone.
    const reverted = refuseName(dataRef.current.names, key, token);
    if (reverted === dataRef.current.names) return;
    commit({ ...dataRef.current, names: reverted }, false);
    setRenameError({
      machineId,
      path,
      message: "Could not rename. Try again.",
    });
  };

  const { moveReviewsToIdle, moveIdleToReview, refused } = useReviewMoves({
    getSessions: () => dataRef.current.sessions,
    getMoves: () => dataRef.current.reviewMoves,
    setMoves: (reviewMoves) =>
      commit({ ...dataRef.current, reviewMoves }, false),
    serverOffsetMs,
  });
  const moveToIdle = (key: string) => moveReviewsToIdle([key]);

  /** Shows the owner's name for an employee at once and sends it; a refused request puts the old name back. */
  const renameEmployee = async (key: string, name: string) => {
    const session = dataRef.current.sessions.get(key);
    if (!session) return false;
    const pending = { name, storedAfterPoll: null };
    commit(
      {
        ...dataRef.current,
        employeeNames: new Map(dataRef.current.employeeNames).set(key, pending),
      },
      false,
    );
    const sent = await postEmployeeName({
      machineId: session.machineId,
      sessionId: session.sessionId,
      name,
    });
    if (sent) {
      // The server holds it now; an answer to a poll started from here on is the truth, whatever name it shows.
      if (dataRef.current.employeeNames.get(key) === pending)
        commit(
          {
            ...dataRef.current,
            employeeNames: new Map(dataRef.current.employeeNames).set(key, {
              name,
              storedAfterPoll: lastStartedPoll(),
            }),
          },
          false,
        );
      return true;
    }
    // Only this rename's own pending name is taken back
    if (dataRef.current.employeeNames.get(key) === pending) {
      const reverted = new Map(dataRef.current.employeeNames);
      reverted.delete(key);
      commit({ ...dataRef.current, employeeNames: reverted }, false);
    }
    return false;
  };

  const { moveRow, moveToEnd, rankError, placeError } = useRowMoves({
    getRanks: () => dataRef.current.ranks,
    setRanks: (ranks) => commit({ ...dataRef.current, ranks }, false),
    lastStartedPoll: () => lastStartedPoll(),
    viewedRows: () =>
      companyRowsOf(dataRef.current, companyRef.current, tagPickRef.current),
    companyKey,
  });

  /** Closes the details card, so a sheet or drawer never opens over it. */
  const closeCard = () => {
    setSelectedKey(null);
    // A row that mounts later must not scroll to an old pick
    setReveal(null);
    officeState.selectedAgentId = null;
  };

  /**
   * Opens a strip's popup, swaps to another's, or closes the open one; a card never stays open beside it.
   * @param id - The strip pressed.
   */
  const pressStrip = (id: StripId) => {
    closeCard();
    setOpenStrip((open) => (open === id ? null : id));
  };

  /** Opens the company drawer. */
  const openDrawer = () => {
    setSwitchError(null);
    setRenameError(null);
    closeCard();
    setOpenStrip(null);
    setRightPanel("companies");
  };

  /** Closes the drawer and puts focus back on the button that opened it. */
  const closeDrawer = () => {
    setRightPanel(null);
    drawerButtonRef.current?.focus();
  };
  const toggleDrawer = () => (drawerOpen ? closeDrawer() : openDrawer());

  /** Folds a Mac's group in the company bar, or opens it again. */
  const toggleMac = (machineId: string) => {
    const next = new Set(collapsedMacs);
    if (!next.delete(machineId)) next.add(machineId);
    setCollapsedMacs(next);
    storeCollapsedMacs(next);
  };

  /** Narrows the office to a tag at once. */
  const selectTag = (selection: TagFilterSelection) => {
    const pick = { companyKey: companyRef.current, selection };
    tagPickRef.current = pick;
    setTagPick(pick);
    showCompany(dataRef.current, companyRef.current, { sitDown: true });
  };

  /** Switches the office to another company at once. */
  const selectCompany = (key: string) => {
    // Pressing the viewed company is not a switch; a double-click to rename must keep the filter.
    if (key === companyRef.current) return;
    // A refused rename is old news once the owner has moved on.
    setRenameError(null);
    companyRef.current = key;
    setCompanyKey(key);
    setOpenStrip(null);
    resetTagPick(key);
    storeCompany(key);
    showCompany(dataRef.current, key, { sitDown: true });
  };

  const { lastUpdatedAt, connectionLost, lastStartedPoll } = useOfficeChanges({
    dayStart,
    onAnswer,
    onUnauthorized: () => window.location.assign("/sign-in?next=%2F"),
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: the loader runs once; sceneSync lives as long as officeState
  useEffect(() => {
    // Layout goes in last inside the loader; the signs read it once this flips.
    void loadOfficeAssets(officeState).then(() => {
      picturesInRef.current = true;
      // Seats everyone at once, as a first load does; before `setLoaded` so both land in one render.
      showCompany(dataRef.current, companyRef.current, { sitDown: true });
      // A card opened from the list while the layout was loading gets its outline now that its desk exists.
      const open = selectedKeyRef.current;
      const id = open === null ? undefined : sceneSync.agentIdOf(open);
      if (id !== undefined) officeState.selectedAgentId = id;
      setLoaded(true);
    });
  }, [officeState]);

  useEffect(() => {
    const container = containerRef.current;
    if (!loaded || !container) return;
    const refit = () => {
      if (userZoomed.current) return;
      const { width, height } = container.getBoundingClientRect();
      const { cols, rows } = officeState.getLayout();
      setZoom(fitZoom(width, height, cols, rows, window.devicePixelRatio || 1));
    };
    // Rotation and window resizes change the canvas, so the fit follows them.
    refit();
    const observer = new ResizeObserver(refit);
    observer.observe(container);
    return () => observer.disconnect();
  }, [loaded, officeState]);

  useEffect(() => {
    // A state flip is only acted on once it has held for the smoothing window, even when no poll follows.
    const timer = setInterval(() => sceneSync.tick(), 500);
    return () => clearInterval(timer);
  }, [sceneSync]);

  useEffect(() => {
    // A new day empties the list even when nothing else changes; hidden tabs throttle timers, so a return re-checks too.
    const refresh = () => setNow(new Date());
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_E2E) return;
    installTestHooks({
      getOfficeState: () => officeState,
      getZoom: () => zoomRef.current,
      getPan: () => panRef.current,
    });
  }, [officeState]);

  const activity = Object.fromEntries(
    agentIds.flatMap((id) => {
      const session = sessions.get(sceneSync.sessionKeyOf(id) ?? "");
      return session ? [[id, statusLine(session)]] : [];
    }),
  );

  // `sessions` already has the pending moves laid over
  const overview = overviewOf(
    {
      sessions,
      machines,
      folders,
      overrides,
      names,
      reviewMoves: new Map(),
      employeeNames: new Map(),
      ranks: new Map(),
      offline: offlineIds,
    },
    now,
  );
  const tagFilterView = tagFilterOf(
    sessions,
    overview.tree.companyOf,
    companyKey,
    tagPick,
  );
  const viewedCompany = overview.macs
    .flatMap((mac) => mac.companies)
    .find((entry) => entry.company.key === companyKey)?.company;
  // Judged on the server's clock, like the offline badge.
  const serverNowIso = new Date(now.getTime() + serverOffsetMs).toISOString();
  const agentRestarts = useAgentRestarts(now.getTime());
  const hireMacs: HireMac[] = machines.map((machine) => ({
    machineId: machine.machineId,
    machineName: machine.machineName,
    block: macBlock(machine, serverNowIso),
    takesBlank: takesBlankHire(machine.agentVersion),
  }));
  // A company whose leader has a desk, asleep or not, offers its Wake instead of a new one.
  const leaders = [...sessions.values()].filter(
    (session) => isLeader(session) && session.state !== "wentHome",
  );
  const hasLeader = leaders.some(
    (leader) => overview.tree.companyOf(leader)?.companyKey === companyKey,
  );
  const leaderPath = hasLeader ? null : viewedCompany?.path;
  const onStartLeader =
    viewedCompany && leaderPath
      ? () => setLeaderStart({ ...viewedCompany, path: leaderPath })
      : undefined;
  const leaderMachine = machines.find(
    (machine) => machine.machineId === leaderStart?.machineId,
  );
  const hireButtons = (
    <>
      {onStartLeader && <StartLeaderButton onClick={onStartLeader} />}
      <button
        type="button"
        data-testid="hire-button"
        onClick={() => setHireOpen(true)}
        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center gap-6 border-2 border-border bg-btn-bg px-12 text-sm font-bold whitespace-nowrap hover:bg-btn-hover"
      >
        <span aria-hidden="true">+</span>
        Hire
      </button>
    </>
  );
  // An earlier departure the palette found is not in the poll's sessions, so its card reads the palette's copy
  const selectedSession = selectedKey
    ? (sessions.get(selectedKey) ??
      (pastPick && sessionKey(pastPick) === selectedKey ? pastPick : null))
    : null;
  const wakeSession = async (session: SessionDto) => {
    const key = sessionKey(session);
    setWakes((current) => new Map(current).set(key, { sending: true }));
    const result = await postWake({
      machineId: session.machineId,
      sessionId: session.sessionId,
    });
    setWakes((current) =>
      new Map(current).set(
        key,
        result.ok ? { orderId: result.order.orderId } : { error: result.error },
      ),
    );
  };
  // One request for every sleeper; each one's outcome then shows on its card as a single wake's would
  const wakeAll = async (keys: string[]) => {
    const items = keys.flatMap((key) => {
      const session = sessions.get(key);
      return session
        ? [{ machineId: session.machineId, sessionId: session.sessionId }]
        : [];
    });
    if (items.length === 0) return;
    // A card already following an order keeps it when the server refuses a second wake
    const before = wakes;
    setWakes((current) => {
      const next = new Map(current);
      for (const item of items) next.set(sessionKey(item), { sending: true });
      return next;
    });
    const result = await postWakeAll({ items });
    setWakes((current) => {
      const next = new Map(current);
      if (!result.ok) {
        for (const item of items)
          next.set(sessionKey(item), { error: result.error });
        return next;
      }
      for (const sent of result.order.sent) {
        next.set(sessionKey(sent), { orderId: sent.orderId });
      }
      for (const refused of result.order.refused) {
        const key = sessionKey(refused);
        const earlier = before.get(key);
        next.set(
          key,
          earlier?.orderId
            ? earlier
            : { error: wakeRefusalText(refused.error) },
        );
      }
      return next;
    });
  };
  const dismissSelected = async (endRunning: boolean) => {
    if (!selectedSession) return;
    const key = sessionKey(selectedSession);
    setDismisses((current) => new Map(current).set(key, { sending: true }));
    const result = await postDismiss({
      machineId: selectedSession.machineId,
      sessionId: selectedSession.sessionId,
      ...(endRunning && { endRunning }),
    });
    setDismisses((current) =>
      new Map(current).set(
        key,
        result.ok ? { orderId: result.order.orderId } : { error: result.error },
      ),
    );
  };
  const {
    everyone,
    selectedPlace,
    needsYou,
    needingKeys,
    listFold,
    searchPool,
  } = useListModel({
    sessions,
    overview,
    companyKey,
    matches: tagFilterView.matches,
    selectedKey,
    offlineIds,
    now,
    loaded: lastUpdatedAt !== null,
  });
  const { desktopView, needsYouOtherCompanies } = useDeviceSettings();
  const boardMode = !isPhone && desktopView === "board";
  const palette = useSearchPalette(!isPhone);
  // The palette opens over the board from ⌘K or the Search button; a popup behind it would be stale
  useEffect(() => {
    if (palette.open) setOpenStrip(null);
  }, [palette.open]);
  // Settings opens alone: no card, drawer or sheet stays open behind it
  const settings = useSettingsPanel(isPhone, () => {
    closeCard();
    setRightPanel(null);
    setOpenStrip(null);
  });
  /**
   * Opens the original of a Needs you copy, switching company first when it lives elsewhere.
   * @param key - The employee to open.
   * @param homeKey - The company the copy belongs to.
   */
  const selectNeedsYouRow = (key: string, homeKey: string | null) => {
    if (homeKey && homeKey !== companyRef.current) selectCompany(homeKey);
    else if (
      !sessions.has(key) ||
      !tagFilterView.matches(sessions.get(key) as SessionDto)
    ) {
      // A repo filter must never hide the employee the owner just asked for.
      resetTagPick(companyRef.current);
      showCompany(dataRef.current, companyRef.current, { sitDown: false });
    }
    selectEmployee(key, "list");
  };
  /**
   * Shows any company's employee, for a pick in the palette or the phone's search.
   * @param session - The employee to show; one that went home on an earlier day is known only to the search.
   */
  const showEmployee = (session: SessionDto) => {
    palette.closePalette();
    const key = sessionKey(session);
    if (!sessions.has(key)) pickPast(session);
    // Any company's employee opens like a Needs you copy
    selectNeedsYouRow(
      key,
      overview.tree.companyOf(session)?.companyKey ?? null,
    );
  };
  const departures = todaysDepartures([...sessions.values()], now).filter(
    (session) => overview.tree.companyOf(session)?.companyKey === companyKey,
  );

  // Search keeps every departure; the list, the strip and the board narrow with the pick
  const wentHomeRows = wentHomeRowsOf(
    departures.filter(tagFilterView.matches),
    overview.tree.companyOf,
  );
  const board = boardGroups({
    sessions: sessions.values(),
    rows: searchPool.own,
    departures,
    companyOf: overview.tree.companyOf,
    viewedCompany: companyKey,
    companyOrder: searchPool.companyOrder,
    offlineMachineIds: offlineIds,
    includeOtherCompanies: needsYouOtherCompanies,
    matches: tagFilterView.matches,
  });
  const boardFolds = useBoardFolds(
    companyKey ?? "",
    new Set(board.needsYou.map(sessionKey)),
    needingKeys,
    lastUpdatedAt !== null,
  );
  const openDetails = (key: string | null) => {
    if (key !== null) {
      seen.open(key);
      setOpenStrip(null);
    }
    setSelectedKey(key);
  };
  /**
   * Opens an employee's card and lights it up in the office; the office click already set its own outline.
   * @param key - The session to open, or null for none.
   * @param source - Where the pick came from; a list pick also moves the camera to the employee.
   */
  const selectEmployee = (key: string | null, source: "list" | "office") => {
    setReveal((last) =>
      source === "office" && key !== null
        ? { key, token: (last?.token ?? 0) + 1 }
        : null,
    );
    if (source === "list") {
      const id = key === null ? undefined : sceneSync.agentIdOf(key);
      // A session with no one in the office (it went home) must not leave the earlier employee outlined.
      if (id === undefined) officeState.selectedAgentId = null;
      else officeState.selectAndFollow(id);
    }
    openDetails(key);
  };

  // What the Mac's list panel, the board and the phone's lanes show alike
  const sharedList = {
    fold: listFold,
    needsYou: {
      needsYou,
      viewedCompanyKey: companyKey,
      onSelect: selectNeedsYouRow,
    },
    employees: everyone,
    selectedKey,
    departures: wentHomeRows,
    // A departure found by search may sit under another tag, so it opens like a Needs you copy
    onSelectDeparture: (key: string) => selectNeedsYouRow(key, null),
    offlineMachineIds: offlineIds,
    tagLabels: tagFilterView.labels,
    serverOffsetMs,
    onSelect: (key: string) => selectEmployee(key, "list"),
    onMoveToIdle: (key: string) => void moveToIdle(key),
    onMove: (key: string, overKey: string) => void moveRow(key, overKey),
    moveError: rankError,
    onDragHover: (key: string | null) => {
      officeState.hoveredAgentId =
        key === null ? null : (sceneSync.agentIdOf(key) ?? null);
    },
  };

  // Rows wake a sleeper by the card's rules, sharing its wake state
  const quickWake = {
    stateOf: (key: string) => ({
      block: macBlock(
        machines.find(
          (machine) => machine.machineId === sessions.get(key)?.machineId,
        ),
        serverNowIso,
      ),
      wake: wakes.get(key),
      phase: (() => {
        const orderId = wakes.get(key)?.orderId;
        return orderId ? wakePhases.get(orderId) : undefined;
      })(),
    }),
    onWake: (key: string) => {
      const session = sessions.get(key);
      if (session) void wakeSession(session);
    },
    onWakeAll: wakeAll,
  };
  /** Which of these desks can still be woken, as they stand in this render. */
  const stillWakeable = (keys: string[]) =>
    wakeableSleepers(keys, sessions, quickWake.stateOf);
  const wakePopup = useWakeAllPopup();
  const companies = paletteCompanies(overview.macs);

  return (
    <QuickWakeProvider value={quickWake}>
      <div className="flex h-full w-full flex-col">
        <CompanyStrip
          macs={overview.macs}
          selectedKey={companyKey}
          onSelect={selectCompany}
          onOpenDrawer={toggleDrawer}
          drawerButtonRef={drawerButtonRef}
          {...settings.stripProps}
          collapsedMacs={collapsedMacs}
          onToggleMac={toggleMac}
          onRename={(machineId, path, name) =>
            void renameCompany(machineId, path, name)
          }
          renamable={hasMouse}
          phone={isPhone}
        />
        <div className="flex min-h-0 w-full flex-1">
          <div
            ref={containerRef}
            className="relative h-full min-w-0 flex-1 overflow-hidden"
          >
            {isPhone ? (
              <PhoneOffice
                topRow={{
                  tags: { view: tagFilterView, onSelect: selectTag },
                  status: {
                    lastUpdatedAt,
                    connectionLost,
                    now: now.getTime(),
                  },
                }}
                answered={lastUpdatedAt !== null}
                board={{
                  groups: board,
                  employees: everyone,
                  departures: wentHomeRows,
                  selectedKey,
                  seenKeys: seen.seenKeys,
                  offlineMachineIds: offlineIds,
                  tagLabels: tagFilterView.labels,
                  serverOffsetMs,
                  viewedCompanyKey: companyKey,
                  folds: boardFolds,
                  onSelect: sharedList.onSelect,
                  onSelectOther: selectNeedsYouRow,
                  onSelectDeparture: sharedList.onSelectDeparture,
                  onSelectEarlier: showEmployee,
                  onMoveToIdle: sharedList.onMoveToIdle,
                  onDragHover: sharedList.onDragHover,
                  onMove: sharedList.onMove,
                  moveError: sharedList.moveError,
                  companyName: viewedCompany?.name ?? "",
                  search: {
                    ...searchPool,
                    departures,
                    dayStart: dayStartOf(now).toISOString(),
                  },
                }}
                bar={{
                  shown: !drawerOpen && !settings.open && !selectedSession,
                  onHire: () => setHireOpen(true),
                  onStartLeader,
                }}
              />
            ) : boardMode ? (
              <StatusBoard
                answered={lastUpdatedAt !== null}
                groups={board}
                viewedCompany={{
                  key: companyKey ?? "",
                  name: viewedCompany?.name ?? "",
                }}
                folds={boardFolds}
                selectedKey={selectedKey}
                seenKeys={seen.seenKeys}
                offlineMachineIds={offlineIds}
                tagLabels={tagFilterView.labels}
                serverOffsetMs={serverOffsetMs}
                onSelect={sharedList.onSelect}
                onSelectOther={selectNeedsYouRow}
                onMoveToIdle={sharedList.onMoveToIdle}
                onRename={renameEmployee}
                departures={wentHomeRows}
                onSelectDeparture={sharedList.onSelectDeparture}
                openStrip={openStrip}
                onPressStrip={pressStrip}
                onCloseStrip={() => setOpenStrip(null)}
                topRow={
                  <div
                    ref={chipRowRef}
                    data-testid="board-top-row"
                    // Grows with the chips, which fold to two lines unless the owner shows them all; Search, the status and Hire keep their own column on the right
                    className="flex min-h-[52px] shrink-0 items-start gap-8 border-b-2 border-border px-8 py-6"
                  >
                    <TagChipBar
                      view={tagFilterView}
                      onSelect={selectTag}
                      tall={isMobile}
                    />
                    <div className="ml-auto flex min-h-40 shrink-0 items-center gap-8">
                      <button
                        type="button"
                        onClick={palette.openPalette}
                        className="shrink-0 border-2 border-border px-8 py-2 text-xs whitespace-nowrap hover:bg-btn-hover"
                      >
                        ⌘K Search
                      </button>
                      <ConnectionStatus
                        lastUpdatedAt={lastUpdatedAt}
                        connectionLost={connectionLost}
                        now={now.getTime()}
                        inFlow
                      />
                      {hireButtons}
                    </div>
                  </div>
                }
              />
            ) : (
              <>
                <OfficeCanvas
                  officeState={officeState}
                  onClick={(id) =>
                    selectEmployee(sceneSync.sessionKeyOf(id) ?? null, "office")
                  }
                  zoom={zoom}
                  onZoomChange={(next) => {
                    userZoomed.current = true;
                    setZoom(next);
                  }}
                  panRef={panRef}
                  showAreas={false}
                />
                {loaded && (
                  <>
                    <RoomSigns
                      officeState={officeState}
                      containerRef={containerRef}
                      zoom={zoom}
                      panRef={panRef}
                      roomCounts={() => sceneSync.roomCounts()}
                    />
                    <ToolOverlay
                      officeState={officeState}
                      agents={agentIds}
                      activity={activity}
                      containerRef={containerRef}
                      zoom={zoom}
                      panRef={panRef}
                    />
                  </>
                )}
              </>
            )}
            {/* Just above the office's labels and speech bubbles (z 41-43) and below the details card (z-60), which starts under the chips; the right margin leaves the status line clear. */}
            {!isPhone && !boardMode && (
              <div
                ref={chipRowRef}
                className="pointer-events-none absolute top-2 left-2 z-[44] flex w-[calc(100%-260px)]"
              >
                <TagChipBar
                  view={tagFilterView}
                  onSelect={selectTag}
                  tall={isMobile}
                />
              </div>
            )}
            {!isPhone && !boardMode && (
              <ConnectionStatus
                lastUpdatedAt={lastUpdatedAt}
                connectionLost={connectionLost}
                now={now.getTime()}
                besideDrawer={drawerOpen && !isMobile}
              />
            )}
            {/* Over the office below the bar, so it takes no layout height; the drawer shows its own copy in the row. */}
            {renameError && !drawerOpen && (
              <p
                role="alert"
                data-testid="rename-error"
                className="absolute top-2 left-1/2 z-[66] -translate-x-1/2 border-2 border-warning bg-bg px-10 py-6 text-xs font-bold text-warning"
              >
                {renameError.message}
              </p>
            )}
            {drawerOpen && (
              <CompanyDrawer
                overview={overview}
                selectedKey={companyKey}
                sheet={isMobile}
                onSelect={(key) => {
                  selectCompany(key);
                  closeDrawer();
                }}
                error={switchError}
                renameError={renameError}
                onSetCompanyMode={(machineId, path, mode) =>
                  void setCompanyMode(machineId, path, mode)
                }
                onRename={(machineId, path, name) =>
                  void renameCompany(machineId, path, name)
                }
                onClose={closeDrawer}
              />
            )}
            {settings.open && (
              <SettingsSheet
                phone={isPhone}
                machines={machines}
                serverNow={serverNowIso}
                restarts={agentRestarts}
                onClose={settings.close}
              />
            )}
            {/* Not on a phone or the board (the bottom bar and the board's top row have their own Hire); hidden while a right panel or a details sheet is open, so it never sits over or beside them. */}
            {!isPhone &&
              !boardMode &&
              !drawerOpen &&
              !(isMobile && selectedSession) && (
                <div className="absolute right-2 bottom-2 z-30 flex gap-8">
                  {hireButtons}
                </div>
              )}
            {hireOpen && (
              <HireDialog
                macs={hireMacs}
                folders={folders}
                initialMachineId={viewedCompany?.machineId ?? null}
                initialFolder={viewedCompany?.path ?? null}
                leaders={leaders
                  .filter((leader) => !leader.notRunning)
                  .map(({ machineId, startCwd, cwd }) => ({
                    machineId,
                    // The leader works in its own folder inside the company's
                    folder: (startCwd ?? cwd).replace(/\/[^/]+$/, ""),
                  }))}
                onClose={() => setHireOpen(false)}
              />
            )}
            {leaderStart && (
              <StartLeaderDialog
                company={leaderStart}
                machineName={
                  overview.macs.find(
                    (mac) => mac.machineId === leaderStart.machineId,
                  )?.machineName ?? ""
                }
                block={macBlock(leaderMachine, serverNowIso)}
                knowsLeaders={startsLeader(leaderMachine?.agentVersion)}
                onClose={() => setLeaderStart(null)}
              />
            )}
            <DetailsPanel
              session={selectedSession}
              serverOffsetMs={serverOffsetMs}
              project={
                selectedSession
                  ? overview.tree.companyOf(selectedSession)?.project
                  : undefined
              }
              tagLabels={tagFilterView.labels}
              offlineMachineIds={offlineIds}
              folders={folders}
              macBlock={
                selectedSession
                  ? macBlock(
                      machines.find(
                        (machine) =>
                          machine.machineId === selectedSession.machineId,
                      ),
                      serverNowIso,
                    )
                  : undefined
              }
              wake={selectedKey ? wakes.get(selectedKey) : undefined}
              onWake={() =>
                selectedSession && void wakeSession(selectedSession)
              }
              dismissClosesWindow={dismissClosesWindow(
                machines.find(
                  (machine) => machine.machineId === selectedSession?.machineId,
                )?.agentVersion,
              )}
              dismiss={selectedKey ? dismisses.get(selectedKey) : undefined}
              onDismiss={(endRunning) => void dismissSelected(endRunning)}
              onRename={(name) =>
                selectedKey
                  ? renameEmployee(selectedKey, name)
                  : Promise.resolve(false)
              }
              onMoveToIdle={() =>
                selectedKey ? moveToIdle(selectedKey) : undefined
              }
              moveToIdleError={
                selectedKey &&
                refused.to === "idle" &&
                refused.keys.has(selectedKey)
                  ? "Could not move to Idle. Try again."
                  : undefined
              }
              onMoveToReview={() =>
                selectedKey ? moveIdleToReview(selectedKey) : undefined
              }
              moveToReviewError={
                selectedKey &&
                refused.to === "review" &&
                refused.keys.has(selectedKey)
                  ? "Could not move to Review. Try again."
                  : undefined
              }
              place={selectedPlace ?? undefined}
              placeError={placeError}
              onMoveToTop={() =>
                selectedKey && void moveToEnd(selectedKey, "top")
              }
              onMoveToBottom={() =>
                selectedKey && void moveToEnd(selectedKey, "bottom")
              }
              sheet={isMobile}
              top={cardTop}
              onClose={closeCard}
            />
          </div>
          {!isPhone && (
            <ListPanel
              {...sharedList}
              companyName={viewedCompany?.name ?? ""}
              boardView={boardMode}
              seenKeys={seen.seenKeys}
              reveal={reveal}
              onSearch={palette.openPalette}
              touch={!hasMouse}
              onRename={renameEmployee}
            />
          )}
        </div>
        {palette.open && (
          <SearchPalette
            sessions={searchableSessions([...sessions.values()], now)}
            dayStart={dayStartOf(now).toISOString()}
            companyNameOf={(s) => overview.tree.companyOf(s)?.companyName ?? ""}
            offlineMachineIds={offlineIds}
            commands={buildPaletteCommands({
              ...wakeAllOffers({
                companies,
                viewedKey: companyKey,
                macs: overview.macs,
                tags: tagFilterView,
                shownSleepers: board.asleep,
                sessions,
                companyKeyOf: (session) =>
                  overview.tree.companyOf(session)?.companyKey,
                stateOf: quickWake.stateOf,
                ask: wakePopup.show,
              }),
              companies,
              otherCompanyTags: companies
                .filter((company) => company.key !== companyKey)
                .map((company) => ({
                  company,
                  tags: tagFilterOf(
                    sessions,
                    overview.tree.companyOf,
                    company.key,
                    tagPick,
                  ),
                })),
              // Select the company first: it clears the tag pick, and the tag pick then lands on the new company
              onSelectCompanyTag: (
                key: string,
                selection: TagFilterSelection,
              ) => {
                selectCompany(key);
                selectTag(selection);
                setRightPanel(null);
              },
              viewedCompanyKey: companyKey,
              // The All companies panel covers the office, so the pick closes it; closeDrawer would take the focus
              onSelectCompany: (key: string) => {
                selectCompany(key);
                setRightPanel(null);
              },
              tags: tagFilterView,
              // Like a company pick, a tag pick closes the panel that covers the office
              onSelectTag: (selection: TagFilterSelection) => {
                selectTag(selection);
                setRightPanel(null);
              },
              companiesOpen: drawerOpen,
              onHire: () => setHireOpen(true),
              onOpenCompanies: openDrawer,
              onOpenSettings: settings.stripProps.onOpenSettings,
              view: {
                current: desktopView,
                // The panel covers the office, so the swap closes it; an open card stays
                onSwap: () => {
                  storeDeviceSettings({
                    desktopView: desktopView === "board" ? "office" : "board",
                  });
                  setRightPanel(null);
                },
              },
              employeeList: {
                open: listFold.listOpen,
                onSet: listFold.setListOpen,
              },
              // An explicit open, not pressStrip, which would close a list that is already open
              onOpenList: (id: StripId) => {
                closeCard();
                setRightPanel(null);
                // From the pixel office this shows the board, which mounts with the list already open
                if (desktopView !== "board")
                  storeDeviceSettings({ desktopView: "board" });
                setOpenStrip(id);
              },
            })}
            onShow={showEmployee}
            onClose={palette.closePalette}
          />
        )}
        {wakePopup.popup && (
          <WakeAllPopup
            key={wakePopup.popup.id}
            target={wakePopup.popup.target}
            stillWakeable={stillWakeable}
            onWakeAll={wakeAll}
            onClose={() => wakePopup.close(wakePopup.popup?.id ?? -1)}
          />
        )}
      </div>
    </QuickWakeProvider>
  );
}
