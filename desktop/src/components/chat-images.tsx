import { CheckIcon, CopyIcon, FilmStripIcon, ImageIcon } from "@phosphor-icons/react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { isChatImageMimeType, maxChatImageBytes, maxChatImages, videoExtension, videoUri, type ChatImageRef } from "../chat-images-api";
import { Overlay } from "../ui/overlay";
import type { ComposerInputHandle, ImageInsertion } from "./chat-composer-input";
import type { DraftImage } from "./composer-document";
import "./chat-images.css";

const noImages: DraftImage[] = [];
const isVideo = (file: File | string) => typeof file === "string" || file.type.startsWith("video/") || videoExtension.test(file.name);
export const isChatMedia = (file: File) => isChatImageMimeType(file.type) || isVideo(file);

async function prepareVideo(file: File | string | null): Promise<DraftImage | undefined> {
  const video = await window.ryoni?.videoFrames(file);
  if (!video && (file === null || typeof file === "string")) return;
  if (!video?.frames.length) throw new Error("The original video could not be opened.");
  const { frames, path, size, name } = video;
  const tiles = await Promise.all(frames.map(async frame => {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${frame.data}`;
    await image.decode();
    return { image, time: frame.time };
  }));
  const canvas = document.createElement("canvas");
  const columns = Math.min(3, tiles.length);
  canvas.width = columns * 408 + 8;
  canvas.height = Math.ceil(tiles.length / columns) * 252 + 8;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The video preview could not be drawn.");
  context.fillStyle = "#111820";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = "14px monospace";
  tiles.forEach(({ image, time }, index) => {
    const x = 8 + index % columns * 408, y = 8 + Math.floor(index / columns) * 252;
    context.fillStyle = "#080c12";
    context.fillRect(x, y, 400, 224);
    context.drawImage(image, x + (400 - image.width) / 2, y + (224 - image.height) / 2);
    context.fillStyle = "#d4e3ee";
    const minutes = Math.floor(time / 60);
    context.fillText(`${minutes}:${(time % 60).toFixed(1).padStart(4, "0")}`, x + 8, y + 242);
  });
  return { id: crypto.randomUUID(), name, mimeType: "image/jpeg", size, videoPath: path,
    data: canvas.toDataURL("image/jpeg", 0.88).split(",", 2)[1],
    mediaLabel: path ? `Original video and ${tiles.length} frames` : `${tiles.length} frames only · SSH` };
}

async function prepareImage(file: File): Promise<DraftImage> {
  if (!isChatImageMimeType(file.type) || !file.size || file.size > 24_000_000) throw new Error("Unsupported image");
  let blob: Blob = file;
  if (file.size > maxChatImageBytes && file.type !== "image/gif") {
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas");
      const ratio = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Image resizing is unavailable");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not resize image")), "image/webp", 0.84));
    } finally { bitmap.close(); }
  }
  if (blob.size > maxChatImageBytes) throw new Error("Image exceeds the size limit");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(blob);
  });
  const suffix = blob.type.split("/")[1];
  const name = file.name || `image.${suffix}`;
  return { id: crypto.randomUUID(), name, mimeType: blob.type, data, size: blob.size };
}

export function useChatImages(threadId: string, input: RefObject<ComposerInputHandle | null>) {
  const [drafts, setDrafts] = useState<Record<string, DraftImage[]>>({});
  const [loading, setLoading] = useState<Record<string, number>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const active = useRef(threadId);
  useLayoutEffect(() => {
    active.current = threadId;
    return () => { active.current = ""; };
  }, [threadId]);
  const pending = loading[threadId] ?? 0;
  const images = drafts[threadId] ?? noImages;
  const slots = useRef(new Map<string, number>());
  const warn = (message: string) => setErrors(value => ({ ...value, [threadId]: message }));

  async function add(files: (File | string)[], insert: ImageInsertion | undefined = input.current?.captureImages(), clipboardThumbnail = false) {
    if (!threadId || !files.length || !insert) { insert?.([]); return; }
    const remaining = maxChatImages - images.length - (slots.current.get(threadId) ?? 0);
    const media = files.filter(file => typeof file === "string" ? videoUri(file) : isChatMedia(file));
    const chosen = media.slice(0, Math.max(0, remaining));
    warn(chosen.length < media.length ? "Attach up to two images or videos." : media.length < files.length ? "Choose an image or video." : "");
    if (!chosen.length) { insert([]); return false; }
    const reserve = (change: number) => {
      const next = (slots.current.get(threadId) ?? 0) + change;
      slots.current.set(threadId, next);
      setLoading(value => ({ ...value, [threadId]: next }));
    };
    reserve(chosen.length);
    try {
      const prepared = await Promise.allSettled(chosen.map(async file => {
        if (typeof file === "string" || isVideo(file)) return prepareVideo(file);
        // Chromium can expose only the thumbnail while native clipboard formats still hold the file URI.
        if (clipboardThumbnail) return await prepareVideo(null) ?? prepareImage(file);
        return prepareImage(file);
      }));
      const ready = prepared.flatMap(item => item.status === "fulfilled" && item.value ? [item.value] : []);
      if (prepared.some(item => item.status === "rejected")) warn(chosen.some(isVideo)
        ? "Could not open the video. Choose the original file on disk and check that FFmpeg is installed."
        : "An image could not be prepared. Use a smaller PNG, JPEG, WebP or GIF.");
      else if (ready.some(image => image.mediaLabel && !image.videoPath)) warn("SSH sends preview frames only. Import the original on the remote machine to process it.");
      insert(ready);
      return !!ready.length;
    } finally { reserve(-chosen.length); }
  }

  async function attach(image: File, comment?: string, annotation?: string) {
    const editor = input.current;
    if (!editor || pending || images.length >= maxChatImages || !threadId || active.current !== threadId) return false;
    let attached = false;
    const insert = editor.captureImages();
    await add([image], prepared => {
      if (active.current !== threadId) { insert([]); return; }
      insert(prepared.map(item => ({ ...item, annotation })));
      attached = !!prepared.length;
    });
    if (attached && active.current === threadId && input.current === editor) {
      if (comment) editor.captureText()(comment);
      editor.focus();
    }
    return attached;
  }

  function attachUri(data: DataTransfer) {
    if (!threadId || !window.ryoni?.videoFrames || Array.from(data.files).some(isVideo)) return false;
    const uri = videoUri(data.getData("text/uri-list") || data.getData("text/plain"));
    if (!uri) return false;
    // A Recent item can be anything. Preserve the original text at the caret if it is not a video.
    const restore = input.current?.captureText();
    void add([uri]).then(attached => restore?.(attached ? undefined : uri));
    return true;
  }

  function paste(event: ClipboardEvent) {
    const clipboard = event.clipboardData;
    if (!clipboard) return false;
    const files = Array.from(clipboard.files).filter(isChatMedia);
    if (!files.length) for (const item of clipboard.items) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file && isChatMedia(file)) files.push(file);
    }
    // Some file managers provide an image thumbnail alongside the actual recent-file URI.
    if (!files.some(isVideo) && attachUri(clipboard)) {
      event.preventDefault();
      return true;
    }
    if (!files.length) {
      if (!threadId || clipboard.types.some(type => !type.startsWith("image/")) || !window.ryoni?.readClipboardImage) return false;
      event.preventDefault();
      const insert = input.current?.captureImages();
      void window.ryoni.readClipboardImage().then(bytes => {
        if (bytes?.length) void add([new File([Uint8Array.from(bytes)], "image.png", { type: "image/png" })], insert, event.isTrusted);
        else insert?.([]);
      }).catch(() => { insert?.([]); warn("Could not read the clipboard image."); });
      return true;
    }
    event.preventDefault();
    void add(files, undefined, event.isTrusted && files.length === 1 && !clipboard.getData("text/plain"));
    return true;
  }

  function remove(ids: readonly string[]) {
    input.current?.removeImages(threadId, ids);
    warn("");
  }

  return { images, busy: pending > 0, error: errors[threadId], add, attach, attachUri, paste, remove,
    update: (images: DraftImage[]) => setDrafts(value => ({ ...value, [threadId]: images })) };
}

export const TranscriptImageAgent = createContext<string | undefined>(undefined);

export function VideoPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timeout);
  }, [copied]);
  return <button type="button" className="chat-video-path" title={path} aria-label={copied ? "Copied video path" : "Copy video path"}
    onClick={() => void window.ryoni?.copyText(path).then(ok => setCopied(ok))}>
    <FilmStripIcon size={14} /><bdi dir="rtl"><bdi dir="auto">{path}</bdi></bdi>
    {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
  </button>;
}

function SentImage({ image, chatId }: { image: ChatImageRef; chatId?: string }) {
  const agentId = useContext(TranscriptImageAgent);
  const preview = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!preview.current) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void window.ryoni?.engine({ op: "chat-image", image, chatId, agentId }).then(reply => {
        if (active && reply.chatImage) setSource(`data:${image.mimeType};base64,${reply.chatImage}`);
      }).catch(() => undefined);
    }, { rootMargin: "140px" });
    observer.observe(preview.current);
    return () => { active = false; observer.disconnect(); };
  }, [chatId, agentId, image.id, image.mimeType]);
  const previewButton = <>
    <button type="button" ref={preview} className="chat-image-sent" disabled={!source} aria-label={`Open ${image.name}`} onClick={() => setExpanded(true)}>
      {source ? <img src={source} alt={image.name} decoding="async" /> : <span><ImageIcon size={14} />{image.name}</span>}
    </button>
    {expanded && <Overlay open title={image.name} close={() => setExpanded(false)}>
      <img className="chat-image-expanded" src={source} alt={image.name} />
      {image.videoPath && <VideoPath path={image.videoPath} />}
    </Overlay>}
  </>;
  return image.videoPath ? <div className="chat-video-sent">{previewButton}<VideoPath path={image.videoPath} /></div> : previewButton;
}

export function SentChatImages({ images, chatId, label = "Attached images" }: { images?: ChatImageRef[]; chatId?: string; label?: string }) {
  if (!images?.length) return null;
  return <div className="chat-image-message" aria-label={label}>
    {images.map((image, index) => <SentImage key={`${image.id}:${index}`} image={image} chatId={chatId} />)}
  </div>;
}
