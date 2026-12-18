// Grab one frame of a screen, window or tab with getDisplayMedia, then release the capture at once.

export const CAPTURE_UNAVAILABLE = "This browser cannot capture the screen here: pick an image file instead.";
export const CAPTURE_DENIED = "Screen capture was not allowed: pick an image file instead.";
export const CAPTURE_FAILED = "Could not read the captured screen: pick an image file instead.";

type Media = Pick<MediaDevices, "getDisplayMedia"> | undefined;

/** True when the browser offers getDisplayMedia (needs a secure context; absent on most phones). */
export const canCapture = (md: Media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices): boolean => typeof md?.getDisplayMedia === "function";

/** Resolves with the frame as a canvas-ready bitmap, or throws an Error whose message is the one-line notice to show. */
export async function captureFrame(md: Media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices): Promise<ImageBitmap> {
  if (!md || !canCapture(md)) throw new Error(CAPTURE_UNAVAILABLE);
  let stream: MediaStream;
  try {
    stream = await md.getDisplayMedia({ video: true, audio: false });
  } catch (e) {
    throw new Error(CAPTURE_DENIED, { cause: e });
  }
  const video = document.createElement("video");
  try {
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    await new Promise<void>((ok) => (video.readyState >= 2 && video.videoWidth > 0 ? ok() : video.addEventListener("loadeddata", () => ok(), { once: true })));
    return await createImageBitmap(video);
  } catch (e) {
    throw new Error(CAPTURE_FAILED, { cause: e });
  } finally {
    for (const t of stream.getTracks()) t.stop();
    video.srcObject = null;
  }
}
