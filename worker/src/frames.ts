/**
 * Edge frame helpers. Parsing itself lives in the single SSE decoder
 * (`src/engine/sse.ts`); this file only owns the wire-shape change the Worker
 * applies to each frame before it reaches the browser.
 */
export const translateModelFrame = (data: string, modelId: string): string => {
  if (!data || data === '[DONE]' || !data.includes('"model"')) {
    return data;
  }
  try {
    const frame = JSON.parse(data) as Record<string, unknown>;
    if (typeof frame.model !== 'string' || frame.model === modelId) {
      return data;
    }
    frame.model = modelId;
    return JSON.stringify(frame);
  } catch {
    return data;
  }
};
