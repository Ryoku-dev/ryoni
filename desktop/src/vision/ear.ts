// Live voice's ear: cuts what a microphone hears into sentences. No DOM here, so it is tested with plain numbers.

const frame = .02, before = .3, longest = 30, shortest = .2;

export const pauses = { short: .5, normal: .8, long: 1.4 } as const;

export class Ear {
  private left = new Float32Array(0);
  private kept: Float32Array[] = [];
  private lately: boolean[] = [];
  private levels: number[] = [];
  private floor = .004;
  private speech = false;
  private quiet = 0;
  private voiced = 0;
  private readonly rate: number;
  private readonly pause: () => number;
  private readonly on: { start(): void; end(samples: Float32Array): void; drop(): void };

  constructor(rate: number, pause: () => number, on: { start(): void; end(samples: Float32Array): void; drop(): void }) {
    this.rate = rate; this.pause = pause; this.on = on;
  }

  /** `talking`: Oni itself is speaking, so only a clearly louder voice counts. */
  feed(samples: Float32Array, talking = false) {
    const all = new Float32Array(this.left.length + samples.length), size = Math.round(this.rate * frame);
    all.set(this.left);
    all.set(samples, this.left.length);
    let at = 0;
    for (; at + size <= all.length; at += size) this.hear(all.slice(at, at + size), talking);
    this.left = all.slice(at);
  }

  private hear(part: Float32Array, talking: boolean) {
    let sum = 0;
    for (const sample of part) sum += sample * sample;
    const level = Math.sqrt(sum / part.length);
    const loud = talking ? Math.max(.03, this.floor * 6) : Math.max(.01, this.floor * 3.5);
    this.kept.push(part);
    if (!this.speech) {
      if (!talking) this.floor += (level - this.floor) * (level < this.floor ? .2 : .01);
      this.lately = [...this.lately, level > loud].slice(-20);
      // a click or a cough is over before this many
      const need = talking ? 10 : 5, over = talking ? 20 : 8;
      if (this.lately.slice(-over).filter(Boolean).length >= need) {
        this.speech = true;
        this.quiet = 0;
        this.voiced = need;
        this.levels = [];
        this.on.start();
      } else this.kept = this.kept.slice(-Math.round(before / frame) - over);
      return;
    }
    this.levels = [...this.levels, level].slice(-150);
    if (level > loud * .6) { this.quiet = 0; this.voiced++; } else this.quiet++;
    const steady = this.levels.length === 150 ? Math.min(...this.levels) : 0;
    // three seconds without one gap is a fan or music, not somebody talking
    if (steady > loud * .6) { this.floor = steady; this.over(false); }
    else if (this.quiet * frame >= this.pause() || this.kept.length * frame >= longest) this.over(this.voiced * frame >= shortest);
  }

  private over(said: boolean) {
    const parts = this.kept;
    this.kept = [];
    this.lately = [];
    this.speech = false;
    if (!said) { this.on.drop(); return; }
    const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) { all.set(part, at); at += part.length; }
    this.on.end(all);
  }
}

/** 16-bit mono WAV. */
export function wav(samples: Float32Array, rate: number) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, words: string) => { for (let i = 0; i < words.length; i++) view.setUint8(at + i, words.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 32767, true));
  return view.buffer as ArrayBuffer;
}

const plain = (text: string) => text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}' ]+/gu, " ").trim().split(/\s+/).filter(Boolean);

/** The microphone picked up Oni's own voice: most of these words are ones it has just said. */
export function echoes(heard: string, said: string) {
  const words = plain(heard), own = new Set(plain(said));
  return words.length > 2 && words.filter(word => own.has(word)).length / words.length >= .7;
}

export type Meant = "nothing" | "off" | "hush" | "yes" | "no" | "unsure" | "say";

/**
 * What a sentence means before any model hears it. `approve`: Oni waits to be let to send, pay or delete.
 * A room is full of loose yeses, so that takes the words on the button.
 */
export function meaning(text: string, now: { task: boolean; question: boolean; approve: boolean }): Meant {
  const words = plain(text.replace(/[[(*][^\])*]*[\])*]/g, " ")), line = words.join(" ");
  if (!words.length) return "nothing";
  if (/^(ok |okay |please |hey oni |oni )*(stop listening|mic off|microphone off|turn off the (mic|microphone)|stop live|goodbye oni|bye oni|deja de escuchar|hör auf zuzuhören|arrête d'écouter)( now| please)*$/.test(line)) return "off";
  if (now.approve) {
    if (/^(yes|yeah) (please )?(go on|go ahead|do it)( please| now)*$|^(sí adelante|ja mach weiter|oui vas y|sim pode ir|да продолжай)$/.test(line)) return "yes";
    if (/^(no|nope|don't|dont|stop|cancel|never mind|nein|non|não|нет)( |$)/.test(line) && words.length < 5) return "no";
    if (/^(please |and |thank you |thanks |now )*(yes|yeah|yep|yup|sure|ok|okay|go|do|confirm|approve|approved|sí|si|oui|ja|sim|да|vale|adelante|klar)( |$)/.test(line) && words.length < 8) return "unsure";
    return "say";
  }
  // speech models write these for breathing, typing and noise
  if (/^(uh|um|uhm|hm|hmm|mhm|mm|ah|oh|so|well|you|bye|thanks|thank you|thank you very much|thanks for watching|thank you for watching)$/.test(line)) return "nothing";
  if (now.question) return "say";
  if (/^(ok|okay|yeah|yes|no)$/.test(line)) return "nothing";
  if (!now.task && /^(ok |okay |oni |please )*(stop|wait|pause|cancel|quiet|be quiet|shut up|never mind|hold on)( it| that| now| please)*$/.test(line)) return "hush";
  return "say";
}
