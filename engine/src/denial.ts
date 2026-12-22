// What the model is told when the owner says no. The transcript recognises these words and
// draws a calm "Denied" row instead, so the instruction never reaches the screen.
const STOP_AND_ASK = " Do not propose another command or retry it. Stop and ask the user what they want instead.";
export const DECLINED_ACTION = "The user declined this action." + STOP_AND_ASK;
export const DECLINED_CONVERSATION = "The user did not approve this conversation action." + STOP_AND_ASK;
// Chats saved before the wording changed still hold the short forms.
const OLD_DENIALS = ["The user declined this action.",
  "The user did not approve this conversation action. Do not retry it without a new user request."];

// A Stop press or aborted turn is not the owner saying no, so it must not match isDenial.
export const ABORTED_ACTION = "The turn was stopped before this action ran.";

export const approvalBlock = (approval: string, aborted?: boolean) =>
  approval === "deny" ? DECLINED_ACTION : aborted ? ABORTED_ACTION : undefined;

export const isDenial = (text?: string) => text === DECLINED_ACTION || text === DECLINED_CONVERSATION || OLD_DENIALS.includes(text ?? "");

// What the harness reports for a tool that was waiting when Stop was pressed. It never ran.
export const isAbort = (text?: string) => /^(?:operation|command) aborted\.?$/i.test(text?.trim() ?? "");
