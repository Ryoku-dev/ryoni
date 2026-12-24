import { execFile } from "node:child_process";
import { readFile, readdir, statfs } from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import type { LocalGpu, LocalMachine } from "../../../desktop/src/harness/local-api";

export const command = (file: string, args: string[], options: { env?: NodeJS.ProcessEnv; timeout?: number; cwd?: string; signal?: AbortSignal } = {}) => new Promise<string>((resolve, reject) =>
  execFile(file, args, { timeout: 15_000, maxBuffer: 32 << 20, ...options }, (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout)));

const MiB = 1024 ** 2;

/** nvidia-smi's own table: name, total and used in MiB. */
export const readNvidia = (text: string): LocalGpu[] => text.split("\n").flatMap(line => {
  const [name, total, used] = line.split(",").map(part => part.trim());
  return Number(total) > 0 ? [{ name: name.replace(/^NVIDIA /, ""), vendor: "nvidia" as const, total: Number(total) * MiB, used: Number(used) * MiB || 0 }] : [];
});

/** Newer drivers call it the "CUDA UMD Version". */
export const readCuda = (text: string) => /CUDA (?:UMD )?Version\s*:\s*([\d.]+)/i.exec(text)?.[1];

async function nvidia(): Promise<{ gpus: LocalGpu[]; cuda?: string }> {
  try {
    const [table, about] = await Promise.all([command("nvidia-smi", ["--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"]), command("nvidia-smi", [])]);
    return { gpus: readNvidia(table), cuda: readCuda(about) };
  } catch { return { gpus: [] }; }
}

const text = (path: string) => readFile(path, "utf8").then(value => value.trim(), () => "");

/** AMD and Intel cards from the kernel. NVIDIA answers through its own tool. */
async function kernelGpus(root = "/sys/class/drm"): Promise<LocalGpu[]> {
  const cards = (await readdir(root).catch(() => [])).filter(name => /^card\d+$/.test(name));
  const found = await Promise.all(cards.map(async (card): Promise<LocalGpu | undefined> => {
    const dir = join(root, card, "device"), vendor = await text(join(dir, "vendor"));
    if (vendor === "0x1002") {
      const [vram, used, gtt, gttUsed, name] = await Promise.all(["mem_info_vram_total", "mem_info_vram_used", "mem_info_gtt_total", "mem_info_gtt_used", "product_name"].map(file => text(join(dir, file))));
      // the third byte of the driver's metrics is its layout: 1 for a card, 2 and up for graphics inside a processor
      const layout = await readFile(join(dir, "gpu_metrics")).then(data => data[2], () => undefined);
      const shared = layout ? layout > 1 : !await text(join(dir, "mem_info_vram_vendor"));
      return { name: name || (shared ? "AMD graphics in the processor" : "AMD graphics card"), vendor: "amd", shared: shared || undefined,
        total: Number(vram) + (shared ? Number(gtt) : 0), used: Number(used) + (shared ? Number(gttUsed) : 0) };
    }
    if (vendor === "0x8086") {
      const local = Number(await text(join(dir, "lmem_total_bytes")) || 0);
      return local ? { name: "Intel Arc", vendor: "intel", total: local, used: 0 } : undefined;
    }
  }));
  return found.filter(gpu => !!gpu && gpu.total > 0) as LocalGpu[];
}

/** The llama.cpp list, for cards the kernel files say nothing about. */
export const readDevices = (output: string) => [...output.matchAll(/^\s*([A-Za-z]+\d+): (.+?) \((\d+) MiB, (\d+) MiB free\)/gm)]
  .map(([, id, name, total, free]) => ({ id, name, total: Number(total) * MiB, free: Number(free) * MiB }));

export async function readMachine(folder: string, reserve: number): Promise<LocalMachine> {
  const [own, others, memory] = await Promise.all([nvidia(), kernelGpus(), text("/proc/meminfo")]);
  const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(memory)?.[1] ?? 0) * 1024;
  let at = folder, disk = { total: 0, free: 0 };
  // the models folder may not exist yet
  for (;;) {
    const found = await statfs(at).catch(() => undefined);
    if (found) { disk = { total: found.blocks * found.bsize, free: found.bavail * found.bsize }; break; }
    if (dirname(at) === at) break;
    at = dirname(at);
  }
  return { cpu: cpus()[0]?.model.replace(/\((?:R|TM)\)|\bCPU\b|\bw\/.*|@.*/g, "").replace(/\s+/g, " ").trim() ?? "", ram: { total: kb("MemTotal"), free: kb("MemAvailable") },
    gpus: [...own.gpus, ...others], cuda: own.cuda, disk, reserve };
}
