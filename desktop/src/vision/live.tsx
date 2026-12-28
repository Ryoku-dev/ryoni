// Live voice: the microphone stays open and Oni works and answers without a key. Speech becomes text on this
// computer only, whatever Voice settings say about the cloud, because everything said nearby is heard.
import { useEffect, useRef } from "react";
import { useSpeech } from "../components/read-aloud";
import type { ComputerResult, EngineRequest } from "../engine-api";
import type { VisionReply } from "../vision-api";
import { cleanTranscript, microphoneError, useVoicePreferences } from "../voice-input";
import { Ear, echoes, meaning, pauses, wav } from "./ear";

// Chromium has it, TypeScript's DOM types do not.
declare const MediaStreamTrackProcessor: new (options: { track: MediaStreamTrack }) => { readable: ReadableStream<AudioData> };

export type LiveTask = Pick<ComputerResult, "state" | "question" | "approve"> | undefined;

const button = "Please use the words on the button.";

export function Live({ task, said, engine, say, over }: {
  /** The task that is running or waits for the owner. */
  task: LiveTask;
  /** What Oni said last, to know its own voice by. */
  said: string;
  engine: (request: EngineRequest) => ReturnType<NonNullable<Window["ryoni"]>["engine"]>;
  say: (text: string) => void;
  /** It ended: with a reason when it could not go on. */
  over: (why?: string) => void;
}) {
  const speech = useSpeech(), prefs = useVoicePreferences();
  const now = useRef({ task, said, speech, prefs, say, over });
  now.current = { task, said, speech, prefs, say, over };
  const spoke = useRef(0);
  useEffect(() => { if (!speech.active) spoke.current = performance.now(); }, [speech.active]);

  useEffect(() => {
    const bridge = window.ryoni!, jobs = new Set<string>();
    let ended = false, pause: number = pauses.normal, stream: MediaStream | undefined, turn = Promise.resolve();
    const talking = () => !!now.current.speech.active || performance.now() - spoke.current < 400;
    const show = async (words?: string) => told((await engine({ op: "vision-voice", on: true, words })).visionVoice);
    function told(voice: VisionReply["visionVoice"]) {
      if (voice?.pause) pause = pauses[voice.pause];
      return voice;
    }
    function end(why?: string) {
      if (ended) return;
      ended = true;
      stream?.getTracks().forEach(track => track.stop());
      for (const job of jobs) void bridge.voiceCancel(job).catch(() => undefined);
      void engine({ op: "vision-voice", on: false }).catch(() => undefined);
      now.current.over(why);
    }

    async function heard(samples: Float32Array, rate: number, during: string, asked?: string) {
      const { prefs } = now.current, id = crypto.randomUUID();
      jobs.add(id);
      let text: string | undefined;
      try {
        const raw = await bridge.voiceTranscribe(id, wav(samples, rate), { destination: "local", model: prefs.model, device: prefs.device, language: prefs.language });
        text = raw && cleanTranscript(raw, prefs);
      } finally { jobs.delete(id); }
      if (ended) return;
      const { task } = now.current;
      if (!text || during && echoes(text, during)) return void show("Say what you want done");
      const meant = meaning(text, { task: !!task, question: !!task?.question, approve: !!task?.approve });
      if (meant === "off") return end();
      if (meant === "nothing" || meant === "hush") return void show("Say what you want done");
      void show(`“${text}”`);
      // said before this question was there, so it is not the answer to it
      if ((meant === "yes" || meant === "no" || meant === "unsure") && task?.question !== asked) return;
      if (meant === "unsure") return now.current.say(button);
      if (meant === "yes" || meant === "no") await engine({ op: "computer-control", action: meant, question: task!.question });
      else {
        const { computerTask } = await engine({ op: "computer-task", text, wait: 0, spoken: true });
        // a yes the engine did not take, such as one in another language
        if (computerTask?.approve && !computerTask.steered) now.current.say(button);
      }
    }

    void (async () => {
      try {
        const status = await bridge.voiceStatus();
        if (!status.ready) throw new Error(status.reason || "Download a speech model in Ryoni's Voice settings first.");
        if (ended) return;
        // the sign first, then the microphone
        const voice = await show();
        if (ended) return;
        bridge.visionLive(true, voice?.shown === true);
        const { microphone } = now.current.prefs;
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
          ...(microphone ? { deviceId: { exact: microphone } } : {}) } });
        const [track] = stream.getAudioTracks();
        if (ended) return track.stop();
        track.addEventListener("ended", () => end("The microphone was disconnected, so Live voice stopped."));
        void (async () => {
          while (!ended) if (!told((await engine({ op: "vision-voice-wait" })).visionVoice)?.on) end();
        })().catch(() => end("Ryoni's engine stopped, so Live voice did too."));
        const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
        let ear: Ear | undefined, during = "", asked: string | undefined;
        for (;;) {
          const { value, done } = await reader.read();
          if (done || ended) { value?.close(); break; }
          const samples = new Float32Array(value.numberOfFrames), rate = value.sampleRate;
          value.copyTo(samples, { planeIndex: 0, format: "f32-planar" });
          value.close();
          ear ??= new Ear(rate, () => pause, {
            start() {
              during = talking() ? now.current.said : "";
              asked = now.current.task?.question;
              // the owner talks over Oni, so Oni listens
              now.current.speech.stop();
              void show("Listening to you").catch(() => undefined);
            },
            drop() { void show("Say what you want done").catch(() => undefined); },
            // one at a time, in the order they were said
            end(all) { const own = during, about = asked; turn = turn.then(() => heard(all, rate, own, about)).catch(cause => { if (!ended) now.current.say(microphoneError(cause)); }); },
          });
          ear.feed(samples, talking());
        }
      } catch (cause) { end(microphoneError(cause)); }
    })();
    return () => end();
  }, []);
  return null;
}
