/** One request a recording fetch passed on. */
export interface SentRequest {
  url: string;
  headers: Headers;
}

/** A fetch that remembers every request it passes on. */
export interface RecordingFetch {
  fetch: typeof fetch;
  /** Every request, in the order sent. */
  sent: SentRequest[];
}

/**
 * Wraps a fetch so a test can see where each request went and what headers it carried.
 *
 * @param send - The fetch that answers.
 * @returns The wrapper, and what it saw.
 */
export function recordingFetch(send: typeof fetch): RecordingFetch {
  const sent: SentRequest[] = [];
  return {
    sent,
    fetch: (input, init) => {
      const request = new Request(input, init);
      sent.push({ url: request.url, headers: request.headers });
      return send(request);
    },
  };
}

/**
 * Lists the requests whose headers carried a value anywhere.
 *
 * @param sent - What a recording fetch saw.
 * @param value - The value looked for, such as a secret.
 * @returns The URLs it was sent to.
 */
export function urlsCarrying(sent: readonly SentRequest[], value: string): string[] {
  return sent.filter((one) => [...one.headers.values()].some((header) => header.includes(value))).map((one) => one.url);
}
