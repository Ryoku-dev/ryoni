import { newBot, settingsBotId, type Bot } from "../../model";

/** The Settings bot's first screen. */
export const settingsStart = {
  line: "Say what should be different on this desktop. You see each change before it is made.",
  away: "The Settings bot works on a Ryoku desktop, and Ryoku was not found here.",
  ask: "Say what to change or find in Settings",
};

/** Ships with Ryoni on a Ryoku desktop that can be asked. What it may do comes from Ryoku Settings itself, not from here. Read-only is for an older Ryoni, where it is a bot like any other. */
export function newSettingsBot(): Bot {
  return { ...newBot(), id: settingsBotId, name: "Settings", jobTitle: "Ryoku Settings", icon: "wrench", character: "lightbulb",
    purpose: "Find and change Ryoku settings.", instructions: "", systemPrompt: "", memory: "", memoryUse: "off", capabilities: [], permission: "read-only",
  };
}
