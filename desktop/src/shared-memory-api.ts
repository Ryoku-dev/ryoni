/** Notes every harness reads at the start of a chat. Without a cwd they apply everywhere. */
export interface SharedNotes { cwd?: string; text: string }
/** `expected` is the text the owner started from: a save over anything newer is refused with `changedMeanwhile`. */
export type SharedMemoryRequest = { op: "shared-memory" } | { op: "shared-memory-save"; cwd?: string; text: string; expected?: string };
export interface SharedMemoryReply { sharedMemory?: SharedNotes[]; sharedMemoryError?: string }
export const sharedMemoryLimit = 12_000;
export const changedMeanwhile = "This text changed while you were editing.";
