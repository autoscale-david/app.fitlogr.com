/** True only when the failure is a dropped connection, not a bug in how the request was built. */
export function isTransportFailure(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /offline|network request failed|internet connection|not connected|timed out|network connection was lost|could not connect|hostname could not be found/i.test(
    message,
  );
}

export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/** Multipart body Expo's fetch can send. A `{ uri }` FormData part is rejected before it reaches the network. */
export function multipartJpeg(metadata: unknown, jpeg: Uint8Array): { body: Uint8Array; contentType: string } {
  const boundary = `----fitlogr${Date.now().toString(16)}${Math.floor(Math.random() * 1e6).toString(16)}`;
  const encoder = new TextEncoder();
  const prefix = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="meal.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
  );
  const suffix = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(prefix.length + jpeg.byteLength + suffix.length);
  body.set(prefix, 0);
  body.set(jpeg, prefix.length);
  body.set(suffix, prefix.length + jpeg.byteLength);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
