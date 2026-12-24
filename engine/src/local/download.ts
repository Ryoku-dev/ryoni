import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { OmpError } from "../harness/omp/client";

const piece = 32 << 20, lanes = 4, tries = 6;
export interface Download {
  url: string; path: string; size: number; sha256?: string; headers?: Record<string, string>; signal: AbortSignal;
  /** bytes in hand, called as they arrive */
  received: (bytes: number) => void;
  checking?: () => void;
}
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});

export async function hashFile(path: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 4 << 20, signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * Fetch one file in pieces, four at a time, and put it in place only once its size and checksum match.
 * `<path>.part` and `<path>.part.json` stay behind when it stops, so the next call goes on from there.
 */
export async function downloadFile({ url, path, size, sha256, headers = {}, signal, received, checking }: Download) {
  if (await stat(path).then(file => file.size === size, () => false)) return received(size);
  const part = `${path}.part`, note = `${part}.json`, count = Math.max(1, Math.ceil(size / piece));
  await mkdir(dirname(path), { recursive: true });
  const kept = await readFile(note, "utf8").then(text => JSON.parse(text) as { size: number; sha256?: string; done: number[] }, () => undefined);
  // a publisher can replace a file under the same name: pieces of the old one are worth nothing
  const same = kept?.size === size && kept.sha256 === sha256 && Array.isArray(kept.done) && await stat(part).then(() => true, () => false);
  const done = new Set(same ? kept!.done.filter(index => Number.isInteger(index) && index >= 0 && index < count) : []);
  const length = (index: number) => Math.min(piece, size - index * piece);
  let have = [...done].reduce((sum, index) => sum + length(index), 0);
  received(have);
  const file = await open(part, same ? "r+" : "w");
  // one lane failing for good stops the others
  const stop = new AbortController(), either = AbortSignal.any([signal, stop.signal]);
  let direct: string | undefined;
  try {
    // The host answers with a signed address on its own network. Ask once, and never pass a sign-in on to that address.
    const resolve = async () => {
      let next = url;
      for (let hop = 0; hop < 5; hop++) {
        const reply = await fetch(next, { method: "HEAD", redirect: "manual", headers: new URL(next).origin === new URL(url).origin ? headers : {}, signal: AbortSignal.any([either, AbortSignal.timeout(30_000)]) });
        if (reply.status === 401 || reply.status === 403) throw new OmpError("The host refused this file. A gated model needs an access token and its terms accepted on Hugging Face.");
        if (reply.status === 404) throw new OmpError("The host no longer has this file. Search again.");
        const to = reply.status >= 300 && reply.status < 400 ? reply.headers.get("location") : undefined;
        if (!to) return next;
        next = new URL(to, next).href;
      }
      return next;
    };
    const queue = Array.from({ length: count }, (_, index) => index).filter(index => !done.has(index));
    const lane = async () => {
      for (let index = queue.shift(); index !== undefined; index = queue.shift()) {
        const from = index * piece, want = length(index);
        for (let attempt = 1; ; attempt++) {
          let got = 0;
          try {
            direct ??= await resolve();
            // a line that goes quiet for a minute is given up and asked again
            const quiet = new AbortController();
            let timer = setTimeout(() => quiet.abort(new Error("No data came for a minute.")), 60_000);
            try {
              const reply = await fetch(direct, { headers: { range: `bytes=${from}-${from + want - 1}`, ...(new URL(direct).origin === new URL(url).origin ? headers : {}) }, signal: AbortSignal.any([either, quiet.signal]) });
              if (!reply.ok || !reply.body) { direct = undefined; throw new Error(`The host answered ${reply.status}.`); }
              // a host that ignores ranges sends the whole file from the start, which only the first piece of one can use
              if (reply.status !== 206 && count > 1) throw new OmpError("This host cannot resume downloads.");
              for await (const chunk of reply.body as unknown as AsyncIterable<Uint8Array>) {
                clearTimeout(timer);
                timer = setTimeout(() => quiet.abort(new Error("No data came for a minute.")), 60_000);
                if (got + chunk.length > want) throw new Error("The host sent more than the file holds.");
                await file.write(chunk, 0, chunk.length, from + got);
                got += chunk.length;
                received(have += chunk.length);
              }
            } finally { clearTimeout(timer); }
            if (got !== want) throw new Error("The connection closed early.");
            done.add(index);
            await writeFile(note, JSON.stringify({ size, sha256, done: [...done] }));
            break;
          } catch (error) {
            received(have -= got);
            if (either.aborted) throw signal.aborted ? signal.reason : error;
            if (error instanceof OmpError || attempt >= tries || (error as NodeJS.ErrnoException).code === "ENOSPC") {
              stop.abort();
              throw error instanceof OmpError ? error : new OmpError((error as NodeJS.ErrnoException).code === "ENOSPC" ? "The disk is full. Free some space, then resume."
                : "The download stopped. Check the connection, then resume.");
            }
            await pause(1000 * 2 ** (attempt - 1), either);
          }
        }
      }
    };
    const ended = await Promise.allSettled(Array.from({ length: Math.min(lanes, queue.length) }, lane));
    signal.throwIfAborted();
    // the lane that failed first says why; the others only say they were stopped
    const failed = ended.flatMap(row => row.status === "rejected" ? [row.reason as Error] : []);
    if (failed.length) throw failed.find(error => error instanceof OmpError) ?? failed[0];
  } finally { await file.close(); }
  if (sha256) {
    checking?.();
    if (await hashFile(part, signal) !== sha256) {
      await Promise.all([rm(part, { force: true }), rm(note, { force: true })]);
      throw new OmpError("The file did not match its checksum, so Ryoni deleted it. Download it again.");
    }
  }
  await rename(part, path);
  await rm(note, { force: true });
}

export const dropParts = (path: string) => Promise.all([rm(`${path}.part`, { force: true }), rm(`${path}.part.json`, { force: true })]);
