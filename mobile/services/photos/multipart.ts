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
  return multipartJpegs(metadata, [jpeg], "image");
}

/** Repeated `images` parts for one meal estimate. A single part named `image` stays available for older builds. */
export function multipartJpegs(
  metadata: unknown,
  jpegs: readonly Uint8Array[],
  fieldName: "image" | "images" = "images",
): { body: Uint8Array; contentType: string } {
  const boundary = `----fitlogr${Date.now().toString(16)}${Math.floor(Math.random() * 1e6).toString(16)}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    ),
  ];
  for (const jpeg of jpegs) {
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="meal.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
      ),
    );
    chunks.push(jpeg);
    chunks.push(encoder.encode("\r\n"));
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
