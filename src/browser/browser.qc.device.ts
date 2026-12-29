// Makes one tab a phone for `browser qc`. agent-browser's own `set device` is not used: every tab opened later in that session
// would be a phone too, and nothing takes it back. Told to Chrome directly, it holds for this tab and only until `release`.

/** Chrome on a Pixel 9: our engine is Chrome, so an Android phone is the honest one. */
export const PHONE = { model: "Pixel 9", android: "15.0.0", width: 412, height: 923, scale: 2.625, touchPoints: 5 } as const;
/** Chrome answers these calls at once; a browser that does not is not waited for. */
const CALL_MS = 5000;

/** `picture` saves the screen as a PNG: agent-browser's `screenshot` would first give the tab the window's size back. */
export interface Phone { picture(file: string): Promise<void>; release(): void }

interface Answer { id?: number; result?: { sessionId?: string; product?: string; data?: string }; error?: { message?: string } }

/** Chrome on Android calls itself this on every phone; the model stands only in the client hints. */
const userAgentOf = (product: string) => `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${/\/(\d+)/.exec(product)?.[1] ?? "130"}.0.0.0 Mobile Safari/537.36`;

/** Gives the tab `targetId` a phone's screen, touch and name until `release` is called. `wsUrl` is never logged or told. */
export async function bePhone(wsUrl: string, targetId: string): Promise<Phone> {
  const ws = new WebSocket(wsUrl);
  const waiting = new Map<number, (a: Answer) => void>();
  let last = 0;
  const failAll = (message: string) => {
    for (const done of waiting.values()) done({ error: { message } });
  };
  ws.onmessage = (e) => {
    const answer = JSON.parse(String(e.data)) as Answer;
    if (answer.id !== undefined) waiting.get(answer.id)?.(answer);
  };
  ws.onclose = () => failAll("the connection closed");
  const answerOf = async (what: string, start: (id: number) => void): Promise<NonNullable<Answer["result"]>> => {
    const id = ++last;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await new Promise<Answer>((done) => {
      waiting.set(id, done);
      timer = setTimeout(() => done({ error: { message: `no answer in ${CALL_MS} ms` } }), CALL_MS);
      start(id);
    });
    clearTimeout(timer);
    waiting.delete(id);
    if (answer.error) throw new Error(`${what}: ${answer.error.message ?? "failed"}`);
    return answer.result ?? {};
  };
  const call = (method: string, params: object = {}, sessionId?: string) => answerOf(method, (id) => ws.send(JSON.stringify({ id, method, params, sessionId })));
  try {
    await answerOf("the connection to the browser", (id) => void (ws.onopen = () => waiting.get(id)?.({})));
    const { product = "" } = await call("Browser.getVersion");
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const { width, height, scale: deviceScaleFactor, model, android, touchPoints: maxTouchPoints } = PHONE;
    await Promise.all([
      call("Emulation.setUserAgentOverride", { userAgent: userAgentOf(product), platform: "Linux armv81", userAgentMetadata: { mobile: true, platform: "Android", platformVersion: android, model, architecture: "" } }, sessionId),
      call("Emulation.setDeviceMetricsOverride", { width, height, screenWidth: width, screenHeight: height, deviceScaleFactor, mobile: true, screenOrientation: { type: "portraitPrimary", angle: 0 } }, sessionId),
      call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints }, sessionId),
    ]);
    const picture = async (file: string) => {
      const { data = "" } = await call("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, sessionId);
      await Bun.write(file, Buffer.from(data, "base64"));
    };
    return { picture, release: () => ws.close() };
  } catch (e) {
    ws.close();
    throw new Error(`the tab could not be made a phone (${(e as Error).message})`);
  }
}
