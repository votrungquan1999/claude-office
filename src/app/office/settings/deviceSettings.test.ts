import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseDeviceSettings,
  readDeviceSettings,
  storeDeviceSettings,
} from "./deviceSettings";

describe("the settings remembered on this device", () => {
  it("starts the list open, shows the count in the tab and lists other companies unless stored otherwise, one field at a time", () => {
    // Then nothing stored gives the defaults
    expect(parseDeviceSettings(null)).toEqual({
      desktopView: "board",
      listStart: "open",
      tabCount: true,
      needsYouOtherCompanies: true,
    });

    // And each stored choice is read back without touching the others
    expect(parseDeviceSettings('{"listStart":"folded"}')).toMatchObject({
      listStart: "folded",
      tabCount: true,
      needsYouOtherCompanies: true,
    });
    expect(
      parseDeviceSettings('{"tabCount":false,"needsYouOtherCompanies":false}'),
    ).toMatchObject({
      listStart: "open",
      tabCount: false,
      needsYouOtherCompanies: false,
    });

    // And a value of the wrong kind falls back for that field alone
    expect(
      parseDeviceSettings(
        '{"listStart":"half","tabCount":"no","desktopView":"office"}',
      ),
    ).toMatchObject({
      listStart: "open",
      tabCount: true,
      desktopView: "office",
    });
  });
});

describe("settings stored by an earlier version", () => {
  it("keeps every choice it still knows and drops a field it no longer has", () => {
    // Then a phone that stored the old phone view keeps its other choices
    expect(
      parseDeviceSettings(
        '{"phoneView":"rooms","tabCount":false,"needsYouOtherCompanies":false}',
      ),
    ).toEqual({
      desktopView: "board",
      listStart: "open",
      tabCount: false,
      needsYouOtherCompanies: false,
    });
  });
});

describe("the desktop view", () => {
  it("opens on the board unless the office is stored, and falls back to the board for anything unreadable", () => {
    // Then the office is read back, and nothing, a wrong value and garbage all give the board
    expect(parseDeviceSettings('{"desktopView":"office"}').desktopView).toBe(
      "office",
    );
    expect(parseDeviceSettings(null).desktopView).toBe("board");
    expect(parseDeviceSettings('{"desktopView":"grid"}').desktopView).toBe(
      "board",
    );
    expect(parseDeviceSettings("{not json").desktopView).toBe("board");
  });
});

describe("a device whose storage refuses writes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("still shows the choice made during this visit", () => {
    // Given storage that holds nothing and throws on every write
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("denied");
        },
      },
    });

    // When the owner picks the pixel office
    storeDeviceSettings({ desktopView: "office" });

    // Then the settings read back show the pixel office
    expect(readDeviceSettings().desktopView).toBe("office");
  });
});
